import type { VaultFile } from "@mivra/protocol";
import type { UIMessage } from "ai";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type Db } from "../src/db/client.js";
import { artifacts, attempts, lessons as lessonsTable, notes as notesTable, runs } from "../src/db/schema.js";
import { importVault } from "../src/notes/vault-import.js";
import { CONCEPT_GRAPH_LABEL } from "../src/runtime/learner-context.js";
import { createKnowledgeStore, type ConceptGraphEdge } from "../src/store/knowledge-store.js";
import { createLessonStore } from "../src/store/lesson-store.js";
import { createNoteStore } from "../src/store/note-store.js";
import { createSessionStore } from "../src/store/session-store.js";

vi.setConfig({ testTimeout: 30_000 });

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

const block = (text: string | undefined, name: string) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text ?? "")?.[1];
const graphRows = (text: string | undefined): ConceptGraphEdge[] =>
  (block(text, "learner_concept_graph") ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ConceptGraphEdge);

/** Imports notes directly into SQLite (without running distillation) and returns note rows by path. */
async function seedNotes(db: Db, name: string, files: VaultFile[]) {
  const noteStore = createNoteStore(db);
  await importVault(noteStore, { name, files }, [], () => ({
    status: "idle",
    pendingNotes: 0,
    groups: 0,
    groupsDone: 0,
    error: null,
    concepts: 0,
    memories: 0,
  }));
  const rows = db.select().from(notesTable).all();
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const read = new Map(rows.map((r) => [r.id, r.hash]));
  return { byPath, read };
}

