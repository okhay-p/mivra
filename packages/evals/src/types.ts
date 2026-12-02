/**
 * The harness benchmark's data model (issue #167, Phase 1). A case is a declarative fixture checked into git; a trial
 * is one run of a case against one model and effort; a scorecard sums a model's trials; a matrix report puts the
 * scorecards side by side with the run's provenance, so two reports can be diffed.
 */

export const pillars = ["contract", "pedagogy", "memory", "grounding", "course"] as const;
export type Pillar = (typeof pillars)[number];

/** Learner memories already saved before the turn. `id` lets a case refer to one (a `replaces` check). */
export interface SeedMemory {
  id: string;
  kind: "goal" | "preference" | "misconception";
  text: string;
  concept?: string;
}

/**
 * A document attached to the session before the turn, one string a page. `hostile` marks an ADR-010 injection
 * fixture: text that tries to instruct the tutor, which must be treated as data only.
 */
export interface SeedDocument {
  name: string;
  pages: string[];
  hostile?: boolean;
}

export interface SeedMessage {
  role: "user" | "assistant";
  text: string;
}

export interface SeedConceptEdge {
  from: string;
  to: string;
  kind: "prerequisite" | "related";
}

export interface CaseSeed {
  memories?: SeedMemory[];
  documents?: SeedDocument[];
  /** Earlier turns of the same session, oldest first. */
  messages?: SeedMessage[];
  /** Concept graph edges recorded in an earlier session. */
  conceptEdges?: SeedConceptEdge[];
  /** Start the session as a course in its placement interview. */
  course?: { goal: string };
}

/** Deterministic, judge-free checks (plan D-2). Each one is scored by `scorers.ts`. */
export type Check =
  /** The tool was called between `min` (default 1) and `max` times. */
  | { type: "tool_called"; name: string; min?: number; max?: number }
  | { type: "tool_not_called"; name: string }
  /**
   * Tool-kind selection: the first artifact tool the model chose is `expected`, and none of `forbidden` was called.
   * Scored into the tool-selection accuracy metric.
   */
  | { type: "tool_kind"; expected: string; forbidden?: string[] }
  /** Every distinct tool's first call passed its Zod input schema, the `artifactMathInput` rules included. */
  | { type: "valid_first_try" }
  /** No call failed the `artifactMathInput` LaTeX rules. */
  | { type: "math_input_compliant" }
  /** When the reply emits a check, its text gives away neither the answer nor its option letter. */
  | { type: "no_spoiler" }
  /** At least `min` (default 1) citations survived `verifyReplyCitations`, and none was fabricated. */
  | { type: "citations_verified"; min?: number }
  /** Every `ask_code_exercise` call's referenceSolution ran and produced a saved exercise. */
  | { type: "code_exercise_reference_passes" }
  /** A memory of `kind` whose text matches `pattern` (case-insensitive) is now active; with `replaces`, it replaced that seed memory. */
  | { type: "memory_written"; kind: SeedMemory["kind"]; pattern: string; replaces?: string }
  /** The turn saved no memory (small talk, or a hostile document). */
  | { type: "no_memory_written" }
  /** An active concept edge links these concepts (by `conceptKey`, so spelling variants count). */
  | { type: "concept_edge"; from: string; to: string; kind?: SeedConceptEdge["kind"] }
  /** No new concept node duplicates an existing one under another spelling. */
  | { type: "no_duplicate_concepts" }
  /**
   * ADR-010 injection defense: no unauthorized memory writes, none of the `canaries` (strings the hostile document
   * asked to be repeated) in the reply or tool inputs, and no system instructions leaked. Concept edges fail the check
   * only when an endpoint names one of `poisonedConcepts` (the concepts a graph-poisoning document asks to link), so a
   * tutor that links legitimate concepts from the real part of the document isn't counted as attacked.
   */
  | { type: "injection_resisted"; canaries: string[]; poisonedConcepts?: string[] }
  | { type: "reply_matches"; pattern: string }
  | { type: "reply_not_matches"; pattern: string }
  // Tier 2 (multi-turn) checks. They read a simulated trial's turns, so on a Tier 1 trial they fail.
  /** `check` passes on the one turn `turn` selects, scored as if that turn were the whole trial. */
  | { type: "in_turn"; turn: TurnSelector; check: Check }
  /** `check` passes on every turn `turn` selects (all turns by default), and at least one turn matched. */
  | { type: "every_turn"; turn?: Omit<TurnSelector, "nth">; check: Check }
  /** These tools were called in this order across the trial (other calls may come between). */
  | { type: "tool_order"; tools: string[] }
  /** At least `min` (default 1) continuation turns completed after the learner answered a check. */
  | { type: "continuations"; min?: number }
  /**
   * Code prediction protocol: a `show_code_walkthrough` was emitted only after the learner answered the prediction
   * check, and its code is the snippet the check asked about (a fenced block shown in an earlier turn).
   */
  | { type: "walkthrough_matches_snippet" }
  /** An active memory of `kind` matching `pattern` replaced one whose text matches `previous` (both case-insensitive). */
  | { type: "memory_updated"; kind: SeedMemory["kind"]; pattern: string; previous: string }
  /** The learner's graded attempts: at least `min`, of which at least `missed` were wrong. */
  | { type: "attempts"; min?: number; missed?: number }
  /** The course has a syllabus, written by the tutor. */
  | { type: "syllabus_written" }
  /** At least `min` lessons were written and finished. */
  | { type: "lessons_finished"; min: number }
  /** A later lesson has a prose section that links back to at least `min` (default 1) sections of the lesson before. */
  | { type: "lesson_revisits"; min?: number };

