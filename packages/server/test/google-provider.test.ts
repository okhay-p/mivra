import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stepCountIs, streamText, tool } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CREDENTIALS_FILE, createCredentialStore, memoryCredentials, providerEnvSource } from "../src/credentials.js";
import { callOptionsFor, createRegistry, geminiLowestIsLow, resolveModel } from "../src/model.js";
import { createProviderCatalog, describeGoogleModels, parseGoogleModels, parseOpenRouterModels } from "../src/models/catalog.js";
import { checkProviderKey } from "../src/models/key-check.js";
import { defaultSelectionFor } from "../src/models/selection.js";
import { BUILT_IN_PROVIDERS, providerOf } from "../src/usage/accounting.js";

const KEY = "AIzaSy-test-0123456789abcdWXYZ";
const GEMINI = "https://generativelanguage.googleapis.com/v1beta";

/** One streamed Gemini chunk, as `streamGenerateContent?alt=sse` sends it. */
const geminiChunk = (parts: object[], finishReason?: string) =>
  `data: ${JSON.stringify({
    candidates: [{ content: { role: "model", parts }, ...(finishReason ? { finishReason } : {}) }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
  })}\n\n`;
const sse = (body: string) => new Response(body, { headers: { "content-type": "text/event-stream" } });

interface Seen {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}
const recorder = (respond: (n: number) => Response) => {
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return respond(seen.length);
  };
  return { seen, fetch };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("google: models", () => {
  it("resolves google:<model-id> to Gemini through the registry", () => {
    const model = resolveModel("google:gemini-4-neon", createRegistry({ googleApiKey: "k" }));
    expect(typeof model === "object" && model.provider).toMatch(/^google/);
    expect(typeof model === "object" && model.modelId).toBe("gemini-4-neon");
  });

  it("streams from Gemini with the saved key in a header, never the URL", async () => {
    const { seen, fetch } = recorder(() => sse(geminiChunk([{ text: "Hello from Gemini" }], "STOP")));
    const result = streamText({ model: resolveModel("google:gemini-4-neon", createRegistry({ googleApiKey: KEY, fetch })), prompt: "hi" });
    expect(await result.text).toBe("Hello from Gemini");
    expect(seen[0]?.url).toBe(`${GEMINI}/models/gemini-4-neon:streamGenerateContent?alt=sse`);
    expect(seen[0]?.headers.get("x-goog-api-key")).toBe(KEY);
    expect(seen[0]?.url).not.toContain(KEY);
  });

  it("reads GEMINI_API_KEY, else GOOGLE_GENERATIVE_AI_API_KEY, when no key is passed", async () => {
    const send = async () => {
      const { seen, fetch } = recorder(() => sse(geminiChunk([{ text: "ok" }], "STOP")));
      await streamText({ model: resolveModel("google:gemini-4-neon", createRegistry({ fetch })), prompt: "hi" }).text;
      return seen[0]?.headers.get("x-goog-api-key");
    };
    vi.stubEnv("GEMINI_API_KEY", "gemini-env-key");
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "sdk-env-key");
    expect(await send()).toBe("gemini-env-key");
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(await send()).toBe("sdk-env-key");
  });

  it("runs tool calls and hands Gemini's thought signature back on the next step", async () => {
    const { seen, fetch } = recorder((n) =>
      sse(n === 1
        ? geminiChunk([{ text: "Let me think.", thought: true, thoughtSignature: "sig-thought" }, { functionCall: { name: "ask_check", args: { question: "q?" } }, thoughtSignature: "sig-call" }], "STOP")
        : geminiChunk([{ text: "after tool" }], "STOP")),
    );
    let executedWith: unknown;
    const result = streamText({
      model: resolveModel("google:gemini-4-neon", createRegistry({ googleApiKey: KEY, fetch })),
      ...callOptionsFor({ model: "google:gemini-4-neon", effort: "high" }),
      prompt: "quiz me",
      tools: {
        ask_check: tool({
          inputSchema: z.object({ question: z.string() }),
          execute: async (input) => {
            executedWith = input;
            return { shown: true };
          },
        }),
      },
      stopWhen: stepCountIs(2),
    });
    expect(await result.text).toBe("after tool");
    expect(executedWith).toEqual({ question: "q?" });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.body.tools).toMatchObject([{ functionDeclarations: [{ name: "ask_check" }] }]);
    const replayed = JSON.stringify(seen[1]?.body.contents);
    expect(replayed).toContain('"thoughtSignature":"sig-call"');
    expect(replayed).toContain('"functionResponse"');
    // Both steps think at the selected level and return their thoughts.
    for (const request of seen) expect((request.body.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingLevel: "high", includeThoughts: true });
  });

  it("maps every effort level onto Gemini's thinking config, and sends none by default", async () => {
    const { seen, fetch } = recorder(() => sse(geminiChunk([{ text: "ok" }], "STOP")));
    const registry = createRegistry({ googleApiKey: KEY, fetch });
    const thinking = async (model: string, effort: Parameters<typeof callOptionsFor>[0]["effort"]) => {
      await streamText({ model: resolveModel(model, registry), ...callOptionsFor({ model, effort }), prompt: "hi" }).text;
      return (seen.at(-1)!.body.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig;
    };
    // Gemini 3 and later take a thinking level; "max" and "xhigh" are its highest, "none" its lowest.
    expect(await thinking("google:gemini-4-neon", "low")).toEqual({ thinkingLevel: "low", includeThoughts: true });
    expect(await thinking("google:gemini-4-neon", "medium")).toEqual({ thinkingLevel: "medium", includeThoughts: true });
    expect(await thinking("google:gemini-4-neon", "max")).toEqual({ thinkingLevel: "high", includeThoughts: true });
    // A model whose lowest level is "low" never gets "minimal", which Google rejects with a 400.
    expect(await thinking("google:gemini-4-neon", "none")).toEqual({ thinkingLevel: "low" });
    expect(await thinking("google:gemini-4-neon", "minimal")).toEqual({ thinkingLevel: "low", includeThoughts: true });
    expect(await thinking("google:gemini-4-hydrogen", "none")).toEqual({ thinkingLevel: "low" });
    expect(await thinking("google:gemini-3-pro-preview", "minimal")).toEqual({ thinkingLevel: "low", includeThoughts: true });
    expect(await thinking("google:gemini-3.8-flash", "none")).toEqual({ thinkingLevel: "low" });
    // One that has "minimal" gets it.
    expect(await thinking("google:gemini-4-carbon", "none")).toEqual({ thinkingLevel: "minimal" });
    expect(await thinking("google:gemini-3.5-flash", "minimal")).toEqual({ thinkingLevel: "minimal", includeThoughts: true });
    expect(await thinking("google:gemini-3.1-flash-lite-preview", "none")).toEqual({ thinkingLevel: "minimal" });
    // Older models take a token budget, and "none" turns thinking off.
    expect(await thinking("google:gemini-2.5-flash", "none")).toEqual({ thinkingBudget: 0 });
    expect(await thinking("google:gemini-2.5-flash", "high")).toMatchObject({ thinkingBudget: expect.any(Number), includeThoughts: true });
    expect(await thinking("google:gemini-4-neon", null)).toBeUndefined();
  });

  it("knows which Gemini models think no lower than \"low\"", () => {
    for (const id of ["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-neon-preview-11-2026", "gemini-3-pro-preview", "gemini-3.1-pro-preview", "gemini-3.7-flash", "gemini-3.8-flash", "gemini-flash-latest"]) {
      expect(geminiLowestIsLow(id), id).toBe(true);
    }
    for (const id of ["gemini-4-carbon", "gemini-4-argon", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3-flash-preview", "gemini-3.1-flash-lite-preview", "gemini-flash-lite-latest", "gemini-2.5-pro", "gemini-2.5-flash"]) {
      expect(geminiLowestIsLow(id), id).toBe(false);
    }
  });

  it("builds call options without touching other providers", () => {
    expect(callOptionsFor({ model: "google:gemini-4-neon", effort: null })).toEqual({});
    expect(callOptionsFor({ model: "google:gemini-4-neon", effort: "high" })).toEqual({
      reasoning: "high",
      providerOptions: { google: { thinkingConfig: { includeThoughts: true } } },
    });
    expect(callOptionsFor({ model: "google:gemini-4-carbon", effort: "none" })).toEqual({ reasoning: "none" });
    expect(callOptionsFor({ model: "google:gemini-4-neon", effort: "none" })).toEqual({ providerOptions: { google: { thinkingConfig: { thinkingLevel: "low" } } } });
    expect(callOptionsFor({ model: "openrouter:google/gemini-4-neon", effort: "high" })).toEqual({ providerOptions: { openrouter: { reasoning: { effort: "high" } } } });
  });
});

