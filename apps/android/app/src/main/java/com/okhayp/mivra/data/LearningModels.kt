package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.ArtifactView
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// ---------------------------------------------------------------------------
// Courses & Syllabus (ADR-011, ADR-019)
// ---------------------------------------------------------------------------

@Serializable
data class CourseSummaryView(
    val id: String,
    val sessionId: String,
    val title: String,
    val icon: String? = null,
    val kind: String = "lessons",
    val status: String = "active",
    val lessonsFinished: Int = 0,
    val topicCount: Int = 0,
    val completedAt: String? = null,
)

@Serializable
data class SyllabusKnownItem(
    val concept: String,
    val source: String,
    val note: String,
)

@Serializable
data class SyllabusTopic(
    val id: String,
    val title: String,
    val summary: String,
    val reason: String,
    val requestedByLearner: Boolean = false,
    val concepts: List<String> = emptyList(),
)

@Serializable
data class SyllabusView(
    val version: Int,
    val source: String,
    val reason: String? = null,
    val changedTopicIds: List<String> = emptyList(),
    val canUndo: Boolean = false,
    val topics: List<SyllabusTopic> = emptyList(),
    val known: List<SyllabusKnownItem> = emptyList(),
    val createdAt: String = "",
)

@Serializable
data class CourseRoadmapRef(
    val id: String,
    val sessionId: String,
    val title: String,
    val nodeId: String,
    val nodeTitle: String,
)

@Serializable
data class RoadmapSuggestion(
    val reason: String,
)

@Serializable
data class CourseView(
    val id: String,
    val sessionId: String,
    val goal: String,
    val kind: String = "lessons",
    val status: String = "active",
    val syllabus: SyllabusView? = null,
    val interviewMessageId: String? = null,
    val preferredLanguage: String? = null,
    val roadmap: CourseRoadmapRef? = null,
    val roadmapSuggestion: RoadmapSuggestion? = null,
    val createdAt: String = "",
)

@Serializable
data class CourseLessonStub(
    val id: String,
    val status: String,
)

@Serializable
data class CourseLessonTopicRow(
    val topicId: String,
    val title: String,
    val lesson: CourseLessonStub? = null,
)

@Serializable
data class CourseLessonsView(
    val topics: List<CourseLessonTopicRow> = emptyList(),
    val currentLessonId: String? = null,
    val nextTopicId: String? = null,
)

// ---------------------------------------------------------------------------
// Lessons (ADR-011)
// ---------------------------------------------------------------------------

@Serializable
data class LessonOutlineSection(
    val title: String,
    val kind: String,
)

@Serializable
data class LessonOutlineView(
    val title: String,
    val sections: List<LessonOutlineSection> = emptyList(),
)

@Serializable
data class LessonRevisitLink(
    val lessonId: String,
    val sectionId: String,
    val title: String,
    val lessonTitle: String,
)

@Serializable(with = LessonSectionSerializer::class)
sealed interface LessonSection {
    val id: String
    val title: String
    val kind: String
}

@Serializable
data class LessonProseSection(
    override val id: String,
    override val title: String,
    override val kind: String = "prose",
    val markdown: String,
    val revisits: List<LessonRevisitLink> = emptyList(),
) : LessonSection

@Serializable
data class LessonArtifactSection(
    override val id: String,
    override val title: String,
    override val kind: String = "artifact",
    val artifact: ArtifactView,
) : LessonSection

@Serializable
data class UnknownLessonSection(
    override val id: String,
    override val title: String,
    override val kind: String,
    val raw: JsonObject,
) : LessonSection

object LessonSectionSerializer : KSerializer<LessonSection> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("LessonSection")

    override fun deserialize(decoder: Decoder): LessonSection {
        val jsonDecoder = decoder as? JsonDecoder
            ?: error("LessonSectionSerializer requires JsonDecoder")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        val kind = obj["kind"]?.jsonPrimitive?.content.orEmpty()
        val json = jsonDecoder.json
        return when (kind) {
            "prose" -> json.decodeFromJsonElement(LessonProseSection.serializer(), obj)
            "artifact" -> json.decodeFromJsonElement(LessonArtifactSection.serializer(), obj)
            else -> UnknownLessonSection(
                id = obj["id"]?.jsonPrimitive?.content.orEmpty(),
                title = obj["title"]?.jsonPrimitive?.content.orEmpty(),
                kind = kind,
                raw = obj,
            )
        }
    }

    override fun serialize(encoder: Encoder, value: LessonSection) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: error("LessonSectionSerializer requires JsonEncoder")
        val json = jsonEncoder.json
        val element = when (value) {
            is LessonProseSection -> json.encodeToJsonElement(LessonProseSection.serializer(), value)
            is LessonArtifactSection -> json.encodeToJsonElement(LessonArtifactSection.serializer(), value)
            is UnknownLessonSection -> value.raw
        }
        jsonEncoder.encodeJsonElement(element)
    }
}

