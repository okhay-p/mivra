import { randomUUID } from "node:crypto";
import {
  ROADMAP_MAX_NODES,
  ROADMAP_MIN_NODES,
  type CreateRoadmapDirect,
  type CreateRoadmapInput,
  type RoadmapAssertion,
  type RoadmapChangeView,
  type RoadmapDerivedStatus,
  type RoadmapPlacementSummary,
  type UpdateRoadmapInput,
} from "@mivra/protocol";
import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  courses,
  memories,
  messages,
  roadmapEdges,
  roadmapNodes,
  roadmapVersions,
  roadmaps,
  runs,
  sessions,
} from "../db/schema.js";
import { conceptKey } from "../runtime/learner-context.js";
import type { CourseRow, SessionRow } from "./session-store.js";

export type RoadmapRow = typeof roadmaps.$inferSelect;
export type RoadmapVersionRow = typeof roadmapVersions.$inferSelect;
export type RoadmapNodeRow = typeof roadmapNodes.$inferSelect;
export type RoadmapEdgeRow = typeof roadmapEdges.$inferSelect;

export interface DagNodeInput {
  nodeKey: string;
  title: string;
}

export interface DagEdgeInput {
  fromNodeKey: string;
  toNodeKey: string;
}

export type DagValidationResult = { ok: true; topologicalOrder: string[] } | { ok: false; reason: string };

/**
 * Validates a roadmap graph before persistence (ADR-019):
 * - Enforces node count bounds (4-15 nodes)
 * - Enforces unique non-empty node keys and distinct titles
 * - Rejects edges referencing unknown node keys, self-loops, duplicate edges, and cycles of any length
 */
export function validateRoadmapDag(nodes: readonly DagNodeInput[], edges: readonly DagEdgeInput[]): DagValidationResult {
  if (nodes.length < ROADMAP_MIN_NODES || nodes.length > ROADMAP_MAX_NODES) {
    return {
      ok: false,
      reason: `A roadmap must have between ${ROADMAP_MIN_NODES} and ${ROADMAP_MAX_NODES} nodes (got ${nodes.length}).`,
    };
  }

  const nodeKeys = new Set<string>();
  const titles = new Set<string>();
  for (const node of nodes) {
    const key = node.nodeKey.trim();
    if (!key) return { ok: false, reason: "Every roadmap node must have a non-empty nodeKey." };
    if (nodeKeys.has(key)) return { ok: false, reason: `Duplicate nodeKey "${key}".` };
    nodeKeys.add(key);

    const titleKey = node.title.trim().toLowerCase();
    if (!titleKey) return { ok: false, reason: `Node "${key}" must have a non-empty title.` };
    if (titles.has(titleKey)) return { ok: false, reason: `Two roadmap nodes would be called "${node.title.trim()}".` };
    titles.add(titleKey);
  }

  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const key of nodeKeys) {
    inDegree.set(key, 0);
    outgoing.set(key, []);
  }

  const seenEdges = new Set<string>();
  for (const edge of edges) {
    const from = edge.fromNodeKey.trim();
    const to = edge.toNodeKey.trim();
    if (!nodeKeys.has(from)) {
      return { ok: false, reason: `Edge references unknown fromNodeKey "${from}".` };
    }
    if (!nodeKeys.has(to)) {
      return { ok: false, reason: `Edge references unknown toNodeKey "${to}".` };
    }
    if (from === to) {
      return { ok: false, reason: `Self-loop on node "${from}" is not allowed.` };
    }
    const edgeKey = `${from}\0${to}`;
    if (seenEdges.has(edgeKey)) {
      return { ok: false, reason: `Duplicate edge "${from}" -> "${to}".` };
    }
    seenEdges.add(edgeKey);
    outgoing.get(from)!.push(to);
    inDegree.set(to, inDegree.get(to)! + 1);
  }

  // Kahn's algorithm: visits every node if and only if the graph is acyclic.
  const queue: string[] = [];
  for (const key of nodeKeys) {
    if (inDegree.get(key) === 0) queue.push(key);
  }
  const topologicalOrder: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]!;
    topologicalOrder.push(current);
    for (const next of outgoing.get(current)!) {
      const remaining = inDegree.get(next)! - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length !== nodeKeys.size) {
    const cyclic = [...nodeKeys].filter((key) => (inDegree.get(key) ?? 0) > 0);
    return { ok: false, reason: `Roadmap contains a cycle involving: ${cyclic.join(", ")}.` };
  }

  return { ok: true, topologicalOrder };
}

