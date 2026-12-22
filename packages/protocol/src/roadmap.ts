import { z } from "zod";
import { CourseKind, CourseSummaryView, MAX_GOAL_CHARS, COURSE_TITLE_MAX } from "./course.js";
import { MasterySummary } from "./knowledge.js";
import { ExternalSource } from "./memory.js";

/**
 * Roadmaps (ADR-019): a session-backed, validated branching DAG of 4-15 course-sized nodes above courses.
 * Roadmaps are never a CourseKind; courses remain independent and link optionally via `courses.roadmap_node_id`.
 */

export const ROADMAP_MIN_NODES = 4;
export const ROADMAP_MAX_NODES = 15;
/** Maximum directed edges in a 15-node DAG is 15 * 14 / 2 = 105. */
export const ROADMAP_MAX_EDGES = (ROADMAP_MAX_NODES * (ROADMAP_MAX_NODES - 1)) / 2;
export const MAX_ROADMAP_GOAL_CHARS = MAX_GOAL_CHARS;
export const ROADMAP_TITLE_MAX = COURSE_TITLE_MAX;

const ConceptName = z.string().trim().min(1).max(80);

/** Domain-level placement depth for a roadmap interview. */
export const ROADMAP_PLACEMENT_DEPTHS = ["quick", "thorough", "skip"] as const;
export const RoadmapPlacementDepth = z.enum(ROADMAP_PLACEMENT_DEPTHS);
export type RoadmapPlacementDepth = z.infer<typeof RoadmapPlacementDepth>;

export const RoadmapGoal = z.string().trim().min(1).max(MAX_ROADMAP_GOAL_CHARS);

/** Body of POST /roadmaps. */
export const StartRoadmap = z
  .object({
    goal: RoadmapGoal,
    placementDepth: RoadmapPlacementDepth.optional(),
  })
  .strict();
export type StartRoadmap = z.infer<typeof StartRoadmap>;

/** Learner assertion persisted on a roadmap node. `known` is a learner claim ranked below graded evidence (ADR-014, ADR-019). */
export const ROADMAP_ASSERTIONS = ["skipped", "known"] as const;
export const RoadmapAssertionValue = z.enum(ROADMAP_ASSERTIONS);
export type RoadmapAssertionValue = z.infer<typeof RoadmapAssertionValue>;
export const RoadmapAssertion = RoadmapAssertionValue.nullable();
export type RoadmapAssertion = z.infer<typeof RoadmapAssertion>;

/** Node progress derived from the linked course, never stored (ADR-009, ADR-019). */
export const ROADMAP_DERIVED_STATUSES = ["not_started", "in_progress", "done"] as const;
export const RoadmapDerivedStatus = z.enum(ROADMAP_DERIVED_STATUSES);
export type RoadmapDerivedStatus = z.infer<typeof RoadmapDerivedStatus>;

export const RoadmapStatus = z.enum(["interviewing", "active"]);
export type RoadmapStatus = z.infer<typeof RoadmapStatus>;

/** Structured summary captured by the model at the end of the roadmap's placement interview; the server stamps `date`. */
export const RoadmapPlacementSummaryInput = z
  .object({
    background: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .describe("Brief summary of the learner's current background and demonstrated knowledge from the interview and record."),
    targetDepth: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe('How deep the learner wants to go, e.g. "working proficiency in systems fundamentals" or "practical mastery".'),
    preferredLanguage: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .nullable()
      .describe('Preferred programming language for code or project courses (e.g. "C", "Rust", "Python"), or null if none or not applicable.'),
    notes: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .optional()
      .describe("Optional constraints, focus areas, or goals the learner mentioned."),
  })
  .strict();
export type RoadmapPlacementSummaryInput = z.infer<typeof RoadmapPlacementSummaryInput>;

/** Dated, structured placement summary persisted on the roadmap (ADR-019). */
export const RoadmapPlacementSummary = RoadmapPlacementSummaryInput.extend({
  date: z.string().datetime(),
}).strict();
export type RoadmapPlacementSummary = z.infer<typeof RoadmapPlacementSummary>;

/** Stable slug key identifying a node within a roadmap version, referenced by edges. */
export const RoadmapNodeKey = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "Node keys must start with a lowercase letter or digit and use only a-z, 0-9, '-' or '_'.")
  .describe('Short unique slug key for this node, e.g. "processes-scheduling" (lowercase letters, digits, hyphens, underscores).');

