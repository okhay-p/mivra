package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ChatStreamEvent
import com.okhayp.mivra.data.CourseLessonStub
import com.okhayp.mivra.data.CourseLessonTopicRow
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.DueFlashcardsSummary
import com.okhayp.mivra.data.DueReviewItem
import com.okhayp.mivra.data.DueReviewQueue
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.LessonProseSection
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.LessonView
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.data.ModelSelection
import com.okhayp.mivra.data.NoteGraph
import com.okhayp.mivra.data.NoteGraphNote
import com.okhayp.mivra.data.NoteGraphView
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.RoadmapView
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.SourceView
import com.okhayp.mivra.data.StartDrillResponse
import com.okhayp.mivra.data.StartReviewResponse
import com.okhayp.mivra.data.SyllabusTopic
import com.okhayp.mivra.data.SyllabusView
import com.okhayp.mivra.data.VaultImportView
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.Flashcard
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckSpec
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import com.okhayp.mivra.ui.chat.ChatViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CachingMivraClientTest {

    private val connA = ServerConnection(url = "https://mivra-a.example.ts.net", token = "token-a")
    private val connB = ServerConnection(url = "https://mivra-b.example.ts.net", token = "token-b")

    @Test
    fun `auto caches visited items and serves them offline`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient()
        var offline = false
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { offline },
        )

        // Visit items while online
        assertTrue(client.listCourses(connA) is ApiResult.Success)
        assertTrue(client.getCourse(connA, "c1") is ApiResult.Success)
        assertTrue(client.listCourseLessons(connA, "c1") is ApiResult.Success)
        assertTrue(client.getLesson(connA, "l-active") is ApiResult.Success)
        assertTrue(client.listSessions(connA) is ApiResult.Success)
        assertTrue(client.listMessages(connA, "s1") is ApiResult.Success)
        assertTrue(client.getFlashcardSchedule(connA, "deck-1") is ApiResult.Success)
        assertTrue(client.getDueReviews(connA) is ApiResult.Success)
        assertTrue(client.listMemories(connA) is ApiResult.Success)
        assertTrue(client.getMastery(connA) is ApiResult.Success)
        assertTrue(client.listImports(connA) is ApiResult.Success)
        assertTrue(client.getImportGraph(connA, "imp1") is ApiResult.Success)
        assertTrue(client.getNote(connA, "n1") is ApiResult.Success)

        // Verify ArtifactView payloads from lesson & chat were extracted into artifact cache
        val keyA = serverCacheKey(connA.url)
        assertNotNull(store.getArtifact(keyA, "deck-1"))
        assertNotNull(store.getArtifact(keyA, "chat-deck-1"))

        // Go offline: every visited item is served from cache with zero network calls
        offline = true
        val callsBefore = remote.totalCalls

        val courses = (client.listCourses(connA) as ApiResult.Success).data
        assertEquals(1, courses.size)
        val course = (client.getCourse(connA, "c1") as ApiResult.Success).data
        assertEquals("Learn Algorithms", course.goal)
        val lesson = (client.getLesson(connA, "l-active") as ApiResult.Success).data
        assertEquals("l-active", lesson.lesson.id)
        val messages = (client.listMessages(connA, "s1") as ApiResult.Success).data
        assertEquals(1, messages.size)
        val schedule = (client.getFlashcardSchedule(connA, "deck-1") as ApiResult.Success).data
        assertEquals("deck-1", schedule.artifactId)
        val note = (client.getNote(connA, "n1") as ApiResult.Success).data
        assertEquals("Graph Traversal", note.title)

        // Offline local search over cached notes works too
        val search = (client.findImportNotes(connA, "imp1", "traversal") as ApiResult.Success).data
        assertEquals(listOf("n1"), search.map { it.id })

        assertEquals(callsBefore, remote.totalCalls)

        // Uncached server B does not receive server A's cached data
        assertTrue(client.listCourses(connB) is ApiResult.Failure)

        // Case-sensitive server paths stay isolated in cache
        val connUpper = ServerConnection(url = "https://example.org/A", token = "token-1")
        val connLower = ServerConnection(url = "https://example.org/a", token = "token-2")
        offline = false
        assertTrue(client.listCourses(connUpper) is ApiResult.Success)
        offline = true
        assertTrue(client.listCourses(connUpper) is ApiResult.Success)
        assertTrue(client.listCourses(connLower) is ApiResult.Failure)
    }

    @Test
    fun `frozen lessons are served indefinitely from cache without hitting network`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient()
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
        )

        // First fetch hits remote and caches frozen lesson
        val first = client.getLesson(connA, "l-frozen") as ApiResult.Success
        assertTrue(first.data.lesson.isFrozen)
        assertEquals(1, remote.lessonFetchCounts["l-frozen"])

        // Subsequent fetches while still online serve directly from Room cache (no network call)
        val second = client.getLesson(connA, "l-frozen") as ApiResult.Success
        assertEquals(first.data, second.data)
        assertEquals(1, remote.lessonFetchCounts["l-frozen"])

        // Non-frozen lesson still refreshes from network when online
        client.getLesson(connA, "l-active")
        client.getLesson(connA, "l-active")
        assertEquals(2, remote.lessonFetchCounts["l-active"])
    }

    @Test
    fun `falls back to cache on transport failure but not on auth errors`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient()
        var failureCallbacks = 0
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
            onNetworkFailure = { failureCallbacks += 1 },
        )

        // Prime cache
        assertTrue(client.getNote(connA, "n1") is ApiResult.Success)

        // Simulate transport failure (statusCode == null)
        remote.failWith = ApiResult.Failure("Connection timed out", statusCode = null, isAuthError = false)
        val fallback = client.getNote(connA, "n1")
        assertTrue(fallback is ApiResult.Success)
        assertEquals("Graph Traversal", (fallback as ApiResult.Success).data.title)
        assertEquals(1, failureCallbacks)

        // Simulate HTTP 401 auth error: must NOT silently return stale cache
        remote.failWith = ApiResult.Failure("Unauthorized", statusCode = 401, isAuthError = true)
        val authFail = client.getNote(connA, "n1")
        assertTrue(authFail is ApiResult.Failure)
        assertTrue((authFail as ApiResult.Failure).isAuthError)
    }

    @Test
    fun `all write operations are blocked when offline`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient()
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { true },
        )

        assertTrue(client.createSession(connA, "New") is ApiResult.Failure)
        assertTrue(client.renameSession(connA, "s1", "Renamed") is ApiResult.Failure)
        assertTrue(client.deleteSession(connA, "s1") is ApiResult.Failure)
        assertTrue(client.stopChat(connA, "s1", "m1") is ApiResult.Failure)
        assertTrue(client.selectModel(connA, ModelSelection("gpt-5")) is ApiResult.Failure)
        assertTrue(client.startLesson(connA, "c1", "t1") is ApiResult.Failure)
        assertTrue(client.finishLesson(connA, "l-active") is ApiResult.Failure)
        assertTrue(client.retryLesson(connA, "l-active") is ApiResult.Failure)
        assertTrue(client.undoSyllabusChange(connA, "c1", 2) is ApiResult.Failure)
        assertTrue(client.submitArtifactAttempt(connA, "a1", JsonPrimitive(0)) is ApiResult.Failure)
        assertTrue(client.startReview(connA, listOf("bfs")) is ApiResult.Failure)
        assertTrue(client.startDrill(connA, "trees", "graphs") is ApiResult.Failure)
        assertTrue(client.rateFlashcard(connA, "deck-1", "card-1", "good") is ApiResult.Failure)

        val streamEvent = client.streamChat(
            connA,
            "s1",
            UiMessage(id = "u1", role = UiMessageRole.User, parts = listOf(UiMessagePart.Text(text = "hi"))),
        ).first()
        assertTrue(streamEvent is ChatStreamEvent.Failure)

        assertEquals(0, remote.totalCalls)
    }

    @Test
    fun `mutations update cache when online`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient()
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
        )

        val key = serverCacheKey(connA.url)
        client.listSessions(connA)
        client.listMessages(connA, "s1")
        assertNotNull(store.getMessages(key, "s1"))

        // Deleting a session evicts it and its messages from cache
        assertTrue(client.deleteSession(connA, "s1") is ApiResult.Success)
        assertNull(store.getMessages(key, "s1"))
        assertTrue(store.getSessions(key).orEmpty().none { it.id == "s1" })

        // Rating a flashcard updates the cached schedule
        assertTrue(client.rateFlashcard(connA, "deck-1", "card-1", "easy") is ApiResult.Success)
        val cachedSchedule = store.getFlashcardSchedule(key, "deck-1")
        assertEquals("easy", cachedSchedule?.cards?.firstOrNull { it.cardId == "card-1" }?.rating)

        // Finishing a lesson caches it as frozen
        assertTrue(client.finishLesson(connA, "l-active") is ApiResult.Success)
        assertEquals(true, store.getLesson(key, "l-active")?.isFrozen)
    }

    @Test
    fun `streaming chat transport failure reports network failure to reachability monitor`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient().apply {
            streamChatEvent = ChatStreamEvent.Failure("Lost connection", statusCode = null, isAuthError = false)
        }
        var failures = 0
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
            onNetworkFailure = { failures += 1 },
        )

        val event = client.streamChat(
            connA,
            "s1",
            UiMessage(id = "u1", role = UiMessageRole.User, parts = listOf(UiMessagePart.Text(text = "hi"))),
        ).first()
        assertTrue(event is ChatStreamEvent.Failure)
        assertEquals(1, failures)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `stale cached message refresh after streaming does not discard newly streamed reply`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(dispatcher)
        try {
            val store = InMemoryOfflineCacheStore()
            val remote = FakeRemoteClient()
            val client = CachingMivraClient(
                chatDelegate = remote,
                learningDelegate = remote,
                cache = store,
                isOffline = { false },
            )
            var nextId = 0
            val vm = ChatViewModel(apiClient = client, idGenerator = { "gen-${++nextId}" })
            val session = SessionSummary("s1", "Course Chat", "2026-01-01", "2026-01-02", courseId = "c1")

            // 1. Open session online: primes cache with 1 initial message
            vm.openSession(connA, session)
            advanceUntilIdle()
            assertEquals(1, vm.uiState.value.messages.size)

            // 2. Stream succeeds, then listMessages hits a transport failure (falls back to stale 1-message cache)
            remote.streamChatFlow = flow {
                emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.Start(messageId = "a-new")))
                emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextStart(id = "t1")))
                emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta(id = "t1", delta = "Fresh answer")))
                emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextEnd(id = "t1")))
                emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.Finish()))
                emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.Done))
                remote.failWith = ApiResult.Failure("Connection dropped", statusCode = null)
            }

            vm.onComposerChanged("Follow-up question")
            vm.sendMessage()
            advanceUntilIdle()

            // Newly sent user message + streamed assistant reply must remain visible (3 messages total, not 1)
            assertEquals(3, vm.uiState.value.messages.size)
            val lastText = vm.uiState.value.messages.last().parts
                .filterIsInstance<UiMessagePart.Text>()
                .joinToString("") { it.text }
            assertEquals("Fresh answer", lastText)
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test
    fun `delegates v2 roadmap, graph, due flashcards online and blocks share writes offline`() = runTest {
        val remote = FakeRemoteClient()
        val cache = InMemoryOfflineCacheStore()
        var offline = false
        val client = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = cache,
            isOffline = { offline },
        )
        val conn = ServerConnection(url = "https://mivra.example.com", token = "secret")

        assertTrue(client.getRoadmap(conn, "rm-1") is ApiResult.Success<*>)
        assertTrue(client.getConceptGraphView(conn) is ApiResult.Success<*>)
        assertTrue(client.getImportGraphView(conn, "imp1") is ApiResult.Success<*>)
        assertTrue(client.getDueFlashcards(conn) is ApiResult.Success<*>)
        assertTrue(client.createTextSource(conn, "Title", "Some content over twenty chars") is ApiResult.Success<*>)
        assertTrue(client.uploadSourceFile(conn, "doc.pdf", "application/pdf", "%PDF".toByteArray()) is ApiResult.Success<*>)

        offline = true
        val offlineText = client.createTextSource(conn, "Title", "Some content over twenty chars")
        assertTrue(offlineText is ApiResult.Failure && offlineText.message.contains("Offline"))
        val offlineFile = client.uploadSourceFile(conn, "doc.pdf", "application/pdf", "%PDF".toByteArray())
        assertTrue(offlineFile is ApiResult.Failure && offlineFile.message.contains("Offline"))
        val offlineRoadmap = client.getRoadmap(conn, "rm-1")
        assertTrue(offlineRoadmap is ApiResult.Failure && offlineRoadmap.message.contains("Offline"))
    }
}

