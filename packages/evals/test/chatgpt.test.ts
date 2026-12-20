import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHATGPT_USAGE_LIMIT_ERROR } from "@mivra/protocol";
import {
  CHATGPT_FILE,
  ChatGptError,
  callOptionsFor,
  chatGptFileStore,
  createChatGptSession,
  type ChatGptFile,
  type ModelCatalog,
  type OAuthClient,
  type RunCases,
} from "@mivra/server/eval-runtime";
import { APICallError, simulateReadableStream, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Budget } from "../src/budget.js";
import { parseArgs } from "../src/cli.js";
import { defaultJudgeModel, judgeTrial, modelFamily, pricedUsage, scriptedJudge, unpinnedReason } from "../src/judge.js";
import { liveChatGptToken, registryFor } from "../src/keys.js";
import { runSimulatedTrial } from "../src/learner-sim.js";
import { runMatrix, runTrial, scriptedModel } from "../src/runner.js";
import type { RubricCriterion, SimulatedCase } from "../src/types.js";
import { benchCase } from "./support.js";

// No test here calls OpenAI or ChatGPT: models, fetch and OAuth are mocked offline.
const tmpRoot = mkdtempSync(join(tmpdir(), "mivra-evals-chatgpt-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));
const runCases: RunCases = async ({ cases }) => cases.map(() => ({ stdout: "" }));

function chatGptSessionFile(overrides: Partial<ChatGptFile> = {}): ChatGptFile {
  return {
    version: 1,
    hostId: "urn:uuid:00000000-0000-4000-8000-000000000001",
    registration: { clientId: "oaiapp_test", subject: "user-sub-1", email: "learner@example.com", name: "Learner" },
    tokens: {
      accessToken: "access-token-initial",
      refreshToken: "refresh-token-initial",
      expiresAt: 1_000_000 + 60 * 60 * 1000,
      scopes: ["openid", "profile", "email", "offline_access", "chatgpt.tokens.use.direct"],
      idToken: "id-token-initial",
    },
    notice: null,
    welcomed: true,
    ...overrides,
  };
}

function streamingTextModel(text: string, onCall?: (options: Record<string, unknown>) => void): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: "chatgpt",
    modelId: "gpt-6.3-astra",
    doStream: async (options) => {
      onCall?.(options as unknown as Record<string, unknown>);
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "response-metadata", id: "resp-1", modelId: "gpt-6.3-astra-2026-11" },
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: text },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: { inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 100, text: 100, reasoning: 0 } },
            },
          ],
          chunkDelayInMs: null,
        }) as never,
      };
    },
  });
}

