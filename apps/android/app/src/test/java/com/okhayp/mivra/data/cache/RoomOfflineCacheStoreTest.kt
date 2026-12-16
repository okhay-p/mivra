package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.CourseLessonStub
import com.okhayp.mivra.data.CourseLessonTopicRow
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.LessonProseSection
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.LessonView
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.SyllabusTopic
import com.okhayp.mivra.data.SyllabusView
import com.okhayp.mivra.protocol.Flashcard
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckSpec
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import com.okhayp.mivra.protocol.MultipleChoicePublic
import com.okhayp.mivra.protocol.PublicChoiceOption
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomOfflineCacheStoreTest {

    private val serverKey = serverCacheKey("https://mivra.example.ts.net")

    @Test
    fun `lesson prose artifact and frozen round trip preserves section and artifact discriminators`() = runTest {
        val dao = InMemoryMivraCacheDao()
        val store = RoomOfflineCacheStore(dao, clock = { 10_000L })

        val mcArtifact = MultipleChoiceArtifactView(
            id = "mc-1",
            spec = MultipleChoicePublic(
                question = "What is BFS?",
                options = listOf(PublicChoiceOption("Level-order traversal")),
                concept = "bfs",
            ),
            createdAt = "2026-01-01T00:00:00Z",
        )
        val deckArtifact = FlashcardDeckArtifactView(
            id = "deck-1",
            spec = FlashcardDeckSpec(
                title = "BFS Cards",
                cards = listOf(Flashcard(id = "c1", front = "Queue or stack?", back = "Queue")),
            ),
            createdAt = "2026-01-01T00:00:00Z",
        )
        val original = LessonResponse(
            lesson = LessonView(
                id = "lesson-frozen-1",
                courseId = "course-1",
                topicId = "topic-1",
                topicTitle = "Breadth-First Search",
                status = "finished",
                sections = listOf(
                    LessonProseSection(id = "s1", title = "Overview", markdown = "BFS uses a queue."),
                    LessonArtifactSection(id = "s2", title = "Check", artifact = mcArtifact),
                    LessonArtifactSection(id = "s3", title = "Flashcards", artifact = deckArtifact),
                ),
            ),
            revision = "rev-9",
        )

        store.saveLesson(serverKey, original)

        val restored = store.getLesson(serverKey, "lesson-frozen-1")
        assertNotNull(restored)
        assertTrue(restored!!.isFrozen)
        assertEquals(3, restored.response.lesson.sections.size)

        val prose = restored.response.lesson.sections[0]
        assertTrue("Expected LessonProseSection, got $prose", prose is LessonProseSection)
        assertEquals("BFS uses a queue.", (prose as LessonProseSection).markdown)

        val mcSec = restored.response.lesson.sections[1]
        assertTrue("Expected LessonArtifactSection, got $mcSec", mcSec is LessonArtifactSection)
        assertTrue((mcSec as LessonArtifactSection).artifact is MultipleChoiceArtifactView)

        val deckSec = restored.response.lesson.sections[2]
        assertTrue("Expected LessonArtifactSection, got $deckSec", deckSec is LessonArtifactSection)
        assertTrue((deckSec as LessonArtifactSection).artifact is FlashcardDeckArtifactView)

        // Separately cached ArtifactView rows must also preserve their kind discriminator
        val cachedMc = store.getArtifact(serverKey, "mc-1")
        assertTrue("Expected MultipleChoiceArtifactView, got $cachedMc", cachedMc is MultipleChoiceArtifactView)
        val cachedDeck = store.getArtifact(serverKey, "deck-1")
        assertTrue("Expected FlashcardDeckArtifactView, got $cachedDeck", cachedDeck is FlashcardDeckArtifactView)
    }

    @Test
    fun `chat messages preserve text reasoning and data artifact part discriminators`() = runTest {
        val dao = InMemoryMivraCacheDao()
        val store = RoomOfflineCacheStore(dao, clock = { 10_000L })

        val deck = FlashcardDeckArtifactView(
            id = "chat-deck-9",
            spec = FlashcardDeckSpec(
                title = "Recall",
                cards = listOf(Flashcard("c1", "Front", "Back")),
            ),
            createdAt = "2026-01-01T00:00:00Z",
        )
        val messages = listOf(
            UiMessage(
                id = "m1",
                role = UiMessageRole.Assistant,
                parts = listOf(
                    UiMessagePart.Reasoning(text = "Thinking step"),
                    UiMessagePart.Text(text = "Here is a deck:"),
                    UiMessagePart.DataArtifact(data = deck),
                ),
            ),
        )

        store.saveMessages(serverKey, "sess-1", messages)

        val restored = store.getMessages(serverKey, "sess-1")
        assertNotNull(restored)
        assertEquals(1, restored!!.size)
        val parts = restored[0].parts
        assertTrue(parts[0] is UiMessagePart.Reasoning)
        assertTrue(parts[1] is UiMessagePart.Text)
        assertTrue(parts[2] is UiMessagePart.DataArtifact)
        assertTrue((parts[2] as UiMessagePart.DataArtifact).data is FlashcardDeckArtifactView)
    }

    @Test
    fun `concurrent course detail lessons and mastery saves do not overwrite each other`() = runTest {
        val dao = InMemoryMivraCacheDao(yieldBetweenInsertAndUpdate = true)
        val store = RoomOfflineCacheStore(dao, clock = { 10_000L })

        val course = CourseView(
            id = "c1",
            sessionId = "s1",
            goal = "Master DP",
            syllabus = SyllabusView(
                version = 1,
                source = "initial",
                topics = listOf(SyllabusTopic("t1", "Memoization", "Top-down", "Start")),
            ),
        )
        val lessons = CourseLessonsView(
            topics = listOf(CourseLessonTopicRow("t1", "Memoization", CourseLessonStub("l1", "ready"))),
            currentLessonId = "l1",
        )
        val mastery = MasteryRecord(scope = "course", courseId = "c1")

        awaitAll(
            async { store.saveCourse(serverKey, course) },
            async { store.saveCourseLessons(serverKey, "c1", lessons) },
            async { store.saveCourseMastery(serverKey, "c1", mastery) },
        )

        assertEquals("Master DP", store.getCourse(serverKey, "c1")?.goal)
        assertEquals("l1", store.getCourseLessons(serverKey, "c1")?.currentLessonId)
        assertEquals("c1", store.getCourseMastery(serverKey, "c1")?.courseId)
    }

    @Test
    fun `serverCacheKey preserves path case while normalizing scheme host port and trailing slash`() {
        val upperPath = serverCacheKey("https://example.org/A")
        val lowerPath = serverCacheKey("https://example.org/a")
        assertNotEquals(upperPath, lowerPath)

        val mixedHost = serverCacheKey("HTTPS://EXAMPLE.ORG:443/App/")
        val canonical = serverCacheKey("https://example.org/App")
        assertEquals(canonical, mixedHost)
    }

    @Test
    fun `oversized note payload is skipped safely and DAO read errors degrade to cache miss`() = runTest {
        val dao = InMemoryMivraCacheDao()
        val store = RoomOfflineCacheStore(dao, clock = { 10_000L })

        val hugeNote = NoteView(
            id = "n-huge",
            importId = "imp1",
            path = "huge.md",
            title = "Huge Note",
            body = "x".repeat(RoomOfflineCacheStore.MAX_CACHED_ROW_BYTES + 1024),
        )
        assertEquals(false, store.saveNote(serverKey, hugeNote))
        assertNull(store.getNote(serverKey, "n-huge"))

        // Oversized memories snapshot is skipped safely
        val hugeMemories = listOf(
            MemoryView(id = "m-huge", kind = "goal", text = "y".repeat(RoomOfflineCacheStore.MAX_CACHED_ROW_BYTES + 1024)),
        )
        store.saveMemories(serverKey, hugeMemories)
        assertNull(store.getMemories(serverKey))

        // If an underlying DAO read throws (e.g. SQLiteBlobTooBigException), reads degrade cleanly to null
        dao.throwOnGetNote = true
        assertNull(store.getNote(serverKey, "any"))
        dao.throwOnGetSnapshot = true
        assertNull(store.getMemories(serverKey))
    }

    @Test
    fun `offline note search scans large vault in bounded pages on background dispatcher and caps results`() = runTest {
        val dao = InMemoryMivraCacheDao()
        val store = RoomOfflineCacheStore(dao, clock = { 10_000L })

        // Seed 130 notes across multiple pages (exceeding NOTE_SEARCH_PAGE_SIZE and MAX_NOTE_SEARCH_RESULTS)
        for (i in 1..130) {
            val padded = i.toString().padStart(3, '0')
            store.saveNote(
                serverKey,
                NoteView(
                    id = "note-$padded",
                    importId = "vault-large",
                    path = "folder/note-$padded.md",
                    title = "Topic $padded",
                    body = if (i == 128) "Needle: dijkstra shortest path" else "shared-keyword body $padded",
                ),
            )
        }

        // Body match on the last page is found using bounded pages
        val needleMatches = store.searchCachedNotes(serverKey, "vault-large", "dijkstra")
        assertNotNull(needleMatches)
        assertEquals(listOf("note-128"), needleMatches!!.map { it.id })
        assertTrue(dao.notePageQueries > 1)
        assertTrue(dao.maxNotePageLimit <= RoomOfflineCacheStore.NOTE_SEARCH_PAGE_SIZE)

        // Broad query is capped at MAX_NOTE_SEARCH_RESULTS
        val broadMatches = store.searchCachedNotes(serverKey, "vault-large", "shared-keyword")
        assertNotNull(broadMatches)
        assertEquals(RoomOfflineCacheStore.MAX_NOTE_SEARCH_RESULTS, broadMatches!!.size)
    }
}

