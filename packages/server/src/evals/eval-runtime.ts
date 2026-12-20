/**
 * The server internals the harness benchmark (`@mivra/evals`, issue #168) runs against, as one internal subpath
 * export: `@mivra/server/eval-runtime`. Nothing the published `mivra` package bundles imports this file, so none of it
 * (or anything only it pulls in) reaches `@okhay-p/mivra` (ADR-013). Keep it a thin barrel: benchmark logic lives in
 * `packages/evals`.
 */
export { createApp, type AppDeps } from "../app.js";
export { openDb, type Db } from "../db/client.js";
export * as schema from "../db/schema.js";
export { createRegistry, resolveModel, callOptionsFor, reasoningEfforts, type ModelSelection, type ReasoningEffort, type RegistryOptions } from "../model.js";
export { createProviderCatalog, type ModelCatalog } from "../models/catalog.js";
export { createCredentialStore, type ProviderKeys } from "../credentials.js";
export { ChatGptError, type OAuthClient } from "../chatgpt/oauth.js";
export { chatGptErrorText } from "../runtime/errors.js";
export {
  CHATGPT_FILE,
  chatGptFileStore,
  createChatGptSession,
  memoryChatGptStore,
  type ChatGptFile,
  type ChatGptFileStore,
  type ChatGptSession,
  type ChatGptSessionOptions,
} from "../chatgpt/session.js";
export {
  INSTRUCTIONS,
  assembleTurnContext,
  createTurnRunner,
  modelConversation,
  systemInstructions,
  type TurnContextSources,
  type TurnRunner,
  type TurnRunnerDeps,
} from "../runtime/turn-runner.js";
export { createCapabilityRegistry, type CapabilityRegistry, type Plugin, type TurnContext } from "../runtime/capabilities.js";
export { conceptKey } from "../runtime/learner-context.js";
export { coreCourse } from "../plugins/core-course.js";
export { coreLearning, createCoreLearning } from "../plugins/core-learning.js";
export { coreMemory } from "../plugins/core-memory.js";
export { coreNotes } from "../plugins/core-notes.js";
export { coreRoadmap } from "../plugins/core-roadmap.js";
export { runCasesInChild, type RunCases } from "../exercises/reference-check.js";
export { createSessionStore, type SessionStore } from "../store/session-store.js";
export { createKnowledgeStore, type KnowledgeStore } from "../store/knowledge-store.js";
export { createLessonStore } from "../store/lesson-store.js";
export { createNoteStore } from "../store/note-store.js";
export { createRoadmapStore, type RoadmapStore } from "../store/roadmap-store.js";
export { createUsageStore } from "../store/usage-store.js";
export { documentCitationRef, noteCitationRef, verifyCitations, verifyReplyCitations } from "../citations/citations.js";
export type { Extract, ExtractOptions } from "../documents/extract-in-child.js";
export { billingOf, callTokens, estimateCost, providerOf, reportedCost, summarise as summariseUsage, type UsageKind } from "../usage/accounting.js";
export { snapshotDatabase } from "./context-replay.js";
