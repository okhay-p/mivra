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
import com.okhayp.mivra.data.PairingRepository
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.first

private const val UNIQUE_REVIEW_WORK_NAME = "mivra_due_review_check"

/**
 * Periodic WorkManager worker that checks `GET /api/review/due` on the paired Mivra server
 * and posts a local Android notification when reviews are due (ADR-020, issue #205).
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
        return when (val result = client.getDueReviews(connection)) {
            is ApiResult.Success -> {
                val queue = result.data
                if (queue.total <= 0) {
                    ReviewNotificationManager.cancelDueReviewNotification(applicationContext)
                } else {
                    val now = System.currentTimeMillis()
                    val minIntervalMs = TimeUnit.HOURS.toMillis(settings.intervalHours.toLong())
                    if (shouldNotifyForDueReviews(
                            enabled = settings.enabled,
                            dueCount = queue.total,
                            lastNotifiedEpochMs = settings.lastNotifiedEpochMs,
                            nowEpochMs = now,
                            minIntervalMs = minIntervalMs,
                        )
                    ) {
                        val posted = ReviewNotificationManager.postDueReviewNotification(
                            context = applicationContext,
                            dueCount = queue.total,
                            topConcepts = queue.items.map { it.concept },
                        )
                        if (posted) {
                            prefs.recordNotification(epochMs = now, dueCount = queue.total)
                        }
                    }
                }
                Result.success()
            }
            is ApiResult.Failure -> {
                if (result.isAuthError) Result.failure() else Result.retry()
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
