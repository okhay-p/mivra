package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Timeline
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.okhayp.mivra.protocol.AlgorithmTraceArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText

private val TRACE_CELL_GAP = 6.dp

/**
 * Interactive native Material 3 algorithm trace renderer (ADR-006, ADR-020).
 *
 * Displays the sequence cells with index subscripts, range bars (`active`/`done`/`muted`),
 * pointer markers beneath indices, variable chips, optional line-highlighted source code pane,
 * step explanation, and Play/Pause stepper controls.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AlgorithmTraceArtifact(
    artifact: AlgorithmTraceArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val steps = spec.steps
    var stepIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    var isPlaying by remember(artifact.id) { mutableStateOf(false) }

    val state = remember(spec, stepIndex) { traceStateAt(spec, stepIndex) }

    ArtifactCardFrame(
        kindLabel = "Algorithm trace",
        icon = Icons.Outlined.Timeline,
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
        spec.code?.let { code ->
            ArtifactCodePane(
                code = code,
                activeLines = state.activeLines,
            )
        }

        if (state.values.isNotEmpty()) {
            val n = state.values.size
            val cellWidth = remember(state.values, state.pointers) {
                traceCellWidthDp(state.values, state.pointers).dp
            }
            val cellSlotWidth = cellWidth + TRACE_CELL_GAP

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // Range bars above cells
                for (range in state.ranges) {
                    val tone = toneStyleFor(range.tone ?: "active")
                    val startOffset = cellSlotWidth * range.start
                    val spanCount = (range.end - range.start + 1).coerceAtLeast(1)
                    val barWidth = cellWidth * spanCount + TRACE_CELL_GAP * (spanCount - 1)
                    Row(modifier = Modifier.fillMaxWidth()) {
                        if (range.start > 0) {
                            Spacer(modifier = Modifier.width(startOffset))
                        }
                        Surface(
                            modifier = Modifier.width(barWidth),
                            shape = MaterialTheme.shapes.extraSmall,
                            color = tone?.container ?: MaterialTheme.colorScheme.secondaryContainer,
                            contentColor = tone?.content ?: MaterialTheme.colorScheme.onSecondaryContainer,
                            border = BorderStroke(1.dp, tone?.border ?: MaterialTheme.colorScheme.outline),
                        ) {
                            Text(
                                text = range.label?.takeIf { it.isNotBlank() } ?: " ",
                                style = MaterialTheme.typography.labelSmall,
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp),
                            )
                        }
                    }
                }

                // Sequence cells
                Row(horizontalArrangement = Arrangement.spacedBy(TRACE_CELL_GAP)) {
                    state.values.forEachIndexed { idx, value ->
                        val tone = toneStyleFor(traceToneAt(state.ranges, idx))
                        Surface(
                            modifier = Modifier
                                .width(cellWidth)
                                .defaultMinSize(minHeight = 48.dp),
                            shape = MaterialTheme.shapes.small,
                            color = tone?.container ?: MaterialTheme.colorScheme.surfaceContainerLowest,
                            contentColor = tone?.content ?: MaterialTheme.colorScheme.onSurface,
                            border = BorderStroke(
                                width = if (tone != null) 1.5.dp else 1.dp,
                                color = tone?.border ?: MaterialTheme.colorScheme.outlineVariant,
                            ),
                        ) {
                            Box(modifier = Modifier.padding(horizontal = 6.dp, vertical = 6.dp)) {
                                Text(
                                    text = formatJsonPrimitive(value),
                                    style = MaterialTheme.typography.bodyMedium.copy(
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.Medium,
                                    ),
                                    textAlign = TextAlign.Center,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .align(Alignment.Center)
                                        .padding(bottom = 8.dp),
                                )
                                Text(
                                    text = idx.toString(),
                                    style = MaterialTheme.typography.labelSmall.copy(
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 10.sp,
                                    ),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.align(Alignment.BottomEnd),
                                )
                            }
                        }
                    }
                }

                // Pointer row beneath cells
                val pointersByIndex = state.pointers.groupBy { it.index }
                if (pointersByIndex.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(TRACE_CELL_GAP)) {
                        for (idx in 0 until n) {
                            val names = pointersByIndex[idx]?.map { it.name }.orEmpty()
                            Box(
                                modifier = Modifier.width(cellWidth),
                                contentAlignment = Alignment.TopCenter,
                            ) {
                                if (names.isNotEmpty()) {
                                    Text(
                                        text = "↑ ${names.joinToString(", ")}",
                                        style = MaterialTheme.typography.labelSmall.copy(
                                            fontFamily = FontFamily.Monospace,
                                            fontWeight = FontWeight.SemiBold,
                                        ),
                                        color = MaterialTheme.colorScheme.primary,
                                        textAlign = TextAlign.Center,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Variables row
        if (state.variables.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                for (variable in state.variables) {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Text(
                            text = "${variable.name} = ${formatJsonPrimitive(variable.value)}",
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }

        if (state.explanation.isNotBlank()) {
            MarkdownText(
                markdown = state.explanation,
                textStyle = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}
