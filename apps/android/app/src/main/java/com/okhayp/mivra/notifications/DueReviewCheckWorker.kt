package com.okhayp.mivra.notifications

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.PairingRepository
import com.okhayp.mivra.data.ServerConnection
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first

private const val UNIQUE_REVIEW_WORK_NAME = "mivra_due_review_check"

sealed interface DueCheckOutcome {
    data class Due(
        val conceptDueCount: Int,
        val flashcardDueCount: Int,
        val topConcepts: List<String>,
    ) : DueCheckOutcome {
        val totalDue: Int get() = conceptDueCount + flashcardDueCount
    }

    data object NoneDue : DueCheckOutcome
    data class Failed(val isAuthError: Boolean) : DueCheckOutcome
}

/**
 * Fetches both the graded concept review queue (`GET /api/review/due`) and the self-rated
 * flashcard schedule summary (`GET /api/flashcards/due`) so overdue flashcards trigger
 * reminders even when no graded concepts are due.
 */
suspend fun fetchCombinedDueCheck(
    client: MivraLearningClient,
    connection: ServerConnection,
): DueCheckOutcome = coroutineScope {
    val reviewsDeferred = async { client.getDueReviews(connection) }
    val flashcardsDeferred = async { client.getDueFlashcards(connection) }
    val reviewsResult = reviewsDeferred.await()
    val flashcardsResult = flashcardsDeferred.await()

    if (reviewsResult is ApiResult.Failure && flashcardsResult is ApiResult.Failure) {
        return@coroutineScope DueCheckOutcome.Failed(
            isAuthError = reviewsResult.isAuthError || flashcardsResult.isAuthError,
        )
    }

    val conceptDue = (reviewsResult as? ApiResult.Success)?.data?.total?.coerceAtLeast(0) ?: 0
    val topConcepts = (reviewsResult as? ApiResult.Success)?.data?.items?.map { it.concept }.orEmpty()
    val flashcardDue = (flashcardsResult as? ApiResult.Success)?.data?.dueCount?.coerceAtLeast(0) ?: 0

    if (conceptDue + flashcardDue <= 0) {
        val partialFailure = (reviewsResult as? ApiResult.Failure) ?: (flashcardsResult as? ApiResult.Failure)
        if (partialFailure != null) {
            DueCheckOutcome.Failed(isAuthError = partialFailure.isAuthError)
        } else {
            DueCheckOutcome.NoneDue
        }
    } else {
        DueCheckOutcome.Due(
            conceptDueCount = conceptDue,
            flashcardDueCount = flashcardDue,
            topConcepts = topConcepts,
        )
    }
}

/**
 * Periodic WorkManager worker that checks `GET /api/review/due` and `GET /api/flashcards/due`
 * on the paired Mivra server and posts a local Android notification when either has items due
 * (ADR-020, issue #205).
 */
class DueReviewCheckWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val prefs = ReviewNotificationPreferences(applicationContext)
        val settings = prefs.current()
        if (!settings.enabled) {
            ReviewNotificationManager.cancelDueReviewNotification(applicationContext)
            return Result.success()
        }

        val connection = PairingRepository(applicationContext).connection.first()
            ?: return Result.success()

        val client = MivraApiClient()
        return when (val outcome = fetchCombinedDueCheck(client, connection)) {
            is DueCheckOutcome.NoneDue -> {
                ReviewNotificationManager.cancelDueReviewNotification(applicationContext)
                Result.success()
            }
            is DueCheckOutcome.Due -> {
                val now = System.currentTimeMillis()
                val minIntervalMs = TimeUnit.HOURS.toMillis(settings.intervalHours.toLong())
                if (shouldNotifyForDueReviews(
                        enabled = settings.enabled,
                        dueCount = outcome.totalDue,
                        lastNotifiedEpochMs = settings.lastNotifiedEpochMs,
                        nowEpochMs = now,
                        minIntervalMs = minIntervalMs,
                    )
                ) {
                    val posted = ReviewNotificationManager.postDueReviewNotification(
                        context = applicationContext,
                        conceptDueCount = outcome.conceptDueCount,
                        flashcardDueCount = outcome.flashcardDueCount,
                        topConcepts = outcome.topConcepts,
                    )
                    if (posted) {
                        prefs.recordNotification(epochMs = now, dueCount = outcome.totalDue)
                    }
                }
                Result.success()
            }
            is DueCheckOutcome.Failed -> {
                if (outcome.isAuthError) Result.failure() else Result.retry()
            }
        }
    }
}

object ReviewNotificationScheduler {

    fun syncSchedule(
        context: Context,
        enabled: Boolean,
        intervalHours: Int = DEFAULT_REMINDER_INTERVAL_HOURS,
    ) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        if (!enabled) {
            workManager.cancelUniqueWork(UNIQUE_REVIEW_WORK_NAME)
            ReviewNotificationManager.cancelDueReviewNotification(context)
            return
        }

        val hours = intervalHours.coerceIn(MIN_REMINDER_INTERVAL_HOURS, MAX_REMINDER_INTERVAL_HOURS)
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<DueReviewCheckWorker>(
            hours.toLong(),
            TimeUnit.HOURS,
        )
            .setConstraints(constraints)
            .build()

        workManager.enqueueUniquePeriodicWork(
            UNIQUE_REVIEW_WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request,
        )
    }
}