internal class InMemoryOfflineCacheStore(
    private val clock: () -> Long = { 1_000L },
) : OfflineCacheStore {
    private val coursesList = mutableMapOf<String, List<CourseSummaryView>>()
    private val courseDetails = mutableMapOf<Pair<String, String>, CourseView>()
    private val courseLessons = mutableMapOf<Pair<String, String>, CourseLessonsView>()
    private val courseMastery = mutableMapOf<Pair<String, String>, MasteryRecord>()
    private val lessons = mutableMapOf<Pair<String, String>, CachedLessonRecord>()
    private val sessions = mutableMapOf<String, MutableList<SessionSummary>>()
    private val messages = mutableMapOf<Pair<String, String>, List<UiMessage>>()
    private val artifacts = mutableMapOf<Pair<String, String>, ArtifactView>()
    private val flashcardSchedules = mutableMapOf<Pair<String, String>, FlashcardDeckSchedule>()
    private val dueReviews = mutableMapOf<String, DueReviewQueue>()
    private val memories = mutableMapOf<String, List<MemoryView>>()
    private val globalMastery = mutableMapOf<String, MasteryRecord>()
    private val imports = mutableMapOf<String, List<VaultImportView>>()
    private val importGraphs = mutableMapOf<Pair<String, String>, NoteGraph>()
    private val notes = mutableMapOf<Pair<String, String>, NoteView>()
    private val models = mutableMapOf<String, ModelPickerState>()
    private val downloadsFlow = MutableStateFlow<Map<String, Map<String, CourseDownloadRecord>>>(emptyMap())
    var rejectNoteIds: Set<String> = emptySet()
    var rejectImportGraphIds: Set<String> = emptySet()

    override suspend fun getCourses(serverKey: String) = coursesList[serverKey]
    override suspend fun saveCourses(serverKey: String, courses: List<CourseSummaryView>) {
        coursesList[serverKey] = courses
    }

    override suspend fun getCourse(serverKey: String, courseId: String) = courseDetails[serverKey to courseId]
    override suspend fun saveCourse(serverKey: String, course: CourseView) {
        courseDetails[serverKey to course.id] = course
    }

    override suspend fun getCourseLessons(serverKey: String, courseId: String) = courseLessons[serverKey to courseId]
    override suspend fun saveCourseLessons(serverKey: String, courseId: String, lessons: CourseLessonsView) {
        courseLessons[serverKey to courseId] = lessons
    }

    override suspend fun getCourseMastery(serverKey: String, courseId: String) = courseMastery[serverKey to courseId]
    override suspend fun saveCourseMastery(serverKey: String, courseId: String, mastery: MasteryRecord) {
        courseMastery[serverKey to courseId] = mastery
    }

    override suspend fun getLesson(serverKey: String, lessonId: String) = lessons[serverKey to lessonId]
    override suspend fun saveLesson(serverKey: String, response: LessonResponse) {
        lessons[serverKey to response.lesson.id] = CachedLessonRecord(
            response = response,
            isFrozen = response.lesson.isFrozen,
            cachedAtMs = clock(),
        )
        response.lesson.sections.filterIsInstance<LessonArtifactSection>().forEach {
            artifacts[serverKey to it.artifact.id] = it.artifact
        }
    }

    override suspend fun getSessions(serverKey: String) = sessions[serverKey]?.toList()
    override suspend fun saveSessions(serverKey: String, sessions: List<SessionSummary>) {
        this.sessions[serverKey] = sessions.toMutableList()
    }

    override suspend fun upsertSession(serverKey: String, session: SessionSummary) {
        val list = sessions.getOrPut(serverKey) { mutableListOf() }
        list.removeAll { it.id == session.id }
        list.add(0, session)
    }

    override suspend fun deleteSession(serverKey: String, sessionId: String) {
        sessions[serverKey]?.removeAll { it.id == sessionId }
        messages.remove(serverKey to sessionId)
    }

    override suspend fun getMessages(serverKey: String, sessionId: String) = messages[serverKey to sessionId]
    override suspend fun saveMessages(serverKey: String, sessionId: String, messages: List<UiMessage>) {
        this.messages[serverKey to sessionId] = messages
        messages.flatMap { it.parts }.filterIsInstance<UiMessagePart.DataArtifact>().forEach {
            artifacts[serverKey to it.data.id] = it.data
        }
    }

    override suspend fun getArtifact(serverKey: String, artifactId: String) = artifacts[serverKey to artifactId]
    override suspend fun saveArtifact(serverKey: String, artifact: ArtifactView, sourceType: String, sourceId: String) {
        artifacts[serverKey to artifact.id] = artifact
    }

    override suspend fun getFlashcardSchedule(serverKey: String, artifactId: String) =
        flashcardSchedules[serverKey to artifactId]

    override suspend fun saveFlashcardSchedule(serverKey: String, schedule: FlashcardDeckSchedule) {
        flashcardSchedules[serverKey to schedule.artifactId] = schedule
    }

    override suspend fun upsertFlashcardRating(serverKey: String, artifactId: String, rating: FlashcardSchedule) {
        val existing = flashcardSchedules[serverKey to artifactId]?.cards.orEmpty()
            .filterNot { it.cardId == rating.cardId }
        flashcardSchedules[serverKey to artifactId] = FlashcardDeckSchedule(artifactId, existing + rating)
    }

    override suspend fun getDueReviews(serverKey: String) = dueReviews[serverKey]
    override suspend fun saveDueReviews(serverKey: String, queue: DueReviewQueue) {
        dueReviews[serverKey] = queue
    }

    override suspend fun getMemories(serverKey: String) = memories[serverKey]
    override suspend fun saveMemories(serverKey: String, memories: List<MemoryView>) {
        this.memories[serverKey] = memories
    }

    override suspend fun getGlobalMastery(serverKey: String) = globalMastery[serverKey]
    override suspend fun saveGlobalMastery(serverKey: String, mastery: MasteryRecord) {
        globalMastery[serverKey] = mastery
    }

    override suspend fun getImports(serverKey: String) = imports[serverKey]
    override suspend fun saveImports(serverKey: String, imports: List<VaultImportView>) {
        this.imports[serverKey] = imports
    }

    override suspend fun getImportGraph(serverKey: String, importId: String) = importGraphs[serverKey to importId]
    override suspend fun saveImportGraph(serverKey: String, importId: String, graph: NoteGraph): Boolean {
        if (importId in rejectImportGraphIds) return false
        importGraphs[serverKey to importId] = graph
        return true
    }

    override suspend fun getNote(serverKey: String, noteId: String) = notes[serverKey to noteId]
    override suspend fun saveNote(serverKey: String, note: NoteView): Boolean {
        if (note.id in rejectNoteIds) return false
        notes[serverKey to note.id] = note
        return true
    }

    override suspend fun searchCachedNotes(serverKey: String, importId: String, query: String): List<NoteSummary>? {
        val graph = importGraphs[serverKey to importId]
        val cached = notes.filterKeys { it.first == serverKey }.values.filter { it.importId == importId }
        if (graph == null && cached.isEmpty()) return null
        val needle = query.trim().lowercase()
        val out = linkedMapOf<String, NoteSummary>()
        cached.filter {
            it.title.lowercase().contains(needle) || it.body.lowercase().contains(needle)
        }.forEach { out[it.id] = NoteSummary(it.id, it.title, it.path) }
        graph?.notes?.filter { it.title.lowercase().contains(needle) }?.forEach {
            out.putIfAbsent(it.id, NoteSummary(it.id, it.title, it.path))
        }
        return out.values.toList()
    }

    override suspend fun getModels(serverKey: String) = models[serverKey]
    override suspend fun saveModels(serverKey: String, models: ModelPickerState) {
        this.models[serverKey] = models
    }

    override fun observeCourseDownloads(serverKey: String): Flow<Map<String, CourseDownloadRecord>> =
        downloadsFlow.map { it[serverKey].orEmpty() }

    override suspend fun getCourseDownload(serverKey: String, courseId: String) =
        downloadsFlow.value[serverKey]?.get(courseId)

    override suspend fun saveCourseDownload(serverKey: String, record: CourseDownloadRecord) {
        val outer = downloadsFlow.value.toMutableMap()
        val inner = outer[serverKey].orEmpty().toMutableMap()
        inner[record.courseId] = record
        outer[serverKey] = inner
        downloadsFlow.value = outer
    }
}

