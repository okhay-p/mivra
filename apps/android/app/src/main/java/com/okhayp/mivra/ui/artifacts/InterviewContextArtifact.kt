package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.InterviewContextArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText

/**
 * Interactive native Material 3 card for the placement interview's optional free-text context question.
 */
@Composable
fun InterviewContextArtifact(
    artifact: InterviewContextArtifactView,
    readOnly: Boolean,
    isSubmitting: Boolean,
    onSubmit: (text: String?, skipped: Boolean) -> Unit,
    modifier: Modifier = Modifier,
    readOnlyHint: String? = null,
) {
    val attempt = artifact.latestAttempt
    val answered = attempt != null
    val canInteract = !answered && !readOnly && !isSubmitting
    var draft by rememberSaveable(artifact.id) { mutableStateOf("") }

    ArtifactCardFrame(
        kindLabel = "Placement",
        icon = Icons.Outlined.EditNote,
        aside = "Optional",
        modifier = modifier,
    ) {
        MarkdownText(
            markdown = artifact.spec.question,
            textStyle = MaterialTheme.typography.titleMedium,
        )

        if (answered) {
            val written = attempt?.takeIf { it.grade.result == "answered" }?.answer?.text
            if (!written.isNullOrBlank()) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerHighest,
                ) {
                    Text(
                        text = written,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            } else {
                Text(
                    text = "Skipped.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            OutlinedTextField(
                value = draft,
                onValueChange = { next ->
                    if (next.length <= MAX_INTERVIEW_CONTEXT_CHARS) {
                        draft = next
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = canInteract,
                minLines = 3,
                maxLines = 6,
                placeholder = {
                    Text("For example: I know the basics, but I want to go deep on one part of it.")
                },
                supportingText = {
                    Text("Fine to leave blank · ${draft.length}/$MAX_INTERVIEW_CONTEXT_CHARS")
                },
                shape = MaterialTheme.shapes.medium,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(
                    onClick = { onSubmit(draft.trim(), false) },
                    enabled = canInteract && draft.trim().isNotEmpty(),
                ) {
                    Text(if (isSubmitting) "Sending…" else "Send")
                }
                TextButton(
                    onClick = { onSubmit(null, true) },
                    enabled = canInteract,
                ) {
                    Text("Skip")
                }
            }

            if (readOnly) {
                Text(
                    text = readOnlyHint ?: "Answer once the reply finishes.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
