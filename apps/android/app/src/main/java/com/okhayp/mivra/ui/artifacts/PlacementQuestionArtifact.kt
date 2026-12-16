package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.PlacementQuestionArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

/**
 * Interactive native Material 3 placement interview question card (ADR-011, ADR-020).
 *
 * Always offers "Not sure" and "Skip" alongside the options. Uses semantic success/destructive
 * colors for graded outcomes (ADR-008).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlacementQuestionArtifact(
    artifact: PlacementQuestionArtifactView,
    readOnly: Boolean,
    isSubmitting: Boolean,
    onSubmit: (PlacementChoice) -> Unit,
    modifier: Modifier = Modifier,
    readOnlyHint: String? = null,
) {
    val semantics = LocalMivraSemanticColors.current
    val attempt = artifact.latestAttempt
    val grade = attempt?.grade
    val chosenIndex = attempt?.answer?.optionIndex
    val answered = attempt != null
    val canInteract = !answered && !readOnly && !isSubmitting

    ArtifactCardFrame(
        kindLabel = "Placement",
        icon = Icons.Outlined.Explore,
        aside = artifact.spec.concept,
        modifier = modifier,
    ) {
        MarkdownText(
            markdown = artifact.spec.question,
            textStyle = MaterialTheme.typography.titleMedium,
        )

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            artifact.spec.options.forEachIndexed { index, option ->
                val isCorrectOption = grade?.correctOptionIndex == index
                val isWrongChoice = grade != null && chosenIndex == index && grade.result == "incorrect"

                val containerColor = when {
                    isCorrectOption -> semantics.successContainer
                    isWrongChoice -> semantics.destructiveContainer
                    else -> MaterialTheme.colorScheme.surfaceContainerHighest
                }
                val contentColor = when {
                    isCorrectOption -> semantics.onSuccessContainer
                    isWrongChoice -> semantics.onDestructiveContainer
                    else -> MaterialTheme.colorScheme.onSurface
                }
                val borderColor = when {
                    isCorrectOption -> semantics.success
                    isWrongChoice -> semantics.destructive
                    else -> MaterialTheme.colorScheme.outlineVariant
                }

                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.medium,
                    color = containerColor,
                    contentColor = contentColor,
                    border = BorderStroke(1.dp, borderColor),
                    onClick = {
                        if (canInteract) {
                            onSubmit(PlacementChoice.Option(index))
                        }
                    },
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MarkdownText(
                            markdown = option.text,
                            textColor = contentColor,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        if (!answered) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedButton(
                    onClick = { onSubmit(PlacementChoice.Unsure) },
                    enabled = canInteract,
                ) {
                    Text(if (isSubmitting) "Saving…" else "Not sure")
                }
                TextButton(
                    onClick = { onSubmit(PlacementChoice.Skipped) },
                    enabled = canInteract,
                ) {
                    Text("Skip")
                }
            }
        }

        if (!answered && readOnly) {
            Text(
                text = readOnlyHint ?: "Answer once the reply finishes.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        if (grade != null) {
            val summary = when (grade.result) {
                "correct" -> "Correct."
                "incorrect" -> "Not quite."
                "unsure" -> "Marked as not sure."
                else -> "Skipped."
            }
            val (containerColor, contentColor) = when (grade.result) {
                "correct" -> semantics.successContainer to semantics.onSuccessContainer
                "incorrect" -> semantics.destructiveContainer to semantics.onDestructiveContainer
                else -> MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
            }
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = containerColor,
                contentColor = contentColor,
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = summary,
                        style = MaterialTheme.typography.titleSmall,
                    )
                    if (grade.result != "skipped" && grade.explanation.isNotBlank()) {
                        MarkdownText(
                            markdown = grade.explanation,
                            textStyle = MaterialTheme.typography.bodySmall,
                            textColor = contentColor,
                        )
                    }
                }
            }
        }
    }
}
