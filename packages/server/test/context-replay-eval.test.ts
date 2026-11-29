import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simulateReadableStream, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type Db } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import { notes as notesTable, usageRecords } from "../src/db/schema.js";
import { formatReport, main, replayContext, replayDatabaseFile, type ContextReplayReport } from "../src/evals/context-replay.js";
import { importVault } from "../src/notes/vault-import.js";
import { MAX_TRANSCRIPT_CHARS, budgetTranscript } from "../src/runtime/transcript-budget.js";
import { createKnowledgeStore } from "../src/store/knowledge-store.js";
import { createLessonStore } from "../src/store/lesson-store.js";
import { createNoteStore } from "../src/store/note-store.js";
import { createSessionStore } from "../src/store/session-store.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** Learner messages that name different concepts, so the per-turn context varies from turn to turn. */
const TOPICS = [
  "Can you explain recursion again?",
  "How does the call stack grow?",
  "Show me binary search on page 2 of the slides.",
  "What is memoization for?",
  "How do trees relate to recursion?",
  "Let's talk about something else entirely.",
];

const user = (text: string): UIMessage => ({ id: randomUUID(), role: "user", parts: [{ type: "text", text }] });
const reply = (text: string): UIMessage => ({ id: randomUUID(), role: "assistant", parts: [{ type: "step-start" }, { type: "text", text, state: "done" }] });

/**
 * A realistic learner database: an imported vault distilled into a concept graph, memories, a course, a short chat,
 * and a long session with an attached document whose transcript outgrows the budget.
 */
async function seed(db: Db) {
  const store = createSessionStore(db);
  const noteStore = createNoteStore(db);
  const knowledge = createKnowledgeStore(db);

  await importVault(noteStore, {
    name: "CS notes",
    files: [
      { path: "Recursion.md", text: "# Recursion\nRecursion solves a problem by calling itself on a smaller input until a base case. See [[Stack]].\n" },
      { path: "Stack.md", text: "# Stack\nThe call stack holds a frame for every active call; deep recursion grows it.\n" },
      { path: "Memoization.md", text: "# Memoization\nMemoization caches results of recursive calls so each subproblem is solved once.\n" },
    ],
  }, [], () => ({ status: "idle", pendingNotes: 0, groups: 0, groupsDone: 0, error: null, concepts: 0, memories: 0 }));
  const rows = db.select().from(notesTable).all();
  const id = (path: string) => rows.find((r) => r.path === path)!.id;
  knowledge.saveDistilled(new Map(rows.map((r) => [r.id, r.hash])), {
    concepts: [
      { key: "recursion", name: "Recursion", noteIds: [id("Recursion.md")] },
      { key: "stack", name: "Stack", noteIds: [id("Stack.md")] },
      { key: "memoization", name: "Memoization", noteIds: [id("Memoization.md")] },
      { key: "trees", name: "Trees", noteIds: [id("Recursion.md")] },
    ],
    edges: [
      { fromKey: "stack", toKey: "recursion", kind: "prerequisite", noteId: id("Stack.md") },
      { fromKey: "recursion", toKey: "memoization", kind: "prerequisite", noteId: id("Memoization.md") },
      { fromKey: "trees", toKey: "recursion", kind: "related", noteId: id("Recursion.md") },
    ],
    memories: [],
  });

  const turn = (sessionId: string, text: string, answer: string, remember?: string) => {
    const session = store.findSession(sessionId)!;
    const message = user(text);
    const runId = store.startRun(session, message, { model: "test:model", effort: null });
    if (remember) store.saveMemory({ sessionId, runId, kind: "goal", text: remember, concept: null, basis: "chat", attemptId: null, replaces: null });
    store.finishRun(runId, sessionId, "completed", reply(answer));
    return runId;
  };

  const chat = store.createSession("Short chat");
  const firstRun = turn(chat.id, "I want to pass my algorithms exam in May.", "Great, let's plan for it.", "Wants to pass an algorithms exam in May.");
  turn(chat.id, "Start with recursion please.", "Recursion is a function calling itself.");

  const { session: courseSession } = store.createCourse("Learn recursion from scratch");
  turn(courseSession.id, "I know loops already.", "Then recursion will feel familiar.");

  const long = store.createSession("Long session");
  store.createDocument(
    { sessionId: long.id, filename: "slides.pdf", kind: "pdf", byteSize: 100, textChars: 200, pageCount: 3, pagesWithText: 3 },
    [
      { page: 1, seq: 0, text: "Lecture 4: divide and conquer." },
      { page: 2, seq: 1, text: "Binary search halves a sorted array each step." },
      { page: 3, seq: 2, text: "Merge sort splits, sorts and merges." },
    ],
    20,
  );
  const longRuns: string[] = [];
  // About 6k characters a turn: 60 turns outgrow the 240k transcript budget well before the end.
  for (let i = 0; i < 60; i++) longRuns.push(turn(long.id, `${TOPICS[i % TOPICS.length]} (${i})`, `Turn ${i}. ${"Explanation text. ".repeat(330)}`));

  // Provider usage for two runs: 800 of 1,000 input tokens and 900 of 1,000 read from cache.
  const usageRow = (runId: string, sessionId: string, input: number, cacheRead: number, seq = 0) => ({
    id: randomUUID(), kind: "chat" as const, status: "completed" as const, sessionId, runId, seq, provider: "test", providerLabel: "Test", model: "test:model",
    billing: "api" as const, inputTokens: input, inputCacheReadTokens: cacheRead, startedAt: new Date(), endedAt: new Date(),
  });
  db.insert(usageRecords).values([usageRow(longRuns[10]!, long.id, 1000, 800), usageRow(longRuns[11]!, long.id, 600, 600), usageRow(longRuns[11]!, long.id, 400, 300, 1)]).run();

  return { store, chat, courseSession, long, firstRun };
}

