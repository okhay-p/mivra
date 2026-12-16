package com.okhayp.mivra

import androidx.compose.runtime.saveable.SaverScope
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals

class MivraNavigationSaverTest {

    private val allowAllScope = SaverScope { true }

    @Test
    fun destinationSaverRoundTripsAllDestinations() {
        val chatSession = SessionSummary(
            id = "sess-42",
            title = "Real Analysis",
            createdAt = "2026-12-16T00:00:00.000Z",
            updatedAt = "2026-12-16T01:00:00.000Z",
            courseId = "course-7",
            icon = "sigma",
            roadmapId = "rm-1",
            roadmapNodeId = "node-3",
        )
        val destinations = listOf(
            MivraDestination.Courses,
            MivraDestination.Sessions,
            MivraDestination.Review,
            MivraDestination.Notes,
            MivraDestination.CourseOverview(courseId = "course-7", title = "Real Analysis"),
            MivraDestination.LessonReader(
                courseId = "course-7",
                lessonId = "lesson-2",
                courseTitle = "Real Analysis",
                focusSectionId = "sec-3",
            ),
            MivraDestination.LessonReader(
                courseId = "course-7",
                lessonId = "lesson-2",
                courseTitle = "Real Analysis",
                focusSectionId = null,
            ),
            MivraDestination.NoteDetail(noteId = "note-9", title = "Cauchy Sequences"),
            MivraDestination.Roadmap(roadmapId = "rm-1", title = "Systems", returnTab = MivraTopLevelTab.Sessions),
            MivraDestination.ServerSettings(returnTab = MivraTopLevelTab.Review),
            MivraDestination.Chat(session = chatSession, returnTab = MivraTopLevelTab.Review),
        )

        for (dest in destinations) {
            val saved = with(MivraDestinationSaver) { allowAllScope.save(dest) }!!
            val restored = MivraDestinationSaver.restore(saved)
            assertEquals(dest, restored)
        }
    }

    @Test
    fun connectionFingerprintDoesNotExposeRawTokenAndDetectsChanges() {
        val conn1 = ServerConnection(url = "https://mivra.example.com", token = "super-secret-token-123")
        val conn2 = ServerConnection(url = "https://mivra.example.com", token = "super-secret-token-456")
        val conn3 = ServerConnection(url = "https://other.example.com", token = "super-secret-token-123")

        val fp1 = connectionFingerprint(conn1)
        val fp2 = connectionFingerprint(conn2)
        val fp3 = connectionFingerprint(conn3)

        assertFalse(fp1.contains("super-secret-token"))
        assertEquals(fp1, connectionFingerprint(conn1.copy()))
        assertNotEquals(fp1, fp2)
        assertNotEquals(fp1, fp3)
    }
}