/**
 * Derives a roadmap node's progress status from its linked course, never stored (ADR-009, ADR-019).
 */
export function deriveRoadmapNodeStatus(courseStatus: CourseRow["status"] | null | undefined): RoadmapDerivedStatus {
  if (!courseStatus) return "not_started";
  return courseStatus === "complete" ? "done" : "in_progress";
}

function normalizeConceptKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of keys) {
    const key = conceptKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    normalized.push(key);
  }
  return normalized;
}

/** A node's content as the tutor sees and edits it, compared across versions. */
interface NodeShape {
  nodeKey: string;
  title: string;
  goal: string;
  suggestedKind: string;
  conceptKeys: readonly string[];
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const sameSet = (a: readonly string[], b: readonly string[]) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((v) => right.has(v));
};

/** Prerequisite node keys of each node, by node key, sorted. */
function incoming(edges: readonly DagEdgeInput[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const edge of edges) {
    const list = map.get(edge.toNodeKey) ?? [];
    list.push(edge.fromNodeKey);
    map.set(edge.toNodeKey, list);
  }
  for (const list of map.values()) list.sort();
  return map;
}

/** Which field of a node differs between two versions, or undefined if none (prerequisites included). */
function nodeDifference(
  before: NodeShape,
  after: NodeShape,
  beforeIncoming: Map<string, string[]>,
  afterIncoming: Map<string, string[]>,
): string | undefined {
  if (before.title !== after.title) return "title";
  if (before.goal !== after.goal) return "goal";
  if (before.suggestedKind !== after.suggestedKind) return "suggestedKind";
  if (!sameSet(before.conceptKeys, after.conceptKeys)) return "conceptKeys";
  if (!sameSet(beforeIncoming.get(before.nodeKey) ?? [], afterIncoming.get(after.nodeKey) ?? [])) return "prerequisites";
  return undefined;
}

/** What one version changed relative to the one before it: nodes added or changed, and the titles of nodes removed. */
export function diffRoadmapVersions(
  before: { nodes: readonly NodeShape[]; edges: readonly DagEdgeInput[] },
  after: { nodes: readonly NodeShape[]; edges: readonly DagEdgeInput[] },
): { changedNodeKeys: string[]; removedTitles: string[] } {
  const beforeByKey = new Map(before.nodes.map((n) => [n.nodeKey, n]));
  const afterKeys = new Set(after.nodes.map((n) => n.nodeKey));
  const beforeIncoming = incoming(before.edges);
  const afterIncoming = incoming(after.edges);
  const changedNodeKeys = after.nodes
    .filter((node) => {
      const old = beforeByKey.get(node.nodeKey);
      return !old || nodeDifference(old, node, beforeIncoming, afterIncoming) !== undefined;
    })
    .map((n) => n.nodeKey);
  const removedTitles = before.nodes.filter((n) => !afterKeys.has(n.nodeKey)).map((n) => n.title);
  return { changedNodeKeys, removedTitles };
}

export type ChangeRoadmapResult = { ok: true; version: number; changedNodeKeys: string[]; removedTitles: string[] } | { ok: false; reason: string };

export type UpdateRoadmapNodeError = { kind: "not_found" | "conflict"; message: string };

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Writes the roadmap's next version (one past the highest so far) with these nodes and edges, and makes it active.
 * `carry` names, by node key, the existing row a node continues: its assertion is kept, and its linked course and
 * `known` memories move to the new row.
 */