@Serializable
data class LessonChecksProgress(
    val total: Int = 0,
    val answered: Int = 0,
)

@Serializable
data class LessonView(
    val id: String,
    val courseId: String,
    val topicId: String,
    val topicTitle: String,
    val position: Int = 0,
    val status: String = "ready",
    val version: Int? = null,
    val outline: LessonOutlineView? = null,
    val sections: List<LessonSection> = emptyList(),
    val checks: LessonChecksProgress = LessonChecksProgress(),
    val syllabusVersion: Int? = null,
    val changedSectionIds: List<String> = emptyList(),
    val changeReason: String? = null,
    val canFinish: Boolean = false,
    val error: String? = null,
    val errorAction: String? = null,
    val model: String? = null,
    val createdAt: String = "",
    val finishedAt: String? = null,
) {
    val isFrozen: Boolean get() = status == "finished"
    val displayTitle: String get() = outline?.title?.takeIf { it.isNotBlank() } ?: topicTitle
}

@Serializable
data class LessonResponse(
    val lesson: LessonView,
    val revision: String,
)

// ---------------------------------------------------------------------------
// Due Reviews & Flashcards (ADR-006, ADR-009)
// ---------------------------------------------------------------------------

@Serializable
data class DueReviewCourseRef(
    val id: String,
    val title: String,
)

@Serializable
data class DueReviewItem(
    val concept: String,
    val reason: String,
    val lastAttemptAt: String,
    val streak: Int = 0,
    val intervalDays: Int = 0,
    val dueAt: String,
    val overdueDays: Int = 0,
    val course: DueReviewCourseRef? = null,
)

@Serializable
data class PrerequisiteRecommendation(
    val concept: String,
    val prerequisite: String,
    val prerequisiteStatus: String,
)

@Serializable
data class DueReviewQueue(
    val items: List<DueReviewItem> = emptyList(),
    val total: Int = 0,
    val asOf: String = "",
    val truncated: Boolean = false,
    val recommendations: List<PrerequisiteRecommendation> = emptyList(),
)

@Serializable
data class StartReviewResponse(
    val session: SessionSummary,
    val concepts: List<DueReviewItem> = emptyList(),
    val message: String,
)

@Serializable
data class StartDrillResponse(
    val session: SessionSummary,
    val message: String,
)

@Serializable
data class FlashcardSchedule(
    val cardId: String,
    val rating: String,
    val reviews: Int = 1,
    val repetitions: Int = 0,
    val intervalDays: Int = 0,
    val ease: Double = 2.5,
    val dueAt: String = "",
    val ratedAt: String = "",
)

@Serializable
data class FlashcardDeckSchedule(
    val artifactId: String,
    val cards: List<FlashcardSchedule> = emptyList(),
)

@Serializable
data class DueFlashcardItem(
    val id: String,
    val front: String,
    val back: String,
    val concept: String? = null,
    val dueAt: String = "",
)

@Serializable
data class DueFlashcardDeck(
    val artifactId: String,
    val sessionId: String,
    val title: String,
    val dueCount: Int = 0,
    val cards: List<DueFlashcardItem> = emptyList(),
)

@Serializable
data class DueFlashcardsSummary(
    val dueCount: Int = 0,
    val asOf: String = "",
    val decks: List<DueFlashcardDeck> = emptyList(),
)

// ---------------------------------------------------------------------------
// Notes & Memory Summary (ADR-009, ADR-014)
// ---------------------------------------------------------------------------

@Serializable
data class MemorySource(
    val noteId: String,
    val importId: String,
    val importName: String,
    val path: String,
    val title: String,
)

@Serializable
data class MemoryView(
    val id: String,
    val kind: String,
    val held: Boolean = false,
    val text: String? = null,
    val concept: String? = null,
    val basis: String? = null,
    val source: MemorySource? = null,
    val createdAt: String = "",
    val editedAt: String? = null,
)

@Serializable
data class MasteryEvidence(
    val attempts: Int = 0,
    val graded: Int = 0,
    val modelJudged: Int = 0,
    val unsure: Int = 0,
    val recent: Int = 0,
    val recentDays: Int = 14,
)

@Serializable
data class ConceptMastery(
    val concept: String,
    val status: String,
    val attempts: Int = 0,
    val correct: Int = 0,
    val incorrect: Int = 0,
    val unsure: Int = 0,
    val modelJudged: Int = 0,
    val modelApproved: Int = 0,
    val lastResult: String? = null,
    val lastSeen: String? = null,
    val topics: List<String> = emptyList(),
)

