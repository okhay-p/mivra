package com.okhayp.mivra.ui.share

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.CancellationSignal
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URI
import java.util.concurrent.ExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull

/** Matches `MAX_DOCUMENT_BYTES` (25 MB) in `@mivra/protocol`. */
const val MAX_SHARE_FILE_BYTES: Int = 25 * 1024 * 1024
const val SHARE_METADATA_TIMEOUT_MS: Long = 3_000L
const val SHARE_READ_TIMEOUT_MS: Long = 30_000L
private const val MAX_TITLE_CHARS: Int = 120
private const val MAX_SHARE_IO_THREADS: Int = 4

/**
 * Bounded daemon thread pool for untrusted share-provider I/O so a provider that stalls
 * inside `openAssetFileDescriptor` / `query` / `read` can never pin structured-concurrency
 * callers, block app shutdown, or accumulate unbounded worker threads across repeated retries.
 */
internal fun createShareIoExecutor(maxThreads: Int = MAX_SHARE_IO_THREADS): ExecutorService =
    ThreadPoolExecutor(
        0,
        maxThreads.coerceAtLeast(1),
        30L,
        TimeUnit.SECONDS,
        SynchronousQueue(),
        { runnable -> Thread(runnable, "mivra-share-io").apply { isDaemon = true } },
        ThreadPoolExecutor.AbortPolicy(),
    )

private val shareIoExecutor: ExecutorService = createShareIoExecutor()

sealed interface IncomingShare {
    data class TextShare(
        val suggestedTitle: String,
        val content: String,
        val rawText: String,
        val isLink: Boolean,
        val kind: String = "text",
    ) : IncomingShare

    data class FileShare(
        val uriString: String,
        val displayName: String,
        val mimeType: String,
    ) : IncomingShare
}

sealed interface BoundedReadResult {
    data class Success(val bytes: ByteArray) : BoundedReadResult
    data object TooLarge : BoundedReadResult
    data object TimedOut : BoundedReadResult
    data class Error(val message: String) : BoundedReadResult
}

private val URL_REGEX = Regex("^https?://\\S+$", RegexOption.IGNORE_CASE)

/**
 * Formats a shared link as Markdown with a heading so even short URLs (e.g. `https://a.co`)
 * carry meaningful context and satisfy the server's 20-non-whitespace-character minimum.
 */
fun formatLinkSourceContent(title: String, rawUrl: String): String {
    val cleanTitle = title.trim().ifEmpty { titleFromUrl(rawUrl) }
    val heading = if (cleanTitle.replace(Regex("\\s+"), "").length + rawUrl.length < 22) {
        "Shared link: $cleanTitle"
    } else {
        cleanTitle
    }
    return "# $heading\n\n$rawUrl"
}

/**
 * Pure Kotlin parser for shared text/links from Android's Share Sheet (`ACTION_SEND`).
 */
fun parseShareText(
    rawText: String?,
    rawSubject: String? = null,
    mimeType: String? = null,
): IncomingShare.TextShare? {
    val trimmedText = rawText?.trim().orEmpty()
    if (trimmedText.isEmpty()) return null

    val isLink = URL_REGEX.matches(trimmedText)
    val subject = rawSubject?.trim()?.takeIf { it.isNotEmpty() }
    val suggestedTitle = when {
        subject != null -> subject
        isLink -> titleFromUrl(trimmedText)
        else -> trimmedText.lineSequence().firstOrNull { it.isNotBlank() }?.trim() ?: "Shared note"
    }.take(MAX_TITLE_CHARS)

    val kind = when {
        mimeType?.equals("text/markdown", ignoreCase = true) == true -> "markdown"
        isLink -> "markdown"
        else -> "text"
    }
    val content = if (isLink) {
        formatLinkSourceContent(suggestedTitle, trimmedText)
    } else {
        trimmedText
    }

    return IncomingShare.TextShare(
        suggestedTitle = suggestedTitle,
        content = content,
        rawText = trimmedText,
        isLink = isLink,
        kind = kind,
    )
}

internal fun titleFromUrl(rawUrl: String): String {
    return try {
        val uri = URI(rawUrl)
        val host = uri.host?.removePrefix("www.").orEmpty()
        val path = uri.path?.trim('/').orEmpty()
        when {
            host.isNotEmpty() && path.isNotEmpty() -> "$host/$path"
            host.isNotEmpty() -> host
            else -> "Shared link"
        }
    } catch (_: Exception) {
        "Shared link"
    }
}

/**
 * Validates that a shared file URI uses the `content` scheme (rejecting `file://` or arbitrary
 * schemes from untrusted callers, ADR-010).
 */
fun isAllowedShareUriScheme(scheme: String?): Boolean =
    scheme?.equals("content", ignoreCase = true) == true

/**
 * Extracts an [IncomingShare] synchronously from an [Intent] without touching [ContentResolver]
 * on the main thread (preventing ANRs from stalled/hostile share providers).
 * Uses `getCharSequenceExtra` so styled text selections from sharing apps are accepted cleanly.
 */
