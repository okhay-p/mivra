package com.okhayp.mivra

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.okhayp.mivra.notifications.EXTRA_OPEN_TAB
import com.okhayp.mivra.notifications.ReviewNotificationManager
import com.okhayp.mivra.ui.share.IncomingShare
import com.okhayp.mivra.ui.share.extractIncomingShare

private const val STATE_CONSUMED_SHARE_INTENT = "com.okhayp.mivra.CONSUMED_SHARE_INTENT"

class MainActivity : ComponentActivity() {

    private var deliveredShareEvent by mutableStateOf<Pair<Long, IncomingShare>?>(null)
    private var shareEventSeq: Long = 0L
    private var pendingOpenTab by mutableStateOf<String?>(null)
    private var consumedInitialShareIntent: Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        consumedInitialShareIntent = savedInstanceState?.getBoolean(STATE_CONSUMED_SHARE_INTENT, false) == true
        if (!consumedInitialShareIntent) {
            handleIntent(intent)
        }
        enableEdgeToEdge()
        setContent {
            MivraApp(
                incomingShareEvent = deliveredShareEvent,
                onConsumedShareEvent = { deliveredShareEvent = null },
                requestedOpenTab = pendingOpenTab,
                onConsumedOpenTab = { pendingOpenTab = null },
            )
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(STATE_CONSUMED_SHARE_INTENT, consumedInitialShareIntent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent == null) return
        val tab = intent.getStringExtra(EXTRA_OPEN_TAB)
        if (!tab.isNullOrBlank()) {
            pendingOpenTab = tab
            if (tab == "review") {
                ReviewNotificationManager.cancelDueReviewNotification(this)
            }
            intent.removeExtra(EXTRA_OPEN_TAB)
        }
        val share = extractIncomingShare(intent)
        if (share != null) {
            consumedInitialShareIntent = true
            shareEventSeq += 1L
            deliveredShareEvent = shareEventSeq to share
            // Clear the ACTION_SEND payload so subsequent recreations never re-deliver it.
            setIntent(Intent(Intent.ACTION_MAIN))
        }
    }
}
