package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.GraphArtifactView
import com.okhayp.mivra.ui.canvas.GraphLayoutMode
import com.okhayp.mivra.ui.canvas.ZoomableCanvasViewport
import com.okhayp.mivra.ui.canvas.formatGraphEdgeText
import com.okhayp.mivra.ui.canvas.graphStateAt
import com.okhayp.mivra.ui.canvas.layoutGraph
import com.okhayp.mivra.ui.canvas.withCanvasTransform
import com.okhayp.mivra.ui.canvas.worldSp
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlin.math.roundToInt

/**
 * Native Compose Canvas renderer for `graph` artifacts (ADR-020, issue #205).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GraphArtifact(
    artifact: GraphArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val steps = spec.steps.orEmpty()
    val layout = remember(artifact.id, spec.directed, spec.kind, spec.nodes, spec.edges) {
        layoutGraph(spec)
    }

    var stepIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    var isPlaying by remember(artifact.id) { mutableStateOf(false) }
    val safeIndex = if (steps.isEmpty()) 0 else stepIndex.coerceIn(0, steps.lastIndex)
    val stepState = remember(spec, safeIndex) { graphStateAt(spec, safeIndex) }

    val colorScheme = MaterialTheme.colorScheme
    val semantics = LocalMivraSemanticColors.current
    val textMeasurer = rememberTextMeasurer()

    val nodeFillDefault = colorScheme.surfaceContainerLow
    val nodeBorderDefault = colorScheme.outline
    val nodeTextDefault = colorScheme.onSurface
    val edgeDefault = colorScheme.onSurfaceVariant
    val labelBgColor = colorScheme.surface.copy(alpha = 0.9f)

    val activeFill = colorScheme.secondaryContainer
    val activeBorder = colorScheme.onSurface
    val activeText = colorScheme.onSecondaryContainer

    val doneFill = semantics.successContainer
    val doneBorder = semantics.success
    val doneText = semantics.onSuccessContainer

    val mutedFill = colorScheme.surfaceContainerHighest
    val mutedBorder = colorScheme.outlineVariant
    val mutedText = colorScheme.onSurfaceVariant

    val dashedEffect = remember { PathEffect.dashPathEffect(floatArrayOf(5f, 4f), 0f) }

    val aside = buildString {
        append(if (spec.kind == "tree") "Tree" else if (spec.directed) "Directed" else "Undirected")
        append(" · ${spec.nodes.size} nodes")
    }

    ArtifactCardFrame(
        kindLabel = "Graph",
        icon = Icons.Outlined.Hub,
        title = spec.title,
        aside = aside,
        modifier = modifier,
        footer = if (steps.size > 1) {
            {
                ArtifactStepperBar(
                    stepIndex = safeIndex,
                    stepCount = steps.size,
                    onStepChange = { stepIndex = it },
                    showPlay = true,
                    isPlaying = isPlaying,
                    onPlayingChange = { isPlaying = it },
                )
            }
        } else {
            null
        },
    ) {
        ZoomableCanvasViewport(
            contentWidth = layout.width,
            contentHeight = layout.height,
            resetKey = artifact.id,
            alignTop = layout.mode == GraphLayoutMode.Tree,
            modifier = Modifier
                .fillMaxWidth()
                .height(300.dp),
        ) { transformState ->
            Canvas(modifier = Modifier.fillMaxSize()) {
                withCanvasTransform(transformState) {
                    // 1. Draw edges and arrowheads
                    layout.edges.forEachIndexed { idx, edge ->
                        val tone = stepState.edgeTones[idx]
                        val strokeColor: Color
                        val strokeWidth: Float
                        val pathEffect: PathEffect?
                        when (tone) {
                            "active" -> {
                                strokeColor = activeBorder
                                strokeWidth = 3.5f
                                pathEffect = null
                            }
                            "done" -> {
                                strokeColor = doneBorder
                                strokeWidth = 2.5f
                                pathEffect = null
                            }
                            "muted" -> {
                                strokeColor = mutedBorder
                                strokeWidth = 1.25f
                                pathEffect = dashedEffect
                            }
                            else -> {
                                strokeColor = edgeDefault
                                strokeWidth = 1.75f
                                pathEffect = null
                            }
                        }

                        if (edge.points.size >= 2) {
                            val path = Path().apply {
                                moveTo(edge.points.first().x, edge.points.first().y)
                                for (p in 1 until edge.points.size) {
                                    lineTo(edge.points[p].x, edge.points[p].y)
                                }
                            }
                            drawPath(
                                path = path,
                                color = strokeColor,
                                style = Stroke(
                                    width = strokeWidth,
                                    cap = StrokeCap.Round,
                                    join = StrokeJoin.Round,
                                    pathEffect = pathEffect,
                                ),
                            )
                        }

                        edge.arrow?.takeIf { it.size == 3 }?.let { tri ->
                            val arrowPath = Path().apply {
                                moveTo(tri[0].x, tri[0].y)
                                lineTo(tri[1].x, tri[1].y)
                                lineTo(tri[2].x, tri[2].y)
                                close()
                            }
                            drawPath(path = arrowPath, color = strokeColor)
                        }
                    }

                    // 2. Draw edge labels
                    layout.edges.forEachIndexed { idx, edge ->
                        val labelText = formatGraphEdgeText(spec.edges[idx]) ?: return@forEachIndexed
                        val tone = stepState.edgeTones[idx]
                        val textColor = when (tone) {
                            "active" -> activeBorder
                            "done" -> doneBorder
                            "muted" -> mutedText
                            else -> nodeTextDefault
                        }
                        val style = TextStyle(
                            color = textColor,
                            fontSize = worldSp(11f),
                            fontFamily = FontFamily.Monospace,
                            fontWeight = if (tone == "active") FontWeight.SemiBold else FontWeight.Normal,
                        )
                        val maxW = edge.label.width.roundToInt().coerceAtLeast(16)
                        val maxH = edge.label.height.roundToInt().coerceAtLeast(12)
                        val measured = textMeasurer.measure(
                            text = labelText,
                            style = style,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = maxW, maxHeight = maxH),
                        )
                        val pillW = (measured.size.width + 6f).coerceAtMost(edge.label.width)
                        val pillH = (measured.size.height + 2f).coerceAtMost(edge.label.height)
                        drawRoundRect(
                            color = labelBgColor,
                            topLeft = Offset(edge.label.x - pillW / 2f, edge.label.y - pillH / 2f),
                            size = Size(pillW, pillH),
                            cornerRadius = CornerRadius(4f, 4f),
                        )
                        drawText(
                            textLayoutResult = measured,
                            topLeft = Offset(
                                x = edge.label.x - measured.size.width / 2f,
                                y = edge.label.y - measured.size.height / 2f,
                            ),
                        )
                    }

                    // 3. Draw nodes (pills)
                    layout.nodes.forEachIndexed { idx, node ->
                        val specNode = spec.nodes.getOrNull(idx)
                        val rawLabel = specNode?.label ?: node.id
                        val tone = stepState.nodeTones[node.id]
                        val fill: Color
                        val border: Color
                        val textColor: Color
                        val borderWidth: Float
                        val borderEffect: PathEffect?
                        when (tone) {
                            "active" -> {
                                fill = activeFill
                                border = activeBorder
                                textColor = activeText
                                borderWidth = 3f
                                borderEffect = null
                            }
                            "done" -> {
                                fill = doneFill
                                border = doneBorder
                                textColor = doneText
                                borderWidth = 2f
                                borderEffect = null
                            }
                            "muted" -> {
                                fill = mutedFill
                                border = mutedBorder
                                textColor = mutedText
                                borderWidth = 1.5f
                                borderEffect = dashedEffect
                            }
                            else -> {
                                fill = nodeFillDefault
                                border = nodeBorderDefault
                                textColor = nodeTextDefault
                                borderWidth = 1.5f
                                borderEffect = null
                            }
                        }

                        val topLeft = Offset(node.x - node.width / 2f, node.y - node.height / 2f)
                        val boxSize = Size(node.width, node.height)
                        val corner = CornerRadius(node.height / 2f, node.height / 2f)
                        drawRoundRect(
                            color = fill,
                            topLeft = topLeft,
                            size = boxSize,
                            cornerRadius = corner,
                        )
                        drawRoundRect(
                            color = border,
                            topLeft = topLeft,
                            size = boxSize,
                            cornerRadius = corner,
                            style = Stroke(width = borderWidth, pathEffect = borderEffect),
                        )

                        val displayText = if (tone == "done") "\u2713 $rawLabel" else rawLabel
                        val style = TextStyle(
                            color = textColor,
                            fontSize = worldSp(12f),
                            fontFamily = FontFamily.Monospace,
                            fontWeight = if (tone == "active") FontWeight.SemiBold else FontWeight.Medium,
                        )
                        val maxW = (node.width - 10f).roundToInt().coerceAtLeast(16)
                        val maxH = (node.height - 4f).roundToInt().coerceAtLeast(12)
                        val measured = textMeasurer.measure(
                            text = displayText,
                            style = style,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = maxW, maxHeight = maxH),
                        )
                        drawText(
                            textLayoutResult = measured,
                            topLeft = Offset(
                                x = node.x - measured.size.width / 2f,
                                y = node.y - measured.size.height / 2f,
                            ),
                        )
                    }
                }
            }
        }

        if (stepState.variables.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                for (variable in stepState.variables) {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                    ) {
                        Text(
                            text = "${variable.name} = ${formatJsonPrimitive(variable.value)}",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }

        if (stepState.explanation.isNotBlank()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                MarkdownText(
                    markdown = stepState.explanation,
                    textStyle = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}
