import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  /** The learner renamed it, so automatic titling (a first message, the tutor's course title) leaves it alone. */
  titleSetByLearner: integer("title_set_by_learner", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * One row per AI SDK UIMessage; `parts` holds the message parts as JSON.
 * `seq` is the message's position within its session and defines conversation order.
 */
export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role", { enum: ["system", "user", "assistant"] }).notNull(),
    parts: text("parts", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("messages_session_seq_idx").on(t.sessionId, t.seq)],
);

export const runStatuses = ["running", "completed", "cancelled", "failed"] as const;
export type RunStatus = (typeof runStatuses)[number];

/**
 * One row per model generation. A session has at most one running run at a time,
 * enforced by the partial unique index. Cancelled runs may save display-only partial text.
 */
export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    userMessageId: text("user_message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    /** A unique claim on the quiz reply this automatic run continues. No synthetic user message. */
    continuationOf: text("continuation_of"),
    assistantMessageId: text("assistant_message_id").references(() => messages.id, { onDelete: "set null" }),
    status: text("status", { enum: runStatuses }).notNull(),
    /** The model that ran, as "<provider>:<model-id>" (ADR-012). Null for runs before it was recorded. */
    model: text("model"),
    /** The reasoning effort it ran with; null leaves it to the model's default. */
    effort: text("effort"),
    /**
     * For a custom provider's model (issue #69), a fingerprint of the endpoint it ran against, so private
     * reasoning metadata never replays to a different destination under the same model id. Null otherwise.
     */
    endpoint: text("endpoint"),
    /**
     * The open lesson selected when this run started, if any. `""` means explicitly no lesson open;
     * `null` marks legacy runs recorded before lesson selection was persisted.
     */
    lessonId: text("lesson_id"),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("runs_continuation_once_idx").on(t.continuationOf),
    index("runs_session_idx").on(t.sessionId, t.startedAt),
    uniqueIndex("runs_one_running_per_session_idx")
      .on(t.sessionId)
      .where(sql`${t.status} = 'running'`),
  ],
);

/**
 * A learning artifact produced by an agent tool call (ADR-006). `spec` is the full, validated tool
 * input, including private fields such as a check's answer key; clients only ever see a view of it.
 */
export const artifacts = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    kind: text("kind").notNull(),
    version: integer("version").notNull(),
    spec: text("spec", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("artifacts_session_idx").on(t.sessionId, t.createdAt), uniqueIndex("artifacts_tool_call_idx").on(t.runId, t.toolCallId)],
);

export const attemptJudges = ["grader", "model"] as const;

/**
 * A learner's graded answer to a check artifact. One attempt per artifact (the grade reveals the
 * answer). `concept` and `correct` double as the first progress evidence (ADR-006). A project milestone is
 * checked as often as the learner likes: each `mivra check` replaces its attempt, until its lesson is finished.
 * `judge` says who graded it: the deterministic `grader`, or a `model` reviewing a milestone's code (ADR-016), whose
 * verdict is a second attempt on the same artifact, so it counts as separate evidence.
 */
export const attempts = sqliteTable(
  "attempts",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifact_id")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    answer: text("answer", { mode: "json" }).notNull(),
    grade: text("grade", { mode: "json" }).notNull(),
    correct: integer("correct", { mode: "boolean" }).notNull(),
    concept: text("concept"),
    judge: text("judge", { enum: attemptJudges }).notNull().default("grader"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("attempts_one_per_artifact_idx").on(t.artifactId, t.judge), index("attempts_session_idx").on(t.sessionId, t.createdAt), index("attempts_created_idx").on(t.createdAt)],
);

export const memoryStatuses = ["pending", "active", "superseded"] as const;

