package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.DueReviewQueue
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.data.NoteGraph
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.NormalizedPairingUrl
import com.okhayp.mivra.data.PairingUrlValidator
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.VaultImportView
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.MivraJson
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessagePart
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Serializer for the Room offline cache.
 *
 * Uses `encodeDefaults = true` so discriminator fields that carry default values in Kotlin
 * (such as `LessonProseSection.kind = "prose"`, `LessonArtifactSection.kind = "artifact"`,
 * `ArtifactView.kind`, and `UiMessagePart.type`) are always preserved in cached JSON and
 * round-trip losslessly.
 */
internal val CacheJson: Json = Json(MivraJson) {
    encodeDefaults = true
}

data class CourseDownloadRecord(
    val courseId: String,
    val downloadedAtMs: Long,
    val lessonCount: Int,
    val flashcardDeckCount: Int,
    val noteCount: Int,
    val totalAvailableNotes: Int = noteCount,
)

data class CachedLessonRecord(
    val response: LessonResponse,
    val isFrozen: Boolean,
    val cachedAtMs: Long,
)

/**
 * Stable per-server cache namespace derived from the normalized server URL.
 * Normalizes scheme, host, default port, and trailing slash while preserving case-sensitive
 * URL path segments so `https://example.org/A` and `https://example.org/a` stay isolated.
 */
fun serverCacheKey(serverUrl: String): String {
    val canonical = when (val normalized = PairingUrlValidator.normalize(serverUrl)) {
        is NormalizedPairingUrl.Valid -> normalized.url
        is NormalizedPairingUrl.Invalid -> {
            val trimmed = serverUrl.trim().trimEnd('/')
            val parsed = trimmed.toHttpUrlOrNull()
            if (parsed != null) {
                val isHttps = parsed.scheme == "https"
                val defaultPort = (isHttps && parsed.port == 443) || (!isHttps && parsed.port == 80)
                val hostLower = parsed.host.lowercase()
                val hostPart = if (hostLower.contains(":")) "[$hostLower]" else hostLower
                val portPart = if (defaultPort) "" else ":${parsed.port}"
                "${parsed.scheme.lowercase()}://$hostPart$portPart${parsed.encodedPath.trimEnd('/')}"
            } else {
                trimmed
            }
        }
    }
    val digest = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }
}

/**
 * Read-through cache storage abstraction backed by Room SQLite (ADR-020).
 */
interface OfflineCacheStore {
    suspend fun getCourses(serverKey: String): List<CourseSummaryView>?
    suspend fun saveCourses(serverKey: String, courses: List<CourseSummaryView>)

    suspend fun getCourse(serverKey: String, courseId: String): CourseView?
    suspend fun saveCourse(serverKey: String, course: CourseView)

    suspend fun getCourseLessons(serverKey: String, courseId: String): CourseLessonsView?
    suspend fun saveCourseLessons(serverKey: String, courseId: String, lessons: CourseLessonsView)

    suspend fun getCourseMastery(serverKey: String, courseId: String): MasteryRecord?
    suspend fun saveCourseMastery(serverKey: String, courseId: String, mastery: MasteryRecord)

    suspend fun getLesson(serverKey: String, lessonId: String): CachedLessonRecord?
    suspend fun saveLesson(serverKey: String, response: LessonResponse)

    suspend fun getSessions(serverKey: String): List<SessionSummary>?
    suspend fun saveSessions(serverKey: String, sessions: List<SessionSummary>)
    suspend fun upsertSession(serverKey: String, session: SessionSummary)
    suspend fun deleteSession(serverKey: String, sessionId: String)

    suspend fun getMessages(serverKey: String, sessionId: String): List<UiMessage>?
    suspend fun saveMessages(serverKey: String, sessionId: String, messages: List<UiMessage>)

    suspend fun getArtifact(serverKey: String, artifactId: String): ArtifactView?
    suspend fun saveArtifact(serverKey: String, artifact: ArtifactView, sourceType: String, sourceId: String)

    suspend fun getFlashcardSchedule(serverKey: String, artifactId: String): FlashcardDeckSchedule?
    suspend fun saveFlashcardSchedule(serverKey: String, schedule: FlashcardDeckSchedule)
    suspend fun upsertFlashcardRating(serverKey: String, artifactId: String, rating: FlashcardSchedule)

