package com.okhayp.mivra.ui.share

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import java.io.ByteArrayOutputStream
import java.net.URI

/** Matches `MAX_DOCUMENT_BYTES` (25 MB) in `@mivra/protocol`. */
const val MAX_SHARE_FILE_BYTES: Int = 25 * 1024 * 1024
private const val MAX_TITLE_CHARS: Int = 120

sealed interface IncomingShare {
    data class TextShare(
        val suggestedTitle: String,
        val content: String,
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
    data class Error(val message: String) : BoundedReadResult
}

private val URL_REGEX = Regex("^https?://\\S+$", RegexOption.IGNORE_CASE)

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
    val content = if (isLink && subject != null) {
        "# $subject\n\n$trimmedText"
    } else {
        trimmedText
    }

    return IncomingShare.TextShare(
        suggestedTitle = suggestedTitle,
        content = content,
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

fun extractIncomingShare(intent: Intent?, contentResolver: ContentResolver): IncomingShare? {
    if (intent?.action != Intent.ACTION_SEND) return null
    val mimeType = intent.type.orEmpty()

    val streamUri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
    if (streamUri != null && (mimeType.startsWith("application/pdf", ignoreCase = true) || mimeType.isBlank() || mimeType == "*/*")) {
        val displayName = resolveDisplayName(contentResolver, streamUri) ?: "shared.pdf"
        val effectiveMime = mimeType.ifBlank { contentResolver.getType(streamUri) ?: "application/pdf" }
        return IncomingShare.FileShare(
            uriString = streamUri.toString(),
            displayName = displayName,
            mimeType = effectiveMime,
        )
    }

    val text = intent.getStringExtra(Intent.EXTRA_TEXT)
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
    return parseShareText(rawText = text, rawSubject = subject, mimeType = mimeType)
}

private fun resolveDisplayName(contentResolver: ContentResolver, uri: Uri): String? {
    return try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) cursor.getString(idx)?.takeIf { it.isNotBlank() } else null
            } else {
                null
            }
        }
    } catch (_: Exception) {
        uri.lastPathSegment?.takeIf { it.isNotBlank() }
    }
}

/**
 * Reads up to [maxBytes] from a shared content [Uri] without buffering unbounded files into memory.
 */
fun readUriBytesBounded(
    contentResolver: ContentResolver,
    uri: Uri,
    maxBytes: Int = MAX_SHARE_FILE_BYTES,
): BoundedReadResult {
    return try {
        val input = contentResolver.openInputStream(uri)
            ?: return BoundedReadResult.Error("Could not open the shared file.")
        input.use { stream ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                val read = stream.read(buf)
                if (read == -1) break
                total += read
                if (total > maxBytes) {
                    return BoundedReadResult.TooLarge
                }
                out.write(buf, 0, read)
            }
            if (total == 0) {
                BoundedReadResult.Error("The shared file is empty.")
            } else {
                BoundedReadResult.Success(out.toByteArray())
            }
        }
    } catch (e: Exception) {
        BoundedReadResult.Error(e.message?.takeIf { it.isNotBlank() } ?: "Could not read the shared file.")
    }
}