internal class FakeRemoteClient : MivraChatClient, MivraLearningClient {
    var totalCalls = 0
    val lessonFetchCounts = mutableMapOf<String, Int>()
    var failWith: ApiResult.Failure? = null
    val failLessonIds = mutableMapOf<String, ApiResult.Failure>()
    val failNoteIds = mutableMapOf<String, ApiResult.Failure>()
    var streamChatEvent: ChatStreamEvent = ChatStreamEvent.Closed
    var streamChatFlow: Flow<ChatStreamEvent>? = null

    private val deckArtifact = FlashcardDeckArtifactView(
        id = "deck-1",
        spec = FlashcardDeckSpec(
            title = "BFS Deck",
            cards = listOf(Flashcard(id = "card-1", front = "Q1", back = "A1")),
        ),
        createdAt = "2026-01-01T00:00:00Z",
    )
    private val chatDeckArtifact = FlashcardDeckArtifactView(
        id = "chat-deck-1",
        spec = FlashcardDeckSpec(
            title = "Chat Deck",
            cards = listOf(Flashcard(id = "c-card-1", front = "CQ", back = "CA")),
        ),
        createdAt = "2026-01-01T00:00:00Z",
    )

    private inline fun <T> guarded(block: () -> T): ApiResult<T> {
        totalCalls += 1
        failWith?.let { return it }
        return ApiResult.Success(block())
    }

