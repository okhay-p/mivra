package com.okhayp.mivra.ui.notes

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.data.NoteGraphView
import com.okhayp.mivra.data.NoteGraphViewNode
import com.okhayp.mivra.ui.canvas.NotesGraphEdgeInput
import com.okhayp.mivra.ui.canvas.NotesGraphLayout
import com.okhayp.mivra.ui.canvas.NotesGraphNodeInput
import com.okhayp.mivra.ui.canvas.ZoomableCanvasViewport
import com.okhayp.mivra.ui.canvas.layoutNotesGraph
import com.okhayp.mivra.ui.canvas.withCanvasTransform
import com.okhayp.mivra.ui.canvas.worldSp
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.hypot
import kotlin.math.max

private const val ALL_LABELS_THRESHOLD = 150
private const val MIN_HIT_RADIUS = 16f

/**
 * Interactive native Compose Canvas renderer for the Notes / Global Concept Graph
 * (ADR-014, ADR-020, issue #205).
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun NotesGraphCanvas(
    view: NoteGraphView,
    onOpenNote: (noteId: String, title: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val computedLayout by produceState<NotesGraphLayout?>(initialValue = null, key1 = view.nodes, key2 = view.edges) {
        value = null
        value = withContext(Dispatchers.Default) {
            layoutNotesGraph(
                nodesInput = view.nodes.map { NotesGraphNodeInput(id = it.id, kind = it.kind) },
                edgesInput = view.edges.map { NotesGraphEdgeInput(from = it.from, to = it.to) },
            )
        }
    }
    val layout = computedLayout
    if (layout == null) {
        Box(
            modifier = modifier
                .fillMaxWidth()
                .height(380.dp),
            contentAlignment = Alignment.Center,
        ) {
            LoadingIndicator()
        }
        return
    }
    var selectedNodeId by remember(view) { mutableStateOf<String?>(null) }
    val nodeById = remember(view.nodes) { view.nodes.associateBy { it.id } }
    val neighborsOfSelected = remember(selectedNodeId, view.edges) {
        if (selectedNodeId == null) {
            emptySet()
        } else {
            buildSet {
                add(selectedNodeId!!)
                for (edge in view.edges) {
                    if (edge.from == selectedNodeId) add(edge.to)
                    if (edge.to == selectedNodeId) add(edge.from)
                }
            }
        }
    }

    val colorScheme = MaterialTheme.colorScheme
    val semantics = LocalMivraSemanticColors.current
    val textMeasurer = rememberTextMeasurer()
    val dashedEffect = remember { PathEffect.dashPathEffect(floatArrayOf(4f, 3f), 0f) }

    val noteColor = colorScheme.onSurface
    val conceptColor = colorScheme.primary
    val tagColor = colorScheme.tertiary
    val ghostColor = colorScheme.outlineVariant
    val edgeColor = colorScheme.outline.copy(alpha = 0.55f)
    val activeEdgeColor = colorScheme.primary
    val labelColor = colorScheme.onSurface

    val showAllLabels = view.nodes.size <= ALL_LABELS_THRESHOLD
    val selectedNode = selectedNodeId?.let { nodeById[it] }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        ZoomableCanvasViewport(
            contentWidth = layout.width,
            contentHeight = layout.height,
            resetKey = "${view.mode}:${view.focus}:${view.nodes.size}:${view.edges.size}",
            minScale = 0.15f,
            maxScale = 3.5f,
            fitMaxScale = 1.6f,
            onTapWorld = { worldPt ->
                val hit = layout.nodes
                    .map { placed ->
                        val dist = hypot((worldPt.x - placed.x).toDouble(), (worldPt.y - placed.y).toDouble()).toFloat()
                        placed to dist
                    }
                    .filter { (placed, dist) -> dist <= max(placed.radius + 6f, MIN_HIT_RADIUS) }
                    .minByOrNull { it.second }
                    ?.first
                selectedNodeId = hit?.id
            },
            modifier = Modifier
                .fillMaxWidth()
                .height(380.dp),
        ) { transformState ->
            Canvas(modifier = Modifier.fillMaxSize()) {
                withCanvasTransform(transformState) {
                    // 1. Edges
                    layout.edges.forEachIndexed { idx, (aIdx, bIdx) ->
                        val a = layout.nodes.getOrNull(aIdx) ?: return@forEachIndexed
                        val b = layout.nodes.getOrNull(bIdx) ?: return@forEachIndexed
                        val viewEdge = view.edges.getOrNull(idx)
                        val highlighted = selectedNodeId != null &&
                            (a.id == selectedNodeId || b.id == selectedNodeId)
                        val faded = selectedNodeId != null && !highlighted
                        val stroke = when {
                            highlighted -> activeEdgeColor
                            faded -> edgeColor.copy(alpha = 0.2f)
                            else -> edgeColor
                        }
                        val effect = if (viewEdge?.kind == "tag" || viewEdge?.kind == "related") {
                            dashedEffect
                        } else {
                            null
                        }
                        drawLine(
                            color = stroke,
                            start = Offset(a.x, a.y),
                            end = Offset(b.x, b.y),
                            strokeWidth = if (highlighted) 2f else 1.1f,
                            pathEffect = effect,
                        )
                    }

                    // 2. Nodes (differentiated by shape & mastery color)
                    layout.nodes.forEachIndexed { idx, placed ->
                        val node = view.nodes.getOrNull(idx) ?: return@forEachIndexed
                        val isSelected = node.id == selectedNodeId
                        val isNeighbor = node.id in neighborsOfSelected
                        val alpha = if (selectedNodeId == null || isNeighbor) 1f else 0.25f

                        val fill: Color = when {
                            node.kind == "concept" && node.mastery?.status == "strength" -> semantics.success
                            node.kind == "concept" && node.mastery?.status == "focus" -> semantics.destructive
                            node.kind == "concept" -> conceptColor
                            node.kind == "tag" -> tagColor
                            node.kind == "ghost" -> ghostColor
                            else -> noteColor
                        }.copy(alpha = alpha)

                        val center = Offset(placed.x, placed.y)
                        val r = placed.radius
                        when (node.kind) {
                            "concept" -> {
                                // Diamond for concepts
                                val diamond = Path().apply {
                                    moveTo(center.x, center.y - r * 1.2f)
                                    lineTo(center.x + r * 1.2f, center.y)
                                    lineTo(center.x, center.y + r * 1.2f)
                                    lineTo(center.x - r * 1.2f, center.y)
                                    close()
                                }
                                drawPath(path = diamond, color = fill)
                                if (isSelected) {
                                    drawPath(
                                        path = diamond,
                                        color = colorScheme.onSurface,
                                        style = Stroke(width = 2.5f),
                                    )
                                }
                            }
                            "tag" -> {
                                // Square for tags
                                drawRect(
                                    color = fill,
                                    topLeft = Offset(center.x - r, center.y - r),
                                    size = androidx.compose.ui.geometry.Size(r * 2f, r * 2f),
                                )
                                if (isSelected) {
                                    drawRect(
                                        color = colorScheme.onSurface,
                                        topLeft = Offset(center.x - r, center.y - r),
                                        size = androidx.compose.ui.geometry.Size(r * 2f, r * 2f),
                                        style = Stroke(width = 2.5f),
                                    )
                                }
                            }
                            "ghost" -> {
                                drawCircle(
                                    color = fill,
                                    radius = r,
                                    center = center,
                                    style = Stroke(width = 1.5f, pathEffect = dashedEffect),
                                )
                            }
                            else -> {
                                // Circle for notes
                                drawCircle(color = fill, radius = r, center = center)
                                if (isSelected) {
                                    drawCircle(
                                        color = colorScheme.primary,
                                        radius = r + 2.5f,
                                        center = center,
                                        style = Stroke(width = 2.5f),
                                    )
                                }
                            }
                        }

                        // Labels
                        if (showAllLabels || isSelected || isNeighbor) {
                            val measured = textMeasurer.measure(
                                text = node.label,
                                style = TextStyle(
                                    color = labelColor.copy(alpha = alpha),
                                    fontSize = worldSp(if (isSelected) 11f else 9.5f),
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                                ),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                constraints = Constraints(maxWidth = 120),
                            )
                            drawText(
                                textLayoutResult = measured,
                                topLeft = Offset(
                                    x = center.x - measured.size.width / 2f,
                                    y = center.y + r + 3f,
                                ),
                            )
                        }
                    }
                }
            }
        }

        if (selectedNode != null) {
            SelectedGraphNodeCard(
                node = selectedNode,
                connectionCount = view.edges.count { it.from == selectedNode.id || it.to == selectedNode.id },
                onOpenNote = onOpenNote,
                onDismiss = { selectedNodeId = null },
            )
        }
    }
}

@Composable
private fun SelectedGraphNodeCard(
    node: NoteGraphViewNode,
    connectionCount: Int,
    onOpenNote: (noteId: String, title: String) -> Unit,
    onDismiss: () -> Unit,
) {
    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = node.label,
                        style = MaterialTheme.typography.titleSmall,
                    )
                    val subtitle = buildString {
                        append(node.kind.replaceFirstChar { it.uppercase() })
                        append(" · $connectionCount ${if (connectionCount == 1) "connection" else "connections"}")
                        node.path?.let { append(" · $it") }
                    }
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.size(32.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Close,
                        contentDescription = "Clear selection",
                        modifier = Modifier.size(16.dp),
                    )
                }
            }

            node.mastery?.let { mastery ->
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                ) {
                    Text(
                        text = "Mastery: ${mastery.status} (${mastery.correct}/${mastery.attempts} correct)",
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }

            if (node.kind == "note") {
                Button(
                    onClick = { onOpenNote(node.id, node.label) },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Open note")
                }
            }
        }
    }
}