describe("the Google key", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "mivra-google-"));
    dirs.push(dir);
    return dir;
  };

  it("is saved as `google`, and GEMINI_API_KEY, then GOOGLE_GENERATIVE_AI_API_KEY, takes precedence", () => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, CREDENTIALS_FILE), JSON.stringify({ keys: { google: "saved-google-key-1234" } }));
    expect(createCredentialStore({ dataDir, env: {} }).keys()).toEqual({ google: "saved-google-key-1234" });

    const sdkVar = createCredentialStore({ dataDir, env: { GOOGLE_GENERATIVE_AI_API_KEY: "sdk-var-key-abcd" } });
    expect(sdkVar.keys()).toEqual({ google: "sdk-var-key-abcd" });
    expect(sdkVar.views().find((v) => v.id === "google")).toEqual({ id: "google", label: "Google", source: "env", hint: "abcd", envVar: "GOOGLE_GENERATIVE_AI_API_KEY" });
    expect(sdkVar.set("google", KEY)).toEqual({ ok: false, reason: "env" });
    expect(sdkVar.remove("google")).toBe("env");

    const both = createCredentialStore({ dataDir, env: { GEMINI_API_KEY: KEY, GOOGLE_GENERATIVE_AI_API_KEY: "sdk-var-key-abcd" } });
    expect(both.keys()).toEqual({ google: KEY });
    expect(both.views().find((v) => v.id === "google")?.envVar).toBe("GEMINI_API_KEY");
    // A blank variable doesn't count.
    expect(createCredentialStore({ dataDir, env: { GEMINI_API_KEY: "  " } }).keys()).toEqual({ google: "saved-google-key-1234" });
  });

  it("can be set and removed like the other providers' keys", () => {
    const store = createCredentialStore({ dataDir: tempDir(), env: {} });
    expect(store.set("google", KEY)).toEqual({ ok: true });
    expect(store.views().find((v) => v.id === "google")).toEqual({ id: "google", label: "Google", source: "saved", hint: "WXYZ" });
    expect(store.remove("google")).toBe(true);
    expect(store.keys()).toEqual({});
    expect(memoryCredentials({ env: { google: KEY } }).views().find((v) => v.id === "google")?.envVar).toBe("GEMINI_API_KEY");
  });

  it("names the variable it comes from", () => {
    expect(providerEnvSource("google", { GOOGLE_GENERATIVE_AI_API_KEY: "x" })).toBe("GOOGLE_GENERATIVE_AI_API_KEY");
    expect(providerEnvSource("google", { GEMINI_API_KEY: "y", GOOGLE_GENERATIVE_AI_API_KEY: "x" })).toBe("GEMINI_API_KEY");
    expect(providerEnvSource("google", { GEMINI_API_KEY: "" })).toBeUndefined();
    expect(providerEnvSource("openai", { OPENAI_API_KEY: "z" })).toBe("OPENAI_API_KEY");
  });

  it("is checked against Google's model list, and a 400 means Google rejected it", async () => {
    const respond = (status: number) => vi.fn(async () => new Response("{}", { status }));
    const fetch = respond(200);
    expect(await checkProviderKey("google", KEY, { fetch })).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith(`${GEMINI}/models?pageSize=1`, expect.objectContaining({ headers: { "x-goog-api-key": KEY } }));
    expect(await checkProviderKey("google", KEY, { fetch: respond(400) })).toMatchObject({ ok: false, reason: "rejected" });
    expect(await checkProviderKey("google", KEY, { fetch: respond(403) })).toMatchObject({ ok: false, reason: "rejected" });
    expect(await checkProviderKey("google", KEY, { fetch: respond(503) })).toMatchObject({ ok: false, reason: "unreachable" });
    // Elsewhere a 400 isn't about the key.
    expect(await checkProviderKey("openai", KEY, { fetch: respond(400) })).toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("makes Gemini the default when it's the only key", () => {
    expect(defaultSelectionFor({ google: KEY })).toEqual({ model: "google:gemini-4-neon", effort: "high" });
    expect(defaultSelectionFor({ google: KEY, anthropic: "a" })).toEqual({ model: "anthropic:claude-sonnet-5-5", effort: "high" });
  });

  it("is accounted under Google", () => {
    expect(providerOf("google:gemini-4-neon")).toBe("google");
    expect(BUILT_IN_PROVIDERS.google).toBe("Google");
  });
});