    override suspend fun listSessions(connection: ServerConnection) = guarded {
        listOf(SessionSummary("s1", "Course Chat", "2026-01-01", "2026-01-02", courseId = "c1"))
    }

    override suspend fun createSession(connection: ServerConnection, title: String?) = guarded {
        SessionSummary("s-new", title ?: "New Chat", "2026-01-02", "2026-01-02")
    }

    override suspend fun renameSession(connection: ServerConnection, sessionId: String, title: String) = guarded {
        SessionSummary(sessionId, title, "2026-01-01", "2026-01-02")
    }

    override suspend fun deleteSession(connection: ServerConnection, sessionId: String) = guarded { Unit }

    override suspend fun listMessages(connection: ServerConnection, sessionId: String) = guarded {
        listOf(
            UiMessage(
                id = "m1",
                role = UiMessageRole.Assistant,
                parts = listOf(
                    UiMessagePart.Text(text = "Welcome"),
                    UiMessagePart.DataArtifact(data = chatDeckArtifact),
                ),
            ),
        )
    }

    override suspend fun stopChat(connection: ServerConnection, sessionId: String, messageId: String) = guarded { Unit }

    override suspend fun listModels(connection: ServerConnection) = guarded {
        ModelPickerState(current = ModelSelection("gpt-5"))
    }