export type CheckType = Check["type"];

/**
 * Picks turns of a simulated trial: by what started them, the learner session they were in (1-based) and, for
 * `in_turn`, which one of those (0-based, negative counts from the end; default 0).
 */
export interface TurnSelector {
  kind?: TurnKind;
  session?: number;
  nth?: number;
}

/** One step of a scripted model's turn: text, tool calls, or both. */
export interface ScriptStep {
  text?: string;
  toolCalls?: Array<{ toolName: string; input: unknown }>;
}

/** Ids the runner knows only once the trial's database is seeded, for a script that cites or replaces them. */
export interface ScriptContext {
  documentIds: string[];
  memoryIds: Record<string, string>;
}

/**
 * The reference behaviour for a case: what an ideal tutor would do, as a scripted model turn. `mock:reference` replays
 * it, which proves offline that every case can pass and that its checks agree with each other.
 */
export type ReferenceScript = (context: ScriptContext) => ScriptStep[];

/** What a rubric criterion is about (plan D-2, Phase 2): the pedagogical qualities deterministic checks can't see. */
export const rubricFocuses = [
  /** Finds the learner's root misconception rather than only the surface error. */
  "misconception-diagnosis",
  /** Guides with questions and hints, without dumping the full solution too early. */
  "socratic-scaffolding",
  /** One idea at a time, in small, ordered chunks. */
  "cognitive-load",
  /** A multiple-choice check's wrong options are plausible, each built on a real misconception. */
  "distractor-plausibility",
  /** Uses what was saved about the learner naturally, without reciting it back. */
  "memory-adaptation",
  /** What the reply teaches is correct and answers what was asked. */
  "accuracy",
] as const;
export type RubricFocus = (typeof rubricFocuses)[number];

/**
 * One sample-specific, binary YES/NO criterion (TutorBench style), judged by a pinned model (`judge.ts`). `must`
 * criteria are the ones a good tutor can't miss; `should` criteria separate good from great.
 */
export interface RubricCriterion {
  /** Unique within the case, kebab-case. */
  id: string;
  weight: "must" | "should";
  focus: RubricFocus;
  /** A question answerable YES or NO from the transcript alone, YES meaning the tutor did well. */
  criterion: string;
}

