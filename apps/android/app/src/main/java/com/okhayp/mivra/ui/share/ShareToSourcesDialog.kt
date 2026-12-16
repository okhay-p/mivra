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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

/**
 * Material 3 dialog presented when Android's Share Sheet sends a PDF, text, or link to Mivra Sources
 * (ADR-018, ADR-020, issue #205). Backed by [ShareTargetViewModel] so rotation never drops uploads
 * or replays consumed shares, and cancellation remains available during upload.
 */
@Composable
fun ShareToSourcesDialog(
    viewModel: ShareTargetViewModel,
    connection: ServerConnection?,
    isOffline: Boolean,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val share = state.share ?: return
    val context = LocalContext.current
    val semantics = LocalMivraSemanticColors.current

    val icon = when (share) {
        is IncomingShare.FileShare -> Icons.Outlined.PictureAsPdf
        is IncomingShare.TextShare -> if (share.isLink) Icons.Outlined.Link else Icons.Outlined.Description
    }

    AlertDialog(
        onDismissRequest = viewModel::cancelAndDismiss,
        icon = {
            Icon(
                imageVector = if (state.savedSource != null) Icons.Outlined.CheckCircle else icon,
                contentDescription = null,
                tint = if (state.savedSource != null) semantics.success else MaterialTheme.colorScheme.primary,
            )
        },
        title = {
            Text(
                text = if (state.savedSource != null) {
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
                    state.savedSource != null -> {
                        val saved = state.savedSource!!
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
                                    value = state.title,
                                    onValueChange = viewModel::onTitleChanged,
                                    label = { Text("Source title") },
                                    singleLine = true,
                                    enabled = !state.isUploading && !isOffline,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Surface(
                                    shape = MaterialTheme.shapes.small,
                                    color = MaterialTheme.colorScheme.surfaceContainerHighest,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(
                                        text = share.rawText,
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

                        if (isOffline) {
                            Text(
                                text = "Offline — reconnect to your Mivra server to save shared items.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }

                        state.errorMessage?.let { message ->
                            Text(
                                text = message,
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
                state.savedSource != null || connection == null -> {
                    Button(onClick = viewModel::cancelAndDismiss) {
                        Text("Done")
                    }
                }
                else -> {
                    Button(
                        enabled = !state.isUploading && !isOffline,
                        onClick = {
                            viewModel.submit(
                                connection = connection,
                                isOffline = isOffline,
                                readFileBytes = { fileShare ->
                                    readUriBytesBounded(
                                        contentResolver = context.contentResolver,
                                        uri = Uri.parse(fileShare.uriString),
                                    )
                                },
                            )
                        },
                    ) {
                        if (state.isUploading) {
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
            if (state.savedSource == null && connection != null) {
                TextButton(onClick = viewModel::cancelAndDismiss) {
                    Text(if (state.isUploading) "Cancel upload" else "Cancel")
                }
            }
        },
    )
}
