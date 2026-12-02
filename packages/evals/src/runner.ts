import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { citationRefsIn } from "@mivra/protocol";
import {
  coreCourse,
  coreMemory,
  coreNotes,
  createApp,
  createCapabilityRegistry,
  createCoreLearning,
  createKnowledgeStore,
  createLessonStore,
  createNoteStore,
  createRegistry,
  createSessionStore,
  documentCitationRef,
  openDb,
  resolveModel as resolveProviderModel,
  schema,
  verifyReplyCitations,
  type Db,
  type Extract,
  type ModelCatalog,
  type ModelSelection,
  type Plugin,
  type ReasoningEffort,
  type RunCases,
} from "@mivra/server/eval-runtime";
import { simulateReadableStream, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq, inArray } from "drizzle-orm";
import type { BenchmarkCase, CheckResult, DbDiff, ScriptContext, ScriptStep, ToolCallRecord, TrialResult, TrialUsage } from "./types.js";
import { scoreTrial } from "./scorers.js";
import { Budget } from "./budget.js";
import { judgeWithin, transcriptSeed, type JudgeOptions } from "./judge.js";

/**
 * The in-process runner (plan D-1): every trial gets its own temporary SQLite database, seeded from the case, and runs
 * one learner turn through Mivra's real HTTP app and turn runner (`createApp`), so context assembly, tool validation,
 * artifact preparation, citation verification and usage accounting are exactly what a learner gets. The model is
 * tapped on its way in, so the trial records what the model sent before the SDK validated it.
 */

const TOKEN = "eval";
const AUTH = { authorization: `Bearer ${TOKEN}` };
/** The text the `artifactMathInput` rules return to the model (packages/protocol/src/artifact-math-input.ts). */
const MATH_REPAIR = "Wrap LaTeX commands in single-dollar math delimiters";
/** The tables a trial's database diff counts. */
const COUNTED_TABLES = ["memories", "concepts", "concept_session_edges", "artifacts", "attempts", "documents", "messages"] as const;

/** Resolves a model id for one trial. Scripted `mock:` models need the case and the seeded ids. */
export type ModelResolver = (modelId: string, kase: BenchmarkCase, context: ScriptContext) => LanguageModel;

export interface RunnerOptions {
  /** Defaults to `defaultResolver`: `mock:` scripted models, or a live provider from the environment's keys. */
  resolveModel?: ModelResolver;
  /** Runs a code exercise's reference solution; defaults to the real QuickJS/Pyodide child. */
  runCases?: RunCases;
  /** Prices for cost estimates, by model id, in US dollars per million tokens (when the catalog has none). */
  prices?: Record<string, { input: number; output: number }>;
  /** The model list, for published prices. Live runs pass the providers' catalog; offline runs leave it out. */
  catalog?: ModelCatalog;
  /** How long one turn may take before the trial fails. */
  turnTimeoutMs?: number;
  /** Where the temporary databases go; the OS's temp folder by default. */
  tmpRoot?: string;
}

