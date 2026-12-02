import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createProviderRegistry, type LanguageModel, type streamText } from "ai";
import { CHATGPT_API, ChatGptError } from "./chatgpt/oauth.js";

type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]["providerOptions"]>;

/** Every effort level OpenRouter accepts. Each model supports a subset, listed in the catalog. */
export const reasoningEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];

/** The model a run uses (ADR-012). A null effort leaves it to the model's default. */
export interface ModelSelection {
  model: string;
  effort: ReasoningEffort | null;
  /**
   * Set by the server for a run on a custom provider's model (issue #69): a fingerprint of the endpoint it calls.
   * Recorded with the run, never sent to a client, and never part of the saved selection.
   */
  endpoint?: string;
}

export interface RegistryOptions {
  /**
   * Each defaults to its environment variable: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, and for Google
   * GEMINI_API_KEY, else GOOGLE_GENERATIVE_AI_API_KEY.
   */
  openrouterApiKey?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  googleApiKey?: string;
  /** A fresh access token for the learner's ChatGPT sign-in (ADR-015). Without it, `chatgpt:` models fail. */
  chatgptToken?: () => Promise<string>;
  /** Override fetch, for tests. */
  fetch?: typeof fetch;
}

export function createRegistry(options: RegistryOptions = {}) {
  const openrouter = createOpenRouter({
    apiKey: options.openrouterApiKey,
    fetch: options.fetch,
    // "strict" is the setting OpenRouter recommends when talking to its own API.
    compatibility: "strict",
    // Shown in the OpenRouter dashboard's app attribution.
    appName: "Mivra",
    appUrl: "https://github.com/okhay-p/mivra",
  });
  // @openrouter/ai-sdk-provider 3.1.0 returns v4 models but its provider object doesn't declare
  // specificationVersion. The registry then treats it as a v2 provider and runs its models through a
  // v2→v4 adapter, which wraps finishReason twice. The SDK no longer sees "tool-calls", so tools never
  // execute. Declaring v4 makes the registry pass the provider through unchanged.
  Object.assign(openrouter, { specificationVersion: "v4" as const });

  const anthropic = createAnthropic({ apiKey: options.anthropicApiKey, fetch: options.fetch });
  const openai = createOpenAI({ apiKey: options.openaiApiKey, fetch: options.fetch });
  // The SDK only reads GOOGLE_GENERATIVE_AI_API_KEY itself; Google's own docs name GEMINI_API_KEY, so that comes first.
  const google = createGoogleGenerativeAI({
    apiKey: options.googleApiKey ?? (process.env.GEMINI_API_KEY?.trim() || undefined),
    fetch: options.fetch,
  });
  return createProviderRegistry({ anthropic, openai, google, openrouter, chatgpt: chatgptProvider(options) });
}

/**
 * ChatGPT models through the learner's plan (ADR-015): OpenAI's Responses API with a fresh OAuth access token
 * on every request. The base URL is fixed, never OPENAI_BASE_URL, so the token only ever goes to OpenAI.
 */
