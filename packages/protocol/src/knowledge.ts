import { z } from "zod";
import { MemoryText } from "./memory.js";

/**
 * Distilling imported notes into the knowledge graph (ADR-014): concepts, edges between them, and memories drawn from
 * notes. The model reads a group of notes and proposes all three through one tool; the server validates every item,
 * since the notes are hostile input (ADR-010).
 */

/** A note in the group being read, by the short reference the prompt gives it (`n1`, `n2`, ...). */
const NoteRef = z.string().regex(/^n\d{1,3}$/);
const ConceptName = z.string().trim().min(1).max(80);

export const MAX_PROPOSED_CONCEPTS = 30;
export const MAX_PROPOSED_EDGES = 40;
export const MAX_PROPOSED_MEMORIES = 30;

export const ConceptEdgeKind = z.enum(["prerequisite", "related"]);
export type ConceptEdgeKind = z.infer<typeof ConceptEdgeKind>;

/**
 * The input of the `link_concepts` tutor tool (ADR-014, issue #140). Every field is required with no defaults,
 * so `{}` is rejected (ADR-006). Source session and timestamps are attached by the server.
 */
export const LinkConceptsInput = z
  .object({
    from: ConceptName.describe(
      "The first concept name. For `prerequisite`, the concept that must be understood before `to`. Reuse an existing concept name from <learner_concepts> or <learner_concept_graph> when one fits.",
    ),
    to: ConceptName.describe(
      "The second concept name. For `prerequisite`, the concept that builds on `from`. Reuse an existing concept name from <learner_concepts> or <learner_concept_graph> when one fits.",
    ),
    kind: ConceptEdgeKind.describe("prerequisite = `from` must be understood before `to`; related = the two concepts are closely linked."),
  })
  .strict();
export type LinkConceptsInput = z.infer<typeof LinkConceptsInput>;

/** The input of the record_from_notes tool. Every list is required, so an empty call is rejected. */
export const RecordFromNotesInput = z
  .object({
    concepts: z
      .array(
        z
          .object({
            name: ConceptName.describe("A name from <existing_concepts> or <vault_tags> when one fits. Otherwise a new name, written as it appears in the notes."),
            notes: z.array(NoteRef).min(1).max(20).describe("The refs of the notes that cover it."),
          })
          .strict(),
      )
      .max(MAX_PROPOSED_CONCEPTS),
    edges: z
      .array(
        z
          .object({
            from: ConceptName,
            to: ConceptName,
            kind: ConceptEdgeKind.describe("prerequisite = from must be understood before to; related = they're closely linked."),
            note: NoteRef.describe("The ref of the note that shows this link."),
          })
          .strict(),
      )
      .max(MAX_PROPOSED_EDGES)
      .describe("Edges between concepts named in this call or in <existing_concepts>."),
    memories: z
      .array(
        z
          .object({
            kind: z.enum(["known", "goal", "misconception"]).describe("known = the notes cover this concept; goal = a goal the notes state; misconception = a wrong belief the notes state."),
            text: MemoryText.describe("One short sentence about the learner."),
            concept: ConceptName.optional().describe("Required for known and misconception: a concept named in this call or in <existing_concepts>."),
            note: NoteRef.describe("The ref of the note it comes from."),
          })
          .strict(),
      )
      .max(MAX_PROPOSED_MEMORIES),
  })
  .strict();
export type RecordFromNotesInput = z.infer<typeof RecordFromNotesInput>;

export const DistillationStatus = z.enum(["idle", "queued", "running", "cancelled", "failed"]);
export type DistillationStatus = z.infer<typeof DistillationStatus>;

/**
 * Where distilling an import's notes stands. `pendingNotes` are notes not yet distilled at their current text; the
 * group counts describe the current or last run in this server process.
 */
export const DistillationView = z
  .object({
    status: DistillationStatus,
    pendingNotes: z.number().int(),
    groups: z.number().int(),
    groupsDone: z.number().int(),
    error: z.string().nullable(),
    /** Concepts and memories drawn from this import's notes so far. */
    concepts: z.number().int(),
    memories: z.number().int(),
    /** New concepts the current or last run left out because the concept graph was full (MAX_CONCEPT_NODES); absent when none. */
    conceptsSkipped: z.number().int().optional(),
  })
  .strict();
