package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DonutLarge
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
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.SetDiagramArtifactView
import com.okhayp.mivra.protocol.SetDiagramRegion
import com.okhayp.mivra.protocol.SetDiagramSpec
import com.okhayp.mivra.ui.canvas.VENN_FRAME_INSET
import com.okhayp.mivra.ui.canvas.VENN_LAYOUTS
import com.okhayp.mivra.ui.canvas.VENN_ROW_HEIGHT
import com.okhayp.mivra.ui.canvas.VennLayout
import com.okhayp.mivra.ui.canvas.ZoomableCanvasViewport
import com.okhayp.mivra.ui.canvas.drawnRegionMasks
import com.okhayp.mivra.ui.canvas.regionBorderLoops
import com.okhayp.mivra.ui.canvas.regionMask
import com.okhayp.mivra.ui.canvas.setDiagramStateAt
import com.okhayp.mivra.ui.canvas.withCanvasTransform
import com.okhayp.mivra.ui.canvas.worldSp
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlin.math.roundToInt

/**
 * Native Compose Canvas renderer for `set_diagram` Venn artifacts (ADR-020, issue #205).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SetDiagramArtifact(
    artifact: SetDiagramArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val layout = VENN_LAYOUTS[spec.sets.size]
    if (layout == null) {
        UnsupportedArtifactCard(
            kind = artifact.kind,
            title = spec.title,
            modifier = modifier,
        )
        return
    }

    val steps = spec.steps.orEmpty()
    var stepIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    var isPlaying by remember(artifact.id) { mutableStateOf(false) }
    val safeIndex = if (steps.isEmpty()) 0 else stepIndex.coerceIn(0, steps.lastIndex)
    val stepState = remember(spec, safeIndex) { setDiagramStateAt(spec, safeIndex) }
    val masks = remember(spec) { drawnRegionMasks(spec) }
    val regionByMask = remember(spec) {
        spec.regions.associateBy { regionMask(spec, it.inside) }
    }
    val regionPaths = remember(layout, masks) {
        masks.associateWith { mask -> buildVennRegionPath(layout, mask) }
    }

    val colorScheme = MaterialTheme.colorScheme
    val semantics = LocalMivraSemanticColors.current
    val textMeasurer = rememberTextMeasurer()
    val dashedEffect = remember { PathEffect.dashPathEffect(floatArrayOf(5f, 4f), 0f) }

    val activeTint = colorScheme.onSurface.copy(alpha = 0.14f)
    val activeLine = colorScheme.onSurface
    val doneTint = semantics.success.copy(alpha = 0.18f)
    val doneLine = semantics.success
    val mutedTint = colorScheme.onSurfaceVariant.copy(alpha = 0.14f)
    val mutedLine = colorScheme.onSurfaceVariant
    val circleStroke = colorScheme.onSurface.copy(alpha = 0.65f)
    val frameStroke = colorScheme.outline
    val pillBg = colorScheme.surface.copy(alpha = 0.88f)
    val textColor = colorScheme.onSurface
    val secondaryTextColor = colorScheme.onSurfaceVariant

    ArtifactCardFrame(
        kindLabel = "Set diagram",
        icon = Icons.Outlined.DonutLarge,
        title = spec.title,
        aside = "${spec.sets.size} ${if (spec.sets.size == 1) "set" else "sets"}",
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
            modifier = Modifier
                .fillMaxWidth()
                .height(310.dp),
        ) { transformState ->
            Canvas(modifier = Modifier.fillMaxSize()) {
                withCanvasTransform(transformState) {
                    // 1. Universe frame (if declared)
                    if (spec.universe != null) {
                        drawRoundRect(
                            color = frameStroke,
                            topLeft = Offset(VENN_FRAME_INSET, VENN_FRAME_INSET),
                            size = Size(
                                layout.width - VENN_FRAME_INSET * 2f,
                                layout.height - VENN_FRAME_INSET * 2f,
                            ),
                            cornerRadius = CornerRadius(10f, 10f),
                            style = Stroke(width = 1.5f),
                        )
                    }

                    // 2. Highlighted regions with tint + non-color pattern + outline
                    for (mask in masks) {
                        val tone = stepState.tones[mask] ?: continue
                        val path = regionPaths[mask] ?: continue
                        val tint: Color
                        val line: Color
                        val effect: PathEffect?
                        when (tone) {
                            "done" -> {
                                tint = doneTint
                                line = doneLine
                                effect = null
                            }
                            "muted" -> {
                                tint = mutedTint
                                line = mutedLine
                                effect = dashedEffect
                            }
                            else -> {
                                tint = activeTint
                                line = activeLine
                                effect = null
                            }
                        }
                        drawPath(path = path, color = tint)
                        if (tone == "active") {
                            drawHatchPattern(path, layout.width, layout.height, line.copy(alpha = 0.25f))
                        } else if (tone == "done") {
                            drawDotsPattern(path, layout.width, layout.height, line.copy(alpha = 0.35f))
                        }
                        drawPath(
                            path = path,
                            color = line,
                            style = Stroke(width = 2.25f, pathEffect = effect),
                        )
                    }

                    // 3. Circle outlines
                    for (center in layout.circles) {
                        drawCircle(
                            color = circleStroke,
                            radius = layout.radius,
                            center = Offset(center.x, center.y),
                            style = Stroke(width = 1.75f),
                        )
                    }

                    // 4. Universe label (top-left inside frame)
                    spec.universe?.let { universeLabel ->
                        val measured = textMeasurer.measure(
                            text = universeLabel,
                            style = TextStyle(
                                color = secondaryTextColor,
                                fontSize = worldSp(12f),
                                fontWeight = FontWeight.Medium,
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = 180),
                        )
                        drawText(
                            textLayoutResult = measured,
                            topLeft = Offset(10f, 8f),
                        )
                    }

                    // 5. Set labels placed near each circle's outer edge
                    spec.sets.forEachIndexed { idx, set ->
                        val c = layout.circles[idx]
                        val labelPos = setLabelAnchor(layout, idx, c)
                        val measured = textMeasurer.measure(
                            text = set.label,
                            style = TextStyle(
                                color = textColor,
                                fontSize = worldSp(13f),
                                fontWeight = FontWeight.SemiBold,
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = 140),
                        )
                        drawRoundRect(
                            color = pillBg,
                            topLeft = Offset(labelPos.x - measured.size.width / 2f - 4f, labelPos.y - measured.size.height / 2f - 2f),
                            size = Size(measured.size.width + 8f, measured.size.height + 4f),
                            cornerRadius = CornerRadius(4f, 4f),
                        )
                        drawText(
                            textLayoutResult = measured,
                            topLeft = Offset(
                                x = labelPos.x - measured.size.width / 2f,
                                y = labelPos.y - measured.size.height / 2f,
                            ),
                        )
                    }

                    // 6. Region contents / counts centered on each slot
                    for (mask in masks) {
                        val region = regionByMask[mask] ?: continue
                        val slot = layout.slots[mask] ?: continue
                        val label = formatRegionSummary(region)
                        if (label.isEmpty()) continue
                        val style = TextStyle(
                            color = textColor,
                            fontSize = worldSp(12f),
                            fontFamily = FontFamily.Monospace,
                            textAlign = TextAlign.Center,
                        )
                        val maxW = slot.width.roundToInt().coerceAtLeast(36)
                        val maxH = (slot.rows * VENN_ROW_HEIGHT).roundToInt().coerceAtLeast(18)
                        val measured = textMeasurer.measure(
                            text = label,
                            style = style,
                            maxLines = slot.rows.coerceAtLeast(1),
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = maxW, maxHeight = maxH),
                        )
                        drawRoundRect(
                            color = pillBg,
                            topLeft = Offset(
                                x = slot.x - measured.size.width / 2f - 3f,
                                y = slot.y - measured.size.height / 2f - 1f,
                            ),
                            size = Size(measured.size.width + 6f, measured.size.height + 2f),
                            cornerRadius = CornerRadius(4f, 4f),
                        )
                        drawText(
                            textLayoutResult = measured,
                            topLeft = Offset(
                                x = slot.x - measured.size.width / 2f,
                                y = slot.y - measured.size.height / 2f,
                            ),
                        )
                    }
                }
            }
        }

        // Compact region breakdown legend so dense regions are always completely legible
        if (spec.regions.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (mask in masks) {
                    val region = regionByMask[mask] ?: continue
                    val desc = describeRegionMask(spec, mask)
                    val content = formatRegionSummary(region)
                    if (content.isEmpty()) continue
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "$desc:",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            text = content,
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = MaterialTheme.colorScheme.onSurface,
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
            MarkdownText(
                markdown = stepState.explanation,
                textStyle = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

private fun buildVennRegionPath(layout: VennLayout, mask: Int): Path {
    val path = Path().apply { fillType = PathFillType.EvenOdd }
    if (mask == 0) {
        path.addRect(
            Rect(
                left = VENN_FRAME_INSET,
                top = VENN_FRAME_INSET,
                right = layout.width - VENN_FRAME_INSET,
                bottom = layout.height - VENN_FRAME_INSET,
            ),
        )
    }
    val loops = regionBorderLoops(layout, mask)
    for (loop in loops) {
        if (loop.isEmpty()) continue
        loop.forEachIndexed { idx, arc ->
            val oval = Rect(
                left = arc.center.x - arc.radius,
                top = arc.center.y - arc.radius,
                right = arc.center.x + arc.radius,
                bottom = arc.center.y + arc.radius,
            )
            path.arcTo(
                rect = oval,
                startAngleDegrees = arc.startAngleDeg,
                sweepAngleDegrees = arc.sweepAngleDeg,
                forceMoveTo = idx == 0,
            )
        }
        path.close()
    }
    return path
}

private fun DrawScope.drawHatchPattern(clip: Path, width: Float, height: Float, color: Color) {
    clipPath(clip) {
        val step = 10f
        var x = -height
        while (x < width + height) {
            drawLine(
                color = color,
                start = Offset(x, 0f),
                end = Offset(x + height, height),
                strokeWidth = 1.25f,
            )
            x += step
        }
    }
}

private fun DrawScope.drawDotsPattern(clip: Path, width: Float, height: Float, color: Color) {
    clipPath(clip) {
        val step = 12f
        var y = step / 2f
        var row = 0
        while (y < height) {
            var x = if (row % 2 == 0) step / 2f else step
            while (x < width) {
                drawCircle(color = color, radius = 1.6f, center = Offset(x, y))
                x += step
            }
            y += step
            row++
        }
    }
}

private fun setLabelAnchor(layout: VennLayout, index: Int, center: com.okhayp.mivra.ui.canvas.CanvasPoint): Offset =
    when (layout.circles.size) {
        1 -> Offset(center.x, center.y - layout.radius - 14f)
        2 -> if (index == 0) {
            Offset(center.x - 42f, center.y - layout.radius - 14f)
        } else {
            Offset(center.x + 42f, center.y - layout.radius - 14f)
        }
        else -> when (index) {
            0 -> Offset(center.x - 46f, center.y - layout.radius - 14f)
            1 -> Offset(center.x + 46f, center.y - layout.radius - 14f)
            else -> Offset(center.x, center.y + layout.radius + 14f)
        }
    }

private fun formatRegionSummary(region: SetDiagramRegion): String {
    val total = region.count ?: region.elements.size
    if (region.elements.isEmpty()) return "n = $total"
    val joined = region.elements.joinToString(", ") { formatJsonPrimitive(it) }
    return if (total != region.elements.size) "$joined (n = $total)" else joined
}

private fun describeRegionMask(spec: SetDiagramSpec, mask: Int): String {
    val inside = spec.sets.filterIndexed { i, _ -> (mask and (1 shl i)) != 0 }.map { it.label }
    val outside = spec.sets.filterIndexed { i, _ -> (mask and (1 shl i)) == 0 }.map { it.label }
    if (inside.isEmpty()) return "Outside ${outside.joinToString(" and ")}"
    return if (outside.isEmpty()) {
        "In ${inside.joinToString(" and ")}"
    } else {
        "In ${inside.joinToString(" and ")}, not ${outside.joinToString(" or ")}"
    }
}