describe("chatgpt: models in the benchmark", () => {
  it("count as the openai family, so default judge selection picks Claude Sonnet 5.5", () => {
    expect(modelFamily("chatgpt:gpt-6.3-astra")).toBe("openai");
    expect(modelFamily("chatgpt:gpt-6-luna")).toBe("openai");
    expect(defaultJudgeModel(["chatgpt:gpt-6.3-astra"])).toEqual({ model: "openrouter:anthropic/claude-sonnet-5.5" });
    expect(unpinnedReason("chatgpt:gpt-6.3-astra")).toBeUndefined();
  });

  it("parse from the command line", () => {
    expect(parseArgs(["--models", "chatgpt:gpt-6.3-astra", "--effort", "medium", "--max-budget-usd", "1"])).toMatchObject({
      models: ["chatgpt:gpt-6.3-astra"],
      effort: "medium",
      maxBudgetUsd: 1,
    });
  });

  it("resolve through Mivra's registry with a mocked chatgptToken and send ADR-015 headers/options", async () => {
    let seenUrl = "";
    let seenHeaders: Headers | undefined;
    let seenBody: Record<string, unknown> | undefined;
    const mockFetch: typeof fetch = async (input, init) => {
      seenUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenHeaders = new Headers(init?.headers);
      seenBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      const sse = [
        `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-6.3-astra" } })}\n\n`,
        `event: response.output_item.added\ndata: ${JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "Hi!" })}\n\n`,
        `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Hi!", annotations: [] }] } })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", model: "gpt-6.3-astra", incomplete_details: null, usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } })}\n\n`,
      ].join("");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    };

    const tokenSpy = vi.fn(async () => "fake-chatgpt-access-token");
    const model = registryFor({}, { chatgptToken: tokenSpy, fetch: mockFetch }).languageModel("chatgpt:gpt-6.3-astra");
    expect(model.modelId).toBe("gpt-6.3-astra");

    const stream = streamText({
      model,
      system: "Be helpful.",
      prompt: "Hello",
      ...callOptionsFor({ model: "chatgpt:gpt-6.3-astra", effort: "medium" }),
    });
    expect(await stream.text).toBe("Hi!");
    expect(tokenSpy).toHaveBeenCalledTimes(1);
    expect(seenUrl).toBe("https://api.openai.com/v1/responses");
    expect(seenHeaders?.get("authorization")).toBe("Bearer fake-chatgpt-access-token");
    expect(seenHeaders?.has("openai-organization")).toBe(false);
    expect(seenHeaders?.has("openai-project")).toBe(false);
    expect(seenBody?.store).toBe(false);
    expect(seenBody?.stream).toBe(true);
    expect(Array.isArray(seenBody?.input)).toBe(true);
    expect((seenBody?.input as Array<{ role?: string }>)[0]?.role).toBe("developer");
  });

  it("fails clearly when registryFor has no chatgptToken", async () => {
    const model = registryFor({}).languageModel("chatgpt:gpt-6.3-astra");
    let streamError: unknown;
    const stream = streamText({
      model,
      prompt: "Hi",
      ...callOptionsFor({ model: "chatgpt:gpt-6.3-astra", effort: null }),
      onError: ({ error }) => {
        streamError = error;
      },
    });
    await expect(stream.text).rejects.toThrow();
    expect(streamError).toBeInstanceOf(ChatGptError);
    expect((streamError as Error).message).toMatch(/Sign in with ChatGPT/i);

    // And judgeTrial surfaces the real signed-out error rather than "No output generated".
    const rubric: RubricCriterion[] = [{ id: "clear", weight: "must", focus: "accuracy", criterion: "Clear?" }];
    const judgeResult = await judgeTrial(
      rubric,
      { learnerMessage: "Hi", history: [], memories: [], documents: [], steps: [{ text: "Hello", toolCalls: [] }], reply: "Hello" },
      { model: "chatgpt:gpt-6.3-astra", resolveModel: () => model },
    );
    expect(judgeResult.status).toBe("failed");
    expect(judgeResult.error).toMatch(/Sign in with ChatGPT/i);
    expect(judgeResult.usage.unknownCostCalls).toBe(0);
  });
});