function writeVersion(
  tx: Tx,
  roadmapId: string,
  meta: { source: "tutor" | "undo"; reason: string; runId: string | null; now: Date },
  nodes: readonly NodeShape[],
  edges: readonly DagEdgeInput[],
  carry: (nodeKey: string) => { originId: string; assertion: RoadmapAssertion } | undefined,
): number {
  const now = meta.now;
  const latest = tx.select({ v: max(roadmapVersions.version) }).from(roadmapVersions).where(eq(roadmapVersions.roadmapId, roadmapId)).get()?.v ?? 0;
  const version = latest + 1;
  tx.insert(roadmapVersions).values({ id: randomUUID(), roadmapId, version, source: meta.source, reason: meta.reason, runId: meta.runId, createdAt: now }).run();
  for (const node of nodes) {
    const origin = carry(node.nodeKey);
    const id = randomUUID();
    tx.insert(roadmapNodes)
      .values({
        id,
        roadmapId,
        version,
        nodeKey: node.nodeKey,
        title: node.title,
        goal: node.goal,
        suggestedKind: node.suggestedKind as RoadmapNodeRow["suggestedKind"],
        conceptKeys: [...node.conceptKeys],
        assertion: origin?.assertion ?? null,
        createdAt: now,
      })
      .run();
    if (origin) {
      tx.update(courses).set({ roadmapNodeId: id }).where(eq(courses.roadmapNodeId, origin.originId)).run();
      tx.update(memories).set({ roadmapNodeId: id }).where(eq(memories.roadmapNodeId, origin.originId)).run();
    }
  }
  for (const edge of edges) {
    tx.insert(roadmapEdges).values({ roadmapId, version, fromNodeKey: edge.fromNodeKey, toNodeKey: edge.toNodeKey }).run();
  }
  tx.update(roadmaps).set({ activeVersion: version, updatedAt: now }).where(eq(roadmaps.id, roadmapId)).run();
  return version;
}

/**
 * Persistence for roadmaps, their versions, nodes, and edges (ADR-019).
 * Courses stay independent and link via nullable `courses.roadmap_node_id` (`ON DELETE SET NULL`).
 */
