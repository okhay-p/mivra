package com.okhayp.mivra.ui.courses

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Route
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.CourseLessonStub
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.SyllabusTopic
import com.okhayp.mivra.data.cache.CourseDownloadProgress
import com.okhayp.mivra.data.cache.ReachabilityState
import com.okhayp.mivra.ui.common.OfflineStatusBanner
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
fun CourseOverviewScreen(
    viewModel: CourseOverviewViewModel,
    onNavigateBack: () -> Unit,
    onOpenLesson: (lessonId: String) -> Unit,
    onOpenCourseChat: (SessionSummary) -> Unit,
    onOpenRoadmap: (roadmapId: String, title: String) -> Unit = { _, _ -> },
    modifier: Modifier = Modifier,
    reachability: ReachabilityState = ReachabilityState(),
    onRetryReachability: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val isOffline = reachability.isOffline
    val course = state.course
    val syllabus = course?.syllabus
    val lessonsByTopicId = state.lessons?.topics?.associateBy { it.topicId }.orEmpty()

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = state.fallbackTitle,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "Back to courses",
                        )
                    }
                },
                actions = {
                    if (course != null) {
                        IconButton(
                            onClick = {
                                onOpenCourseChat(
                                    SessionSummary(
                                        id = course.sessionId,
                                        title = state.fallbackTitle,
                                        createdAt = course.createdAt,
                                        updatedAt = course.createdAt,
                                        courseId = course.id,
                                    ),
                                )
                            },
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Outlined.Chat,
                                contentDescription = "Open course chat",
                            )
                        }
                    }
                    IconButton(
                        onClick = viewModel::refresh,
                        enabled = !state.isLoading && !state.isRefreshing,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = "Refresh course",
                        )
                    }
                },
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
                                text = "Loading course syllabus…",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    else -> {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(16.dp),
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

                            if (course != null) {
                                item(key = "course-header") {
                                    CourseGoalHeaderCard(
                                        course = course,
                                        lessonsFinished = state.lessons?.topics?.count { it.lesson?.status == "finished" } ?: 0,
                                        topicCount = syllabus?.topics?.size ?: state.lessons?.topics?.size ?: 0,
                                        downloadProgress = state.downloadProgress,
                                        isOffline = isOffline,
                                        onDownloadForOffline = viewModel::downloadCourseForOffline,
                                        onOpenChat = {
                                            onOpenCourseChat(
                                                SessionSummary(
                                                    id = course.sessionId,
                                                    title = state.fallbackTitle,
                                                    createdAt = course.createdAt,
                                                    updatedAt = course.createdAt,
                                                    courseId = course.id,
                                                ),
                                            )
                                        },
                                        onOpenRoadmap = onOpenRoadmap,
                                    )
                                }
                            }

                        state.mastery?.let { mastery ->
                            if (mastery.evidence.attempts > 0 || mastery.notStarted.isNotEmpty()) {
                                item(key = "course-mastery") {
                                    CourseMasteryStrip(mastery = mastery)
                                }
                            }
                        }

                        if (syllabus == null) {
                            item(key = "interviewing-placeholder") {
                                ElevatedCard(
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = MaterialTheme.shapes.large,
                                    colors = CardDefaults.elevatedCardColors(
                                        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                                    ),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(20.dp),
                                        verticalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Text(
                                            text = "Placement interview in progress",
                                            style = MaterialTheme.typography.titleMedium,
                                        )
                                        Text(
                                            text = "Finish the short placement interview in the course chat so Mivra can build your tailored syllabus.",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                        if (course != null) {
                                            Button(
                                                onClick = {
                                                    onOpenCourseChat(
                                                        SessionSummary(
                                                            id = course.sessionId,
                                                            title = state.fallbackTitle,
                                                            createdAt = course.createdAt,
                                                            updatedAt = course.createdAt,
                                                            courseId = course.id,
                                                        ),
                                                    )
                                                },
                                            ) {
                                                Text("Continue placement chat")
                                            }
                                        }
                                    }
                                }
                            }
                        } else {
                            if (syllabus.source == "adaptive" && !syllabus.reason.isNullOrBlank()) {
                                item(key = "adaptive-banner") {
                                    Surface(
                                        modifier = Modifier.fillMaxWidth(),
                                        shape = MaterialTheme.shapes.medium,
                                        color = MaterialTheme.colorScheme.secondaryContainer,
                                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                    ) {
                                        Column(
                                            modifier = Modifier.padding(14.dp),
                                            verticalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Outlined.AutoAwesome,
                                                    contentDescription = null,
                                                    modifier = Modifier.size(18.dp),
                                                )
                                                Text(
                                                    text = "Syllabus adapted (v${syllabus.version})",
                                                    style = MaterialTheme.typography.titleSmall,
                                                )
                                            }
                                            Text(
                                                text = syllabus.reason,
                                                style = MaterialTheme.typography.bodySmall,
                                            )
                                            if (syllabus.canUndo) {
                                                OutlinedButton(
                                                    onClick = viewModel::undoSyllabusChange,
                                                    enabled = !state.isActionInFlight && !isOffline,
                                                ) {
                                                    Icon(
                                                        imageVector = Icons.AutoMirrored.Outlined.Undo,
                                                        contentDescription = null,
                                                        modifier = Modifier.size(16.dp),
                                                    )
                                                    Spacer(modifier = Modifier.size(6.dp))
                                                    Text(if (state.isUndoingSyllabus) "Undoing…" else "Undo change")
                                                }
                                                if (isOffline) {
                                                    Text(
                                                        text = "Offline — reconnect to undo syllabus changes.",
                                                        style = MaterialTheme.typography.labelSmall,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            item(key = "syllabus-heading") {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "Syllabus",
                                        style = MaterialTheme.typography.titleLarge,
                                    )
                                    Text(
                                        text = "v${syllabus.version} · ${syllabus.topics.size} topics",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }

                            itemsIndexed(
                                items = syllabus.topics,
                                key = { _, topic -> topic.id },
                            ) { index, topic ->
                                val lessonStub = lessonsByTopicId[topic.id]?.lesson
                                val isNextTopic = state.lessons?.nextTopicId == topic.id && lessonStub == null
                                val isChanged = topic.id in syllabus.changedTopicIds
                                SyllabusTopicCard(
                                    index = index + 1,
                                    topic = topic,
                                    lesson = lessonStub,
                                    isNextTopic = isNextTopic,
                                    isChanged = isChanged,
                                    isStarting = state.startingTopicId == topic.id,
                                    isActionBusy = state.isActionInFlight,
                                    isOffline = isOffline,
                                    onOpenLesson = { lessonStub?.let { onOpenLesson(it.id) } },
                                    onStartLesson = {
                                        viewModel.startLesson(topic.id) { response ->
                                            onOpenLesson(response.lesson.id)
                                        }
                                    },
                                )
                            }

                            if (syllabus.known.isNotEmpty()) {
                                item(key = "prior-knowledge") {
                                    OutlinedCard(
                                        modifier = Modifier.fillMaxWidth(),
                                        shape = MaterialTheme.shapes.large,
                                    ) {
                                        Column(
                                            modifier = Modifier.padding(16.dp),
                                            verticalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Text(
                                                text = "What Mivra factored in",
                                                style = MaterialTheme.typography.titleSmall,
                                            )
                                            for (known in syllabus.known) {
                                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                                    Text(
                                                        text = "${known.concept} (${known.source})",
                                                        style = MaterialTheme.typography.labelMedium,
                                                        color = MaterialTheme.colorScheme.primary,
                                                    )
                                                    Text(
                                                        text = known.note,
                                                        style = MaterialTheme.typography.bodySmall,
                                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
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
    }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CourseGoalHeaderCard(
    course: CourseView,
    lessonsFinished: Int,
    topicCount: Int,
    downloadProgress: CourseDownloadProgress,
    isOffline: Boolean,
    onDownloadForOffline: () -> Unit,
    onOpenChat: () -> Unit,
    onOpenRoadmap: (roadmapId: String, title: String) -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val progress = if (topicCount > 0) {
        (lessonsFinished.toFloat() / topicCount.toFloat()).coerceIn(0f, 1f)
    } else {
        0f
    }

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            course.roadmap?.let { ref ->
                AssistChip(
                    onClick = { onOpenRoadmap(ref.id, ref.title) },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.Route,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                    },
                    label = { Text("Roadmap: ${ref.title}") },
                )
            }
            Text(
                text = "Learning goal",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = course.goal,
                style = MaterialTheme.typography.bodyLarge,
            )
            if (topicCount > 0) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = "$lessonsFinished of $topicCount lessons finished",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    LinearProgressIndicator(
                        progress = { progress },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(6.dp),
                    )
                }
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilledTonalButton(onClick = onOpenChat) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.Chat,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.size(8.dp))
                    Text("Course chat")
                }

                val isDownloading = downloadProgress is CourseDownloadProgress.Downloading
                val isDownloaded = downloadProgress is CourseDownloadProgress.Downloaded
                OutlinedButton(
                    onClick = onDownloadForOffline,
                    enabled = !isOffline && !isDownloading,
                ) {
                    Icon(
                        imageVector = if (isDownloaded) Icons.Outlined.CloudDone else Icons.Outlined.Download,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.size(8.dp))
                    Text(
                        when {
                            isDownloading -> "Downloading…"
                            isDownloaded -> "Update offline copy"
                            else -> "Download course for offline"
                        },
                    )
                }
            }

            when (downloadProgress) {
                is CourseDownloadProgress.Downloading -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = downloadProgress.statusLabel,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        LinearProgressIndicator(
                            progress = { downloadProgress.fraction },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(4.dp),
                        )
                    }
                }
                is CourseDownloadProgress.Downloaded -> {
                    val rec = downloadProgress.record
                    val summary = buildList {
                        add("${rec.lessonCount} lesson${if (rec.lessonCount == 1) "" else "s"}")
                        if (rec.flashcardDeckCount > 0) {
                            add("${rec.flashcardDeckCount} flashcard deck${if (rec.flashcardDeckCount == 1) "" else "s"}")
                        }
                        if (rec.noteCount > 0) {
                            if (rec.totalAvailableNotes > rec.noteCount) {
                                add("${rec.noteCount} of ${rec.totalAvailableNotes} notes (course-prioritized)")
                            } else {
                                add("${rec.noteCount} note${if (rec.noteCount == 1) "" else "s"}")
                            }
                        }
                    }.joinToString(" · ")
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.CloudDone,
                            contentDescription = null,
                            tint = semantics.success,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = "Available offline ($summary)",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                is CourseDownloadProgress.Failed -> {
                    Text(
                        text = downloadProgress.message,
                        style = MaterialTheme.typography.bodySmall,
                        color = semantics.destructive,
                    )
                }
                CourseDownloadProgress.Idle -> {
                    if (isOffline) {
                        Text(
                            text = "Connect to your Mivra server to download this course for offline reading.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CourseMasteryStrip(mastery: MasteryRecord) {
    val semantics = LocalMivraSemanticColors.current
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (mastery.strengths.isNotEmpty()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = semantics.successContainer,
                contentColor = semantics.onSuccessContainer,
            ) {
                Text(
                    text = "${mastery.strengths.size} strengths",
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
        if (mastery.focus.isNotEmpty()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = semantics.destructiveContainer,
                contentColor = semantics.onDestructiveContainer,
            ) {
                Text(
                    text = "${mastery.focus.size} focus",
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
        if (mastery.practicing.isNotEmpty()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ) {
                Text(
                    text = "${mastery.practicing.size} practicing",
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
        if (mastery.notStarted.isNotEmpty()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainer,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ) {
                Text(
                    text = "${mastery.notStarted.size} upcoming",
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun SyllabusTopicCard(
    index: Int,
    topic: SyllabusTopic,
    lesson: CourseLessonStub?,
    isNextTopic: Boolean,
    isChanged: Boolean,
    isStarting: Boolean,
    isActionBusy: Boolean,
    isOffline: Boolean,
    onOpenLesson: () -> Unit,
    onStartLesson: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val clickableModifier = if (lesson != null) {
        Modifier.clickable(onClick = onOpenLesson)
    } else {
        Modifier
    }

    OutlinedCard(
        modifier = Modifier
            .fillMaxWidth()
            .then(clickableModifier),
        shape = MaterialTheme.shapes.large,
        border = if (isChanged) {
            BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary)
        } else {
            CardDefaults.outlinedCardBorder()
        },
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val (statusIcon, statusTint, statusLabel) = when (lesson?.status) {
                    "finished" -> Triple(Icons.Outlined.Lock, semantics.success, "Finished · Frozen")
                    "generating" -> Triple(Icons.Outlined.AutoAwesome, MaterialTheme.colorScheme.primary, "Writing…")
                    "failed" -> Triple(Icons.Outlined.ErrorOutline, semantics.destructive, "Stopped")
                    "ready" -> Triple(Icons.Outlined.PlayArrow, MaterialTheme.colorScheme.primary, "Active")
                    else -> Triple(
                        Icons.Outlined.RadioButtonUnchecked,
                        MaterialTheme.colorScheme.onSurfaceVariant,
                        if (isNextTopic) "Ready to start" else "Locked",
                    )
                }

                Icon(
                    imageVector = statusIcon,
                    contentDescription = statusLabel,
                    tint = statusTint,
                    modifier = Modifier.size(20.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "$index. ${topic.title}",
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        text = statusLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = statusTint,
                    )
                }
                if (lesson?.status == "finished") {
                    Icon(
                        imageVector = Icons.Outlined.CheckCircle,
                        contentDescription = "Frozen lesson",
                        tint = semantics.success,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            Text(
                text = topic.summary,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (topic.concepts.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (concept in topic.concepts) {
                        AssistChip(
                            onClick = {},
                            enabled = false,
                            label = {
                                Text(
                                    text = concept,
                                    style = MaterialTheme.typography.labelSmall,
                                )
                            },
                        )
                    }
                }
            }

            if (lesson != null) {
                FilledTonalButton(
                    onClick = onOpenLesson,
                    modifier = Modifier.align(Alignment.End),
                ) {
                    Text(if (lesson.status == "finished") "Review frozen lesson" else "Open lesson")
                }
            } else if (isNextTopic) {
                if (isOffline) {
                    Text(
                        text = "Offline — reconnect to generate new lessons.",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.align(Alignment.End),
                    )
                }
                Button(
                    onClick = onStartLesson,
                    enabled = !isActionBusy && !isOffline,
                    modifier = Modifier.align(Alignment.End),
                ) {
                    if (isStarting) {
                        LoadingIndicator(modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.size(8.dp))
                        Text("Starting…")
                    } else {
                        Text("Start lesson")
                    }
                }
            }
        }
    }
}
