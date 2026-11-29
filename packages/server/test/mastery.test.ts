import { ConceptGraphViewQuery, MasteryRecord, NoteGraphView, NoteGraphViewQuery, type ConceptGraph, type ConceptMastery } from "@mivra/protocol";
import type { UIMessage } from "ai";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb } from "../src/db/client.js";
import { artifacts, attempts } from "../src/db/schema.js";
import { conceptGraphView, noteGraphView } from "../src/notes/graph-view.js";
import { MAX_EVIDENCE } from "../src/runtime/learner-context.js";
import { RECENT_EVIDENCE_DAYS, STRENGTH_RECENCY_DAYS, courseMastery, globalMastery, masteryByConcept, masteryRecord } from "../src/runtime/mastery.js";
import { createLessonStore } from "../src/store/lesson-store.js";
import { createSessionStore, type EvidenceRow } from "../src/store/session-store.js";

const NOW = new Date("2026-11-30T12:00:00Z");
const daysAgo = (days: number, minutes = 0) => new Date(NOW.getTime() - days * 86_400_000 - minutes * 60_000);

let nextId = 0;
/** Evidence rows are newest first: pass them in that order. */
const row = (concept: string, correct: boolean, at: Date, extra: Partial<EvidenceRow> = {}): EvidenceRow => ({ id: `a${nextId++}`, concept, correct, createdAt: at, judge: "grader", ...extra });
const record = (rows: EvidenceRow[]) => MasteryRecord.parse(masteryRecord(rows, { now: NOW }));
const names = (list: ConceptMastery[]) => list.map((c) => c.concept);

describe("masteryRecord", () => {
  it("never calls a single right answer a strength", () => {
    const r = record([row("closures", true, daysAgo(1))]);
    expect(names(r.strengths)).toEqual([]);
    expect(r.practicing).toMatchObject([{ concept: "closures", status: "practicing", attempts: 1, correct: 1, incorrect: 0 }]);
  });

  it("calls recent, mostly right answers a strength, but lets one fade once it's old", () => {
    const r = record([
      row("recursion", true, daysAgo(1)),
      row("recursion", true, daysAgo(2)),
      row("heaps", true, daysAgo(STRENGTH_RECENCY_DAYS + 5)),
      row("heaps", true, daysAgo(STRENGTH_RECENCY_DAYS + 6)),
      row("heaps", true, daysAgo(STRENGTH_RECENCY_DAYS + 7)),
    ]);
    expect(names(r.strengths)).toEqual(["recursion"]);
    expect(names(r.practicing)).toEqual(["heaps"]);
  });

  it("puts a concept whose latest answer was wrong, or mostly wrong, in focus areas", () => {
    const r = record([
      row("graphs", false, daysAgo(1)),
      row("graphs", true, daysAgo(2)),
      row("graphs", true, daysAgo(3)),
      row("tries", true, daysAgo(1)),
      row("tries", false, daysAgo(2)),
      row("tries", false, daysAgo(3)),
      row("sets", true, daysAgo(1)),
      row("sets", false, daysAgo(2)),
    ]);
    expect(names(r.focus)).toEqual(["graphs", "tries"]);
    // Half right with the latest right: still being practised, neither a strength nor a focus area.
    expect(names(r.practicing)).toEqual(["sets"]);
  });

  it("keeps \"Not sure\" apart from wrong answers", () => {
    const r = record([row("monads", false, daysAgo(1), { unsure: true }), row("monads", false, daysAgo(2)), row("functors", false, daysAgo(1), { unsure: true })]);
    expect(r.unsure).toMatchObject([
      { concept: "monads", status: "unsure", attempts: 2, incorrect: 1, unsure: 1, lastResult: "unsure" },
      { concept: "functors", status: "unsure", attempts: 1, incorrect: 0, unsure: 1 },
    ]);
    expect(r.focus).toEqual([]);
    // A "Not sure" followed by right answers is no longer unsure.
    expect(record([row("monads", true, daysAgo(1)), row("monads", true, daysAgo(2)), row("monads", false, daysAgo(3), { unsure: true })]).strengths).toMatchObject([{ concept: "monads", unsure: 1 }]);
  });

  it("counts milestone reviews apart from the grader, and lets a rejecting review hold a strength back", () => {
    const passed = record([row("tokenizing", true, daysAgo(1), { judge: "model" }), row("tokenizing", true, daysAgo(1, 1))]);
    expect(passed.strengths).toMatchObject([{ concept: "tokenizing", attempts: 2, correct: 1, incorrect: 0, modelJudged: 1, modelApproved: 1 }]);

    const rejected = record([row("parsing", false, daysAgo(1), { judge: "model" }), row("parsing", true, daysAgo(1, 1)), row("parsing", true, daysAgo(2))]);
    expect(rejected.focus).toMatchObject([{ concept: "parsing", correct: 2, incorrect: 0, modelJudged: 1, modelApproved: 0 }]);

    // Reviews alone are opinions: they never make a strength without a grader's verdict.
    const reviewsOnly = record([row("design", true, daysAgo(1), { judge: "model" }), row("design", true, daysAgo(2), { judge: "model" })]);
    expect(names(reviewsOnly.practicing)).toEqual(["design"]);
    expect(reviewsOnly.evidence).toMatchObject({ attempts: 2, graded: 0, modelJudged: 2, unsure: 0 });
  });

  it("counts the evidence behind it, recent and all", () => {
    const r = record([row("a", true, daysAgo(1)), row("a", false, daysAgo(RECENT_EVIDENCE_DAYS + 1), { unsure: true }), row("b", true, daysAgo(2), { judge: "model" })]);
    expect(r.evidence).toEqual({ attempts: 3, graded: 1, modelJudged: 1, unsure: 1, recent: 2, recentDays: RECENT_EVIDENCE_DAYS });
    expect(r.truncated).toBe(false);
  });

  it("lists a syllabus's unanswered concepts as not started, with the topics that teach them", () => {
    const r = MasteryRecord.parse(
      masteryRecord([row("Loops", true, daysAgo(1))], {
        now: NOW,
        courseId: "c1",
        topics: [
          { title: "Basics", concepts: ["loops", "Variables"] },
          { title: "More", concepts: ["variables ", "Functions"] },
        ],
      }),
    );
    expect(r.scope).toBe("course");
    expect(r.practicing).toMatchObject([{ concept: "Loops", topics: ["Basics"] }]);
    expect(r.notStarted).toEqual([
      { concept: "Variables", status: "not_started", attempts: 0, correct: 0, incorrect: 0, unsure: 0, modelJudged: 0, modelApproved: 0, lastResult: null, lastSeen: null, topics: ["Basics", "More"] },
      expect.objectContaining({ concept: "Functions", topics: ["More"] }),
    ]);
  });
});

