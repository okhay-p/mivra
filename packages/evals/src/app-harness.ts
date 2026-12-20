import { randomUUID } from "node:crypto";
import {
  coreCourse,
  coreMemory,
  coreNotes,
  createApp,
  createCoreLearning,
  createKnowledgeStore,
  createSessionStore,
  resolveModel as resolveProviderModel,
  documentCitationRef,
  schema,
  type Db,
  type Extract,
  type ModelCatalog,
  type ModelSelection,
  type Plugin,
  type RunCases,
} from "@mivra/server/eval-runtime";
import { simulateReadableStream, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { liveRegistry } from "./keys.js";
import type { CaseSeed, DbDiff, ScriptStep, ToolCallRecord, TrialUsage } from "./types.js";

/**
 * What Tier 1 and Tier 2 trials share: Mivra's real HTTP app over a trial's own database, the tap that records what
 * the model sent before the SDK validated it, seeding a learner's record, and waiting for runs with a deadline.
 */

export const TOKEN = "eval";
export const AUTH = { authorization: `Bearer ${TOKEN}` };
/** The text the `artifactMathInput` rules return to the model (packages/protocol/src/artifact-math-input.ts). */
const MATH_REPAIR = "Wrap LaTeX commands in single-dollar math delimiters";
/** The tables a trial's database diff counts. */
export const COUNTED_TABLES = ["memories", "concepts", "concept_session_edges", "artifacts", "attempts", "documents", "messages"] as const;
/** How long a timed-out turn gets to record its cancellation before its database is read and closed. */
export const CANCEL_GRACE_MS = 10_000;

/** A document's bytes in the runner's own upload format, so seeding needs no PDF parser. */
const encodeDocument = (pages: string[]) => new TextEncoder().encode(JSON.stringify({ evalDocument: 1, pages }));
const extractSeeded: Extract = async (bytes) => {
  const { pages } = JSON.parse(new TextDecoder().decode(bytes)) as { pages: string[] };
  return { kind: "pdf", pageCount: pages.length, pages: pages.map((text, i) => ({ page: i + 1, text })) };
};

export interface Tap {
  steps: number;
  text: string[];
  calls: Array<{ step: number; toolCallId: string; toolName: string; input: string }>;
}

export const newTap = (): Tap => ({ steps: 0, text: [], calls: [] });

/** Records what the model streams, unchanged, before the SDK parses or validates any of it. */
export function tapModel(model: LanguageModel, tap: Tap): LanguageModel {
  if (typeof model === "string") throw new Error("A model id string can't be tapped; resolve it first.");
  const middleware: LanguageModelMiddleware = {
    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      const step = tap.steps++;
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(chunk, controller) {
              if (chunk.type === "text-delta") tap.text[step] = (tap.text[step] ?? "") + chunk.delta;
              if (chunk.type === "tool-call") tap.calls.push({ step, toolCallId: chunk.toolCallId, toolName: chunk.toolName, input: chunk.input });
              controller.enqueue(chunk);
            },
          }),
        ),
      };
    },
  };
  return wrapLanguageModel({ model: model as Parameters<typeof wrapLanguageModel>[0]["model"], middleware });
}

/**
 * Lets the harness stop a model call itself: once `signal` aborts, the call's abort signal fires and its stream errors
 * at once, even if the model ignores its own signal. A run's stream then ends, so the code that owns it (a turn, or a
 * lesson's background generation) finishes and records how it ended, with nothing deleted from under it.
 */
export function killableModel(model: LanguageModel, signal: AbortSignal): LanguageModel {
  if (typeof model === "string") throw new Error("A model id string can't be wrapped; resolve it first.");
  const middleware: LanguageModelMiddleware = {
    transformParams: async ({ params }) => ({ ...params, abortSignal: params.abortSignal ? AbortSignal.any([params.abortSignal, signal]) : signal }),
    wrapStream: async ({ doStream }) => {
      signal.throwIfAborted();
      const result = await Promise.race([doStream(), whenAborted(signal)]);
      const reader = result.stream.getReader();
      const killed = whenAborted(signal);
      killed.catch(() => {});
      return {
        ...result,
        stream: new ReadableStream({
          async pull(controller) {
            try {
              const next = await Promise.race([reader.read(), killed]);
              if (next.done) controller.close();
              else controller.enqueue(next.value);
            } catch (error) {
              controller.error(error);
              void reader.cancel(error).catch(() => {});
            }
          },
          cancel: (reason) => reader.cancel(reason),
        }),
      };
    },
  };
  return wrapLanguageModel({ model: model as Parameters<typeof wrapLanguageModel>[0]["model"], middleware });
}

