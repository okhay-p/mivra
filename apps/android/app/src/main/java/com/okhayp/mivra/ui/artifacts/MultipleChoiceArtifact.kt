package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Quiz
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

/**
 * Interactive native Material 3 multiple-choice check card (ADR-006, ADR-008, ADR-020).
 */
@Composable
fun MultipleChoiceArtifact(
    artifact: MultipleChoiceArtifactView,
    readOnly: Boolean,
    isSubmitting: Boolean,
    onSubmit: (Int) -> Unit,
    modifier: Modifier = Modifier,
    readOnlyHint: String? = null,
) {
    val semantics = LocalMivraSemanticColors.current
    val attempt = artifact.latestAttempt
    var selectedIndex by remember(artifact.id) { mutableStateOf<Int?>(null) }

    ArtifactCardFrame(
        kindLabel = "Check",
        icon = Icons.Outlined.Quiz,
        aside = artifact.spec.concept,
        modifier = modifier,
    ) {
        MarkdownText(
            markdown = artifact.spec.question,
            textStyle = MaterialTheme.typography.titleMedium,
        )

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            artifact.spec.options.forEachIndexed { index, option ->
                val isChosen = attempt?.answer?.optionIndex == index || (attempt == null && selectedIndex == index)
                val isCorrectOption = attempt?.grade?.correctOptionIndex == index
                val isWrongChoice = attempt != null && attempt.answer.optionIndex == index && !attempt.grade.correct

                val containerColor = when {
                    isCorrectOption -> semantics.successContainer
                    isWrongChoice -> semantics.destructiveContainer
                    isChosen -> MaterialTheme.colorScheme.secondaryContainer
                    else -> MaterialTheme.colorScheme.surfaceContainerHighest
                }
                val contentColor = when {
                    isCorrectOption -> semantics.onSuccessContainer
                    isWrongChoice -> semantics.onDestructiveContainer
                    isChosen -> MaterialTheme.colorScheme.onSecondaryContainer
                    else -> MaterialTheme.colorScheme.onSurface
                }
                val borderColor = when {
                    isCorrectOption -> semantics.success
                    isWrongChoice -> semantics.destructive
                    isChosen -> MaterialTheme.colorScheme.primary
                    else -> MaterialTheme.colorScheme.outlineVariant
                }

                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.medium,
                    color = containerColor,
                    contentColor = contentColor,
                    border = BorderStroke(1.dp, borderColor),
                    onClick = {
                        if (attempt == null && !readOnly && !isSubmitting) {
                            selectedIndex = index
                        }
                    },
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        RadioButton(
                            selected = isChosen,
                            onClick = if (attempt == null && !readOnly && !isSubmitting) {
                                { selectedIndex = index }
                            } else {
                                null
                            },
                        )
                        MarkdownText(
                            markdown = option.text,
                            textColor = contentColor,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        if (attempt != null) {
            val grade = attempt.grade
            val resultContainer = if (grade.correct) semantics.successContainer else semantics.destructiveContainer
            val resultContent = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = resultContainer,
                contentColor = resultContent,
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = if (grade.correct) "Correct" else "Not quite",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    if (!grade.feedback.isNullOrBlank()) {
                        MarkdownText(
                            markdown = grade.feedback,
                            textStyle = MaterialTheme.typography.bodySmall,
                            textColor = resultContent,
                        )
                    }
                    MarkdownText(
                        markdown = grade.explanation,
                        textStyle = MaterialTheme.typography.bodySmall,
                        textColor = resultContent,
                    )
                }
            }
        } else if (readOnly) {
            Text(
                text = readOnlyHint ?: "Answer once the reply finishes.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                Button(
                    onClick = { selectedIndex?.let(onSubmit) },
                    enabled = selectedIndex != null && !isSubmitting,
                ) {
                    Text(if (isSubmitting) "Checking…" else "Submit answer")
                }
            }
        }
    }
}