const userMessage = (text: string): UIMessage => ({ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] });
const spec = { concept: "x", question: "q?", options: [{ text: "a" }, { text: "b" }], correctOptionIndex: 0, explanation: "e" };

function setup() {
  const db = openDb(":memory:");
  const store = createSessionStore(db);
  const lessons = createLessonStore(db);
  let call = 0;
  /** Records a graded answer in a session; with `at`, backdated. */
  const answer = (sessionId: string, concept: string, correct: boolean, at = daysAgo(1)) => {
    const runId = store.startRun(store.findSession(sessionId)!, userMessage("hi"));
    const artifact = store.createArtifact({ sessionId, runId, toolCallId: `t${call++}`, kind: "multiple_choice", version: 1, spec });
    store.finishRun(runId, sessionId, "completed");
    const attempt = store.createAttempt({ artifactId: artifact.id, sessionId, answer: {}, grade: {}, correct, concept });
    db.update(attempts).set({ createdAt: at }).where(eq(attempts.id, attempt.id)).run();
    return artifact;
  };
  return { db, store, lessons, answer };
}

describe("courseMastery", () => {
  it("unions the placement session with every lesson session, and leaves other sessions out", () => {
    const { store, lessons, answer } = setup();
    const { course, session } = store.createCourse("Learn Python");
    store.writeFirstSyllabus(course.id, null, {
      topics: [
        { title: "Loops", summary: "s", reason: "r", requestedByLearner: false, concepts: ["loops"] },
        { title: "Functions", summary: "s", reason: "r", requestedByLearner: false, concepts: ["functions", "closures"] },
      ],
      known: [],
    });
    const topics = store.latestSyllabus(course.id)!.topics;
    const one = lessons.createLesson({ courseId: course.id, topicId: topics[0]!.id, topicTitle: "Loops", position: 0 }).lesson;
    const two = lessons.createLesson({ courseId: course.id, topicId: topics[1]!.id, topicTitle: "Functions", position: 1 }).lesson;
    answer(session.id, "loops", true, daysAgo(3));
    answer(one.sessionId, "loops", true, daysAgo(2));
    answer(two.sessionId, "functions", false, daysAgo(1));
    // Another course's and a free chat's answers aren't this course's evidence.
    const other = store.createCourse("Learn Rust");
    answer(other.session.id, "closures", true);
    answer(store.createSession().id, "closures", true);

    const r = MasteryRecord.parse(courseMastery(course.id, { store, lessons }, NOW));
    expect(r).toMatchObject({ scope: "course", courseId: course.id, evidence: { attempts: 3, graded: 3 } });
    expect(r.strengths).toMatchObject([{ concept: "loops", attempts: 2, topics: ["Loops"] }]);
    expect(r.focus).toMatchObject([{ concept: "functions", topics: ["Functions"] }]);
    expect(names(r.notStarted)).toEqual(["closures"]);
    // The global record counts everything.
    expect(MasteryRecord.parse(globalMastery(store, NOW)).evidence.attempts).toBe(5);
    expect(courseMastery("nope", { store, lessons }, NOW)).toBeUndefined();
  });

  it("counts a milestone's review as model-judged evidence beside its check", () => {
    const { store, lessons, answer } = setup();
    const { course, session } = store.createCourse("Build a parser", "project");
    const artifact = answer(session.id, "tokenizing", true);
    store.saveReview({ artifactId: artifact.id, sessionId: session.id, answer: {}, grade: { approved: false }, correct: false, concept: "tokenizing" }, () => true);
    const r = MasteryRecord.parse(courseMastery(course.id, { store, lessons }, NOW));
    expect(r.evidence).toMatchObject({ attempts: 2, graded: 1, modelJudged: 1 });
    expect(r.focus).toMatchObject([{ concept: "tokenizing", correct: 1, modelJudged: 1, modelApproved: 0 }]);
  });

  it("reads a course's whole history, well past the prompt's evidence window", () => {
    const { store, lessons, answer, db } = setup();
    const { course, session } = store.createCourse("Drill");
    answer(session.id, "first", true, daysAgo(2));
    // Inserted in bulk, so a thousand answers stay quick.
    const runId = store.startRun(session, userMessage("drill"));
    const count = MAX_EVIDENCE + 50;
    const ids = Array.from({ length: count }, (_, i) => `drill-${i}`);
    db.insert(artifacts).values(ids.map((id, i) => ({ id, sessionId: session.id, runId, toolCallId: id, kind: "multiple_choice", version: 1, spec, createdAt: daysAgo(1, i) }))).run();
    db.insert(attempts).values(ids.map((id, i) => ({ id, artifactId: id, sessionId: session.id, answer: {}, grade: {}, correct: true, concept: "drill", judge: "grader" as const, createdAt: daysAgo(1, i) }))).run();
    store.finishRun(runId, session.id, "completed");
    // Newer attempts without a concept aren't evidence, so they don't use up the limit either.
    const blank = answer(session.id, "blank", true, daysAgo(0));
    db.update(attempts).set({ concept: null }).where(eq(attempts.artifactId, blank.id)).run();
    const r = MasteryRecord.parse(courseMastery(course.id, { store, lessons }, NOW));
    expect(r.evidence.attempts).toBe(MAX_EVIDENCE + 51);
    expect(r.strengths).toMatchObject([{ concept: "drill", attempts: MAX_EVIDENCE + 50 }]);
    expect(names(r.practicing)).toEqual(["first"]);
    expect(r.truncated).toBe(false);
  });
});