    override suspend fun selectModel(connection: ServerConnection, selection: ModelSelection) = guarded { selection }

    override fun streamChat(connection: ServerConnection, sessionId: String, userMessage: UiMessage) =
        streamChatFlow ?: flowOf(streamChatEvent)

    override suspend fun listCourses(connection: ServerConnection) = guarded {
        listOf(CourseSummaryView("c1", "s1", "Algorithms", lessonsFinished = 1, topicCount = 2))
    }

    override suspend fun getCourse(connection: ServerConnection, courseId: String) = guarded {
        CourseView(
            id = courseId,
            sessionId = "s1",
            goal = "Learn Algorithms",
            syllabus = SyllabusView(
                version = 1,
                source = "initial",
                topics = listOf(
                    SyllabusTopic("t1", "BFS", "Breadth-first search", "Foundation", concepts = listOf("graph traversal")),
                    SyllabusTopic("t2", "DFS", "Depth-first search", "Next", concepts = listOf("recursion")),
                ),
            ),
        )
    }

    override suspend fun listCourseLessons(connection: ServerConnection, courseId: String) = guarded {
        CourseLessonsView(
            topics = listOf(
                CourseLessonTopicRow("t1", "BFS", CourseLessonStub("l-frozen", "finished")),
                CourseLessonTopicRow("t2", "DFS", CourseLessonStub("l-active", "ready")),
            ),
            currentLessonId = "l-active",
        )
    }

