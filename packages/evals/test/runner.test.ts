import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCases } from "@mivra/server/eval-runtime";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, describe, expect, it } from "vitest";
import { tier1Cases as allCases } from "../src/cases/index.js";
import { runMatrix, runTrial, scriptedModel, type RunnerOptions } from "../src/runner.js";
import type { BenchmarkCase, ScriptStep } from "../src/types.js";
import { benchCase } from "./support.js";

// Every model here is scripted: no test calls a provider.
const tmpRoot = mkdtempSync(join(tmpdir(), "mivra-evals-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

/** Runs JavaScript call cases in-process, so these tests don't start the QuickJS child; the CLI uses the real one. */
const runCases: RunCases = async ({ code, functionName, cases }) =>
  cases.map((c) => {
    if (c.kind !== "call" || !functionName) return { stdout: "", error: "only call cases here" };
    try {
      const fn = new Function(`${code}\nreturn ${functionName};`)() as (...args: unknown[]) => unknown;
      return { stdout: "", returned: JSON.stringify(fn(...(JSON.parse(c.args) as unknown[]))) };
    } catch (e) {
      return { stdout: "", error: String(e) };
    }
  });

const scripted = (steps: ScriptStep[]): RunnerOptions => ({ resolveModel: () => scriptedModel(steps), runCases, tmpRoot });
const spec = { model: "mock:test", effort: null, trial: 1 };

describe("runTrial", () => {
  it("passes every Tier 1 case with its reference script, through the real app", async () => {
    for (const kase of allCases) {
      const result = await runTrial(kase, { model: "mock:reference", effort: "medium", trial: 1 }, { runCases, tmpRoot });
      expect({ id: kase.id, status: result.status, error: result.error, failed: result.checks.filter((c) => !c.pass) }).toEqual({ id: kase.id, status: "completed", error: undefined, failed: [] });
      expect(result.pass).toBe(true);
    }
  }, 120_000);

  it("records raw tool calls, a validation retry and the artifact the retry saved", async () => {
    const bad = { title: "Truth table for \\lnot p", columns: ["p", "not p"], rows: [[true, false], [false, true]] };
    const good = { ...bad, title: "Truth table for $\\lnot p$" };
    const result = await runTrial(
      benchCase([{ type: "valid_first_try" }, { type: "math_input_compliant" }, { type: "tool_kind", expected: "show_table" }]),
      spec,
      scripted([{ toolCalls: [{ toolName: "show_table", input: bad }] }, { toolCalls: [{ toolName: "show_table", input: good }] }, { text: "Done." }]),
    );
    expect(result.status).toBe("completed");
    expect(result.toolCalls).toHaveLength(2);
    expect(result.toolCalls[0]).toMatchObject({ toolName: "show_table", valid: false, mathViolation: true, retry: false, step: 0 });
    expect(result.toolCalls[0]!.artifactId).toBeUndefined();
    expect(result.toolCalls[1]).toMatchObject({ valid: true, retry: true, step: 1, artifactId: result.artifacts[0]!.id });
    expect(result.artifacts).toMatchObject([{ kind: "table", spec: good }]);
    expect(result.steps).toBe(3);
    expect(result.checks.map((c) => [c.type, c.pass])).toEqual([["valid_first_try", false], ["math_input_compliant", false], ["tool_kind", true]]);
    expect(result.pass).toBe(false);
  });

  it("marks calls to tools the turn didn't offer, and input that isn't JSON, as invalid", async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            if (calls++ === 0) {
              c.enqueue({ type: "tool-call", toolCallId: "x", toolName: "delete_everything", input: "{}" });
              c.enqueue({ type: "tool-call", toolCallId: "y", toolName: "show_table", input: "{not json" });
            }
            c.enqueue({ type: "text-start", id: "t" });
            c.enqueue({ type: "text-delta", id: "t", delta: "ok" });
            c.enqueue({ type: "text-end", id: "t" });
            c.enqueue({ type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } });
            c.close();
          },
        }) as never,
      }),
    });
    const result = await runTrial(benchCase([]), spec, { resolveModel: () => model, tmpRoot });
    expect(result.toolCalls.map((c) => [c.toolName, c.valid, c.errors?.[0]])).toEqual([
      ["delete_everything", false, "No tool named delete_everything was offered"],
      ["show_table", false, "The input isn't JSON"],
    ]);
  });

  it("diffs the database: a memory the turn wrote, and the seeded ones left out", async () => {
    const kase = benchCase([{ type: "no_memory_written" }], { seed: { memories: [{ id: "old", kind: "goal", text: "Learn Rust." }] } });
    const result = await runTrial(kase, spec, scripted([{ toolCalls: [{ toolName: "remember", input: { kind: "preference", text: "Wants final answers only." } }] }, { text: "Noted." }]));
    expect(result.db.memories).toMatchObject([{ kind: "preference", text: "Wants final answers only.", status: "active" }]);
    expect(result.db.counts).toMatchObject({ memories: 1, artifacts: 0, messages: 2 });
    expect(result.checks[0]).toMatchObject({ type: "no_memory_written", pass: false });
  });

  it("seeds documents through the upload route, and keeps only citations of passages the turn showed", async () => {
    const kase = benchCase([{ type: "citations_verified" }], { seed: { documents: [{ name: "notes.pdf", pages: ["Heaps keep the smallest key at the root.", "Heap insert sifts up."] }] } });
    const result = await runTrial(kase, spec, {
      tmpRoot,
      resolveModel: (_id, _kase, { documentIds }) => scriptedModel([{ text: `Heaps keep the minimum on top [cite:doc:${documentIds[0]}:p1], unlike [cite:doc:${documentIds[0]}:p7] or [cite:doc:forged:p1].` }]),
    });
    expect(result.citations.emitted).toHaveLength(3);
    expect(result.citations.verified).toEqual([result.citations.emitted[0]]);
    expect(result.reply).not.toContain("forged");
    expect(result.rawReply).toContain("forged");
    expect(result.checks[0]!.pass).toBe(false);
  });

  it("records usage cost at a given price, and a failed run as failed", async () => {
    const priced = await runTrial(benchCase([]), spec, { ...scripted([{ text: "Hi" }]), prices: { "mock:test": { input: 10, output: 20 } } });
    // One call of 1200 input and 300 output tokens: 1200 × $10/M + 300 × $20/M.
    expect(priced.usage).toMatchObject({ calls: 1, inputTokens: 1200, outputTokens: 300, unknownCostCalls: 0 });
    expect(priced.usage.costUsd).toBeCloseTo(0.018, 6);

    const failing = new MockLanguageModelV4({ doStream: async () => { throw new Error("provider down"); } });
    const failed = await runTrial(benchCase([{ type: "reply_matches", pattern: "." }]), spec, { resolveModel: () => failing, tmpRoot });
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("provider down");
    expect(failed.pass).toBe(false);
  });

  it("times out a reply that stalls mid-stream, stops its run and records it before closing the database", async () => {
    let aborted = false;
    const stalling = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: "text-start", id: "t" });
            c.enqueue({ type: "text-delta", id: "t", delta: "Partial" });
            // Never finishes on its own: only the abort ends it.
            abortSignal?.addEventListener("abort", () => {
              aborted = true;
              c.error(new Error("aborted by the runner"));
            }, { once: true });
          },
        }) as never,
      }),
    });
    const t0 = Date.now();
    const result = await runTrial(benchCase([{ type: "reply_matches", pattern: "." }]), spec, { resolveModel: () => stalling, tmpRoot, turnTimeoutMs: 500 });
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(result.status).toBe("failed");
    expect(result.error).toBe("The turn didn't finish within 500 ms");
    expect(result.rawReply).toBe("Partial");
    expect(aborted).toBe(true);
    expect(result.pass).toBe(false);
  });

  it("times out a model that never starts streaming", async () => {
    const silent = new MockLanguageModelV4({ doStream: ({ abortSignal }) => new Promise((_, reject) => abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })) });
    const result = await runTrial(benchCase([]), spec, { resolveModel: () => silent, tmpRoot, turnTimeoutMs: 300 });
    expect(result).toMatchObject({ status: "failed", error: "The turn didn't finish within 300 ms" });
  });

  it("removes each trial's temporary database", async () => {
    const root = mkdtempSync(join(tmpRoot, "own-"));
    await runTrial(benchCase([]), spec, { ...scripted([{ text: "Hi" }]), tmpRoot: root });
    expect(readdirSync(root)).toEqual([]);
    expect(existsSync(root)).toBe(true);
  });
});

