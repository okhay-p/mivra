import type { UIMessage } from "ai";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { CourseView, RoadmapView, UpdateRoadmapInput, type CreateRoadmapInput, type RoadmapEdge, type RoadmapNodeInput } from "@mivra/protocol";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type Db } from "../src/db/client.js";
import { courses, memories, roadmapVersions, runs } from "../src/db/schema.js";
import { roadmapContext } from "../src/runtime/roadmap-context.js";
import { createRoadmapStore, diffRoadmapVersions, type RoadmapNodeRow } from "../src/store/roadmap-store.js";
import { createSessionStore } from "../src/store/session-store.js";

vi.setConfig({ testTimeout: 30_000 });

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

type Step = { toolCall: { name: string; input: unknown } } | { text: string };

function scriptedModel(steps: Step[]) {
  let call = 0;
  const calls: { tools: string[]; system: string; prompt: string }[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      calls.push({
        tools: (options.tools ?? []).map((t) => t.name),
        system: JSON.stringify(options.prompt.filter((m) => m.role === "system")),
        prompt: JSON.stringify(options.prompt.filter((m) => m.role !== "system")),
      });
      const step = steps[call++] ?? { text: "ok" };
      const chunks: object[] =
        "toolCall" in step
          ? [
              { type: "tool-call", toolCallId: `call_${call}`, toolName: step.toolCall.name, input: JSON.stringify(step.toolCall.input) },
              { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
            ]
          : [
              { type: "text-start", id: "t" },
              { type: "text-delta", id: "t", delta: step.text },
              { type: "text-end", id: "t" },
              { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
            ];
      return { stream: simulateReadableStream({ chunks }) as never };
    },
  });
  return { model, calls };
}

const userMessage = (text: string): UIMessage => ({ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] });

async function turn(app: ReturnType<typeof createApp>, db: Db, sessionId: string, text: string) {
  const res = await app.request(`/api/sessions/${sessionId}/chat`, { method: "POST", headers: json, body: JSON.stringify({ message: userMessage(text) }) });
  expect(res.status).toBe(200);
  const sse = await res.text();
  await vi.waitFor(() => expect(db.select().from(runs).where(eq(runs.sessionId, sessionId)).all().every((r) => r.status !== "running")).toBe(true), { timeout: 15_000 });
  return sse;
}

const sample: CreateRoadmapInput = {
  title: "Systems Programming Path",
  placementSummary: { background: "Knows Python.", targetDepth: "Working proficiency", preferredLanguage: "C" },
  nodes: [
    { nodeKey: "c-memory", title: "Pointers & memory in C", goal: "Pointers and manual memory.", suggestedKind: "lessons", conceptKeys: ["pointers", "malloc"] },
    { nodeKey: "memory-os", title: "Memory & OS", goal: "Virtual memory and processes.", suggestedKind: "lessons", conceptKeys: [] },
    { nodeKey: "toy-shell", title: "Build a toy shell", goal: "A shell with pipes.", suggestedKind: "project", conceptKeys: [] },
    { nodeKey: "sockets", title: "Sockets", goal: "TCP with sockets.", suggestedKind: "lessons", conceptKeys: [] },
  ],
  edges: [
    { fromNodeKey: "c-memory", toNodeKey: "memory-os" },
    { fromNodeKey: "memory-os", toNodeKey: "toy-shell" },
  ],
};

/** The node rows as `update_roadmap` input, so a test can pass started nodes exactly as they are. */
const asInput = (nodes: RoadmapNodeRow[]): RoadmapNodeInput[] =>
  nodes.map((n) => ({ nodeKey: n.nodeKey, title: n.title, goal: n.goal, suggestedKind: n.suggestedKind, conceptKeys: n.conceptKeys }));

/** Splits "Memory & OS" into two nodes, keeping the rest. */
function splitMemory(nodes: RoadmapNodeRow[]): { reason: string; nodes: RoadmapNodeInput[]; edges: RoadmapEdge[] } {
  return {
    reason: "Split 'Memory & OS' into 'Virtual memory' and 'Processes & scheduling'",
    nodes: [
      ...asInput(nodes).filter((n) => n.nodeKey !== "memory-os"),
      { nodeKey: "virtual-memory", title: "Virtual memory", goal: "Page tables and paging.", suggestedKind: "lessons", conceptKeys: [] },
      { nodeKey: "processes", title: "Processes & scheduling", goal: "Fork, exec and scheduling.", suggestedKind: "lessons", conceptKeys: [] },
    ],
    edges: [
      { fromNodeKey: "c-memory", toNodeKey: "virtual-memory" },
      { fromNodeKey: "c-memory", toNodeKey: "processes" },
      { fromNodeKey: "processes", toNodeKey: "toy-shell" },
    ],
  };
}

