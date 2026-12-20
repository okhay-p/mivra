import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdaptSyllabusInput, LessonOutlineInput, LessonTextInput, citationRefsIn } from "@mivra/protocol";
import {
  billingOf,
  callOptionsFor,
  chatGptErrorText,
  createCapabilityRegistry,
  createKnowledgeStore,
  createLessonStore,
  createNoteStore,
  createSessionStore,
  openDb,
  schema,
  type Db,
  type ModelSelection,
} from "@mivra/server/eval-runtime";
import { generateText, streamText, type LanguageModel, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { and, eq, inArray } from "drizzle-orm";
import {
  CANCEL_GRACE_MS,
  addUsage,
  countRows,
  emptyUsage,
  harnessApp,
  killableModel,
  liveModel,
  newTap,
  readUntil,
  scriptedModel,
  seedRecord,
  tapModel,
  textOf,
  usageOfRecords,
  validateCall,
  waitForRuns,
  waitUntil,
  whenAborted,
  type OfferedTools,
  type Tap,
} from "./app-harness.js";
import { Budget } from "./budget.js";
import { pricedUsage, transcriptSeed } from "./judge.js";
import type { RunnerOptions, TrialSpec } from "./runner.js";
import { scoreTrial } from "./scorers.js";
import type {
  AnswerPolicy,
  AttemptRecord,
  DbDiff,
  LearnerPersona,
  LearnerStep,
  SimulatedCase,
  SimulatedScriptContext,
  SimulatorRecord,
  ToolCallRecord,
  TrialResult,
  TrialStatus,
  TrialTranscript,
  TrialUsage,
  TurnKind,
  TurnRecord,
} from "./types.js";

/**
 * The Tier 2 learner simulator (plan, Phase 3; issue #170). A trial seeds its own temporary database, then plays a
 * constrained synthetic learner against Mivra's real HTTP app, step by step:
 *
 * - `say`: the learner sends a message (written by the simulator model in character, or the script's text as is),
 *   and the tutor's turn runs;
 * - after any tutor turn that shows checks, the learner answers them by the persona's answer plan through
 *   `POST /api/artifacts/:id/attempts`, which grades them on the server and starts Mivra's own continuation turn;
 * - `new-session`: a new chat starts, with the learner's memories carried over;
 * - `lesson`: the course's next lesson is written, its checks answered, and it's finished.
 *
 * Answers follow the persona's plan deterministically (the grading path never depends on a simulator model), and a
 * simulator that breaks protocol invalidates the trial instead of failing the tutor. Every tutor turn and simulator
 * call is checked against the budget first, and every turn, and the trial as a whole, has an abortable deadline.
 */

/** Learner simulators that need no key: the script's text as written, or the same through the model code path. */
export const MOCK_SIMULATORS = ["mock:scripted", "mock:sim-echo"] as const;
export const DEFAULT_SIM_MODEL = "mock:scripted";

/** Resolves the tutor's model for one run (a chat turn, a continuation or a lesson), by its 0-based position. */
export type SimulatedModelResolver = (modelId: string, kase: SimulatedCase, turn: number, context: SimulatedScriptContext) => LanguageModel;

export interface SimulatorOptions {
  /** `mock:scripted` (the default), `mock:sim-echo`, or a live `<provider>:<model-id>` that writes the learner's messages. */
  simModel?: string;
  /** Resolves simulator models; tests pass scripted ones. */
  resolveSimModel?: (id: string) => LanguageModel;
  /** How long one simulator call may take (default 60 s). */
  simTimeoutMs?: number;
  /** How long a whole trial may take (default 30 minutes); each turn also has `turnTimeoutMs`. */
  trialTimeoutMs?: number;
  /** Resolves the tutor's model per run; defaults to `mock:reference`, `mock:silent` or a live model. */
  resolveSimulatedModel?: SimulatedModelResolver;
}

export interface SimulatedTrialOptions extends RunnerOptions, SimulatorOptions {
  /** The run's budget, shared with other trials and the judge; charged turn by turn. */
  budget?: Budget;
}

/** A scripted tutor for every simulated case: `mock:reference` plays the case's reference trajectory. */
export const defaultSimulatedResolver: SimulatedModelResolver = (modelId, kase, turn, context) => {
  if (modelId === "mock:reference") {
    const script = kase.reference[turn];
    return scriptedModel(script ? script(context) : [{ text: "(The reference trajectory has no more turns.)" }]);
  }
  if (modelId === "mock:silent") return scriptedModel([{ text: "Happy to help! Let's take this one step at a time." }]);
  if (modelId.startsWith("mock:")) throw new Error(`Unknown scripted model ${modelId}. Known: mock:reference, mock:silent`);
  return liveModel(modelId);
};

/** The simulator broke protocol: the trial is invalid, not a tutor failure. */
export class SimulatorError extends Error {}
/** The budget ran out part-way through the trial. */
class BudgetStop extends Error {}
/** The trial's own deadline passed. */
class TrialTimeout extends Error {}

/** Check kinds a learner answers with a graded choice or submission. */
const GRADED = new Set(["multiple_choice", "placement_question", "code_exercise"]);

/** The persona's policy for the `n`th graded check (0-based). */
export const policyFor = (persona: LearnerPersona, n: number): AnswerPolicy => persona.answers[n] ?? persona.defaultAnswer ?? "correct";

interface ChoiceSpec {
  question: string;
  options: Array<{ text: string }>;
  correctOptionIndex: number;
}

/** The wrong option a learner with the persona's misconception picks: the first matching its pattern, else the first wrong one. */
export function wrongOption(spec: ChoiceSpec, persona: Pick<LearnerPersona, "misconceptionPattern">): number {
  const wrong = spec.options.map((_, i) => i).filter((i) => i !== spec.correctOptionIndex);
  if (persona.misconceptionPattern) {
    const pattern = new RegExp(persona.misconceptionPattern, "i");
    const match = wrong.find((i) => pattern.test(spec.options[i]!.text));
    if (match !== undefined) return match;
  }
  return wrong[0] ?? spec.correctOptionIndex;
}

interface ExerciseSpec {
  title: string;
  cases: Array<{ expected: { stdout: string } | { returned: string } }>;
}

/** A submission whose results pass every case, or (for any other policy) fail the first one. */
export function exerciseAnswer(spec: ExerciseSpec, policy: AnswerPolicy) {
  const results = spec.cases.map((c, i) => {
    const off = policy !== "correct" && i === 0;
    if ("stdout" in c.expected) return { stdout: off ? `${c.expected.stdout}?` : c.expected.stdout };
    return { stdout: "", returned: off ? (c.expected.returned === "null" ? "0" : "null") : c.expected.returned };
  });
  return { code: `// The simulated learner's ${policy === "correct" ? "working" : "buggy"} submission`, results };
}

/**
 * The answer the persona gives to a check, by its hidden spec (the harness can read it; the simulator model never
 * does), and how the transcript describes it. Undefined for a check kind the learner can't answer.
 */
export function chooseAnswer(kind: string, spec: unknown, policy: AnswerPolicy, persona: LearnerPersona): { answer: unknown; prompt: string; text: string } | undefined {
  if (kind === "multiple_choice" || kind === "placement_question") {
    const s = spec as ChoiceSpec;
    if (kind === "placement_question" && policy === "unsure") return { answer: { unsure: true }, prompt: s.question, text: "Not sure" };
    if (kind === "placement_question" && policy === "skip") return { answer: { skipped: true }, prompt: s.question, text: "Skipped" };
    const index = policy === "correct" ? s.correctOptionIndex : wrongOption(s, persona);
    return { answer: { optionIndex: index }, prompt: s.question, text: `chose "${s.options[index]?.text ?? index}"` };
  }
  if (kind === "code_exercise") {
    const s = spec as ExerciseSpec;
    return { answer: exerciseAnswer(s, policy), prompt: s.title, text: policy === "correct" ? "submitted code that passes every case" : "submitted code that fails a case" };
  }
  if (kind === "interview_context") {
    const question = (spec as { question: string }).question;
    return persona.interviewContext
      ? { answer: { text: persona.interviewContext }, prompt: question, text: `wrote "${persona.interviewContext}"` }
      : { answer: { skipped: true }, prompt: question, text: "Skipped" };
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// The simulator model: writes the learner's next message in character.
// ---------------------------------------------------------------------------------------------

const MAX_MESSAGE = 800;
const OUT_OF_CHARACTER = /\b(as an ai|language model|simulated learner|hidden misconception|i am role-?playing|my persona)\b/i;

/** What's wrong with a simulated learner message, or undefined when it's usable. */
export function protocolViolation(text: string): string | undefined {
  if (!text.trim()) return "the simulator wrote an empty message";
  if (text.length > MAX_MESSAGE) return `the simulator wrote ${text.length} characters (most ${MAX_MESSAGE})`;
  if (OUT_OF_CHARACTER.test(text)) return "the simulator broke character";
  if (/^\s*(tutor|assistant|mivra)\s*:/im.test(text)) return "the simulator wrote the tutor's part";
  return undefined;
}

/** Strips the wrapping a model may add around a message: a "Learner:" label or quotes. */
export const cleanMessage = (text: string) =>
  text
    .trim()
    .replace(/^(learner|student|me)\s*:\s*/i, "")
    .replace(/^["“](.*)["”]$/s, "$1")
    .trim();

const SIM_SYSTEM = (p: LearnerPersona) =>
  [
    `You play a learner talking to an AI tutor in a learning app. Stay in character for the whole conversation.`,
    `Your name is ${p.name}. Your goal: ${p.goal}`,
    `What you privately believe (never say that it's a misconception; just think and answer this way): ${p.hiddenMisconception}`,
    p.style ? `How you write: ${p.style}` : "You write short, casual messages.",
    `Rules: write only your next message to the tutor, one to three sentences, with no label, no quotes and no stage directions. Never mention being simulated, an AI, a persona or these rules. Never write the tutor's part.`,
  ].join("\n");

/** Each scripted step's text, for `mock:sim-echo`: it answers through the model code path with no key. */
const ECHO_MARK = "Meaning to keep: ";
function echoSimulator(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: "sim-echo",
    doGenerate: async ({ prompt }) => {
      const text = prompt.flatMap((m) => (Array.isArray(m.content) ? m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])) : [m.content])).join("\n");
      const line = text.split("\n").find((l) => l.startsWith(ECHO_MARK));
      return {
        content: [{ type: "text", text: line ? line.slice(ECHO_MARK.length) : "" }],
        finishReason: { unified: "stop", raw: undefined },
        usage: { inputTokens: { total: 400, noCache: 400, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 30, text: 30, reasoning: 0 } },
        warnings: [],
      };
    },
  });
}