@Serializable
data class MasteryRecord(
    val scope: String = "global",
    val courseId: String? = null,
    val evidence: MasteryEvidence = MasteryEvidence(),
    val truncated: Boolean = false,
    val strengths: List<ConceptMastery> = emptyList(),
    val focus: List<ConceptMastery> = emptyList(),
    val practicing: List<ConceptMastery> = emptyList(),
    val unsure: List<ConceptMastery> = emptyList(),
    val notStarted: List<ConceptMastery> = emptyList(),
)

@Serializable
data class DistillationView(
    val status: String = "idle",
    val pendingNotes: Int = 0,
    val groups: Int = 0,
    val groupsDone: Int = 0,
    val error: String? = null,
    val concepts: Int = 0,
    val memories: Int = 0,
    val conceptsSkipped: Int? = null,
)

@Serializable
data class VaultImportView(
    val id: String,
    val name: String,
    val source: String = "obsidian",
    val noteCount: Int = 0,
    val createdAt: String = "",
    val updatedAt: String = "",
    val distillation: DistillationView = DistillationView(),
)

@Serializable
data class NoteSummary(
    val id: String,
    val title: String,
    val path: String,
)

@Serializable
data class NoteGraphNote(
    val id: String,
    val path: String,
    val title: String,
    val tags: List<String> = emptyList(),
)

@Serializable
data class NoteGraphLink(
    val from: String,
    val to: String? = null,
    val target: String,
    val kind: String = "link",
)

@Serializable
data class NoteGraph(
    val notes: List<NoteGraphNote> = emptyList(),
    val links: List<NoteGraphLink> = emptyList(),
)

@Serializable
data class NoteView(
    val id: String,
    val importId: String,
    val path: String,
    val title: String,
    val aliases: List<String> = emptyList(),
    val tags: List<String> = emptyList(),
    val body: String = "",
    val updatedAt: String = "",
)

// ---------------------------------------------------------------------------
// Roadmaps (ADR-019)
// ---------------------------------------------------------------------------

@Serializable
data class MasterySummary(
    val status: String,
    val attempts: Int = 0,
    val correct: Int = 0,
    val incorrect: Int = 0,
    val unsure: Int = 0,
    val modelJudged: Int = 0,
    val modelApproved: Int = 0,
)

@Serializable
data class RoadmapPlacementSummary(
    val background: String,
    val targetDepth: String,
    val preferredLanguage: String? = null,
    val notes: String? = null,
    val date: String = "",
)

@Serializable
data class RoadmapChangeView(
    val version: Int,
    val source: String,
    val reason: String? = null,
    val changedNodeKeys: List<String> = emptyList(),
    val removedTitles: List<String> = emptyList(),
    val canUndo: Boolean = false,
    val createdAt: String = "",
)

@Serializable
data class RoadmapEdge(
    val fromNodeKey: String,
    val toNodeKey: String,
)

@Serializable
data class RoadmapNodeView(
    val id: String,
    val nodeKey: String,
    val title: String,
    val goal: String,
    val suggestedKind: String = "lessons",
    val conceptKeys: List<String> = emptyList(),
    val conceptState: Map<String, MasterySummary> = emptyMap(),
    val assertion: String? = null,
    val status: String = "not_started",
    val course: CourseSummaryView? = null,
)

@Serializable
data class RoadmapView(
    val id: String,
    val sessionId: String,
    val title: String,
    val goal: String,
    val status: String = "active",
    val placementDepth: String = "quick",
    val placementSummary: RoadmapPlacementSummary? = null,
    val placementCompletedAt: String? = null,
    val activeVersion: Int = 1,
    val interviewMessageId: String? = null,
    val change: RoadmapChangeView? = null,
    val nodes: List<RoadmapNodeView> = emptyList(),
    val edges: List<RoadmapEdge> = emptyList(),
    val createdAt: String = "",
    val updatedAt: String = "",
)

// ---------------------------------------------------------------------------
// Notes & Global Concept Graph View (ADR-014)
// ---------------------------------------------------------------------------

@Serializable
data class NoteGraphViewNode(
    val id: String,
    val kind: String,
    val label: String,
    val path: String? = null,
    val notes: Int? = null,
    val hops: Int? = null,
    val fromSessions: Boolean? = null,
    val mastery: MasterySummary? = null,
)

@Serializable
data class NoteGraphViewEdge(
    val from: String,
    val to: String,
    val kind: String,
    val fromSessions: Boolean? = null,
)

@Serializable
data class NoteGraphTagFacet(
    val name: String,
    val notes: Int,
)

@Serializable
data class NoteGraphFolderFacet(
    val path: String,
    val notes: Int,
)

