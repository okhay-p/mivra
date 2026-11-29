import { z } from "zod";

/**
 * Phase 2A spaced review. Which concepts are due is derived from graded attempts on every request, never stored
 * (ADR-009), and never from the learner rating themselves.
 *
 * `missed`: the latest scored answer (the grader's, or a milestone review's) was wrong. `unsure`: the latest answer was
 * a placement "Not sure". `retention`: the latest answers were right, and the interval their streak earned has passed.
 */
export const DueReason = z.enum(["missed", "unsure", "retention"]);
export type DueReason = z.infer<typeof DueReason>;

/** Most concepts one review session covers. */
export const MAX_REVIEW_CONCEPTS = 5;

export const DueReviewItem = z
  .object({
    concept: z.string(),
    reason: DueReason,
    /** When the concept was last answered on. */
    lastAttemptAt: z.string().datetime(),
    /** Right scored answers in a row, newest first; 0 after a miss or a "Not sure". */
    streak: z.number().int().nonnegative(),
    /** Days the streak earned before the next check: 0 for a miss or a "Not sure". */
    intervalDays: z.number().int().nonnegative(),
    /** When it fell due: the last attempt plus the interval. */
    dueAt: z.string().datetime(),
    /** Whole days since it fell due. */
    overdueDays: z.number().int().nonnegative(),
    /** The course the concept was last practised in, if it was practised in one. */
    course: z.object({ id: z.string(), title: z.string() }).strict().nullable(),
  })
  .strict();
export type DueReviewItem = z.infer<typeof DueReviewItem>;

/** Most prerequisite recommendations the due queue carries. */
export const MAX_PREREQUISITE_RECOMMENDATIONS = 5;

/**
 * Phase 3C "what next": the learner is weak on `concept` (a focus area: their latest scored answer was wrong, or most
 * were), and the concept graph says `prerequisite` comes before it, while the learner is also weak or unsure on that
 * prerequisite, or has never answered on it. Drilling the prerequisite first is the suggestion. Derived from graded
 * attempts and the concept graph on every request, never stored (ADR-009).
 */
export const PrerequisiteStatus = z.enum(["focus", "unsure", "not_started"]);
export type PrerequisiteStatus = z.infer<typeof PrerequisiteStatus>;

export const PrerequisiteRecommendation = z
  .object({
    /** The concept the learner is weak on. */
    concept: z.string(),
    /** The concept the graph says comes before it. */
    prerequisite: z.string(),
    prerequisiteStatus: PrerequisiteStatus,
  })
  .strict();
export type PrerequisiteRecommendation = z.infer<typeof PrerequisiteRecommendation>;

/** What is due now: missed concepts first, then "Not sure" ones, then retention checks, most overdue first within each. */
export const DueReviewQueue = z
  .object({
    /** The first of the due items, up to a cap. */
    items: z.array(DueReviewItem),
    /** How many concepts are due in all. */
    total: z.number().int().nonnegative(),
    /** When the queue was worked out. */
    asOf: z.string().datetime(),
    /** True when the learner has more graded attempts than the queue's lookback window. */
    truncated: z.boolean().optional(),
    /** Weak prerequisites to drill before the concepts that depend on them, if the concept graph shows any. */
    recommendations: z.array(PrerequisiteRecommendation).max(MAX_PREREQUISITE_RECOMMENDATIONS).optional(),
  })
  .strict();
export type DueReviewQueue = z.infer<typeof DueReviewQueue>;

/** Starts a review session. Without concepts, the first due ones are reviewed. Concepts that aren't due are left out. */
export const StartReview = z
  .object({
    concepts: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_REVIEW_CONCEPTS).optional(),
  })
  .strict();
export type StartReview = z.infer<typeof StartReview>;

/** Starts a focused drill on one recommendation: the prerequisite first, then the concept that depends on it. */
export const StartDrill = z
  .object({
    prerequisite: z.string().trim().min(1).max(200),
    concept: z.string().trim().min(1).max(200),
  })
  .strict();
export type StartDrill = z.infer<typeof StartDrill>;
