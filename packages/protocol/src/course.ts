import { z } from "zod";
import { ExternalSource } from "./memory.js";

/**
 * Courses (ADR-011): one learning goal, a placement interview, then a syllabus of ordered topics
 * written by the AI. The learner never approves the syllabus; they change it later through the tutor.
 */

export const MAX_GOAL_CHARS = 300;
export const CourseGoal = z.string().trim().min(1).max(MAX_GOAL_CHARS);

/**
 * A course's kind (ADR-016): `lessons` teaches through lessons with checks; `project` builds one project in the
 * learner's own repository, a milestone per syllabus topic, checked there with `mivra check`.
 */
export const COURSE_KINDS = ["lessons", "project"] as const;
export const CourseKind = z.enum(COURSE_KINDS);
export type CourseKind = z.infer<typeof CourseKind>;

/**
 * How much the placement interview asks before the syllabus: `quick` (about 3 questions, the default), `thorough`
 * (up to 8), `skip` (none: a beginner syllabus straight away; a project course still asks about its language), or
 * `inherit` (ADR-019: spawned from a roadmap node, opening with a single-turn confirmation of roadmap assumptions).
 */
export const PLACEMENT_DEPTHS = ["quick", "thorough", "skip", "inherit"] as const;
export const PlacementDepth = z.enum(PLACEMENT_DEPTHS);
export type PlacementDepth = z.infer<typeof PlacementDepth>;

/** Optional preferred programming language for a course (especially project courses spawned from a roadmap, ADR-019). */
export const PreferredLanguage = z.string().trim().min(1).max(80);
export type PreferredLanguage = z.infer<typeof PreferredLanguage>;

/** Body of POST /courses. */
export const StartCourse = z
  .object({
    goal: CourseGoal,
    kind: CourseKind.optional(),
    placementDepth: PlacementDepth.optional(),
    roadmapNodeId: z.string().trim().min(1).optional(),
    preferredLanguage: PreferredLanguage.nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.placementDepth === "inherit" && !input.roadmapNodeId) {
      ctx.addIssue({
        code: "custom",
        path: ["placementDepth"],
        message: 'Placement depth "inherit" requires a roadmapNodeId.',
      });
    }
  });
export type StartCourse = z.infer<typeof StartCourse>;

const ConceptName = z.string().trim().min(1).max(80);

// ---------------------------------------------------------------------------------------------
// placement_question v1: one interview question. Multiple choice, true/false or yes/no, and the
// learner can always answer "Not sure" or skip it. No confidence rating (owner decision on #1).
// ---------------------------------------------------------------------------------------------

