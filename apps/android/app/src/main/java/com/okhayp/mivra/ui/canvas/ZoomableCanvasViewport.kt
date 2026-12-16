package com.okhayp.mivra.ui.canvas

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CenterFocusWeak
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.min

/**
 * Converts a logical world-space font size (in the same coordinate units as layout boxes) into a
 * [TextUnit] that measures to [worldPx] pixels in `TextMeasurer` regardless of display density,
 * so Canvas geometry and text share one unified coordinate system before `withCanvasTransform`
 * scales them together to physical screen pixels.
 */
fun worldPxToSp(worldPx: Float, density: Float, fontScale: Float): TextUnit {
    val safeScale = (density * fontScale).coerceAtLeast(0.01f)
    return (worldPx / safeScale).sp
}

fun Density.worldSp(worldPx: Float): TextUnit = worldPxToSp(worldPx, density, fontScale)

/**
 * Shared pinch-zoom and pan transform state for native Compose Canvas diagrams (ADR-020, issue #205).
 */
@Stable
class CanvasTransformState(
    val minScale: Float = 0.25f,
    val maxScale: Float = 4f,
    val fitMaxScale: Float = 1.6f,
    val alignTop: Boolean = false,
) {
    var scale by mutableFloatStateOf(1f)
        private set
    var offset by mutableStateOf(Offset.Zero)
        private set
    var viewportSize by mutableStateOf(IntSize.Zero)
        private set

    private var hasInitializedFit = false

    fun updateViewport(size: IntSize, contentWidth: Float, contentHeight: Float) {
        viewportSize = size
        if (!hasInitializedFit && size.width > 0 && size.height > 0 && contentWidth > 0f && contentHeight > 0f) {
            fitToViewport(contentWidth, contentHeight)
            hasInitializedFit = true
        }
    }

    fun fitToViewport(contentWidth: Float, contentHeight: Float) {
        val vw = viewportSize.width.toFloat()
        val vh = viewportSize.height.toFloat()
        if (vw <= 0f || vh <= 0f || contentWidth <= 0f || contentHeight <= 0f) {
            scale = 1f
            offset = Offset.Zero
            return
        }
        val padding = 16f
        val availW = (vw - padding * 2f).coerceAtLeast(1f)
        val availH = (vh - padding * 2f).coerceAtLeast(1f)
        val fit = min(availW / contentWidth, availH / contentHeight).coerceIn(minScale, fitMaxScale)
        scale = fit
        val x = (vw - contentWidth * fit) / 2f
        val y = if (alignTop) {
            padding
        } else {
            (vh - contentHeight * fit) / 2f
        }
        offset = Offset(x, y)
    }

    fun applyGesture(centroid: Offset, pan: Offset, zoom: Float) {
        val oldScale = scale
        val newScale = (oldScale * zoom).coerceIn(minScale, maxScale)
        val factor = newScale / oldScale
        val newOffset = Offset(
            x = centroid.x - (centroid.x - offset.x) * factor + pan.x,
            y = centroid.y - (centroid.y - offset.y) * factor + pan.y,
        )
        scale = newScale
        offset = newOffset
    }

    fun zoomBy(factor: Float) {
        val center = Offset(viewportSize.width / 2f, viewportSize.height / 2f)
        applyGesture(centroid = center, pan = Offset.Zero, zoom = factor)
    }

    fun screenToWorld(screenPoint: Offset): CanvasPoint = CanvasPoint(
        x = (screenPoint.x - offset.x) / scale,
        y = (screenPoint.y - offset.y) / scale,
    )
}

fun DrawScope.withCanvasTransform(state: CanvasTransformState, block: DrawScope.() -> Unit) {
    withTransform(
        transformBlock = {
            translate(left = state.offset.x, top = state.offset.y)
            scale(scaleX = state.scale, scaleY = state.scale, pivot = Offset.Zero)
        },
        drawBlock = block,
    )
}

@Composable
fun ZoomableCanvasViewport(
    contentWidth: Float,
    contentHeight: Float,
    modifier: Modifier = Modifier,
    resetKey: Any? = null,
    minScale: Float = 0.25f,
    maxScale: Float = 4f,
    fitMaxScale: Float = 1.6f,
    alignTop: Boolean = false,
    backgroundColor: Color = MaterialTheme.colorScheme.surface,
    onTapWorld: ((CanvasPoint) -> Unit)? = null,
    content: @Composable (CanvasTransformState) -> Unit,
) {
    val transformState = remember(resetKey, minScale, maxScale, fitMaxScale, alignTop) {
        CanvasTransformState(
            minScale = minScale,
            maxScale = maxScale,
            fitMaxScale = fitMaxScale,
            alignTop = alignTop,
        )
    }

    LaunchedEffect(contentWidth, contentHeight, transformState.viewportSize) {
        if (transformState.viewportSize.width > 0 && transformState.viewportSize.height > 0) {
            transformState.fitToViewport(contentWidth, contentHeight)
        }
    }

    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.medium,
        color = backgroundColor,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clip(MaterialTheme.shapes.medium)
                .onSizeChanged { size ->
                    transformState.updateViewport(size, contentWidth, contentHeight)
                }
                .pointerInput(transformState) {
                    detectTransformGestures { centroid, pan, zoom, _ ->
                        transformState.applyGesture(centroid, pan, zoom)
                    }
                }
                .then(
                    if (onTapWorld != null) {
                        Modifier.pointerInput(transformState, onTapWorld) {
                            detectTapGestures { tapOffset ->
                                onTapWorld(transformState.screenToWorld(tapOffset))
                            }
                        }
                    } else {
                        Modifier
                    },
                ),
        ) {
            content(transformState)

            CanvasZoomControls(
                onZoomOut = { transformState.zoomBy(0.8f) },
                onReset = { transformState.fitToViewport(contentWidth, contentHeight) },
                onZoomIn = { transformState.zoomBy(1.25f) },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(8.dp),
            )
        }
    }
}

@Composable
fun CanvasZoomControls(
    onZoomOut: () -> Unit,
    onReset: () -> Unit,
    onZoomIn: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.92f),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(0.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(
                onClick = onZoomOut,
                modifier = Modifier.size(34.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.Remove,
                    contentDescription = "Zoom out",
                    modifier = Modifier.size(16.dp),
                )
            }
            IconButton(
                onClick = onReset,
                modifier = Modifier.size(34.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.CenterFocusWeak,
                    contentDescription = "Reset zoom",
                    modifier = Modifier.size(16.dp),
                )
            }
            IconButton(
                onClick = onZoomIn,
                modifier = Modifier.size(34.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.Add,
                    contentDescription = "Zoom in",
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}
