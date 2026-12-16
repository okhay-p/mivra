package com.okhayp.mivra.ui.share

import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SourceView
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Material 3 dialog presented when Android's Share Sheet sends a PDF, text, or link to Mivra Sources
 * (ADR-018, ADR-020, issue #205).
 */
@Composable
fun ShareToSourcesDialog(
    share: IncomingShare,
    connection: ServerConnection?,
    apiClient: MivraLearningClient,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val semantics = LocalMivraSemanticColors.current

    var title by remember(share) {
        mutableStateOf(
            when (share) {
                is IncomingShare.TextShare -> share.suggestedTitle
                is IncomingShare.FileShare -> share.displayName
            },
        )
    }
    var isUploading by remember(share) { mutableStateOf(false) }
    var savedSource by remember(share) { mutableStateOf<SourceView?>(null) }
    var errorMessage by remember(share) { mutableStateOf<String?>(null) }

    val icon = when (share) {
        is IncomingShare.FileShare -> Icons.Outlined.PictureAsPdf
        is IncomingShare.TextShare -> if (share.isLink) Icons.Outlined.Link else Icons.Outlined.Description
    }

    AlertDialog(
        onDismissRequest = { if (!isUploading) onDismiss() },
        icon = {
            Icon(
                imageVector = if (savedSource != null) Icons.Outlined.CheckCircle else icon,
                contentDescription = null,
                tint = if (savedSource != null) semantics.success else MaterialTheme.colorScheme.primary,
            )
        },
        title = {
            Text(
                text = if (savedSource != null) {
                    "Saved to Sources"
                } else {
                    "Send to Mivra Sources"
                },
            )
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when {
                    savedSource != null -> {
                        val saved = savedSource!!
                        Text(
                            text = "\"${saved.filename}\" is now in your Mivra Source Library and ready to attach to any course or chat.",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    connection == null -> {
                        Text(
                            text = "Pair Mivra with your server first, then share again to save this item to your Source Library.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    else -> {
                        when (share) {
                            is IncomingShare.TextShare -> {
                                OutlinedTextField(
                                    value = title,
                                    onValueChange = { title = it },
                                    label = { Text("Source title") },
                                    singleLine = true,
                                    enabled = !isUploading,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Surface(
                                    shape = MaterialTheme.shapes.small,
                                    color = MaterialTheme.colorScheme.surfaceContainerHighest,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(
                                        text = share.content,
                                        style = MaterialTheme.typography.bodySmall,
                                        maxLines = 5,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.padding(10.dp),
                                    )
                                }
                            }
                            is IncomingShare.FileShare -> {
                                Surface(
                                    shape = MaterialTheme.shapes.small,
                                    color = MaterialTheme.colorScheme.surfaceContainerHighest,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Icon(
                                            imageVector = Icons.Outlined.PictureAsPdf,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.primary,
                                        )
                                        Spacer(modifier = Modifier.width(10.dp))
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = share.displayName,
                                                style = MaterialTheme.typography.titleSmall,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = "Server extracts text locally (up to 25 MB).",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        if (errorMessage != null) {
                            Text(
                                text = errorMessage!!,
                                style = MaterialTheme.typography.bodySmall,
                                color = semantics.destructive,
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            when {
                savedSource != null || connection == null -> {
                    Button(onClick = onDismiss) {
                        Text("Done")
                    }
                }
                else -> {
                    Button(
                        enabled = !isUploading,
                        onClick = {
                            isUploading = true
                            errorMessage = null
                            scope.launch {
                                val result = when (share) {
                                    is IncomingShare.TextShare -> {
                                        apiClient.createTextSource(
                                            connection = connection,
                                            title = title.trim().ifEmpty { null },
                                            content = share.content,
                                            kind = share.kind,
                                        )
                                    }
                                    is IncomingShare.FileShare -> {
                                        val readResult = withContext(Dispatchers.IO) {
                                            readUriBytesBounded(
                                                contentResolver = context.contentResolver,
                                                uri = Uri.parse(share.uriString),
                                            )
                                        }
                                        when (readResult) {
                                            is BoundedReadResult.Success -> apiClient.uploadSourceFile(
                                                connection = connection,
                                                filename = share.displayName,
                                                mimeType = share.mimeType,
                                                bytes = readResult.bytes,
                                            )
                                            BoundedReadResult.TooLarge -> ApiResult.Failure(
                                                "This file is over the 25 MB limit.",
                                            )
                                            is BoundedReadResult.Error -> ApiResult.Failure(readResult.message)
                                        }
                                    }
                                }
                                isUploading = false
                                when (result) {
                                    is ApiResult.Success -> savedSource = result.data
                                    is ApiResult.Failure -> errorMessage = result.message
                                }
                            }
                        },
                    ) {
                        if (isUploading) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text("Saving…")
                        } else {
                            Text("Save to Sources")
                        }
                    }
                }
            }
        },
        dismissButton = {
            if (savedSource == null && connection != null) {
                TextButton(
                    onClick = onDismiss,
                    enabled = !isUploading,
                ) {
                    Text("Cancel")
                }
            }
        },
    )
}