describe("mastery on the concept graph", () => {
  const graph: ConceptGraph = {
    concepts: [
      { id: "1", name: "Recursion", notes: ["n1"] },
      { id: "2", name: "Heaps", notes: ["n1"] },
    ],
    edges: [],
  };
  const index = masteryByConcept(masteryRecord([row("recursion ", true, daysAgo(1)), row("Recursion", true, daysAgo(2))], { now: NOW }));

  it("marks concept nodes the learner has answered on, and only those", () => {
    const v = NoteGraphView.parse(conceptGraphView(graph, ConceptGraphViewQuery.parse({}), index));
    expect(v.nodes.find((n) => n.label === "Recursion")?.mastery).toEqual({ status: "strength", attempts: 2, correct: 2, incorrect: 0, unsure: 0, modelJudged: 0, modelApproved: 0 });
    expect(v.nodes.find((n) => n.label === "Heaps")?.mastery).toBeUndefined();
  });

  it("marks concept hubs in an import's note graph too", () => {
    const v = NoteGraphView.parse(noteGraphView({ notes: [{ id: "n1", path: "a.md", title: "a", tags: [] }], links: [] }, graph, NoteGraphViewQuery.parse({}), index));
    expect(v.nodes.find((n) => n.id === "concept:1")?.mastery?.status).toBe("strength");
    expect(v.nodes.find((n) => n.id === "n1")?.mastery).toBeUndefined();
  });
});

describe("mastery routes", () => {
  it("serves the global and course records, and 404s an unknown course", async () => {
    const db = openDb(":memory:");
    const app = createApp({ db, model: () => { throw new Error("no model in these tests"); }, security: { token: "t", allowedHosts: [] } });
    const store = createSessionStore(db);
    const { course } = store.createCourse("Learn Go");
    const headers = { authorization: "Bearer t" };
    const global = await app.request("/api/mastery", { headers });
    expect(global.status).toBe(200);
    expect(MasteryRecord.parse(await global.json()).scope).toBe("global");
    const scoped = await app.request(`/api/courses/${course.id}/mastery`, { headers });
    expect(MasteryRecord.parse(await scoped.json())).toMatchObject({ scope: "course", courseId: course.id });
    expect((await app.request("/api/courses/missing/mastery", { headers })).status).toBe(404);
  });
});
