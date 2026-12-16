package com.okhayp.mivra.ui.review

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.ViewList
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Flip
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Style
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.ConceptMastery
import com.okhayp.mivra.data.DueFlashcardDeck
import com.okhayp.mivra.data.DueReviewItem
import com.okhayp.mivra.data.PrerequisiteRecommendation
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.cache.ReachabilityState
import com.okhayp.mivra.notifications.ReviewNotificationManager
import com.okhayp.mivra.notifications.ReviewNotificationPreferences
import com.okhayp.mivra.notifications.ReviewNotificationScheduler
import com.okhayp.mivra.notifications.ReviewReminderSettings
import com.okhayp.mivra.protocol.Flashcard
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckSpec
import com.okhayp.mivra.ui.artifacts.FlashcardDeckArtifact
import com.okhayp.mivra.ui.common.OfflineStatusBanner
import com.okhayp.mivra.ui.courses.CoursesErrorBanner
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlinx.coroutines.launch

private const val MAX_BATCH_CONCEPTS = 5

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
fun ReviewScreen(
    viewModel: ReviewViewModel,
    onStartReviewSession: (session: SessionSummary, initialMessage: String) -> Unit,
    onOpenServerSettings: () -> Unit,
    modifier: Modifier = Modifier,
    reachability: ReachabilityState = ReachabilityState(),
    onRetryReachability: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val isOffline = reachability.isOffline
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            LargeTopAppBar(
                title = { Text("Review") },
                actions = {
                    IconButton(
                        onClick = viewModel::refresh,
                        enabled = !state.isLoading && !state.isRefreshing,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = "Refresh review queue",
                        )
                    }
                    IconButton(onClick = onOpenServerSettings) {
                        Icon(
                            imageVector = Icons.Outlined.Settings,
                            contentDescription = "Server settings",
                        )
                    }
                },
                scrollBehavior = scrollBehavior,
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
                state.isLoading -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        LoadingIndicator()
                        Text(
                            text = "Checking due reviews…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                else -> {
                    val queue = state.queue
                    val filtered = state.filteredItems

                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(
                            start = 16.dp,
                            end = 16.dp,
                            top = 8.dp,
                            bottom = 32.dp,
                        ),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        state.errorMessage?.let { message ->
                            item(key = "error") {
                                CoursesErrorBanner(
                                    message = message,
                                    onRetry = viewModel::refresh,
                                    onDismiss = viewModel::clearError,
                                )
                            }
                        }

                        item(key = "review-hero") {
                            ReviewHeroCard(
                                totalDue = queue.total,
                                dueFlashcardCount = state.dueFlashcards.dueCount,
                                isBusy = state.startingActionKey != null,
                                isStartingBatch = state.startingActionKey == "batch",
                                isOffline = isOffline,
                                onStartBatchReview = {
                                    val batch = queue.items.take(MAX_BATCH_CONCEPTS).map { it.concept }
                                    viewModel.startReview(
                                        concepts = batch,
                                        actionKey = "batch",
                                        onStarted = onStartReviewSession,
                                    )
                                },
                            )
                        }

                        if (state.dueFlashcards.decks.isNotEmpty()) {
                            item(key = "due-flashcards-heading") {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = "Due flashcards (${state.dueFlashcards.dueCount})",
                                        style = MaterialTheme.typography.titleMedium,
                                    )
                                    Text(
                                        text = "Self-rated flashcard decks due for practice — kept separate from your graded mastery queue.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            items(
                                items = state.dueFlashcards.decks,
                                key = { "due-deck-${it.artifactId}" },
                            ) { deck ->
                                DueFlashcardDeckSection(
                                    deck = deck,
                                    schedules = state.flashcardSchedules[deck.artifactId].orEmpty(),
                                    ratingInFlightCardIds = state.ratingInFlightCardKeys
                                        .filter { it.startsWith("${deck.artifactId}:") }
                                        .map { it.substringAfter(':') }
                                        .toSet(),
                                    isOffline = isOffline,
                                    onRateCard = { cardId, rating, onSuccess ->
                                        viewModel.rateDueFlashcard(deck.artifactId, cardId, rating, onSuccess)
                                    },
                                )
                            }
                        }

                        item(key = "review-reminders") {
                            ReviewRemindersCard()
                        }

                        if (queue.items.isNotEmpty()) {
                            item(key = "view-mode-switch") {
                                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                                    SegmentedButton(
                                        selected = !state.isFlashcardMode,
                                        onClick = { viewModel.setFlashcardMode(false) },
                                        shape = SegmentedButtonDefaults.itemShape(index = 0, count = 2),
                                        icon = {
                                            Icon(
                                                imageVector = Icons.AutoMirrored.Outlined.ViewList,
                                                contentDescription = null,
                                                modifier = Modifier.size(18.dp),
                                            )
                                        },
                                    ) {
                                        Text("Queue")
                                    }
                                    SegmentedButton(
                                        selected = state.isFlashcardMode,
                                        onClick = { viewModel.setFlashcardMode(true) },
                                        shape = SegmentedButtonDefaults.itemShape(index = 1, count = 2),
                                        icon = {
                                            Icon(
                                                imageVector = Icons.Outlined.Style,
                                                contentDescription = null,
                                                modifier = Modifier.size(18.dp),
                                            )
                                        },
                                    ) {
                                        Text("Recall cards")
                                    }
                                }
                            }
                        }

                        if (state.isFlashcardMode && queue.items.isNotEmpty()) {
                            item(key = "concept-flashcards") {
                                ConceptRecallFlashcardDeck(
                                    items = queue.items,
                                    masteryByConcept = state.masteryByConcept,
                                    isBusy = state.startingActionKey != null,
                                    isOffline = isOffline,
                                    onCheckConcept = { item ->
                                        viewModel.startReview(
                                            concepts = listOf(item.concept),
                                            actionKey = "card:${item.concept}",
                                            onStarted = onStartReviewSession,
                                        )
                                    },
                                )
                            }
                        } else {
                            if (queue.recommendations.isNotEmpty()) {
                                item(key = "recommendations-heading") {
                                    Text(
                                        text = "What next",
                                        style = MaterialTheme.typography.titleMedium,
                                    )
                                }
                                items(
                                    items = queue.recommendations,
                                    key = { "rec:${it.prerequisite}:${it.concept}" },
                                ) { rec ->
                                    val actionKey = "drill:${rec.prerequisite}:${rec.concept}"
                                    PrerequisiteDrillCard(
                                        recommendation = rec,
                                        isBusy = state.startingActionKey != null,
                                        isStarting = state.startingActionKey == actionKey,
                                        isOffline = isOffline,
                                        onDrill = {
                                            viewModel.startDrill(rec, onStarted = onStartReviewSession)
                                        },
                                    )
                                }
                            }

                            if (queue.items.isNotEmpty()) {
                                item(key = "queue-filters") {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        for (filter in ReviewFilter.entries) {
                                            FilterChip(
                                                selected = state.filter == filter,
                                                onClick = { viewModel.selectFilter(filter) },
                                                label = { Text(filter.label) },
                                            )
                                        }
                                    }
                                }

                                if (filtered.isEmpty()) {
                                    item(key = "filtered-empty") {
                                        Text(
                                            text = "Nothing under \"${state.filter.label}\" in this queue.",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                } else {
                                    items(
                                        items = filtered,
                                        key = { it.concept },
                                    ) { item ->
                                        val actionKey = "review:${item.concept}"
                                        DueConceptRowCard(
                                            item = item,
                                            mastery = state.masteryByConcept[item.concept],
                                            isBusy = state.startingActionKey != null,
                                            isStarting = state.startingActionKey == actionKey,
                                            isOffline = isOffline,
                                            onReview = {
                                                viewModel.startReview(
                                                    concepts = listOf(item.concept),
                                                    actionKey = actionKey,
                                                    onStarted = onStartReviewSession,
                                                )
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        }
    }
}

@Composable
private fun ReviewHeroCard(
    totalDue: Int,
    dueFlashcardCount: Int,
    isBusy: Boolean,
    isStartingBatch: Boolean,
    isOffline: Boolean,
    onStartBatchReview: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val covered = when {
        totalDue <= 1 -> "this concept"
        totalDue <= MAX_BATCH_CONCEPTS -> "these $totalDue concepts"
        else -> "the first $MAX_BATCH_CONCEPTS concepts"
    }

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = if (totalDue > 0) "Spaced review · $totalDue due" else "Spaced review",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (totalDue == 0 && dueFlashcardCount == 0) {
                    Icon(
                        imageVector = Icons.Outlined.CheckCircle,
                        contentDescription = null,
                        tint = semantics.success,
                    )
                }
                Text(
                    text = when {
                        totalDue == 0 && dueFlashcardCount > 0 ->
                            "$dueFlashcardCount ${if (dueFlashcardCount == 1) "flashcard is" else "flashcards are"} due for review"
                        totalDue == 0 -> "You're all caught up"
                        totalDue == 1 -> "1 concept is ready for a fresh check"
                        else -> "$totalDue concepts are ready for a fresh check"
                    },
                    style = MaterialTheme.typography.titleLarge,
                )
            }
            Text(
                text = when {
                    totalDue == 0 && dueFlashcardCount > 0 ->
                        "No graded concept checks are due right now, but your self-rated flashcards below are ready to practice."
                    totalDue == 0 ->
                        "Nothing is due right now. Concepts return here when an answer was missed or unsure, or when a spaced retention check comes due."
                    else ->
                        "A short tutor session of fresh checks on $covered. One right answer clears an item."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (totalDue > 0) {
                Button(
                    onClick = onStartBatchReview,
                    enabled = !isBusy && !isOffline,
                ) {
                    Text(if (isStartingBatch) "Starting review…" else "Start review")
                    Spacer(modifier = Modifier.size(6.dp))
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.ArrowForward,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                }
                if (isOffline) {
                    Text(
                        text = "Offline — reconnect to start a tutor review session. You can still flip recall cards below.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun PrerequisiteDrillCard(
    recommendation: PrerequisiteRecommendation,
    isBusy: Boolean,
    isStarting: Boolean,
    isOffline: Boolean,
    onDrill: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val statusText = when (recommendation.prerequisiteStatus) {
        "focus" -> "Weak prerequisite"
        "unsure" -> "Unsure prerequisite"
        else -> "Unpractised prerequisite"
    }

    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = recommendation.prerequisite,
                    style = MaterialTheme.typography.titleSmall,
                    color = if (recommendation.prerequisiteStatus == "focus") {
                        semantics.destructive
                    } else {
                        MaterialTheme.colorScheme.onSurface
                    },
                )
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.ArrowForward,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = recommendation.concept,
                    style = MaterialTheme.typography.titleSmall,
                    color = semantics.destructive,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "$statusText · missed concept",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                    onClick = onDrill,
                    enabled = !isBusy && !isOffline,
                ) {
                    Text(if (isStarting) "Starting…" else "Drill first")
                }
            }
        }
    }
}

@Composable
private fun DueConceptRowCard(
    item: DueReviewItem,
    mastery: ConceptMastery?,
    isBusy: Boolean,
    isStarting: Boolean,
    isOffline: Boolean,
    onReview: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val (reasonIcon, reasonTint, reasonTag) = when (item.reason) {
        "missed" -> Triple(Icons.Outlined.ErrorOutline, semantics.destructive, "Missed")
        "unsure" -> Triple(Icons.AutoMirrored.Outlined.HelpOutline, MaterialTheme.colorScheme.onSurfaceVariant, "Unsure")
        else -> Triple(
            Icons.Outlined.History,
            MaterialTheme.colorScheme.onSurfaceVariant,
            if (item.overdueDays == 0) "Due today" else "${item.overdueDays}d overdue",
        )
    }

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(
                imageVector = reasonIcon,
                contentDescription = reasonTag,
                tint = reasonTint,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = item.concept,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                val subtitle = buildString {
                    append(reasonTag)
                    item.course?.title?.takeIf { it.isNotBlank() }?.let {
                        append(" · ")
                        append(it)
                    }
                    if (mastery != null && mastery.attempts > 0) {
                        append(" · ")
                        append("${mastery.correct}/${mastery.attempts} right")
                    }
                }
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            FilledTonalButton(
                onClick = onReview,
                enabled = !isBusy && !isOffline,
            ) {
                Text(if (isStarting) "…" else "Review")
            }
        }
    }
}

@Composable
private fun ConceptRecallFlashcardDeck(
    items: List<DueReviewItem>,
    masteryByConcept: Map<String, ConceptMastery>,
    isBusy: Boolean,
    isOffline: Boolean,
    onCheckConcept: (DueReviewItem) -> Unit,
) {
    var index by remember(items.size) { mutableIntStateOf(0) }
    val safeIndex = index.coerceIn(0, items.lastIndex)
    val item = items[safeIndex]
    val mastery = masteryByConcept[item.concept]
    var flipped by remember(item.concept) { mutableStateOf(false) }

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Concept recall self-check",
                    style = MaterialTheme.typography.titleSmall,
                )
                Text(
                    text = "${safeIndex + 1} / ${items.size}",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { flipped = !flipped },
                shape = MaterialTheme.shapes.medium,
                color = if (flipped) {
                    MaterialTheme.colorScheme.secondaryContainer
                } else {
                    MaterialTheme.colorScheme.surfaceContainerHighest
                },
                contentColor = if (flipped) {
                    MaterialTheme.colorScheme.onSecondaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurface
                },
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (!flipped) {
                        Text(
                            text = item.course?.title ?: "Concept to recall",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        Text(
                            text = item.concept,
                            style = MaterialTheme.typography.headlineSmall,
                        )
                        Text(
                            text = "Try explaining this concept in your own words before flipping.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        Text(
                            text = "Review status",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        Text(
                            text = when (item.reason) {
                                "missed" -> "Your last graded answer was incorrect — ready for a fresh check."
                                "unsure" -> "Marked \"Not sure\" during placement — ready for a fresh check."
                                else -> "Streak of ${item.streak} right in a row; retention check due."
                            },
                            style = MaterialTheme.typography.bodyLarge,
                        )
                        if (mastery != null && mastery.attempts > 0) {
                            Text(
                                text = "Evidence: ${mastery.correct} correct, ${mastery.incorrect} incorrect across ${mastery.attempts} attempts.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Button(
                            onClick = { onCheckConcept(item) },
                            enabled = !isBusy && !isOffline,
                        ) {
                            Text("Start tutor check")
                        }
                        if (isOffline) {
                            Text(
                                text = "Offline — reconnect to start a live tutor check.",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Flip,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            text = if (flipped) "Tap to show concept" else "Tap to flip",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(
                    onClick = {
                        if (safeIndex > 0) {
                            index = safeIndex - 1
                            flipped = false
                        }
                    },
                    enabled = safeIndex > 0,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowLeft,
                        contentDescription = "Previous concept card",
                    )
                }
                IconButton(
                    onClick = {
                        if (safeIndex < items.lastIndex) {
                            index = safeIndex + 1
                            flipped = false
                        }
                    },
                    enabled = safeIndex < items.lastIndex,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                        contentDescription = "Next concept card",
                    )
                }
            }
        }
    }
}

@Composable
private fun DueFlashcardDeckSection(
    deck: DueFlashcardDeck,
    schedules: Map<String, com.okhayp.mivra.data.FlashcardSchedule>,
    ratingInFlightCardIds: Set<String>,
    isOffline: Boolean,
    onRateCard: (cardId: String, rating: String, onSuccess: () -> Unit) -> Unit,
) {
    val artifactView = remember(deck) {
        FlashcardDeckArtifactView(
            id = deck.artifactId,
            createdAt = "",
            spec = FlashcardDeckSpec(
                title = deck.title,
                cards = deck.cards.map { c ->
                    Flashcard(id = c.id, front = c.front, back = c.back, concept = c.concept)
                },
            ),
        )
    }
    FlashcardDeckArtifact(
        artifact = artifactView,
        schedules = schedules,
        ratingInFlightCardIds = ratingInFlightCardIds,
        readOnly = isOffline,
        onRateCard = onRateCard,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReviewRemindersCard() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember(context) { ReviewNotificationPreferences(context) }
    val settings by prefs.settings.collectAsStateWithLifecycle(initialValue = ReviewReminderSettings())
    var permissionDeniedNote by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        ReviewNotificationManager.cancelDueReviewNotification(context)
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            permissionDeniedNote = false
            scope.launch {
                prefs.setEnabled(true)
                ReviewNotificationScheduler.syncSchedule(
                    context = context,
                    enabled = true,
                    intervalHours = settings.intervalHours,
                )
            }
        } else {
            permissionDeniedNote = true
        }
    }

    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = Icons.Outlined.NotificationsActive,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(20.dp),
                    )
                    Column {
                        Text(
                            text = "Due review reminders",
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            text = if (settings.enabled) {
                                "Checks every ${settings.intervalHours}h when online"
                            } else {
                                "Local notifications when flashcards or reviews are due"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Switch(
                    checked = settings.enabled,
                    onCheckedChange = { enable ->
                        if (enable) {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                                !ReviewNotificationManager.hasNotificationPermission(context)
                            ) {
                                permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                            } else {
                                permissionDeniedNote = false
                                scope.launch {
                                    prefs.setEnabled(true)
                                    ReviewNotificationScheduler.syncSchedule(
                                        context = context,
                                        enabled = true,
                                        intervalHours = settings.intervalHours,
                                    )
                                }
                            }
                        } else {
                            permissionDeniedNote = false
                            scope.launch {
                                prefs.setEnabled(false)
                                ReviewNotificationScheduler.syncSchedule(
                                    context = context,
                                    enabled = false,
                                    intervalHours = settings.intervalHours,
                                )
                            }
                        }
                    },
                )
            }

            if (settings.enabled) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (hours in listOf(6, 12, 24)) {
                        FilterChip(
                            selected = settings.intervalHours == hours,
                            onClick = {
                                scope.launch {
                                    prefs.setIntervalHours(hours)
                                    ReviewNotificationScheduler.syncSchedule(
                                        context = context,
                                        enabled = true,
                                        intervalHours = hours,
                                    )
                                }
                            },
                            label = { Text("Every ${hours}h") },
                        )
                    }
                }
            }

            if (permissionDeniedNote) {
                Text(
                    text = "Notification permission was denied. Enable notifications for Mivra in Android Settings to receive review reminders.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}
