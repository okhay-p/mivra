import { homedir } from "node:os";
import { join } from "node:path";
import { createCredentialStore, createRegistry, type ProviderKeys } from "@mivra/server/eval-runtime";

/**
 * The API keys live runs use, as the app finds them (ADR-013): each provider's environment variable
 * (OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY), else the key
 * saved with `mivra auth set` in `credentials.json` under MIVRA_DATA_DIR (default ~/.mivra). The file is only read.
 */
export function liveKeys(env: NodeJS.ProcessEnv = process.env): ProviderKeys {
  return createCredentialStore({ dataDir: env.MIVRA_DATA_DIR ?? join(homedir(), ".mivra"), env }).keys();
}

/** Mivra's provider registry with `keys`. */
export const registryFor = (keys: ProviderKeys) =>
  createRegistry({ openrouterApiKey: keys.openrouter, anthropicApiKey: keys.anthropic, openaiApiKey: keys.openai, googleApiKey: keys.google });

let shared: ReturnType<typeof createRegistry> | undefined;

/** One registry for the whole run, built from `liveKeys()` the first time a live model is needed. */
export function liveRegistry(): ReturnType<typeof createRegistry> {
  shared ??= registryFor(liveKeys());
  return shared;
}