describe("KnowledgeStore concept lookups", () => {
  it("conceptsForNotes returns deduplicated concepts in deterministic key order and respects limit", async () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const { byPath, read } = await seedNotes(db, "Vault", [
      { path: "a.md", text: "Recursion and Stack." },
      { path: "b.md", text: "Stack and Trees." },
      { path: "c.md", text: "Unrelated note." },
    ]);
    const a = byPath.get("a.md")!.id;
    const b = byPath.get("b.md")!.id;
    const c = byPath.get("c.md")!.id;
    knowledge.saveDistilled(read, {
      concepts: [
        { key: "trees", name: "Trees", noteIds: [b] },
        { key: "stack", name: "Stack", noteIds: [a, b] },
        { key: "recursion", name: "Recursion", noteIds: [a] },
      ],
      edges: [],
      memories: [],
    });

    expect(knowledge.conceptsForNotes([])).toEqual([]);
    expect(knowledge.conceptsForNotes([c])).toEqual([]);
    expect(knowledge.conceptsForNotes([a, b], 0)).toEqual([]);
    expect(knowledge.conceptsForNotes([b, a, a])).toEqual([
      { key: "recursion", name: "Recursion" },
      { key: "stack", name: "Stack" },
      { key: "trees", name: "Trees" },
    ]);
    expect(knowledge.conceptsForNotes([a, b], 2)).toEqual([
      { key: "recursion", name: "Recursion" },
      { key: "stack", name: "Stack" },
    ]);
  });

  it("notesForConcepts ranks notes by matched concept count then path and respects limit", async () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const { byPath, read } = await seedNotes(db, "Vault", [
      { path: "a.md", text: "Recursion only." },
      { path: "b.md", text: "Recursion and Stack." },
      { path: "c.md", text: "Stack only." },
    ]);
    const a = byPath.get("a.md")!.id;
    const b = byPath.get("b.md")!.id;
    const c = byPath.get("c.md")!.id;
    knowledge.saveDistilled(read, {
      concepts: [
        { key: "recursion", name: "Recursion", noteIds: [a, b] },
        { key: "stack", name: "Stack", noteIds: [b, c] },
      ],
      edges: [],
      memories: [],
    });

    expect(knowledge.notesForConcepts([], 10)).toEqual([]);
    expect(knowledge.notesForConcepts(["unknown"], 10)).toEqual([]);
    expect(knowledge.notesForConcepts(["recursion"], 0)).toEqual([]);
    expect(knowledge.notesForConcepts(["  RECURSION ", "Stack"], 10).map((n) => n.path)).toEqual(["b.md", "a.md", "c.md"]);
    expect(knowledge.notesForConcepts(["recursion", "stack"], 2).map((n) => n.path)).toEqual(["b.md", "a.md"]);
  });

  it("conceptNeighborhood returns bounded, deterministic 1-hop edges with priority ordering", async () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const { byPath, read } = await seedNotes(db, "Vault", [
      { path: "n1.md", text: "Note 1" },
      { path: "n2.md", text: "Note 2" },
    ]);
    const n1 = byPath.get("n1.md")!.id;
    const n2 = byPath.get("n2.md")!.id;
    knowledge.saveDistilled(read, {
      concepts: [
        { key: "arrays", name: "Arrays", noteIds: [n1] },
        { key: "stack", name: "Stack", noteIds: [n1, n2] },
        { key: "recursion", name: "Recursion", noteIds: [n1, n2] },
        { key: "memoization", name: "Memoization", noteIds: [n1] },
        { key: "dynamic programming", name: "Dynamic Programming", noteIds: [n1] },
        { key: "trees", name: "Trees", noteIds: [n1] },
      ],
      edges: [
        // Prerequisite between two seeds ("stack" and "recursion"), supported by 2 notes.
        { fromKey: "stack", toKey: "recursion", kind: "prerequisite", noteId: n1 },
        { fromKey: "stack", toKey: "recursion", kind: "prerequisite", noteId: n2 },
        // Prerequisite touching one seed ("recursion" -> "memoization"), supported by 1 note.
        { fromKey: "recursion", toKey: "memoization", kind: "prerequisite", noteId: n1 },
        // Related edge between "trees" and "recursion" (reversed order to test key canonicalization).
        { fromKey: "trees", toKey: "recursion", kind: "related", noteId: n1 },
        // 2-hop edge away from "recursion": memoization -> dynamic programming.
        { fromKey: "memoization", toKey: "dynamic programming", kind: "prerequisite", noteId: n1 },
        // Prerequisite into "stack": arrays -> stack.
        { fromKey: "arrays", toKey: "stack", kind: "prerequisite", noteId: n1 },
      ],
      memories: [],
    });

    expect(knowledge.conceptNeighborhood([], 10)).toEqual([]);
    expect(knowledge.conceptNeighborhood(["unknown"], 10)).toEqual([]);
    expect(knowledge.conceptNeighborhood(["recursion"], 0)).toEqual([]);

    // 1-hop from "Recursion" only: excludes 2-hop memoization -> dynamic programming and arrays -> stack.
    const oneHop = knowledge.conceptNeighborhood(["  RECURSION  "], 10);
    expect(oneHop).toEqual([
      { from: "Stack", to: "Recursion", kind: "prerequisite" },
      { from: "Recursion", to: "Memoization", kind: "prerequisite" },
      { from: "Recursion", to: "Trees", kind: "related" },
    ]);

    // With both "recursion" and "stack" as seeds, the edge between two seeds comes first regardless of input order.
    const twoSeedsA = knowledge.conceptNeighborhood(["recursion", "stack"], 10);
    const twoSeedsB = knowledge.conceptNeighborhood(["Stack", "Recursion"], 10);
    expect(twoSeedsA).toEqual(twoSeedsB);
    expect(twoSeedsA[0]).toEqual({ from: "Stack", to: "Recursion", kind: "prerequisite" });
    expect(twoSeedsA).toContainEqual({ from: "Arrays", to: "Stack", kind: "prerequisite" });
    expect(twoSeedsA).not.toContainEqual({ from: "Memoization", to: "Dynamic Programming", kind: "prerequisite" });

    // Respects limit.
    expect(knowledge.conceptNeighborhood(["recursion", "stack"], 2)).toEqual(twoSeedsA.slice(0, 2));
  });

  it("conceptNeighborhood ranks an edge between two seeds first even with more than 250 seeds", async () => {
    const db = openDb(":memory:");
    const knowledge = createKnowledgeStore(db);
    const { byPath, read } = await seedNotes(db, "Many", [{ path: "n.md", text: "Note" }]);
    const n = byPath.get("n.md")!.id;
    const pad = (i: number) => String(i).padStart(3, "0");
    const seeds = Array.from({ length: 300 }, (_, i) => `seed ${pad(i)}`);
    knowledge.saveDistilled(read, {
      concepts: [
        ...seeds.map((key) => ({ key, name: key, noteIds: [n] })),
        ...seeds.map((_, i) => ({ key: `leaf ${pad(i)}`, name: `leaf ${pad(i)}`, noteIds: [n] })),
      ],
      edges: [
        // Every seed has a prerequisite to a non-seed, which outranks a related edge unless both ends are seeds.
        ...seeds.map((key, i) => ({ fromKey: key, toKey: `leaf ${pad(i)}`, kind: "prerequisite" as const, noteId: n })),
        // One related edge between the first and last seed: 250 seeds apart, so any batching of 250 splits them.
        { fromKey: "seed 000", toKey: "seed 299", kind: "related" as const, noteId: n },
      ],
      memories: [],
    });

    const edges = knowledge.conceptNeighborhood(seeds, 5);
    expect(edges).toHaveLength(5);
    expect(edges[0]).toEqual({ from: "seed 000", to: "seed 299", kind: "related" });
    expect(knowledge.conceptNeighborhood([...seeds].reverse(), 5)).toEqual(edges);
  });
});