    suspend fun getDueReviews(serverKey: String): DueReviewQueue?
    suspend fun saveDueReviews(serverKey: String, queue: DueReviewQueue)

    suspend fun getMemories(serverKey: String): List<MemoryView>?
    suspend fun saveMemories(serverKey: String, memories: List<MemoryView>)

    suspend fun getGlobalMastery(serverKey: String): MasteryRecord?
    suspend fun saveGlobalMastery(serverKey: String, mastery: MasteryRecord)

    suspend fun getImports(serverKey: String): List<VaultImportView>?
    suspend fun saveImports(serverKey: String, imports: List<VaultImportView>)

    suspend fun getImportGraph(serverKey: String, importId: String): NoteGraph?
    suspend fun saveImportGraph(serverKey: String, importId: String, graph: NoteGraph): Boolean

    suspend fun getNote(serverKey: String, noteId: String): NoteView?
    suspend fun saveNote(serverKey: String, note: NoteView): Boolean
    suspend fun searchCachedNotes(serverKey: String, importId: String, query: String): List<NoteSummary>?

    suspend fun getModels(serverKey: String): ModelPickerState?
    suspend fun saveModels(serverKey: String, models: ModelPickerState)

    fun observeCourseDownloads(serverKey: String): Flow<Map<String, CourseDownloadRecord>>
    suspend fun getCourseDownload(serverKey: String, courseId: String): CourseDownloadRecord?
    suspend fun saveCourseDownload(serverKey: String, record: CourseDownloadRecord)
}

