package com.okhayp.mivra.ui.canvas

import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.produceState
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import com.okhayp.mivra.ui.markdown.LatexBitmapRenderer
import com.okhayp.mivra.ui.markdown.LatexRenderResult
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native offline JLaTeXMath support for Compose Canvas diagram labels (`graph`, `set_diagram`,
 * ADR-020, issue #205). Splits inline `$...$` runs, rasterizes formulas asynchronously via
 * [LatexBitmapRenderer], and draws mixed text + formula labels centered within deterministic
 * world-space bounds without truncating formulas to raw TeX.
 */

sealed interface CanvasLabelSegment {
    data class Text(val value: String) : CanvasLabelSegment
    data class Math(val tex: String) : CanvasLabelSegment
}

data class CanvasMathKey(
    val tex: String,
    val colorArgb: Int,
)

/**
 * Splits a diagram label into alternating plain text and inline `$...$` math segments,
 * honoring escaped `\$` as a literal dollar sign.
 */
fun parseCanvasLabelSegments(raw: String): List<CanvasLabelSegment> {
    if (!raw.contains('$')) return listOf(CanvasLabelSegment.Text(raw))
    val out = mutableListOf<CanvasLabelSegment>()
    val textBuf = StringBuilder()
    var i = 0
    while (i < raw.length) {
        val ch = raw[i]
        if (ch == '\\' && i + 1 < raw.length && raw[i + 1] == '$') {
            textBuf.append('$')
            i += 2
            continue
        }
        if (ch == '$') {
            // Find matching unescaped closing '$'
            var j = i + 1
            while (j < raw.length) {
                if (raw[j] == '\\' && j + 1 < raw.length && raw[j + 1] == '$') {
                    j += 2
                    continue
                }
                if (raw[j] == '$') break
                j++
            }
            if (j < raw.length && j > i + 1) {
                val tex = raw.substring(i + 1, j).trim()
                if (tex.isNotEmpty()) {
                    if (textBuf.isNotEmpty()) {
                        out.add(CanvasLabelSegment.Text(textBuf.toString()))
                        textBuf.clear()
                    }
                    out.add(CanvasLabelSegment.Math(tex))
                    i = j + 1
                    continue
                }
            }
        }
        textBuf.append(ch)
        i++
    }
    if (textBuf.isNotEmpty()) {
        out.add(CanvasLabelSegment.Text(textBuf.toString()))
    }
    return if (out.isEmpty()) listOf(CanvasLabelSegment.Text(raw)) else out
}

fun extractUniqueMathExpressions(labels: Collection<String>): Set<String> {
    val result = LinkedHashSet<String>()
    for (label in labels) {
        if (!label.contains('$')) continue
        for (segment in parseCanvasLabelSegments(label)) {
            if (segment is CanvasLabelSegment.Math) {
                result.add(segment.tex)
            }
        }
    }
    return result
}

const val CANVAS_MATH_RASTER_SCALE = 2f

@Composable
fun rememberCanvasMathBitmaps(
    expressions: Set<String>,
    colors: List<Color>,
    worldFontPx: Float = 12f,
): State<Map<CanvasMathKey, LatexRenderResult>> {
    val context = LocalContext.current
    val colorArgbs = colors.map { it.toArgb() }.distinct()
    val rasterPx = (worldFontPx * CANVAS_MATH_RASTER_SCALE).coerceIn(14f, 64f)

    return produceState<Map<CanvasMathKey, LatexRenderResult>>(
        initialValue = emptyMap(),
        key1 = expressions,
        key2 = colorArgbs,
        key3 = rasterPx,
    ) {
        if (expressions.isEmpty() || colorArgbs.isEmpty()) {
            value = emptyMap()
            return@produceState
        }
        val rendered = LinkedHashMap<CanvasMathKey, LatexRenderResult>(expressions.size * colorArgbs.size)
        for (tex in expressions) {
            for (argb in colorArgbs) {
                rendered[CanvasMathKey(tex, argb)] = LatexBitmapRenderer.renderAsync(
                    context = context,
                    tex = tex,
                    textSizePx = rasterPx,
                    colorArgb = argb,
                    displayMode = false,
                )
            }
        }
        value = rendered
    }
}

private sealed interface MeasuredSegment {
    val width: Float
    val height: Float

    data class Text(val layout: TextLayoutResult) : MeasuredSegment {
        override val width: Float get() = layout.size.width.toFloat()
        override val height: Float get() = layout.size.height.toFloat()
    }

    data class Bitmap(
        val result: LatexRenderResult.Success,
        override val width: Float,
        override val height: Float,
    ) : MeasuredSegment
}

/**
 * Draws a single-line or compact diagram label centered at ([centerX], [centerY]) inside
 * ([maxWidth], [maxHeight]), rendering `$...$` segments natively via [bitmaps] when available
 * and falling back cleanly to plain monospace text.
 */
fun DrawScope.drawMathAwareLabel(
    text: String,
    centerX: Float,
    centerY: Float,
    maxWidth: Float,
    maxHeight: Float,
    textMeasurer: TextMeasurer,
    style: TextStyle,
    bitmaps: Map<CanvasMathKey, LatexRenderResult>,
    bgColor: Color? = null,
    bgPadX: Float = 3f,
    bgPadY: Float = 1.5f,
    maxLinesIfPlain: Int = 1,
    overflowFallbackText: String? = null,
) {
    val segments = parseCanvasLabelSegments(text)
    val hasMath = segments.any { it is CanvasLabelSegment.Math }

    fun drawPlainConstrained(plainText: String, maxLines: Int) {
        val measured = textMeasurer.measure(
            text = plainText,
            style = style,
            maxLines = maxLines.coerceAtLeast(1),
            overflow = TextOverflow.Ellipsis,
            constraints = Constraints(
                maxWidth = maxWidth.roundToInt().coerceAtLeast(16),
                maxHeight = maxHeight.roundToInt().coerceAtLeast(12),
            ),
        )
        if (bgColor != null) {
            val pillW = (measured.size.width + bgPadX * 2f).coerceAtMost(maxWidth + bgPadX * 2f)
            val pillH = (measured.size.height + bgPadY * 2f).coerceAtMost(maxHeight + bgPadY * 2f)
            drawRoundRect(
                color = bgColor,
                topLeft = Offset(centerX - pillW / 2f, centerY - pillH / 2f),
                size = Size(pillW, pillH),
                cornerRadius = CornerRadius(4f, 4f),
            )
        }
        drawText(
            textLayoutResult = measured,
            topLeft = Offset(
                x = centerX - measured.size.width / 2f,
                y = centerY - measured.size.height / 2f,
            ),
        )
    }

    if (!hasMath) {
        drawPlainConstrained(text, maxLinesIfPlain)
        return
    }

    val colorArgb = style.color.toArgb()
    val measuredSegments = segments.map { segment ->
        when (segment) {
            is CanvasLabelSegment.Text -> {
                val layout = textMeasurer.measure(
                    text = segment.value,
                    style = style,
                    maxLines = 1,
                    softWrap = false,
                )
                MeasuredSegment.Text(layout)
            }
            is CanvasLabelSegment.Math -> {
                val rendered = bitmaps[CanvasMathKey(segment.tex, colorArgb)]
                if (rendered is LatexRenderResult.Success) {
                    MeasuredSegment.Bitmap(
                        result = rendered,
                        width = rendered.widthPx / CANVAS_MATH_RASTER_SCALE,
                        height = rendered.heightPx / CANVAS_MATH_RASTER_SCALE,
                    )
                } else {
                    val fallbackLayout = textMeasurer.measure(
                        text = segment.tex,
                        style = style,
                        maxLines = 1,
                        softWrap = false,
                    )
                    MeasuredSegment.Text(fallbackLayout)
                }
            }
        }
    }

    val totalW = measuredSegments.sumOf { it.width.toDouble() }.toFloat().coerceAtLeast(1f)
    val totalH = measuredSegments.maxOfOrNull { it.height }?.coerceAtLeast(1f) ?: 1f
    val fitScale = computeMathFitScale(
        totalW = totalW,
        totalH = totalH,
        maxWidth = maxWidth,
        maxHeight = maxHeight,
        hasOverflowFallback = !overflowFallbackText.isNullOrBlank(),
    )
    if (fitScale == null && !overflowFallbackText.isNullOrBlank()) {
        drawPlainConstrained(overflowFallbackText, maxLines = 1)
        return
    }
    val resolvedScale = fitScale ?: MIN_READABLE_MATH_SCALE

    val drawnW = totalW * resolvedScale
    val drawnH = totalH * resolvedScale

    if (bgColor != null) {
        drawRoundRect(
            color = bgColor,
            topLeft = Offset(centerX - drawnW / 2f - bgPadX, centerY - drawnH / 2f - bgPadY),
            size = Size(drawnW + bgPadX * 2f, drawnH + bgPadY * 2f),
            cornerRadius = CornerRadius(4f, 4f),
        )
    }

    var cursorX = centerX - drawnW / 2f
    clipRect(
        left = centerX - maxWidth / 2f,
        top = centerY - maxHeight / 2f,
        right = centerX + maxWidth / 2f,
        bottom = centerY + maxHeight / 2f,
    ) {
        for (seg in measuredSegments) {
            val segW = seg.width * resolvedScale
            val segH = seg.height * resolvedScale
            when (seg) {
                is MeasuredSegment.Bitmap -> {
                    drawImage(
                        image = seg.result.bitmap,
                        dstOffset = IntOffset(
                            x = cursorX.roundToInt(),
                            y = (centerY - segH / 2f).roundToInt(),
                        ),
                        dstSize = IntSize(
                            width = max(1, segW.roundToInt()),
                            height = max(1, segH.roundToInt()),
                        ),
                    )
                }
                is MeasuredSegment.Text -> {
                    val scaledStyle = if (resolvedScale < 0.99f) {
                        style.copy(fontSize = style.fontSize * resolvedScale)
                    } else {
                        style
                    }
                    val layout = if (resolvedScale < 0.99f) {
                        textMeasurer.measure(
                            text = seg.layout.layoutInput.text,
                            style = scaledStyle,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            constraints = Constraints(maxWidth = max(12, segW.roundToInt())),
                        )
                    } else {
                        seg.layout
                    }
                    drawText(
                        textLayoutResult = layout,
                        topLeft = Offset(
                            x = cursorX,
                            y = centerY - layout.size.height / 2f,
                        ),
                    )
                }
            }
            cursorX += segW
        }
    }
}

internal const val MIN_READABLE_MATH_SCALE: Float = 0.35f

/**
 * Computes the uniform scale needed to fit a math-bearing label inside `[maxWidth] x [maxHeight]`.
 * Returns `null` when [hasOverflowFallback] is true and fitting would shrink below
 * [MIN_READABLE_MATH_SCALE], signalling the caller to render its compact marker fallback instead
 * of overflowing the slot.
 */
internal fun computeMathFitScale(
    totalW: Float,
    totalH: Float,
    maxWidth: Float,
    maxHeight: Float,
    hasOverflowFallback: Boolean,
): Float? {
    val rawScale = min(1f, min(maxWidth / totalW.coerceAtLeast(1f), maxHeight / totalH.coerceAtLeast(1f)))
    if (hasOverflowFallback && rawScale < MIN_READABLE_MATH_SCALE) {
        return null
    }
    return rawScale.coerceAtLeast(0.01f)
}