    override suspend fun getCourseMastery(connection: ServerConnection, courseId: String) = guarded {
        MasteryRecord(scope = "course", courseId = courseId)
    }

    override suspend fun startLesson(connection: ServerConnection, courseId: String, topicId: String) = guarded {
        LessonResponse(LessonView("l-new", courseId, topicId, "New", status = "ready"), revision = "1")
    }

    override suspend fun getLesson(connection: ServerConnection, lessonId: String, after: String?): ApiResult<LessonResponse> {
        failLessonIds[lessonId]?.let { totalCalls += 1; return it }
        return guarded {
            lessonFetchCounts[lessonId] = (lessonFetchCounts[lessonId] ?: 0) + 1
            val frozen = lessonId == "l-frozen"
            LessonResponse(
                lesson = LessonView(
                    id = lessonId,
                    courseId = "c1",
                    topicId = if (frozen) "t1" else "t2",
                    topicTitle = if (frozen) "BFS" else "DFS",
                    status = if (frozen) "finished" else "ready",
                    sections = listOf(
                        LessonProseSection("sec-1", "Intro", markdown = "Hello"),
                        LessonArtifactSection("sec-2", "Cards", artifact = deckArtifact),
                    ),
                ),
                revision = "rev-1",
            )
        }
    }

    override suspend fun finishLesson(connection: ServerConnection, lessonId: String) = guarded {
        LessonResponse(
            lesson = LessonView(lessonId, "c1", "t2", "DFS", status = "finished"),
            revision = "rev-2",
        )
    }

