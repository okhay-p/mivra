import {
  CourseSummaryView,
  CourseView,
  LearnerStateView,
  MemoryView,
  RoadmapSummaryView,
  RoadmapView,
  type CreateCourseDirect,
  type CreateRoadmapDirect,
} from "@mivra/protocol";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type Db } from "../src/db/client.js";
import { buildVault } from "../src/notes/vault-export.js";
import { learnerContext } from "../src/runtime/learner-context.js";
import { createSessionStore } from "../src/store/session-store.js";
import { MockLanguageModelV4 } from "ai/test";
import { simulateReadableStream } from "ai";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const jsonHeaders = { ...auth, "content-type": "application/json" };

function setup(db: Db = openDb(":memory:")) {
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "ok" },
          { type: "text-end", id: "t" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ],
      }) as never,
    }),
  });
  const app = createApp({ db, model: () => model, security: { token: TOKEN, allowedHosts: [] } });
  return { app, db };
}

function sampleCourse(over: Partial<CreateCourseDirect> = {}): CreateCourseDirect {
  return {
    goal: "Master Rust lifetimes in async code",
    kind: "lessons",
    preferredLanguage: "Rust",
    authoredBy: "hermes",
    syllabus: {
      title: "Async Rust Lifetimes",
      icon: "code",
      topics: [
        {
          title: "Borrows across await points",
          summary: "How async state machines hold references across awaits.",
          reason: "Directly addresses compiler errors in the learner's HTTP service.",
          requestedByLearner: true,
          concepts: ["rust lifetimes", "async state machines"],
        },
        {
          title: "Owned handles and Arc patterns",
          summary: "Structuring shared state cleanly without fighting the borrow checker.",
          reason: "Practical alternative when self-referential futures get awkward.",
          requestedByLearner: false,
          concepts: ["arc", "send and sync"],
        },
      ],
      known: [{ concept: "ownership basics", source: "memory", note: "Writes synchronous Rust daily." }],
    },
    ...over,
  };
}

function sampleRoadmap(over: Partial<CreateRoadmapDirect> = {}): CreateRoadmapDirect {
  return {
    goal: "Systems programming in C",
    title: "Systems Programming",
    authoredBy: "hermes",
    placementSummary: {
      background: "Experienced TypeScript engineer; new to manual memory management.",
      targetDepth: "Working proficiency across memory, processes, and networking",
      preferredLanguage: "C",
    },
    nodes: [
      {
        nodeKey: "pointers",
        title: "Pointers and memory",
        goal: "Understand pointers, stack vs heap, and ownership in C",
        suggestedKind: "lessons",
        conceptKeys: ["pointers"],
      },
      {
        nodeKey: "allocator",
        title: "Build a malloc allocator",
        goal: "Implement a free-list heap allocator in C",
        suggestedKind: "project",
        conceptKeys: ["heap allocation"],
      },
      {
        nodeKey: "processes",
        title: "Processes and pipes",
        goal: "Understand fork, exec, file descriptors, and pipes",
        suggestedKind: "lessons",
        conceptKeys: ["processes"],
      },
      {
        nodeKey: "shell",
        title: "Build a toy shell",
        goal: "Build a Unix shell with pipelines and redirection",
        suggestedKind: "project",
        conceptKeys: ["processes", "pipes"],
      },
    ],
    edges: [
      { fromNodeKey: "pointers", toNodeKey: "allocator" },
      { fromNodeKey: "pointers", toNodeKey: "processes" },
      { fromNodeKey: "processes", toNodeKey: "shell" },
    ],
    ...over,
  };
}