function fixture() {
  const db = openDb(":memory:");
  const store = createSessionStore(db);
  const roadmaps = createRoadmapStore(db);
  const { roadmap, session } = roadmaps.createRoadmap("Systems programming");
  const created = roadmaps.createFirstVersion(roadmap.id, null, sample);
  if (!created.ok) throw new Error(created.reason);
  const node = (key: string, version = roadmaps.findRoadmap(roadmap.id)!.activeVersion) =>
    roadmaps.listNodes(roadmap.id, version).find((n) => n.nodeKey === key)!;
  const startNode = (key: string) => {
    const started = store.startCourse({ goal: node(key).goal, roadmapNodeId: node(key).id, placementDepth: "inherit" });
    if (!started.ok) throw new Error(started.error.message);
    return started.course;
  };
  return { db, store, roadmaps, roadmap, session, node, startNode, nodes: () => roadmaps.listNodes(roadmap.id, roadmaps.findRoadmap(roadmap.id)!.activeVersion) };
}

describe("update_roadmap input", () => {
  it("rejects {} and needs a reason", () => {
    expect(UpdateRoadmapInput.safeParse({}).success).toBe(false);
    expect(UpdateRoadmapInput.safeParse({ nodes: sample.nodes, edges: sample.edges }).success).toBe(false);
    expect(UpdateRoadmapInput.safeParse({ reason: "Reorder", nodes: sample.nodes, edges: sample.edges }).success).toBe(true);
  });
});