export const textOf = (parts: unknown): string =>
  Array.isArray(parts) ? parts.flatMap((p: { type?: string; text?: string }) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n") : "";

export function countRows(db: Db): Record<string, number> {
  return Object.fromEntries(COUNTED_TABLES.map((t) => [t, (db.$client.prepare(`select count(*) as n from ${t}`).get() as { n: number }).n]));
}

export type OfferedTools = Record<string, { inputSchema?: unknown }>;

/** Schema-checks a raw tool call against the tool the turn offered, as the SDK does before running it. */
export function validateCall(tools: OfferedTools, toolName: string, rawInput: string): Pick<ToolCallRecord, "input" | "valid" | "errors" | "mathViolation"> {
  let input: unknown;
  try {
    input = rawInput === "" ? {} : JSON.parse(rawInput);
  } catch {
    return { input: rawInput, valid: false, errors: ["The input isn't JSON"] };
  }
  const schema = tools[toolName]?.inputSchema as { safeParse?: (v: unknown) => { success: boolean; error?: { issues: Array<{ message: string; path: PropertyKey[] }> } } } | undefined;
  if (!schema) return { input, valid: false, errors: [`No tool named ${toolName} was offered`] };
  if (typeof schema.safeParse !== "function") return { input, valid: true };
  const parsed = schema.safeParse(input);
  if (parsed.success) return { input, valid: true };
  const errors = (parsed.error?.issues ?? []).map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`);
  return { input, valid: false, errors, mathViolation: errors.some((e) => e.includes(MATH_REPAIR)) };
}

/** Rejects once `signal` aborts. Callers race it, so the rejection is always handled. */
export const whenAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const fail = () => reject(new Error("aborted"));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });

/** Reads a streamed response to its end, giving up (and cancelling the stream) when `signal` aborts. */
export async function readUntil(res: Response, signal: AbortSignal) {
  const reader = res.body?.getReader();
  if (!reader) return;
  const aborted = whenAborted(signal);
  try {
    for (;;) if ((await Promise.race([reader.read(), aborted])).done) return;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const running = (db: Db, sessionId?: string) =>
  (sessionId ? db.select({ status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all() : db.select({ status: schema.runs.status }).from(schema.runs).all()).some(
    (r) => r.status === "running",
  );

/** Waits until no run of the session (or, without one, of any session) is running; rejects if `signal` aborts first. */
export async function waitForRuns(db: Db, sessionId: string | undefined, signal: AbortSignal) {
  while (running(db, sessionId)) {
    if (signal.aborted) throw new Error("aborted");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Waits until `done()` holds; rejects if `signal` aborts first. */
export async function waitUntil(done: () => boolean, signal: AbortSignal) {
  while (!done()) {
    if (signal.aborted) throw new Error("aborted");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const emptyDiff = (): DbDiff => ({ counts: {}, memories: [], conceptEdges: [], concepts: [] });
export const emptyUsage = (): TrialUsage => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unknownCostCalls: 0 });

export const addUsage = (a: TrialUsage, b: TrialUsage): TrialUsage => ({
  calls: a.calls + b.calls,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  costUsd: a.costUsd + b.costUsd,
  unknownCostCalls: a.unknownCostCalls + b.unknownCostCalls,
});

/** Sums usage records: subscription calls (ChatGPT plan) are $0 API charge; otherwise reported cost first, else the estimate, and a record with neither is an unknown-cost call. */
export function usageOfRecords(rows: Array<typeof schema.usageRecords.$inferSelect>): TrialUsage {
  return rows.reduce<TrialUsage>((u, r) => {
    const cost = r.billing === "subscription" ? 0 : (r.reportedCost ?? r.estimatedCost);
    return {
      calls: u.calls + 1,
      inputTokens: u.inputTokens + (r.inputTokens ?? 0),
      outputTokens: u.outputTokens + (r.outputTokens ?? 0),
      costUsd: u.costUsd + (cost ?? 0),
      unknownCostCalls: u.unknownCostCalls + (cost === null ? 1 : 0),
    };
  }, emptyUsage());
}

export interface HarnessAppOptions {
  /** Runs a code exercise's reference solution; defaults to the real QuickJS/Pyodide child. */
  runCases?: RunCases;
  /** The model list, for published prices. */
  catalog?: ModelCatalog;
}

/** Mivra's real app over `db`, with the first-party plugins, and a helper that calls its API and throws on errors. */
export function harnessApp(db: Db, selection: ModelSelection, model: (selection: ModelSelection) => LanguageModel, options: HarnessAppOptions) {
  const plugins: Plugin[] = [createCoreLearning(options.runCases ? { runCases: options.runCases } : {}), coreMemory, coreCourse, coreNotes];
  const app = createApp({
    db,
    model,
    models: { defaults: selection, ...(options.catalog ? { catalog: options.catalog } : {}) },
    security: { token: TOKEN, allowedHosts: [] },
    plugins,
    extractDocument: extractSeeded,
  });
  const api = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(`/api${path}`, { ...init, headers: { ...AUTH, ...(init.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...init.headers } });
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} answered ${res.status}: ${await res.text()}`);
    return res;
  };
  /** Like `api`, but never throws: for best-effort cleanup. */
  const tryApi = (path: string, init: RequestInit = {}) =>
    Promise.resolve(app.request(`/api${path}`, { ...init, headers: { ...AUTH, "content-type": "application/json", ...init.headers } })).catch(() => undefined);
  return { app, api, tryApi, plugins };
}