/** The model's inferences about the learner (ADR-009). Pending until the reply that wrote them completes. */
export const memories = sqliteTable(
  "memories",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["goal", "preference", "misconception", "known"] }).notNull(),
    text: text("text").notNull(),
    concept: text("concept"),
    basis: text("basis", { enum: ["wrong_answer", "chat", "import", "learner", "external"] }).notNull(),
    /** Optional provenance label for externally authored memories (ADR-021), e.g. "hermes" or "cli". */
    authoredBy: text("authored_by"),
    attemptId: text("attempt_id").references(() => attempts.id, { onDelete: "set null" }),
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "set null" }),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    status: text("status", { enum: memoryStatuses }).notNull(),
    /** The memory this one corrects, kept until this one is deleted. */
    replacesId: text("replaces_id"),
    /** For basis `import`, the imported note it was drawn from (ADR-014): deleting the note deletes the memory. */
    noteId: text("note_id").references(() => notes.id, { onDelete: "cascade" }),
    /** For basis `learner`, the roadmap node whose `known` assertion created it (ADR-019): clearing the assertion removes it; deleting the roadmap detaches it. */
    roadmapNodeId: text("roadmap_node_id").references(() => roadmapNodes.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    editedAt: integer("edited_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("memories_status_idx").on(t.status, t.createdAt),
    index("memories_run_idx").on(t.runId),
    index("memories_note_idx").on(t.noteId),
    index("memories_roadmap_node_idx").on(t.roadmapNodeId),
  ],
);

export const documentKinds = ["pdf", "pptx", "text", "markdown"] as const;

/**
 * A document in the learner's Source Library (ADR-010, ADR-018). Only extracted/cleaned text is kept in
 * `document_chunks`, never the original binary file. Documents outlive individual sessions; attachments
 * to chats and courses live in `session_documents`.
 */
export const documents = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "set null" }),
    messageId: text("message_id").references(() => messages.id, { onDelete: "set null" }),
    filename: text("filename").notNull(),
    kind: text("kind", { enum: documentKinds }).notNull(),
    byteSize: integer("byte_size").notNull(),
    textChars: integer("text_chars").notNull(),
    pageCount: integer("page_count").notNull(),
    pagesWithText: integer("pages_with_text").notNull(),
    status: text("status", { enum: ["ready"] }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("documents_session_idx").on(t.sessionId, t.createdAt)],
);

/**
 * Links a library document to a session (chat or course), with the optional user message whose chip displays it.
 * Deleting a session removes only this link, keeping the document in the Source Library (ADR-018).
 */
export const sessionDocuments = sqliteTable(
  "session_documents",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    messageId: text("message_id").references(() => messages.id, { onDelete: "set null" }),
    attachedAt: integer("attached_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.documentId] }),
    index("session_documents_session_idx").on(t.sessionId, t.attachedAt),
    index("session_documents_document_idx").on(t.documentId),
  ],
);

/**
 * A piece of a document's text; `page` is its page or slide number and `seq` its position in the document.
 * The migration adds the document_chunks_fts FTS5 table, which triggers keep in sync with this one and
 * which relies on `id` being a stable rowid. Drizzle doesn't model it, so SessionStore queries it in SQL.
 */
export const documentChunks = sqliteTable(
  "document_chunks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    page: integer("page").notNull(),
    seq: integer("seq").notNull(),
    text: text("text").notNull(),
  },
  (t) => [uniqueIndex("document_chunks_document_seq_idx").on(t.documentId, t.seq)],
);

export const courseStatuses = ["interviewing", "active", "complete"] as const;
export const placementDepths = ["quick", "thorough", "skip", "inherit"] as const;
/** A course of lessons, or a project course whose topics are milestones checked in the learner's repository (ADR-016). */
export const courseKinds = ["lessons", "project"] as const;
export const roadmapPlacementDepths = ["quick", "thorough", "skip"] as const;
export const roadmapAssertions = ["skipped", "known"] as const;
export const roadmapVersionSources = ["interview", "tutor", "undo", "external"] as const;

/**
 * A learning roadmap (ADR-019): a session-backed branching DAG of 4-15 course-sized nodes above courses.
 * `active_version` is 0 during its domain-level placement interview and >= 1 once created.
 */