const fingerprint = (path: string) => ({ hash: createHash("sha256").update(readFileSync(path)).digest("hex"), mtimeMs: statSync(path).mtimeMs });

describe("context replay eval", () => {
  let dir: string;
  let path: string;
  let db: Db;
  let fixture: Awaited<ReturnType<typeof seed>>;
  let report: ContextReplayReport;

  // Seeded and replayed once: every test but the last only reads the report. The last closes the database.
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "mivra-replay-test-"));
    path = join(dir, "mivra.db");
    db = openDb(path);
    fixture = await seed(db);
    report = await replayDatabaseFile(path);
  });
  afterAll(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const session = (id: string) => report.sessions.find((s) => s.sessionId === id)!;

  it("keeps the instructions byte-identical from turn to turn while the per-turn context changes", async () => {
    const long = session(fixture.long.id);
    expect(long.turns).toBe(60);
    expect(long.instructionStability).toEqual({ count: 59, of: 59, rate: 1 });
    expect(long.turnMetrics.slice(1).every((t) => t.instructionsStable === true)).toBe(true);
    expect(long.turnMetrics[0]!.instructionsStable).toBeUndefined();
    // The learner's latest message does move what travels beside it: different notes, graph edges and excerpts.
    expect(new Set(long.turnMetrics.map((t) => t.chars.noteExcerpts)).size).toBeGreaterThan(1);
    expect(new Set(long.turnMetrics.map((t) => t.chars.conceptGraph)).size).toBeGreaterThan(1);
    expect(long.retrieval.notes.count).toBeGreaterThan(0);
    expect(long.retrieval.notes.count).toBeLessThan(60);
    expect(long.retrieval.conceptGraph.count).toBeGreaterThan(0);
    expect(long.retrieval.documents.rate).toBe(1);
    expect(long.retrieval.avgDocumentExcerpts).toBeGreaterThan(0);
    expect(long.retrieval.avgConceptEdges).toBeGreaterThan(0);
    // The learner's record (the saved goal) is in the instructions; the course's own context in its session.
    expect(long.turnMetrics[0]!.chars.learnerContext).toBeGreaterThan(0);
    expect(session(fixture.courseSession.id).course).toBe(true);
    expect(session(fixture.courseSession.id).chars.courseContext).toBeGreaterThan(0);
    expect(report.aggregate.instructionStability.rate).toBe(1);
    expect(report.aggregate.instructionStability.of).toBe(59 + 1 + 0);
  });

  it("reports the transcript budget's dropped turns, and every replay stays within it", async () => {
    const long = session(fixture.long.id);
    const budgeted = long.turnMetrics.filter((t) => t.transcript.droppedTurns > 0);
    expect(budgeted.length).toBeGreaterThan(0);
    expect(long.turnMetrics[0]!.transcript.droppedTurns).toBe(0);
    for (const turn of long.turnMetrics) {
      expect(turn.transcript.keptChars).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS);
      expect(turn.chars.transcriptNote > 0).toBe(turn.transcript.droppedTurns > 0);
    }
    // The last turn saw 60 learner messages and 59 replies; the budget, run on its own, drops the same turns.
    const last = long.turnMetrics.at(-1)!;
    const history = fixture.store.loadMessages(fixture.long.id, true).slice(0, -1);
    expect(last.transcript.turns).toBe(60);
    expect(last.transcript.droppedTurns).toBe(budgetTranscript(history).dropped);
    expect(long.transcriptBudget).toMatchObject({
      budgetedTurns: budgeted.length,
      droppedTurns: budgeted.reduce((n, t) => n + t.transcript.droppedTurns, 0),
      maxDroppedTurns: Math.max(...budgeted.map((t) => t.transcript.droppedTurns)),
      budgetChars: MAX_TRANSCRIPT_CHARS,
    });
    expect(session(fixture.chat.id).transcriptBudget.budgetedTurns).toBe(0);
  });

  it("joins provider cache usage from the usage records", async () => {
    expect(session(fixture.long.id).cache).toEqual({ runs: 2, inputTokens: 2000, cacheReadTokens: 1700, rate: 0.85 });
    expect(session(fixture.chat.id).cache.rate).toBeNull();
    expect(report.aggregate.cache.rate).toBe(0.85);
  });

  it("formats a text table and JSON, and the command reads its arguments", async () => {
    const text = formatReport(report);
    expect(text).toContain("3 sessions, 63 turns");
    expect(text).toMatch(/Long session\s+60\s/);
    expect(text).toContain("Instruction prefix stable: 100% (60 of 60 consecutive turn pairs)");
    expect(text).toContain("of which learnerContext");
    expect(text).toMatch(/Provider cache: 85\.0% of 2,000 input tokens/);

    let out = "";
    expect(await main([path, "--json", "--session", fixture.long.id], (t) => (out += t))).toBe(0);
    const parsed = JSON.parse(out) as ContextReplayReport;
    expect(parsed.sessions.map((s) => s.sessionId)).toEqual([fixture.long.id]);
    expect(parsed.aggregate.turns).toBe(60);

    out = "";
    expect(await main(["mivra.db", "--limit", "1"], (t) => (out += t), dir)).toBe(0);
    expect(out).toContain("1 sessions");
    expect(await main([], () => {})).toBe(2);
    expect(await main([path, "--bogus"], () => {})).toBe(2);
    await expect(main([join(dir, "missing.db")], () => {})).rejects.toThrow(/No database/);
  });

  it("never changes the database it reads, whether it is in use or closed", async () => {
    // In use: the fixture's connection is open, so its WAL is beside it.
    expect(existsSync(`${path}-wal`)).toBe(true);
    const files = readdirSync(dir).sort();
    const before = [fingerprint(path), fingerprint(`${path}-wal`)];
    let replayed = await replayDatabaseFile(path);
    expect(readdirSync(dir).sort()).toEqual(files);
    expect([fingerprint(path), fingerprint(`${path}-wal`)]).toEqual(before);
    expect(replayed.aggregate.turns).toBe(63);

    // Closed: everything is in the main file, and no -wal or -shm may appear beside it.
    db.$client.close();
    db = openDb(":memory:");
    expect(existsSync(`${path}-wal`)).toBe(false);
    const closed = fingerprint(path);
    const closedFiles = readdirSync(dir).sort();
    replayed = await replayDatabaseFile(path);
    expect(fingerprint(path)).toEqual(closed);
    expect(readdirSync(dir).sort()).toEqual(closedFiles);
    expect(replayed).toEqual(report);
  });

  it("replays recorded open lessons, detects lesson-switch instruction changes, and flags legacy course runs", async () => {
    const lessonDb = openDb(":memory:");
    const store = createSessionStore(lessonDb);
    const lessonStore = createLessonStore(lessonDb);
    const { course, session: courseSession } = store.createCourse("Graph theory");
    store.writeFirstSyllabus(course.id, null, {
      topics: [
        { title: "BFS", summary: "Breadth-first traversal", reason: "Start", requestedByLearner: false, concepts: ["BFS"] },
        { title: "DFS", summary: "Depth-first traversal", reason: "Next", requestedByLearner: false, concepts: ["DFS"] },
      ],
      known: [],
    });
    const [t1, t2] = store.latestSyllabus(course.id)!.topics;
    const l1 = lessonStore.createLesson({ courseId: course.id, topicId: t1!.id, topicTitle: t1!.title, position: 0 }).lesson;
    const l2 = lessonStore.createLesson({ courseId: course.id, topicId: t2!.id, topicTitle: t2!.title, position: 1 }).lesson;
    lessonStore.writeOutline(l1.id, { title: "BFS", sections: [] });
    lessonStore.writeOutline(l2.id, { title: "DFS", sections: [] });

    const recordTurn = (text: string, lessonId?: string) => {
      const runId = store.startRun(store.findSession(courseSession.id)!, user(text), { model: "openai:gpt-4o", effort: null }, lessonId);
      store.finishRun(runId, courseSession.id, "completed", reply("Got it."));
      return runId;
    };

    // Turn 1 & 2 on lesson 1 (stable), Turn 3 switches to lesson 2 (unstable), Turn 4 is a legacy run (lessonId = null).
    recordTurn("Explain BFS queues", l1.id);
    recordTurn("What is its complexity?", l1.id);
    recordTurn("Now compare with DFS", l2.id);
    const legacyRunId = recordTurn("Legacy question");
    lessonDb.update(schema.runs).set({ lessonId: null }).where(eq(schema.runs.id, legacyRunId)).run();

    const replayed = await replayContext(lessonDb);
    const rep = replayed.sessions[0]!;
    expect(rep.turnMetrics).toHaveLength(4);
    expect(rep.turnMetrics[0]!.lessonId).toBe(l1.id);
    expect(rep.turnMetrics[1]!.lessonId).toBe(l1.id);
    expect(rep.turnMetrics[1]!.instructionsStable).toBe(true);
    expect(rep.turnMetrics[2]!.lessonId).toBe(l2.id);
    expect(rep.turnMetrics[2]!.instructionsStable).toBe(false);
    // Open-lesson turn has more courseContext than legacy turn without lessonId.
    expect(rep.turnMetrics[0]!.chars.courseContext).toBeGreaterThan(rep.turnMetrics[3]!.chars.courseContext);
    expect(rep.turnMetrics[3]!.lessonContextUnknown).toBe(true);
    expect(rep.unknownLessonTurns).toBe(1);
    expect(replayed.aggregate.unknownLessonTurns).toBe(1);
    expect(formatReport({ database: ":memory:", ...replayed })).toContain("Incomplete lesson context: 1 legacy course turn did not record which lesson was open");
  });

  it("keeps the open lesson on automatic continuations so live assembly and replay agree", async () => {
    const contDb = openDb(":memory:");
    const systems: string[] = [];
    let call = 0;
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    };
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        systems.push(JSON.stringify(prompt.filter((m) => m.role === "system")));
        const step = call++;
        const chunks: object[] =
          step === 0
            ? [
                {
                  type: "tool-call",
                  toolCallId: "mc_1",
                  toolName: "ask_multiple_choice",
                  input: JSON.stringify({
                    concept: "BFS",
                    question: "Which structure does BFS use?",
                    options: [{ text: "Queue" }, { text: "Stack" }],
                    correctOptionIndex: 0,
                    explanation: "BFS explores level by level with a queue.",
                  }),
                },
                { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
              ]
            : [
                { type: "text-start", id: "t" },
                { type: "text-delta", id: "t", delta: step === 1 ? "Try this check." : "Nice work!" },
                { type: "text-end", id: "t" },
                { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
              ];
        return { stream: simulateReadableStream({ chunks }) as never };
      },
    });
    const app = createApp({ db: contDb, model: () => model, security: { token: "t", allowedHosts: [] } });
    const store = createSessionStore(contDb);
    const lessonStore = createLessonStore(contDb);
    const { course, session: courseSession } = store.createCourse("Graph theory");
    store.writeFirstSyllabus(course.id, null, {
      topics: [{ title: "BFS", summary: "Breadth-first traversal", reason: "Start", requestedByLearner: false, concepts: ["BFS"] }],
      known: [],
    });
    const topic = store.latestSyllabus(course.id)!.topics[0]!;
    const lesson = lessonStore.createLesson({ courseId: course.id, topicId: topic.id, topicTitle: topic.title, position: 0 }).lesson;
    lessonStore.writeOutline(lesson.id, { title: "BFS", sections: [] });

    const headers = { authorization: "Bearer t", "content-type": "application/json" };
    const chatRes = await app.request(`/api/sessions/${courseSession.id}/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ message: user("Quiz me on BFS"), lessonId: lesson.id }),
    });
    expect(chatRes.status).toBe(200);
    await chatRes.text();
    await vi.waitFor(() => expect(contDb.select().from(schema.runs).where(eq(schema.runs.sessionId, courseSession.id)).all().every((r) => r.status !== "running")).toBe(true));

    const check = contDb.select().from(schema.artifacts).where(eq(schema.artifacts.sessionId, courseSession.id)).get()!;
    const ansRes = await app.request(`/api/artifacts/${check.id}/attempts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ answer: { optionIndex: 0 } }),
    });
    expect(ansRes.status).toBe(201);
    await vi.waitFor(() => {
      const allRuns = contDb.select().from(schema.runs).where(eq(schema.runs.sessionId, courseSession.id)).all();
      expect(allRuns).toHaveLength(2);
      expect(allRuns.every((r) => r.status === "completed")).toBe(true);
    });

    // Both the live direct turn and the live continuation saw <open_lesson>.
    expect(systems[0]).toContain("<open_lesson>");
    expect(systems.at(-1)).toContain("<open_lesson>");

    // Replay matches live assembly: both turns replay the open lesson and keep instructions stable.
    const replayed = await replayContext(contDb);
    const rep = replayed.sessions[0]!;
    expect(rep.turnMetrics).toHaveLength(2);
    expect(rep.turnMetrics[0]!.lessonId).toBe(lesson.id);
    expect(rep.turnMetrics[1]!.continuation).toBe(true);
    expect(rep.turnMetrics[1]!.lessonId).toBe(lesson.id);
    expect(rep.turnMetrics[1]!.instructionsStable).toBe(true);
    expect(rep.turnMetrics[1]!.chars.courseContext).toBe(rep.turnMetrics[0]!.chars.courseContext);
  });
});

