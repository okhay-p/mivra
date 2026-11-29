import type { ConceptMastery, MasteryRecord, MasteryStatus, MasterySummary } from "@mivra/protocol";
import type { LessonStore } from "../store/lesson-store.js";
import type { EvidenceRow, SessionStore } from "../store/session-store.js";
import { conceptKey, deriveConceptState } from "./learner-context.js";

/**
 * The learner's mastery record (Phase 1A): what their graded attempts say about each concept, grouped into
 * strengths, focus areas, concepts still being practised or unsure, and (for a course) concepts not started.
 * Derived from the attempts on every request, never stored, so it can't drift from the evidence (ADR-009).
 */

/**
 * Most attempts a record reads. Far above the prompt's MAX_EVIDENCE, so a course's record or the dashboard doesn't
 * lose older practice; past it the oldest evidence is left out and the record says so.
 */
export const MASTERY_EVIDENCE_LIMIT = 20_000;
/** A strength needs at least this many scored answers (grader or review), so one lucky answer isn't one. */
export const STRENGTH_MIN_SCORED = 2;
/** ...at least this share of them right... */
export const STRENGTH_MIN_ACCURACY = 0.8;
/** ...and the latest within this many days: older practice may have faded, so it reads as practising. */
export const STRENGTH_RECENCY_DAYS = 60;
/** Below this share right, over at least two scored answers, a concept is a focus area even if the last was right. */
export const FOCUS_MAX_ACCURACY = 0.5;
/** The window the record's `recent` evidence count covers. */
export const RECENT_EVIDENCE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

interface Tally {
  key: string;
  concept: string;
  attempts: number;
  correct: number;
  incorrect: number;
  unsure: number;
  modelJudged: number;
  modelApproved: number;
  lastResult: "correct" | "incorrect" | "unsure";
  lastSeen: string;
  lastAt: Date;
  /** Whether the newest scored (not "Not sure") attempt was right; undefined if every attempt was "Not sure". */
  latestScoredRight: boolean | undefined;
}

/**
 * Builds on deriveConceptState, which already separates "Not sure" and model-judged attempts, with what mastery needs
 * besides: the grader's right and wrong answers apart from the reviews', and the newest scored result. Newest first.
 */
function tally(rows: EvidenceRow[]): Tally[] {
  const extra = new Map<string, { modelApproved: number; lastAt: Date; latestScoredRight: boolean | undefined }>();
  for (const row of rows) {
    if (!row.concept) continue;
    const key = conceptKey(row.concept);
    let entry = extra.get(key);
    if (!entry) extra.set(key, (entry = { modelApproved: 0, lastAt: row.createdAt, latestScoredRight: undefined }));
    const unsure = !row.correct && Boolean(row.unsure);
    if (row.judge === "model" && row.correct) entry.modelApproved += 1;
    if (!unsure && entry.latestScoredRight === undefined) entry.latestScoredRight = row.correct;
  }
  return deriveConceptState(rows).map((state) => {
    const key = conceptKey(state.concept);
    const { modelApproved, lastAt, latestScoredRight } = extra.get(key)!;
    const unsure = state.unsure ?? 0;
    const modelJudged = state.modelJudged ?? 0;
    // deriveConceptState counts an approving review as correct; the grader's own verdicts are the rest.
    const correct = state.correct - modelApproved;
    const incorrect = state.attempts - unsure - modelJudged - correct;
    return { key, concept: state.concept, attempts: state.attempts, correct, incorrect, unsure, modelJudged, modelApproved, lastResult: state.lastResult, lastSeen: state.lastSeen, lastAt, latestScoredRight };
  });
}

/** Where one concept stands. Exported for the thresholds' tests. */
export function classify(t: Omit<Tally, "key" | "concept" | "lastSeen">, now: Date): Exclude<MasteryStatus, "not_started"> {
  if (t.lastResult === "unsure" || t.latestScoredRight === undefined) return "unsure";
  const graded = t.correct + t.incorrect;
  const scored = graded + t.modelJudged;
  const accuracy = (t.correct + t.modelApproved) / scored;
  if (!t.latestScoredRight) return "focus";
  if (scored >= 2 && accuracy < FOCUS_MAX_ACCURACY) return "focus";
  // A review is an opinion (ADR-016): it counts toward a strength, but only beside at least one grader verdict.
  const fresh = now.getTime() - t.lastAt.getTime() <= STRENGTH_RECENCY_DAYS * DAY_MS;
  if (scored >= STRENGTH_MIN_SCORED && graded >= 1 && accuracy >= STRENGTH_MIN_ACCURACY && fresh) return "strength";
  return "practicing";
}

const summaryOf = (t: Tally, status: MasteryStatus): MasterySummary => ({
  status,
  attempts: t.attempts,
  correct: t.correct,
  incorrect: t.incorrect,
  unsure: t.unsure,
  modelJudged: t.modelJudged,
  modelApproved: t.modelApproved,
});

