package com.okhayp.mivra.ui.courses

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
 * Interactive Material 3 multiple-choice check card shared by the lesson reader and chat
 * (ADR-006, ADR-008, ADR-020).
 */
@Composable
fun MultipleChoiceCard(
    artifact: MultipleChoiceArtifactView,
    readOnly: Boolean,
    isSubmitting: Boolean,
    onSubmit: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val semantics = LocalMivraSemanticColors.current
    val attempt = artifact.latestAttempt
    var selectedIndex by remember(artifact.id) { mutableStateOf<Int?>(null) }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = "Check · ${artifact.spec.concept}",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
        )
        MarkdownText(markdown = artifact.spec.question)

        artifact.spec.options.forEachIndexed { index, option ->
            val isChosen = attempt?.answer?.optionIndex == index || (attempt == null && selectedIndex == index)
            val isCorrectOption = attempt?.grade?.correctOptionIndex == index
            val isWrongChoice = attempt != null && attempt.answer.optionIndex == index && !attempt.grade.correct

            val containerColor = when {
                isCorrectOption -> semantics.successContainer
                isWrongChoice -> semantics.destructiveContainer
                isChosen -> MaterialTheme.colorScheme.secondaryContainer
                else -> MaterialTheme.colorScheme.surfaceContainerLow
            }
            val contentColor = when {
                isCorrectOption -> semantics.onSuccessContainer
                isWrongChoice -> semantics.onDestructiveContainer
                isChosen -> MaterialTheme.colorScheme.onSecondaryContainer
                else -> MaterialTheme.colorScheme.onSurface
            }

            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = containerColor,
                contentColor = contentColor,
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

        if (attempt != null) {
            val grade = attempt.grade
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = if (grade.correct) semantics.successContainer else semantics.destructiveContainer,
                contentColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer,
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
                            textColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer,
                        )
                    }
                    MarkdownText(
                        markdown = grade.explanation,
                        textStyle = MaterialTheme.typography.bodySmall,
                        textColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer,
                    )
                }
            }
        } else if (!readOnly) {
            Button(
                onClick = { selectedIndex?.let(onSubmit) },
                enabled = selectedIndex != null && !isSubmitting,
                modifier = Modifier.align(Alignment.End),
            ) {
                Text(if (isSubmitting) "Checking…" else "Submit answer")
            }
        }
    }
}
