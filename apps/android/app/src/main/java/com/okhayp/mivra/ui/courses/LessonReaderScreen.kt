package com.okhayp.mivra.ui.courses

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.LessonProseSection
import com.okhayp.mivra.data.LessonRevisitLink
import com.okhayp.mivra.data.LessonSection
import com.okhayp.mivra.data.LessonView
import com.okhayp.mivra.data.UnknownLessonSection
import com.okhayp.mivra.protocol.AlgorithmTraceArtifactView
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.CodeExerciseArtifactView
import com.okhayp.mivra.protocol.CodeWalkthroughArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import com.okhayp.mivra.protocol.ProjectMilestoneArtifactView
import com.okhayp.mivra.protocol.TableArtifactView
import com.okhayp.mivra.protocol.UnknownArtifactView
import com.okhayp.mivra.protocol.WorkedStepsArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlinx.serialization.json.contentOrNull

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun LessonReaderScreen(
    viewModel: LessonReaderViewModel,
    onNavigateBack: () -> Unit,
    onOpenLesson: (lessonId: String, focusSectionId: String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()

    DisposableEffect(Unit) {
        onDispose {
            viewModel.stopFollowing()
        }
    }

    val lesson = state.lesson
    val focusSectionId = state.focusSectionId
    LaunchedEffect(lesson?.id, lesson?.sections?.size, focusSectionId) {
        if (lesson != null && focusSectionId != null) {
            val sectionIndex = lesson.sections.indexOfFirst { it.id == focusSectionId }
            if (sectionIndex >= 0) {
                // Header card occupies index 0 (plus optional error/change banners).
                val offset = 1 +
                    (if (state.errorMessage != null) 1 else 0) +
                    (if (lesson.changedSectionIds.isNotEmpty() && !lesson.changeReason.isNullOrBlank()) 1 else 0)
                listState.animateScrollToItem(offset + sectionIndex)
                viewModel.consumeFocusSection()
            }
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = lesson?.displayTitle ?: state.courseTitle,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (lesson != null) {
                            Text(
                                text = state.courseTitle,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "Back to course",
                        )
                    }
                },
                actions = {
                    IconButton(onClick = viewModel::refresh) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = "Refresh lesson",
                        )
                    }
                },
            )
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            when {
                state.isLoading && lesson == null -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        LoadingIndicator()
                        Text(
                            text = "Loading lesson…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                lesson == null -> {
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = state.errorMessage ?: "Could not load this lesson.",
                            style = MaterialTheme.typography.bodyLarge,
                        )
                        Button(onClick = viewModel::refresh) {
                            Text("Retry")
                        }
                    }
                }
                else -> {
                    val pendingOutline = if (lesson.status == "generating") {
                        lesson.outline?.sections?.drop(lesson.sections.size).orEmpty()
                    } else {
                        emptyList()
                    }

                    val nextTopicRow = state.courseLessons?.let { cl ->
                        val nextId = cl.nextTopicId
                        if (nextId != null) {
                            cl.topics.firstOrNull { it.topicId == nextId }
                        } else {
                            val currentIdx = cl.topics.indexOfFirst { it.lesson?.id == lesson.id }
                            if (currentIdx >= 0 && currentIdx + 1 < cl.topics.size) {
                                cl.topics[currentIdx + 1]
                            } else {
                                null
                            }
                        }
                    }

                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        state.errorMessage?.let { message ->
                            item(key = "error-banner") {
                                CoursesErrorBanner(
                                    message = message,
                                    onRetry = viewModel::refresh,
                                    onDismiss = viewModel::clearError,
                                )
                            }
                        }

                        item(key = "lesson-status-header") {
                            LessonStatusHeaderCard(lesson = lesson)
                        }

                        if (lesson.changedSectionIds.isNotEmpty() && !lesson.changeReason.isNullOrBlank()) {
                            item(key = "lesson-change-banner") {
                                Surface(
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = MaterialTheme.shapes.medium,
                                    color = MaterialTheme.colorScheme.secondaryContainer,
                                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                ) {
                                    Row(
                                        modifier = Modifier.padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Outlined.AutoAwesome,
                                            contentDescription = null,
                                            modifier = Modifier.size(18.dp),
                                        )
                                        Text(
                                            text = "Updated (v${lesson.version ?: 1}): ${lesson.changeReason}",
                                            style = MaterialTheme.typography.bodySmall,
                                        )
                                    }
                                }
                            }
                        }

                        itemsIndexed(
                            items = lesson.sections,
                            key = { _, section -> section.id },
                        ) { _, section ->
                            val isHighlighted = section.id in lesson.changedSectionIds
                            LessonSectionCard(
                                section = section,
                                isFrozenLesson = lesson.isFrozen,
                                isHighlighted = isHighlighted,
                                submittingArtifactIds = state.submittingArtifactIds,
                                flashcardSchedules = state.flashcardSchedules,
                                ratingFlashcardKeys = state.ratingFlashcardKeys,
                                onSubmitMultipleChoice = viewModel::submitMultipleChoice,
                                onRateFlashcard = viewModel::rateFlashcard,
                                onOpenRevisit = { link ->
                                    onOpenLesson(link.lessonId, link.sectionId)
                                },
                            )
                        }

                        if (pendingOutline.isNotEmpty()) {
                            itemsIndexed(
                                items = pendingOutline,
                                key = { idx, item -> "pending-$idx-${item.title}" },
                            ) { _, planned ->
                                OutlinedCard(
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = MaterialTheme.shapes.large,
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(16.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        LoadingIndicator(modifier = Modifier.size(20.dp))
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = planned.title,
                                                style = MaterialTheme.typography.titleSmall,
                                            )
                                            Text(
                                                text = "Writing ${planned.kind.replace('_', ' ')}…",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        if (lesson.status == "failed") {
                            item(key = "failed-banner") {
                                FailedLessonCard(
                                    error = lesson.error ?: "Lesson generation stopped before finishing.",
                                    isRetrying = state.isRetrying,
                                    onRetry = viewModel::retryLesson,
                                )
                            }
                        }

                        item(key = "lesson-footer") {
                            LessonFooterCard(
                                lesson = lesson,
                                isFinishing = state.isFinishing,
                                isStartingNext = state.isStartingNext,
                                nextTopicTitle = nextTopicRow?.title,
                                nextLessonId = nextTopicRow?.lesson?.id,
                                nextTopicId = if (nextTopicRow?.lesson == null) state.courseLessons?.nextTopicId else null,
                                onFinishLesson = viewModel::finishLesson,
                                onOpenNextLesson = { nextId -> onOpenLesson(nextId, null) },
                                onStartNextLesson = { topicId ->
                                    viewModel.startNextLesson(topicId) { response ->
                                        onOpenLesson(response.lesson.id, null)
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
private fun LessonStatusHeaderCard(lesson: LessonView) {
    val semantics = LocalMivraSemanticColors.current
    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = lesson.displayTitle,
                style = MaterialTheme.typography.titleLarge,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val (badgeLabel, containerColor, contentColor) = when (lesson.status) {
                    "finished" -> Triple("Frozen lesson", semantics.successContainer, semantics.onSuccessContainer)
                    "generating" -> Triple("Writing…", MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.onPrimaryContainer)
                    "failed" -> Triple("Stopped", semantics.destructiveContainer, semantics.onDestructiveContainer)
                    else -> Triple("Active lesson", MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.onPrimaryContainer)
                }
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = containerColor,
                    contentColor = contentColor,
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (lesson.isFrozen) {
                            Icon(
                                imageVector = Icons.Outlined.Lock,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                            )
                        } else if (lesson.status == "generating") {
                            LoadingIndicator(modifier = Modifier.size(14.dp))
                        }
                        Text(
                            text = badgeLabel,
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                }

                if (lesson.checks.total > 0) {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    ) {
                        Text(
                            text = "Checks ${lesson.checks.answered}/${lesson.checks.total}",
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }

                lesson.version?.let { ver ->
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    ) {
                        Text(
                            text = "v$ver",
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }
            if (lesson.isFrozen) {
                Text(
                    text = "Finished lessons are frozen so your recorded answers and references always match what you studied.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LessonSectionCard(
    section: LessonSection,
    isFrozenLesson: Boolean,
    isHighlighted: Boolean,
    submittingArtifactIds: Set<String>,
    flashcardSchedules: Map<String, Map<String, FlashcardSchedule>>,
    ratingFlashcardKeys: Set<String>,
    onSubmitMultipleChoice: (artifactId: String, optionIndex: Int) -> Unit,
    onRateFlashcard: (artifactId: String, cardId: String, rating: String) -> Unit,
    onOpenRevisit: (LessonRevisitLink) -> Unit,
) {
    val border = if (isHighlighted) {
        BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary)
    } else {
        CardDefaults.outlinedCardBorder()
    }

    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        border = border,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (section.title.isNotBlank()) {
                Text(
                    text = section.title,
                    style = MaterialTheme.typography.titleMedium,
                )
            }

            when (section) {
                is LessonProseSection -> {
                    if (section.revisits.isNotEmpty()) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            for (revisit in section.revisits) {
                                AssistChip(
                                    onClick = { onOpenRevisit(revisit) },
                                    leadingIcon = {
                                        Icon(
                                            imageVector = Icons.Outlined.History,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    },
                                    label = {
                                        Text(
                                            text = "Revisits: ${revisit.title}",
                                            style = MaterialTheme.typography.labelSmall,
                                        )
                                    },
                                )
                            }
                        }
                    }
                    MarkdownText(markdown = section.markdown)
                }

                is LessonArtifactSection -> {
                    LessonArtifactContent(
                        artifact = section.artifact,
                        isFrozenLesson = isFrozenLesson,
                        isSubmitting = section.artifact.id in submittingArtifactIds,
                        flashcardSchedules = flashcardSchedules[section.artifact.id].orEmpty(),
                        ratingInFlightCardIds = ratingFlashcardKeys
                            .filter { it.startsWith("${section.artifact.id}:") }
                            .map { it.substringAfter(':') }
                            .toSet(),
                        onSubmitMultipleChoice = { idx ->
                            onSubmitMultipleChoice(section.artifact.id, idx)
                        },
                        onRateFlashcard = { cardId, rating ->
                            onRateFlashcard(section.artifact.id, cardId, rating)
                        },
                    )
                }

                is UnknownLessonSection -> {
                    Text(
                        text = "This section (${section.kind}) is not supported in this Android version — open on web.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun LessonArtifactContent(
    artifact: ArtifactView,
    isFrozenLesson: Boolean,
    isSubmitting: Boolean,
    flashcardSchedules: Map<String, FlashcardSchedule>,
    ratingInFlightCardIds: Set<String>,
    onSubmitMultipleChoice: (Int) -> Unit,
    onRateFlashcard: (String, String) -> Unit,
) {
    when (artifact) {
        is MultipleChoiceArtifactView -> {
            MultipleChoiceLessonCard(
                artifact = artifact,
                readOnly = isFrozenLesson,
                isSubmitting = isSubmitting,
                onSubmit = onSubmitMultipleChoice,
            )
        }
        is FlashcardDeckArtifactView -> {
            FlashcardDeckCard(
                artifact = artifact,
                schedules = flashcardSchedules,
                ratingInFlightCardIds = ratingInFlightCardIds,
                onRateCard = onRateFlashcard,
            )
        }
        is WorkedStepsArtifactView -> {
            WorkedStepsLessonCard(artifact = artifact)
        }
        is TableArtifactView -> {
            TableLessonCard(artifact = artifact)
        }
        is CodeExerciseArtifactView -> {
            DesktopOnlyCodeExerciseCard(artifact = artifact)
        }
        is ProjectMilestoneArtifactView -> {
            ProjectMilestoneSummaryCard(artifact = artifact)
        }
        is AlgorithmTraceArtifactView -> {
            SteppedPreviewCard(
                title = artifact.spec.title,
                kindLabel = "Algorithm trace",
                stepExplanations = artifact.spec.steps.map { it.explanation },
            )
        }
        is CodeWalkthroughArtifactView -> {
            SteppedPreviewCard(
                title = artifact.spec.title,
                kindLabel = "Code walkthrough (${artifact.spec.code.language})",
                stepExplanations = artifact.spec.steps.map { it.explanation },
            )
        }
        is UnknownArtifactView -> {
            UnsupportedArtifactCard(kind = artifact.kind)
        }
        else -> {
            UnsupportedArtifactCard(kind = artifact.kind)
        }
    }
}

@Composable
private fun MultipleChoiceLessonCard(
    artifact: MultipleChoiceArtifactView,
    readOnly: Boolean,
    isSubmitting: Boolean,
    onSubmit: (Int) -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val attempt = artifact.latestAttempt
    var selectedIndex by remember(artifact.id) { mutableStateOf<Int?>(null) }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            text = "Check · ${artifact.spec.concept}",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
        )
        MarkdownText(markdown = artifact.spec.question)

        artifact.spec.options.forEachIndexed { index, option ->
            val isChosen = attempt?.answer?.optionIndex == index || (attempt == null && selectedIndex == index)
            val isCorrectOption = attempt?.grade?.correctOptionIndex == index
            val isWrongChoice = attempt != null && attempt.answer.optionIndex == index && !attempt.grade.correct

            val containerColor = when {
                isCorrectOption -> semantics.successContainer
                isWrongChoice -> semantics.destructiveContainer
                isChosen -> MaterialTheme.colorScheme.secondaryContainer
                else -> MaterialTheme.colorScheme.surfaceContainerLow
            }
            val contentColor = when {
                isCorrectOption -> semantics.onSuccessContainer
                isWrongChoice -> semantics.onDestructiveContainer
                isChosen -> MaterialTheme.colorScheme.onSecondaryContainer
                else -> MaterialTheme.colorScheme.onSurface
            }

            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = containerColor,
                contentColor = contentColor,
                onClick = {
                    if (attempt == null && !readOnly && !isSubmitting) {
                        selectedIndex = index
                    }
                },
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    RadioButton(
                        selected = isChosen,
                        onClick = if (attempt == null && !readOnly && !isSubmitting) {
                            { selectedIndex = index }
                        } else {
                            null
                        },
                    )
                    MarkdownText(
                        markdown = option.text,
                        textColor = contentColor,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        if (attempt != null) {
            val grade = attempt.grade
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = if (grade.correct) semantics.successContainer else semantics.destructiveContainer,
                contentColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer,
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = if (grade.correct) "Correct" else "Not quite",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    if (!grade.feedback.isNullOrBlank()) {
                        MarkdownText(
                            markdown = grade.feedback,
                            textStyle = MaterialTheme.typography.bodySmall,
                            textColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer,
                        )
                    }
                    MarkdownText(
                        markdown = grade.explanation,
                        textStyle = MaterialTheme.typography.bodySmall,
                        textColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer,
                    )
                }
            }
        } else if (!readOnly) {
            Button(
                onClick = { selectedIndex?.let(onSubmit) },
                enabled = selectedIndex != null && !isSubmitting,
                modifier = Modifier.align(Alignment.End),
            ) {
                Text(if (isSubmitting) "Checking…" else "Submit answer")
            }
        }
    }
}

@Composable
private fun WorkedStepsLessonCard(artifact: WorkedStepsArtifactView) {
    var revealedCount by remember(artifact.id) { mutableIntStateOf(1) }
    val steps = artifact.spec.steps
    val shown = steps.take(revealedCount.coerceIn(1, steps.size.coerceAtLeast(1)))

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            text = artifact.spec.title,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.primary,
        )
        artifact.spec.goal?.takeIf { it.isNotBlank() }?.let { goal ->
            MarkdownText(
                markdown = goal,
                textStyle = MaterialTheme.typography.bodyMedium,
                textColor = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        shown.forEachIndexed { idx, step ->
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = step.label ?: "Step ${idx + 1}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    MarkdownText(markdown = step.statement)
                    MarkdownText(
                        markdown = step.justification,
                        textStyle = MaterialTheme.typography.bodySmall,
                        textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (revealedCount < steps.size) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilledTonalButton(onClick = { revealedCount += 1 }) {
                    Text("Next step (${revealedCount}/${steps.size})")
                }
                OutlinedButton(onClick = { revealedCount = steps.size }) {
                    Text("Show all")
                }
            }
        }
    }
}

@Composable
private fun TableLessonCard(artifact: TableArtifactView) {
    val spec = artifact.spec
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = spec.title,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.primary,
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (!spec.rowHeaders.isNullOrEmpty()) {
                    Spacer(modifier = Modifier.width(88.dp))
                }
                for (col in spec.columns) {
                    Text(
                        text = col,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.width(104.dp),
                    )
                }
            }
            HorizontalDivider()
            spec.rows.forEachIndexed { rowIdx, row ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    spec.rowHeaders?.getOrNull(rowIdx)?.let { header ->
                        Text(
                            text = header,
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.width(88.dp),
                        )
                    }
                    for (cell in row) {
                        Text(
                            text = cell.contentOrNull ?: cell.toString(),
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.width(104.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DesktopOnlyCodeExerciseCard(artifact: CodeExerciseArtifactView) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                imageVector = Icons.Outlined.Code,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = artifact.spec.title,
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f),
            )
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.secondaryContainer,
                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.DesktopWindows,
                        contentDescription = null,
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        text = "Solve on desktop",
                        style = MaterialTheme.typography.labelSmall,
                    )
                }
            }
        }
        MarkdownText(markdown = artifact.spec.instructions)
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
        ) {
            Text(
                text = artifact.spec.starterCode,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(12.dp),
            )
        }
    }
}

@Composable
private fun ProjectMilestoneSummaryCard(artifact: ProjectMilestoneArtifactView) {
    val semantics = LocalMivraSemanticColors.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = artifact.spec.title,
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f),
            )
            val passed = artifact.passed
            if (passed != null) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = if (passed) semantics.successContainer else semantics.destructiveContainer,
                    contentColor = if (passed) semantics.onSuccessContainer else semantics.onDestructiveContainer,
                ) {
                    Text(
                        text = if (passed) "Passed" else "Needs work",
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            }
        }
        MarkdownText(markdown = artifact.spec.spec)
        Text(
            text = "Run `mivra check` in your repository on desktop to submit this milestone.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun SteppedPreviewCard(
    title: String,
    kindLabel: String,
    stepExplanations: List<String>,
) {
    var stepIndex by remember(title) { mutableIntStateOf(0) }
    val safeIndex = stepIndex.coerceIn(0, (stepExplanations.size - 1).coerceAtLeast(0))

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = "$kindLabel · $title",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
        )
        if (stepExplanations.isNotEmpty()) {
            MarkdownText(markdown = stepExplanations[safeIndex])
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = { if (safeIndex > 0) stepIndex = safeIndex - 1 },
                    enabled = safeIndex > 0,
                ) {
                    Text("Previous")
                }
                Text(
                    text = "Step ${safeIndex + 1} / ${stepExplanations.size}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FilledTonalButton(
                    onClick = { if (safeIndex < stepExplanations.lastIndex) stepIndex = safeIndex + 1 },
                    enabled = safeIndex < stepExplanations.lastIndex,
                ) {
                    Text("Next")
                }
            }
        }
    }
}

