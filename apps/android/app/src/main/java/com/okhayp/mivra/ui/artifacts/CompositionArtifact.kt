package com.okhayp.mivra.ui.artifacts

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroidSize
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.RestartAlt
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.CompositionArtifactView
import com.okhayp.mivra.protocol.TraceCode
import com.okhayp.mivra.ui.canvas.CanvasBox
import com.okhayp.mivra.ui.canvas.CanvasZoomControls
import com.okhayp.mivra.ui.canvas.ConnectorRequest
import com.okhayp.mivra.ui.canvas.ResolvedCompositionEntity
import com.okhayp.mivra.ui.canvas.ResolvedCompositionGroup
import com.okhayp.mivra.ui.canvas.compositionChanges
import com.okhayp.mivra.ui.canvas.formatCompositionPropertyValue
import com.okhayp.mivra.ui.canvas.resolveCompositionStep
import com.okhayp.mivra.ui.canvas.routeConnectors
import com.okhayp.mivra.ui.markdown.MarkdownText

/**
 * Native Compose renderer for `composition` artifacts (ADR-020, issue #205).
 *
 * Ports `composition-geometry.ts` orthogonal connector routing overlaid via Compose `Canvas`,
 * with `detectTransformGestures` pinch/pan on the stage and full step-change summaries.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CompositionArtifact(
    artifact: CompositionArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val steps = spec.steps
    var stepIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    var stepMenuExpanded by remember { mutableStateOf(false) }
    val safeIndex = if (steps.isEmpty()) 0 else stepIndex.coerceIn(0, steps.lastIndex)

    val resolved = remember(spec, safeIndex) { resolveCompositionStep(spec, safeIndex) }
    val changes = remember(spec, safeIndex) { compositionChanges(spec, safeIndex) }
    val connectorRequests = remember(resolved) {
        resolved.connections.map { conn ->
            ConnectorRequest(id = conn.id, from = conn.from, to = conn.to)
        }
    }

    var stageScale by remember(artifact.id) { mutableFloatStateOf(1f) }
    var stageOffset by remember(artifact.id) { mutableStateOf(Offset.Zero) }

    ArtifactCardFrame(
        kindLabel = "Composition",
        icon = Icons.Outlined.AccountTree,
        title = spec.title,
        aside = if (steps.isNotEmpty()) "${steps.size} steps" else null,
        modifier = modifier,
        footer = if (steps.size > 1) {
            {
                ArtifactStepperBar(
                    stepIndex = safeIndex,
                    stepCount = steps.size,
                    onStepChange = { stepIndex = it },
                    extraActions = {
                        TextButton(
                            onClick = { stepIndex = 0 },
                            enabled = safeIndex > 0,
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.RestartAlt,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text("Restart")
                        }
                        Box {
                            OutlinedButton(onClick = { stepMenuExpanded = true }) {
                                Text("Jump")
                            }
                            DropdownMenu(
                                expanded = stepMenuExpanded,
                                onDismissRequest = { stepMenuExpanded = false },
                            ) {
                                steps.forEachIndexed { idx, s ->
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                text = if (!s.label.isNullOrBlank()) {
                                                    "Step ${idx + 1}: ${s.label}"
                                                } else {
                                                    "Step ${idx + 1}"
                                                },
                                            )
                                        },
                                        onClick = {
                                            stepIndex = idx
                                            stepMenuExpanded = false
                                        },
                                    )
                                }
                            }
                        }
                    },
                )
            }
        } else {
            null
        },
    ) {
        if (!resolved.label.isNullOrBlank()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
            ) {
                Text(
                    text = resolved.label,
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }

        if (resolved.explanation.isNotBlank()) {
            MarkdownText(
                markdown = resolved.explanation,
                textStyle = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = if (safeIndex == 0) "AT THE START" else "WHAT CHANGED",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (changes.isEmpty()) {
                Text(
                    text = "Nothing visible changed.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                for (change in changes) {
                    MarkdownText(
                        markdown = "• ${change.text}",
                        textStyle = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }

        // Interactive zoomable/pannable groups stage with Canvas connector overlay.
        // At default 1x scale, single-finger drags pass through to parent chat/lesson scrolling;
        // two-finger pinch/pan always works, and one-finger panning activates while zoomed.
        val currentStageScale by rememberUpdatedState(stageScale)
        val currentStageOffset by rememberUpdatedState(stageOffset)
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clipToBounds()
                    .pointerInput(artifact.id) {
                        awaitEachGesture {
                            awaitFirstDown(requireUnconsumed = false)
                            var pastTouchSlop = false
                            var didTransform = false
                            val touchSlop = viewConfiguration.touchSlop
                            var zoomAccum = 1f
                            var panAccum = Offset.Zero
                            var gestureScale = currentStageScale
                            var gestureOffset = currentStageOffset

                            do {
                                val event = awaitPointerEvent()
                                val canceled = event.changes.any { it.isConsumed }
                                if (!canceled) {
                                    val pressedCount = event.changes.count { it.pressed }
                                    val shouldIntercept = shouldConsumeCompositionStageGesture(
                                        pointerCount = pressedCount,
                                        currentScale = gestureScale,
                                        currentOffset = gestureOffset,
                                    )
                                    if (shouldIntercept) {
                                        val zoomChange = event.calculateZoom()
                                        val panChange = event.calculatePan()
                                        if (!pastTouchSlop) {
                                            zoomAccum *= zoomChange
                                            panAccum += panChange
                                            val centroidSize = event.calculateCentroidSize(useCurrent = false)
                                            val zoomMotion = kotlin.math.abs(1f - zoomAccum) * centroidSize
                                            val panMotion = panAccum.getDistance()
                                            if (zoomMotion > touchSlop || panMotion > touchSlop) {
                                                pastTouchSlop = true
                                            }
                                        }
                                        if (pastTouchSlop) {
                                            if (zoomChange != 1f || panChange != Offset.Zero) {
                                                val (nextScale, nextOffset) = applyCompositionTransformStep(
                                                    scale = gestureScale,
                                                    offset = gestureOffset,
                                                    zoomChange = zoomChange,
                                                    panChange = panChange,
                                                )
                                                gestureScale = nextScale
                                                gestureOffset = nextOffset
                                                stageScale = nextScale
                                                stageOffset = nextOffset
                                                didTransform = true
                                            }
                                            event.changes.forEach { change ->
                                                if (change.positionChanged()) {
                                                    change.consume()
                                                }
                                            }
                                        }
                                    } else {
                                        pastTouchSlop = false
                                        zoomAccum = 1f
                                        panAccum = Offset.Zero
                                    }
                                }
                            } while (!canceled && event.changes.any { it.pressed })

                            if (didTransform) {
                                val (settledScale, settledOffset) = settleCompositionTransformOnGestureEnd(
                                    scale = gestureScale,
                                    offset = gestureOffset,
                                )
                                stageScale = settledScale
                                stageOffset = settledOffset
                            }
                        }
                    },
            ) {
                AnimatedContent(
                    targetState = resolved,
                    transitionSpec = {
                        fadeIn(animationSpec = tween(220)) togetherWith fadeOut(animationSpec = tween(160))
                    },
                    label = "composition-step-stage",
                ) { step ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .graphicsLayer(
                                scaleX = stageScale,
                                scaleY = stageScale,
                                translationX = stageOffset.x,
                                translationY = stageOffset.y,
                            ),
                    ) {
                        CompositionGroupsStage(
                            groups = step.groups,
                            connectorRequests = connectorRequests,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(10.dp),
                        )
                    }
                }

                if (stageScale != 1f || stageOffset != Offset.Zero) {
                    CanvasZoomControls(
                        onZoomOut = { stageScale = (stageScale * 0.85f).coerceIn(0.6f, 2.5f) },
                        onReset = {
                            stageScale = 1f
                            stageOffset = Offset.Zero
                        },
                        onZoomIn = { stageScale = (stageScale * 1.2f).coerceIn(0.6f, 2.5f) },
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .padding(6.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun CompositionGroupsStage(
    groups: List<ResolvedCompositionGroup>,
    connectorRequests: List<ConnectorRequest>,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    var stageCoords by remember { mutableStateOf<LayoutCoordinates?>(null) }
    var stageWidthPx by remember { mutableFloatStateOf(0f) }
    var stageHeightPx by remember { mutableFloatStateOf(0f) }
    val cardBoxes = remember(groups) { mutableStateMapOf<String, CanvasBox>() }
    val obstacleBoxes = remember(groups) { mutableStateMapOf<String, CanvasBox>() }

    val minConnectorPx = with(density) { 300.dp.toPx() }
    val connectorLayout = remember(
        stageWidthPx,
        stageHeightPx,
        cardBoxes.toMap(),
        obstacleBoxes.toMap(),
        connectorRequests,
        minConnectorPx,
    ) {
        routeConnectors(
            width = stageWidthPx,
            height = stageHeightPx,
            cards = cardBoxes.toMap(),
            obstacles = obstacleBoxes.values.toList(),
            requests = connectorRequests,
            minConnectorWidth = minConnectorPx,
        )
    }
    val connectorColor = MaterialTheme.colorScheme.onSurfaceVariant
    val connectorAlpha by animateFloatAsState(
        targetValue = if (connectorLayout.connectors.isNotEmpty()) 1f else 0f,
        animationSpec = tween(180),
        label = "connector-alpha",
    )

    fun recordRelativeBox(childCoords: LayoutCoordinates): CanvasBox? {
        val parent = stageCoords ?: return null
        if (!parent.isAttached || !childCoords.isAttached) return null
        val pos = parent.localPositionOf(childCoords, Offset.Zero)
        return CanvasBox(
            x = pos.x,
            y = pos.y,
            width = childCoords.size.width.toFloat(),
            height = childCoords.size.height.toFloat(),
        )
    }

    BoxWithConstraints(
        modifier = modifier.onGloballyPositioned { coords ->
            stageCoords = coords
            stageWidthPx = coords.size.width.toFloat()
            stageHeightPx = coords.size.height.toFloat()
        },
    ) {
        val columns = if (maxWidth >= 320.dp && groups.size >= 2) 2 else 1
        val rows = groups.chunked(columns)

        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            for (rowGroups in rows) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    for (group in rowGroups) {
                        CompositionGroupColumn(
                            group = group,
                            onHeadingPositioned = { coords ->
                                recordRelativeBox(coords)?.let { obstacleBoxes[group.id] = it }
                            },
                            onEntityPositioned = { entityId, coords ->
                                recordRelativeBox(coords)?.let { cardBoxes[entityId] = it }
                            },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (rowGroups.size < columns) {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }

        if (connectorLayout.connectors.isNotEmpty()) {
            Canvas(
                modifier = Modifier
                    .matchParentSize()
                    .graphicsLayer(alpha = connectorAlpha),
            ) {
                for (connector in connectorLayout.connectors) {
                    if (connector.linePoints.size >= 2) {
                        val path = Path().apply {
                            moveTo(connector.linePoints.first().x, connector.linePoints.first().y)
                            for (i in 1 until connector.linePoints.size) {
                                lineTo(connector.linePoints[i].x, connector.linePoints[i].y)
                            }
                        }
                        drawPath(
                            path = path,
                            color = connectorColor,
                            style = Stroke(
                                width = 2.dp.toPx(),
                                cap = StrokeCap.Round,
                                join = StrokeJoin.Round,
                            ),
                        )
                    }
                    if (connector.arrow.size == 3) {
                        val arrowPath = Path().apply {
                            moveTo(connector.arrow[0].x, connector.arrow[0].y)
                            lineTo(connector.arrow[1].x, connector.arrow[1].y)
                            lineTo(connector.arrow[2].x, connector.arrow[2].y)
                            close()
                        }
                        drawPath(path = arrowPath, color = connectorColor)
                    }
                }
            }
        }
    }
}

@Composable
private fun CompositionGroupColumn(
    group: ResolvedCompositionGroup,
    onHeadingPositioned: (LayoutCoordinates) -> Unit,
    onEntityPositioned: (String, LayoutCoordinates) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .onGloballyPositioned(onHeadingPositioned),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                MarkdownText(
                    markdown = group.label,
                    textStyle = MaterialTheme.typography.titleSmall,
                    textColor = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                )
                if (group.ordered) {
                    Text(
                        text = "first at top",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (group.entities.isEmpty()) {
                Text(
                    text = "(empty)",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                for (entity in group.entities) {
                    CompositionEntityCard(
                        entity = entity,
                        modifier = Modifier
                            .fillMaxWidth()
                            .onGloballyPositioned { coords ->
                                // Ensure valid bounds before recording
                                if (coords.boundsInParent().width > 0f) {
                                    onEntityPositioned(entity.id, coords)
                                }
                            },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CompositionEntityCard(
    entity: ResolvedCompositionEntity,
    modifier: Modifier = Modifier,
) {
    val toneStyle = toneStyleFor(entity.tone)
    val containerColor = toneStyle?.container ?: MaterialTheme.colorScheme.surface
    val borderColor = toneStyle?.border ?: MaterialTheme.colorScheme.outlineVariant
    val borderWidth = if (entity.tone == "active") 2.dp else 1.dp

    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.small,
        color = containerColor,
        border = BorderStroke(borderWidth, borderColor),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            MarkdownText(
                markdown = entity.label,
                textStyle = MaterialTheme.typography.labelLarge.copy(
                    fontWeight = if (entity.tone == "active") FontWeight.SemiBold else FontWeight.Medium,
                ),
                textColor = toneStyle?.content ?: MaterialTheme.colorScheme.onSurface,
            )

            if (entity.properties.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    for (prop in entity.properties) {
                        Text(
                            text = "${prop.name}: ${formatCompositionPropertyValue(prop)}",
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            for (block in entity.body) {
                when (block.type) {
                    "text" -> block.text?.takeIf { it.isNotBlank() }?.let { text ->
                        MarkdownText(
                            markdown = text,
                            textStyle = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    "code" -> block.code?.let { code ->
                        ArtifactCodePane(
                            code = TraceCode(language = block.language.orEmpty(), source = code),
                            activeLines = emptySet(),
                        )
                    }
                    "math" -> block.source?.takeIf { it.isNotBlank() }?.let { source ->
                        MarkdownText(
                            markdown = "$$\n$source\n$$",
                            textStyle = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }

            if (!entity.callout.isNullOrBlank()) {
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = MaterialTheme.colorScheme.secondaryContainer,
                ) {
                    MarkdownText(
                        markdown = entity.callout,
                        textStyle = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
                    )
                }
            }

            if (entity.references.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (ref in entity.references) {
                        Surface(
                            shape = MaterialTheme.shapes.extraSmall,
                            color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        ) {
                            val chipLabel = if (!ref.label.isNullOrBlank()) {
                                "${ref.label} \u2192 ${ref.toLabel}"
                            } else {
                                "\u2192 ${ref.toLabel}"
                            }
                            MarkdownText(
                                markdown = chipLabel,
                                textStyle = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Returns true when the composition stage should intercept pointer gestures (two-finger pinch/pan
 * at any scale, or one-finger pan when already zoomed/translated). Returns false for single-finger
 * gestures at default 1× scale so parent chat/lesson vertical scrolling is never trapped.
 */
internal fun shouldConsumeCompositionStageGesture(
    pointerCount: Int,
    currentScale: Float,
    currentOffset: Offset,
): Boolean = pointerCount >= 2 || kotlin.math.abs(currentScale - 1f) > 0.01f || currentOffset != Offset.Zero

/**
 * Applies a single incremental pinch/pan delta without mid-gesture snapping so gradual pinches
 * (e.g. consecutive 1.01× events on high-refresh-rate screens) accumulate smoothly.
 */
internal fun applyCompositionTransformStep(
    scale: Float,
    offset: Offset,
    zoomChange: Float,
    panChange: Offset,
): Pair<Float, Offset> {
    val nextScale = (scale * zoomChange).coerceIn(0.6f, 2.5f)
    val nextOffset = offset + panChange
    return nextScale to nextOffset
}

/**
 * Snaps back to resting 1× / zero-offset only after the user finishes a gesture near default scale,
 * restoring normal single-finger vertical scroll passthrough.
 */
internal fun settleCompositionTransformOnGestureEnd(
    scale: Float,
    offset: Offset,
): Pair<Float, Offset> =
    if (kotlin.math.abs(scale - 1f) <= 0.02f) {
        1f to Offset.Zero
    } else {
        scale to offset
    }