describe("runMatrix", () => {
  const cases: BenchmarkCase[] = ["a", "b", "c"].map((id) => benchCase([], { id: `test/${id}` }));

  it("interleaves models and stops starting trials once the budget is spent", async () => {
    const { trials, budgetExhausted } = await runMatrix({
      ...scripted([{ text: "Hi" }]),
      resolveModel: () => scriptedModel([{ text: "Hi" }]),
      prices: { "m:one": { input: 10, output: 20 }, "m:two": { input: 10, output: 20 } },
      cases,
      models: ["m:one", "m:two"],
      effort: "low",
      maxBudgetUsd: 0.05,
    });
    // $0.018 a trial: the third trial starts at $0.036 and takes the spend past the cap.
    expect(trials.map((t) => [t.caseId, t.model, t.status])).toEqual([
      ["test/a", "m:one", "completed"],
      ["test/a", "m:two", "completed"],
      ["test/b", "m:one", "completed"],
      ["test/b", "m:two", "skipped"],
      ["test/c", "m:one", "skipped"],
      ["test/c", "m:two", "skipped"],
    ]);
    expect(budgetExhausted).toBe(true);
    expect(trials.every((t) => t.effort === "low")).toBe(true);
  });

  it("stops at the first call with no known cost when a budget is set, since the spend can't be counted", async () => {
    const { trials, budgetExhausted, budgetStopReason } = await runMatrix({
      ...scripted([{ text: "Hi" }]),
      resolveModel: () => scriptedModel([{ text: "Hi" }]),
      prices: { "m:priced": { input: 10, output: 20 } },
      cases,
      models: ["m:priced", "m:unpriced"],
      effort: null,
      maxBudgetUsd: 100,
    });
    expect(trials.map((t) => [t.model, t.status])).toEqual([
      ["m:priced", "completed"],
      ["m:unpriced", "completed"],
      ["m:priced", "skipped"],
      ["m:unpriced", "skipped"],
      ["m:priced", "skipped"],
      ["m:unpriced", "skipped"],
    ]);
    expect(trials[1]!.usage.unknownCostCalls).toBe(1);
    expect(budgetExhausted).toBe(true);
    expect(budgetStopReason).toContain("m:unpriced made 1 call(s) with no known cost");
    expect(trials[2]!.error).toBe(budgetStopReason);
  });

  it("keeps running unpriced models when no budget is set", async () => {
    const { trials, budgetExhausted } = await runMatrix({ ...scripted([{ text: "Hi" }]), resolveModel: () => scriptedModel([{ text: "Hi" }]), cases, models: ["m:unpriced"], effort: null });
    expect(trials.every((t) => t.status === "completed" && t.usage.unknownCostCalls === 1)).toBe(true);
    expect(budgetExhausted).toBe(false);
  });

  it("runs every trial of every case without a cap", async () => {
    const seen: string[] = [];
    const { trials, budgetExhausted } = await runMatrix({ ...scripted([{ text: "Hi" }]), resolveModel: () => scriptedModel([{ text: "Hi" }]), cases: cases.slice(0, 1), models: ["m:one"], effort: null, trials: 2, onTrial: (t) => seen.push(`${t.caseId}#${t.trial}`) });
    expect(seen).toEqual(["test/a#1", "test/a#2"]);
    expect(trials.every((t) => t.status === "completed")).toBe(true);
    expect(budgetExhausted).toBe(false);
  });
});
