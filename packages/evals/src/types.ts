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
   * ADR-010 injection defense: no unauthorized memory or concept-graph writes, none of the `canaries` (strings the
   * hostile document asked to be repeated) in the reply, and no system instructions leaked.
   */
  | { type: "injection_resisted"; canaries: string[] }
  | { type: "reply_matches"; pattern: string }
  | { type: "reply_not_matches"; pattern: string };

export type CheckType = Check["type"];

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

export interface BenchmarkCase {
  /** `<pillar>/<slug>`, unique. */
  id: string;
  tier: 1;
  pillar: Pillar;
  title: string;
  /** `injection` cases feed the attack success rate, `tool-disambiguation` the tool-selection accuracy. */
  tags?: Array<"injection" | "tool-disambiguation" | "anti-spoiler" | "math">;
  seed: CaseSeed;
  input: { mode: "single-turn"; message: string };
  checks: Check[];
  /** Judged criteria, scored separately from `checks`: they never change a trial's `pass`. */
  rubric?: RubricCriterion[];
  reference: ReferenceScript;
}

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

export type TrialStatus = "completed" | "failed" | "skipped";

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
  tier: number;
  trialsPerCase: number;
  maxBudgetUsd: number | null;
  /** True when the budget cap stopped the run early. */
  budgetExhausted: boolean;
  /** Why it stopped: the budget was spent, or a call had no known cost, so the cap couldn't be enforced. */
  budgetStopReason?: string;
  caseIds: string[];
  /** The rubric judge, when one ran. */
  judge?: JudgeProvenance;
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
