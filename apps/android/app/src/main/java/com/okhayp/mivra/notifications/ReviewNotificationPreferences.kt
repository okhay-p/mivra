package com.okhayp.mivra.notifications

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.reviewNotificationDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "mivra_review_notifications",
)

data class ReviewReminderSettings(
    val enabled: Boolean = false,
    val intervalHours: Int = DEFAULT_REMINDER_INTERVAL_HOURS,
    val lastNotifiedEpochMs: Long = 0L,
    val lastNotifiedCount: Int = 0,
)

const val DEFAULT_REMINDER_INTERVAL_HOURS: Int = 12
const val MIN_REMINDER_INTERVAL_HOURS: Int = 6
const val MAX_REMINDER_INTERVAL_HOURS: Int = 24

class ReviewNotificationPreferences(
    private val context: Context,
) {
    private val store get() = context.applicationContext.reviewNotificationDataStore

    val settings: Flow<ReviewReminderSettings> = store.data.map { prefs ->
        ReviewReminderSettings(
            enabled = prefs[KEY_ENABLED] ?: false,
            intervalHours = (prefs[KEY_INTERVAL_HOURS] ?: DEFAULT_REMINDER_INTERVAL_HOURS)
                .coerceIn(MIN_REMINDER_INTERVAL_HOURS, MAX_REMINDER_INTERVAL_HOURS),
            lastNotifiedEpochMs = prefs[KEY_LAST_NOTIFIED_MS] ?: 0L,
            lastNotifiedCount = prefs[KEY_LAST_NOTIFIED_COUNT] ?: 0,
        )
    }

    suspend fun current(): ReviewReminderSettings = settings.first()

    suspend fun setEnabled(enabled: Boolean) {
        store.edit { prefs ->
            prefs[KEY_ENABLED] = enabled
        }
    }

    suspend fun setIntervalHours(hours: Int) {
        val clamped = hours.coerceIn(MIN_REMINDER_INTERVAL_HOURS, MAX_REMINDER_INTERVAL_HOURS)
        store.edit { prefs ->
            prefs[KEY_INTERVAL_HOURS] = clamped
        }
    }

    suspend fun recordNotification(epochMs: Long, dueCount: Int) {
        store.edit { prefs ->
            prefs[KEY_LAST_NOTIFIED_MS] = epochMs
            prefs[KEY_LAST_NOTIFIED_COUNT] = dueCount
        }
    }

    companion object {
        private val KEY_ENABLED = booleanPreferencesKey("enabled")
        private val KEY_INTERVAL_HOURS = intPreferencesKey("interval_hours")
        private val KEY_LAST_NOTIFIED_MS = longPreferencesKey("last_notified_ms")
        private val KEY_LAST_NOTIFIED_COUNT = intPreferencesKey("last_notified_count")
    }
}