describe("direct authoring API (ADR-021)", () => {
  it("creates an active course directly with syllabus provenance and lists it", async () => {
    const { app } = setup();
    const res = await app.request("/api/courses/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(sampleCourse()),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { course: unknown; session: { id: string; title: string; icon: string | null } };
    const course = CourseView.parse(body.course);

    expect(course.status).toBe("active");
    expect(course.authoredBy).toBe("hermes");
    expect(course.preferredLanguage).toBe("Rust");
    expect(course.interviewMessageId).toBeNull();
    expect(course.syllabus?.version).toBe(1);
    expect(course.syllabus?.source).toBe("external");
    expect(course.syllabus?.topics).toHaveLength(2);
    expect(body.session.title).toBe("Async Rust Lifetimes");
    expect(body.session.icon).toBe("code");

    const listedRes = await app.request("/api/courses", { headers: auth });
    expect(listedRes.status).toBe(200);
    const listed = CourseSummaryView.array().parse(await listedRes.json());
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: course.id,
      title: "Async Rust Lifetimes",
      status: "active",
      topicCount: 2,
      lessonsFinished: 0,
      authoredBy: "hermes",
    });

    // Can immediately inspect lessons and start Lesson 1 without an interview.
    const lessonsRes = await app.request(`/api/courses/${course.id}/lessons`, { headers: auth });
    expect(lessonsRes.status).toBe(200);
    const plan = (await lessonsRes.json()) as { nextTopicId: string | null };
    expect(plan.nextTopicId).toBe(course.syllabus!.topics[0]!.id);
  });

  it("rejects empty and invalid direct course payloads with readable errors", async () => {
    const { app } = setup();
    const emptyRes = await app.request("/api/courses/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({}),
    });
    expect(emptyRes.status).toBe(400);
    expect(((await emptyRes.json()) as { error: string }).error).toContain("goal");

    const dupTopics = sampleCourse();
    dupTopics.syllabus.topics[1]!.title = dupTopics.syllabus.topics[0]!.title;
    const dupRes = await app.request("/api/courses/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(dupTopics),
    });
    expect(dupRes.status).toBe(400);
    expect(((await dupRes.json()) as { error: string }).error).toContain("distinct");
  });

  it("creates an active roadmap directly, lists roadmaps, and links direct project courses", async () => {
    const { app } = setup();
    const rmRes = await app.request("/api/roadmaps/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(sampleRoadmap()),
    });
    expect(rmRes.status).toBe(201);
    const rmBody = (await rmRes.json()) as { roadmap: unknown; session: { id: string; title: string } };
    const roadmap = RoadmapView.parse(rmBody.roadmap);

    expect(roadmap.status).toBe("active");
    expect(roadmap.activeVersion).toBe(1);
    expect(roadmap.authoredBy).toBe("hermes");
    expect(roadmap.title).toBe("Systems Programming");
    expect(roadmap.placementSummary?.preferredLanguage).toBe("C");
    expect(roadmap.nodes).toHaveLength(4);
    expect(roadmap.edges).toHaveLength(3);

    // Spawn a direct project course attached to the allocator node; inherits preferredLanguage "C".
    const allocatorNode = roadmap.nodes.find((n) => n.nodeKey === "allocator")!;
    const courseRes = await app.request("/api/courses/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(
        sampleCourse({
          goal: allocatorNode.goal,
          kind: "project",
          roadmapNodeId: allocatorNode.id,
          preferredLanguage: undefined,
        }),
      ),
    });
    expect(courseRes.status).toBe(201);
    const course = CourseView.parse(((await courseRes.json()) as { course: unknown }).course);
    expect(course.preferredLanguage).toBe("C");
    expect(course.roadmap?.id).toBe(roadmap.id);
    expect(course.roadmap?.nodeId).toBe(allocatorNode.id);

    // Claiming the same node twice fails with 409.
    const dupClaimRes = await app.request("/api/courses/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(sampleCourse({ roadmapNodeId: allocatorNode.id })),
    });
    expect(dupClaimRes.status).toBe(409);

    // Unknown node fails with 404.
    const missingNodeRes = await app.request("/api/courses/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(sampleCourse({ roadmapNodeId: "no-such-node" })),
    });
    expect(missingNodeRes.status).toBe(404);

    // GET /api/roadmaps reflects the in-progress node.
    const listRes = await app.request("/api/roadmaps", { headers: auth });
    expect(listRes.status).toBe(200);
    const summaries = RoadmapSummaryView.array().parse(await listRes.json());
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      id: roadmap.id,
      title: "Systems Programming",
      status: "active",
      nodeCount: 4,
      nodesDone: 0,
      nodesInProgress: 1,
      authoredBy: "hermes",
    });
  });

  it("rejects cyclic and malformed direct roadmaps", async () => {
    const { app } = setup();
    const cyclic = sampleRoadmap({
      edges: [
        { fromNodeKey: "pointers", toNodeKey: "processes" },
        { fromNodeKey: "processes", toNodeKey: "shell" },
        { fromNodeKey: "shell", toNodeKey: "pointers" },
      ],
    });
    const res = await app.request("/api/roadmaps/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(cyclic),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/cycle/i);

    const emptyRes = await app.request("/api/roadmaps/direct", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({}),
    });
    expect(emptyRes.status).toBe(400);
  });

  it("creates, deduplicates, and supersedes external memories while keeping held memories protected", async () => {
    const { app, db } = setup();
    const store = createSessionStore(db);

    const createRes = await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        kind: "preference",
        text: "Prefers code-first explanations over long analogies.",
        authoredBy: "hermes",
      }),
    });
    expect(createRes.status).toBe(201);
    const first = MemoryView.parse(await createRes.json());
    expect(first.basis).toBe("external");
    expect(first.authoredBy).toBe("hermes");
    expect(first.held).toBe(false);

    // Same text + kind deduplicates (200) instead of creating a duplicate.
    const dupRes = await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        kind: "preference",
        text: "  prefers code-first explanations over long analogies. ",
        authoredBy: "cli",
      }),
    });
    expect(dupRes.status).toBe(200);
    expect(MemoryView.parse(await dupRes.json()).id).toBe(first.id);

    // Replaces supersedes the previous memory.
    const replaceRes = await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        kind: "preference",
        text: "Prefers concise code-first explanations with edge-case examples.",
        replaces: first.id,
        authoredBy: "hermes",
      }),
    });
    expect(replaceRes.status).toBe(201);
    const second = MemoryView.parse(await replaceRes.json());
    expect(second.id).not.toBe(first.id);

    // Misconception without concept fails with 400.
    const badMisc = await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ kind: "misconception", text: "Thinks Stack is heap." }),
    });
    expect(badMisc.status).toBe(400);

    // Replacing a missing id returns 404.
    const missingReplace = await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ kind: "goal", text: "Learn Rust", replaces: "missing-id" }),
    });
    expect(missingReplace.status).toBe(404);

    // Known external memory ranks in <learner_claimed_known>, below graded evidence, and vault export handles it.
    const knownRes = await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        kind: "known",
        concept: "git rebase",
        text: "Uses interactive rebase comfortably every day.",
        authoredBy: "hermes",
      }),
    });
    expect(knownRes.status).toBe(201);

    const modelMemories = store.listMemoriesForModel(["multiple_choice"], 20);
    const context = learnerContext([], modelMemories);
    expect(context).toContain("<learner_memories>");
    expect(context).toContain('"authoredBy":"hermes"');
    expect(context).toContain("<learner_claimed_known>");
    expect(context).toContain("git rebase");

    const exported = buildVault({
      concepts: [],
      edges: [],
      notes: [],
      memories: modelMemories.map((m) => ({
        id: m.id,
        kind: m.kind,
        text: m.text,
        concept: m.concept,
        basis: m.basis,
        noteId: m.noteId,
        createdAt: m.createdAt,
        editedAt: m.editedAt,
      })),
      held: 0,
      exportedAt: new Date("2026-12-22T00:00:00.000Z"),
    });
    expect(exported.some((f) => f.text.includes("an external agent or CLI"))).toBe(true);
  });

  it("returns a complete LearnerStateView from GET /api/learner/state", async () => {
    const { app } = setup();
    await app.request("/api/courses/direct", { method: "POST", headers: jsonHeaders, body: JSON.stringify(sampleCourse()) });
    await app.request("/api/roadmaps/direct", { method: "POST", headers: jsonHeaders, body: JSON.stringify(sampleRoadmap()) });
    await app.request("/api/memories", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ kind: "goal", text: "Ship a Rust compiler project", authoredBy: "hermes" }),
    });

    const stateRes = await app.request("/api/learner/state", { headers: auth });
    expect(stateRes.status).toBe(200);
    const state = LearnerStateView.parse(await stateRes.json());
    expect(state.courses).toHaveLength(1);
    expect(state.roadmaps).toHaveLength(1);
    expect(state.memories).toHaveLength(1);
    expect(state.memories[0]?.authoredBy).toBe("hermes");
    expect(state.dueReviews.items).toEqual([]);

    // OpenAPI document includes every direct-authoring route without serialization errors.
    const docRes = await app.request("/api/doc", { headers: auth });
    expect(docRes.status).toBe(200);
    const doc = (await docRes.json()) as { paths: Record<string, Record<string, unknown>> };
    expect(doc.paths["/courses/direct"]).toHaveProperty("post");
    expect(doc.paths["/roadmaps/direct"]).toHaveProperty("post");
    expect(doc.paths["/roadmaps"]).toHaveProperty("get");
    expect(doc.paths["/memories"]).toHaveProperty("post");
    expect(doc.paths["/learner/state"]).toHaveProperty("get");
  });
});
