import { z } from "zod";
import { CourseSummaryView } from "./course.js";
import { MasteryRecord } from "./knowledge.js";
import { MemoryView } from "./memory.js";
import { DueReviewQueue } from "./review.js";
import { RoadmapSummaryView } from "./roadmap.js";

/**
 * Compact snapshot of what Mivra knows about the learner for CLI / external agents (ADR-021).
 * Derived mastery and due reviews stay separate from inferred memories; held memories stay redacted.
 */
export const LearnerStateView = z
  .object({
    mastery: MasteryRecord,
    memories: z.array(MemoryView),
    courses: z.array(CourseSummaryView),
    roadmaps: z.array(RoadmapSummaryView),
    dueReviews: DueReviewQueue,
  })
  .strict();
export type LearnerStateView = z.infer<typeof LearnerStateView>;