describe("context replay of an older, linked database", () => {
  it("follows a symlink to a database in use, migrates an older note-link database, and keeps retried continuations", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mivra-replay-older-"));
    const path = join(dir, "real.db");
    const db = openDb(path);
    try {
      const store = createSessionStore(db);
      // A note link written before links had target keys: the note store backfills those when it starts.
      await importVault(createNoteStore(db), { name: "Vault", files: [{ path: "A.md", text: "# A\nSee [[B]]." }, { path: "B.md", text: "# B\nRecursion." }] }, [], () => ({ status: "idle", pendingNotes: 0, groups: 0, groupsDone: 0, error: null, concepts: 0, memories: 0 }));
      db.$client.prepare("update note_links set target_key = ''").run();

      const session = store.createSession("Quiz");
      const question = user("Quiz me on recursion.");
      const source = store.startRun(session, question, { model: "test:model", effort: null });
      store.finishRun(source, session.id, "completed", reply("Here is a check."));
      // A continuation that failed, whose claim its retry then took over (continuationOf cleared), and the retry.
      const later = (ms: number) => new Date(Date.now() + ms);
      const failed = randomUUID();
      const retry = randomUUID();
      const answer = reply("Well done.");
      db.insert(schema.runs).values({ id: failed, sessionId: session.id, userMessageId: question.id, continuationOf: null, status: "failed", model: "test:model", startedAt: later(1000), endedAt: later(1500) }).run();
      db.insert(schema.messages).values({ id: answer.id, sessionId: session.id, seq: 3, role: "assistant", parts: answer.parts, createdAt: later(3000) }).run();
      db.insert(schema.runs).values({ id: retry, sessionId: session.id, userMessageId: question.id, continuationOf: source, assistantMessageId: answer.id, status: "completed", model: "test:model", startedAt: later(2000), endedAt: later(3000) }).run();

      // Replayed through a link while the database is open: its WAL is beside the real file only.
      expect(existsSync(`${path}-wal`)).toBe(true);
      const link = join(dir, "link.db");
      symlinkSync(path, link);
      const before = [fingerprint(path), fingerprint(`${path}-wal`)];
      const report = await replayDatabaseFile(link);
      expect([fingerprint(path), fingerprint(`${path}-wal`)]).toEqual(before);

      const turns = report.sessions.find((s) => s.sessionId === session.id)!.turnMetrics;
      expect(turns.map((t) => [t.runId, t.continuation])).toEqual([[source, false], [failed, true], [retry, true]]);
      // Each continuation replays the question and the check, then the closing session event: two turns.
      expect(turns.map((t) => t.transcript.turns)).toEqual([1, 2, 2]);
      expect(turns[1]!.chars.transcript).toBe(turns[2]!.chars.transcript);
    } finally {
      db.$client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