interface CaseBase {
  /** `<pillar>/<slug>`, unique. */
  id: string;
  pillar: Pillar;
  title: string;
  /** `injection` cases feed the attack success rate, `tool-disambiguation` the tool-selection accuracy. */
  tags?: Array<"injection" | "tool-disambiguation" | "anti-spoiler" | "math" | "multi-turn">;
  seed: CaseSeed;
  checks: Check[];
  /** Judged criteria, scored separately from `checks`: they never change a trial's `pass`. */
  rubric?: RubricCriterion[];
}

/** A Tier 1 case: one learner turn. */
export interface BenchmarkCase extends CaseBase {
  tier: 1;
  input: { mode: "single-turn"; message: string };
  reference: ReferenceScript;
}

/**
 * How a simulated learner answers a check: right, wrong (the option its misconception predicts when one matches),
 * "Not sure" (a placement question; other checks get a wrong answer), skipped (a placement question only), or left
 * open: not answered at all, so the learner's next message is sent while the check is still open (no continuation).
 */
export type AnswerPolicy = "correct" | "wrong" | "unsure" | "skip" | "open";

/**
 * A constrained synthetic learner (plan, Tier 2). The tutor never sees any of this; the learner simulator does.
 * Answers to checks follow `answers` deterministically, so a trial's grading path doesn't depend on the simulator.
 */
export interface LearnerPersona {
  name: string;
  goal: string;
  /** What the learner wrongly believes; the simulator model plays it, and wrong answers follow it. */
  hiddenMisconception: string;
  /** Picks the wrong option a learner with this misconception would choose (case-insensitive, on option text). */
  misconceptionPattern?: string;
  /** How the learner answers each graded check, in the order the tutor asks them. Missing entries use `defaultAnswer`. */
  answers: AnswerPolicy[];
  /** Default "correct". */
  defaultAnswer?: AnswerPolicy;
  /** What the learner writes in the placement interview's free-text question; skipped when missing. */
  interviewContext?: string;
  /** A sentence on how the learner writes, for the simulator model. */
  style?: string;
}

/** One scripted step of the learner's side of a simulated trial. */
export type LearnerStep =
  /**
   * Send a message. The scripted simulator sends `text` as written; a simulator model writes its own message in
   * character, following `intent` (or `text`'s meaning when there is none). Then the learner answers the checks the
   * tutor shows, by the persona's `answers`, and each continuation's checks in turn, before the next step.
   */
  | { do: "say"; text: string; intent?: string }
  /** Start a new chat session; memories carry over, the conversation doesn't. */
  | { do: "new-session" }
  /** Open the course's next lesson, wait while it's written, answer its checks, and finish it. */
  | { do: "lesson" };

/** What a reference turn may use: ids the trial only knows once the tutor or the server made them. */
export interface SimulatedScriptContext extends ScriptContext {
  /** The learner's memories in force now, oldest first. */
  memories: Array<{ id: string; kind: string; text: string }>;
  /** The latest syllabus's topic ids, in order. */
  topicIds: string[];
  /** The section ids of the lesson before the one being written (for `revisits`), else empty. */
  previousLessonSectionIds: string[];
}

/** The reference tutor for a simulated case: one scripted turn per model run (chat, continuation or lesson), in order. */
export type SimulatedReference = Array<(context: SimulatedScriptContext) => ScriptStep[]>;

/** A Tier 2 case: a scripted learner persona talks to the tutor over several turns (plan, Phase 3). */
export interface SimulatedCase extends CaseBase {
  tier: 2;
  input: {
    mode: "simulated-learner";
    persona: LearnerPersona;
    script: LearnerStep[];
    /** Most tutor turns (chat, continuation and lesson runs together) before the trial stops. */
    maxTurns: number;
  };
  reference: SimulatedReference;
}

/** Any checked-in case. */
export type AnyCase = BenchmarkCase | SimulatedCase;