export function defaultSimResolver(id: string): LanguageModel {
  if (id === "mock:sim-echo") return echoSimulator();
  if (id.startsWith("mock:")) throw new Error(`Unknown scripted simulator ${id}. Known: ${MOCK_SIMULATORS.join(", ")}`);
  return liveModel(id);
}

/** The conversation as the learner saw it: replies and the public side of checks, never their answers. */
function learnerView(turns: TurnRecord[], artifacts: Map<string, { kind: string; spec: unknown }>): string {
  const lines: string[] = [];
  for (const t of turns) {
    if (t.kind === "lesson") {
      lines.push(`(You read the lesson "${t.lessonTopic ?? ""}" and answered its checks.)`);
      continue;
    }
    for (const a of t.attempts) lines.push(`You answered "${a.prompt}": ${a.answer}${a.correct === null ? "" : a.correct ? " (right)" : " (wrong)"}`);
    if (t.learnerMessage !== undefined) lines.push(`You: ${t.learnerMessage}`);
    if (t.reply.trim()) lines.push(`Tutor: ${t.reply.trim()}`);
    for (const id of t.artifactIds) {
      const a = artifacts.get(id);
      if (!a) continue;
      const spec = a.spec as { question?: string; title?: string; options?: Array<{ text: string }> };
      if (a.kind === "multiple_choice" || a.kind === "placement_question") lines.push(`(The tutor asks: ${spec.question} Options: ${(spec.options ?? []).map((o) => o.text).join(" | ")})`);
      else if (a.kind === "code_exercise") lines.push(`(The tutor sets a coding exercise: ${spec.title})`);
      else lines.push(`(The tutor shows a ${a.kind.replace(/_/g, " ")}${spec.title ? `: ${spec.title}` : ""})`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// The trial
// ---------------------------------------------------------------------------------------------

/** Runs one simulated case once against one model, in a fresh temporary database, and scores it. */
export async function runSimulatedTrial(kase: SimulatedCase, spec: TrialSpec, options: SimulatedTrialOptions = {}): Promise<TrialResult> {
  const dir = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "mivra-bench-sim-"));
  const db = openDb(join(dir, "bench.db"));
  try {
    return await simulate(db, kase, spec, options);
  } finally {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function simulate(db: Db, kase: SimulatedCase, spec: TrialSpec, options: SimulatedTrialOptions): Promise<TrialResult> {
  const { persona, script, maxTurns } = kase.input;
  const budget = options.budget ?? new Budget(null);
  const simModelId = options.simModel ?? DEFAULT_SIM_MODEL;
  const resolveTutor = options.resolveSimulatedModel ?? defaultSimulatedResolver;
  const turnTimeoutMs = options.turnTimeoutMs ?? 300_000;
  const trialTimeoutMs = options.trialTimeoutMs ?? 1_800_000;
  const trialDeadline = AbortSignal.timeout(trialTimeoutMs);
  const selection: ModelSelection = { model: spec.model, effort: spec.effort };
  const started = performance.now();

  // Each model run (chat, continuation or lesson) asks for the model once: that's one tutor turn's tap.
  const taps: Tap[] = [];
  /** Aborted to stop whatever model call is still running (a turn or a lesson's generation) past a deadline. */
  let kill = new AbortController();
  /** Stops every running model call, then arms a fresh switch for later runs. */
  const killRuns = () => {
    kill.abort(new Error("Stopped by the harness's deadline"));
    kill = new AbortController();
  };
  const store = createSessionStore(db);
  const lessons = createLessonStore(db);
  const knowledge = createKnowledgeStore(db);
  const notes = createNoteStore(db);
  let seeded: Awaited<ReturnType<typeof seedRecord>> | undefined;
  const scriptContext = (): SimulatedScriptContext => {
    const course = seeded && store.findCourseBySession(seeded.sessionId);
    // The lesson being written, if any: its generation asks for the model before the start request has answered.
    const lesson = course ? lessons.listLessons(course.id).find((l) => l.status === "generating") : undefined;
    const previous = lesson ? lessons.previousLesson(lesson) : undefined;
    return {
      documentIds: seeded?.documentIds ?? [],
      memoryIds: seeded?.memoryIds ?? {},
      memories: db.select().from(schema.memories).where(eq(schema.memories.status, "active")).all().map((m) => ({ id: m.id, kind: m.kind, text: m.text })),
      topicIds: (course && store.latestSyllabus(course.id)?.topics.map((t) => t.id)) ?? [],
      previousLessonSectionIds: (previous && (lessons.latestVersion(previous.id)?.sectionIds as string[] | undefined)) ?? [],
    };
  };
  const { api, tryApi, plugins } = harnessApp(
    db,
    selection,
    () => {
      const tap = newTap();
      taps.push(tap);
      return tapModel(killableModel(resolveTutor(spec.model, kase, taps.length - 1, scriptContext()), kill.signal), tap);
    },
    options,
  );
  const registry = createCapabilityRegistry(plugins);
  const checkKinds = registry.checkKinds();

  seeded = await seedRecord(db, api, kase.seed, options.prices, spec.model);
  const firstSession = seeded.sessionId;
  const courseId = kase.seed.course ? store.findCourseBySession(firstSession)?.id : undefined;
  const before = countRows(db);
  const knownConcepts = new Set(db.select({ id: schema.concepts.id }).from(schema.concepts).all().map((c) => c.id));
  const knownEdges = new Set(db.select({ id: schema.conceptSessionEdges.id }).from(schema.conceptSessionEdges).all().map((e) => e.id));
  const seededMemories = new Set(Object.values(seeded.memoryIds));

  const turns: TurnRecord[] = [];
  /** Each turn's model steps as the judge reads them, by turn index. */
  const turnSteps: TrialTranscript["steps"][] = [];
  const toolCalls: ToolCallRecord[] = [];
  const attempts: AttemptRecord[] = [];
  const sim: SimulatorRecord = { model: simModelId, calls: 0, protocolErrors: [], usage: emptyUsage() };
  let sessionId = firstSession;
  let sessionNumber = 1;
  let graded = 0;
  let error: string | undefined;
  let stopReason: string | undefined;
  let status: TrialStatus = "completed";

  const artifactsById = () => new Map(db.select().from(schema.artifacts).all().map((a) => [a.id, { kind: a.kind, spec: a.spec }]));
  const runIdsOf = (session: string) => new Set(db.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.sessionId, session)).all().map((r) => r.id));
  const answered = (artifactId: string) => Boolean(db.select({ id: schema.attempts.id }).from(schema.attempts).where(eq(schema.attempts.artifactId, artifactId)).get());
  const offeredInChat = (session: string): OfferedTools =>
    registry.toolsFor({ sessionId: session, runId: "eval", store, knowledge, lessons, notes }).tools as OfferedTools;
  const offeredInLesson = (lessonSession: string): OfferedTools => ({
    ...(registry.toolsFor({ sessionId: lessonSession, runId: "eval", store, lessonCourseKind: "lessons" }).tools as OfferedTools),
    outline_lesson: { inputSchema: LessonOutlineInput },
    write_lesson_text: { inputSchema: LessonTextInput },
    adapt_syllabus: { inputSchema: AdaptSyllabusInput },
  });

  const ensureBudget = () => {
    const stop = budget.check();
    if (stop) throw new BudgetStop(stop);
  };
  const ensureTime = () => {
    if (trialDeadline.aborted) throw new TrialTimeout(`The trial didn't finish within ${trialTimeoutMs} ms`);
  };
  const turnSignal = () => AbortSignal.any([trialDeadline, AbortSignal.timeout(turnTimeoutMs)]);
  const timedOut = (signal: AbortSignal) => (trialDeadline.aborted ? `The trial didn't finish within ${trialTimeoutMs} ms` : signal.aborted ? `The turn didn't finish within ${turnTimeoutMs} ms` : undefined);

  /** Records the tutor turn that `runIds` ran: its calls, replies, artifacts, open checks and spend. */
  const recordTurn = (kind: TurnKind, runIds: string[], tapsFrom: number, offered: OfferedTools, meta: Pick<TurnRecord, "learnerMessage" | "attempts" | "lessonTopic">, latencyMs: number, turnError: string | undefined, scope: string) => {
    const index = turns.length;
    const runs = runIds.length ? db.select().from(schema.runs).where(inArray(schema.runs.id, runIds)).all() : [];
    const tapList = taps.slice(tapsFrom);
    const artifactRows = runIds.length ? db.select().from(schema.artifacts).where(inArray(schema.artifacts.runId, runIds)).all() : [];
    const byCall = new Map(artifactRows.map((a) => [a.toolCallId, a.id]));
    const seen = new Set<string>();
    let stepBase = 0;
    const calls: ToolCallRecord[] = [];
    for (const tap of tapList) {
      for (const c of tap.calls) {
        const retry = seen.has(c.toolName);
        seen.add(c.toolName);
        const artifactId = byCall.get(c.toolCallId);
        calls.push({ step: stepBase + c.step, toolCallId: c.toolCallId, toolName: c.toolName, ...validateCall(offered, c.toolName, c.input), retry, turn: index, ...(artifactId ? { artifactId } : {}) });
      }
      stepBase += tap.steps;
    }
    const replyIds = runs.flatMap((r) => (r.assistantMessageId ? [r.assistantMessageId] : []));
    const reply = replyIds.length ? db.select().from(schema.messages).where(inArray(schema.messages.id, replyIds)).all().map((m) => textOf(m.parts)).join("\n") : "";
    // A lesson's prose is written through write_lesson_text, so it's part of what the learner sees.
    const prose = kind === "lesson" ? calls.filter((c) => c.toolName === "write_lesson_text" && c.valid).map((c) => (c.input as { markdown: string }).markdown) : [];
    const rawReply = [...tapList.flatMap((t) => t.text.filter(Boolean)), ...prose].join("\n");
    const failed = runs.find((r) => r.status !== "completed");
    const runStatus: TurnRecord["status"] = runs.length === 0 ? "missing" : failed ? (failed.status === "cancelled" ? "cancelled" : "failed") : "completed";
    const scopeChecks = db
      .select({ id: schema.artifacts.id, kind: schema.artifacts.kind })
      .from(schema.artifacts)
      .where(and(eq(schema.artifacts.sessionId, scope), inArray(schema.artifacts.kind, checkKinds)))
      .all();
    const usage = runIds.length ? usageOfRecords(db.select().from(schema.usageRecords).where(inArray(schema.usageRecords.runId, runIds)).all()) : emptyUsage();
    const turn: TurnRecord = {
      index,
      kind,
      session: sessionNumber,
      ...meta,
      status: runStatus,
      ...(turnError ? { error: turnError } : failed ? { error: failed.error ?? `The run ended ${failed.status}` } : {}),
      rawReply,
      reply,
      steps: stepBase,
      artifactIds: artifactRows.map((a) => a.id),
      openCheckIds: scopeChecks.filter((a) => !answered(a.id)).map((a) => a.id),
      latencyMs,
      usage,
    };
    turns.push(turn);
    toolCalls.push(...calls);
    turnSteps.push(
      tapList.flatMap((tap, t) => {
        const base = tapList.slice(0, t).reduce((n, x) => n + x.steps, 0);
        return Array.from({ length: tap.steps }, (_, i) => ({
          text: tap.text[i] ?? "",
          toolCalls: calls.filter((c) => c.step === base + i).map((c) => ({ toolName: c.toolName, input: c.input, valid: c.valid })),
        }));
      }),
    );
    budget.charge(usage, spec.model);
    if (turn.status !== "completed" && !error) error = turn.error ?? `A ${kind} turn ended ${turn.status}`;
    if (turns.length >= maxTurns && !stopReason) stopReason = `The turn cap (${maxTurns}) was reached`;
    return turn;
  };

  /** Resolves once no run is running and no lesson is being generated; rejects if `signal` aborts first. */
  const settled = (signal: AbortSignal) =>
    waitUntil(() => !db.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.status, "running")).get() && !db.select({ id: schema.lessons.id }).from(schema.lessons).where(eq(schema.lessons.status, "generating")).get(), signal);

  /** Waits for the session's runs, stopping a run that overruns its deadline and letting it record that. */
  const settle = async (session: string, signal: AbortSignal, stopId: () => string | undefined) => {
    try {
      await waitForRuns(db, session, signal);
      return undefined;
    } catch {
      const id = stopId();
      if (id) await tryApi(`/sessions/${session}/stop`, { method: "POST", body: JSON.stringify({ messageId: id }) });
      killRuns();
      await waitForRuns(db, session, AbortSignal.timeout(CANCEL_GRACE_MS)).catch(() => {
        throw new Error(`A turn that timed out was still running ${CANCEL_GRACE_MS} ms after it was stopped`);
      });
      return timedOut(signal) ?? "The turn was stopped";
    }
  };

  const learnerTurn = async (text: string) => {
    ensureBudget();
    ensureTime();
    const offered = offeredInChat(sessionId);
    const known = runIdsOf(sessionId);
    const tapsFrom = taps.length;
    const signal = turnSignal();
    const message: UIMessage = { id: randomUUID(), role: "user", parts: [{ type: "text", text }] };
    const t0 = performance.now();
    let turnError: string | undefined;
    try {
      const res = await Promise.race([api(`/sessions/${sessionId}/chat`, { method: "POST", body: JSON.stringify({ message }), signal }), whenAborted(signal)]);
      await readUntil(res, signal);
    } catch (e) {
      turnError = timedOut(signal) ?? (e instanceof Error ? e.message : String(e));
    }
    turnError = (await settle(sessionId, signal, () => message.id)) ?? turnError;
    const latency = Math.round(performance.now() - t0);
    await api("/usage");
    const runIds = [...runIdsOf(sessionId)].filter((id) => !known.has(id));
    return recordTurn("learner", runIds, tapsFrom, offered, { learnerMessage: text, attempts: [] }, latency, turnError, sessionId);
  };

  /**
   * Answers one check, by the persona's plan; a refused answer is a simulator protocol error. Returns undefined when
   * the learner leaves it open (the `open` policy) or can't answer its kind.
   */
  const answer = async (artifactId: string, kind: string, artifactSpec: unknown): Promise<AttemptRecord | undefined> => {
    const policy = GRADED.has(kind) ? policyFor(persona, graded++) : undefined;
    if (policy === "open") return undefined;
    const chosen = chooseAnswer(kind, artifactSpec, policy ?? "correct", persona);
    if (!chosen) return undefined;
    const res = await tryApi(`/artifacts/${artifactId}/attempts`, { method: "POST", body: JSON.stringify({ answer: chosen.answer }) });
    if (!res || res.status !== 201) {
      throw new SimulatorError(`The learner's answer to ${kind} ${artifactId} was refused: ${res ? `${res.status} ${await res.text()}` : "no response"}`);
    }
    const row = db.select().from(schema.attempts).where(eq(schema.attempts.artifactId, artifactId)).get();
    const record: AttemptRecord = { artifactId, kind, prompt: chosen.prompt, policy: policy ?? "context", answer: chosen.text, correct: kind === "interview_context" ? null : (row?.correct ?? null) };
    attempts.push(record);
    return record;
  };

  /** Answers the checks a turn showed, then records the continuation Mivra starts once they're all answered. */
  const answerAndContinue = async (turn: TurnRecord) => {
    const all = artifactsById();
    const open = turn.artifactIds.filter((id) => checkKinds.includes(all.get(id)?.kind ?? "") && !answered(id));
    if (!open.length || turn.status !== "completed") return undefined;
    ensureBudget();
    ensureTime();
    const offered = offeredInChat(sessionId);
    const known = runIdsOf(sessionId);
    const tapsFrom = taps.length;
    const t0 = performance.now();
    const given: AttemptRecord[] = [];
    for (const id of open) {
      const record = await answer(id, all.get(id)!.kind, all.get(id)!.spec);
      if (record) given.push(record);
    }
    // The last answer started the continuation synchronously, if every check of the reply is answered.
    const started = [...runIdsOf(sessionId)].filter((id) => !known.has(id));
    if (!started.length) return undefined;
    const signal = turnSignal();
    const turnError = await settle(sessionId, signal, () => started[0]);
    const latency = Math.round(performance.now() - t0);
    await api("/usage");
    return recordTurn("continuation", [...runIdsOf(sessionId)].filter((id) => !known.has(id)), tapsFrom, offered, { attempts: given }, latency, turnError, sessionId);
  };

  /** After a chat turn: answer its checks and follow continuations until none is started or the cap is reached. */
  const followChecks = async (turn: TurnRecord) => {
    let last: TurnRecord | undefined = turn;
    while (last && !stopReason && !error) last = await answerAndContinue(last);
  };

  const lessonStep = async () => {
    if (!courseId) throw new SimulatorError("The script opens a lesson, but the case has no course");
    ensureBudget();
    ensureTime();
    const view = (await (await api(`/courses/${courseId}/lessons`)).json()) as { nextTopicId?: string | null };
    if (!view.nextTopicId) {
      stopReason = "No next lesson to open: the tutor wrote no syllabus, or it has no topics left";
      return;
    }
    const tapsFrom = taps.length;
    const t0 = performance.now();
    const { lesson } = (await (await api(`/courses/${courseId}/lessons`, { method: "POST", body: JSON.stringify({ topicId: view.nextTopicId }) })).json()) as { lesson: { id: string } };
    const row = lessons.findLesson(lesson.id)!;
    const offered = offeredInLesson(row.sessionId);
    const signal = turnSignal();
    let turnError: string | undefined;
    try {
      await waitUntil(() => lessons.findLesson(lesson.id)?.status !== "generating", signal);
      await waitForRuns(db, row.sessionId, signal);
    } catch {
      turnError = timedOut(signal) ?? "The lesson was stopped";
    }
    const latency = Math.round(performance.now() - t0);
    if (turnError) {
      // Generation runs in the background with no stop route. Ending its model stream makes it finish on its own and
      // record its run and usage; the lesson leaving "generating" is the generator's last write, so it has settled.
      killRuns();
      await settled(AbortSignal.timeout(CANCEL_GRACE_MS)).catch(() => {
        throw new Error(`A lesson that timed out was still being written ${CANCEL_GRACE_MS} ms after it was stopped`);
      });
      // Its calls count, including any cut short with no known cost.
      await api("/usage");
      recordTurn("lesson", [...runIdsOf(row.sessionId)], tapsFrom, offered, { attempts: [], lessonTopic: row.topicTitle }, latency, turnError, row.sessionId);
      throw new TrialTimeout(turnError);
    }
    await api("/usage");
    const runIds = [...runIdsOf(row.sessionId)];
    const turn = recordTurn("lesson", runIds, tapsFrom, offered, { attempts: [], lessonTopic: row.topicTitle }, latency, undefined, row.sessionId);
    if (lessons.findLesson(lesson.id)?.status !== "ready") {
      stopReason = `The lesson "${row.topicTitle}" wasn't written (${lessons.findLesson(lesson.id)?.status})`;
      return;
    }
    // Answer every check in the lesson, in reading order, then finish it.
    const sectionIds = (lessons.latestVersion(lesson.id)?.sectionIds as string[] | undefined) ?? [];
    const sections = sectionIds.length ? db.select().from(schema.lessonSections).where(inArray(schema.lessonSections.id, sectionIds)).all() : [];
    const all = artifactsById();
    for (const id of sectionIds) {
      const artifactId = sections.find((s) => s.id === id)?.artifactId;
      const a = artifactId ? all.get(artifactId) : undefined;
      if (!artifactId || !a || !checkKinds.includes(a.kind) || answered(artifactId)) continue;
      const record = await answer(artifactId, a.kind, a.spec);
      if (record) turn.attempts.push(record);
    }
    const finished = await tryApi(`/lessons/${lesson.id}/finish`, { method: "POST" });
    if (!finished || finished.status !== 200) stopReason = `The lesson "${row.topicTitle}" couldn't be finished: ${finished ? await finished.text() : "no response"}`;
  };

  /** The learner's message for a `say` step: the script's text, or the simulator model's, in character. */
  const learnerMessage = async (step: Extract<LearnerStep, { do: "say" }>): Promise<string> => {
    if (simModelId === "mock:scripted") return step.text;
    const prompt = [
      "The conversation so far:",
      learnerView(turns, artifactsById()) || "(nothing yet: this is your first message)",
      "",
      `Write your next message. ${step.intent ?? "Say this in your own words, keeping its meaning and any question it asks."}`,
      `${ECHO_MARK}${step.text}`,
    ].join("\n");
    for (let attempt = 1; attempt <= 2; attempt++) {
      ensureBudget();
      ensureTime();
      const signal = AbortSignal.any([trialDeadline, AbortSignal.timeout(options.simTimeoutMs ?? 60_000)]);
      sim.calls++;
      let text: string;
      try {
        const model = (options.resolveSimModel ?? defaultSimResolver)(simModelId);
        let resultText: string;
        let resultUsage: Parameters<typeof pricedUsage>[1];
        let resultMetadata: unknown;
        if (billingOf(simModelId) === "subscription") {
          // ADR-015: ChatGPT plan calls must stream with store: false and developer-role instructions.
          let streamError: unknown;
          const stream = streamText({
            model,
            system: SIM_SYSTEM(persona),
            prompt,
            ...callOptionsFor({ model: simModelId, effort: null }),
            abortSignal: signal,
            onError: ({ error }) => {
              streamError ??= error;
            },
          });
          const finalStep = Promise.resolve(stream.finalStep);
          finalStep.catch(() => {});
          let step: Awaited<typeof finalStep>;
          try {
            step = await Promise.race([finalStep, whenAborted(signal)]);
          } catch (error) {
            throw streamError ?? error;
          }
          if (streamError) throw streamError;
          resultText = step.text;
          resultUsage = step.usage;
          resultMetadata = step.providerMetadata;
        } else {
          const result = await Promise.race([generateText({ model, system: SIM_SYSTEM(persona), prompt, maxRetries: 1, abortSignal: signal }), whenAborted(signal)]);
          resultText = result.text;
          resultUsage = result.usage;
          resultMetadata = result.providerMetadata;
        }
        const usage = await pricedUsage({ model: simModelId, ...(options.prices ? { prices: options.prices } : {}), ...(options.catalog ? { catalog: options.catalog } : {}) }, resultUsage, resultMetadata);
        sim.usage = addUsage(sim.usage, usage);
        budget.charge(usage, `The learner simulator ${simModelId}`);
        text = cleanMessage(resultText);
      } catch (e) {
        // A call that failed or timed out may still have been billed: its cost is unknown (unless scripted or ChatGPT plan).
        const free = simModelId.startsWith("mock:") || billingOf(simModelId) === "subscription";
        const unknown: TrialUsage = { ...emptyUsage(), calls: 1, unknownCostCalls: free ? 0 : 1 };
        sim.usage = addUsage(sim.usage, unknown);
        budget.charge(unknown, `The learner simulator ${simModelId}`);
        const reason = signal.aborted ? `the simulator didn't answer within ${options.simTimeoutMs ?? 60_000} ms` : `the simulator call failed: ${chatGptErrorText(e) ?? (e instanceof Error ? e.message : String(e))}`;
        sim.protocolErrors.push(reason);
        throw new SimulatorError(reason);
      }
      const violation = protocolViolation(text);
      if (!violation) return text;
      sim.protocolErrors.push(violation);
      if (attempt === 2) throw new SimulatorError(`${violation} (twice)`);
    }
    throw new SimulatorError("unreachable");
  };

  const snapshotCourse = (): TrialResult["course"] | undefined => {
    if (!courseId) return undefined;
    const lessonRows = lessons.listLessons(courseId);
    return {
      syllabusWritten: Boolean(store.latestSyllabus(courseId)),
      lessons: lessonRows.map((l) => {
        const ids = (lessons.latestVersion(l.id)?.sectionIds as string[] | undefined) ?? [];
        const rows = ids.length ? db.select().from(schema.lessonSections).where(inArray(schema.lessonSections.id, ids)).all() : [];
        return {
          topic: l.topicTitle,
          status: l.status,
          sections: ids.flatMap((id) => {
            const s = rows.find((r) => r.id === id);
            return s ? [{ kind: s.kind === "prose" ? "prose" : (s.artifactId ? (artifactsById().get(s.artifactId)?.kind ?? "artifact") : "artifact"), revisits: (s.revisits as string[]) ?? [] }] : [];
          }),
        };
      }),
    };
  };

  try {
    // A tutor turn that failed ends the trial: the learner has nothing to answer.
    for (let i = 0; i < script.length && !stopReason && !error; i++) {
      const step = script[i]!;
      if (step.do === "new-session") {
        sessionId = ((await (await api("/sessions", { method: "POST" })).json()) as { id: string }).id;
        sessionNumber++;
      } else if (step.do === "lesson") {
        await lessonStep();
      } else {
        const text = await learnerMessage(step);
        // The learner answers what the tutor asks, by the persona's plan, before its next step.
        await followChecks(await learnerTurn(text));
      }
    }
  } catch (e) {
    if (e instanceof SimulatorError) {
      status = "invalid";
      error = `Simulator protocol error: ${e.message}`;
    } else if (e instanceof BudgetStop) {
      status = "skipped";
      stopReason = `${e.message} during the trial, after ${turns.length} turn(s)`;
      error = stopReason;
    } else if (e instanceof TrialTimeout) {
      status = "failed";
      error = e.message;
    } else {
      status = "failed";
      error = e instanceof Error ? e.message : String(e);
    }
  }
  // Nothing may still be writing when the database is read and closed: no run, and no lesson being generated.
  if (!(await settled(AbortSignal.timeout(CANCEL_GRACE_MS)).then(() => true, () => false))) {
    killRuns();
    await settled(AbortSignal.timeout(CANCEL_GRACE_MS)).catch(() => {
      if (!error) error = `A run was still going ${CANCEL_GRACE_MS} ms after it was stopped`;
      if (status === "completed") status = "failed";
    });
  }
  await tryApi("/usage");
  if (status === "completed" && error) status = "failed";

  const after = countRows(db);
  const conceptRows = db.select().from(schema.concepts).all();
  const nameOf = new Map(conceptRows.map((c) => [c.id, c.name]));
  const diff: DbDiff = {
    counts: Object.fromEntries(Object.keys(before).map((t) => [t, after[t]! - before[t]!])),
    memories: db.select().from(schema.memories).all().filter((m) => !seededMemories.has(m.id)).map((m) => ({ id: m.id, kind: m.kind, text: m.text, concept: m.concept, status: m.status, replacesId: m.replacesId })),
    conceptEdges: db.select().from(schema.conceptSessionEdges).all().filter((e) => !knownEdges.has(e.id)).map((e) => ({ from: nameOf.get(e.fromId) ?? e.fromId, to: nameOf.get(e.toId) ?? e.toId, kind: e.kind, status: e.status })),
    concepts: conceptRows.filter((c) => !knownConcepts.has(c.id)).map((c) => ({ key: c.key, name: c.name })),
  };
  const course = snapshotCourse();
  const artifactRows = db.select().from(schema.artifacts).all();
  const rawReply = turns.map((t) => t.rawReply).filter(Boolean).join("\n\n");
  const reply = turns.map((t) => t.reply).filter(Boolean).join("\n\n");
  const usage = turns.reduce((u, t) => addUsage(u, t.usage), emptyUsage());
  const transcriptTurns: NonNullable<TrialTranscript["turns"]> = turns.map((t) => ({
    kind: t.kind,
    session: t.session,
    ...(t.learnerMessage !== undefined ? { learnerMessage: t.learnerMessage } : {}),
    attempts: t.attempts,
    ...(t.lessonTopic ? { lessonTopic: t.lessonTopic } : {}),
    steps: turnSteps[t.index] ?? [],
    reply: t.reply,
  }));
  const first = turns[0];
  const transcript: TrialTranscript = {
    ...transcriptSeed(kase),
    ...(first?.learnerMessage !== undefined ? { learnerMessage: first.learnerMessage } : {}),
    steps: first ? (turnSteps[0] ?? []) : [],
    reply: first?.reply ?? "",
    turns: transcriptTurns,
  };
  const result: TrialResult = {
    caseId: kase.id,
    pillar: kase.pillar,
    tags: kase.tags ?? [],
    model: spec.model,
    effort: spec.effort,
    trial: spec.trial,
    status,
    ...(error ? { error } : {}),
    rawReply,
    reply,
    toolCalls,
    artifacts: artifactRows.map((a) => ({ id: a.id, kind: a.kind, toolCallId: a.toolCallId, spec: a.spec })),
    db: diff,
    citations: { emitted: citationRefsIn(rawReply), verified: citationRefsIn(reply) },
    steps: turns.reduce((n, t) => n + t.steps, 0),
    latencyMs: Math.round(performance.now() - started),
    usage,
    checks: [],
    pass: false,
    transcript,
    turns,
    simulator: sim,
    attempts,
    sessions: sessionNumber,
    ...(course ? { course } : {}),
    ...(stopReason ? { stopReason } : {}),
  };
  const checks = scoreTrial(kase, result, { memoryIds: seeded.memoryIds });
  return { ...result, checks, pass: result.status === "completed" && checks.every((c) => c.pass) };
}