class RoomOfflineCacheStore(
    private val dao: MivraCacheDao,
    private val clock: () -> Long = System::currentTimeMillis,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : OfflineCacheStore {

    private val flashcardMutationMutex = Mutex()

    override suspend fun getCourses(serverKey: String): List<CourseSummaryView>? = safeRead {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_COURSES) ?: return@safeRead null
        CacheJson.decodeFromString(ListSerializer(CourseSummaryView.serializer()), snap.payloadJson)
    }

    override suspend fun saveCourses(serverKey: String, courses: List<CourseSummaryView>) {
        val json = CacheJson.encodeToString(ListSerializer(CourseSummaryView.serializer()), courses)
        if (!isWithinRowLimit(json)) return
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_COURSES, json, clock()))
    }

    override suspend fun getCourse(serverKey: String, courseId: String): CourseView? = safeRead {
        val raw = dao.getCourse(serverKey, courseId)?.courseJson ?: return@safeRead null
        CacheJson.decodeFromString(CourseView.serializer(), raw)
    }

    override suspend fun saveCourse(serverKey: String, course: CourseView) {
        val json = CacheJson.encodeToString(CourseView.serializer(), course)
        if (!isWithinRowLimit(json)) return
        dao.upsertCourseDetail(
            serverKey = serverKey,
            courseId = course.id,
            courseJson = json,
            cachedAtMs = clock(),
        )
    }

    override suspend fun getCourseLessons(serverKey: String, courseId: String): CourseLessonsView? = safeRead {
        val raw = dao.getCourse(serverKey, courseId)?.lessonsIndexJson ?: return@safeRead null
        CacheJson.decodeFromString(CourseLessonsView.serializer(), raw)
    }

    override suspend fun saveCourseLessons(serverKey: String, courseId: String, lessons: CourseLessonsView) {
        val json = CacheJson.encodeToString(CourseLessonsView.serializer(), lessons)
        if (!isWithinRowLimit(json)) return
        dao.upsertCourseLessonsIndex(
            serverKey = serverKey,
            courseId = courseId,
            lessonsIndexJson = json,
            cachedAtMs = clock(),
        )
    }

    override suspend fun getCourseMastery(serverKey: String, courseId: String): MasteryRecord? = safeRead {
        val raw = dao.getCourse(serverKey, courseId)?.masteryJson ?: return@safeRead null
        CacheJson.decodeFromString(MasteryRecord.serializer(), raw)
    }

    override suspend fun saveCourseMastery(serverKey: String, courseId: String, mastery: MasteryRecord) {
        val json = CacheJson.encodeToString(MasteryRecord.serializer(), mastery)
        if (!isWithinRowLimit(json)) return
        dao.upsertCourseMastery(
            serverKey = serverKey,
            courseId = courseId,
            masteryJson = json,
            cachedAtMs = clock(),
        )
    }

    override suspend fun getLesson(serverKey: String, lessonId: String): CachedLessonRecord? = safeRead {
        val entity = dao.getLesson(serverKey, lessonId) ?: return@safeRead null
        val decoded = CacheJson.decodeFromString(LessonResponse.serializer(), entity.payloadJson)
        CachedLessonRecord(
            response = decoded,
            isFrozen = entity.isFrozen || decoded.lesson.isFrozen,
            cachedAtMs = entity.cachedAtMs,
        )
    }

    override suspend fun saveLesson(serverKey: String, response: LessonResponse) {
        val now = clock()
        val json = CacheJson.encodeToString(LessonResponse.serializer(), response)
        dao.upsertLesson(
            CachedLessonEntity(
                serverKey = serverKey,
                lessonId = response.lesson.id,
                courseId = response.lesson.courseId,
                revision = response.revision,
                isFrozen = response.lesson.isFrozen,
                payloadJson = json,
                cachedAtMs = now,
            ),
        )
        val artifacts = response.lesson.sections
            .filterIsInstance<LessonArtifactSection>()
            .map { section ->
                CachedArtifactEntity(
                    serverKey = serverKey,
                    artifactId = section.artifact.id,
                    kind = section.artifact.kind,
                    sourceType = SOURCE_LESSON,
                    sourceId = response.lesson.id,
                    payloadJson = CacheJson.encodeToString(ArtifactView.serializer(), section.artifact),
                    cachedAtMs = now,
                )
            }
        if (artifacts.isNotEmpty()) {
            dao.upsertArtifacts(artifacts)
        }
    }

    override suspend fun getSessions(serverKey: String): List<SessionSummary>? {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_SESSIONS)
        val rows = dao.listSessions(serverKey)
        if (rows.isEmpty() && snap == null) return null
        return rows.mapNotNull { row ->
            decodeOrNull { CacheJson.decodeFromString(SessionSummary.serializer(), row.payloadJson) }
        }
    }

    override suspend fun saveSessions(serverKey: String, sessions: List<SessionSummary>) {
        val now = clock()
        val entities = sessions.map { session ->
            CachedSessionEntity(
                serverKey = serverKey,
                sessionId = session.id,
                updatedAt = session.updatedAt,
                payloadJson = CacheJson.encodeToString(SessionSummary.serializer(), session),
                cachedAtMs = now,
            )
        }
        dao.replaceSessions(serverKey, entities)
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_SESSIONS, "cached", now))
    }

    override suspend fun upsertSession(serverKey: String, session: SessionSummary) {
        val now = clock()
        dao.upsertSession(
            CachedSessionEntity(
                serverKey = serverKey,
                sessionId = session.id,
                updatedAt = session.updatedAt,
                payloadJson = CacheJson.encodeToString(SessionSummary.serializer(), session),
                cachedAtMs = now,
            ),
        )
    }

    override suspend fun deleteSession(serverKey: String, sessionId: String) {
        dao.deleteSession(serverKey, sessionId)
        dao.deleteMessagesForSession(serverKey, sessionId)
    }

    override suspend fun getMessages(serverKey: String, sessionId: String): List<UiMessage>? {
        val marker = dao.getSnapshot(serverKey, sessionMessagesMarkerKey(sessionId))
        val rows = dao.listMessages(serverKey, sessionId)
        if (rows.isEmpty() && marker == null) return null
        return rows.mapNotNull { row ->
            decodeOrNull { CacheJson.decodeFromString(UiMessage.serializer(), row.payloadJson) }
        }
    }

    override suspend fun saveMessages(serverKey: String, sessionId: String, messages: List<UiMessage>) {
        val now = clock()
        val entities = messages.mapIndexed { index, msg ->
            CachedMessageEntity(
                serverKey = serverKey,
                sessionId = sessionId,
                messageId = msg.id,
                position = index,
                payloadJson = CacheJson.encodeToString(UiMessage.serializer(), msg),
                cachedAtMs = now,
            )
        }
        dao.replaceMessages(serverKey, sessionId, entities)
        dao.upsertSnapshot(
            CachedSnapshotEntity(serverKey, sessionMessagesMarkerKey(sessionId), "cached", now),
        )
        val artifacts = messages
            .asSequence()
            .flatMap { it.parts.asSequence() }
            .filterIsInstance<UiMessagePart.DataArtifact>()
            .map { part ->
                CachedArtifactEntity(
                    serverKey = serverKey,
                    artifactId = part.data.id,
                    kind = part.data.kind,
                    sourceType = SOURCE_SESSION,
                    sourceId = sessionId,
                    payloadJson = CacheJson.encodeToString(ArtifactView.serializer(), part.data),
                    cachedAtMs = now,
                )
            }
            .toList()
        if (artifacts.isNotEmpty()) {
            dao.upsertArtifacts(artifacts)
        }
    }

    override suspend fun getArtifact(serverKey: String, artifactId: String): ArtifactView? {
        val entity = dao.getArtifact(serverKey, artifactId) ?: return null
        return decodeOrNull { CacheJson.decodeFromString(ArtifactView.serializer(), entity.payloadJson) }
    }

    override suspend fun saveArtifact(
        serverKey: String,
        artifact: ArtifactView,
        sourceType: String,
        sourceId: String,
    ) {
        val now = clock()
        dao.upsertArtifact(
            CachedArtifactEntity(
                serverKey = serverKey,
                artifactId = artifact.id,
                kind = artifact.kind,
                sourceType = sourceType,
                sourceId = sourceId,
                payloadJson = CacheJson.encodeToString(ArtifactView.serializer(), artifact),
                cachedAtMs = now,
            ),
        )
    }

    override suspend fun getFlashcardSchedule(serverKey: String, artifactId: String): FlashcardDeckSchedule? {
        val entity = dao.getFlashcardSchedule(serverKey, artifactId) ?: return null
        return decodeOrNull {
            CacheJson.decodeFromString(FlashcardDeckSchedule.serializer(), entity.payloadJson)
        }
    }

    override suspend fun saveFlashcardSchedule(serverKey: String, schedule: FlashcardDeckSchedule) {
        val json = CacheJson.encodeToString(FlashcardDeckSchedule.serializer(), schedule)
        dao.upsertFlashcardSchedule(
            CachedFlashcardScheduleEntity(
                serverKey = serverKey,
                artifactId = schedule.artifactId,
                payloadJson = json,
                cachedAtMs = clock(),
            ),
        )
    }

    override suspend fun upsertFlashcardRating(
        serverKey: String,
        artifactId: String,
        rating: FlashcardSchedule,
    ) {
        flashcardMutationMutex.withLock {
            val existing = getFlashcardSchedule(serverKey, artifactId)
            val mergedCards = existing?.cards
                ?.filterNot { it.cardId == rating.cardId }
                .orEmpty() + rating
            saveFlashcardSchedule(
                serverKey = serverKey,
                schedule = FlashcardDeckSchedule(artifactId = artifactId, cards = mergedCards),
            )
        }
    }

    override suspend fun getDueReviews(serverKey: String): DueReviewQueue? = safeRead {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_DUE_REVIEWS) ?: return@safeRead null
        CacheJson.decodeFromString(DueReviewQueue.serializer(), snap.payloadJson)
    }

    override suspend fun saveDueReviews(serverKey: String, queue: DueReviewQueue) {
        val json = CacheJson.encodeToString(DueReviewQueue.serializer(), queue)
        if (!isWithinRowLimit(json)) return
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_DUE_REVIEWS, json, clock()))
    }

    override suspend fun getMemories(serverKey: String): List<MemoryView>? = safeRead {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_MEMORIES) ?: return@safeRead null
        CacheJson.decodeFromString(ListSerializer(MemoryView.serializer()), snap.payloadJson)
    }

    override suspend fun saveMemories(serverKey: String, memories: List<MemoryView>) {
        val json = CacheJson.encodeToString(ListSerializer(MemoryView.serializer()), memories)
        if (!isWithinRowLimit(json)) return
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_MEMORIES, json, clock()))
    }

    override suspend fun getGlobalMastery(serverKey: String): MasteryRecord? = safeRead {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_GLOBAL_MASTERY) ?: return@safeRead null
        CacheJson.decodeFromString(MasteryRecord.serializer(), snap.payloadJson)
    }

    override suspend fun saveGlobalMastery(serverKey: String, mastery: MasteryRecord) {
        val json = CacheJson.encodeToString(MasteryRecord.serializer(), mastery)
        if (!isWithinRowLimit(json)) return
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_GLOBAL_MASTERY, json, clock()))
    }

    override suspend fun getImports(serverKey: String): List<VaultImportView>? = safeRead {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_IMPORTS) ?: return@safeRead null
        CacheJson.decodeFromString(ListSerializer(VaultImportView.serializer()), snap.payloadJson)
    }

    override suspend fun saveImports(serverKey: String, imports: List<VaultImportView>) {
        val json = CacheJson.encodeToString(ListSerializer(VaultImportView.serializer()), imports)
        if (!isWithinRowLimit(json)) return
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_IMPORTS, json, clock()))
    }

    override suspend fun getImportGraph(serverKey: String, importId: String): NoteGraph? = safeRead {
        val entity = dao.getImportGraph(serverKey, importId) ?: return@safeRead null
        CacheJson.decodeFromString(NoteGraph.serializer(), entity.payloadJson)
    }

    override suspend fun saveImportGraph(serverKey: String, importId: String, graph: NoteGraph): Boolean {
        val json = CacheJson.encodeToString(NoteGraph.serializer(), graph)
        if (!isWithinRowLimit(json)) return false
        dao.upsertImportGraph(
            CachedImportGraphEntity(
                serverKey = serverKey,
                importId = importId,
                payloadJson = json,
                cachedAtMs = clock(),
            ),
        )
        return true
    }

    override suspend fun getNote(serverKey: String, noteId: String): NoteView? = safeRead {
        val entity = dao.getNote(serverKey, noteId) ?: return@safeRead null
        CacheJson.decodeFromString(NoteView.serializer(), entity.payloadJson)
    }

    override suspend fun saveNote(serverKey: String, note: NoteView): Boolean {
        val json = CacheJson.encodeToString(NoteView.serializer(), note)
        if (!isWithinRowLimit(json)) return false
        dao.upsertNote(
            CachedNoteEntity(
                serverKey = serverKey,
                noteId = note.id,
                importId = note.importId,
                title = note.title,
                path = note.path,
                payloadJson = json,
                cachedAtMs = clock(),
            ),
        )
        return true
    }

    override suspend fun searchCachedNotes(
        serverKey: String,
        importId: String,
        query: String,
    ): List<NoteSummary>? = withContext(ioDispatcher) {
        val graph = getImportGraph(serverKey, importId)
        val needle = query.trim().lowercase()
        val matchedById = linkedMapOf<String, NoteSummary>()
        var sawAnyCachedNote = false
        var offset = 0

        while (matchedById.size < MAX_NOTE_SEARCH_RESULTS) {
            currentCoroutineContext().ensureActive()
            val page = safeRead {
                dao.listNotesForImportPage(
                    serverKey = serverKey,
                    importId = importId,
                    limit = NOTE_SEARCH_PAGE_SIZE,
                    offset = offset,
                )
            } ?: break
            if (page.isEmpty()) break
            sawAnyCachedNote = true

            for (entity in page) {
                currentCoroutineContext().ensureActive()
                if (matchedById.size >= MAX_NOTE_SEARCH_RESULTS) break
                val titleOrPathMatched =
                    entity.title.lowercase().contains(needle) ||
                        entity.path.lowercase().contains(needle)
                if (titleOrPathMatched) {
                    matchedById[entity.noteId] = NoteSummary(
                        id = entity.noteId,
                        title = entity.title,
                        path = entity.path,
                    )
                    continue
                }
                val note = decodeOrNull {
                    CacheJson.decodeFromString(NoteView.serializer(), entity.payloadJson)
                } ?: continue
                if (note.body.lowercase().contains(needle) ||
                    note.tags.any { it.lowercase().contains(needle) }
                ) {
                    matchedById[note.id] = NoteSummary(id = note.id, title = note.title, path = note.path)
                }
            }

            if (page.size < NOTE_SEARCH_PAGE_SIZE) break
            offset += page.size
        }

        if (graph == null && !sawAnyCachedNote) return@withContext null

        if (graph != null && matchedById.size < MAX_NOTE_SEARCH_RESULTS) {
            for (node in graph.notes) {
                if (matchedById.size >= MAX_NOTE_SEARCH_RESULTS) break
                if (node.id !in matchedById && (
                        node.title.lowercase().contains(needle) ||
                            node.path.lowercase().contains(needle) ||
                            node.tags.any { it.lowercase().contains(needle) }
                    )
                ) {
                    matchedById[node.id] = NoteSummary(id = node.id, title = node.title, path = node.path)
                }
            }
        }
        matchedById.values.toList()
    }

    override suspend fun getModels(serverKey: String): ModelPickerState? = safeRead {
        val snap = dao.getSnapshot(serverKey, SNAPSHOT_MODELS) ?: return@safeRead null
        CacheJson.decodeFromString(ModelPickerState.serializer(), snap.payloadJson)
    }

    override suspend fun saveModels(serverKey: String, models: ModelPickerState) {
        val json = CacheJson.encodeToString(ModelPickerState.serializer(), models)
        if (!isWithinRowLimit(json)) return
        dao.upsertSnapshot(CachedSnapshotEntity(serverKey, SNAPSHOT_MODELS, json, clock()))
    }

    override fun observeCourseDownloads(serverKey: String): Flow<Map<String, CourseDownloadRecord>> =
        dao.observeCourseDownloads(serverKey).map { rows ->
            rows.associate { row ->
                row.courseId to CourseDownloadRecord(
                    courseId = row.courseId,
                    downloadedAtMs = row.downloadedAtMs,
                    lessonCount = row.lessonCount,
                    flashcardDeckCount = row.flashcardDeckCount,
                    noteCount = row.noteCount,
                    totalAvailableNotes = row.totalAvailableNotes,
                )
            }
        }

    override suspend fun getCourseDownload(serverKey: String, courseId: String): CourseDownloadRecord? {
        val row = dao.getCourseDownload(serverKey, courseId) ?: return null
        return CourseDownloadRecord(
            courseId = row.courseId,
            downloadedAtMs = row.downloadedAtMs,
            lessonCount = row.lessonCount,
            flashcardDeckCount = row.flashcardDeckCount,
            noteCount = row.noteCount,
            totalAvailableNotes = row.totalAvailableNotes,
        )
    }

    override suspend fun saveCourseDownload(serverKey: String, record: CourseDownloadRecord) {
        dao.upsertCourseDownload(
            CachedCourseDownloadEntity(
                serverKey = serverKey,
                courseId = record.courseId,
                downloadedAtMs = record.downloadedAtMs,
                lessonCount = record.lessonCount,
                flashcardDeckCount = record.flashcardDeckCount,
                noteCount = record.noteCount,
                totalAvailableNotes = record.totalAvailableNotes,
            ),
        )
    }

    private inline fun <T> decodeOrNull(block: () -> T): T? = try {
        block()
    } catch (_: Exception) {
        null
    }

    private inline fun <T> safeRead(block: () -> T?): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private fun isWithinRowLimit(json: String): Boolean =
        json.toByteArray(Charsets.UTF_8).size <= MAX_CACHED_ROW_BYTES

    companion object {
        // Keep individual cached rows safely below Android's 2 MB SQLite CursorWindow limit.
        internal const val MAX_CACHED_ROW_BYTES = 1_500_000
        internal const val NOTE_SEARCH_PAGE_SIZE = 25
        internal const val MAX_NOTE_SEARCH_RESULTS = 100
        private const val SNAPSHOT_COURSES = "courses_list"
        private const val SNAPSHOT_SESSIONS = "sessions_list"
        private const val SNAPSHOT_DUE_REVIEWS = "due_reviews"
        private const val SNAPSHOT_MEMORIES = "memories_list"
        private const val SNAPSHOT_GLOBAL_MASTERY = "global_mastery"
        private const val SNAPSHOT_IMPORTS = "imports_list"
        private const val SNAPSHOT_MODELS = "models"
        private const val SOURCE_LESSON = "lesson"
        private const val SOURCE_SESSION = "session"

        private fun sessionMessagesMarkerKey(sessionId: String): String = "messages:$sessionId"
    }
}