/** Reads up to the limit, plus one to tell whether more was left out. */
function readEvidence(store: SessionStore, sessionIds?: string[]): { rows: EvidenceRow[]; truncated: boolean } {
  const rows = store.listRecentEvidence(MASTERY_EVIDENCE_LIMIT + 1, { withConcept: true, ...(sessionIds ? { sessionIds } : {}) });
  const truncated = rows.length > MASTERY_EVIDENCE_LIMIT;
  return { rows: truncated ? rows.slice(0, MASTERY_EVIDENCE_LIMIT) : rows, truncated };
}

/** Builds a record from evidence rows (newest first) and, for a course, the syllabus topics' concepts. */
export function masteryRecord(
  rows: EvidenceRow[],
  options: { now: Date; truncated?: boolean; courseId?: string; topics?: { title: string; concepts: string[] }[] },
): MasteryRecord {
  const { now } = options;
  const tallies = tally(rows);
  const topicsOf = new Map<string, { concept: string; topics: string[] }>();
  for (const topic of options.topics ?? []) {
    for (const concept of topic.concepts) {
      const key = conceptKey(concept);
      if (!key) continue;
      const entry = topicsOf.get(key) ?? { concept, topics: [] };
      if (!entry.topics.includes(topic.title)) entry.topics.push(topic.title);
      topicsOf.set(key, entry);
    }
  }
  const record: MasteryRecord = {
    scope: options.courseId ? "course" : "global",
    ...(options.courseId ? { courseId: options.courseId } : {}),
    evidence: { attempts: 0, graded: 0, modelJudged: 0, unsure: 0, recent: 0, recentDays: RECENT_EVIDENCE_DAYS },
    truncated: options.truncated ?? false,
    strengths: [],
    focus: [],
    practicing: [],
    unsure: [],
    notStarted: [],
  };
  const since = now.getTime() - RECENT_EVIDENCE_DAYS * DAY_MS;
  for (const row of rows) {
    if (!row.concept) continue;
    record.evidence.attempts += 1;
    if (row.judge === "model") record.evidence.modelJudged += 1;
    else if (!row.correct && row.unsure) record.evidence.unsure += 1;
    else record.evidence.graded += 1;
    if (row.createdAt.getTime() >= since) record.evidence.recent += 1;
  }
  const group = { strength: record.strengths, focus: record.focus, practicing: record.practicing, unsure: record.unsure } as const;
  for (const t of tallies) {
    const status = classify(t, now);
    const topics = topicsOf.get(t.key)?.topics;
    group[status].push({ concept: t.concept, ...summaryOf(t, status), lastResult: t.lastResult, lastSeen: t.lastSeen, ...(topics ? { topics } : {}) });
  }
  const attempted = new Set(tallies.map((t) => t.key));
  for (const [key, { concept, topics }] of topicsOf) {
    if (attempted.has(key)) continue;
    record.notStarted.push({ concept, status: "not_started", attempts: 0, correct: 0, incorrect: 0, unsure: 0, modelJudged: 0, modelApproved: 0, lastResult: null, lastSeen: null, topics });
  }
  return record;
}

/** The learner's record across everything they have answered. */
export function globalMastery(store: SessionStore, now = new Date()): MasteryRecord {
  const { rows, truncated } = readEvidence(store);
  return masteryRecord(rows, { now, truncated });
}

/**
 * A course's record: attempts in its placement session (which is also where the tutor teaches it) and in every one of
 * its lessons' hidden sessions, plus the concepts its latest syllabus teaches that haven't been answered on yet.
 * Undefined for an unknown course.
 */
export function courseMastery(courseId: string, { store, lessons }: { store: SessionStore; lessons: LessonStore }, now = new Date()): MasteryRecord | undefined {
  const course = store.findCourse(courseId);
  if (!course) return undefined;
  const sessionIds = [course.sessionId, ...lessons.listLessons(courseId).map((l) => l.sessionId)];
  const { rows, truncated } = readEvidence(store, sessionIds);
  const topics = (store.latestSyllabus(courseId)?.topics ?? []).map((t) => ({ title: t.title, concepts: t.concepts }));
  return masteryRecord(rows, { now, truncated, courseId, topics });
}

/** Every answered concept's standing by conceptKey, for marking concept nodes in the graph views. */
export function masteryByConcept(record: MasteryRecord): Map<string, MasterySummary> {
  const byKey = new Map<string, MasterySummary>();
  for (const c of [...record.strengths, ...record.focus, ...record.practicing, ...record.unsure]) {
    const { concept, lastResult: _r, lastSeen: _s, topics: _t, ...summary } = c satisfies ConceptMastery;
    byKey.set(conceptKey(concept), summary);
  }
  return byKey;
}