/**
 * In-memory [MivraCacheDao] faithful to Room's SQLite semantics (storing actual JSON strings
 * and implementing column-specific UPDATEs + INSERT OR IGNORE).
 */
private class InMemoryMivraCacheDao(
    private val yieldBetweenInsertAndUpdate: Boolean = false,
) : MivraCacheDao {

    private val courses = mutableMapOf<Pair<String, String>, CachedCourseEntity>()
    private val lessons = mutableMapOf<Pair<String, String>, CachedLessonEntity>()
    private val sessions = mutableMapOf<Pair<String, String>, CachedSessionEntity>()
    private val messages = mutableMapOf<Triple<String, String, String>, CachedMessageEntity>()
    private val artifacts = mutableMapOf<Pair<String, String>, CachedArtifactEntity>()
    private val flashcards = mutableMapOf<Pair<String, String>, CachedFlashcardScheduleEntity>()
    private val notes = mutableMapOf<Pair<String, String>, CachedNoteEntity>()
    private val importGraphs = mutableMapOf<Pair<String, String>, CachedImportGraphEntity>()
    private val snapshots = mutableMapOf<Pair<String, String>, CachedSnapshotEntity>()
    private val downloads = MutableStateFlow<Map<Pair<String, String>, CachedCourseDownloadEntity>>(emptyMap())
    var throwOnGetNote: Boolean = false
    var throwOnGetSnapshot: Boolean = false
    var notePageQueries: Int = 0
    var maxNotePageLimit: Int = 0

    override suspend fun getCourse(serverKey: String, courseId: String) = courses[serverKey to courseId]

    override suspend fun insertCourseIfAbsent(entity: CachedCourseEntity) {
        courses.putIfAbsent(entity.serverKey to entity.courseId, entity)
        if (yieldBetweenInsertAndUpdate) delay(1)
    }

    override suspend fun updateCourseJson(serverKey: String, courseId: String, courseJson: String, cachedAtMs: Long) {
        val existing = courses[serverKey to courseId] ?: return
        courses[serverKey to courseId] = existing.copy(courseJson = courseJson, cachedAtMs = cachedAtMs)
    }

    override suspend fun updateCourseLessonsIndexJson(
        serverKey: String,
        courseId: String,
        lessonsIndexJson: String,
        cachedAtMs: Long,
    ) {
        val existing = courses[serverKey to courseId] ?: return
        courses[serverKey to courseId] = existing.copy(lessonsIndexJson = lessonsIndexJson, cachedAtMs = cachedAtMs)
    }

    override suspend fun updateCourseMasteryJson(
        serverKey: String,
        courseId: String,
        masteryJson: String,
        cachedAtMs: Long,
    ) {
        val existing = courses[serverKey to courseId] ?: return
        courses[serverKey to courseId] = existing.copy(masteryJson = masteryJson, cachedAtMs = cachedAtMs)
    }

    override suspend fun getLesson(serverKey: String, lessonId: String) = lessons[serverKey to lessonId]
    override suspend fun upsertLesson(entity: CachedLessonEntity) {
        lessons[entity.serverKey to entity.lessonId] = entity
    }

    override suspend fun listSessions(serverKey: String) =
        sessions.values.filter { it.serverKey == serverKey }.sortedByDescending { it.updatedAt }

    override suspend fun upsertSessions(entities: List<CachedSessionEntity>) {
        entities.forEach { sessions[it.serverKey to it.sessionId] = it }
    }

    override suspend fun upsertSession(entity: CachedSessionEntity) {
        sessions[entity.serverKey to entity.sessionId] = entity
    }

    override suspend fun deleteAllSessions(serverKey: String) {
        sessions.keys.removeAll { it.first == serverKey }
    }

    override suspend fun deleteSession(serverKey: String, sessionId: String) {
        sessions.remove(serverKey to sessionId)
    }

    override suspend fun listMessages(serverKey: String, sessionId: String) =
        messages.values.filter { it.serverKey == serverKey && it.sessionId == sessionId }.sortedBy { it.position }

    override suspend fun upsertMessages(entities: List<CachedMessageEntity>) {
        entities.forEach { messages[Triple(it.serverKey, it.sessionId, it.messageId)] = it }
    }

    override suspend fun deleteMessagesForSession(serverKey: String, sessionId: String) {
        messages.keys.removeAll { it.first == serverKey && it.second == sessionId }
    }

    override suspend fun getArtifact(serverKey: String, artifactId: String) = artifacts[serverKey to artifactId]
    override suspend fun upsertArtifacts(entities: List<CachedArtifactEntity>) {
        entities.forEach { artifacts[it.serverKey to it.artifactId] = it }
    }

    override suspend fun upsertArtifact(entity: CachedArtifactEntity) {
        artifacts[entity.serverKey to entity.artifactId] = entity
    }

    override suspend fun getFlashcardSchedule(serverKey: String, artifactId: String) =
        flashcards[serverKey to artifactId]

    override suspend fun upsertFlashcardSchedule(entity: CachedFlashcardScheduleEntity) {
        flashcards[entity.serverKey to entity.artifactId] = entity
    }

    override suspend fun getNote(serverKey: String, noteId: String): CachedNoteEntity? {
        if (throwOnGetNote) throw IllegalStateException("Row too big to fit into CursorWindow")
        return notes[serverKey to noteId]
    }
    override suspend fun listNotesForImportPage(
        serverKey: String,
        importId: String,
        limit: Int,
        offset: Int,
    ): List<CachedNoteEntity> {
        notePageQueries += 1
        if (limit > maxNotePageLimit) maxNotePageLimit = limit
        return notes.values
            .filter { it.serverKey == serverKey && it.importId == importId }
            .sortedWith(compareBy<CachedNoteEntity> { it.title }.thenBy { it.noteId })
            .drop(offset)
            .take(limit)
    }

    override suspend fun upsertNote(entity: CachedNoteEntity) {
        notes[entity.serverKey to entity.noteId] = entity
    }

    override suspend fun getImportGraph(serverKey: String, importId: String) = importGraphs[serverKey to importId]
    override suspend fun upsertImportGraph(entity: CachedImportGraphEntity) {
        importGraphs[entity.serverKey to entity.importId] = entity
    }

    override suspend fun getSnapshot(serverKey: String, snapshotKey: String): CachedSnapshotEntity? {
        if (throwOnGetSnapshot) throw IllegalStateException("Row too big to fit into CursorWindow")
        return snapshots[serverKey to snapshotKey]
    }
    override suspend fun upsertSnapshot(entity: CachedSnapshotEntity) {
        snapshots[entity.serverKey to entity.snapshotKey] = entity
    }

    override fun observeCourseDownloads(serverKey: String): Flow<List<CachedCourseDownloadEntity>> =
        downloads.map { map -> map.values.filter { it.serverKey == serverKey } }

    override suspend fun getCourseDownload(serverKey: String, courseId: String) =
        downloads.value[serverKey to courseId]

    override suspend fun upsertCourseDownload(entity: CachedCourseDownloadEntity) {
        downloads.value = downloads.value + ((entity.serverKey to entity.courseId) to entity)
    }
}