export type DistillationView = z.infer<typeof DistillationView>;

/**
 * Every concept drawn from notes and tutoring sessions and the edges between them, each with the notes it came from.
 * `fromSessions` says a tutoring session recorded it, so the learner can delete what the sessions said.
 */
export const ConceptGraph = z
  .object({
    concepts: z.array(z.object({ id: z.string(), name: z.string(), notes: z.array(z.string()), fromSessions: z.boolean().optional() }).strict()),
    edges: z.array(z.object({ from: z.string(), to: z.string(), kind: ConceptEdgeKind, notes: z.array(z.string()), fromSessions: z.boolean().optional() }).strict()),
  })
  .strict();
export type ConceptGraph = z.infer<typeof ConceptGraph>;

/** A concept found by name, for picking one to centre the global concept graph on (issue #140). */
export const ConceptSummary = z.object({ id: z.string(), name: z.string() }).strict();
export type ConceptSummary = z.infer<typeof ConceptSummary>;

/**
 * Where a concept stands in the learner's record (Phase 1A mastery). Derived from graded attempts on every request,
 * never stored (ADR-009). `strength`: enough recent right answers; `focus`: the latest scored answer was wrong, or
 * most were; `practicing`: answered, but not yet enough to call it either way; `unsure`: their latest answer was a
 * placement "Not sure"; `not_started`: a course's syllabus teaches it and they haven't answered on it yet.
 */
export const MasteryStatus = z.enum(["strength", "focus", "practicing", "unsure", "not_started"]);
export type MasteryStatus = z.infer<typeof MasteryStatus>;

/** The tallies behind a concept's status, as the concept graph carries them on a concept node. */
export const MasterySummary = z
  .object({
    status: MasteryStatus,
    /** Every attempt on the concept: graded, model-judged and "Not sure". */
    attempts: z.number().int(),
    /** Right answers by the deterministic grader. */
    correct: z.number().int(),
    /** Wrong answers by the deterministic grader. */
    incorrect: z.number().int(),
    /** Placement "Not sure" answers: not known yet, which isn't a mistake. */
    unsure: z.number().int(),
    /** Project milestone code reviews a model judged (ADR-016): opinions, kept apart from the grader's verdicts. */
    modelJudged: z.number().int(),
    /** How many of those reviews approved the code. */
    modelApproved: z.number().int(),
  })
  .strict();
export type MasterySummary = z.infer<typeof MasterySummary>;

export const ConceptMastery = MasterySummary.extend({
  concept: z.string(),
  /** The newest attempt's result; null when not started. */
  lastResult: z.enum(["correct", "incorrect", "unsure"]).nullable(),
  /** The newest attempt's date (YYYY-MM-DD); null when not started. */
  lastSeen: z.string().nullable(),
  /** In a course's record: the titles of the syllabus topics that teach the concept. */
  topics: z.array(z.string()).optional(),
}).strict();
export type ConceptMastery = z.infer<typeof ConceptMastery>;

/**
 * The learner's mastery record: every concept they have answered on, or (for a course) its syllabus teaches,
 * grouped by status, newest evidence first within each group, with counts of the evidence behind it.
 */
export const MasteryRecord = z
  .object({
    scope: z.enum(["global", "course"]),
    /** The course this record covers; absent on the global record. */
    courseId: z.string().optional(),
    evidence: z
      .object({
        /** Attempts the record was derived from. */
        attempts: z.number().int(),
        /** Of those, answers the deterministic grader marked (right or wrong). */
        graded: z.number().int(),
        /** Of those, model code reviews. */
        modelJudged: z.number().int(),
        /** Of those, placement "Not sure" answers. */
        unsure: z.number().int(),
        /** Attempts in the last RECENT_EVIDENCE_DAYS days. */
        recent: z.number().int(),
        recentDays: z.number().int(),
      })
      .strict(),
    /** The oldest evidence was left out because the history passed the limit the record reads. */
    truncated: z.boolean(),
    strengths: z.array(ConceptMastery),
    focus: z.array(ConceptMastery),
    practicing: z.array(ConceptMastery),
    unsure: z.array(ConceptMastery),
    notStarted: z.array(ConceptMastery),
  })
  .strict();
export type MasteryRecord = z.infer<typeof MasteryRecord>;
