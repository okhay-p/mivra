package com.okhayp.mivra.ui.markdown

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.ceil
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import ru.noties.jlatexmath.JLatexMathAndroid
import ru.noties.jlatexmath.JLatexMathDrawable

sealed interface LatexRenderResult {
    data class Success(
        val bitmap: ImageBitmap,
        val widthPx: Int,
        val heightPx: Int,
    ) : LatexRenderResult

    data class Fallback(val rawTex: String) : LatexRenderResult
}

private data class LatexCacheKey(
    val tex: String,
    val displayMode: Boolean,
    val textSizePxBucket: Int,
    val colorArgb: Int,
)

/**
 * Native offline LaTeX math renderer backed by JLaTeXMath (ADR-020, no WebView).
 *
 * Caches rendered [ImageBitmap]s in an LRU cache so streaming deltas don't re-rasterize unchanged formulas,
 * and falls back cleanly to [LatexRenderResult.Fallback] when an unsupported macro fails to parse.
 */
object LatexBitmapRenderer {
    private const val CACHE_SIZE = 256
    private const val MAX_BITMAP_WIDTH_PX = 4096
    private const val MAX_BITMAP_HEIGHT_PX = 2048

    private val initialized = AtomicBoolean(false)
    private val cache = LruCache<LatexCacheKey, LatexRenderResult>(CACHE_SIZE)

    fun ensureInitialized(context: Context) {
        if (initialized.compareAndSet(false, true)) {
            JLatexMathAndroid.init(context.applicationContext)
        }
    }

    fun render(
        context: Context,
        tex: String,
        textSizePx: Float,
        colorArgb: Int,
        displayMode: Boolean,
    ): LatexRenderResult {
        val trimmed = tex.trim()
        if (trimmed.isEmpty()) return LatexRenderResult.Fallback(tex)

        ensureInitialized(context)

        val effectiveTex = if (displayMode) "\\displaystyle $trimmed" else trimmed
        val sizeBucket = textSizePx.roundToInt().coerceAtLeast(12)
        val key = LatexCacheKey(
            tex = effectiveTex,
            displayMode = displayMode,
            textSizePxBucket = sizeBucket,
            colorArgb = colorArgb,
        )
        cache.get(key)?.let { return it }

        val result = renderUncached(
            rawTex = trimmed,
            effectiveTex = effectiveTex,
            textSizePx = sizeBucket.toFloat(),
            colorArgb = colorArgb,
            displayMode = displayMode,
        )
        cache.put(key, result)
        return result
    }

    private fun renderUncached(
        rawTex: String,
        effectiveTex: String,
        textSizePx: Float,
        colorArgb: Int,
        displayMode: Boolean,
    ): LatexRenderResult {
        return try {
            val paddingPx = if (displayMode) (textSizePx * 0.2f).roundToInt() else 2
            val drawable = JLatexMathDrawable.builder(effectiveTex)
                .textSize(textSizePx)
                .color(colorArgb)
                .padding(paddingPx)
                .align(if (displayMode) JLatexMathDrawable.ALIGN_CENTER else JLatexMathDrawable.ALIGN_LEFT)
                .build()

            val intrinsicWidth = drawable.intrinsicWidth
            val intrinsicHeight = drawable.intrinsicHeight
            if (intrinsicWidth <= 0 || intrinsicHeight <= 0) {
                return LatexRenderResult.Fallback(rawTex)
            }

            val scale = minOf(
                1f,
                MAX_BITMAP_WIDTH_PX.toFloat() / intrinsicWidth.toFloat(),
                MAX_BITMAP_HEIGHT_PX.toFloat() / intrinsicHeight.toFloat(),
            )
            val width = ceil(intrinsicWidth * scale).toInt().coerceAtLeast(1)
            val height = ceil(intrinsicHeight * scale).toInt().coerceAtLeast(1)

            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            if (scale < 1f) {
                canvas.scale(scale, scale)
            }
            drawable.setBounds(0, 0, intrinsicWidth, intrinsicHeight)
            drawable.draw(canvas)

            LatexRenderResult.Success(
                bitmap = bitmap.asImageBitmap(),
                widthPx = width,
                heightPx = height,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            LatexRenderResult.Fallback(rawTex)
        }
    }
}
