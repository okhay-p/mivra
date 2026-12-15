package com.okhayp.mivra

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.PairingRepository
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.ui.chat.ChatScreen
import com.okhayp.mivra.ui.chat.ChatViewModel
import com.okhayp.mivra.ui.pairing.PairingScreen
import com.okhayp.mivra.ui.pairing.PairingViewModel
import com.okhayp.mivra.ui.sessions.SessionsScreen
import com.okhayp.mivra.ui.sessions.SessionsViewModel
import com.okhayp.mivra.ui.theme.MivraTheme
import java.security.MessageDigest

internal sealed interface MivraDestination {
    data object Sessions : MivraDestination
    data class Chat(val session: SessionSummary) : MivraDestination
    data object ServerSettings : MivraDestination
}

internal val MivraDestinationSaver: Saver<MivraDestination, Any> = listSaver(
    save = { dest ->
        when (dest) {
            MivraDestination.Sessions -> listOf("sessions")
            MivraDestination.ServerSettings -> listOf("settings")
            is MivraDestination.Chat -> listOf(
                "chat",
                dest.session.id,
                dest.session.title,
                dest.session.createdAt,
                dest.session.updatedAt,
                dest.session.courseId.orEmpty(),
                dest.session.icon.orEmpty(),
                dest.session.roadmapId.orEmpty(),
                dest.session.roadmapNodeId.orEmpty(),
            )
        }
    },
    restore = { saved ->
        when (saved.firstOrNull()) {
            "settings" -> MivraDestination.ServerSettings
            "chat" -> if (saved.size >= 9) {
                MivraDestination.Chat(
                    SessionSummary(
                        id = saved[1],
                        title = saved[2],
                        createdAt = saved[3],
                        updatedAt = saved[4],
                        courseId = saved[5].ifEmpty { null },
                        icon = saved[6].ifEmpty { null },
                        roadmapId = saved[7].ifEmpty { null },
                        roadmapNodeId = saved[8].ifEmpty { null },
                    ),
                )
            } else {
                MivraDestination.Sessions
            }
            else -> MivraDestination.Sessions
        }
    },
)

internal fun connectionFingerprint(connection: ServerConnection): String {
    val digest = MessageDigest.getInstance("SHA-256")
        .digest("${connection.url}\u0000${connection.token}".toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }
}

private val ServerConnectionKeySaver: Saver<String?, Any> = Saver(
    save = { it.orEmpty() },
    restore = { (it as? String)?.ifEmpty { null } },
)

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun MivraApp() {
    MivraTheme {
        val context = LocalContext.current
        val apiClient = remember { MivraApiClient() }
        val pairingFactory = remember(context, apiClient) {
            PairingViewModel.Factory(
                repository = PairingRepository(context),
                apiClient = apiClient,
            )
        }
        val sessionsFactory = remember(apiClient) {
            SessionsViewModel.Factory(apiClient = apiClient)
        }
        val chatFactory = remember(apiClient) {
            ChatViewModel.Factory(apiClient = apiClient)
        }

        val pairingViewModel: PairingViewModel = viewModel(factory = pairingFactory)
        val sessionsViewModel: SessionsViewModel = viewModel(factory = sessionsFactory)
        val chatViewModel: ChatViewModel = viewModel(factory = chatFactory)

        val pairingState by pairingViewModel.uiState.collectAsStateWithLifecycle()
        val connection = pairingState.savedConnection
        val connectionKey = remember(connection) { connection?.let(::connectionFingerprint) }

        var destination by rememberSaveable(stateSaver = MivraDestinationSaver) {
            mutableStateOf<MivraDestination>(MivraDestination.Sessions)
        }
        var lastConnectionKey by rememberSaveable(stateSaver = ServerConnectionKeySaver) {
            mutableStateOf<String?>(null)
        }

        LaunchedEffect(pairingState.isLoadingSaved, connectionKey) {
            if (pairingState.isLoadingSaved) return@LaunchedEffect
            if (connection == null) {
                destination = MivraDestination.Sessions
                lastConnectionKey = null
                chatViewModel.clearConnection()
                sessionsViewModel.clearConnection()
            } else {
                val connectionChanged = lastConnectionKey != null && lastConnectionKey != connectionKey
                lastConnectionKey = connectionKey
                if (connectionChanged) {
                    destination = MivraDestination.Sessions
                }
                chatViewModel.syncConnection(connection)
                sessionsViewModel.bindConnection(connection)
                val currentDest = destination
                if (currentDest is MivraDestination.Chat &&
                    chatViewModel.uiState.value.sessionId != currentDest.session.id
                ) {
                    chatViewModel.openSession(connection, currentDest.session)
                }
            }
        }

        when {
            pairingState.isLoadingSaved -> {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        LoadingIndicator()
                    }
                }
            }
            connection == null -> {
                PairingScreen(viewModel = pairingViewModel)
            }
            else -> {
                when (val dest = destination) {
                    MivraDestination.Sessions -> {
                        SessionsScreen(
                            viewModel = sessionsViewModel,
                            onOpenSession = { session ->
                                chatViewModel.openSession(connection, session)
                                destination = MivraDestination.Chat(session)
                            },
                            onOpenServerSettings = {
                                destination = MivraDestination.ServerSettings
                            },
                        )
                    }
                    is MivraDestination.Chat -> {
                        BackHandler {
                            destination = MivraDestination.Sessions
                            sessionsViewModel.refresh()
                        }
                        ChatScreen(
                            viewModel = chatViewModel,
                            onNavigateBack = {
                                destination = MivraDestination.Sessions
                                sessionsViewModel.refresh()
                            },
                        )
                    }
                    MivraDestination.ServerSettings -> {
                        BackHandler {
                            destination = MivraDestination.Sessions
                        }
                        PairingScreen(
                            viewModel = pairingViewModel,
                            onBack = { destination = MivraDestination.Sessions },
                        )
                    }
                }
            }
        }
    }
}
