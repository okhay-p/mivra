import { randomUUID } from "node:crypto";
import {
  ROADMAP_MAX_NODES,
  ROADMAP_MIN_NODES,
  type CreateRoadmapInput,
  type RoadmapAssertion,
  type RoadmapDerivedStatus,
  type RoadmapPlacementSummary,
} from "@mivra/protocol";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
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

export type UpdateRoadmapNodeError = { kind: "not_found" | "conflict"; message: string };

/**
 * Persistence for roadmaps, their versions, nodes, and edges (ADR-019).
 * Courses stay independent and link via nullable `courses.roadmap_node_id` (`ON DELETE SET NULL`).
 */
export function createRoadmapStore(db: Db, clock: () => Date = () => new Date()) {
  return {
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
          createdAt: now,
          updatedAt: now,
        };
        tx.insert(roadmaps).values(roadmap).run();
        return { roadmap, session };
      });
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
}

export type RoadmapStore = ReturnType<typeof createRoadmapStore>;
