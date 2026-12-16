package com.okhayp.mivra.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.okhayp.mivra.MainActivity
import com.okhayp.mivra.R

const val DUE_REVIEW_CHANNEL_ID = "mivra_due_reviews"
const val DUE_REVIEW_NOTIFICATION_ID = 20501
const val EXTRA_OPEN_TAB = "com.okhayp.mivra.OPEN_TAB"

data class DueReviewNotificationCopy(
    val title: String,
    val body: String,
)

/**
 * Pure helper computing human-friendly local notification title and body for due concept
 * reviews and/or due flashcards.
 */
fun buildDueReviewNotificationCopy(
    conceptDueCount: Int,
    flashcardDueCount: Int = 0,
    topConcepts: List<String> = emptyList(),
): DueReviewNotificationCopy {
    val concepts = conceptDueCount.coerceAtLeast(0)
    val flashcards = flashcardDueCount.coerceAtLeast(0)
    val total = concepts + flashcards

    val title = when {
        concepts > 0 && flashcards > 0 ->
            "$concepts ${if (concepts == 1) "review" else "reviews"} & $flashcards ${if (flashcards == 1) "flashcard" else "flashcards"} due"
        flashcards > 0 ->
            if (flashcards == 1) "1 flashcard due in Mivra" else "$flashcards flashcards due in Mivra"
        else ->
            if (total == 1) "1 review due in Mivra" else "$total reviews due in Mivra"
    }

    val preview = topConcepts.map { it.trim() }.filter { it.isNotEmpty() }.take(3)
    val body = when {
        preview.isNotEmpty() && concepts > preview.size ->
            "Up next: ${preview.joinToString(", ")} and ${concepts - preview.size} more."
        preview.isNotEmpty() ->
            "Up next: ${preview.joinToString(", ")}."
        flashcards > 0 ->
            "Open Mivra to review your due flashcards."
        else ->
            "Open Review to practice your due concepts and flashcards."
    }
    return DueReviewNotificationCopy(title = title, body = body)
}

/**
 * Pure helper deciding whether a background check should post a notification,
 * preventing duplicate alerts within [minIntervalMs].
 */
fun shouldNotifyForDueReviews(
    enabled: Boolean,
    dueCount: Int,
    lastNotifiedEpochMs: Long,
    nowEpochMs: Long,
    minIntervalMs: Long,
): Boolean {
    if (!enabled || dueCount <= 0) return false
    if (lastNotifiedEpochMs <= 0L) return true
    val elapsed = nowEpochMs - lastNotifiedEpochMs
    return elapsed >= minIntervalMs.coerceAtLeast(0L)
}

object ReviewNotificationManager {

    fun ensureChannel(context: Context): NotificationChannel? {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return null
        val existing = manager.getNotificationChannel(DUE_REVIEW_CHANNEL_ID)
        if (existing != null) return existing
        val channel = NotificationChannel(
            DUE_REVIEW_CHANNEL_ID,
            "Due review reminders",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Local reminders when spaced-repetition reviews or flashcards are due."
        }
        manager.createNotificationChannel(channel)
        return manager.getNotificationChannel(DUE_REVIEW_CHANNEL_ID) ?: channel
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * Checks runtime permission, app-level notification toggle, and channel importance so we
     * never record a notification as delivered when Android will suppress it.
     */
    fun canDeliverNotifications(context: Context): Boolean {
        if (!hasNotificationPermission(context)) return false
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        val channel = ensureChannel(context) ?: return false
        return channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun postDueReviewNotification(
        context: Context,
        conceptDueCount: Int,
        flashcardDueCount: Int = 0,
        topConcepts: List<String> = emptyList(),
    ): Boolean {
        val total = conceptDueCount.coerceAtLeast(0) + flashcardDueCount.coerceAtLeast(0)
        if (total <= 0 || !canDeliverNotifications(context)) return false
        val copy = buildDueReviewNotificationCopy(
            conceptDueCount = conceptDueCount,
            flashcardDueCount = flashcardDueCount,
            topConcepts = topConcepts,
        )

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_TAB, "review")
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            DUE_REVIEW_NOTIFICATION_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(context, DUE_REVIEW_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(copy.title)
            .setContentText(copy.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(copy.body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        return try {
            NotificationManagerCompat.from(context).notify(DUE_REVIEW_NOTIFICATION_ID, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    fun cancelDueReviewNotification(context: Context) {
        NotificationManagerCompat.from(context).cancel(DUE_REVIEW_NOTIFICATION_ID)
    }
}
