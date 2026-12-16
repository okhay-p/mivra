package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ChatStreamEvent
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.DueFlashcardsSummary
import com.okhayp.mivra.data.DueReviewQueue
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.data.ModelSelection
import com.okhayp.mivra.data.NoteGraph
import com.okhayp.mivra.data.NoteGraphView
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.RoadmapView
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.SourceView
import com.okhayp.mivra.data.StartDrillResponse
import com.okhayp.mivra.data.StartReviewResponse
import com.okhayp.mivra.data.VaultImportView
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.UiMessage
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.onEach
import kotlinx.serialization.json.JsonElement

/**
 * Read-through cache decorator over [MivraChatClient] & [MivraLearningClient] (ADR-020, issue #204).
 *
 * - Caches visited items automatically in [OfflineCacheStore] (Room SQLite).
 * - Serves frozen lessons (`status == "finished"`) indefinitely from cache without a network round-trip.
 * - Falls back to cached data when offline or when a transport failure occurs.
 * - Blocks all write operations when offline with a clear user-facing error message.
 */
class CachingMivraClient(
    private val chatDelegate: MivraChatClient,
    private val learningDelegate: MivraLearningClient,
    private val cache: OfflineCacheStore,
    private val isOffline: () -> Boolean,
    private val onNetworkFailure: () -> Unit = {},
    private val onNetworkSuccess: () -> Unit = {},
) : MivraChatClient, MivraLearningClient {

    // -----------------------------------------------------------------------
    // Sessions & Chat
    // -----------------------------------------------------------------------

    override suspend fun listSessions(connection: ServerConnection): ApiResult<List<SessionSummary>> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { chatDelegate.listSessions(connection) },
            readCache = { cache.getSessions(key) },
            writeCache = { cache.saveSessions(key, it) },
            offlineMissMessage = "Offline — no cached chats available yet.",
        )
    }

    override suspend fun createSession(
        connection: ServerConnection,
        title: String?,
    ): ApiResult<SessionSummary> {
        if (isOffline()) return offlineWriteFailure("start a new chat")
        val result = chatDelegate.createSession(connection, title)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.upsertSession(serverCacheKey(connection.url), result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun renameSession(
        connection: ServerConnection,
        sessionId: String,
        title: String,
    ): ApiResult<SessionSummary> {
        if (isOffline()) return offlineWriteFailure("rename chats")
        val result = chatDelegate.renameSession(connection, sessionId, title)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.upsertSession(serverCacheKey(connection.url), result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun deleteSession(
        connection: ServerConnection,
        sessionId: String,
    ): ApiResult<Unit> {
        if (isOffline()) return offlineWriteFailure("delete chats")
        val result = chatDelegate.deleteSession(connection, sessionId)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.deleteSession(serverCacheKey(connection.url), sessionId)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun listMessages(
        connection: ServerConnection,
        sessionId: String,
    ): ApiResult<List<UiMessage>> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { chatDelegate.listMessages(connection, sessionId) },
            readCache = { cache.getMessages(key, sessionId) },
            writeCache = { cache.saveMessages(key, sessionId, it) },
            offlineMissMessage = "Offline — this chat hasn't been cached on this device yet.",
        )
    }

    override suspend fun stopChat(
        connection: ServerConnection,
        sessionId: String,
        messageId: String,
    ): ApiResult<Unit> {
        if (isOffline()) return offlineWriteFailure("stop replies")
        val result = chatDelegate.stopChat(connection, sessionId, messageId)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun listModels(connection: ServerConnection): ApiResult<ModelPickerState> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { chatDelegate.listModels(connection) },
            readCache = { cache.getModels(key) },
            writeCache = { cache.saveModels(key, it) },
            offlineMissMessage = "Offline — model list unavailable.",
        )
    }

    override suspend fun selectModel(
        connection: ServerConnection,
        selection: ModelSelection,
    ): ApiResult<ModelSelection> {
        if (isOffline()) return offlineWriteFailure("change the model")
        val result = chatDelegate.selectModel(connection, selection)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override fun streamChat(
        connection: ServerConnection,
        sessionId: String,
        userMessage: UiMessage,
    ): Flow<ChatStreamEvent> {
        if (isOffline()) {
            return flowOf(
                ChatStreamEvent.Failure(
                    message = "Offline — reconnect to your Mivra server to send messages.",
                ),
            )
        }
        return chatDelegate.streamChat(connection, sessionId, userMessage).onEach { event ->
            when (event) {
                is ChatStreamEvent.Failure -> {
                    if (event.statusCode == null && !event.isAuthError) {
                        onNetworkFailure()
                    }
                }
                is ChatStreamEvent.Chunk, is ChatStreamEvent.ContinuationOpened -> onNetworkSuccess()
                ChatStreamEvent.Closed -> Unit
            }
        }
    }

    override fun streamContinuation(
        connection: ServerConnection,
        sessionId: String,
    ): Flow<ChatStreamEvent> {
        if (isOffline()) return flowOf(ChatStreamEvent.Closed)
        return chatDelegate.streamContinuation(connection, sessionId).onEach { event ->
            when (event) {
                is ChatStreamEvent.Failure -> {
                    if (event.statusCode == null && !event.isAuthError) {
                        onNetworkFailure()
                    }
                }
                is ChatStreamEvent.Chunk, is ChatStreamEvent.ContinuationOpened -> onNetworkSuccess()
                ChatStreamEvent.Closed -> Unit
            }
        }
    }

    // -----------------------------------------------------------------------
    // Courses & Lessons
    // -----------------------------------------------------------------------

    override suspend fun listCourses(connection: ServerConnection): ApiResult<List<CourseSummaryView>> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.listCourses(connection) },
            readCache = { cache.getCourses(key) },
            writeCache = { cache.saveCourses(key, it) },
            offlineMissMessage = "Offline — no cached courses available yet.",
        )
    }

    override suspend fun getCourse(connection: ServerConnection, courseId: String): ApiResult<CourseView> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getCourse(connection, courseId) },
            readCache = { cache.getCourse(key, courseId) },
            writeCache = { cache.saveCourse(key, it) },
            offlineMissMessage = "Offline — this course hasn't been cached on this device yet.",
        )
    }

    override suspend fun listCourseLessons(
        connection: ServerConnection,
        courseId: String,
    ): ApiResult<CourseLessonsView> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.listCourseLessons(connection, courseId) },
            readCache = { cache.getCourseLessons(key, courseId) },
            writeCache = { cache.saveCourseLessons(key, courseId, it) },
            offlineMissMessage = "Offline — this course's lesson list isn't cached yet.",
        )
    }

    override suspend fun getCourseMastery(
        connection: ServerConnection,
        courseId: String,
    ): ApiResult<MasteryRecord> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getCourseMastery(connection, courseId) },
            readCache = { cache.getCourseMastery(key, courseId) },
            writeCache = { cache.saveCourseMastery(key, courseId, it) },
            offlineMissMessage = "Offline — course mastery isn't cached yet.",
        )
    }

    override suspend fun startLesson(
        connection: ServerConnection,
        courseId: String,
        topicId: String,
    ): ApiResult<LessonResponse> {
        if (isOffline()) return offlineWriteFailure("generate new lessons")
        val result = learningDelegate.startLesson(connection, courseId, topicId)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.saveLesson(serverCacheKey(connection.url), result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun getLesson(
        connection: ServerConnection,
        lessonId: String,
        after: String?,
    ): ApiResult<LessonResponse> {
        val key = serverCacheKey(connection.url)
        val cached = cache.getLesson(key, lessonId)
        // Frozen lessons are immutable (ADR-011, ADR-020): serve indefinitely from Room cache.
        if (cached != null && cached.isFrozen) {
            return ApiResult.Success(cached.response, fromCache = true)
        }
        if (isOffline()) {
            return cached?.let { ApiResult.Success(it.response, fromCache = true) }
                ?: ApiResult.Failure("Offline — this lesson hasn't been cached on this device yet.")
        }
        return when (val result = learningDelegate.getLesson(connection, lessonId, after = after)) {
            is ApiResult.Success -> {
                onNetworkSuccess()
                cache.saveLesson(key, result.data)
                result
            }
            is ApiResult.Failure -> {
                if (result.isTransportFailure()) {
                    onNetworkFailure()
                    if (cached != null) {
                        return ApiResult.Success(cached.response, fromCache = true)
                    }
                }
                result
            }
        }
    }

    override suspend fun finishLesson(
        connection: ServerConnection,
        lessonId: String,
    ): ApiResult<LessonResponse> {
        if (isOffline()) return offlineWriteFailure("finish lessons")
        val result = learningDelegate.finishLesson(connection, lessonId)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.saveLesson(serverCacheKey(connection.url), result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun retryLesson(
        connection: ServerConnection,
        lessonId: String,
    ): ApiResult<LessonResponse> {
        if (isOffline()) return offlineWriteFailure("retry lesson generation")
        val result = learningDelegate.retryLesson(connection, lessonId)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.saveLesson(serverCacheKey(connection.url), result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun undoSyllabusChange(
        connection: ServerConnection,
        courseId: String,
        version: Int,
    ): ApiResult<CourseView> {
        if (isOffline()) return offlineWriteFailure("undo syllabus changes")
        val result = learningDelegate.undoSyllabusChange(connection, courseId, version)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.saveCourse(serverCacheKey(connection.url), result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun submitArtifactAttempt(
        connection: ServerConnection,
        artifactId: String,
        answer: JsonElement,
    ): ApiResult<ArtifactView> {
        if (isOffline()) return offlineWriteFailure("submit answers")
        val result = learningDelegate.submitArtifactAttempt(connection, artifactId, answer)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.saveArtifact(
                serverKey = serverCacheKey(connection.url),
                artifact = result.data,
                sourceType = "attempt",
                sourceId = artifactId,
            )
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    // -----------------------------------------------------------------------
    // Reviews & Flashcards
    // -----------------------------------------------------------------------

    override suspend fun getDueReviews(connection: ServerConnection): ApiResult<DueReviewQueue> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getDueReviews(connection) },
            readCache = { cache.getDueReviews(key) },
            writeCache = { cache.saveDueReviews(key, it) },
            offlineMissMessage = "Offline — due reviews haven't been cached yet.",
        )
    }

    override suspend fun startReview(
        connection: ServerConnection,
        concepts: List<String>?,
    ): ApiResult<StartReviewResponse> {
        if (isOffline()) return offlineWriteFailure("start a tutor review session")
        val result = learningDelegate.startReview(connection, concepts)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.upsertSession(serverCacheKey(connection.url), result.data.session)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun startDrill(
        connection: ServerConnection,
        prerequisite: String,
        concept: String,
    ): ApiResult<StartDrillResponse> {
        if (isOffline()) return offlineWriteFailure("start a prerequisite drill")
        val result = learningDelegate.startDrill(connection, prerequisite, concept)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.upsertSession(serverCacheKey(connection.url), result.data.session)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun getFlashcardSchedule(
        connection: ServerConnection,
        artifactId: String,
    ): ApiResult<FlashcardDeckSchedule> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getFlashcardSchedule(connection, artifactId) },
            readCache = { cache.getFlashcardSchedule(key, artifactId) },
            writeCache = { cache.saveFlashcardSchedule(key, it) },
            offlineMissMessage = "Offline — flashcard schedule isn't cached yet.",
        )
    }

    override suspend fun rateFlashcard(
        connection: ServerConnection,
        artifactId: String,
        cardId: String,
        rating: String,
    ): ApiResult<FlashcardSchedule> {
        if (isOffline()) return offlineWriteFailure("save flashcard ratings")
        val result = learningDelegate.rateFlashcard(connection, artifactId, cardId, rating)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
            cache.upsertFlashcardRating(serverCacheKey(connection.url), artifactId, result.data)
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    // -----------------------------------------------------------------------
    // Notes & Memory
    // -----------------------------------------------------------------------

    override suspend fun listMemories(connection: ServerConnection): ApiResult<List<MemoryView>> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.listMemories(connection) },
            readCache = { cache.getMemories(key) },
            writeCache = { cache.saveMemories(key, it) },
            offlineMissMessage = "Offline — memories haven't been cached yet.",
        )
    }

    override suspend fun getMastery(connection: ServerConnection): ApiResult<MasteryRecord> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getMastery(connection) },
            readCache = { cache.getGlobalMastery(key) },
            writeCache = { cache.saveGlobalMastery(key, it) },
            offlineMissMessage = "Offline — mastery summary hasn't been cached yet.",
        )
    }

    override suspend fun listImports(connection: ServerConnection): ApiResult<List<VaultImportView>> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.listImports(connection) },
            readCache = { cache.getImports(key) },
            writeCache = { cache.saveImports(key, it) },
            offlineMissMessage = "Offline — note vaults haven't been cached yet.",
        )
    }

    override suspend fun getImportGraph(
        connection: ServerConnection,
        importId: String,
    ): ApiResult<NoteGraph> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getImportGraph(connection, importId) },
            readCache = { cache.getImportGraph(key, importId) },
            writeCache = { cache.saveImportGraph(key, importId, it) },
            offlineMissMessage = "Offline — this vault's notes haven't been cached yet.",
        )
    }

    override suspend fun findImportNotes(
        connection: ServerConnection,
        importId: String,
        query: String,
    ): ApiResult<List<NoteSummary>> {
        val key = serverCacheKey(connection.url)
        if (isOffline()) {
            val local = cache.searchCachedNotes(key, importId, query)
            return if (local != null) {
                ApiResult.Success(local, fromCache = true)
            } else {
                ApiResult.Failure("Offline — no cached notes to search in this vault.")
            }
        }
        return when (val result = learningDelegate.findImportNotes(connection, importId, query)) {
            is ApiResult.Success -> {
                onNetworkSuccess()
                result
            }
            is ApiResult.Failure -> {
                if (result.isTransportFailure()) {
                    onNetworkFailure()
                    val local = cache.searchCachedNotes(key, importId, query)
                    if (local != null) return ApiResult.Success(local, fromCache = true)
                }
                result
            }
        }
    }

    override suspend fun getNote(connection: ServerConnection, noteId: String): ApiResult<NoteView> {
        val key = serverCacheKey(connection.url)
        return readThrough(
            fetch = { learningDelegate.getNote(connection, noteId) },
            readCache = { cache.getNote(key, noteId) },
            writeCache = { cache.saveNote(key, it) },
            offlineMissMessage = "Offline — this note hasn't been cached on this device yet.",
        )
    }

    override suspend fun getDueFlashcards(
        connection: ServerConnection,
    ): ApiResult<DueFlashcardsSummary> = onlineOnlyRead(
        offlineMessage = "Offline — reconnect to check due flashcards.",
        fetch = { learningDelegate.getDueFlashcards(connection) },
    )

    override suspend fun getImportGraphView(
        connection: ServerConnection,
        importId: String,
        mode: String,
        focus: String?,
        depth: Int,
        tag: String?,
        folder: String?,
    ): ApiResult<NoteGraphView> = onlineOnlyRead(
        offlineMessage = "Offline — reconnect to load the notes graph.",
        fetch = { learningDelegate.getImportGraphView(connection, importId, mode, focus, depth, tag, folder) },
    )

    override suspend fun getConceptGraphView(
        connection: ServerConnection,
        mode: String,
        focus: String?,
        depth: Int,
    ): ApiResult<NoteGraphView> = onlineOnlyRead(
        offlineMessage = "Offline — reconnect to load the concept graph.",
        fetch = { learningDelegate.getConceptGraphView(connection, mode, focus, depth) },
    )

    override suspend fun getRoadmap(
        connection: ServerConnection,
        roadmapId: String,
    ): ApiResult<RoadmapView> = onlineOnlyRead(
        offlineMessage = "Offline — reconnect to view this roadmap.",
        fetch = { learningDelegate.getRoadmap(connection, roadmapId) },
    )

    override suspend fun getSessionRoadmap(
        connection: ServerConnection,
        sessionId: String,
    ): ApiResult<RoadmapView> = onlineOnlyRead(
        offlineMessage = "Offline — reconnect to view this roadmap.",
        fetch = { learningDelegate.getSessionRoadmap(connection, sessionId) },
    )

    override suspend fun listSources(connection: ServerConnection): ApiResult<List<SourceView>> = onlineOnlyRead(
        offlineMessage = "Offline — reconnect to browse the Source Library.",
        fetch = { learningDelegate.listSources(connection) },
    )

    override suspend fun createTextSource(
        connection: ServerConnection,
        title: String?,
        content: String,
        kind: String,
        sessionId: String?,
    ): ApiResult<SourceView> {
        if (isOffline()) return offlineWriteFailure("save shared text to Sources")
        val result = learningDelegate.createTextSource(connection, title, content, kind, sessionId)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    override suspend fun uploadSourceFile(
        connection: ServerConnection,
        filename: String,
        mimeType: String,
        bytes: ByteArray,
    ): ApiResult<SourceView> {
        if (isOffline()) return offlineWriteFailure("upload shared files to Sources")
        val result = learningDelegate.uploadSourceFile(connection, filename, mimeType, bytes)
        if (result is ApiResult.Success) {
            onNetworkSuccess()
        } else if (result.isTransportFailure()) {
            onNetworkFailure()
        }
        return result
    }

    private suspend fun <T> onlineOnlyRead(
        offlineMessage: String,
        fetch: suspend () -> ApiResult<T>,
    ): ApiResult<T> {
        if (isOffline()) return ApiResult.Failure(offlineMessage)
        return when (val result = fetch()) {
            is ApiResult.Success -> {
                onNetworkSuccess()
                result
            }
            is ApiResult.Failure -> {
                if (result.isTransportFailure()) onNetworkFailure()
                result
            }
        }
    }

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    private suspend fun <T> readThrough(
        fetch: suspend () -> ApiResult<T>,
        readCache: suspend () -> T?,
        writeCache: suspend (T) -> Unit,
        offlineMissMessage: String,
    ): ApiResult<T> {
        if (isOffline()) {
            val cached = readCache()
            return if (cached != null) {
                ApiResult.Success(cached, fromCache = true)
            } else {
                ApiResult.Failure(offlineMissMessage)
            }
        }
        return when (val result = fetch()) {
            is ApiResult.Success -> {
                onNetworkSuccess()
                writeCache(result.data)
                result
            }
            is ApiResult.Failure -> {
                if (result.isTransportFailure()) {
                    onNetworkFailure()
                    val cached = readCache()
                    if (cached != null) {
                        return ApiResult.Success(cached, fromCache = true)
                    }
                }
                result
            }
        }
    }

    private fun offlineWriteFailure(action: String): ApiResult.Failure =
        ApiResult.Failure("Offline — reconnect to your Mivra server to $action.")

    private fun ApiResult<*>.isTransportFailure(): Boolean =
        this is ApiResult.Failure && statusCode == null && !isAuthError
}
