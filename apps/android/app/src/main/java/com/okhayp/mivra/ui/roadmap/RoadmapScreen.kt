package com.okhayp.mivra.ui.roadmap

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Route
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.RoadmapNodeView
import com.okhayp.mivra.data.RoadmapView
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.ui.canvas.RoadmapLayoutEdgeInput
import com.okhayp.mivra.ui.canvas.ZoomableCanvasViewport
import com.okhayp.mivra.ui.canvas.layoutRoadmapDag
import com.okhayp.mivra.ui.canvas.prerequisitesByNode
import com.okhayp.mivra.ui.canvas.withCanvasTransform
import com.okhayp.mivra.ui.canvas.worldSp
import com.okhayp.mivra.ui.courses.CoursesErrorBanner
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlin.math.roundToInt

/**
 * Native Compose Canvas DAG viewer for Mivra Roadmaps (ADR-019, ADR-020, issue #205).
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun RoadmapScreen(
    viewModel: RoadmapViewModel,
    onNavigateBack: () -> Unit,
    onOpenCourse: (CourseSummaryView) -> Unit,
    onOpenRoadmapChat: (SessionSummary) -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val roadmap = state.roadmap

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = state.fallbackTitle.ifBlank { "Roadmap" },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "Back",
                        )
                    }
                },
                actions = {
                    if (roadmap != null) {
                        IconButton(
                            onClick = {
                                onOpenRoadmapChat(
                                    SessionSummary(
                                        id = roadmap.sessionId,
                                        title = roadmap.title.ifBlank { state.fallbackTitle },
                                        createdAt = roadmap.createdAt,
                                        updatedAt = roadmap.updatedAt,
                                        roadmapId = roadmap.id,
                                    ),
                                )
                            },
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Outlined.Chat,
                                contentDescription = "Open roadmap chat",
                            )
                        }
                    }
                    IconButton(
                        onClick = viewModel::refresh,
                        enabled = !state.isLoading && !state.isRefreshing,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = "Refresh roadmap",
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
                state.isLoading -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        LoadingIndicator()
                        Text(
                            text = "Loading roadmap…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                roadmap == null -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        state.errorMessage?.let { message ->
                            CoursesErrorBanner(
                                message = message,
                                onRetry = viewModel::refresh,
                                onDismiss = viewModel::clearError,
                            )
                        }
                    }
                }
                roadmap.nodes.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Route,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(32.dp),
                        )
                        Text(
                            text = "Roadmap interview in progress",
                            style = MaterialTheme.typography.titleMedium,
                        )
                        Text(
                            text = "Open the roadmap chat to finish planning your learning path.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                else -> {
                    RoadmapDagContent(
                        roadmap = roadmap,
                        selectedNodeKey = state.selectedNodeKey,
                        errorMessage = state.errorMessage,
                        onSelectNode = viewModel::selectNode,
                        onOpenCourse = onOpenCourse,
                        onRetry = viewModel::refresh,
                        onDismissError = viewModel::clearError,
                    )
                }
            }
        }
    }
}

@Composable
private fun RoadmapDagContent(
    roadmap: RoadmapView,
    selectedNodeKey: String?,
    errorMessage: String?,
    onSelectNode: (String?) -> Unit,
    onOpenCourse: (CourseSummaryView) -> Unit,
    onRetry: () -> Unit,
    onDismissError: () -> Unit,
) {
    val edgeInputs = remember(roadmap.edges) {
        roadmap.edges.map { RoadmapLayoutEdgeInput(it.fromNodeKey, it.toNodeKey) }
    }
    val dagLayout = remember(roadmap.id, roadmap.activeVersion, roadmap.nodes, edgeInputs) {
        layoutRoadmapDag(
            nodes = roadmap.nodes,
            edges = edgeInputs,
            keyOf = { it.nodeKey },
        )
    }
    val nodeByKey = remember(roadmap.nodes) { roadmap.nodes.associateBy { it.nodeKey } }
    val prereqsByKey = remember(roadmap.nodes, edgeInputs) {
        prerequisitesByNode(roadmap.nodes, edgeInputs) { it.nodeKey }
    }

    val colorScheme = MaterialTheme.colorScheme
    val semantics = LocalMivraSemanticColors.current
    val textMeasurer = rememberTextMeasurer()
    val dashedEffect = remember { PathEffect.dashPathEffect(floatArrayOf(6f, 4f), 0f) }

    val selectedNode = selectedNodeKey?.let { nodeByKey[it] }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (errorMessage != null) {
            CoursesErrorBanner(
                message = errorMessage,
                onRetry = onRetry,
                onDismiss = onDismissError,
            )
        }

        if (roadmap.goal.isNotBlank()) {
            Text(
                text = roadmap.goal,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }

        ZoomableCanvasViewport(
            contentWidth = dagLayout.width,
            contentHeight = dagLayout.height,
            resetKey = "${roadmap.id}:${roadmap.activeVersion}",
            alignTop = true,
            minScale = 0.3f,
            maxScale = 3f,
            onTapWorld = { worldPt ->
                val hit = dagLayout.nodes.firstOrNull { placed ->
                    worldPt.x >= placed.x &&
                        worldPt.x <= placed.x + placed.width &&
                        worldPt.y >= placed.y &&
                        worldPt.y <= placed.y + placed.height
                }
                onSelectNode(hit?.nodeKey)
            },
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
        ) { transformState ->
            Canvas(modifier = Modifier.fillMaxSize()) {
                withCanvasTransform(transformState) {
                    // 1. Prerequisite edges
                    for (edge in dagLayout.edges) {
                        val isHighlighted = selectedNodeKey != null &&
                            (edge.fromNodeKey == selectedNodeKey || edge.toNodeKey == selectedNodeKey)
                        val strokeColor = if (isHighlighted) {
                            colorScheme.primary
                        } else {
                            colorScheme.outline
                        }
                        val path = Path().apply {
                            moveTo(edge.start.x, edge.start.y)
                            cubicTo(
                                edge.control1.x,
                                edge.control1.y,
                                edge.control2.x,
                                edge.control2.y,
                                edge.end.x,
                                edge.end.y,
                            )
                        }
                        drawPath(
                            path = path,
                            color = strokeColor,
                            style = Stroke(
                                width = if (isHighlighted) 2.5f else 1.75f,
                                cap = StrokeCap.Round,
                            ),
                        )
                        if (edge.arrow.size == 3) {
                            val arrowPath = Path().apply {
                                moveTo(edge.arrow[0].x, edge.arrow[0].y)
                                lineTo(edge.arrow[1].x, edge.arrow[1].y)
                                lineTo(edge.arrow[2].x, edge.arrow[2].y)
                                close()
                            }
                            drawPath(path = arrowPath, color = strokeColor)
                        }
                    }

                    // 2. Roadmap course nodes
                    for (placed in dagLayout.nodes) {
                        val node = nodeByKey[placed.nodeKey] ?: continue
                        val isSelected = placed.nodeKey == selectedNodeKey
                        val fill: Color
                        val border: Color
                        val borderEffect: PathEffect?
                        val statusBadgeText: String
                        val statusColor: Color
                        when (node.status) {
                            "done" -> {
                                fill = semantics.successContainer
                                border = if (isSelected) colorScheme.primary else semantics.success
                                borderEffect = null
                                statusBadgeText = "Done"
                                statusColor = semantics.onSuccessContainer
                            }
                            "in_progress" -> {
                                fill = colorScheme.secondaryContainer
                                border = if (isSelected) colorScheme.primary else colorScheme.onSurface
                                borderEffect = null
                                statusBadgeText = "In progress"
                                statusColor = colorScheme.onSecondaryContainer
                            }
                            else -> {
                                fill = colorScheme.surfaceContainerLow
                                border = if (isSelected) colorScheme.primary else colorScheme.outline
                                borderEffect = if (isSelected) null else dashedEffect
                                statusBadgeText = when (node.assertion) {
                                    "known" -> "Known"
                                    "skipped" -> "Skipped"
                                    else -> "Not started"
                                }
                                statusColor = colorScheme.onSurfaceVariant
                            }
                        }

                        val topLeft = Offset(placed.x, placed.y)
                        val nodeSize = Size(placed.width, placed.height)
                        val corner = CornerRadius(14f, 14f)
                        drawRoundRect(
                            color = fill,
                            topLeft = topLeft,
                            size = nodeSize,
                            cornerRadius = corner,
                        )
                        drawRoundRect(
                            color = border,
                            topLeft = topLeft,
                            size = nodeSize,
                            cornerRadius = corner,
                            style = Stroke(
                                width = if (isSelected) 3f else 1.75f,
                                pathEffect = borderEffect,
                            ),
                        )

                        // Kind + status header line
                        val kindLabel = if (node.suggestedKind == "project") "PROJECT" else "LESSONS"
                        val metaMeasured = textMeasurer.measure(
                            text = "$kindLabel · $statusBadgeText",
                            style = TextStyle(
                                color = statusColor,
                                fontSize = worldSp(10f),
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.Medium,
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = (placed.width - 20f).roundToInt().coerceAtLeast(32)),
                        )
                        drawText(
                            textLayoutResult = metaMeasured,
                            topLeft = Offset(placed.x + 10f, placed.y + 10f),
                        )

                        // Node title
                        val titleMeasured = textMeasurer.measure(
                            text = node.title,
                            style = TextStyle(
                                color = colorScheme.onSurface,
                                fontSize = worldSp(13f),
                                fontWeight = FontWeight.SemiBold,
                            ),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(
                                maxWidth = (placed.width - 20f).roundToInt().coerceAtLeast(32),
                                maxHeight = (placed.height - 34f).roundToInt().coerceAtLeast(24),
                            ),
                        )
                        drawText(
                            textLayoutResult = titleMeasured,
                            topLeft = Offset(placed.x + 10f, placed.y + 28f),
                        )
                    }
                }
            }
        }

        if (selectedNode != null) {
            RoadmapNodeDetailCard(
                node = selectedNode,
                prerequisites = prereqsByKey[selectedNode.nodeKey].orEmpty(),
                onOpenCourse = onOpenCourse,
                onDismiss = { onSelectNode(null) },
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RoadmapNodeDetailCard(
    node: RoadmapNodeView,
    prerequisites: List<RoadmapNodeView>,
    onOpenCourse: (CourseSummaryView) -> Unit,
    onDismiss: () -> Unit,
) {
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
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = node.title,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.size(32.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Close,
                        contentDescription = "Close details",
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            if (node.goal.isNotBlank()) {
                Text(
                    text = node.goal,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (prerequisites.isNotEmpty()) {
                Text(
                    text = "Recommended before this: ${prerequisites.joinToString(", ") { it.title }}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (node.conceptKeys.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (concept in node.conceptKeys.take(6)) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        ) {
                            Text(
                                text = concept,
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            )
                        }
                    }
                }
            }

            node.course?.let { linkedCourse ->
                Button(
                    onClick = { onOpenCourse(linkedCourse) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Open linked course")
                }
            } ?: AssistChip(
                onClick = {},
                enabled = false,
                label = { Text("No linked course yet — start from web or roadmap chat") },
            )
        }
    }
}
