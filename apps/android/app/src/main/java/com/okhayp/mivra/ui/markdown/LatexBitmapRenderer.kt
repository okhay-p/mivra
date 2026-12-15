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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import ru.noties.jlatexmath.JLatexMathAndroid
import ru.noties.jlatexmath.JLatexMathDrawable

sealed interface LatexRenderResult {
    data class Success(
        val bitmap: ImageBitmap,
        val widthPx: Int,
        val heightPx: Int,
        val byteCount: Int,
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
 * Budgets its LRU cache by bytes (16 MiB), bounds TeX input length and bitmap dimensions,
 * runs rasterization off the UI thread via [renderAsync], and falls back cleanly to
 * [LatexRenderResult.Fallback] when an unsupported macro fails to parse.
 */
object LatexBitmapRenderer {
    private const val MAX_CACHE_BYTES = 16 * 1024 * 1024
    private const val MAX_TEX_CHARS = 2048
    private const val MAX_BITMAP_WIDTH_PX = 2048
    private const val MAX_BITMAP_HEIGHT_PX = 1024

    private val initialized = AtomicBoolean(false)
    private val cache = object : LruCache<LatexCacheKey, LatexRenderResult>(MAX_CACHE_BYTES) {
        override fun sizeOf(key: LatexCacheKey, value: LatexRenderResult): Int = when (value) {
            is LatexRenderResult.Success -> value.byteCount.coerceAtLeast(1024)
            is LatexRenderResult.Fallback -> 256
        }
    }

    fun ensureInitialized(context: Context) {
        if (initialized.compareAndSet(false, true)) {
            JLatexMathAndroid.init(context.applicationContext)
        }
    }

    fun getCached(
        tex: String,
        textSizePx: Float,
        colorArgb: Int,
        displayMode: Boolean,
    ): LatexRenderResult? {
        val trimmed = tex.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_TEX_CHARS) {
            return LatexRenderResult.Fallback(tex)
        }
        return cache.get(cacheKey(trimmed, textSizePx, colorArgb, displayMode))
    }

    suspend fun renderAsync(
        context: Context,
        tex: String,
        textSizePx: Float,
        colorArgb: Int,
        displayMode: Boolean,
    ): LatexRenderResult {
        getCached(tex, textSizePx, colorArgb, displayMode)?.let { return it }
        return withContext(Dispatchers.Default) {
            render(context, tex, textSizePx, colorArgb, displayMode)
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
        if (trimmed.isEmpty() || trimmed.length > MAX_TEX_CHARS) {
            return LatexRenderResult.Fallback(tex)
        }

        ensureInitialized(context)

        val key = cacheKey(trimmed, textSizePx, colorArgb, displayMode)
        cache.get(key)?.let { return it }

        val result = renderUncached(
            rawTex = trimmed,
            effectiveTex = key.tex,
            textSizePx = key.textSizePxBucket.toFloat(),
            colorArgb = colorArgb,
            displayMode = displayMode,
        )
        cache.put(key, result)
        return result
    }

    private fun cacheKey(
        trimmedTex: String,
        textSizePx: Float,
        colorArgb: Int,
        displayMode: Boolean,
    ): LatexCacheKey {
        val effectiveTex = if (displayMode) "\\displaystyle $trimmedTex" else trimmedTex
        val sizeBucket = textSizePx.roundToInt().coerceIn(12, 160)
        return LatexCacheKey(
            tex = effectiveTex,
            displayMode = displayMode,
            textSizePxBucket = sizeBucket,
            colorArgb = colorArgb,
        )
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
                byteCount = bitmap.allocationByteCount,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            LatexRenderResult.Fallback(rawTex)
        }
    }
}