/** Advisory prerequisite edge: `fromNodeKey` is recommended before `toNodeKey`. */
export const RoadmapEdge = z
  .object({
    fromNodeKey: RoadmapNodeKey.describe("Slug key of the recommended prerequisite node."),
    toNodeKey: RoadmapNodeKey.describe("Slug key of the node that builds on `fromNodeKey`."),
  })
  .strict();
export type RoadmapEdge = z.infer<typeof RoadmapEdge>;

/** One course-sized node proposed by the model in `create_roadmap`. */
export const RoadmapNodeInput = z
  .object({
    nodeKey: RoadmapNodeKey,
    title: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe('Short course-sized title, e.g. "Processes & scheduling" or "Build a toy shell" (never an entire discipline like "Operating Systems").'),
    goal: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ROADMAP_GOAL_CHARS)
      .describe("Focused single-course learning goal for this node."),
    suggestedKind: CourseKind.describe("lessons = conceptual course with lessons and checks; project = hands-on build in the learner's own repository."),
    conceptKeys: z
      .array(ConceptName)
      .max(12)
      .describe("Optional seed concept names this node covers, reusing names from <learner_concepts> when they fit. Never writes to the concept graph."),
  })
  .strict();
export type RoadmapNodeInput = z.infer<typeof RoadmapNodeInput>;

/** Input of the `create_roadmap` tool. Every required field has no default, so `{}` is rejected (ADR-006). */
export const CreateRoadmapInput = z
  .object({
    // Bad titles parse as missing rather than failing roadmap creation, mirroring SyllabusInput (#58).
    title: z
      .string()
      .trim()
      .min(1)
      .max(ROADMAP_TITLE_MAX)
      .optional()
      .catch(undefined)
      .describe('A short name for the roadmap, 2-5 words, shown in the sidebar, e.g. "Systems Programming Roadmap".'),
    placementSummary: RoadmapPlacementSummaryInput.describe("Structured summary of the learner's background, target depth, and preferred language from this interview."),
    nodes: z
      .array(RoadmapNodeInput)
      .min(ROADMAP_MIN_NODES)
      .max(ROADMAP_MAX_NODES)
      .describe("4-15 course-sized nodes (mixing conceptual lessons and hands-on projects where appropriate)."),
    edges: z
      .array(RoadmapEdge)
      .max(ROADMAP_MAX_EDGES)
      .describe("Directed advisory prerequisite edges (fromNodeKey -> toNodeKey). Must form an acyclic DAG with no self-loops and valid endpoints."),
  })
  .strict();
export type CreateRoadmapInput = z.infer<typeof CreateRoadmapInput>;

/** Longest reason the tutor gives for a roadmap change, shown to the learner beside Undo. */
export const ROADMAP_CHANGE_REASON_MAX = 300;

/**
 * Input of the `update_roadmap` tool (ADR-019, Phase 4): the roadmap's whole next version. Nodes that keep their
 * `nodeKey` keep their learner assertion and linked course; started nodes (with a linked course) must be passed
 * unchanged, with the same prerequisites. Every required field has no default, so `{}` is rejected (ADR-006).
 */
export const UpdateRoadmapInput = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1)
      .max(ROADMAP_CHANGE_REASON_MAX)
      .describe(`One sentence the learner sees beside Undo, e.g. "Split 'Memory & OS' into 'Virtual memory' and 'Processes & scheduling'".`),
    nodes: z
      .array(RoadmapNodeInput)
      .min(ROADMAP_MIN_NODES)
      .max(ROADMAP_MAX_NODES)
      .describe("Every node of the new version (4-15), in order. Keep each existing node's nodeKey; give new nodes new keys. Started nodes must be passed exactly as they are."),
    edges: z
      .array(RoadmapEdge)
      .max(ROADMAP_MAX_EDGES)
      .describe("Every prerequisite edge of the new version (fromNodeKey -> toNodeKey), forming an acyclic DAG. A started node's prerequisites can't change."),
    placementSummary: RoadmapPlacementSummaryInput.optional().describe(
      "Only when refreshing a stale roadmap with what the learner told you has changed: the updated placement summary, which is re-dated. Omit for ordinary edits.",
    ),
  })
  .strict();
export type UpdateRoadmapInput = z.infer<typeof UpdateRoadmapInput>;

/** Body of POST /roadmaps/direct: creates an active roadmap directly from a validated DAG (ADR-021). */
export const CreateRoadmapDirect = z
  .object({
    goal: RoadmapGoal,
    title: z
      .string()
      .trim()
      .min(1)
      .max(ROADMAP_TITLE_MAX)
      .optional()
      .describe('A short name for the roadmap, 2-5 words, shown in the sidebar, e.g. "Systems Programming Roadmap".'),
    placementSummary: RoadmapPlacementSummaryInput.describe(
      "Structured summary of the learner's background, target depth, and preferred language.",
    ),
    nodes: CreateRoadmapInput.shape.nodes,
    edges: CreateRoadmapInput.shape.edges,
    authoredBy: ExternalSource.optional().describe('Optional provenance label shown in Mivra, e.g. "hermes" or "cli".'),
  })
  .strict();