export function createRoadmapStore(db: Db, clock: () => Date = () => new Date()) {
  const store = {
    /** Starts a roadmap in a new session of its own, titled after the goal. */
    createRoadmap(
      goal: string,
      placementDepth: RoadmapRow["placementDepth"] = "quick",
    ): { roadmap: RoadmapRow; session: SessionRow } {
      return db.transaction((tx) => {
        const now = clock();
        const trimmed = goal.trim();
        const session: SessionRow = {
          id: randomUUID(),
          title: trimmed.slice(0, 60),
          titleSetByLearner: false,
          createdAt: now,
          updatedAt: now,
        };
        tx.insert(sessions).values(session).run();
        const roadmap: RoadmapRow = {
          id: randomUUID(),
          sessionId: session.id,
          goal: trimmed,
          placementDepth,
          placementSummary: null,
          placementCompletedAt: null,
          activeVersion: 0,
          authoredBy: null,
          createdAt: now,
          updatedAt: now,
        };
        tx.insert(roadmaps).values(roadmap).run();
        return { roadmap, session };
      });
    },

    /**
     * Creates an active roadmap directly from a validated DAG, bypassing the placement interview (ADR-021).
     */
    createDirectRoadmap(
      input: CreateRoadmapDirect,
    ): { ok: true; roadmap: RoadmapRow; session: SessionRow } | { ok: false; reason: string } {
      const validation = validateRoadmapDag(input.nodes, input.edges);
      if (!validation.ok) return validation;

      return db.transaction((tx) => {
        const now = clock();
        const trimmedGoal = input.goal.trim();
        const session: SessionRow = {
          id: randomUUID(),
          title: input.title ?? trimmedGoal.slice(0, 60),
          titleSetByLearner: false,
          createdAt: now,
          updatedAt: now,
        };
        tx.insert(sessions).values(session).run();

        const placementSummary: RoadmapPlacementSummary = {
          ...input.placementSummary,
          date: now.toISOString(),
        };
        const roadmap: RoadmapRow = {
          id: randomUUID(),
          sessionId: session.id,
          goal: trimmedGoal,
          placementDepth: "skip",
          placementSummary,
          placementCompletedAt: now,
          activeVersion: 1,
          authoredBy: input.authoredBy ?? null,
          createdAt: now,
          updatedAt: now,
        };
        tx.insert(roadmaps).values(roadmap).run();

        tx.insert(roadmapVersions)
          .values({
            id: randomUUID(),
            roadmapId: roadmap.id,
            version: 1,
            source: "external",
            reason: null,
            runId: null,
            createdAt: now,
          })
          .run();

        for (const node of input.nodes) {
          tx.insert(roadmapNodes)
            .values({
              id: randomUUID(),
              roadmapId: roadmap.id,
              version: 1,
              nodeKey: node.nodeKey.trim(),
              title: node.title.trim(),
              goal: node.goal.trim(),
              suggestedKind: node.suggestedKind,
              conceptKeys: normalizeConceptKeys(node.conceptKeys),
              assertion: null,
              createdAt: now,
            })
            .run();
        }

        for (const edge of input.edges) {
          tx.insert(roadmapEdges)
            .values({
              roadmapId: roadmap.id,
              version: 1,
              fromNodeKey: edge.fromNodeKey.trim(),
              toNodeKey: edge.toNodeKey.trim(),
            })
            .run();
        }

        return { ok: true, roadmap, session };
      });
    },

    /** Every roadmap with its session's title, most recently updated first. */
    listRoadmaps(): (RoadmapRow & { title: string })[] {
      return db
        .select({ roadmap: roadmaps, title: sessions.title })
        .from(roadmaps)
        .innerJoin(sessions, eq(sessions.id, roadmaps.sessionId))
        .orderBy(desc(roadmaps.updatedAt), desc(sql`${roadmaps}.rowid`))
        .all()
        .map((row) => ({ ...row.roadmap, title: row.title }));
    },

    /** Whether version 1 of this roadmap came from direct external authoring (ADR-021). */
    isExternalOrigin(roadmapId: string): boolean {
      const first = db
        .select({ source: roadmapVersions.source })
        .from(roadmapVersions)
        .where(and(eq(roadmapVersions.roadmapId, roadmapId), eq(roadmapVersions.version, 1)))
        .get();
      return first?.source === "external";
    },

    findRoadmap(id: string): RoadmapRow | undefined {
      return db.select().from(roadmaps).where(eq(roadmaps.id, id)).get();
    },

    findRoadmapBySession(sessionId: string): RoadmapRow | undefined {
      return db.select().from(roadmaps).where(eq(roadmaps.sessionId, sessionId)).get();
    },

    findNode(nodeId: string): RoadmapNodeRow | undefined {
      return db.select().from(roadmapNodes).where(eq(roadmapNodes.id, nodeId)).get();
    },

    listNodes(roadmapId: string, version: number): RoadmapNodeRow[] {
      if (version <= 0) return [];
      return db
        .select()
        .from(roadmapNodes)
        .where(and(eq(roadmapNodes.roadmapId, roadmapId), eq(roadmapNodes.version, version)))
        .orderBy(asc(sql`${roadmapNodes}.rowid`))
        .all();
    },

    listEdges(roadmapId: string, version: number): RoadmapEdgeRow[] {
      if (version <= 0) return [];
      return db
        .select()
        .from(roadmapEdges)
        .where(and(eq(roadmapEdges.roadmapId, roadmapId), eq(roadmapEdges.version, version)))
        .orderBy(asc(sql`${roadmapEdges}.rowid`))
        .all();
    },

    /**
     * The last message of a roadmap's placement interview: the stored reply of the run that created
     * version 1, or the last message stored before version 1 was written. Null while interviewing.
     */
    interviewMessageId(roadmapId: string): string | null {
      const version = db
        .select({ runId: roadmapVersions.runId, createdAt: roadmapVersions.createdAt, sessionId: roadmaps.sessionId })
        .from(roadmapVersions)
        .innerJoin(roadmaps, eq(roadmaps.id, roadmapVersions.roadmapId))
        .where(and(eq(roadmapVersions.roadmapId, roadmapId), eq(roadmapVersions.version, 1)))
        .get();
      if (!version) return null;
      const reply = version.runId
        ? db.select({ id: runs.assistantMessageId }).from(runs).where(eq(runs.id, version.runId)).get()?.id
        : undefined;
      if (reply) return reply;
      const before = db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.sessionId, version.sessionId), sql`${messages.createdAt} <= ${version.createdAt.getTime()}`))
        .orderBy(desc(messages.seq))
        .get();
      return before?.id ?? null;
    },

    /**
     * Persists version 1 of a roadmap at the end of its placement interview, stamping the placement summary
     * with the server timestamp and validating the DAG atomically before writing.
     */
    createFirstVersion(
      roadmapId: string,
      runId: string | null,
      input: CreateRoadmapInput,
    ): { ok: true; version: number; nodes: RoadmapNodeRow[]; edges: RoadmapEdgeRow[] } | { ok: false; reason: string } {
      const validation = validateRoadmapDag(input.nodes, input.edges);
      if (!validation.ok) return validation;

      return db.transaction((tx) => {
        const roadmap = tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).get();
        if (!roadmap) return { ok: false, reason: "Roadmap not found." };
        if (roadmap.activeVersion !== 0) return { ok: false, reason: "This roadmap has already been created." };

        const now = clock();
        const placementSummary: RoadmapPlacementSummary = {
          ...input.placementSummary,
          date: now.toISOString(),
        };

        tx.insert(roadmapVersions)
          .values({
            id: randomUUID(),
            roadmapId,
            version: 1,
            source: "interview",
            reason: null,
            runId,
            createdAt: now,
          })
          .run();

        const createdNodes: RoadmapNodeRow[] = input.nodes.map((node) => ({
          id: randomUUID(),
          roadmapId,
          version: 1,
          nodeKey: node.nodeKey.trim(),
          title: node.title.trim(),
          goal: node.goal.trim(),
          suggestedKind: node.suggestedKind,
          conceptKeys: normalizeConceptKeys(node.conceptKeys),
          assertion: null,
          createdAt: now,
        }));
        for (const row of createdNodes) {
          tx.insert(roadmapNodes).values(row).run();
        }

        const createdEdges: RoadmapEdgeRow[] = input.edges.map((edge) => ({
          roadmapId,
          version: 1,
          fromNodeKey: edge.fromNodeKey.trim(),
          toNodeKey: edge.toNodeKey.trim(),
        }));
        for (const edge of createdEdges) {
          tx.insert(roadmapEdges).values(edge).run();
        }

        tx.update(roadmaps)
          .set({
            activeVersion: 1,
            placementSummary,
            placementCompletedAt: now,
            updatedAt: now,
          })
          .where(eq(roadmaps.id, roadmapId))
          .run();

        if (input.title) {
          tx.update(sessions)
            .set({ title: input.title })
            .where(and(eq(sessions.id, roadmap.sessionId), eq(sessions.titleSetByLearner, false)))
            .run();
        }

        return { ok: true, version: 1, nodes: createdNodes, edges: createdEdges };
      });
    },

    /**
     * Updates a node in the roadmap's active version: sets/clears a learner assertion (`skipped` | `known` | null)
     * and/or links/unlinks an existing course to/from an unclaimed node.
     */
    updateNode(
      roadmapId: string,
      nodeId: string,
      patch: { assertion?: RoadmapAssertion; courseId?: string | null },
    ): { ok: true; node: RoadmapNodeRow } | { ok: false; error: UpdateRoadmapNodeError } {
      return db.transaction((tx) => {
        const roadmap = tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).get();
        if (!roadmap) return { ok: false, error: { kind: "not_found", message: "Roadmap not found" } };

        const node = tx
          .select()
          .from(roadmapNodes)
          .where(and(eq(roadmapNodes.id, nodeId), eq(roadmapNodes.roadmapId, roadmapId)))
          .get();
        if (!node) return { ok: false, error: { kind: "not_found", message: "Roadmap node not found" } };
        if (node.version !== roadmap.activeVersion) {
          return { ok: false, error: { kind: "conflict", message: "Only nodes in the active roadmap version can be updated" } };
        }

        const now = clock();
        if (patch.courseId !== undefined) {
          if (patch.courseId === null) {
            tx.update(courses).set({ roadmapNodeId: null }).where(eq(courses.roadmapNodeId, node.id)).run();
          } else {
            const targetCourse = tx.select().from(courses).where(eq(courses.id, patch.courseId)).get();
            if (!targetCourse) {
              return { ok: false, error: { kind: "not_found", message: "Course not found" } };
            }
            if (targetCourse.roadmapNodeId !== null && targetCourse.roadmapNodeId !== node.id) {
              return { ok: false, error: { kind: "conflict", message: "This course is already linked to another roadmap node" } };
            }
            const existingClaim = tx
              .select({ id: courses.id })
              .from(courses)
              .where(eq(courses.roadmapNodeId, node.id))
              .get();
            if (existingClaim && existingClaim.id !== targetCourse.id) {
              return { ok: false, error: { kind: "conflict", message: "This roadmap node is already linked to a course" } };
            }
            if (targetCourse.roadmapNodeId !== node.id) {
              tx.update(courses).set({ roadmapNodeId: node.id }).where(eq(courses.id, targetCourse.id)).run();
            }
          }
        }

        let updatedNode = node;
        if (patch.assertion !== undefined) {
          updatedNode = tx
            .update(roadmapNodes)
            .set({ assertion: patch.assertion })
            .where(eq(roadmapNodes.id, node.id))
            .returning()
            .get();

          // Sync learner-basis `known` memory (ADR-014, ADR-019) without touching the concept graph.
          const nodeMemoryFilter = and(
            eq(memories.roadmapNodeId, node.id),
            eq(memories.basis, "learner"),
            eq(memories.kind, "known"),
          );
          if (patch.assertion === "known") {
            const existing = tx
              .select({ id: memories.id })
              .from(memories)
              .where(and(nodeMemoryFilter, eq(memories.status, "active")))
              .all();
            if (existing.length === 0) {
              const keys = updatedNode.conceptKeys;
              if (keys.length > 0) {
                for (const key of keys) {
                  tx.insert(memories)
                    .values({
                      id: randomUUID(),
                      kind: "known",
                      text: `Marked "${updatedNode.title}" as known on roadmap (${key}).`.slice(0, 300),
                      concept: key.slice(0, 80),
                      basis: "learner",
                      attemptId: null,
                      sessionId: roadmap.sessionId,
                      runId: null,
                      status: "active",
                      replacesId: null,
                      noteId: null,
                      roadmapNodeId: node.id,
                      createdAt: now,
                      editedAt: null,
                    })
                    .run();
                }
              } else if (updatedNode.goal.trim().length > 0) {
                tx.insert(memories)
                  .values({
                    id: randomUUID(),
                    kind: "known",
                    text: `Marked "${updatedNode.title}" as known on roadmap: ${updatedNode.goal.trim()}`.slice(0, 300),
                    concept: null,
                    basis: "learner",
                    attemptId: null,
                    sessionId: roadmap.sessionId,
                    runId: null,
                    status: "active",
                    replacesId: null,
                    noteId: null,
                    roadmapNodeId: node.id,
                    createdAt: now,
                    editedAt: null,
                  })
                  .run();
              }
            }
          } else {
            tx.delete(memories).where(nodeMemoryFilter).run();
          }
        }

        tx.update(roadmaps).set({ updatedAt: now }).where(eq(roadmaps.id, roadmapId)).run();
        return { ok: true, node: updatedNode };
      });
    },

    /**
     * Writes a tutor Change as the roadmap's next version (ADR-019, Phase 4). The DAG is validated as at creation,
     * and started nodes (those with a linked course) are frozen: they must be kept with the same title, goal, kind,
     * concepts and prerequisites. Nodes that keep their `nodeKey` keep their learner assertion, and their linked
     * course and `known` memories move to the new version's row, so nothing the learner did is lost.
     */
    changeRoadmap(roadmapId: string, change: UpdateRoadmapInput & { runId: string | null }): ChangeRoadmapResult {
      const nodes: NodeShape[] = change.nodes.map((n) => ({
        nodeKey: n.nodeKey.trim(),
        title: n.title.trim(),
        goal: n.goal.trim(),
        suggestedKind: n.suggestedKind,
        conceptKeys: normalizeConceptKeys(n.conceptKeys),
      }));
      const edges = change.edges.map((e) => ({ fromNodeKey: e.fromNodeKey.trim(), toNodeKey: e.toNodeKey.trim() }));
      const validation = validateRoadmapDag(nodes, edges);
      if (!validation.ok) return validation;

      return db.transaction((tx) => {
        const roadmap = tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).get();
        if (!roadmap) return { ok: false, reason: "Roadmap not found." };
        if (roadmap.activeVersion === 0) return { ok: false, reason: "The roadmap hasn't been created yet: use create_roadmap." };

        const current = store.listNodes(roadmapId, roadmap.activeVersion);
        const currentEdges = store.listEdges(roadmapId, roadmap.activeVersion);
        const linked = store.findLinkedCourses(current.map((n) => n.id));
        const newByKey = new Map(nodes.map((n) => [n.nodeKey, n]));
        const currentIncoming = incoming(currentEdges);
        const newIncoming = incoming(edges);
        for (const node of current) {
          const course = linked.get(node.id);
          if (!course) continue;
          const kept = newByKey.get(node.nodeKey);
          if (!kept) {
            return { ok: false, reason: `"${node.title}" (${node.nodeKey}) has started (course "${course.title}"), so it can't be removed. Keep it exactly as it is.` };
          }
          const differs = nodeDifference(node, kept, currentIncoming, newIncoming);
          if (differs) {
            return {
              ok: false,
              reason: `"${node.title}" (${node.nodeKey}) has started (course "${course.title}"), so its ${differs} can't change. Only nodes with status not_started can change; pass this one exactly as it is in <roadmap_nodes>, with the same prerequisites.`,
            };
          }
        }

        const diff = diffRoadmapVersions({ nodes: current, edges: currentEdges }, { nodes, edges });
        const reordered = !sameList(current.map((n) => n.nodeKey), nodes.map((n) => n.nodeKey));
        if (diff.changedNodeKeys.length === 0 && diff.removedTitles.length === 0 && !reordered) {
          return { ok: false, reason: "That is the roadmap as it already is: nothing changed." };
        }

        const currentByKey = new Map(current.map((n) => [n.nodeKey, n]));
        const now = clock();
        const version = writeVersion(tx, roadmapId, { source: "tutor", reason: change.reason.trim(), runId: change.runId, now }, nodes, edges, (key) => {
          const origin = currentByKey.get(key);
          return origin ? { originId: origin.id, assertion: origin.assertion } : undefined;
        });
        // A refresh re-dates the placement with what the learner said has changed, so it's no longer stale.
        if (change.placementSummary) {
          const placementSummary: RoadmapPlacementSummary = { ...change.placementSummary, date: now.toISOString() };
          tx.update(roadmaps).set({ placementSummary, placementCompletedAt: now }).where(eq(roadmaps.id, roadmapId)).run();
        }
        return { ok: true, version, ...diff };
      });
    },

    /**
     * The change that made the roadmap's active version, or null for version 1 (ADR-019, Phase 4). A tutor change
     * can be undone while none of the nodes it added or changed has a linked course.
     */
    latestChange(roadmapId: string, activeVersion: number): RoadmapChangeView | null {
      if (activeVersion <= 1) return null;
      const row = db
        .select()
        .from(roadmapVersions)
        .where(and(eq(roadmapVersions.roadmapId, roadmapId), eq(roadmapVersions.version, activeVersion)))
        .get();
      if (!row) return null;
      const after = store.listNodes(roadmapId, activeVersion);
      const diff = diffRoadmapVersions(
        { nodes: store.listNodes(roadmapId, activeVersion - 1), edges: store.listEdges(roadmapId, activeVersion - 1) },
        { nodes: after, edges: store.listEdges(roadmapId, activeVersion) },
      );
      const changed = new Set(diff.changedNodeKeys);
      const linked = store.findLinkedCourses(after.filter((n) => changed.has(n.nodeKey)).map((n) => n.id));
      return {
        version: activeVersion,
        source: row.source,
        reason: row.reason,
        ...diff,
        canUndo: row.source === "tutor" && linked.size === 0,
        createdAt: row.createdAt.toISOString(),
      };
    },

    /**
     * Undoes the roadmap's latest tutor change by writing a new version with the nodes and edges as they were.
     * Refused unless `version` is still the active version, it was a tutor change, and none of the nodes it added or
     * changed has been started since. Assertions, linked courses and `known` memories carry over by node key; a node
     * the change removed comes back with the assertion and memories it had.
     */
    undoChange(roadmapId: string, version: number): { ok: true; version: number } | { ok: false; reason: string } {
      return db.transaction((tx) => {
        const roadmap = tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).get();
        if (!roadmap) return { ok: false, reason: "Roadmap not found." };
        if (roadmap.activeVersion !== version) return { ok: false, reason: "Only the latest change can be undone." };
        const change = store.latestChange(roadmapId, version);
        if (!change || change.source !== "tutor") return { ok: false, reason: "Only a change the tutor made can be undone." };
        if (!change.canUndo) return { ok: false, reason: "A step this change added or changed has been started since, so it can't be undone." };

        const current = store.listNodes(roadmapId, version);
        const before = store.listNodes(roadmapId, version - 1);
        const beforeEdges = store.listEdges(roadmapId, version - 1);
        const currentByKey = new Map(current.map((n) => [n.nodeKey, n]));
        const beforeByKey = new Map(before.map((n) => [n.nodeKey, n]));
        const restored = writeVersion(tx, roadmapId, { source: "undo", reason: `Undid: ${change.reason ?? `version ${version}`}`.slice(0, 400), runId: null, now: clock() }, before, beforeEdges, (key) => {
          const origin = currentByKey.get(key) ?? beforeByKey.get(key);
          return origin ? { originId: origin.id, assertion: origin.assertion } : undefined;
        });
        return { ok: true, version: restored };
      });
    },

    /** Linked courses (with their session titles) indexed by roadmap node id. */
    findLinkedCourses(nodeIds: string[]): Map<string, CourseRow & { title: string }> {
      const map = new Map<string, CourseRow & { title: string }>();
      if (nodeIds.length === 0) return map;
      const rows = db
        .select({ course: courses, title: sessions.title })
        .from(courses)
        .innerJoin(sessions, eq(sessions.id, courses.sessionId))
        .where(inArray(courses.roadmapNodeId, nodeIds))
        .all();
      for (const row of rows) {
        if (row.course.roadmapNodeId) {
          map.set(row.course.roadmapNodeId, { ...row.course, title: row.title });
        }
      }
      return map;
    },

    /**
     * Deletes a roadmap and its versions/nodes/edges via cascade. Any linked courses are detached
     * (`courses.roadmap_node_id` becomes NULL via `ON DELETE SET NULL`) and are never deleted.
     */
    deleteRoadmap(roadmapId: string): boolean {
      return db.delete(roadmaps).where(eq(roadmaps.id, roadmapId)).run().changes > 0;
    },
  };
  return store;
}

export type RoadmapStore = ReturnType<typeof createRoadmapStore>;