describe("liveChatGptToken", () => {
  it("throws a clear ChatGptError when not signed in or chatgpt.json is missing", async () => {
    const emptyDir = mkdtempSync(join(tmpRoot, "signed-out-"));
    const token = liveChatGptToken({ MIVRA_DATA_DIR: emptyDir });
    await expect(token()).rejects.toThrow(ChatGptError);
    await expect(token()).rejects.toThrow(/mivra auth login chatgpt/i);

    writeFileSync(join(emptyDir, CHATGPT_FILE), JSON.stringify(chatGptSessionFile({ tokens: null })));
    await expect(token()).rejects.toThrow(/mivra auth login chatgpt/i);
  });

  it("returns an unexpired token without calling refresh or modifying chatgpt.json", async () => {
    const dir = mkdtempSync(join(tmpRoot, "valid-"));
    const original = `${JSON.stringify(chatGptSessionFile(), null, 2)}\n`;
    writeFileSync(join(dir, CHATGPT_FILE), original);
    const refresh = vi.fn();
    const token = liveChatGptToken({ MIVRA_DATA_DIR: dir }, { clock: () => 1_000_000, oauth: { refresh } as unknown as OAuthClient });
    expect(await token()).toBe("access-token-initial");
    expect(refresh).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, CHATGPT_FILE), "utf8")).toBe(original);
  });

  it("refreshes an expiring token once under concurrent calls and saves the rotated tokens atomically", async () => {
    const dir = mkdtempSync(join(tmpRoot, "refresh-"));
    const now = 1_000_000;
    writeFileSync(
      join(dir, CHATGPT_FILE),
      JSON.stringify(chatGptSessionFile({ tokens: { ...chatGptSessionFile().tokens!, expiresAt: now + 60_000 } })),
    );
    const refresh = vi.fn(async () => ({
      accessToken: "access-token-refreshed",
      refreshToken: "refresh-token-rotated",
      expiresAt: now + 3_600_000,
      scopes: ["openid", "profile", "email", "offline_access", "chatgpt.tokens.use.direct"],
      idToken: "id-token-initial",
    }));
    const token = liveChatGptToken({ MIVRA_DATA_DIR: dir }, { clock: () => now, oauth: { refresh } as unknown as OAuthClient });

    const [first, second] = await Promise.all([token(), token()]);
    expect(first).toBe("access-token-refreshed");
    expect(second).toBe("access-token-refreshed");
    expect(refresh).toHaveBeenCalledTimes(1);

    const saved = JSON.parse(readFileSync(join(dir, CHATGPT_FILE), "utf8")) as ChatGptFile;
    expect(saved.tokens?.accessToken).toBe("access-token-refreshed");
    expect(saved.tokens?.refreshToken).toBe("refresh-token-rotated");
  });

  it("coordinates refreshes across two independent sessions sharing the same file store without clearing or revoking rotated tokens", async () => {
    const dir = mkdtempSync(join(tmpRoot, "cross-proc-"));
    const now = 1_000_000;
    writeFileSync(
      join(dir, CHATGPT_FILE),
      JSON.stringify(chatGptSessionFile({ tokens: { ...chatGptSessionFile().tokens!, expiresAt: now + 60_000 } })),
    );
    const refresh = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        accessToken: "access-token-shared-refresh",
        refreshToken: "refresh-token-shared-rotated",
        expiresAt: now + 3_600_000,
        scopes: ["openid", "profile", "email", "offline_access", "chatgpt.tokens.use.direct"],
        idToken: "id-token-initial",
      };
    });
    const revoke = vi.fn(async () => true);
    const oauth = { refresh, revoke } as unknown as OAuthClient;
    const sessionA = createChatGptSession({ store: chatGptFileStore(dir), clock: () => now, oauth });
    const sessionB = createChatGptSession({ store: chatGptFileStore(dir), clock: () => now, oauth });

    const [tokenA, tokenB] = await Promise.all([sessionA.accessToken(), sessionB.accessToken()]);
    expect(tokenA).toBe("access-token-shared-refresh");
    expect(tokenB).toBe("access-token-shared-refresh");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();

    const saved = JSON.parse(readFileSync(join(dir, CHATGPT_FILE), "utf8")) as ChatGptFile;
    expect(saved.tokens?.accessToken).toBe("access-token-shared-refresh");
    expect(saved.tokens?.refreshToken).toBe("refresh-token-shared-rotated");
    expect(existsSync(join(dir, `${CHATGPT_FILE}.refresh.lock`))).toBe(false);
  });

  it("recovers from a stale refresh lock left by a dead process", async () => {
    const dir = mkdtempSync(join(tmpRoot, "stale-lock-"));
    const now = 1_000_000;
    writeFileSync(
      join(dir, CHATGPT_FILE),
      JSON.stringify(chatGptSessionFile({ tokens: { ...chatGptSessionFile().tokens!, expiresAt: now + 60_000 } })),
    );
    writeFileSync(join(dir, `${CHATGPT_FILE}.refresh.lock`), JSON.stringify({ pid: 999_999_999, token: "dead-owner" }));
    const refresh = vi.fn(async () => ({
      accessToken: "access-token-after-stale",
      refreshToken: "refresh-token-after-stale",
      expiresAt: now + 3_600_000,
      scopes: ["openid", "profile", "email", "offline_access", "chatgpt.tokens.use.direct"],
      idToken: "id-token-initial",
    }));
    const token = liveChatGptToken({ MIVRA_DATA_DIR: dir }, { clock: () => now, oauth: { refresh } as unknown as OAuthClient });
    expect(await token()).toBe("access-token-after-stale");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, `${CHATGPT_FILE}.refresh.lock`))).toBe(false);
  });
});