@Composable
private fun UnsupportedArtifactCard(kind: String) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Text(
            text = "Not supported in this Android version ($kind) — open on web.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(12.dp),
        )
    }
}

@Composable
private fun FailedLessonCard(
    error: String,
    isRetrying: Boolean,
    onRetry: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        color = semantics.destructiveContainer,
        contentColor = semantics.onDestructiveContainer,
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(Icons.Outlined.ErrorOutline, contentDescription = null)
                Text(
                    text = "Lesson generation stopped",
                    style = MaterialTheme.typography.titleSmall,
                )
            }
            Text(
                text = error,
                style = MaterialTheme.typography.bodySmall,
            )
            OutlinedButton(
                onClick = onRetry,
                enabled = !isRetrying,
            ) {
                Text(if (isRetrying) "Retrying…" else "Retry generation")
            }
        }
    }
}

@Composable
private fun LessonFooterCard(
    lesson: LessonView,
    isFinishing: Boolean,
    isStartingNext: Boolean,
    nextTopicTitle: String?,
    nextLessonId: String?,
    nextTopicId: String?,
    onFinishLesson: () -> Unit,
    onOpenNextLesson: (String) -> Unit,
    onStartNextLesson: (String) -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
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
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            when (lesson.status) {
                "finished" -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.CheckCircle,
                            contentDescription = null,
                            tint = semantics.success,
                        )
                        Text(
                            text = "Lesson finished and frozen",
                            style = MaterialTheme.typography.titleSmall,
                            color = semantics.success,
                        )
                    }
                    if (nextLessonId != null) {
                        Button(onClick = { onOpenNextLesson(nextLessonId) }) {
                            Text(nextTopicTitle?.let { "Next: $it" } ?: "Open next lesson")
                            Spacer(modifier = Modifier.size(6.dp))
                            Icon(
                                imageVector = Icons.AutoMirrored.Outlined.ArrowForward,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    } else if (nextTopicId != null) {
                        Button(
                            onClick = { onStartNextLesson(nextTopicId) },
                            enabled = !isStartingNext,
                        ) {
                            Text(
                                if (isStartingNext) {
                                    "Starting next lesson…"
                                } else {
                                    nextTopicTitle?.let { "Start next: $it" } ?: "Start next lesson"
                                },
                            )
                        }
                    }
                }
                "ready" -> {
                    val remaining = (lesson.checks.total - lesson.checks.answered).coerceAtLeast(0)
                    Text(
                        text = if (lesson.canFinish) {
                            "Every check is answered. Finishing freezes this lesson and unlocks the next topic."
                        } else {
                            "Answer $remaining remaining check${if (remaining == 1) "" else "s"} above to finish this lesson."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Button(
                        onClick = onFinishLesson,
                        enabled = lesson.canFinish && !isFinishing,
                    ) {
                        Text(if (isFinishing) "Finishing…" else "Finish lesson")
                    }
                }
                "generating" -> {
                    Text(
                        text = "Sections appear as Mivra writes them. You can start reading right away.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                else -> {
                    Spacer(modifier = Modifier.height(0.dp))
                }
            }
        }
    }
}