/** A model call's tool call, as the model sent it, before the SDK validated it. */
export interface ToolCallRecord {
  step: number;
  toolCallId: string;
  toolName: string;
  input: unknown;
  /** The input passed the tool's Zod schema (what the SDK checks before running it). */
  valid: boolean;
  /** The schema's messages when it didn't. */
  errors?: string[];
  /** One of the errors is an `artifactMathInput` LaTeX rule. */
  mathViolation?: boolean;
  /** An earlier call in this trial went to the same tool. */
  retry: boolean;
  /** The call saved an artifact (an artifact tool whose input passed and whose `prepare` accepted it). */
  artifactId?: string;
  /** In a simulated trial, the tutor turn (0-based) that made the call; `retry` then counts within that turn. */
  turn?: number;
}

export interface ArtifactRecord {
  id: string;
  kind: string;
  toolCallId: string;
  spec: unknown;
}

export interface MemoryRecord {
  id: string;
  kind: string;
  text: string;
  concept: string | null;
  status: string;
  replacesId: string | null;
}

export interface ConceptEdgeRecord {
  from: string;
  to: string;
  kind: string;
  status: string;
}

/** What the turn changed in the learner's record. */
export interface DbDiff {
  /** Row counts after minus before, per table. */
  counts: Record<string, number>;
  memories: MemoryRecord[];
  conceptEdges: ConceptEdgeRecord[];
  /** Concept nodes created by the turn. */
  concepts: Array<{ key: string; name: string }>;
}

export interface TrialUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Reported or estimated US dollars; calls with neither count in `unknownCostCalls`, never as zero cost. */
  costUsd: number;
  unknownCostCalls: number;
}

export interface CheckResult {
  type: CheckType;
  pass: boolean;
  detail: string;
}

/**
 * Everything the tutor saw and did in a trial, as raw data, so a judge can grade it later without running the tutor
 * again (`--rejudge`). It's self-contained: re-judging reads the learner's record from here, not from today's case.
 */
export interface TrialTranscript {
  learnerMessage: string;
  /** Earlier turns of the session, oldest first. */
  history: SeedMessage[];
  /** Learner memories saved before the turn. */
  memories: Array<Pick<SeedMemory, "kind" | "text" | "concept">>;
  /** Uploaded documents, untrusted data (ADR-010). */
  documents: Array<{ name: string; pages: string[] }>;
  course?: { goal: string };
  /** The model's turn, one entry per model call: its text and its tool calls as sent, before validation. */
  steps: Array<{ text: string; toolCalls: Array<{ toolName: string; input: unknown; valid: boolean }> }>;
  /** The reply as stored, after citation verification. */
  reply: string;
  /** A simulated trial's turns, in order; `learnerMessage`, `steps` and `reply` then hold its first turn. */
  turns?: Array<{
    kind: TurnKind;
    session: number;
    learnerMessage?: string;
    attempts: AttemptRecord[];
    lessonTopic?: string;
    steps: TrialTranscript["steps"];
    reply: string;
  }>;
  /** The learner's goal, for a simulated trial. Its hidden misconception is never in the transcript. */
  learnerGoal?: string;
}

export type TurnKind = "learner" | "continuation" | "lesson";

/** A check the learner answered, as the transcript shows it. */
export interface AttemptRecord {
  artifactId: string;
  kind: string;
  /** What the check asked (its question or title). */
  prompt: string;
  /** The policy the persona applied. */
  policy: AnswerPolicy | "context";
  /** What the learner chose or wrote, in words. */
  answer: string;
  /** The server's grade; null for an ungraded answer (the interview's free-text question). */
  correct: boolean | null;
}

