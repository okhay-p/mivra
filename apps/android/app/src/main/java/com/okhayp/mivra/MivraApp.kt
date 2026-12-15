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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.PairingRepository
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.ui.chat.ChatScreen
import com.okhayp.mivra.ui.chat.ChatViewModel
import com.okhayp.mivra.ui.pairing.PairingScreen
import com.okhayp.mivra.ui.pairing.PairingViewModel
import com.okhayp.mivra.ui.sessions.SessionsScreen
import com.okhayp.mivra.ui.sessions.SessionsViewModel
import com.okhayp.mivra.ui.theme.MivraTheme

private sealed interface MivraDestination {
    data object Sessions : MivraDestination
    data class Chat(val session: SessionSummary) : MivraDestination
    data object ServerSettings : MivraDestination
}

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

        var destination by remember { mutableStateOf<MivraDestination>(MivraDestination.Sessions) }

        LaunchedEffect(connection) {
            destination = MivraDestination.Sessions
            chatViewModel.clearConnection()
            if (connection == null) {
                sessionsViewModel.clearConnection()
            } else {
                sessionsViewModel.bindConnection(connection)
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
