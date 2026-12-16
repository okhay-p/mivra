package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CourseOfflineDownloaderTest {

    private val conn = ServerConnection(url = "https://mivra.example.ts.net", token = "secret-token")

    @Test
    fun `downloads full course lessons flashcards chat and notes for offline reading`() = runTest {
        val store = InMemoryOfflineCacheStore(clock = { 42_000L })
        val remote = FakeRemoteClient()
        var offline = false
        val cachingClient = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { offline },
        )
        val downloader = CourseOfflineDownloader(
            chatClient = cachingClient,
            learningClient = cachingClient,
            cache = store,
            clock = { 42_000L },
        )

        val progressUpdates = mutableListOf<CourseDownloadProgress.Downloading>()
        val result = downloader.downloadCourse(conn, "c1") { progressUpdates.add(it) }

        assertTrue(result.isSuccess)
        val record = result.getOrThrow()
        assertEquals("c1", record.courseId)
        assertEquals(42_000L, record.downloadedAtMs)
        assertEquals(2, record.lessonCount)
        assertEquals(2, record.flashcardDeckCount) // deck-1 from lessons + chat-deck-1 from course chat
        assertEquals(1, record.noteCount)
        assertTrue(progressUpdates.isNotEmpty())

        // Persisted in cache store
        val savedRecord = store.getCourseDownload(serverCacheKey(conn.url), "c1")
        assertNotNull(savedRecord)
        assertEquals(record, savedRecord)

        // Go completely offline: every piece of the downloaded course is readable with zero network calls
        offline = true
        val callsBefore = remote.totalCalls

        assertTrue(cachingClient.getCourse(conn, "c1") is ApiResult.Success)
        assertTrue(cachingClient.listCourseLessons(conn, "c1") is ApiResult.Success)
        assertTrue(cachingClient.getLesson(conn, "l-frozen") is ApiResult.Success)
        assertTrue(cachingClient.getLesson(conn, "l-active") is ApiResult.Success)
        assertTrue(cachingClient.listMessages(conn, "s1") is ApiResult.Success)
        assertTrue(cachingClient.getFlashcardSchedule(conn, "deck-1") is ApiResult.Success)
        assertTrue(cachingClient.getFlashcardSchedule(conn, "chat-deck-1") is ApiResult.Success)
        assertTrue(cachingClient.getNote(conn, "n1") is ApiResult.Success)

        assertEquals(callsBefore, remote.totalCalls)
    }

    @Test
    fun `download fails cleanly when server is unreachable`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient().apply {
            failWith = ApiResult.Failure("Server unreachable")
        }
        val cachingClient = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
        )
        val downloader = CourseOfflineDownloader(
            chatClient = cachingClient,
            learningClient = cachingClient,
            cache = store,
        )

        val result = downloader.downloadCourse(conn, "c1")
        assertTrue(result.isFailure)
        assertNull(store.getCourseDownload(serverCacheKey(conn.url), "c1"))
    }

    @Test
    fun `mid download lesson HTTP 500 fails download and does not mark course offline ready`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient().apply {
            failLessonIds["l-active"] = ApiResult.Failure("Server error", statusCode = 500)
        }
        val cachingClient = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
        )
        val downloader = CourseOfflineDownloader(
            chatClient = cachingClient,
            learningClient = cachingClient,
            cache = store,
        )

        val result = downloader.downloadCourse(conn, "c1")
        assertTrue(result.isFailure)
        assertNull(store.getCourseDownload(serverCacheKey(conn.url), "c1"))
    }

    @Test
    fun `mid download flashcard or note failure fails download and does not mark course offline ready`() = runTest {
        val store = InMemoryOfflineCacheStore()
        val remote = FakeRemoteClient().apply {
            failNoteIds["n1"] = ApiResult.Failure("Database busy", statusCode = 503)
        }
        val cachingClient = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
        )
        val downloader = CourseOfflineDownloader(
            chatClient = cachingClient,
            learningClient = cachingClient,
            cache = store,
        )

        val result = downloader.downloadCourse(conn, "c1")
        assertTrue(result.isFailure)
        assertNull(store.getCourseDownload(serverCacheKey(conn.url), "c1"))
    }

    @Test
    fun `updating an existing offline copy fails on mid download transport drop and preserves prior timestamp`() = runTest {
        var now = 42_000L
        val store = InMemoryOfflineCacheStore(clock = { now })
        val remote = FakeRemoteClient()
        val cachingClient = CachingMivraClient(
            chatDelegate = remote,
            learningDelegate = remote,
            cache = store,
            isOffline = { false },
        )
        val downloader = CourseOfflineDownloader(
            chatClient = cachingClient,
            learningClient = cachingClient,
            cache = store,
            clock = { now },
        )

        // Initial full download succeeds and populates cache
        val initial = downloader.downloadCourse(conn, "c1")
        assertTrue(initial.isSuccess)
        assertEquals(42_000L, store.getCourseDownload(serverCacheKey(conn.url), "c1")?.downloadedAtMs)

        // Later update hits a transport failure on the mutable active lesson;
        // even though CachingMivraClient has a stale cached copy, update MUST fail and not bump timestamp.
        now = 99_000L
        remote.failLessonIds["l-active"] = ApiResult.Failure("Connection reset", statusCode = null)
        val update = downloader.downloadCourse(conn, "c1")
        assertTrue(update.isFailure)
        assertEquals(42_000L, store.getCourseDownload(serverCacheKey(conn.url), "c1")?.downloadedAtMs)
    }

    @Test
    fun `oversized note skipped by cache fails download instead of marking course offline ready`() = runTest {
        val store = InMemoryOfflineCacheStore().apply {
            rejectNoteIds = setOf("n1")
        }
        val remote = FakeRemoteClient()
        val downloader = CourseOfflineDownloader(
            chatClient = remote,
            learningClient = remote,
            cache = store,
        )

        val result = downloader.downloadCourse(conn, "c1")
        assertTrue(result.isFailure)
        assertNull(store.getCourseDownload(serverCacheKey(conn.url), "c1"))
    }
}