describe("concept graph in chat turns, placement interviews, and lesson generation", () => {
  async function setup() {
    const db = openDb(":memory:");
    const systems: string[] = [];
    /** Each chat call's concept-graph data message, or "" when it had none. */
    const graphMessages: string[] = [];
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        systems.push(options.prompt.filter((m) => m.role === "system").map((m) => m.content).join("\n"));
        const users = options.prompt.flatMap((m) => (m.role === "user" ? [m.content.map((p) => (p.type === "text" ? p.text : "")).join("")] : []));
        const graphAt = users.findIndex((text) => text.startsWith(CONCEPT_GRAPH_LABEL));
        // The graph travels just before the learner's latest message, never after it.
        if (graphAt >= 0) expect(graphAt).toBeLessThan(users.length - 1);
        graphMessages.push(graphAt >= 0 ? users[graphAt]! : "");
        const chunks = [
          { type: "text-start" as const, id: "t" },
          { type: "text-delta" as const, id: "t", delta: "ok" },
          { type: "text-end" as const, id: "t" },
          { type: "finish" as const, finishReason: { unified: "stop" as const, raw: "stop" }, usage },
        ];
        return { stream: simulateReadableStream({ chunks }) as never };
      },
    });
    const app = createApp({ db, model: () => model, security: { token: TOKEN, allowedHosts: [] } });
    const store = createSessionStore(db);
    const lessons = createLessonStore(db);
    const knowledge = createKnowledgeStore(db);

    const { byPath, read } = await seedNotes(db, "CS Vault", [
      { path: "CS/Recursion.md", text: "# Recursion\nA recursive function calls itself and needs a base case.\n" },
      { path: "CS/Stack.md", text: "# Stack\nA call stack stores stack frames.\n" },
      { path: "Maths/Limits.md", text: "# Limits\nA limit describes what a function approaches.\n" },
    ]);
    const recNote = byPath.get("CS/Recursion.md")!.id;
    const stackNote = byPath.get("CS/Stack.md")!.id;
    const limitsNote = byPath.get("Maths/Limits.md")!.id;
    knowledge.saveDistilled(read, {
      concepts: [
        { key: "stack", name: "Stack", noteIds: [stackNote] },
        { key: "recursion", name: "Recursion", noteIds: [recNote] },
        { key: "induction", name: "Induction", noteIds: [recNote] },
        { key: "limits", name: "Limits", noteIds: [limitsNote] },
        { key: "derivatives", name: "Derivatives", noteIds: [limitsNote] },
      ],
      edges: [
        { fromKey: "stack", toKey: "recursion", kind: "prerequisite", noteId: recNote },
        { fromKey: "induction", toKey: "recursion", kind: "related", noteId: recNote },
        { fromKey: "limits", toKey: "derivatives", kind: "prerequisite", noteId: limitsNote },
      ],
      memories: [],
    });

    const turn = async (sessionId: string, text: string, lessonId?: string) => {
      const message: UIMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] };
      const res = await app.request(`/api/sessions/${sessionId}/chat`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ message, ...(lessonId ? { lessonId } : {}) }),
      });
      expect(res.status).toBe(200);
      await res.text();
      await vi.waitFor(() => expect(db.select().from(runs).where(eq(runs.sessionId, sessionId)).all().every((r) => r.status !== "running")).toBe(true));
      // The graph depends on the turn's message, so it stays out of the instructions to keep them cacheable.
      expect(systems.at(-1)).not.toContain("<learner_concept_graph>");
      return graphMessages.at(-1)!;
    };

    return { app, db, store, lessons, knowledge, systems, turn };
  }

  it("includes relevant concept edges on a chat turn when notes match, and omits them when nothing matches", async () => {
    const { store, turn } = await setup();
    const session = store.createSession("Free chat");

    const unrelated = await turn(session.id, "Explain photosynthesis");
    expect(unrelated).not.toContain("<learner_concept_graph>");

    const matched = await turn(session.id, "Why does recursion need a base case?");
    // Both Induction and Recursion are supported by Recursion.md, so the edge between two seeds ranks first.
    expect(graphRows(matched)).toEqual([
      { from: "Induction", to: "Recursion", kind: "related" },
      { from: "Stack", to: "Recursion", kind: "prerequisite" },
    ]);
  });

  it("keeps the instructions the same across turns whose messages bring different concept graphs", async () => {
    const { store, systems, turn } = await setup();
    const session = store.createSession("Free chat");
    const first = await turn(session.id, "Why does recursion need a base case?");
    const firstSystem = systems.at(-1)!;
    const second = await turn(session.id, "And what is a limit?");
    // The graph changed with the message, but it travels beside it, so the instructions (and the cacheable prefix) didn't.
    expect(graphRows(first)).toContainEqual({ from: "Stack", to: "Recursion", kind: "prerequisite" });
    expect(graphRows(second)).toEqual([{ from: "Limits", to: "Derivatives", kind: "prerequisite" }]);
    expect(systems.at(-1)).toBe(firstSystem);
    expect(firstSystem).toContain(CONCEPT_GRAPH_LABEL);
    expect(firstSystem).not.toContain("<learner_concept_graph>");
  });

  it("seeds concept edges from recently practised concepts, keeping <learner_concepts> in the instructions", async () => {
    const { db, store, systems, turn } = await setup();
    const session = store.createSession("Practice");
    const msgId = crypto.randomUUID();
    const runId = store.startRun(session, { id: msgId, role: "user", parts: [{ type: "text", text: "hi" }] });
    store.finishRun(runId, session.id, "completed");
    const artifactId = crypto.randomUUID();
    db.insert(artifacts)
      .values({ id: artifactId, sessionId: session.id, runId, toolCallId: "tc1", kind: "multiple_choice", version: 1, spec: {}, createdAt: new Date() })
      .run();
    db.insert(attempts)
      .values({ id: crypto.randomUUID(), artifactId, sessionId: session.id, answer: {}, grade: {}, correct: false, concept: "Derivatives", judge: "grader", createdAt: new Date() })
      .run();

    const graph = await turn(session.id, "What should I review next?");
    expect(systems.at(-1)).toContain("<learner_concepts>");
    expect(graph).toContain("ranked below their record");
    expect(graphRows(graph)).toEqual([{ from: "Limits", to: "Derivatives", kind: "prerequisite" }]);
  });

  it("includes concept edges during a course placement interview and in a course lesson chat", async () => {
    const { store, lessons, turn } = await setup();

    // Placement interview seeded by course goal matching a distilled concept.
    const { session: interviewSession } = store.createCourse("Derivatives");
    const interviewSys = await turn(interviewSession.id, "Let's begin");
    expect(graphRows(interviewSys)).toEqual([{ from: "Limits", to: "Derivatives", kind: "prerequisite" }]);

    // Active course chat with an open lesson seeded by that lesson's syllabus topic.
    const { course, session: courseSession } = store.createCourse("Algorithms");
    store.writeFirstSyllabus(course.id, null, {
      topics: [{ title: "Recursive thinking", summary: "s", reason: "r", requestedByLearner: false, concepts: ["Recursion"] }],
      known: [],
    });
    const [topic] = store.latestSyllabus(course.id)!.topics;
    const { lesson } = lessons.createLesson({ courseId: course.id, topicId: topic!.id, topicTitle: topic!.title, position: 0 });
    const lessonChatSys = await turn(courseSession.id, "Can you give me a hint?", lesson.id);
    expect(graphRows(lessonChatSys)).toEqual([
      { from: "Stack", to: "Recursion", kind: "prerequisite" },
      { from: "Induction", to: "Recursion", kind: "related" },
    ]);
  });

  it("feeds relevant concept edges into lesson generation", async () => {
    const { app, db, store, systems } = await setup();
    const { course } = store.createCourse("Calculus");
    store.writeFirstSyllabus(course.id, null, {
      topics: [{ title: "Derivatives", summary: "Rates of change", reason: "Core", requestedByLearner: false, concepts: ["Derivatives"] }],
      known: [],
    });
    const [topic] = store.latestSyllabus(course.id)!.topics;

    const res = await app.request(`/api/courses/${course.id}/lessons`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ topicId: topic!.id }),
    });
    expect(res.status).toBe(201);
    const { lesson } = (await res.json()) as { lesson: { id: string } };
    await vi.waitFor(() => {
      const row = db.select().from(lessonsTable).where(eq(lessonsTable.id, lesson.id)).get();
      expect(row?.status).not.toBe("generating");
    });

    const lessonSystem = systems.find((s) => s.includes("writing one lesson of a course"));
    expect(lessonSystem).toBeDefined();
    expect(graphRows(lessonSystem)).toEqual([{ from: "Limits", to: "Derivatives", kind: "prerequisite" }]);
  });

  it("seeds concept edges from sentence course goals and chat messages for session-only concepts", async () => {
    const { store, knowledge, turn } = await setup();
    const origin = store.createSession("Earlier chat");
    const saved = knowledge.saveSessionEdge({
      sessionId: origin.id,
      from: "Dynamic Programming",
      to: "Greedy Algorithms",
      kind: "related",
    });
    expect(saved.ok).toBe(true);

    // Sentence course goal mentioning a session-only concept (no vault note mentions Greedy Algorithms).
    const { session: interviewSession } = store.createCourse("Learn greedy algorithms for coding interviews");
    const interviewSys = await turn(interviewSession.id, "Let's start");
    expect(graphRows(interviewSys)).toEqual([{ from: "Dynamic Programming", to: "Greedy Algorithms", kind: "related" }]);

    // Free chat mentioning a session-only concept directly.
    const chat = store.createSession("Free chat");
    const chatSys = await turn(chat.id, "When should I use greedy algorithms?");
    expect(graphRows(chatSys)).toEqual([{ from: "Dynamic Programming", to: "Greedy Algorithms", kind: "related" }]);

    // Short / stopword / symbol programming-language concepts (Go, C++, R) match sentence goals on token boundaries
    // without falsely matching substrings in unrelated words.
    expect(knowledge.saveSessionEdge({ sessionId: origin.id, from: "Go", to: "Goroutines", kind: "prerequisite" }).ok).toBe(true);
    expect(knowledge.saveSessionEdge({ sessionId: origin.id, from: "C++", to: "RAII", kind: "prerequisite" }).ok).toBe(true);
    expect(knowledge.saveSessionEdge({ sessionId: origin.id, from: "R", to: "Data Frames", kind: "prerequisite" }).ok).toBe(true);

    const { session: goSession } = store.createCourse("Learn Go for backend development");
    expect(graphRows(await turn(goSession.id, "Let's begin"))).toEqual([{ from: "Go", to: "Goroutines", kind: "prerequisite" }]);

    const { session: cppSession } = store.createCourse("Learn C++ memory management");
    expect(graphRows(await turn(cppSession.id, "Let's begin"))).toEqual([{ from: "C++", to: "RAII", kind: "prerequisite" }]);

    const { session: rSession } = store.createCourse("Statistics in R.");
    expect(graphRows(await turn(rSession.id, "Let's begin"))).toEqual([{ from: "R", to: "Data Frames", kind: "prerequisite" }]);

    // Unrelated text containing substrings ("algorithms" has "go", "Rust" has "r", "cooking" has "c") must not match.
    const unrelated = store.createSession("Unrelated");
    expect(await turn(unrelated.id, "Tell me about cooking pasta")).not.toContain("<learner_concept_graph>");
    const { session: rustSession } = store.createCourse("Learn Rust for systems programming");
    expect(await turn(rustSession.id, "Let's begin")).not.toContain("<learner_concept_graph>");
  });

  it("seeds concept edges from sentence lesson topic titles", async () => {
    const { app, db, store, systems } = await setup();
    const { course } = store.createCourse("Calculus");
    store.writeFirstSyllabus(course.id, null, {
      topics: [{ title: "Applying Derivatives to optimization", summary: "Rates of change", reason: "Core", requestedByLearner: false, concepts: ["Optimization"] }],
      known: [],
    });
    const [topic] = store.latestSyllabus(course.id)!.topics;

    const res = await app.request(`/api/courses/${course.id}/lessons`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ topicId: topic!.id }),
    });
    expect(res.status).toBe(201);
    const { lesson } = (await res.json()) as { lesson: { id: string } };
    await vi.waitFor(() => {
      const row = db.select().from(lessonsTable).where(eq(lessonsTable.id, lesson.id)).get();
      expect(row?.status).not.toBe("generating");
    });

    const lessonSystem = systems.find((s) => s.includes("writing one lesson of a course"));
    expect(lessonSystem).toBeDefined();
    expect(graphRows(lessonSystem)).toEqual([{ from: "Limits", to: "Derivatives", kind: "prerequisite" }]);
  });
});