describe("chatgpt: plan-covered $0 cost accounting and runner integration", () => {
  it("records $0 API cost and 0 unknownCostCalls in runTrial, even with or without catalog apiPrice", async () => {
    const id = "chatgpt:gpt-6.3-astra";
    const spec = { model: id, effort: "medium" as const, trial: 1 };

    const withoutCatalog = await runTrial(benchCase([]), spec, { resolveModel: () => scriptedModel([{ text: "Hello!" }]), runCases, tmpRoot });
    expect(withoutCatalog.status).toBe("completed");
    expect(withoutCatalog.pass).toBe(true);
    expect(withoutCatalog.usage).toEqual({ calls: 1, inputTokens: 1200, outputTokens: 300, costUsd: 0, unknownCostCalls: 0 });

    const catalog: ModelCatalog = {
      list: async () => ({
        models: [{ id, name: "GPT-6.3 Astra", contextLength: 200_000, price: null, apiPrice: { input: 10, output: 20 }, reasoning: { efforts: ["low", "medium", "high"], defaultEffort: "medium" } }],
        state: "fresh",
      }),
    };
    const withCatalog = await runTrial(benchCase([]), spec, { resolveModel: () => scriptedModel([{ text: "Hello!" }]), runCases, tmpRoot, catalog });
    expect(withCatalog.status).toBe("completed");
    expect(withCatalog.usage).toEqual({ calls: 1, inputTokens: 1200, outputTokens: 300, costUsd: 0, unknownCostCalls: 0 });
  });

  it("does not trip --max-budget-usd on chatgpt: tutor calls, while still charging paid API judge calls", async () => {
    const id = "chatgpt:gpt-6.3-astra";
    const rubric: RubricCriterion[] = [{ id: "clear", weight: "must", focus: "accuracy", criterion: "Did the tutor greet clearly?" }];
    const cases = [benchCase([], { id: "contract/one", rubric }), benchCase([], { id: "contract/two", rubric })];

    // Without a paid judge, ChatGPT tutor calls cost $0 and never exhaust a $0.01 budget.
    const tutorOnly = await runMatrix({
      cases,
      models: [id],
      effort: null,
      maxBudgetUsd: 0.01,
      resolveModel: () => scriptedModel([{ text: "Hello!" }]),
      runCases,
      tmpRoot,
    });
    expect(tutorOnly.budgetExhausted).toBe(false);
    expect(tutorOnly.trials.every((t) => t.status === "completed")).toBe(true);
    expect(tutorOnly.trials.every((t) => t.usage.costUsd === 0 && t.usage.unknownCostCalls === 0)).toBe(true);

    // With a paid API judge ($10/M in, $20/M out -> 2000 in + 200 out = $0.024 > $0.01), the judge exhausts the budget after trial 1.
    const withPaidJudge = await runMatrix({
      cases,
      models: [id],
      effort: null,
      maxBudgetUsd: 0.01,
      resolveModel: () => scriptedModel([{ text: "Hello!" }]),
      judge: {
        model: "openrouter:anthropic/claude-sonnet-5.5",
        resolveModel: () => scriptedJudge((ids) => ({ verdicts: ids.map((cid) => ({ id: cid, pass: true, evidence: "Clear." })) })),
        prices: { "openrouter:anthropic/claude-sonnet-5.5": { input: 10, output: 20 } },
      },
      runCases,
      tmpRoot,
    });
    expect(withPaidJudge.budgetExhausted).toBe(true);
    expect(withPaidJudge.budgetStopReason).toContain("Budget of $0.01 spent");
    expect(withPaidJudge.trials[0]?.status).toBe("completed");
    expect(withPaidJudge.trials[0]?.usage).toMatchObject({ costUsd: 0, unknownCostCalls: 0 });
    expect(withPaidJudge.trials[0]?.judge?.status).toBe("judged");
    expect(withPaidJudge.trials[0]?.judge?.usage.costUsd).toBeCloseTo(0.024, 6);
    expect(withPaidJudge.trials[1]?.status).toBe("skipped");
  });

  it("prices chatgpt: judge and simulator calls as $0 and streams with ADR-015 options", async () => {
    const usage = await pricedUsage(
      { model: "chatgpt:gpt-6.3-astra" },
      { inputTokens: 2000, outputTokens: 200, totalTokens: 2200, inputTokenDetails: { noCacheTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 }, outputTokenDetails: { textTokens: 200, reasoningTokens: 0 } },
      undefined,
    );
    expect(usage).toEqual({ calls: 1, inputTokens: 2000, outputTokens: 200, costUsd: 0, unknownCostCalls: 0 });

    let judgeCallOpts: Record<string, unknown> | undefined;
    const rubric: RubricCriterion[] = [{ id: "clear", weight: "must", focus: "accuracy", criterion: "Did the tutor greet clearly?" }];
    const judgeResult = await judgeTrial(
      rubric,
      { learnerMessage: "Hi", history: [], memories: [], documents: [], steps: [{ text: "Hello!", toolCalls: [] }], reply: "Hello!" },
      {
        model: "chatgpt:gpt-6.3-astra",
        resolveModel: () =>
          streamingTextModel(JSON.stringify({ verdicts: [{ id: "clear", pass: true, evidence: "Said hello." }] }), (opts) => {
            judgeCallOpts = opts;
          }),
      },
    );
    expect(judgeResult.status).toBe("judged");
    expect(judgeResult.usage).toEqual({ calls: 1, inputTokens: 1000, outputTokens: 100, costUsd: 0, unknownCostCalls: 0 });
    expect(judgeCallOpts?.temperature).toBeUndefined();
    expect((judgeCallOpts?.providerOptions as { openai?: { store?: boolean; systemMessageMode?: string } })?.openai).toEqual({
      store: false,
      systemMessageMode: "developer",
    });

    // Tier 2 simulated trial with chatgpt: tutor and chatgpt: simulator under a $0.01 budget.
    const simCase: SimulatedCase = {
      id: "contract/chatgpt-sim",
      tier: 2,
      pillar: "contract",
      title: "ChatGPT Tier 2 test",
      seed: {},
      input: {
        mode: "simulated-learner",
        persona: { name: "Alex", goal: "Learn loops", hiddenMisconception: "None", answers: [] },
        script: [{ do: "say", text: "Can you explain for loops?" }],
        maxTurns: 3,
      },
      checks: [],
      reference: [() => [{ text: "Sure! A for loop repeats a block of code." }]],
    };
    const budget = new Budget(0.01);
    const simTrial = await runSimulatedTrial(simCase, { model: "chatgpt:gpt-6.3-astra", effort: null, trial: 1 }, {
      budget,
      simModel: "chatgpt:gpt-6.3-astra",
      resolveSimulatedModel: () => scriptedModel([{ text: "Sure! A for loop repeats a block of code." }]),
      resolveSimModel: () => streamingTextModel("Can you explain for loops?"),
      runCases,
      tmpRoot,
    });
    expect(simTrial.status).toBe("completed");
    expect(simTrial.usage).toMatchObject({ calls: 1, costUsd: 0, unknownCostCalls: 0 });
    expect(simTrial.simulator?.usage).toMatchObject({ calls: 1, costUsd: 0, unknownCostCalls: 0 });
    expect(budget.stopReason).toBeUndefined();
    expect(budget.spent).toBe(0);
  });

  it("preserves ADR-015 usage-limit guidance in judgeTrial and runSimulatedTrial", async () => {
    const usageLimitError = new APICallError({
      message: "Raw 429 from OpenAI",
      url: "https://api.openai.com/v1/responses",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: JSON.stringify({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "Raw provider message" } }),
    });
    const failingModel = new MockLanguageModelV4({
      provider: "chatgpt",
      modelId: "gpt-6.3-astra",
      doStream: async () => {
        throw usageLimitError;
      },
    });

    const rubric: RubricCriterion[] = [{ id: "clear", weight: "must", focus: "accuracy", criterion: "Clear?" }];
    const judgeResult = await judgeTrial(
      rubric,
      { learnerMessage: "Hi", history: [], memories: [], documents: [], steps: [{ text: "Hello", toolCalls: [] }], reply: "Hello" },
      { model: "chatgpt:gpt-6.3-astra", resolveModel: () => failingModel },
    );
    expect(judgeResult.status).toBe("failed");
    expect(judgeResult.error).toBe(CHATGPT_USAGE_LIMIT_ERROR);
    expect(judgeResult.usage.unknownCostCalls).toBe(0);

    const simCase: SimulatedCase = {
      id: "contract/chatgpt-sim-limit",
      tier: 2,
      pillar: "contract",
      title: "ChatGPT usage-limit test",
      seed: {},
      input: {
        mode: "simulated-learner",
        persona: { name: "Alex", goal: "Learn loops", hiddenMisconception: "None", answers: [] },
        script: [{ do: "say", text: "Can you explain for loops?" }],
        maxTurns: 3,
      },
      checks: [],
      reference: [() => [{ text: "Sure!" }]],
    };
    const simTrial = await runSimulatedTrial(simCase, { model: "chatgpt:gpt-6.3-astra", effort: null, trial: 1 }, {
      simModel: "chatgpt:gpt-6.3-astra",
      resolveSimulatedModel: () => scriptedModel([{ text: "Sure!" }]),
      resolveSimModel: () => failingModel,
      runCases,
      tmpRoot,
    });
    expect(simTrial.status).toBe("invalid");
    expect(simTrial.error).toContain(CHATGPT_USAGE_LIMIT_ERROR);
    expect(simTrial.simulator?.protocolErrors[0]).toContain(CHATGPT_USAGE_LIMIT_ERROR);
    expect(simTrial.simulator?.usage.unknownCostCalls).toBe(0);
  });
});
