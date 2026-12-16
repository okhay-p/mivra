package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FormatListNumbered
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.WorkedStepsArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText

/**
 * Interactive native Material 3 worked-steps renderer (ADR-006, ADR-020).
 *
 * Reveals proof/derivation steps cumulatively with Prev/Next and Show all / Start over controls.
 */
@Composable
fun WorkedStepsArtifact(
    artifact: WorkedStepsArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val steps = spec.steps
    val lastIndex = (steps.size - 1).coerceAtLeast(0)
    var currentIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    val safeIndex = currentIndex.coerceIn(0, lastIndex)
    val allShown = safeIndex >= lastIndex

    ArtifactCardFrame(
        kindLabel = "Worked steps",
        icon = Icons.Outlined.FormatListNumbered,
        title = spec.title,
        modifier = modifier,
        footer = if (steps.size > 1) {
            {
                ArtifactStepperBar(
                    stepIndex = safeIndex,
                    stepCount = steps.size,
                    onStepChange = { currentIndex = it },
                    showPlay = false,
                    extraActions = {
                        TextButton(
                            onClick = { currentIndex = if (allShown) 0 else lastIndex },
                        ) {
                            Text(if (allShown) "Start over" else "Show all")
                        }
                    },
                )
            }
        } else {
            null
        },
    ) {
        spec.goal?.takeIf { it.isNotBlank() }?.let { goal ->
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = "Goal",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    MarkdownText(
                        markdown = goal,
                        textStyle = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        }

        if (steps.isNotEmpty()) {
            val visibleSteps = steps.take(safeIndex + 1)
            Column(modifier = Modifier.fillMaxWidth()) {
                visibleSteps.forEachIndexed { idx, step ->
                    if (idx > 0) {
                        HorizontalDivider(
                            color = MaterialTheme.colorScheme.outlineVariant,
                            modifier = Modifier.padding(vertical = 8.dp),
                        )
                    }
                    val isCurrent = idx == safeIndex
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Box(
                            modifier = Modifier
                                .padding(top = 2.dp)
                                .size(24.dp)
                                .clip(CircleShape)
                                .background(
                                    if (isCurrent) {
                                        MaterialTheme.colorScheme.onSurface
                                    } else {
                                        MaterialTheme.colorScheme.surfaceContainerHighest
                                    },
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = "${idx + 1}",
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                color = if (isCurrent) {
                                    MaterialTheme.colorScheme.surface
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                },
                            )
                        }
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            step.label?.takeIf { it.isNotBlank() }?.let { label ->
                                MarkdownText(
                                    markdown = label.uppercase(),
                                    textStyle = MaterialTheme.typography.labelSmall.copy(
                                        fontFamily = FontFamily.Monospace,
                                    ),
                                    textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            MarkdownText(
                                markdown = step.statement,
                                textStyle = MaterialTheme.typography.bodyLarge,
                            )
                            MarkdownText(
                                markdown = step.justification,
                                textStyle = MaterialTheme.typography.bodySmall,
                                textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}