export const roadmaps = sqliteTable(
  "roadmaps",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    goal: text("goal").notNull(),
    placementDepth: text("placement_depth", { enum: roadmapPlacementDepths }).notNull().default("quick"),
    /** Dated structured RoadmapPlacementSummary JSON captured from the domain-level placement interview. */
    placementSummary: text("placement_summary", { mode: "json" }),
    placementCompletedAt: integer("placement_completed_at", { mode: "timestamp_ms" }),
    /** 0 while interviewing; >= 1 once version 1 is created. */
    activeVersion: integer("active_version").notNull().default(0),
    /** Optional provenance label when created directly via CLI or an external agent (ADR-021). */
    authoredBy: text("authored_by"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("roadmaps_session_idx").on(t.sessionId)],
);

/**
 * One version of a roadmap (ADR-019): supports tutor structural edits and undo in Phase 4.
 */
export const roadmapVersions = sqliteTable(
  "roadmap_versions",
  {
    id: text("id").primaryKey(),
    roadmapId: text("roadmap_id")
      .notNull()
      .references(() => roadmaps.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    source: text("source", { enum: roadmapVersionSources }).notNull().default("interview"),
    reason: text("reason"),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("roadmap_versions_roadmap_version_idx").on(t.roadmapId, t.version)],
);

/**
 * One course-sized node in a roadmap version (ADR-019). Progress (`not_started` / `in_progress` / `done`)
 * is derived from any linked course rather than stored; only learner assertions (`skipped` / `known`) persist here.
 */
export const roadmapNodes = sqliteTable(
  "roadmap_nodes",
  {
    id: text("id").primaryKey(),
    roadmapId: text("roadmap_id")
      .notNull()
      .references(() => roadmaps.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    nodeKey: text("node_key").notNull(),
    title: text("title").notNull(),
    goal: text("goal").notNull(),
    suggestedKind: text("suggested_kind", { enum: courseKinds }).notNull(),
    conceptKeys: text("concept_keys", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    assertion: text("assertion", { enum: roadmapAssertions }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("roadmap_nodes_roadmap_version_key_idx").on(t.roadmapId, t.version, t.nodeKey),
    index("roadmap_nodes_roadmap_version_idx").on(t.roadmapId, t.version),
  ],
);

/**
 * Directed advisory prerequisite edge (`from_node_key` recommended before `to_node_key`) within a roadmap version.
 * Validated acyclic on write; never written into ADR-014's concept graph.
 */
export const roadmapEdges = sqliteTable(
  "roadmap_edges",
  {
    roadmapId: text("roadmap_id")
      .notNull()
      .references(() => roadmaps.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    fromNodeKey: text("from_node_key").notNull(),
    toNodeKey: text("to_node_key").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roadmapId, t.version, t.fromNodeKey, t.toNodeKey] }),
    index("roadmap_edges_roadmap_version_idx").on(t.roadmapId, t.version),
  ],
);

/**
 * A course (ADR-011): one learning goal, taught in its own chat session. It starts with a placement
 * interview and becomes active once the AI has written its syllabus.
 */
export const courses = sqliteTable(
  "courses",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    goal: text("goal").notNull(),
    kind: text("kind", { enum: courseKinds }).notNull().default("lessons"),
    /** How much the placement interview asks (protocol's PlacementDepth); courses from before it are `quick`. */
    placementDepth: text("placement_depth", { enum: placementDepths }).notNull().default("quick"),
    status: text("status", { enum: courseStatuses }).notNull(),
    /** The subject icon's Lucide name, from protocol's `courseIcons`, chosen by the tutor with the first syllabus; null until then. */
    icon: text("icon"),
    /** Optional link to the roadmap node this course fulfills (ADR-019). Deleting the roadmap detaches the course (SET NULL). */
    roadmapNodeId: text("roadmap_node_id").references(() => roadmapNodes.id, { onDelete: "set null" }),
    /** Optional preferred programming language inherited from a roadmap or overridden per node (ADR-019). */
    preferredLanguage: text("preferred_language"),
    /** The tutor's suggestion, during placement, to plan this broad goal as a roadmap instead (ADR-019); null if none. */
    roadmapSuggestion: text("roadmap_suggestion", { mode: "json" }).$type<{ reason: string }>(),
    /** Optional provenance label when created directly via CLI or an external agent (ADR-021). */
    authoredBy: text("authored_by"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("courses_session_idx").on(t.sessionId),
    uniqueIndex("courses_roadmap_node_idx")
      .on(t.roadmapNodeId)
      .where(sql`${t.roadmapNodeId} is not null`),
  ],
);

/**
 * One immutable version of a course's syllabus. `topics` is the ordered list of topics, each with a
 * server-assigned id that stays the same across versions, so lessons can refer to their topic.
 * `known` is what the AI said the learner already knows, labelled by source.
 */
export const syllabusVersions = sqliteTable(
  "syllabus_versions",
  {
    id: text("id").primaryKey(),
    courseId: text("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    topics: text("topics", { mode: "json" }).notNull(),
    known: text("known", { mode: "json" }).notNull(),
    /** Who made this version: the interview, the tutor on request (Change), adaptive generation (ADR-011), or external authoring (ADR-021). */
    source: text("source", { enum: ["interview", "tutor", "adaptive", "undo", "external"] }).notNull().default("interview"),
    /** For an adaptive change, the finished lesson whose results prompted it: at most one change per lesson. */
    triggerLessonId: text("trigger_lesson_id"),
    /** Why it changed, shown to the learner. Null for the first version. */
    reason: text("reason"),
    /** Ids of the topics this version added or changed, for highlighting. */
    changedTopicIds: text("changed_topic_ids", { mode: "json" }).notNull().default(sql`'[]'`),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("syllabus_versions_course_version_idx").on(t.courseId, t.version)],
);

export const lessonStatuses = ["generating", "ready", "failed", "finished"] as const;
/** What the learner can do about a failed lesson, when it's more than retrying: fix the lesson model's override (issue #71). */
export const lessonErrorActions = ["lesson-model"] as const;

/**
 * One lesson per syllabus topic (ADR-011). Generation runs in the lesson's own hidden session, so its
 * artifacts, attempts and model transcript use the existing tables. A finished lesson is frozen.
 */
export const lessons = sqliteTable(
  "lessons",
  {
    id: text("id").primaryKey(),
    courseId: text("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    topicId: text("topic_id").notNull(),
    topicTitle: text("topic_title").notNull(),
    /** The topic's position in the syllabus when the lesson started. */
    position: integer("position").notNull(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    status: text("status", { enum: lessonStatuses }).notNull(),
    error: text("error"),
    /** Set with `error` when that message is Mivra's own and names a fix; the lesson then shows it. */
    errorAction: text("error_action", { enum: lessonErrorActions }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("lessons_course_topic_idx").on(t.courseId, t.topicId), uniqueIndex("lessons_session_idx").on(t.sessionId)],
);

/** An immutable lesson section: prose, or a reference to an artifact. Versions list sections by id. */
export const lessonSections = sqliteTable(
  "lesson_sections",
  {
    id: text("id").primaryKey(),
    lessonId: text("lesson_id")
      .notNull()
      .references(() => lessons.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["prose", "artifact"] }).notNull(),
    title: text("title").notNull(),
    markdown: text("markdown"),
    artifactId: text("artifact_id").references(() => artifacts.id, { onDelete: "cascade" }),
    /** Sections of the previous lesson this one revisits, by id, so the page can link back to them. */
    revisits: text("revisits", { mode: "json" }).notNull().default(sql`'[]'`),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("lesson_sections_lesson_idx").on(t.lessonId), uniqueIndex("lesson_sections_artifact_idx").on(t.artifactId)],
);

/**
 * A version of a lesson: its outline and the ordered ids of its sections. Version 1 grows while it is
 * generated; later versions (Change, ADR-011) are new rows, so attempts stay with what the learner saw.
 */
export const lessonVersions = sqliteTable(
  "lesson_versions",
  {
    id: text("id").primaryKey(),
    lessonId: text("lesson_id")
      .notNull()
      .references(() => lessons.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    outline: text("outline", { mode: "json" }).notNull(),
    sectionIds: text("section_ids", { mode: "json" }).notNull(),
    /** Ids of the sections this version added or changed, for highlighting. Empty for version 1. */
    changedSectionIds: text("changed_section_ids", { mode: "json" }).notNull().default(sql`'[]'`),
    /** Why the tutor changed it. Null for version 1. */
    reason: text("reason"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("lesson_versions_lesson_version_idx").on(t.lessonId, t.version)],
);

/** App-wide settings as JSON values by key, such as the current model selection (ADR-012). */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** One imported Obsidian vault (ADR-014). Importing again replaces its notes with the new snapshot. */
export const vaultImports = sqliteTable(
  "vault_imports",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    source: text("source", { enum: ["obsidian"] }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("vault_imports_name_idx").on(t.name)],
);

/**
 * A Markdown note from an imported vault, written only by the import (ADR-014). `hash` is the SHA-256 of its text,
 * so a re-import skips unchanged files. `titleKey` and `aliases` (already normalised) resolve `[[links]]`.
 */
export const notes = sqliteTable(
  "notes",
  {
    id: text("id").primaryKey(),
    importId: text("import_id")
      .notNull()
      .references(() => vaultImports.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    title: text("title").notNull(),
    titleKey: text("title_key").notNull(),
    aliases: text("aliases", { mode: "json" }).$type<string[]>().notNull(),
    body: text("body").notNull(),
    hash: text("hash").notNull(),
    /** The hash this note had when it was last distilled, or null if it never was. Differing from `hash` means it's waiting. */
    distilledHash: text("distilled_hash"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("notes_import_path_idx").on(t.importId, t.path), index("notes_import_title_idx").on(t.importId, t.titleKey)],
);

/**
 * A piece of a note's text under its heading path (`Heading > Subheading`). The migration adds the note_chunks_fts
 * FTS5 table, kept in sync by triggers, which relies on `id` being a stable rowid, as for document chunks.
 */
export const noteChunks = sqliteTable(
  "note_chunks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    heading: text("heading"),
    text: text("text").notNull(),
  },
  (t) => [uniqueIndex("note_chunks_note_seq_idx").on(t.noteId, t.seq)],
);

/** A `[[link]]` or `![[embed]]` as written, without its heading or display text. Resolved to a note when read. */
export const noteLinks = sqliteTable(
  "note_links",
  {
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    target: text("target").notNull(),
    /** Normalised target (`noteKey(target)`) for fast, Unicode- and whitespace-aware backlink lookup. */
    targetKey: text("target_key").notNull().default(""),
    kind: text("kind", { enum: ["link", "embed"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.target, t.kind] }), index("note_links_target_key_idx").on(t.targetKey)],
);

/**
 * One alias of a note (already normalised, as in `notes.aliases`), so a link written as an alias is found by index
 * rather than by scanning every note's JSON array. Kept in step with `notes.aliases` by the note store.
 */
export const noteAliases = sqliteTable(
  "note_aliases",
  {
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    aliasKey: text("alias_key").notNull(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.aliasKey] }), index("note_aliases_alias_idx").on(t.aliasKey, t.noteId)],
);

/** A tag from a note's text or frontmatter, lower-cased and without its `#`. */
export const noteTags = sqliteTable(
  "note_tags",
  {
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.tag] }), index("note_tags_tag_idx").on(t.tag)],
);

export const usageKinds = ["chat", "continuation", "lesson", "distillation", "review", "test"] as const;
export const usageStatuses = ["completed", "failed", "cancelled"] as const;
export const usageBillings = ["api", "subscription"] as const;

/**
 * One model call's accounting (issue #70): a provider call, so a tutor run with several tool-call steps has one row
 * per step. Content-free by design: no prompt, reply, error text or credential, only what the Usage page needs.
 * `session_id` and `run_id` are plain ids with no foreign key, so deleting a chat keeps its rows and totals; labels
 * are snapshots, so a renamed or removed provider stays readable. A null token count was not reported (unknown),
 * never zero. `price` is the per-million-token price known when the call ended, kept so later price changes never
 * rewrite history; `estimated_cost` was computed from it then. For a subscription call that estimate is only an
 * API-price comparison, never a charge.
 */
export const usageRecords = sqliteTable(
  "usage_records",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: usageKinds }).notNull(),
    status: text("status", { enum: usageStatuses }).notNull(),
    sessionId: text("session_id"),
    runId: text("run_id"),
    /** The call's position within its run (or test), from 0. Each tool-call step, and each retry, is its own call. */
    seq: integer("seq").notNull(),
    /** "openrouter", "anthropic", "openai", "google", "chatgpt" or "custom:<provider id>". */
    provider: text("provider").notNull(),
    providerLabel: text("provider_label").notNull(),
    model: text("model").notNull(),
    modelLabel: text("model_label"),
    effort: text("effort"),
    billing: text("billing", { enum: usageBillings }).notNull(),
    /** All input tokens, cached ones included. */
    inputTokens: integer("input_tokens"),
    inputNoCacheTokens: integer("input_no_cache_tokens"),
    inputCacheReadTokens: integer("input_cache_read_tokens"),
    inputCacheWriteTokens: integer("input_cache_write_tokens"),
    /** All output tokens, reasoning included. */
    outputTokens: integer("output_tokens"),
    outputReasoningTokens: integer("output_reasoning_tokens"),
    /** US dollars the provider reported for this call (OpenRouter does). */
    reportedCost: real("reported_cost"),
    price: text("price", { mode: "json" }),
    /** US dollars at `price`, or null when the price or a needed token count is unknown. */
    estimatedCost: real("estimated_cost"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("usage_records_started_idx").on(t.startedAt), index("usage_records_run_idx").on(t.runId)],
);

/**
 * A node of the knowledge graph (ADR-014), drawn from imported notes or live tutoring sessions (issue #140).
 * `key` is the name's `conceptKey` (ADR-009), so one concept has one node however its name is written.
 * A concept lives as long as at least one note, session, or edge supports it.
 */
export const concepts = sqliteTable(
  "concepts",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("concepts_key_idx").on(t.key)],
);

