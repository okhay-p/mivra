package com.okhayp.mivra.ui.share

import com.okhayp.mivra.data.ApiResult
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
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.NoteGraph
import com.okhayp.mivra.data.NoteGraphView
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.RoadmapView
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SourceView
import com.okhayp.mivra.data.StartDrillResponse
import com.okhayp.mivra.data.StartReviewResponse
import com.okhayp.mivra.data.VaultImportView
import com.okhayp.mivra.notifications.DueCheckOutcome
import com.okhayp.mivra.notifications.buildDueReviewNotificationCopy
import com.okhayp.mivra.notifications.fetchCombinedDueCheck
import com.okhayp.mivra.notifications.shouldNotifyForDueReviews
import com.okhayp.mivra.protocol.ArtifactView
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ShareAndNotificationsTest {

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `parseShareText handles plain text, short links, markdown, and blank input`() {
        assertNull(parseShareText("   \n  "))

        val link = parseShareText(
            rawText = "https://developer.android.com/develop/ui/compose/graphics/draw/overview",
            rawSubject = "Compose Canvas Guide",
            mimeType = "text/plain",
        )
        assertNotNull(link)
        assertTrue(link!!.isLink)
        assertEquals("Compose Canvas Guide", link.suggestedTitle)
        assertEquals("markdown", link.kind)
        assertTrue(link.content.contains("# Compose Canvas Guide"))
        assertTrue(link.content.contains("https://developer.android.com/"))

        // Short subjectless links must still satisfy the server's 20-non-whitespace-char minimum.
        for (shortUrl in listOf("https://example.org", "https://a.co")) {
            val parsed = parseShareText(shortUrl)
            assertNotNull(parsed)
            assertTrue(parsed!!.isLink)
            val nonWsChars = parsed.content.replace(Regex("\\s+"), "").length
            assertTrue("Expected >= 20 non-whitespace chars for $shortUrl, got $nonWsChars", nonWsChars >= 20)
        }

        val md = parseShareText(
            rawText = "First line heading\nSecond line details",
            mimeType = "text/markdown",
        )
        assertNotNull(md)
        assertFalse(md!!.isLink)
        assertEquals("markdown", md.kind)
        assertEquals("First line heading", md.suggestedTitle)
    }

    @Test
    fun `isAllowedShareUriScheme accepts only content scheme`() {
        assertTrue(isAllowedShareUriScheme("content"))
        assertTrue(isAllowedShareUriScheme("CONTENT"))
        assertFalse(isAllowedShareUriScheme("file"))
        assertFalse(isAllowedShareUriScheme("http"))
        assertFalse(isAllowedShareUriScheme(null))
    }

    @Test
    fun `readStreamBytesBounded times out stalled provider and enforces maxBytes`() = runBlocking {
        val oversized = readStreamBytesBounded(
            openStream = { ByteArrayInputStream(ByteArray(64)) },
            maxBytes = 32,
            timeoutMs = 2_000L,
        )
        assertEquals(BoundedReadResult.TooLarge, oversized)

        val closedLatch = CountDownLatch(1)
        val stalledStream = object : InputStream() {
            override fun read(): Int {
                closedLatch.await(5, TimeUnit.SECONDS)
                return -1
            }

            override fun read(b: ByteArray, off: Int, len: Int): Int {
                closedLatch.await(5, TimeUnit.SECONDS)
                return -1
            }

            override fun close() {
                closedLatch.countDown()
            }
        }
        val timedOut = readStreamBytesBounded(
            openStream = { stalledStream },
            maxBytes = 1024,
            timeoutMs = 80L,
        )
        assertEquals(BoundedReadResult.TimedOut, timedOut)
        assertTrue(closedLatch.await(1, TimeUnit.SECONDS))

        // Provider stalling inside openStream() itself (before returning any stream) must also
        // return TimedOut promptly without hanging the caller.
        val openCancelLatch = CountDownLatch(1)
        val openStartMs = System.currentTimeMillis()
        val stalledOpenResult = readStreamBytesBounded(
            openStream = {
                try {
                    Thread.sleep(5_000L)
                } catch (_: InterruptedException) {
                    // Simulate a provider ignoring interruption briefly or unblocking
                }
                null
            },
            maxBytes = 1024,
            timeoutMs = 80L,
            onCancel = { openCancelLatch.countDown() },
        )
        val elapsedMs = System.currentTimeMillis() - openStartMs
        assertEquals(BoundedReadResult.TimedOut, stalledOpenResult)
        assertTrue("Expected prompt timeout (< 1000ms), took ${elapsedMs}ms", elapsedMs < 1_000L)
        assertTrue(openCancelLatch.await(1, TimeUnit.SECONDS))
    }

    @Test
    fun `ShareTargetViewModel blocks offline writes and submits online`() = runTest {
        val client = StubNotificationAndShareClient()
        val vm = ShareTargetViewModel(client)
        val conn = ServerConnection("https://mivra.example.com", "tok")
        val share = parseShareText("https://example.org")!!

        vm.receiveShare(share, contentResolver = null)
        vm.onTitleChanged("Example Reference")
        assertEquals("Example Reference", vm.uiState.value.title)

        // Offline write blocked
        vm.submit(conn, isOffline = true) { BoundedReadResult.Error("unused") }
        advanceUntilIdle()
        assertNotNull(vm.uiState.value.errorMessage)
        assertNull(vm.uiState.value.savedSource)

        // Online write succeeds and formats link with edited title
        vm.submit(conn, isOffline = false) { BoundedReadResult.Error("unused") }
        advanceUntilIdle()
        assertNotNull(vm.uiState.value.savedSource)
        assertTrue(client.lastSavedTextContent.orEmpty().contains("# Example Reference"))
        assertTrue(client.lastSavedTextContent.orEmpty().contains("https://example.org"))

        // Dismiss clears state cleanly
        vm.cancelAndDismiss()
        assertNull(vm.uiState.value.share)
    }

    @Test
    fun `fetchCombinedDueCheck triggers on flashcard-only overdue queue`() = runTest {
        val client = StubNotificationAndShareClient(conceptDue = 0, flashcardDue = 3)
        val conn = ServerConnection("https://mivra.example.com", "tok")

        val outcome = fetchCombinedDueCheck(client, conn)
        assertTrue(outcome is DueCheckOutcome.Due)
        val due = outcome as DueCheckOutcome.Due
        assertEquals(0, due.conceptDueCount)
        assertEquals(3, due.flashcardDueCount)
        assertEquals(3, due.totalDue)

        val copy = buildDueReviewNotificationCopy(
            conceptDueCount = due.conceptDueCount,
            flashcardDueCount = due.flashcardDueCount,
            topConcepts = due.topConcepts,
        )
        assertEquals("3 flashcards due in Mivra", copy.title)
        assertTrue(copy.body.contains("flashcards"))
    }

    @Test
    fun `buildDueReviewNotificationCopy formats concepts, flashcards, and combined counts`() {
        val one = buildDueReviewNotificationCopy(conceptDueCount = 1, topConcepts = listOf("Recursion"))
        assertEquals("1 review due in Mivra", one.title)
        assertEquals("Up next: Recursion.", one.body)

        val many = buildDueReviewNotificationCopy(
            conceptDueCount = 5,
            topConcepts = listOf("BFS", "DFS", "Dijkstra", "Bellman-Ford"),
        )
        assertEquals("5 reviews due in Mivra", many.title)
        assertEquals("Up next: BFS, DFS, Dijkstra and 2 more.", many.body)

        val combined = buildDueReviewNotificationCopy(
            conceptDueCount = 2,
            flashcardDueCount = 4,
            topConcepts = listOf("Graphs"),
        )
        assertEquals("2 reviews & 4 flashcards due", combined.title)
    }

    @Test
    fun `shouldNotifyForDueReviews respects enabled flag, count, and cooldown interval`() {
        val twelveHoursMs = 12L * 60 * 60 * 1000
        assertFalse(shouldNotifyForDueReviews(enabled = false, dueCount = 3, lastNotifiedEpochMs = 0L, nowEpochMs = 1000L, minIntervalMs = twelveHoursMs))
        assertFalse(shouldNotifyForDueReviews(enabled = true, dueCount = 0, lastNotifiedEpochMs = 0L, nowEpochMs = 1000L, minIntervalMs = twelveHoursMs))
        assertTrue(shouldNotifyForDueReviews(enabled = true, dueCount = 2, lastNotifiedEpochMs = 0L, nowEpochMs = 1000L, minIntervalMs = twelveHoursMs))
        assertFalse(shouldNotifyForDueReviews(enabled = true, dueCount = 2, lastNotifiedEpochMs = 1000L, nowEpochMs = 1000L + twelveHoursMs - 1, minIntervalMs = twelveHoursMs))
        assertTrue(shouldNotifyForDueReviews(enabled = true, dueCount = 2, lastNotifiedEpochMs = 1000L, nowEpochMs = 1000L + twelveHoursMs, minIntervalMs = twelveHoursMs))
    }

    @Test
    fun `bounded share executor rejects excess work when stalled providers occupy pool`(): Unit = runBlocking {
        val singleSlotPool = createShareIoExecutor(maxThreads = 1)
        val entered = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        try {
            val stalledTask = singleSlotPool.submit {
                entered.countDown()
                try {
                    release.await(5, java.util.concurrent.TimeUnit.SECONDS)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
            }
            assertTrue(entered.await(2, java.util.concurrent.TimeUnit.SECONDS))

            val rejected = readStreamBytesBounded(
                openStream = { ByteArrayInputStream("hello".toByteArray()) },
                timeoutMs = 500L,
                executor = singleSlotPool,
            )
            assertTrue(rejected is BoundedReadResult.Error)
            assertTrue((rejected as BoundedReadResult.Error).message.contains("Too many"))
            stalledTask.cancel(true)
        } finally {
            release.countDown()
            singleSlotPool.shutdownNow()
        }
    }

    @Test
    fun `partial notification fetch failure returns Failed instead of NoneDue`(): Unit = runBlocking {
        val partialFailureClient = StubNotificationAndShareClient(
            conceptDue = 0,
            flashcardDue = 0,
            failFlashcards = true,
        )
        val outcome = fetchCombinedDueCheck(
            client = partialFailureClient,
            connection = ServerConnection("https://mivra.example.com", "tok"),
        )
        assertTrue(outcome is DueCheckOutcome.Failed)
        assertFalse((outcome as DueCheckOutcome.Failed).isAuthError)
    }

    private class StubNotificationAndShareClient(
        private val conceptDue: Int = 0,
        private val flashcardDue: Int = 0,
        private val failFlashcards: Boolean = false,
    ) : MivraLearningClient {
        var lastSavedTextContent: String? = null

        override suspend fun getDueReviews(connection: ServerConnection): ApiResult<DueReviewQueue> =
            ApiResult.Success(DueReviewQueue(total = conceptDue))

        override suspend fun getDueFlashcards(connection: ServerConnection): ApiResult<DueFlashcardsSummary> =
            if (failFlashcards) {
                ApiResult.Failure("temporary network error")
            } else {
                ApiResult.Success(DueFlashcardsSummary(dueCount = flashcardDue))
            }

        override suspend fun createTextSource(
            connection: ServerConnection,
            title: String?,
            content: String,
            kind: String,
            sessionId: String?,
        ): ApiResult<SourceView> {
            lastSavedTextContent = content
            return ApiResult.Success(SourceView(id = "src-1", filename = title ?: "shared.md", kind = kind))
        }

        override suspend fun uploadSourceFile(
            connection: ServerConnection,
            filename: String,
            mimeType: String,
            bytes: ByteArray,
        ): ApiResult<SourceView> = ApiResult.Success(SourceView(id = "src-2", filename = filename, kind = "pdf"))

        override suspend fun listCourses(connection: ServerConnection): ApiResult<List<CourseSummaryView>> = ApiResult.Failure("unused")
        override suspend fun getCourse(connection: ServerConnection, courseId: String): ApiResult<CourseView> = ApiResult.Failure("unused")
        override suspend fun listCourseLessons(connection: ServerConnection, courseId: String): ApiResult<CourseLessonsView> = ApiResult.Failure("unused")
        override suspend fun getCourseMastery(connection: ServerConnection, courseId: String): ApiResult<MasteryRecord> = ApiResult.Failure("unused")
        override suspend fun startLesson(connection: ServerConnection, courseId: String, topicId: String): ApiResult<LessonResponse> = ApiResult.Failure("unused")
        override suspend fun getLesson(connection: ServerConnection, lessonId: String, after: String?): ApiResult<LessonResponse> = ApiResult.Failure("unused")
        override suspend fun finishLesson(connection: ServerConnection, lessonId: String): ApiResult<LessonResponse> = ApiResult.Failure("unused")
        override suspend fun retryLesson(connection: ServerConnection, lessonId: String): ApiResult<LessonResponse> = ApiResult.Failure("unused")
        override suspend fun undoSyllabusChange(connection: ServerConnection, courseId: String, version: Int): ApiResult<CourseView> = ApiResult.Failure("unused")
        override suspend fun submitArtifactAttempt(connection: ServerConnection, artifactId: String, answer: JsonElement): ApiResult<ArtifactView> = ApiResult.Failure("unused")
        override suspend fun startReview(connection: ServerConnection, concepts: List<String>?): ApiResult<StartReviewResponse> = ApiResult.Failure("unused")
        override suspend fun startDrill(connection: ServerConnection, prerequisite: String, concept: String): ApiResult<StartDrillResponse> = ApiResult.Failure("unused")
        override suspend fun getFlashcardSchedule(connection: ServerConnection, artifactId: String): ApiResult<FlashcardDeckSchedule> = ApiResult.Failure("unused")
        override suspend fun rateFlashcard(connection: ServerConnection, artifactId: String, cardId: String, rating: String): ApiResult<FlashcardSchedule> = ApiResult.Failure("unused")
        override suspend fun listMemories(connection: ServerConnection): ApiResult<List<MemoryView>> = ApiResult.Failure("unused")
        override suspend fun getMastery(connection: ServerConnection): ApiResult<MasteryRecord> = ApiResult.Failure("unused")
        override suspend fun listImports(connection: ServerConnection): ApiResult<List<VaultImportView>> = ApiResult.Failure("unused")
        override suspend fun getImportGraph(connection: ServerConnection, importId: String): ApiResult<NoteGraph> = ApiResult.Failure("unused")
        override suspend fun getImportGraphView(connection: ServerConnection, importId: String, mode: String, focus: String?, depth: Int, tag: String?, folder: String?): ApiResult<NoteGraphView> = ApiResult.Failure("unused")
        override suspend fun getConceptGraphView(connection: ServerConnection, mode: String, focus: String?, depth: Int): ApiResult<NoteGraphView> = ApiResult.Failure("unused")
        override suspend fun findImportNotes(connection: ServerConnection, importId: String, query: String): ApiResult<List<NoteSummary>> = ApiResult.Failure("unused")
        override suspend fun getNote(connection: ServerConnection, noteId: String): ApiResult<NoteView> = ApiResult.Failure("unused")
        override suspend fun getRoadmap(connection: ServerConnection, roadmapId: String): ApiResult<RoadmapView> = ApiResult.Failure("unused")
        override suspend fun getSessionRoadmap(connection: ServerConnection, sessionId: String): ApiResult<RoadmapView> = ApiResult.Failure("unused")
        override suspend fun listSources(connection: ServerConnection): ApiResult<List<SourceView>> = ApiResult.Failure("unused")
    }
}