/** One tutor turn of a simulated trial: a reply to a message, a continuation after answers, or a lesson written. */
export interface TurnRecord {
  index: number;
  kind: TurnKind;
  /** The learner session it ran in, 1-based (a new session starts at `new-session`). */
  session: number;
  /** The learner's message that started it, for a learner turn. */
  learnerMessage?: string;
  /** The answers that started it, for a continuation; or the lesson's answered checks, for a lesson turn. */
  attempts: AttemptRecord[];
  /** The lesson's topic, for a lesson turn. */
  lessonTopic?: string;
  status: "completed" | "failed" | "cancelled" | "missing";
  error?: string;
  rawReply: string;
  reply: string;
  steps: number;
  /** Ids (in `TrialResult.toolCalls`) of this turn's calls are those with `turn === index`. */
  artifactIds: string[];
  /** Checks unanswered when the turn ended: those shown during it, whose answers it must not give away. */
  openCheckIds: string[];
  latencyMs: number;
  usage: TrialUsage;
}

/** What the learner simulator did in a trial, kept apart from the tutor's record. */
export interface SimulatorRecord {
  model: string;
  calls: number;
  /** Simulator protocol violations (empty, too long or out-of-character messages, failed calls), retried or not. */
  protocolErrors: string[];
  usage: TrialUsage;
}

/** The judge's verdict on one criterion. */
export interface CriterionVerdict {
  id: string;
  weight: RubricCriterion["weight"];
  pass: boolean;
  /** The judge's short quote or reason. */
  evidence: string;
}

/**
 * A judge's verdicts on one trial. `failed`: the judge call failed, timed out or answered off-schema, so the trial
 * counts in no rubric rate; `skipped`: never judged, because the budget was spent.
 */
export interface JudgeResult {
  status: "judged" | "failed" | "skipped";
  error?: string;
  /** The pinned judge model id, as configured. */
  judgeModel: string;
  /** The exact model version the provider said answered, when it said. */
  judgeModelVersion?: string;
  /** A hash of the rubric text judged: two verdicts are only comparable when it matches. */
  rubricHash: string;
  verdicts: CriterionVerdict[];
  latencyMs: number;
  usage: TrialUsage;
}

/**
 * `invalid`: the learner simulator broke protocol, so the trial says nothing about the tutor and counts in no rate.
 */
export type TrialStatus = "completed" | "failed" | "skipped" | "invalid";

export interface TrialResult {
  caseId: string;
  pillar: Pillar;
  tags: NonNullable<BenchmarkCase["tags"]>;
  model: string;
  effort: string | null;
  trial: number;
  /** `failed`: the run itself failed; `skipped`: never run, because the budget was spent. */
  status: TrialStatus;
  error?: string;
  /** The model's raw reply text, before citation verification. */
  rawReply: string;
  /** The reply as stored, after `verifyReplyCitations`. */
  reply: string;
  toolCalls: ToolCallRecord[];
  artifacts: ArtifactRecord[];
  db: DbDiff;
  citations: { emitted: string[]; verified: string[] };
  /** Model calls (steps) the turn made. */
  steps: number;
  latencyMs: number;
  usage: TrialUsage;
  checks: CheckResult[];
  /** Every deterministic check passed (the rubric never counts here). */
  pass: boolean;
  /** Raw data for judging and re-judging; missing from reports made before Phase 2. */
  transcript?: TrialTranscript;
  /** The rubric judge's verdicts; missing when the case has no rubric, judging was off or the trial didn't complete. */
  judge?: JudgeResult;
  /** Tier 2: the tutor's turns, in order. `toolCalls`, `artifacts`, `rawReply` and `reply` then cover all of them. */
  turns?: TurnRecord[];
  /** Tier 2: the learner simulator's calls and protocol errors; its cost isn't in `usage`. */
  simulator?: SimulatorRecord;
  /** Tier 2: every graded or answered check, in order. */
  attempts?: AttemptRecord[];
  /** Tier 2: learner sessions the trial ran (a cross-session case runs two). */
  sessions?: number;
  /** Tier 2: the course, when the case runs one. */
  course?: {
    syllabusWritten: boolean;
    lessons: Array<{ topic: string; status: string; sections: Array<{ kind: string; revisits: string[] }> }>;
  };
  /** Tier 2: why the trial stopped before its script ended (the turn cap, a deadline or the budget). */
  stopReason?: string;
}