/** Which notes a concept was drawn from. */
export const conceptSources = sqliteTable(
  "concept_sources",
  {
    conceptId: text("concept_id")
      .notNull()
      .references(() => concepts.id, { onDelete: "cascade" }),
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.conceptId, t.noteId] }), index("concept_sources_note_idx").on(t.noteId)],
);

/**
 * Whether a row a tutoring run wrote counts yet: `pending` until its run completes (then `active`), and deleted if the
 * run is cancelled or fails, as for memories (ADR-009).
 */
export const conceptSessionStatuses = ["pending", "active"] as const;

/**
 * Which tutoring sessions introduced or linked a concept (issue #140). Kept when a vault is deleted or
 * re-imported, and kept when its session is deleted (`session_id` becomes null, as for memories).
 */
export const conceptSessionSources = sqliteTable(
  "concept_session_sources",
  {
    id: text("id").primaryKey(),
    conceptId: text("concept_id")
      .notNull()
      .references(() => concepts.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "set null" }),
    /** The run that wrote it; it stays `pending` until that run completes. */
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    status: text("status", { enum: conceptSessionStatuses }).notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("concept_session_sources_concept_session_idx")
      .on(t.conceptId, t.sessionId)
      .where(sql`${t.sessionId} is not null`),
    index("concept_session_sources_concept_idx").on(t.conceptId),
    index("concept_session_sources_session_idx").on(t.sessionId),
    index("concept_session_sources_run_idx").on(t.runId),
  ],
);