    override suspend fun retryLesson(connection: ServerConnection, lessonId: String) = guarded {
        LessonResponse(LessonView(lessonId, "c1", "t2", "DFS", status = "generating"), revision = "rev-3")
    }

    override suspend fun undoSyllabusChange(connection: ServerConnection, courseId: String, version: Int) = guarded {
        CourseView(id = courseId, sessionId = "s1", goal = "Learn Algorithms")
    }

    override suspend fun submitArtifactAttempt(connection: ServerConnection, artifactId: String, answer: JsonElement) =
        guarded { deckArtifact }

    override suspend fun getDueReviews(connection: ServerConnection) = guarded {
        DueReviewQueue(
            items = listOf(DueReviewItem("bfs", "missed", "2026-01-01", dueAt = "2026-01-02")),
            total = 1,
        )
    }

    override suspend fun startReview(connection: ServerConnection, concepts: List<String>?) = guarded {
        StartReviewResponse(
            session = SessionSummary("s-rev", "Review", "2026-01-02", "2026-01-02"),
            message = "Let's review",
        )
    }

    override suspend fun startDrill(connection: ServerConnection, prerequisite: String, concept: String) = guarded {
        StartDrillResponse(
            session = SessionSummary("s-drill", "Drill", "2026-01-02", "2026-01-02"),
            message = "Drill time",
        )
    }

