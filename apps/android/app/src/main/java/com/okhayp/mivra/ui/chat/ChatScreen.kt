package com.okhayp.mivra.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.AssistChip
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.cache.ReachabilityState
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import com.okhayp.mivra.ui.artifacts.ArtifactViewCard
import com.okhayp.mivra.ui.artifacts.PlacementChoice
import com.okhayp.mivra.ui.common.OfflineStatusBanner
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ChatScreen(
    viewModel: ChatViewModel,
    onNavigateBack: () -> Unit,
    modifier: Modifier = Modifier,
    reachability: ReachabilityState = ReachabilityState(),
    onRetryReachability: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val isOffline = reachability.isOffline
    val listState = rememberLazyListState()

    val displayedMessages = if (state.streamingMessage != null) {
        state.messages + state.streamingMessage!!
    } else {
        state.messages
    }

    var isFollowingBottom by rememberSaveable(state.sessionId) { mutableStateOf(true) }
    var isUserDragging by remember { mutableStateOf(false) }
    val currentIsStreaming by rememberUpdatedState(state.isStreaming)

    LaunchedEffect(listState.interactionSource) {
        listState.interactionSource.interactions.collect { interaction ->
            when (interaction) {
                is DragInteraction.Start -> {
                    isUserDragging = true
                    isFollowingBottom = false
                }
                is DragInteraction.Stop, is DragInteraction.Cancel -> {
                    isUserDragging = false
                    if (!listState.isScrollInProgress) {
                        isFollowingBottom = !listState.canScrollForward
                    }
                }
            }
        }
    }

    // Resume following when a scroll/fling settles at the bottom, and disengage if it settles away.
    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress to listState.canScrollForward }
            .distinctUntilChanged()
            .collect { (inProgress, canScrollForward) ->
                if (!inProgress && !isUserDragging) {
                    if (!canScrollForward) {
                        isFollowingBottom = true
                    } else if (isFollowingBottom && !currentIsStreaming) {
                        isFollowingBottom = false
                    }
                }
            }
    }

    // Keep the viewport anchored to the bottom sentinel while following, without overriding manual scroll.
    val streamingContentLength = state.streamingMessage?.parts?.sumOf { part ->
        when (part) {
            is UiMessagePart.Text -> part.text.length
            is UiMessagePart.Reasoning -> part.text.length
            else -> 1
        }
    } ?: 0
    val bottomSentinelIndex = displayedMessages.size
    LaunchedEffect(displayedMessages.size, streamingContentLength, isFollowingBottom) {
        if (displayedMessages.isNotEmpty() && isFollowingBottom && !isUserDragging) {
            listState.scrollToItem(bottomSentinelIndex)
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "Back to chats",
                        )
                    }
                },
                title = {
                    Text(
                        text = state.sessionTitle.ifBlank { "Chat" },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                actions = {
                    AssistChip(
                        onClick = viewModel::openModelPicker,
                        enabled = !isOffline,
                        label = {
                            Text(
                                text = shortModelLabel(state.modelPicker),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 150.dp),
                            )
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.AutoAwesome,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                        },
                        modifier = Modifier.padding(end = 8.dp),
                    )
                },
            )
        },
        bottomBar = {
            ChatComposerBar(
                text = state.composerText,
                isStreaming = state.isStreaming,
                isOffline = isOffline,
                errorMessage = state.errorMessage,
                onTextChanged = viewModel::onComposerChanged,
                onSend = {
                    isFollowingBottom = true
                    viewModel.sendMessage()
                },
                onStop = viewModel::stopStreaming,
                onDismissError = viewModel::clearError,
            )
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            OfflineStatusBanner(
                reachability = reachability,
                onRetry = onRetryReachability,
            )
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) {
            when {
                state.isLoadingMessages -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        LoadingIndicator()
                        Text(
                            text = "Loading conversation…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                displayedMessages.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .padding(horizontal = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "Ask your tutor anything",
                            style = MaterialTheme.typography.titleMedium,
                        )
                        Text(
                            text = "Replies stream live with Markdown, syntax-highlighted code blocks, and native LaTeX math.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                else -> {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        items(
                            items = displayedMessages,
                            key = { it.id },
                        ) { message ->
                            val isActiveStreaming = state.isStreaming &&
                                state.streamingMessage?.id == message.id
                            MessageItem(
                                message = message,
                                isStreaming = isActiveStreaming,
                                isReplyInProgress = state.isStreaming,
                                isOffline = isOffline,
                                submittingArtifactIds = state.submittingArtifactIds,
                                flashcardSchedules = state.flashcardSchedules,
                                ratingFlashcardKeys = state.ratingFlashcardKeys,
                                onSubmitMultipleChoice = viewModel::submitMultipleChoice,
                                onSubmitPlacement = viewModel::submitPlacementQuestion,
                                onSubmitInterviewContext = viewModel::submitInterviewContext,
                                onRateFlashcard = viewModel::rateFlashcard,
                            )
                        }
                        item(key = "chat-bottom-sentinel") {
                            Spacer(modifier = Modifier.height(1.dp))
                        }
                    }
                }
            }
        }
        }
    }

    if (state.isModelPickerOpen && !isOffline) {
        ModelPickerSheet(
            picker = state.modelPicker,
            isLoading = state.isLoadingModels,
            isUpdating = state.isUpdatingModel,
            onSelectModel = viewModel::selectModel,
            onDismiss = viewModel::dismissModelPicker,
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun MessageItem(
    message: UiMessage,
    isStreaming: Boolean,
    isReplyInProgress: Boolean = isStreaming,
    isOffline: Boolean = false,
    submittingArtifactIds: Set<String> = emptySet(),
    flashcardSchedules: Map<String, Map<String, FlashcardSchedule>> = emptyMap(),
    ratingFlashcardKeys: Set<String> = emptySet(),
    onSubmitMultipleChoice: (artifactId: String, optionIndex: Int) -> Unit = { _, _ -> },
    onSubmitPlacement: (artifactId: String, choice: PlacementChoice) -> Unit = { _, _ -> },
    onSubmitInterviewContext: (artifactId: String, text: String?, skipped: Boolean) -> Unit = { _, _, _ -> },
    onRateFlashcard: (artifactId: String, cardId: String, rating: String, onSuccess: () -> Unit) -> Unit = { _, _, _, _ -> },
) {
    when (message.role) {
        UiMessageRole.User -> {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                Surface(
                    shape = MaterialTheme.shapes.large,
                    color = MaterialTheme.colorScheme.primaryContainer,
                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.widthIn(max = 320.dp),
                ) {
                    val userText = message.parts
                        .filterIsInstance<UiMessagePart.Text>()
                        .joinToString("\n") { it.text }
                    Text(
                        text = userText,
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    )
                }
            }
        }
        UiMessageRole.Assistant, UiMessageRole.System -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                message.metadata?.model?.takeIf { it.isNotBlank() }?.let { modelId ->
                    Text(
                        text = modelId,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                for (part in message.parts) {
                    when (part) {
                        is UiMessagePart.Reasoning -> {
                            if (part.text.isNotBlank()) {
                                ReasoningCard(
                                    text = part.text,
                                    isStreaming = part.state == "streaming" && isStreaming,
                                )
                            }
                        }
                        is UiMessagePart.Text -> {
                            if (part.text.isNotBlank()) {
                                MarkdownText(
                                    markdown = part.text,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                        is UiMessagePart.DataArtifact -> {
                            val artifact = part.data
                            ArtifactViewCard(
                                artifact = artifact,
                                readOnly = isReplyInProgress || isOffline,
                                readOnlyHint = if (isOffline) {
                                    "Offline — reconnect to submit answers."
                                } else {
                                    null
                                },
                                flashcardsReadOnly = isReplyInProgress || isOffline,
                                flashcardsReadOnlyHint = if (isOffline) {
                                    "Offline — reconnect to save flashcard ratings."
                                } else {
                                    null
                                },
                                isOffline = isOffline,
                                isSubmitting = artifact.id in submittingArtifactIds,
                                flashcardSchedules = flashcardSchedules[artifact.id].orEmpty(),
                                ratingInFlightCardIds = ratingFlashcardKeys
                                    .filter { it.startsWith("${artifact.id}:") }
                                    .map { it.substringAfter(':') }
                                    .toSet(),
                                onSubmitMultipleChoice = { idx -> onSubmitMultipleChoice(artifact.id, idx) },
                                onSubmitPlacement = { choice -> onSubmitPlacement(artifact.id, choice) },
                                onSubmitInterviewContext = { text, skipped ->
                                    onSubmitInterviewContext(artifact.id, text, skipped)
                                },
                                onRateFlashcard = { cardId, rating, onSuccess ->
                                    onRateFlashcard(artifact.id, cardId, rating, onSuccess)
                                },
                            )
                        }
                        is UiMessagePart.StepStart, is UiMessagePart.Unknown -> Unit
                    }
                }

                if (isStreaming) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        LoadingIndicator(modifier = Modifier.size(20.dp))
                        Text(
                            text = if (message.parts.isEmpty()) "Thinking…" else "Streaming…",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ReasoningCard(
    text: String,
    isStreaming: Boolean,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { expanded = !expanded },
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Psychology,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = if (isStreaming) "Thinking…" else "Thought process",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Icon(
                    imageVector = if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    contentDescription = if (expanded) "Collapse reasoning" else "Expand reasoning",
                    modifier = Modifier.size(18.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            AnimatedVisibility(visible = expanded) {
                Text(
                    text = text,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun ChatComposerBar(
    text: String,
    isStreaming: Boolean,
    isOffline: Boolean,
    errorMessage: String?,
    onTextChanged: (String) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onDismissError: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current

    Surface(
        tonalElevation = 2.dp,
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            errorMessage?.let { message ->
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.small,
                    color = semantics.destructiveContainer,
                    contentColor = semantics.onDestructiveContainer,
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 10.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.ErrorOutline,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = message,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            onClick = onDismissError,
                            modifier = Modifier.size(28.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Close,
                                contentDescription = "Dismiss error",
                                modifier = Modifier.size(16.dp),
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = text,
                    onValueChange = onTextChanged,
                    modifier = Modifier.weight(1f),
                    placeholder = {
                        Text(
                            if (isOffline) "Offline — reconnect to send messages" else "Message Mivra…",
                        )
                    },
                    maxLines = 5,
                    enabled = !isStreaming && !isOffline,
                    shape = MaterialTheme.shapes.large,
                )

                if (isStreaming) {
                    FilledIconButton(
                        onClick = onStop,
                        colors = IconButtonDefaults.filledIconButtonColors(
                            containerColor = semantics.destructiveContainer,
                            contentColor = semantics.onDestructiveContainer,
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Stop,
                            contentDescription = "Stop reply",
                        )
                    }
                } else {
                    FilledIconButton(
                        onClick = onSend,
                        enabled = !isOffline && text.isNotBlank(),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.Send,
                            contentDescription = "Send message",
                        )
                    }
                }
            }
        }
    }
}