export const PlacementQuestionSpec = z
  .object({
    concept: ConceptName.describe('The single concept this question probes, e.g. "chain rule". Reuse the exact name from the learner\'s record when it is there.'),
    question: z.string().trim().min(1).max(1000),
    options: z
      .array(z.object({ text: z.string().trim().min(1).max(300) }).strict())
      .min(2)
      .max(5)
      .describe('2-5 options with distinct text. For true/false or yes/no use two options, e.g. "True" and "False". Never add a "Not sure" option: the UI always offers one.'),
    correctOptionIndex: z.number().int().nonnegative().describe("0-based index of the single correct option."),
    explanation: z.string().trim().min(1).max(600).describe("One or two sentences shown after answering: why the correct option is correct."),
  })
  .strict()
  .superRefine((spec, ctx) => {
    if (spec.correctOptionIndex >= spec.options.length) {
      ctx.addIssue({ code: "custom", path: ["correctOptionIndex"], message: "correctOptionIndex must point at one of the options" });
    }
    const seen = new Map<string, number>();
    spec.options.forEach((option, i) => {
      const key = option.text.normalize("NFC");
      const first = seen.get(key);
      if (first !== undefined) ctx.addIssue({ code: "custom", path: ["options", i, "text"], message: `duplicates option ${first}` });
      else seen.set(key, i);
      if (/^\s*(not sure|i don'?t know|unsure|skip)\W*$/i.test(option.text)) {
        ctx.addIssue({ code: "custom", path: ["options", i, "text"], message: "Leave out Not sure / Skip: the UI always offers them" });
      }
    });
  });
export type PlacementQuestionSpec = z.infer<typeof PlacementQuestionSpec>;

/** What the client sees before answering. */
export const PlacementQuestionPublic = z
  .object({ concept: z.string(), question: z.string(), options: z.array(z.object({ text: z.string() }).strict()) })
  .strict();
export type PlacementQuestionPublic = z.infer<typeof PlacementQuestionPublic>;

export const toPlacementQuestionPublic = (spec: PlacementQuestionSpec): PlacementQuestionPublic => ({
  concept: spec.concept,
  question: spec.question,
  options: spec.options.map((o) => ({ text: o.text })),
});

export const PlacementAnswer = z.union([
  z.object({ optionIndex: z.number().int().nonnegative() }).strict(),
  z.object({ unsure: z.literal(true) }).strict(),
  z.object({ skipped: z.literal(true) }).strict(),
]);
export type PlacementAnswer = z.infer<typeof PlacementAnswer>;

export const PlacementResult = z.enum(["correct", "incorrect", "unsure", "skipped"]);
export type PlacementResult = z.infer<typeof PlacementResult>;

export const PlacementGrade = z
  .object({ result: PlacementResult, correctOptionIndex: z.number().int().nonnegative(), explanation: z.string() })
  .strict();
export type PlacementGrade = z.infer<typeof PlacementGrade>;

/** Deterministic grader. "Not sure" counts as not knowing it; a skip is no evidence either way. */
export function gradePlacementQuestion(spec: PlacementQuestionSpec, answer: PlacementAnswer): PlacementGrade {
  let result: PlacementResult;
  if ("optionIndex" in answer) {
    if (!spec.options[answer.optionIndex]) throw new RangeError(`optionIndex ${answer.optionIndex} is not one of the ${spec.options.length} options`);
    result = answer.optionIndex === spec.correctOptionIndex ? "correct" : "incorrect";
  } else result = "unsure" in answer ? "unsure" : "skipped";
  return { result, correctOptionIndex: spec.correctOptionIndex, explanation: spec.explanation };
}

// ---------------------------------------------------------------------------------------------
// interview_context v1: the interview's one optional free-text question (#75), asked last, so the
// learner can say in their own words what they already know or want to explore. Not graded and
// never evidence: the answer only tailors the syllabus.
// ---------------------------------------------------------------------------------------------

/** Most characters the learner can write in the interview's free-text answer. */
export const MAX_INTERVIEW_CONTEXT_CHARS = 2000;

export const InterviewContextSpec = z
  .object({
    question: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe('The question, e.g. "Anything else you\'d like us to know about what you already understand or what you want to explore?"'),
  })
  .strict();
export type InterviewContextSpec = z.infer<typeof InterviewContextSpec>;

/** The learner's words, or a skip. Blank text counts as a skip. */
export const InterviewContextAnswer = z.union([
  z.object({ text: z.string().trim().max(MAX_INTERVIEW_CONTEXT_CHARS) }).strict(),
  z.object({ skipped: z.literal(true) }).strict(),
]);
export type InterviewContextAnswer = z.infer<typeof InterviewContextAnswer>;

export const InterviewContextGrade = z.object({ result: z.enum(["answered", "skipped"]) }).strict();
export type InterviewContextGrade = z.infer<typeof InterviewContextGrade>;

/** Not a grade so much as a label: whether the learner wrote anything. */
export const gradeInterviewContext = (answer: InterviewContextAnswer): InterviewContextGrade => ({
  result: "text" in answer && answer.text.length > 0 ? "answered" : "skipped",
});

// ---------------------------------------------------------------------------------------------
// Syllabus
// ---------------------------------------------------------------------------------------------

export const KnownSource = z.enum(["memory", "test", "guess"]);
export type KnownSource = z.infer<typeof KnownSource>;

export const SyllabusTopicInput = z
  .object({
    title: z.string().trim().min(1).max(120),
    summary: z.string().trim().min(1).max(400).describe("What the lesson on this topic will cover, in one or two sentences."),
    reason: z.string().trim().min(1).max(300).describe('Why this topic is here for this learner, e.g. "You missed the question on local minima".'),
    requestedByLearner: z.boolean().describe("True if the learner explicitly asked for this topic. Such topics are never removed automatically."),
    concepts: z.array(ConceptName).min(1).max(8).describe("Concept names this topic teaches; reuse names from the learner's record and the placement questions."),
  })
  .strict();

/**
 * Subject icons a course can have, by Lucide name (#58). The tutor picks one when it writes the first
 * syllabus; clients map the name to an icon and fall back to a graduation cap for none or an unknown name.
 */
export const courseIcons = [
  "sigma",
  "calculator",
  "code",
  "terminal",
  "cpu",
  "database",
  "network",
  "shield",
  "flask-conical",
  "atom",
  "dna",
  "leaf",
  "telescope",
  "globe",
  "landmark",
  "book-open",
  "pen-tool",
  "languages",
  "music",
  "palette",
  "camera",
  "brain",
  "users",
  "chart-line",
  "briefcase",
  "scale",
  "stethoscope",
  "heart-pulse",
  "wrench",
  "dumbbell",
] as const;
export const CourseIcon = z.enum(courseIcons);
export type CourseIcon = z.infer<typeof CourseIcon>;

/** Most characters in the title the tutor gives a course. */
export const COURSE_TITLE_MAX = 60;

/** Input of the write_syllabus tool. The server adds ids, version and timestamps. */
export const SyllabusInput = z
  .object({
    // Bad values parse as missing rather than failing the call: a syllabus is worth more than its label (#58).
    title: z
      .string()
      .trim()
      .min(1)
      .max(COURSE_TITLE_MAX)
      .optional()
      .catch(undefined)
      .describe('A short name for the course, 2-5 words, shown in the sidebar, e.g. "Discrete Math: Induction". Name the scope of the whole syllabus, every topic in it, rather than one part of it or the learner\'s request word for word.'),
    icon: CourseIcon.optional()
      .catch(undefined)
      .describe("The subject icon that best fits the course: sigma = maths, calculator = arithmetic or accounting, code/terminal = programming, cpu = hardware, flask-conical = chemistry, atom = physics, dna = biology, leaf = ecology, telescope = astronomy, globe = geography, landmark = history, book-open = literature, pen-tool = writing, languages = languages, palette = art, brain = psychology, users = sociology, chart-line = economics or statistics, briefcase = business, scale = law, stethoscope/heart-pulse = medicine, wrench = engineering, dumbbell = sport."),
    topics: z.array(SyllabusTopicInput).min(1).max(20).describe("The ordered topics, first to learn first. Each topic gets one lesson."),
    known: z
      .array(
        z
          .object({
            concept: ConceptName,
            source: KnownSource.describe("memory = from their record or memories; test = from this placement interview; guess = your inference"),
            note: z.string().trim().min(1).max(200),
          })
          .strict(),
      )
      .max(20)
      .describe("What the learner already knows or doesn't, each labelled with where that comes from. Shown to the learner."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    input.topics.forEach((topic, i) => {
      const key = topic.title.trim().toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["topics", i, "title"], message: "Topic titles must be distinct" });
      seen.add(key);
    });
  });