export const conceptEdgeKinds = ["prerequisite", "related"] as const;

/**
 * An edge between two concepts, one row per note that supports it. `prerequisite` reads "from is a prerequisite of
 * to"; a `related` edge is stored once, with the smaller id as `from`.
 */
export const conceptEdges = sqliteTable(
  "concept_edges",
  {
    fromId: text("from_id")
      .notNull()
      .references(() => concepts.id, { onDelete: "cascade" }),
    toId: text("to_id")
      .notNull()
      .references(() => concepts.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: conceptEdgeKinds }).notNull(),
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.fromId, t.toId, t.kind, t.noteId] }), index("concept_edges_note_idx").on(t.noteId), index("concept_edges_to_idx").on(t.toId)],
);

/**
 * An edge between two concepts recorded during a live tutoring session (issue #140). Kept across vault deletions
 * and re-imports, and kept if the originating session is deleted (`session_id` becomes null).
 */
export const conceptSessionEdges = sqliteTable(
  "concept_session_edges",
  {
    id: text("id").primaryKey(),
    fromId: text("from_id")
      .notNull()
      .references(() => concepts.id, { onDelete: "cascade" }),
    toId: text("to_id")
      .notNull()
      .references(() => concepts.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: conceptEdgeKinds }).notNull(),
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "set null" }),
    /** The run that wrote it; it stays `pending` until that run completes. */
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    status: text("status", { enum: conceptSessionStatuses }).notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("concept_session_edges_edge_session_idx")
      .on(t.fromId, t.toId, t.kind, t.sessionId)
      .where(sql`${t.sessionId} is not null`),
    index("concept_session_edges_from_to_idx").on(t.fromId, t.toId, t.kind),
    index("concept_session_edges_to_idx").on(t.toId),
    index("concept_session_edges_session_idx").on(t.sessionId),
    index("concept_session_edges_run_idx").on(t.runId),
  ],
);