    override suspend fun getFlashcardSchedule(connection: ServerConnection, artifactId: String) = guarded {
        FlashcardDeckSchedule(
            artifactId = artifactId,
            cards = listOf(FlashcardSchedule("card-1", "good", reviews = 1, intervalDays = 3)),
        )
    }

    override suspend fun rateFlashcard(connection: ServerConnection, artifactId: String, cardId: String, rating: String) =
        guarded {
            FlashcardSchedule(cardId = cardId, rating = rating, reviews = 2, intervalDays = 6)
        }

    override suspend fun listMemories(connection: ServerConnection) = guarded {
        listOf(MemoryView(id = "mem1", kind = "goal", text = "Master graphs"))
    }

    override suspend fun getMastery(connection: ServerConnection) = guarded { MasteryRecord() }

    override suspend fun listImports(connection: ServerConnection) = guarded {
        listOf(VaultImportView("imp1", "CS Vault", noteCount = 1))
    }

    override suspend fun getImportGraph(connection: ServerConnection, importId: String) = guarded {
        NoteGraph(notes = listOf(NoteGraphNote("n1", "graphs/traversal.md", "Graph Traversal")))
    }

    override suspend fun findImportNotes(connection: ServerConnection, importId: String, query: String) = guarded {
        listOf(NoteSummary("n1", "Graph Traversal", "graphs/traversal.md"))
    }

    override suspend fun getNote(connection: ServerConnection, noteId: String): ApiResult<NoteView> {
        failNoteIds[noteId]?.let { totalCalls += 1; return it }
        return guarded {
            NoteView(
                id = noteId,
                importId = "imp1",
                path = "graphs/traversal.md",
                title = "Graph Traversal",
                body = "BFS explores level by level.",
            )
        }
    }

    override suspend fun getDueFlashcards(connection: ServerConnection) = guarded {
        DueFlashcardsSummary(dueCount = 2)
    }

    override suspend fun getImportGraphView(
        connection: ServerConnection,
        importId: String,
        mode: String,
        focus: String?,
        depth: Int,
        tag: String?,
        folder: String?,
    ) = guarded { NoteGraphView() }

    override suspend fun getConceptGraphView(
        connection: ServerConnection,
        mode: String,
        focus: String?,
        depth: Int,
    ) = guarded { NoteGraphView() }

    override suspend fun getRoadmap(connection: ServerConnection, roadmapId: String) = guarded {
        RoadmapView(id = roadmapId, sessionId = "s1", title = "Roadmap", goal = "Goal")
    }

    override suspend fun getSessionRoadmap(connection: ServerConnection, sessionId: String) = guarded {
        RoadmapView(id = "rm1", sessionId = sessionId, title = "Roadmap", goal = "Goal")
    }

    override suspend fun listSources(connection: ServerConnection) = guarded { emptyList<SourceView>() }

    override suspend fun createTextSource(
        connection: ServerConnection,
        title: String?,
        content: String,
        kind: String,
        sessionId: String?,
    ) = guarded { SourceView(id = "src1", filename = title ?: "shared.txt", kind = kind) }

    override suspend fun uploadSourceFile(
        connection: ServerConnection,
        filename: String,
        mimeType: String,
        bytes: ByteArray,
    ) = guarded { SourceView(id = "src2", filename = filename, kind = "pdf", byteSize = bytes.size) }
}