export interface TrialSpec {
  model: string;
  effort: ReasoningEffort | null;
  trial: number;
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

/** Scripted models available without an API key: `mock:reference` plays each case's reference, `mock:silent` only chats. */
export const MOCK_MODELS = {
  "mock:reference": (kase: BenchmarkCase, context: ScriptContext) => kase.reference(context),
  "mock:silent": () => [{ text: "Happy to help! Let's take this one step at a time." }],
} satisfies Record<string, (kase: BenchmarkCase, context: ScriptContext) => ScriptStep[]>;

let liveRegistry: ReturnType<typeof createRegistry> | undefined;

/** `mock:` models from MOCK_MODELS; anything else through Mivra's own provider registry, with keys from the environment. */
export const defaultResolver: ModelResolver = (modelId, kase, context) => {
  if (modelId.startsWith("mock:")) {
    const script = MOCK_MODELS[modelId as keyof typeof MOCK_MODELS];
    if (!script) throw new Error(`Unknown scripted model ${modelId}. Known: ${Object.keys(MOCK_MODELS).join(", ")}`);
    return scriptedModel(script(kase, context));
  }
  liveRegistry ??= createRegistry();
  return resolveProviderModel(modelId, liveRegistry);
};

/** A document's bytes in the runner's own upload format, so seeding needs no PDF parser. */
const encodeDocument = (pages: string[]) => new TextEncoder().encode(JSON.stringify({ evalDocument: 1, pages }));
const extractSeeded: Extract = async (bytes) => {
  const { pages } = JSON.parse(new TextDecoder().decode(bytes)) as { pages: string[] };
  return { kind: "pdf", pageCount: pages.length, pages: pages.map((text, i) => ({ page: i + 1, text })) };
};

interface Tap {
  steps: number;
  text: string[];
  calls: Array<{ step: number; toolCallId: string; toolName: string; input: string }>;
}

/** Records what the model streams, unchanged, before the SDK parses or validates any of it. */
function tapModel(model: LanguageModel, tap: Tap): LanguageModel {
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

const textOf = (parts: unknown): string =>
  Array.isArray(parts) ? parts.flatMap((p: { type?: string; text?: string }) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n") : "";

function countRows(db: Db): Record<string, number> {
  return Object.fromEntries(COUNTED_TABLES.map((t) => [t, (db.$client.prepare(`select count(*) as n from ${t}`).get() as { n: number }).n]));
}

/** Schema-checks a raw tool call against the tool the turn offered, as the SDK does before running it. */
function validateCall(tools: Record<string, { inputSchema?: unknown }>, toolName: string, rawInput: string): Pick<ToolCallRecord, "input" | "valid" | "errors" | "mathViolation"> {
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

/** How long a timed-out turn gets to record its cancellation before its database is read and closed. */
const CANCEL_GRACE_MS = 10_000;

/** Rejects once `signal` aborts. Callers race it, so the rejection is always handled. */
const whenAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const fail = () => reject(new Error("aborted"));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });

/** Reads a streamed response to its end, giving up (and cancelling the stream) when `signal` aborts. */
async function readUntil(res: Response, signal: AbortSignal) {
  const reader = res.body?.getReader();
  if (!reader) return;
  const aborted = whenAborted(signal);
  try {
    for (;;) if ((await Promise.race([reader.read(), aborted])).done) return;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const running = (db: Db, sessionId: string) =>
  db.select({ status: schema.runs.status }).from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all().some((r) => r.status === "running");

/** Waits until no run of the session is running; rejects if `signal` aborts first. */
async function waitForRuns(db: Db, sessionId: string, signal: AbortSignal) {
  while (running(db, sessionId)) {
    if (signal.aborted) throw new Error("aborted");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const emptyDiff = (): DbDiff => ({ counts: {}, memories: [], conceptEdges: [], concepts: [] });
const emptyUsage = (): TrialUsage => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unknownCostCalls: 0 });

/** A trial that never ran, because the budget was spent. */
export function skippedTrial(kase: BenchmarkCase, spec: TrialSpec, reason: string): TrialResult {
  return {
    caseId: kase.id,
    pillar: kase.pillar,
    tags: kase.tags ?? [],
    model: spec.model,
    effort: spec.effort,
    trial: spec.trial,
    status: "skipped",
    error: reason,
    rawReply: "",
    reply: "",
    toolCalls: [],
    artifacts: [],
    db: emptyDiff(),
    citations: { emitted: [], verified: [] },
    steps: 0,
    latencyMs: 0,
    usage: emptyUsage(),
    checks: [],
    pass: false,
    transcript: { ...transcriptSeed(kase), steps: [], reply: "" },
  };
}

/** Runs one case once against one model, in a fresh temporary database, and scores it. */
export async function runTrial(kase: BenchmarkCase, spec: TrialSpec, options: RunnerOptions = {}): Promise<TrialResult> {
  const dir = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "mivra-bench-"));
  const db = openDb(join(dir, "bench.db"));
  try {
    return await runInDb(db, kase, spec, options);
  } finally {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runInDb(db: Db, kase: BenchmarkCase, spec: TrialSpec, options: RunnerOptions): Promise<TrialResult> {
  const resolve = options.resolveModel ?? defaultResolver;
  const plugins: Plugin[] = [createCoreLearning(options.runCases ? { runCases: options.runCases } : {}), coreMemory, coreCourse, coreNotes];
  const selection: ModelSelection = { model: spec.model, effort: spec.effort };
  const tap: Tap = { steps: 0, text: [], calls: [] };
  let model: LanguageModel | undefined;
  const app = createApp({
    db,
    model: () => {
      if (!model) throw new Error("The model was asked for before the case was seeded");
      return model;
    },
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

  // Seed the learner's record.
  const store = createSessionStore(db);
  const knowledge = createKnowledgeStore(db);
  const sessionId = kase.seed.course
    ? store.createCourse(kase.seed.course.goal).session.id
    : ((await (await api("/sessions", { method: "POST" })).json()) as { id: string }).id;
  const memoryIds: Record<string, string> = {};
  for (const m of kase.seed.memories ?? []) {
    const id = randomUUID();
    memoryIds[m.id] = id;
    db.insert(schema.memories).values({ id, kind: m.kind, text: m.text, concept: m.concept ?? null, basis: "chat", status: "active", createdAt: new Date() }).run();
  }
  for (const e of kase.seed.conceptEdges ?? []) {
    const saved = knowledge.saveSessionEdge({ sessionId, from: e.from, to: e.to, kind: e.kind });
    if (!saved.ok) throw new Error(`Couldn't seed the edge ${e.from} → ${e.to}: ${saved.reason}`);
  }
  (kase.seed.messages ?? []).forEach((m, seq) => {
    db.insert(schema.messages).values({ id: randomUUID(), sessionId, seq, role: m.role, parts: [{ type: "text", text: m.text }], createdAt: new Date(Date.now() - 60_000 + seq) }).run();
  });
  const documentIds: string[] = [];
  const shownRefs = new Set<string>();
  for (const d of kase.seed.documents ?? []) {
    const form = new FormData();
    form.append("file", new Blob([encodeDocument(d.pages) as BlobPart]), d.name);
    const { id } = (await (await api(`/sessions/${sessionId}/documents`, { method: "POST", body: form })).json()) as { id: string };
    documentIds.push(id);
    d.pages.forEach((_, i) => shownRefs.add(documentCitationRef(id, i + 1)));
  }
  for (const [id, price] of Object.entries(options.prices ?? {})) {
    if (id === spec.model) await api("/usage/prices", { method: "PUT", body: JSON.stringify({ model: id, price }) });
  }

  const context: ScriptContext = { documentIds, memoryIds };
  model = tapModel(resolve(spec.model, kase, context), tap);

  // What the turn will be offered, for schema checks: the same plugins, in this session.
  const registry = createCapabilityRegistry(plugins);
  const offered = registry.toolsFor({ sessionId, runId: "eval", store, knowledge, lessons: createLessonStore(db), notes: createNoteStore(db) }).tools as Record<string, { inputSchema?: unknown }>;

  const before = countRows(db);
  const knownConcepts = new Set(db.select({ id: schema.concepts.id }).from(schema.concepts).all().map((c) => c.id));
  const knownEdges = new Set(db.select({ id: schema.conceptSessionEdges.id }).from(schema.conceptSessionEdges).all().map((e) => e.id));
  const seededMemories = new Set(Object.values(memoryIds));

  const started = performance.now();
  let error: string | undefined;
  // One deadline covers the request, the streamed reply and the run being recorded. Aborting the request is what
  // aborts the model call: the chat route passes its signal to the turn runner.
  const timeoutMs = options.turnTimeoutMs ?? 300_000;
  const deadline = AbortSignal.timeout(timeoutMs);
  const message: UIMessage = { id: randomUUID(), role: "user", parts: [{ type: "text", text: kase.input.message }] };
  try {
    const res = await Promise.race([api(`/sessions/${sessionId}/chat`, { method: "POST", body: JSON.stringify({ message }), signal: deadline }), whenAborted(deadline)]);
    await readUntil(res, deadline);
    await waitForRuns(db, sessionId, deadline);
  } catch (e) {
    error = deadline.aborted ? `The turn didn't finish within ${timeoutMs} ms` : e instanceof Error ? e.message : String(e);
  }
  const latencyMs = Math.round(performance.now() - started);
  if (deadline.aborted) {
    // Stop the run too (in case the aborted request didn't), and let it record that before the database is closed.
    await Promise.resolve(app.request(`/api/sessions/${sessionId}/stop`, { method: "POST", headers: { ...AUTH, "content-type": "application/json" }, body: JSON.stringify({ messageId: message.id }) })).catch(() => undefined);
    await waitForRuns(db, sessionId, AbortSignal.timeout(CANCEL_GRACE_MS)).catch(() => {
      throw new Error(`A turn that timed out was still running ${CANCEL_GRACE_MS} ms after it was stopped`);
    });
  }
  // GET /usage waits for usage records still being written.
  await api("/usage");

  const runs = db.select().from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all();
  const failed = runs.find((r) => r.status !== "completed");
  if (failed && !error) error = failed.error ?? `The run ended ${failed.status}`;
  const replyIds = runs.flatMap((r) => (r.assistantMessageId ? [r.assistantMessageId] : []));
  const reply = replyIds.length
    ? db.select().from(schema.messages).where(inArray(schema.messages.id, replyIds)).all().map((m) => textOf(m.parts)).join("\n")
    : "";
  const rawReply = tap.text.filter(Boolean).join("\n");

  const artifactRows = db.select().from(schema.artifacts).where(eq(schema.artifacts.sessionId, sessionId)).all();
  const artifactByCall = new Map(artifactRows.map((a) => [a.toolCallId, a.id]));
  const seen = new Set<string>();
  const toolCalls: ToolCallRecord[] = tap.calls.map((c) => {
    const retry = seen.has(c.toolName);
    seen.add(c.toolName);
    const artifactId = artifactByCall.get(c.toolCallId);
    return { step: c.step, toolCallId: c.toolCallId, toolName: c.toolName, ...validateCall(offered, c.toolName, c.input), retry, ...(artifactId ? { artifactId } : {}) };
  });

  const after = countRows(db);
  const conceptRows = db.select().from(schema.concepts).all();
  const nameOf = new Map(conceptRows.map((c) => [c.id, c.name]));
  const diff: DbDiff = {
    counts: Object.fromEntries(COUNTED_TABLES.map((t) => [t, after[t]! - before[t]!])),
    memories: db.select().from(schema.memories).all().filter((m) => !seededMemories.has(m.id)).map((m) => ({ id: m.id, kind: m.kind, text: m.text, concept: m.concept, status: m.status, replacesId: m.replacesId })),
    conceptEdges: db.select().from(schema.conceptSessionEdges).all().filter((e) => !knownEdges.has(e.id)).map((e) => ({ from: nameOf.get(e.fromId) ?? e.fromId, to: nameOf.get(e.toId) ?? e.toId, kind: e.kind, status: e.status })),
    concepts: conceptRows.filter((c) => !knownConcepts.has(c.id)).map((c) => ({ key: c.key, name: c.name })),
  };

  // Citations the model wrote, and those `verifyReplyCitations` kept: from the stored reply when there is one (the
  // server verified it against the turn's own passages), else from the raw text against the seeded pages.
  const emitted = citationRefsIn(rawReply);
  const verified = replyIds.length
    ? citationRefsIn(reply)
    : citationRefsIn(textOf(verifyReplyCitations({ id: "raw", role: "assistant", parts: [{ type: "text", text: rawReply }] }, shownRefs).parts));

  const usageRows = db.select().from(schema.usageRecords).where(eq(schema.usageRecords.sessionId, sessionId)).all();
  const usage = usageRows.reduce<TrialUsage>((u, r) => {
    const cost = r.reportedCost ?? r.estimatedCost;
    return {
      calls: u.calls + 1,
      inputTokens: u.inputTokens + (r.inputTokens ?? 0),
      outputTokens: u.outputTokens + (r.outputTokens ?? 0),
      costUsd: u.costUsd + (cost ?? 0),
      unknownCostCalls: u.unknownCostCalls + (cost === null ? 1 : 0),
    };
  }, emptyUsage());

  const transcript = {
    ...transcriptSeed(kase),
    steps: Array.from({ length: tap.steps }, (_, step) => ({
      text: tap.text[step] ?? "",
      toolCalls: toolCalls.filter((c) => c.step === step).map((c) => ({ toolName: c.toolName, input: c.input, valid: c.valid })),
    })),
    reply,
  };
  const result: TrialResult = {
    caseId: kase.id,
    pillar: kase.pillar,
    tags: kase.tags ?? [],
    model: spec.model,
    effort: spec.effort,
    trial: spec.trial,
    status: error ? "failed" : "completed",
    ...(error ? { error } : {}),
    rawReply,
    reply,
    toolCalls,
    artifacts: artifactRows.map((a) => ({ id: a.id, kind: a.kind, toolCallId: a.toolCallId, spec: a.spec })),
    db: diff,
    citations: { emitted, verified },
    steps: tap.steps,
    latencyMs,
    usage,
    checks: [],
    pass: false,
    transcript,
  };
  const checks: CheckResult[] = scoreTrial(kase, result, { memoryIds });
  return { ...result, checks, pass: result.status === "completed" && checks.every((c) => c.pass) };
}

export interface MatrixOptions extends RunnerOptions {
  cases: BenchmarkCase[];
  models: string[];
  effort: ReasoningEffort | null;
  trials?: number;
  /**
   * Stop starting trials once this much has been spent; trials not run are reported as skipped. A call whose cost is
   * unknown (no reported cost and no price) makes the spend uncountable, so it stops the run too.
   */
  maxBudgetUsd?: number | null;
  /** The rubric judge; each completed trial of a case with a rubric is judged right after it runs. */
  judge?: JudgeOptions;
  onTrial?: (result: TrialResult) => void;
}

/**
 * Runs every case against every model. Models take turns trial by trial, so a budget cap cuts all of them at about
 * the same point rather than leaving the last model unrun. The cap is checked before each trial; a trial already
 * running finishes, so the spend can pass the cap by at most one trial's cost (and its judge call, if any). Judge calls
 * share the cap and are checked against it in the same way (`Budget`).
 */
export async function runMatrix(options: MatrixOptions): Promise<{ trials: TrialResult[]; budgetExhausted: boolean; budgetStopReason?: string }> {
  const { cases, models, effort, trials = 1, maxBudgetUsd = null, judge, onTrial } = options;
  const results: TrialResult[] = [];
  // Tutor trials and judge calls share the budget.
  const budget = new Budget(maxBudgetUsd);
  for (let trial = 1; trial <= trials; trial++) {
    for (const kase of cases) {
      for (const model of models) {
        const spec = { model, effort, trial };
        let result: TrialResult;
        const stop = budget.check();
        if (stop) {
          result = skippedTrial(kase, spec, stop);
        } else {
          result = await runTrial(kase, spec, options);
          budget.charge(result.usage, model);
          if (judge) {
            const verdict = await judgeWithin(result, kase, judge, budget);
            if (verdict) result = { ...result, judge: verdict };
          }
        }
        results.push(result);
        onTrial?.(result);
      }
    }
  }
  return { trials: results, budgetExhausted: budget.stopReason !== undefined, ...(budget.stopReason ? { budgetStopReason: budget.stopReason } : {}) };
}
