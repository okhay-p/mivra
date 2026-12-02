import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { citationRefsIn } from "@mivra/protocol";
import {
  createCapabilityRegistry,
  createKnowledgeStore,
  createLessonStore,
  createNoteStore,
  createSessionStore,
  openDb,
  schema,
  verifyReplyCitations,
  type Db,
  type ModelCatalog,
  type ModelSelection,
  type ReasoningEffort,
  type RunCases,
} from "@mivra/server/eval-runtime";
import type { LanguageModel, UIMessage } from "ai";
import { eq, inArray } from "drizzle-orm";
import type { AnyCase, BenchmarkCase, CheckResult, DbDiff, ScriptContext, ScriptStep, ToolCallRecord, TrialResult } from "./types.js";
import { scoreTrial } from "./scorers.js";
import { Budget } from "./budget.js";
import { judgeWithin, transcriptSeed, type JudgeOptions } from "./judge.js";
import {
  AUTH,
  CANCEL_GRACE_MS,
  COUNTED_TABLES,
  countRows,
  emptyDiff,
  emptyUsage,
  harnessApp,
  liveModel,
  scriptedModel,
  newTap,
  readUntil,
  seedRecord,
  tapModel,
  textOf,
  usageOfRecords,
  validateCall,
  waitForRuns,
  whenAborted,
  type OfferedTools,
} from "./app-harness.js";
import { runSimulatedTrial, type SimulatorOptions } from "./learner-sim.js";

/**
 * The in-process runner (plan D-1): every trial gets its own temporary SQLite database, seeded from the case, and runs
 * one learner turn through Mivra's real HTTP app and turn runner (`createApp`), so context assembly, tool validation,
 * artifact preparation, citation verification and usage accounting are exactly what a learner gets. The model is
 * tapped on its way in, so the trial records what the model sent before the SDK validated it.
 */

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

export { scriptedModel };

/** Scripted models available without an API key: `mock:reference` plays each case's reference, `mock:silent` only chats. */
export const MOCK_MODELS = {
  "mock:reference": (kase: BenchmarkCase, context: ScriptContext) => kase.reference(context),
  "mock:silent": () => [{ text: "Happy to help! Let's take this one step at a time." }],
} satisfies Record<string, (kase: BenchmarkCase, context: ScriptContext) => ScriptStep[]>;

/** `mock:` models from MOCK_MODELS; anything else through Mivra's own provider registry, with keys from the environment. */
export const defaultResolver: ModelResolver = (modelId, kase, context) => {
  if (modelId.startsWith("mock:")) {
    const script = MOCK_MODELS[modelId as keyof typeof MOCK_MODELS];
    if (!script) throw new Error(`Unknown scripted model ${modelId}. Known: ${Object.keys(MOCK_MODELS).join(", ")}`);
    return scriptedModel(script(kase, context));
  }
  return liveModel(modelId);
};

/** A trial that never ran, because the budget was spent. */
export function skippedTrial(kase: AnyCase, spec: TrialSpec, reason: string): TrialResult {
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
  const selection: ModelSelection = { model: spec.model, effort: spec.effort };
  const tap = newTap();
  let model: LanguageModel | undefined;
  const { app, api, plugins } = harnessApp(
    db,
    selection,
    () => {
      if (!model) throw new Error("The model was asked for before the case was seeded");
      return model;
    },
    options,
  );

  // Seed the learner's record.
  const store = createSessionStore(db);
  const knowledge = createKnowledgeStore(db);
  const { sessionId, memoryIds, documentIds, shownRefs } = await seedRecord(db, api, kase.seed, options.prices, spec.model);

  const context: ScriptContext = { documentIds, memoryIds };
  model = tapModel(resolve(spec.model, kase, context), tap);

  // What the turn will be offered, for schema checks: the same plugins, in this session.
  const registry = createCapabilityRegistry(plugins);
  const offered = registry.toolsFor({ sessionId, runId: "eval", store, knowledge, lessons: createLessonStore(db), notes: createNoteStore(db) }).tools as OfferedTools;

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
  const usage = usageOfRecords(usageRows);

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
  cases: AnyCase[];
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
  /** The learner simulator and its options, for Tier 2 cases. */
  simulator?: SimulatorOptions;
  onTrial?: (result: TrialResult) => void;
}

/**
 * Runs every case against every model. Models take turns trial by trial, so a budget cap cuts all of them at about
 * the same point rather than leaving the last model unrun. The cap is checked before each trial; a trial already
 * running finishes, so the spend can pass the cap by at most one trial's cost (and its judge call, if any). Judge calls
 * share the cap and are checked against it in the same way (`Budget`). A Tier 2 trial checks the cap before each
 * tutor turn and simulator call instead, so it can pass it by at most one turn's cost.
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
          if (kase.tier === 2) {
            // A simulated trial charges the budget turn by turn, and stops part-way once it's spent.
            result = await runSimulatedTrial(kase, spec, { ...options, ...options.simulator, budget });
          } else {
            result = await runTrial(kase, spec, options);
            budget.charge(result.usage, model);
          }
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
