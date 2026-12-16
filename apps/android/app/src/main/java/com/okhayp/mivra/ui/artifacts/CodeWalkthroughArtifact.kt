package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DataObject
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.CodeWalkthroughArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText

/**
 * Interactive native Material 3 code walkthrough renderer (ADR-006, ADR-020).
 *
 * Shows numbered source code with active line highlights, a variables snapshot pane,
 * a monospace output pane, step label/explanation, and Play/Pause stepper controls.
 */
@Composable
fun CodeWalkthroughArtifact(
    artifact: CodeWalkthroughArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val steps = spec.steps
    var stepIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    var isPlaying by remember(artifact.id) { mutableStateOf(false) }

    val state = remember(spec, stepIndex) { walkthroughStateAt(spec, stepIndex) }

    ArtifactCardFrame(
        kindLabel = "Illustrated walkthrough",
        icon = Icons.Outlined.DataObject,
        title = spec.title,
        modifier = modifier,
        footer = if (steps.size > 1) {
            {
                ArtifactStepperBar(
                    stepIndex = state.stepIndex,
                    stepCount = steps.size,
                    onStepChange = { stepIndex = it },
                    showPlay = true,
                    isPlaying = isPlaying,
                    onPlayingChange = { isPlaying = it },
                )
            }
        } else {
            null
        },
    ) {
        ArtifactCodePane(
            code = spec.code,
            activeLines = state.activeLines,
        )

        // Variables pane
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceContainerLowest,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Variables",
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (state.variables.isEmpty()) {
                        Text(
                            text = "No variables at this step",
                            style = MaterialTheme.typography.bodySmall.copy(fontStyle = FontStyle.Italic),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        for (variable in state.variables) {
                            Text(
                                text = "${variable.name} = ${formatJsonPrimitive(variable.value)}",
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            )
                        }
                    }
                }
            }
        }

        // Output pane
        ArtifactMonoBlock(
            label = "Output",
            text = state.output,
            emptyPlaceholder = "No output yet",
        )

        // Step label & explanation
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            state.label?.takeIf { it.isNotBlank() }?.let { label ->
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            if (state.explanation.isNotBlank()) {
                MarkdownText(
                    markdown = state.explanation,
                    textStyle = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}