describe("roadmap Change (ADR-019 Phase 4)", () => {
  it("writes a new version, keeping assertions, linked courses and known memories, and records its reason", () => {
    const { db, roadmaps, roadmap, node, startNode, nodes } = fixture();
    const course = startNode("c-memory");
    expect(roadmaps.updateNode(roadmap.id, node("sockets").id, { assertion: "known" }).ok).toBe(true);
    const memory = db.select().from(memories).where(eq(memories.roadmapNodeId, node("sockets").id)).get()!;

    const changed = roadmaps.changeRoadmap(roadmap.id, { ...splitMemory(nodes()), runId: null });
    expect(changed).toMatchObject({ ok: true, version: 2, removedTitles: ["Memory & OS"] });
    if (!changed.ok) return;
    // toy-shell's prerequisite moved from memory-os to processes, so it counts as changed too.
    expect(changed.changedNodeKeys.sort()).toEqual(["processes", "toy-shell", "virtual-memory"]);

    expect(roadmaps.findRoadmap(roadmap.id)!.activeVersion).toBe(2);
    const versions = db.select().from(roadmapVersions).where(eq(roadmapVersions.roadmapId, roadmap.id)).all();
    expect(versions.map((v) => [v.version, v.source, v.reason])).toEqual([
      [1, "interview", null],
      [2, "tutor", "Split 'Memory & OS' into 'Virtual memory' and 'Processes & scheduling'"],
    ]);

    // The started course and the known assertion follow their nodes into the new version.
    expect(db.select().from(courses).where(eq(courses.id, course.id)).get()!.roadmapNodeId).toBe(node("c-memory").id);
    expect(node("sockets").assertion).toBe("known");
    expect(db.select().from(memories).where(eq(memories.id, memory.id)).get()!.roadmapNodeId).toBe(node("sockets").id);
    // Version 1 is still there, unchanged, for undo.
    expect(roadmaps.listNodes(roadmap.id, 1).map((n) => n.nodeKey)).toContain("memory-os");

    expect(roadmaps.latestChange(roadmap.id, 2)).toMatchObject({ version: 2, source: "tutor", canUndo: true, removedTitles: ["Memory & OS"] });
  });

  it("freezes started nodes: they can't be removed, edited, or given different prerequisites", () => {
    const { roadmaps, roadmap, startNode, nodes } = fixture();
    startNode("memory-os");
    const current = asInput(nodes());
    const reject = (input: { nodes: RoadmapNodeInput[]; edges: RoadmapEdge[] }, pattern: RegExp) => {
      const result = roadmaps.changeRoadmap(roadmap.id, { reason: "Try", ...input, runId: null });
      expect(result).toMatchObject({ ok: false });
      if (!result.ok) expect(result.reason).toMatch(pattern);
      expect(roadmaps.findRoadmap(roadmap.id)!.activeVersion).toBe(1);
    };

    // Removing it: split into two new nodes.
    reject(splitMemory(nodes()), /"Memory & OS" \(memory-os\) has started.*can't be removed/);
    // Editing its title, goal, kind or concepts.
    const edit = (patch: Partial<RoadmapNodeInput>) => current.map((n) => (n.nodeKey === "memory-os" ? { ...n, ...patch } : n));
    reject({ nodes: edit({ title: "Memory and OS" }), edges: sample.edges }, /its title can't change/);
    reject({ nodes: edit({ goal: "Other." }), edges: sample.edges }, /its goal can't change/);
    reject({ nodes: edit({ suggestedKind: "project" }), edges: sample.edges }, /its suggestedKind can't change/);
    reject({ nodes: edit({ conceptKeys: ["paging"] }), edges: sample.edges }, /its conceptKeys can't change/);
    // Changing its prerequisites (dropping c-memory -> memory-os, or adding sockets -> memory-os).
    reject({ nodes: current, edges: sample.edges.slice(1) }, /its prerequisites can't change/);
    reject({ nodes: current, edges: [...sample.edges, { fromNodeKey: "sockets", toNodeKey: "memory-os" }] }, /its prerequisites can't change/);

    // An unstarted node that builds on it can still change, and the started node may gain dependants.
    const ok = roadmaps.changeRoadmap(roadmap.id, {
      reason: "Shell builds on sockets too",
      nodes: current.map((n) => (n.nodeKey === "toy-shell" ? { ...n, title: "Build a networked shell" } : n)),
      edges: [...sample.edges, { fromNodeKey: "sockets", toNodeKey: "toy-shell" }, { fromNodeKey: "memory-os", toNodeKey: "sockets" }],
      runId: null,
    });
    expect(ok).toMatchObject({ ok: true, version: 2 });
    if (ok.ok) expect(ok.changedNodeKeys.sort()).toEqual(["sockets", "toy-shell"]);
  });

  it("accepts a started node's concepts in another order, and re-dates the placement on a refresh", async () => {
    const { roadmaps, roadmap, startNode, nodes } = fixture();
    startNode("c-memory");
    const current = asInput(nodes()).map((n) => (n.nodeKey === "c-memory" ? { ...n, conceptKeys: [...n.conceptKeys].reverse() } : n));
    expect(nodes().find((n) => n.nodeKey === "c-memory")!.conceptKeys).toEqual(["pointers", "malloc"]);
    const before = roadmaps.findRoadmap(roadmap.id)!.placementCompletedAt!.getTime();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const refreshed = roadmaps.changeRoadmap(roadmap.id, {
      reason: "Refreshed for Rust",
      nodes: current.map((n) => (n.nodeKey === "sockets" ? { ...n, goal: "TCP in Rust." } : n)),
      edges: sample.edges,
      placementSummary: { background: "Now knows Rust.", targetDepth: "Working proficiency", preferredLanguage: "Rust" },
      runId: null,
    });
    expect(refreshed).toMatchObject({ ok: true, changedNodeKeys: ["sockets"] });
    const after = roadmaps.findRoadmap(roadmap.id)!;
    expect(after.placementSummary).toMatchObject({ preferredLanguage: "Rust", background: "Now knows Rust." });
    expect(after.placementCompletedAt!.getTime()).toBeGreaterThan(before);
    expect(Date.parse((after.placementSummary as { date: string }).date)).toBe(after.placementCompletedAt!.getTime());
  });

  it("validates the edited DAG and refuses a change that changes nothing", () => {
    const { roadmaps, roadmap, nodes } = fixture();
    const current = asInput(nodes());
    const attempt = (input: { nodes: RoadmapNodeInput[]; edges: RoadmapEdge[] }) => roadmaps.changeRoadmap(roadmap.id, { reason: "Try", ...input, runId: null });

    expect(attempt({ nodes: current, edges: [...sample.edges, { fromNodeKey: "toy-shell", toNodeKey: "c-memory" }] })).toMatchObject({ ok: false, reason: expect.stringMatching(/cycle/) });
    expect(attempt({ nodes: current, edges: [{ fromNodeKey: "sockets", toNodeKey: "sockets" }] })).toMatchObject({ ok: false, reason: expect.stringMatching(/Self-loop/) });
    expect(attempt({ nodes: current, edges: [{ fromNodeKey: "nowhere", toNodeKey: "sockets" }] })).toMatchObject({ ok: false, reason: expect.stringMatching(/unknown/) });
    expect(attempt({ nodes: current.slice(0, 3), edges: [] })).toMatchObject({ ok: false, reason: expect.stringMatching(/between 4 and 15/) });
    const sixteen = Array.from({ length: 16 }, (_, i) => ({ nodeKey: `n${i}`, title: `Step ${i}`, goal: "Goal.", suggestedKind: "lessons" as const, conceptKeys: [] }));
    expect(attempt({ nodes: sixteen, edges: [] })).toMatchObject({ ok: false, reason: expect.stringMatching(/between 4 and 15/) });
    expect(attempt({ nodes: current, edges: sample.edges })).toMatchObject({ ok: false, reason: expect.stringMatching(/nothing changed/) });
    // Reordering alone is a change.
    expect(attempt({ nodes: [...current].reverse(), edges: sample.edges })).toMatchObject({ ok: true, version: 2 });
    expect(roadmaps.findRoadmap(roadmap.id)!.activeVersion).toBe(2);
  });

  it("refuses a change before the roadmap exists", () => {
    const db = openDb(":memory:");
    const roadmaps = createRoadmapStore(db);
    const { roadmap } = roadmaps.createRoadmap("Systems programming");
    expect(roadmaps.changeRoadmap(roadmap.id, { reason: "x", nodes: sample.nodes, edges: sample.edges, runId: null })).toMatchObject({ ok: false });
  });

  it("diffs versions by node key, including prerequisites", () => {
    const withKeys = (conceptKeys: string[]) => ({ nodes: [{ ...sample.nodes[0]!, conceptKeys }], edges: [] });
    expect(diffRoadmapVersions(withKeys(["x", "y"]), withKeys(["x", "x"])).changedNodeKeys).toEqual([sample.nodes[0]!.nodeKey]);
    const before = { nodes: sample.nodes, edges: sample.edges };
    expect(diffRoadmapVersions(before, before)).toEqual({ changedNodeKeys: [], removedTitles: [] });
    expect(diffRoadmapVersions(before, { nodes: sample.nodes, edges: [...sample.edges].reverse() })).toEqual({ changedNodeKeys: [], removedTitles: [] });
    expect(diffRoadmapVersions(before, { nodes: sample.nodes.slice(1), edges: [sample.edges[1]!] })).toEqual({ changedNodeKeys: ["memory-os"], removedTitles: ["Pointers & memory in C"] });
  });
});

describe("roadmap Undo (ADR-019 Phase 4)", () => {
  it("restores the previous version as a new one, keeping courses, assertions and known memories", () => {
    const { db, roadmaps, roadmap, node, startNode, nodes } = fixture();
    const course = startNode("toy-shell");
    // A known node the change removes: its memory comes back with it.
    roadmaps.updateNode(roadmap.id, node("memory-os").id, { assertion: "known" });
    const memoryId = db.select().from(memories).where(eq(memories.roadmapNodeId, node("memory-os").id)).get()!.id;
    // Keep toy-shell's prerequisites so the started node is unchanged.
    const split = splitMemory(nodes());
    const changed = roadmaps.changeRoadmap(roadmap.id, {
      ...split,
      edges: [...split.edges.filter((e) => e.toNodeKey !== "toy-shell"), { fromNodeKey: "processes", toNodeKey: "sockets" }],
      runId: null,
    });
    // toy-shell has started and lost its prerequisite memory-os: refused, so keep a node with that key.
    expect(changed).toMatchObject({ ok: false });

    const kept = roadmaps.changeRoadmap(roadmap.id, {
      reason: "Add a processes step after memory",
      nodes: [...asInput(nodes()), { nodeKey: "processes", title: "Processes & scheduling", goal: "Fork and exec.", suggestedKind: "lessons", conceptKeys: [] }],
      edges: [...sample.edges, { fromNodeKey: "memory-os", toNodeKey: "processes" }],
      runId: null,
    });
    expect(kept).toMatchObject({ ok: true, version: 2, changedNodeKeys: ["processes"] });
    // Learner changes after the tutor's change survive the undo.
    roadmaps.updateNode(roadmap.id, node("sockets").id, { assertion: "skipped" });

    expect(roadmaps.undoChange(roadmap.id, 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/latest change/) });
    expect(roadmaps.undoChange(roadmap.id, 2)).toEqual({ ok: true, version: 3 });
    expect(nodes().map((n) => n.nodeKey)).toEqual(sample.nodes.map((n) => n.nodeKey));
    expect(roadmaps.listEdges(roadmap.id, 3).length).toBe(sample.edges.length);
    expect(db.select().from(courses).where(eq(courses.id, course.id)).get()!.roadmapNodeId).toBe(node("toy-shell").id);
    expect(node("sockets").assertion).toBe("skipped");
    expect(node("memory-os").assertion).toBe("known");
    expect(db.select().from(memories).where(eq(memories.id, memoryId)).get()!.roadmapNodeId).toBe(node("memory-os").id);
    expect(db.select().from(roadmapVersions).where(and(eq(roadmapVersions.roadmapId, roadmap.id), eq(roadmapVersions.version, 3))).get()).toMatchObject({
      source: "undo",
      reason: "Undid: Add a processes step after memory",
    });

    // An undo can't itself be undone, and the interview's version has nothing to undo.
    expect(roadmaps.latestChange(roadmap.id, 3)).toMatchObject({ source: "undo", canUndo: false });
    expect(roadmaps.undoChange(roadmap.id, 3)).toMatchObject({ ok: false });
    expect(roadmaps.latestChange(roadmap.id, 1)).toBeNull();
  });

  it("brings back a known node the change removed, with its memory", () => {
    const { db, roadmaps, roadmap, node, nodes } = fixture();
    roadmaps.updateNode(roadmap.id, node("sockets").id, { assertion: "known" });
    const memoryId = db.select().from(memories).where(eq(memories.roadmapNodeId, node("sockets").id)).get()!.id;
    const changed = roadmaps.changeRoadmap(roadmap.id, {
      reason: "Swap sockets for signals",
      nodes: [...asInput(nodes()).filter((n) => n.nodeKey !== "sockets"), { nodeKey: "signals", title: "Signals", goal: "UNIX signals.", suggestedKind: "lessons", conceptKeys: [] }],
      edges: sample.edges,
      runId: null,
    });
    expect(changed).toMatchObject({ ok: true, version: 2, removedTitles: ["Sockets"], changedNodeKeys: ["signals"] });
    expect(nodes().some((n) => n.nodeKey === "sockets")).toBe(false);
    expect(roadmaps.undoChange(roadmap.id, 2)).toEqual({ ok: true, version: 3 });
    expect(node("sockets").assertion).toBe("known");
    expect(db.select().from(memories).where(eq(memories.id, memoryId)).get()).toMatchObject({ roadmapNodeId: node("sockets").id, status: "active" });
  });

  it("refuses undo once a node the change added or changed has been started", () => {
    const { roadmaps, roadmap, startNode, nodes } = fixture();
    expect(roadmaps.changeRoadmap(roadmap.id, { ...splitMemory(nodes()), runId: null })).toMatchObject({ ok: true, version: 2 });
    startNode("virtual-memory");
    expect(roadmaps.latestChange(roadmap.id, 2)).toMatchObject({ canUndo: false });
    expect(roadmaps.undoChange(roadmap.id, 2)).toMatchObject({ ok: false, reason: expect.stringMatching(/started since/) });
    expect(roadmaps.findRoadmap(roadmap.id)!.activeVersion).toBe(2);
  });
});

describe("roadmap Change over HTTP and the tutor", () => {
  it("offers update_roadmap only once the roadmap exists, applies it, and undoes it with POST /roadmaps/:id/undo", async () => {
    const db = openDb(":memory:");
    const roadmaps = createRoadmapStore(db);
    const { roadmap, session } = roadmaps.createRoadmap("Systems programming");

    const v1Nodes = () => roadmaps.listNodes(roadmap.id, 1);
    const steps: Step[] = [{ text: "Interviewing." }];
    const { model, calls } = scriptedModel(steps);
    const app = createApp({ db, model: () => model, security: { token: TOKEN, allowedHosts: [] } });
    await turn(app, db, session.id, "hello");
    expect(calls[0]!.tools).not.toContain("update_roadmap");
    expect(calls[0]!.tools).toContain("create_roadmap");

    roadmaps.createFirstVersion(roadmap.id, null, sample);
    // Started node in the tool's first, rejected attempt; then a valid split.
    const started = createSessionStore(db).startCourse({ goal: "Shell", roadmapNodeId: v1Nodes().find((n) => n.nodeKey === "toy-shell")!.id, placementDepth: "inherit" });
    expect(started.ok).toBe(true);
    const split = splitMemory(v1Nodes());
    steps.push(
      { toolCall: { name: "update_roadmap", input: { ...split, nodes: split.nodes.filter((n) => n.nodeKey !== "toy-shell"), edges: split.edges.filter((e) => e.toNodeKey !== "toy-shell") } } },
      { toolCall: { name: "update_roadmap", input: { ...split, edges: [...split.edges.filter((e) => e.toNodeKey !== "toy-shell"), { fromNodeKey: "processes", toNodeKey: "sockets" }], nodes: [...split.nodes] } } },
      { text: "Tried." },
    );
    await turn(app, db, session.id, "Split memory & OS please");
    expect(calls[1]!.tools).toContain("update_roadmap");
    expect(calls[1]!.tools).not.toContain("create_roadmap");
    expect(calls[1]!.system).toContain("Change: only when the learner explicitly asks");
    expect(calls[1]!.system).toContain("conceptKeys");
    // Each refusal goes back to the model so it can retry.
    expect(calls[2]!.prompt).toMatch(/has started.*can't be removed/);
    expect(calls[3]!.prompt).toMatch(/has started.*prerequisites can't change/);
    expect(roadmaps.findRoadmap(roadmap.id)!.activeVersion).toBe(1);

    // A valid change from a plain node-level edit.
    steps.push(
      {
        toolCall: {
          name: "update_roadmap",
          input: {
            reason: "Renamed Sockets to Network programming",
            nodes: asInput(v1Nodes()).map((n) => (n.nodeKey === "sockets" ? { ...n, title: "Network programming" } : n)),
            edges: sample.edges,
          },
        },
      },
      { text: "Renamed it." },
    );
    await turn(app, db, session.id, "Rename sockets");
    const view = RoadmapView.parse(await (await app.request(`/api/roadmaps/${roadmap.id}`, { headers: auth })).json());
    expect(view.activeVersion).toBe(2);
    expect(view.change).toMatchObject({ version: 2, source: "tutor", reason: "Renamed Sockets to Network programming", changedNodeKeys: ["sockets"], removedTitles: [], canUndo: true });
    // The started node keeps its course in the new version.
    expect(view.nodes.find((n) => n.nodeKey === "toy-shell")!.course).not.toBeNull();

    const undo = (version: number) => app.request(`/api/roadmaps/${roadmap.id}/undo`, { method: "POST", headers: json, body: JSON.stringify({ version }) });
    expect((await undo(1)).status).toBe(409);
    expect((await app.request(`/api/roadmaps/missing/undo`, { method: "POST", headers: json, body: JSON.stringify({ version: 2 }) })).status).toBe(404);
    expect((await app.request(`/api/roadmaps/${roadmap.id}/undo`, { method: "POST", headers: json, body: JSON.stringify({}) })).status).toBe(400);
    const undone = await undo(2);
    expect(undone.status).toBe(200);
    const restored = RoadmapView.parse(await undone.json());
    expect(restored.activeVersion).toBe(3);
    expect(restored.nodes.find((n) => n.nodeKey === "sockets")!.title).toBe("Sockets");
    expect(restored.change).toMatchObject({ source: "undo", canUndo: false });
    expect(restored.nodes.find((n) => n.nodeKey === "toy-shell")!.course).not.toBeNull();
    expect((await undo(3)).status).toBe(409);
  });

  it("tells the tutor when the placement is stale", () => {
    const { store, roadmaps, roadmap, session } = fixture();
    const date = new Date(roadmaps.findRoadmap(roadmap.id)!.placementCompletedAt!);
    expect(roadmapContext(store, roadmaps, session.id, undefined, date)).not.toContain("may be out of date");
    const later = new Date(date.getTime() + 120 * 86_400_000);
    expect(roadmapContext(store, roadmaps, session.id, undefined, later)).toContain("planned 4 months ago, so it may be out of date");
  });
});

describe("broad-goal roadmap suggestion", () => {
  it("lets the tutor suggest a roadmap once during a standalone course's placement, never for a roadmap's course", async () => {
    const db = openDb(":memory:");
    const steps: Step[] = [
      { toolCall: { name: "suggest_roadmap", input: { reason: "Systems programming spans several courses." } } },
      { text: "First, some questions." },
      { text: "Still placing." },
    ];
    const { model, calls } = scriptedModel(steps);
    const app = createApp({ db, model: () => model, security: { token: TOKEN, allowedHosts: [] } });
    const started = (await (await app.request("/api/courses", { method: "POST", headers: json, body: JSON.stringify({ goal: "Systems programming" }) })).json()) as {
      course: { id: string };
      session: { id: string };
    };
    await turn(app, db, started.session.id, "hello");
    expect(calls[0]!.tools).toContain("suggest_roadmap");
    expect(calls[0]!.system).toContain("call suggest_roadmap once");
    const course = CourseView.parse(await (await app.request(`/api/sessions/${started.session.id}/course`, { headers: auth })).json());
    expect(course.roadmapSuggestion).toEqual({ reason: "Systems programming spans several courses." });

    // Once suggested, it isn't offered again.
    await turn(app, db, started.session.id, "go on");
    expect(calls[2]!.tools).not.toContain("suggest_roadmap");
    expect(calls[2]!.system).not.toContain("call suggest_roadmap once");

    // A course spawned from a roadmap node is course-sized already; a standalone one is suggested at most once.
    const { store, node } = fixture();
    const rust = store.createCourse("Rust").course.id;
    expect(store.suggestRoadmap(rust, "Broad")).toBe(true);
    expect(store.suggestRoadmap(rust, "Again")).toBe(false);
    const spawned = store.startCourse({ goal: "Shell", roadmapNodeId: node("toy-shell").id, placementDepth: "inherit" });
    expect(spawned.ok && store.suggestRoadmap(spawned.course.id, "Broad")).toBe(false);
  });
});

describe("broad-goal suggestion with a skipped placement", () => {
  it("stays visible after the syllabus is written in the same reply, until the first lesson starts", async () => {
    const db = openDb(":memory:");
    const syllabus = {
      title: "Systems",
      topics: [{ title: "C basics", summary: "C.", reason: "Start.", requestedByLearner: false, concepts: ["c"] }],
      known: [],
    };
    const { model } = scriptedModel([
      { toolCall: { name: "suggest_roadmap", input: { reason: "A whole field." } } },
      { toolCall: { name: "write_syllabus", input: syllabus } },
      { text: "Ready." },
    ]);
    const app = createApp({ db, model: () => model, security: { token: TOKEN, allowedHosts: [] } });
    const started = (await (await app.request("/api/courses", { method: "POST", headers: json, body: JSON.stringify({ goal: "Systems programming", placementDepth: "skip" }) })).json()) as {
      course: { id: string };
      session: { id: string };
    };
    await turn(app, db, started.session.id, "Systems programming");
    const course = CourseView.parse(await (await app.request(`/api/sessions/${started.session.id}/course`, { headers: auth })).json());
    expect(course.status).toBe("active");
    expect(course.roadmapSuggestion).toEqual({ reason: "A whole field." });
    // Once the first lesson starts, the course is the plan and the suggestion goes.
    const topicId = course.syllabus!.topics[0]!.id;
    expect((await app.request(`/api/courses/${course.id}/lessons`, { method: "POST", headers: json, body: JSON.stringify({ topicId }) })).status).toBe(201);
    const later = CourseView.parse(await (await app.request(`/api/sessions/${started.session.id}/course`, { headers: auth })).json());
    expect(later.roadmapSuggestion).toBeNull();
  });
});
