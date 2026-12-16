package com.okhayp.mivra.ui.share

import com.okhayp.mivra.notifications.buildDueReviewNotificationCopy
import com.okhayp.mivra.notifications.shouldNotifyForDueReviews
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareAndNotificationsTest {

    @Test
    fun `parseShareText handles plain text, links, markdown, and blank input`() {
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

        val linkWithoutSubject = parseShareText("https://www.example.org/docs/intro")
        assertNotNull(linkWithoutSubject)
        assertEquals("example.org/docs/intro", linkWithoutSubject!!.suggestedTitle)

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
    fun `buildDueReviewNotificationCopy formats singular, plural, and overflow counts`() {
        val one = buildDueReviewNotificationCopy(1, listOf("Recursion"))
        assertEquals("1 review due in Mivra", one.title)
        assertEquals("Up next: Recursion.", one.body)

        val many = buildDueReviewNotificationCopy(5, listOf("BFS", "DFS", "Dijkstra", "Bellman-Ford"))
        assertEquals("5 reviews due in Mivra", many.title)
        assertEquals("Up next: BFS, DFS, Dijkstra and 2 more.", many.body)

        val noNames = buildDueReviewNotificationCopy(2, emptyList())
        assertEquals("2 reviews due in Mivra", noNames.title)
        assertTrue(noNames.body.contains("Open Review"))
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
}