fun extractIncomingShare(intent: Intent?): IncomingShare? {
    if (intent?.action != Intent.ACTION_SEND) return null
    val mimeType = intent.type.orEmpty()

    val streamUri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
    if (streamUri != null) {
        if (!isAllowedShareUriScheme(streamUri.scheme)) return null
        if (mimeType.startsWith("application/pdf", ignoreCase = true) || mimeType.isBlank() || mimeType == "*/*") {
            val fallbackName = streamUri.lastPathSegment
                ?.substringAfterLast('/')
                ?.takeIf { it.isNotBlank() }
                ?: "shared.pdf"
            return IncomingShare.FileShare(
                uriString = streamUri.toString(),
                displayName = fallbackName,
                mimeType = mimeType.ifBlank { "application/pdf" },
            )
        }
    }

    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
    return parseShareText(rawText = text, rawSubject = subject, mimeType = mimeType)
}

/**
 * Resolves a content URI's display name off the main thread with a strict [timeoutMs].
 * The caller's wait is decoupled from the provider thread via [CompletableDeferred], so even
 * a hostile provider that ignores [CancellationSignal] cannot hang the caller past [timeoutMs].
 */
suspend fun resolveDisplayNameCancellable(
    contentResolver: ContentResolver,
    uri: Uri,
    timeoutMs: Long = SHARE_METADATA_TIMEOUT_MS,
    executor: ExecutorService = shareIoExecutor,
): String? {
    val signal = CancellationSignal()
    val deferred = CompletableDeferred<String?>()
    val future = try {
        executor.submit {
            val name = try {
                contentResolver.query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME),
                    null,
                    null,
                    null,
                    signal,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) cursor.getString(idx)?.takeIf { it.isNotBlank() } else null
                    } else {
                        null
                    }
                }
            } catch (_: Exception) {
                null
            }
            deferred.complete(name)
        }
    } catch (_: RejectedExecutionException) {
        return null
    }
    return try {
        withTimeoutOrNull(timeoutMs) { deferred.await() }
    } finally {
        if (!deferred.isCompleted) {
            signal.cancel()
            future.cancel(true)
        }
    }
}

/**
 * Pure stream reader enforcing both [maxBytes] and a non-blocking [timeoutMs] / cancellation bound.
 * Decoupled from `coroutineScope` via [CompletableDeferred] so a provider stalling inside
 * [openStream] (before any stream is returned) still times out promptly instead of hanging.
 */
suspend fun readStreamBytesBounded(
    openStream: () -> InputStream?,
    maxBytes: Int = MAX_SHARE_FILE_BYTES,
    timeoutMs: Long = SHARE_READ_TIMEOUT_MS,
    onCancel: () -> Unit = {},
    executor: ExecutorService = shareIoExecutor,
): BoundedReadResult {
    val streamRef = AtomicReference<InputStream?>(null)
    val deferred = CompletableDeferred<BoundedReadResult>()
    val future = try {
        executor.submit {
            val result = try {
                val stream = openStream()
                if (stream == null) {
                    BoundedReadResult.Error("Could not open the shared file.")
                } else {
                    streamRef.set(stream)
                    stream.use { input ->
                        val out = ByteArrayOutputStream()
                        val buf = ByteArray(16 * 1024)
                        var total = 0
                        while (!Thread.currentThread().isInterrupted && !deferred.isCompleted) {
                            val read = input.read(buf)
                            if (read == -1) break
                            total += read
                            if (total > maxBytes) {
                                return@use BoundedReadResult.TooLarge
                            }
                            out.write(buf, 0, read)
                        }
                        when {
                            Thread.currentThread().isInterrupted || deferred.isCompleted ->
                                BoundedReadResult.Error("Upload cancelled.")
                            total == 0 ->
                                BoundedReadResult.Error("The shared file is empty.")
                            else ->
                                BoundedReadResult.Success(out.toByteArray())
                        }
                    }
                }
            } catch (e: Exception) {
                if (Thread.currentThread().isInterrupted || deferred.isCompleted) {
                    BoundedReadResult.Error("Upload cancelled.")
                } else {
                    BoundedReadResult.Error(e.message?.takeIf { it.isNotBlank() } ?: "Could not read the shared file.")
                }
            } finally {
                streamRef.set(null)
            }
            deferred.complete(result)
        }
    } catch (_: RejectedExecutionException) {
        return BoundedReadResult.Error("Too many shared files are being processed. Try again.")
    }

    fun abortProviderIo() {
        try {
            onCancel()
        } catch (_: Exception) {
        }
        try {
            streamRef.getAndSet(null)?.close()
        } catch (_: Exception) {
        }
        future.cancel(true)
    }

    return try {
        withTimeout(timeoutMs) { deferred.await() }
    } catch (_: TimeoutCancellationException) {
        deferred.complete(BoundedReadResult.TimedOut)
        abortProviderIo()
        BoundedReadResult.TimedOut
    } catch (ce: CancellationException) {
        deferred.cancel(ce)
        abortProviderIo()
        throw ce
    }
}

suspend fun readUriBytesBounded(
    contentResolver: ContentResolver,
    uri: Uri,
    maxBytes: Int = MAX_SHARE_FILE_BYTES,
    timeoutMs: Long = SHARE_READ_TIMEOUT_MS,
): BoundedReadResult {
    if (!isAllowedShareUriScheme(uri.scheme)) {
        return BoundedReadResult.Error("Unsupported shared file URI.")
    }
    val signal = CancellationSignal()
    return readStreamBytesBounded(
        openStream = {
            // Prefer cancellable openAssetFileDescriptor so CancellationSignal can interrupt a stalled open.
            contentResolver.openAssetFileDescriptor(uri, "r", signal)?.createInputStream()
                ?: contentResolver.openInputStream(uri)
        },
        maxBytes = maxBytes,
        timeoutMs = timeoutMs,
        onCancel = { signal.cancel() },
    )
}