function chatgptProvider({ chatgptToken, fetch: fetchImpl = fetch }: RegistryOptions) {
  // Its models use the Responses API, the only one that takes ChatGPT tokens.
  return createOpenAI({
    // The fetch below replaces it; the SDK only needs a value so it doesn't look for OPENAI_API_KEY.
    apiKey: "chatgpt-sign-in",
    baseURL: CHATGPT_API,
    fetch: async (input, init) => {
      if (!chatgptToken) throw new ChatGptError("signed_out", "Sign in with ChatGPT under Model providers first.");
      const token = await chatgptToken();
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token}`);
      // A plan-backed request has no Platform organisation or project.
      headers.delete("openai-organization");
      headers.delete("openai-project");
      // A redirect could carry the token or the conversation to another origin.
      return fetchImpl(input, { ...init, headers, redirect: "error" });
    },
  });
}

const defaultRegistry = createRegistry();

type ModelId = `anthropic:${string}` | `openai:${string}` | `google:${string}` | `openrouter:${string}` | `chatgpt:${string}`;

/**
 * Resolves a "<provider>:<model-id>" string, e.g. "anthropic:claude-sonnet-5-5", "google:gemini-4-neon" or
 * "openrouter:anthropic/claude-sonnet-5.5". Only the first ":" separates the provider, so
 * OpenRouter ids such as "openrouter:meta-llama/llama-3.3-70b-instruct:free" work.
 */
export function resolveModel(id: string, registry = defaultRegistry): LanguageModel {
  return registry.languageModel(id as ModelId);
}

/** Per-call options for a selection: its effort, in the form each provider takes (ADR-012). */
export function callOptionsFor(selection: ModelSelection): { reasoning?: ReasoningEffort; providerOptions?: ProviderOptions; maxRetries?: number } {
  // The ChatGPT route stores nothing and rejects system-role items (ADR-015). Without stored responses the SDK
  // asks for encrypted reasoning, so a later turn can replay it.
  if (selection.model.startsWith("chatgpt:")) {
    // No automatic retries, as in OpenAI's own example: a usage limit comes back as a 429, and repeating it only
    // spends time and requests before the learner hears about it.
    return {
      ...(selection.effort ? { reasoning: selection.effort } : {}),
      providerOptions: { openai: { store: false, systemMessageMode: "developer" } },
      maxRetries: 0,
    };
  }
  if (!selection.effort) return {};
  // OpenRouter takes effort in its own request field; the AI SDK's `reasoning` option doesn't reach it.
  if (selection.model.startsWith("openrouter:")) return { providerOptions: { openrouter: { reasoning: { effort: selection.effort } } } };
  // Gemini: the SDK maps the level onto each model's own thinking setting: a thinkingLevel from Gemini 3 on ("none" is
  // the model's lowest, "xhigh" and "max" are "high"), a share of the thinking budget before (where "none" is 0).
  // Gemini returns its thoughts only when asked; they carry the thought signatures a later step replays (turn-runner.ts).
  if (selection.model.startsWith("google:")) {
    const thoughts = selection.effort === "none" ? {} : { includeThoughts: true };
    // The SDK's lowest level is "minimal", which a model whose lowest is "low" answers with a 400.
    if ((selection.effort === "none" || selection.effort === "minimal") && geminiLowestIsLow(selection.model.slice("google:".length))) {
      return { providerOptions: { google: { thinkingConfig: { thinkingLevel: "low", ...thoughts } } } };
    }
    return selection.effort === "none"
      ? { reasoning: "none" }
      : { reasoning: selection.effort, providerOptions: { google: { thinkingConfig: thoughts } } };
  }
  // Anthropic and OpenAI map the AI SDK's level onto their own settings (Anthropic's effort and adaptive thinking,
  // OpenAI's reasoningEffort).
  return { reasoning: selection.effort };
}

/**
 * Gemini models whose lowest thinking level is "low", not "minimal" (Google's thinking docs, as the AI SDK's model
 * table lists them): the Pro models from Gemini 3, Flash from 3.7 (not Flash-Lite), gemini-flash-latest, and Gemini 4
 * Neon and Hydrogen. Dated and preview variants count as their model.
 */
export function geminiLowestIsLow(modelId: string): boolean {
  const id = modelId.toLowerCase();
  const is = (base: string) => id === base || id.startsWith(`${base}-`);
  if (["gemini-4-neon", "gemini-4-hydrogen", "gemini-flash-latest"].some(is)) return true;
  const pro = /^gemini-(\d+)(?:\.\d+)?-pro(?:$|-)/.exec(id);
  if (pro) return Number(pro[1]) >= 3;
  const flash = /^gemini-(\d+)\.(\d+)-flash(?:$|-(?!lite(?:-|$)))/.exec(id);
  if (flash) return Number(flash[1]) > 3 || (Number(flash[1]) === 3 && Number(flash[2]) >= 7);
  return false;
}