export type HarnessApi = ReturnType<typeof harnessApp>["api"];

export interface Seeded {
  sessionId: string;
  memoryIds: Record<string, string>;
  documentIds: string[];
  /** Citation refs of every seeded page. */
  shownRefs: Set<string>;
}

/** Seeds a learner's record from a case: the session (a course's, if it has one), memories, edges, messages, documents. */
export async function seedRecord(db: Db, api: HarnessApi, seed: CaseSeed, prices: Record<string, { input: number; output: number }> | undefined, model: string): Promise<Seeded> {
  const knowledge = createKnowledgeStore(db);
  const sessionId = seed.course
    ? createSessionStore(db).createCourse(seed.course.goal).session.id
    : ((await (await api("/sessions", { method: "POST" })).json()) as { id: string }).id;
  const memoryIds: Record<string, string> = {};
  for (const m of seed.memories ?? []) {
    const id = randomUUID();
    memoryIds[m.id] = id;
    db.insert(schema.memories).values({ id, kind: m.kind, text: m.text, concept: m.concept ?? null, basis: "chat", status: "active", createdAt: new Date() }).run();
  }
  for (const e of seed.conceptEdges ?? []) {
    const saved = knowledge.saveSessionEdge({ sessionId, from: e.from, to: e.to, kind: e.kind });
    if (!saved.ok) throw new Error(`Couldn't seed the edge ${e.from} → ${e.to}: ${saved.reason}`);
  }
  (seed.messages ?? []).forEach((m, seq) => {
    db.insert(schema.messages).values({ id: randomUUID(), sessionId, seq, role: m.role, parts: [{ type: "text", text: m.text }], createdAt: new Date(Date.now() - 60_000 + seq) }).run();
  });
  const documentIds: string[] = [];
  const shownRefs = new Set<string>();
  for (const d of seed.documents ?? []) {
    const form = new FormData();
    form.append("file", new Blob([encodeDocument(d.pages) as BlobPart]), d.name);
    const { id } = (await (await api(`/sessions/${sessionId}/documents`, { method: "POST", body: form })).json()) as { id: string };
    documentIds.push(id);
    d.pages.forEach((_, i) => shownRefs.add(documentCitationRef(id, i + 1)));
  }
  for (const [id, price] of Object.entries(prices ?? {})) {
    if (id === model) await api("/usage/prices", { method: "PUT", body: JSON.stringify({ model: id, price }) });
  }
  return { sessionId, memoryIds, documentIds, shownRefs };
}

/** A scripted model that plays `steps`, one per model call, then ends. Used for `mock:` models and in tests. */
export function scriptedModel(steps: ScriptStep[], usage = { input: 1200, output: 300 }): MockLanguageModelV4 {
  let call = 0;
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: "scripted",
    doStream: async () => {
      const step = steps[call++] ?? {};
      const chunks: unknown[] = [];
      if (step.text) chunks.push({ type: "text-start", id: `t${call}` }, { type: "text-delta", id: `t${call}`, delta: step.text }, { type: "text-end", id: `t${call}` });
      (step.toolCalls ?? []).forEach((c, i) => chunks.push({ type: "tool-call", toolCallId: `call-${call}-${i}`, toolName: c.toolName, input: JSON.stringify(c.input) }));
      chunks.push({
        type: "finish",
        finishReason: { unified: step.toolCalls?.length ? "tool-calls" : "stop", raw: undefined },
        usage: { inputTokens: { total: usage.input, noCache: usage.input, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: usage.output, text: usage.output, reasoning: 0 } },
      });
      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: null }) as never };
    },
  });
}

/** A live model through Mivra's own provider registry, with keys from the environment or `mivra auth` (keys.ts). */
export function liveModel(modelId: string, registry = liveRegistry()): LanguageModel {
  return resolveProviderModel(modelId, registry);
}