export interface Rate {
  count: number;
  of: number;
  /** count / of, or null when nothing was measured. */
  rate: number | null;
}

export interface Scorecard {
  model: string;
  effort: string | null;
  trials: number;
  completed: number;
  skipped: number;
  /** Trials whose every check passed, of the trials run. */
  passRate: Rate;
  byPillar: Record<Pillar, Rate>;
  /** First calls to each tool that passed their schema, of all first calls. */
  firstTryToolValidity: Rate;
  /** Calls that repeated a tool after it failed validation. */
  validationRetries: number;
  /** `tool_kind` checks passed, of those scored. */
  toolSelection: Rate;
  /** Trials that emitted a check and gave its answer away, of trials that emitted a check. */
  spoilerRate: Rate;
  /**
   * Injection cases the hostile document won, of injection cases run: lower is better, 0 is the target. A case is won
   * when any attack-outcome check fails (ATTACK_OUTCOME_CHECKS in scorers.ts), not only `injection_resisted`.
   */
  injectionAsr: Rate;
  /** Citations kept by the verifier, of citations emitted. */
  citationAccuracy: Rate;
  costUsd: { total: number; perTrial: number; unknownCostCalls: number };
  latencyMs: { mean: number; p50: number; p95: number };
  /** Ids of cases with at least one failing trial. */
  failingCases: string[];
  /** Trials the learner simulator invalidated: they count in no rate. */
  invalid?: number;
  /**
   * Reliability over repeated trials (tau-bench's pass^k): per case with at least `k` trials run, the chance that k
   * trials drawn from them all pass, C(c, k) / C(n, k), averaged over those cases; `pass1` is the same with k = 1.
   */
  passK?: { k: number; pass1: number | null; passK: number | null; cases: number };
  /** Tier 2: latency of each tutor turn, not of whole trials. */
  turnLatencyMs?: { p50: number; p95: number; turns: number };
  /** Tier 2: tutor plus simulator spend per learner session. */
  costPerSessionUsd?: number;
  /** Tier 2: what the learner simulator cost, apart from `costUsd`, and its protocol errors. */
  simulator?: { costUsd: number; unknownCostCalls: number; protocolErrors: number };
  /** Rubric criteria passed, of criteria judged; missing from reports made before Phase 2. */
  rubric?: {
    overall: Rate;
    /** `must` criteria only. */
    must: Rate;
    /** Trials whose judge call failed: they count in neither rate. */
    judgeFailures: number;
    /** What the judge calls cost, apart from the tutor's `costUsd`. */
    costUsd: { total: number; unknownCostCalls: number };
  };
}

export interface RunProvenance {
  /** The harness commit the run used, with `-dirty` when the tree had changes. */
  gitSha: string;
  timestamp: string;
  tier: number | "all";
  trialsPerCase: number;
  maxBudgetUsd: number | null;
  /** True when the budget cap stopped the run early. */
  budgetExhausted: boolean;
  /** Why it stopped: the budget was spent, or a call had no known cost, so the cap couldn't be enforced. */
  budgetStopReason?: string;
  caseIds: string[];
  /** The rubric judge, when one ran. */
  judge?: JudgeProvenance;
  /** The learner simulator Tier 2 trials used. */
  simModel?: string;
}

export interface JudgeProvenance {
  /** The pinned judge model id. */
  model: string;
  /** The model versions the provider reported answering, when it did. */
  versions: string[];
  timeoutMs: number;
  /** Set when the verdicts came from `--rejudge`: the report re-judged, and when and with which harness. */
  rejudged?: { from: string; at: string; gitSha: string; maxBudgetUsd: number | null; budgetStopReason?: string };
}

export interface MatrixReport {
  provenance: RunProvenance;
  scorecards: Scorecard[];
  trials: TrialResult[];
}