export type CreateRoadmapDirect = z.infer<typeof CreateRoadmapDirect>;

/** Body of POST /roadmaps/:id/undo: the version being undone, which must still be the active one. */
export const UndoRoadmapChange = z.object({ version: z.number().int().positive() }).strict();
export type UndoRoadmapChange = z.infer<typeof UndoRoadmapChange>;

export const RoadmapVersionSource = z.enum(["interview", "tutor", "undo", "external"]);
export type RoadmapVersionSource = z.infer<typeof RoadmapVersionSource>;

/** The latest change to a roadmap, for highlighting and Undo (ADR-019 Phase 4, mirroring ADR-011's syllabus change). */
export const RoadmapChangeView = z
  .object({
    version: z.number().int().positive(),
    source: RoadmapVersionSource,
    reason: z.string().nullable(),
    /** Nodes added in this version, or whose title, goal, kind, concepts or prerequisites changed. */
    changedNodeKeys: z.array(z.string()),
    /** Titles of nodes this version removed. */
    removedTitles: z.array(z.string()),
    /** A tutor change can be undone while none of the nodes it added or changed has been started. */
    canUndo: z.boolean(),
    createdAt: z.string().datetime(),
  })
  .strict();
export type RoadmapChangeView = z.infer<typeof RoadmapChangeView>;

/** Body of PATCH /roadmaps/:id/nodes/:nodeId. */
export const PatchRoadmapNode = z
  .object({
    /** Set a learner assertion ("skipped" | "known") or clear it (null). Omit to leave unchanged. */
    assertion: RoadmapAssertion.optional(),
    /** Link an existing course by id to this unclaimed node, or unlink the currently linked course (null). Omit to leave unchanged. */
    courseId: z.string().trim().min(1).nullable().optional(),
  })
  .strict()
  .refine((v) => v.assertion !== undefined || v.courseId !== undefined, {
    message: "Provide at least one field to update: assertion or courseId.",
  });
export type PatchRoadmapNode = z.infer<typeof PatchRoadmapNode>;

export const RoadmapNodeView = z
  .object({
    id: z.string(),
    nodeKey: z.string(),
    title: z.string(),
    goal: z.string(),
    suggestedKind: CourseKind,
    conceptKeys: z.array(z.string()),
    /** Derived mastery summary for each seed conceptKey that has graded evidence (ADR-009, ADR-019). */
    conceptState: z.record(z.string(), MasterySummary),
    assertion: RoadmapAssertion,
    status: RoadmapDerivedStatus,
    course: CourseSummaryView.nullable(),
  })
  .strict();
export type RoadmapNodeView = z.infer<typeof RoadmapNodeView>;

export const RoadmapView = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    title: z.string(),
    goal: z.string(),
    status: RoadmapStatus,
    placementDepth: RoadmapPlacementDepth,
    placementSummary: RoadmapPlacementSummary.nullable(),
    placementCompletedAt: z.string().datetime().nullable(),
    activeVersion: z.number().int().nonnegative(),
    /** The tutor's reply that created version 1 of the roadmap, ending the placement interview; null until created. */
    interviewMessageId: z.string().nullable(),
    /** The change that made the active version, when it isn't the interview's first version. */
    change: RoadmapChangeView.nullable(),
    nodes: z.array(RoadmapNodeView),
    edges: z.array(RoadmapEdge),
    /** Set to "external" when version 1 was authored directly via CLI/HTTP rather than an in-app interview (ADR-021). */
    origin: z.enum(["interview", "external"]).optional(),
    /** Optional provenance label when created directly via CLI or an external agent (ADR-021). */
    authoredBy: z.string().nullable().optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type RoadmapView = z.infer<typeof RoadmapView>;

/** Compact roadmap summary for listing roadmaps and learner state snapshots (ADR-021). */
export const RoadmapSummaryView = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    title: z.string(),
    goal: z.string(),
    status: RoadmapStatus,
    nodeCount: z.number().int().nonnegative(),
    nodesDone: z.number().int().nonnegative(),
    nodesInProgress: z.number().int().nonnegative(),
    authoredBy: z.string().nullable().optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type RoadmapSummaryView = z.infer<typeof RoadmapSummaryView>;