export type SyllabusInput = z.infer<typeof SyllabusInput>;

export const SyllabusTopic = SyllabusTopicInput.extend({ id: z.string() }).strict();
export type SyllabusTopic = z.infer<typeof SyllabusTopic>;

export const SyllabusView = z
  .object({
    version: z.number().int().positive(),
    source: z.enum(["interview", "tutor", "adaptive", "undo", "external"]),
    reason: z.string().nullable(),
    changedTopicIds: z.array(z.string()),
    /** Whether the learner can undo this version: an automatic change none of whose new topics has started. */
    canUndo: z.boolean(),
    topics: z.array(SyllabusTopic),
    known: SyllabusInput.shape.known,
    createdAt: z.string().datetime(),
  })
  .strict();
export type SyllabusView = z.infer<typeof SyllabusView>;

/** Allowed `known[].source` values for direct syllabi: placement tests don't run for direct courses (ADR-021). */
export const DirectKnownSource = z.enum(["memory", "guess"]);
export type DirectKnownSource = z.infer<typeof DirectKnownSource>;

/** Strict syllabus input for direct external authoring (ADR-021): rejects invalid title/icon instead of silently dropping them, forbids placement-test attribution, and stays OpenAPI-serializable. */
export const DirectSyllabusInput = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(COURSE_TITLE_MAX)
      .optional()
      .describe('A short name for the course, 2-5 words, shown in the sidebar, e.g. "Discrete Math: Induction".'),
    icon: CourseIcon.optional().describe("Optional subject icon (Lucide name from courseIcons)."),
    topics: SyllabusInput.shape.topics.describe(
      "The ordered topics, first to learn first (1-20 for lessons courses; 3-10 milestones when kind is project, per ADR-017). Each topic gets one lesson.",
    ),
    known: z
      .array(
        z
          .object({
            concept: ConceptName,
            source: DirectKnownSource.describe(
              "memory = from their record or memories; guess = your inference. Never attribute to a placement test when creating a course directly.",
            ),
            note: z.string().trim().min(1).max(200),
          })
          .strict(),
      )
      .max(20)
      .describe("What the learner already knows or doesn't, labelled as memory or guess. Shown to the learner."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    input.topics.forEach((topic, i) => {
      const key = topic.title.trim().toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["topics", i, "title"], message: "Topic titles must be distinct" });
      seen.add(key);
    });
  });