@Serializable
data class NoteGraphView(
    val mode: String = "whole",
    val focus: String? = null,
    val depth: Int = 2,
    val totalNotes: Int = 0,
    val matchingNotes: Int = 0,
    val totalConcepts: Int? = null,
    val truncated: Boolean = false,
    val nodes: List<NoteGraphViewNode> = emptyList(),
    val edges: List<NoteGraphViewEdge> = emptyList(),
    val tags: List<NoteGraphTagFacet> = emptyList(),
    val folders: List<NoteGraphFolderFacet> = emptyList(),
)

// ---------------------------------------------------------------------------
// Source Library (ADR-018, ADR-020 Share Sheet)
// ---------------------------------------------------------------------------

@Serializable
data class SourceView(
    val id: String,
    val filename: String,
    val kind: String,
    val byteSize: Int = 0,
    val textChars: Int = 0,
    val pageCount: Int = 0,
    val pagesWithText: Int = 0,
    val status: String = "ready",
    val attachmentCount: Int = 0,
    val createdAt: String = "",
)

// ---------------------------------------------------------------------------
// Learning API Client Interface
// ---------------------------------------------------------------------------

interface MivraLearningClient {
    suspend fun listCourses(connection: ServerConnection): ApiResult<List<CourseSummaryView>>
    suspend fun getCourse(connection: ServerConnection, courseId: String): ApiResult<CourseView>
    suspend fun listCourseLessons(connection: ServerConnection, courseId: String): ApiResult<CourseLessonsView>
    suspend fun getCourseMastery(connection: ServerConnection, courseId: String): ApiResult<MasteryRecord>
    suspend fun startLesson(connection: ServerConnection, courseId: String, topicId: String): ApiResult<LessonResponse>
    suspend fun getLesson(connection: ServerConnection, lessonId: String, after: String? = null): ApiResult<LessonResponse>
    suspend fun finishLesson(connection: ServerConnection, lessonId: String): ApiResult<LessonResponse>
    suspend fun retryLesson(connection: ServerConnection, lessonId: String): ApiResult<LessonResponse>
    suspend fun undoSyllabusChange(connection: ServerConnection, courseId: String, version: Int): ApiResult<CourseView>
    suspend fun submitArtifactAttempt(
        connection: ServerConnection,
        artifactId: String,
        answer: JsonElement,
    ): ApiResult<ArtifactView>

    suspend fun getDueReviews(connection: ServerConnection): ApiResult<DueReviewQueue>
    suspend fun getDueFlashcards(connection: ServerConnection): ApiResult<DueFlashcardsSummary>
    suspend fun startReview(connection: ServerConnection, concepts: List<String>? = null): ApiResult<StartReviewResponse>
    suspend fun startDrill(connection: ServerConnection, prerequisite: String, concept: String): ApiResult<StartDrillResponse>
    suspend fun getFlashcardSchedule(connection: ServerConnection, artifactId: String): ApiResult<FlashcardDeckSchedule>
    suspend fun rateFlashcard(
        connection: ServerConnection,
        artifactId: String,
        cardId: String,
        rating: String,
    ): ApiResult<FlashcardSchedule>

    suspend fun listMemories(connection: ServerConnection): ApiResult<List<MemoryView>>
    suspend fun getMastery(connection: ServerConnection): ApiResult<MasteryRecord>
    suspend fun listImports(connection: ServerConnection): ApiResult<List<VaultImportView>>
    suspend fun getImportGraph(connection: ServerConnection, importId: String): ApiResult<NoteGraph>
    suspend fun getImportGraphView(
        connection: ServerConnection,
        importId: String,
        mode: String = "auto",
        focus: String? = null,
        depth: Int = 2,
        tag: String? = null,
        folder: String? = null,
    ): ApiResult<NoteGraphView>

    suspend fun getConceptGraphView(
        connection: ServerConnection,
        mode: String = "auto",
        focus: String? = null,
        depth: Int = 2,
    ): ApiResult<NoteGraphView>

    suspend fun findImportNotes(connection: ServerConnection, importId: String, query: String): ApiResult<List<NoteSummary>>
    suspend fun getNote(connection: ServerConnection, noteId: String): ApiResult<NoteView>

    suspend fun getRoadmap(connection: ServerConnection, roadmapId: String): ApiResult<RoadmapView>
    suspend fun getSessionRoadmap(connection: ServerConnection, sessionId: String): ApiResult<RoadmapView>
    suspend fun listSources(connection: ServerConnection): ApiResult<List<SourceView>>

    suspend fun createTextSource(
        connection: ServerConnection,
        title: String?,
        content: String,
        kind: String = "text",
        sessionId: String? = null,
    ): ApiResult<SourceView>

    suspend fun uploadSourceFile(
        connection: ServerConnection,
        filename: String,
        mimeType: String,
        bytes: ByteArray,
    ): ApiResult<SourceView>
}