const googleEntry = (id: string, extra: object = {}) => ({
  name: `models/${id}`,
  displayName: `Gemini ${id}`,
  inputTokenLimit: 1048576,
  supportedGenerationMethods: ["generateContent", "countTokens"],
  thinking: true,
  ...extra,
});

describe("Google's model list", () => {
  it("keeps Gemini chat models and skips embeddings, media, speech and broken entries", () => {
    const { models, next } = parseGoogleModels({
      models: [
        googleEntry("gemini-4-neon"),
        googleEntry("gemini-2.0-flash", { thinking: false, displayName: undefined }),
        googleEntry("gemini-embedding-002", { supportedGenerationMethods: ["embedContent"] }),
        googleEntry("gemini-3.8-flash-image"),
        googleEntry("gemini-3.8-flash-preview-tts"),
        googleEntry("gemini-3.8-flash-native-audio"),
        googleEntry("gemini-live-3.8"),
        googleEntry("imagen-5"),
        googleEntry("gemma-4-27b"),
        googleEntry("gemini-4-argon", { supportedGenerationMethods: ["predict"] }),
        googleEntry("gemini-4-neon"),
        { name: 42 },
        "nonsense",
      ],
      nextPageToken: "page-2",
    });
    expect(models).toEqual([
      { id: "gemini-4-neon", name: "Gemini gemini-4-neon", contextLength: 1048576, thinking: true },
      { id: "gemini-2.0-flash", name: "gemini-2.0-flash", contextLength: 1048576, thinking: false },
    ]);
    expect(next).toBe("page-2");
    expect(parseGoogleModels({}).models).toEqual([]);
    expect(() => parseGoogleModels({ models: "nope" })).toThrow();
  });

  it("describes a model by its OpenRouter counterpart when there is one, and by Google's list otherwise", () => {
    const openrouter = parseOpenRouterModels({
      data: [
        {
          id: "google/gemini-4-neon",
          name: "Google: Gemini 4 Neon",
          context_length: 2000000,
          pricing: { prompt: "0.00000125", completion: "0.00001", input_cache_read: "0.0000003" },
          supported_parameters: ["tools", "reasoning"],
          reasoning: { supported_efforts: ["low", "medium", "high", "xhigh"], default_effort: "high" },
        },
      ],
    });
    const described = describeGoogleModels(
      [
        { id: "gemini-4-neon", name: "Gemini 4 Neon", contextLength: 1048576, thinking: true },
        { id: "gemini-3.9-pro", name: "Gemini 3.9 Pro", contextLength: 1048576, thinking: true },
        { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash", contextLength: 1048576, thinking: false },
      ],
      openrouter,
    );
    expect(described).toEqual([
      {
        id: "google:gemini-4-neon",
        name: "Gemini 4 Neon",
        contextLength: 2000000,
        price: { input: 1.25, output: 10, cacheRead: 0.3 },
        reasoning: { efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
      },
      { id: "google:gemini-3.9-pro", name: "Gemini 3.9 Pro", contextLength: 1048576, price: null, reasoning: { efforts: ["low", "medium", "high"], defaultEffort: null } },
      { id: "google:gemini-2.0-flash", name: "Gemini 2.0 Flash", contextLength: 1048576, price: null, reasoning: null },
    ]);
  });

  const lists = (failing: string[] = []) => {
    const seen: { url: string; headers: Headers }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      seen.push({ url, headers: new Headers(init?.headers) });
      if (failing.some((host) => url.includes(host))) throw new Error("offline");
      if (url.includes("openrouter.ai")) {
        return Response.json({ data: [{ id: "google/gemini-4-neon", name: "Google: Gemini 4 Neon", pricing: { prompt: "0.000001", completion: "0.000002" }, supported_parameters: ["tools"] }] });
      }
      // Two pages.
      return url.includes("pageToken=")
        ? Response.json({ models: [googleEntry("gemini-3.8-flash")] })
        : Response.json({ models: [googleEntry("gemini-4-neon")], nextPageToken: "p2" });
    };
    return { seen, fetch };
  };

  it("lists Google's models when its key is set, paging through the list with the key in a header", async () => {
    const { seen, fetch } = lists();
    const catalog = await createProviderCatalog({ fetch, keys: { google: KEY } }).list();
    expect(catalog.state).toBe("fresh");
    expect(catalog.models.map((m) => m.id)).toEqual(["google:gemini-4-neon", "google:gemini-3.8-flash"]);
    expect(catalog.models[0]?.price).toEqual({ input: 1, output: 2 });
    const google = seen.filter((r) => r.url.startsWith(GEMINI));
    expect(google.map((r) => r.url)).toEqual([`${GEMINI}/models?pageSize=1000`, `${GEMINI}/models?pageSize=1000&pageToken=p2`]);
    expect(google.every((r) => r.headers.get("x-goog-api-key") === KEY && !r.url.includes(KEY))).toBe(true);
    // Without the key, Google isn't asked.
    const none = lists();
    expect((await createProviderCatalog({ fetch: none.fetch, keys: {} }).list()).models).toEqual([]);
    expect(none.seen.some((r) => r.url.startsWith(GEMINI))).toBe(false);
  });

  it("still lists Google's models, unpriced, when OpenRouter's list can't be loaded, and keeps the last good copy", async () => {
    const offline = await createProviderCatalog({ fetch: lists(["openrouter.ai"]).fetch, keys: { google: KEY } }).list();
    expect(offline.state).toBe("stale");
    expect(offline.models.map((m) => [m.id, m.price])).toEqual([["google:gemini-4-neon", null], ["google:gemini-3.8-flash", null]]);

    let saved: unknown;
    const persistFor = (source: string) => (source === "google" ? { load: () => saved, save: (models: unknown[]) => (saved = models) } : undefined);
    await createProviderCatalog({ fetch: lists().fetch, keys: { google: KEY }, persistFor }).list();
    const restarted = await createProviderCatalog({ fetch: lists(["googleapis.com"]).fetch, keys: { google: KEY }, persistFor }).list();
    expect(restarted.state).toBe("stale");
    expect(restarted.models.map((m) => m.id)).toEqual(["google:gemini-4-neon", "google:gemini-3.8-flash"]);
  });
});