/**
 * Every note that supports a memory drawn from notes, its own `note_id` among them, with the text that note gave.
 * Repeats aren't saved twice (one `known` memory per concept per import), so a memory can stand on several notes; it
 * moves to another when its note goes, taking that note's text unless the learner edited it, and goes only with the
 * last.
 */
export const memorySources = sqliteTable(
  "memory_sources",
  {
    memoryId: text("memory_id")
      .notNull()
      .references(() => memories.id, { onDelete: "cascade" }),
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    /** What this note said, as the model put it: the memory's text if it moves to this note. */
    text: text("text").notNull(),
  },
  (t) => [primaryKey({ columns: [t.memoryId, t.noteId] }), index("memory_sources_note_idx").on(t.noteId)],
);

/**
 * A spaced-review session (Phase 2A): an ordinary chat session the learner started from their "Due for review" list,
 * with the concepts it was seeded with. `concepts` is the JSON list of due items as they stood when it started, so the
 * tutor's instructions stay the same for the whole session. Which concepts are due is never stored (ADR-009).
 */
export const reviewSessions = sqliteTable("review_sessions", {
  sessionId: text("session_id")
    .primaryKey()
    .references(() => sessions.id, { onDelete: "cascade" }),
  concepts: text("concepts", { mode: "json" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const flashcardRatings = ["again", "good", "easy"] as const;

/**
 * Flashcard self-ratings (Phase 3C): one row per rating of one card in a flashcard_deck artifact, with the schedule it
 * set. A self-rating is a subjective scheduling signal, not graded evidence (ADR-006, ADR-009), so it lives here and
 * never in `attempts`: mastery, the due-for-review queue and the learner's concept state never read this table.
 */
export const flashcardReviews = sqliteTable(
  "flashcard_reviews",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifact_id")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    cardId: text("card_id").notNull(),
    rating: text("rating", { enum: flashcardRatings }).notNull(),
    repetitions: integer("repetitions").notNull(),
    intervalDays: integer("interval_days").notNull(),
    ease: real("ease").notNull(),
    dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("flashcard_reviews_card_idx").on(t.artifactId, t.cardId, t.createdAt), index("flashcard_reviews_session_idx").on(t.sessionId)],
);
