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

class MainActivity : ComponentActivity() {

    private var pendingShare by mutableStateOf<IncomingShare?>(null)
    private var pendingOpenTab by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleIntent(intent)
        enableEdgeToEdge()
        setContent {
            MivraApp(
                incomingShare = pendingShare,
                onDismissIncomingShare = { pendingShare = null },
                requestedOpenTab = pendingOpenTab,
                onConsumedOpenTab = { pendingOpenTab = null },
            )
        }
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
        val share = extractIncomingShare(intent, contentResolver)
        if (share != null) {
            pendingShare = share
        }
    }
}