export type DirectSyllabusInput = z.infer<typeof DirectSyllabusInput>;

/** Body of POST /courses/direct: creates an active course directly from a validated syllabus (ADR-021). */
export const CreateCourseDirect = z
  .object({
    goal: CourseGoal,
    kind: CourseKind.optional(),
    roadmapNodeId: z.string().trim().min(1).optional(),
    preferredLanguage: PreferredLanguage.nullable().optional(),
    syllabus: DirectSyllabusInput,
    authoredBy: ExternalSource.optional().describe('Optional provenance label shown in Mivra, e.g. "hermes" or "cli".'),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.kind === "project" && (input.syllabus.topics.length < 3 || input.syllabus.topics.length > 10)) {
      ctx.addIssue({
        code: "custom",
        path: ["syllabus", "topics"],
        message: "A project course needs 3 to 10 milestones (ADR-017).",
      });
    }
  });
export type CreateCourseDirect = z.infer<typeof CreateCourseDirect>;

export const CourseStatus = z.enum(["interviewing", "active", "complete"]);
export type CourseStatus = z.infer<typeof CourseStatus>;

/** Reference to the parent roadmap when a course is linked to a roadmap node (ADR-019). */
export const CourseRoadmapRef = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    title: z.string(),
    nodeId: z.string(),
    nodeTitle: z.string(),
  })
  .strict();
export type CourseRoadmapRef = z.infer<typeof CourseRoadmapRef>;

/** The tutor's suggestion to plan an overly broad course goal as a roadmap instead (ADR-019). */
export const RoadmapSuggestion = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe('One sentence the learner sees, e.g. "Systems programming spans several courses: memory, processes, networking and more."'),
  })
  .strict();
export type RoadmapSuggestion = z.infer<typeof RoadmapSuggestion>;

export const CourseView = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    goal: z.string(),
    kind: CourseKind,
    status: CourseStatus,
    syllabus: SyllabusView.nullable(),
    /** The tutor's reply that wrote the first syllabus, which ends the placement interview; null if unknown. */
    interviewMessageId: z.string().nullable(),
    /** Preferred programming language inherited from a roadmap or overridden per node, if any (ADR-019). */
    preferredLanguage: z.string().nullable().optional(),
    /** Parent roadmap details when this course is linked to a roadmap node (ADR-019). */
    roadmap: CourseRoadmapRef.nullable().optional(),
    /** Set when the tutor judged the goal too broad for one course during placement and suggests a roadmap instead (ADR-019). */
    roadmapSuggestion: RoadmapSuggestion.nullable().optional(),
    /** Optional provenance label when created directly via CLI or an external agent (ADR-021). */
    authoredBy: z.string().nullable().optional(),
    createdAt: z.string().datetime(),
  })
  .strict();
export type CourseView = z.infer<typeof CourseView>;

/**
 * A course as the memory panel lists it (issue #135): derived from the course, its syllabus and lessons, never stored
 * as a memory (ADR-009). `title` is the course session's title, which the tutor or the learner set.
 */
export const CourseSummaryView = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    title: z.string(),
    icon: CourseIcon.nullable(),
    kind: CourseKind,
    status: CourseStatus,
    /** Topics in the latest syllabus with a finished lesson; 0 while there is no syllabus. */
    lessonsFinished: z.number().int().nonnegative(),
    topicCount: z.number().int().nonnegative(),
    /** When the course was completed; null unless it is complete. */
    completedAt: z.string().datetime().nullable(),
    /** Optional provenance label when created directly via CLI or an external agent (ADR-021). */
    authoredBy: z.string().nullable().optional(),
  })
  .strict();
export type CourseSummaryView = z.infer<typeof CourseSummaryView>;
