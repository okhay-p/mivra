import { homedir } from "node:os";
import { join } from "node:path";
import {
  ChatGptError,
  chatGptFileStore,
  createChatGptSession,
  createCredentialStore,
  createRegistry,
  type ChatGptSession,
  type ChatGptSessionOptions,
  type ProviderKeys,
  type RegistryOptions,
} from "@mivra/server/eval-runtime";

const SIGNED_OUT_MESSAGE = "Not signed in with ChatGPT. Run `mivra auth login chatgpt` (or sign in under Model providers in Mivra) first.";

const dataDir = (env: NodeJS.ProcessEnv = process.env) => env.MIVRA_DATA_DIR ?? join(homedir(), ".mivra");

/**
 * The API keys live runs use, as the app finds them (ADR-013): each provider's environment variable
 * (OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY), else the key
 * saved with `mivra auth set` in `credentials.json` under MIVRA_DATA_DIR (default ~/.mivra). The file is only read.
 */
export function liveKeys(env: NodeJS.ProcessEnv = process.env): ProviderKeys {
  return createCredentialStore({ dataDir: dataDir(env), env }).keys();
}

/** Wraps a ChatGPT session's access-token getter with a clear CLI-friendly signed-out error. */
export function chatGptTokenFor(session: Pick<ChatGptSession, "accessToken">): () => Promise<string> {
  return async () => {
    try {
      return await session.accessToken();
    } catch (error) {
      if (error instanceof ChatGptError && error.code === "signed_out") {
        throw new ChatGptError("signed_out", SIGNED_OUT_MESSAGE);
      }
      throw error;
    }
  };
}

/**
 * A ChatGPT session backed by `chatgpt.json` under MIVRA_DATA_DIR (default ~/.mivra), using Mivra's own atomic
 * refresh and single-flight renewal logic (ADR-015).
 */
export function liveChatGptSession(env: NodeJS.ProcessEnv = process.env, options?: Omit<ChatGptSessionOptions, "store">): ChatGptSession {
  return createChatGptSession({ store: chatGptFileStore(dataDir(env)), ...options });
}

/** A token getter for the signed-in ChatGPT session under MIVRA_DATA_DIR (default ~/.mivra). */
export function liveChatGptToken(env: NodeJS.ProcessEnv = process.env, options?: Omit<ChatGptSessionOptions, "store">): () => Promise<string> {
  return chatGptTokenFor(liveChatGptSession(env, options));
}

export type RegistryForOptions = Pick<RegistryOptions, "chatgptToken" | "fetch">;

/** Mivra's provider registry with `keys` and optional ChatGPT token provider. */
export const registryFor = (keys: ProviderKeys, options: RegistryForOptions = {}) =>
  createRegistry({
    openrouterApiKey: keys.openrouter,
    anthropicApiKey: keys.anthropic,
    openaiApiKey: keys.openai,
    googleApiKey: keys.google,
    chatgptToken: options.chatgptToken,
    fetch: options.fetch,
  });

let sharedSession: ChatGptSession | undefined;
let sharedRegistry: ReturnType<typeof createRegistry> | undefined;

/** One ChatGPT session for the whole run, shared so catalog and model calls never race on token refresh. */
export function sharedChatGptSession(): ChatGptSession {
  sharedSession ??= liveChatGptSession();
  return sharedSession;
}

/** One registry for the whole run, built from `liveKeys()` and the shared ChatGPT session the first time a live model is needed. */
export function liveRegistry(): ReturnType<typeof createRegistry> {
  sharedRegistry ??= registryFor(liveKeys(), { chatgptToken: chatGptTokenFor(sharedChatGptSession()) });
  return sharedRegistry;
}
