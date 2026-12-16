package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.TableChart
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.TableArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText

private val TABLE_CELL_WIDTH = 104.dp
private val TABLE_ROW_HEADER_WIDTH = 92.dp

/**
 * Interactive native Material 3 table artifact renderer (ADR-006, ADR-020).
 *
 * Supports static tables and stepped tables with cumulative cell updates, per-step row/column/cell
 * highlights (`active`, `done`, `muted`), LaTeX math in headers and cells, and Play/Pause stepping.
 */
@Composable
fun TableArtifact(
    artifact: TableArtifactView,
    modifier: Modifier = Modifier,
) {
    val spec = artifact.spec
    val steps = spec.steps.orEmpty()
    val stepped = steps.isNotEmpty()
    var stepIndex by rememberSaveable(artifact.id) { mutableIntStateOf(0) }
    var isPlaying by remember(artifact.id) { mutableStateOf(false) }

    val resolved = remember(spec, stepIndex) { tableStateAt(spec, stepIndex) }
    val hasRowHeaders = !spec.rowHeaders.isNullOrEmpty()

    ArtifactCardFrame(
        kindLabel = "Table",
        icon = Icons.Outlined.TableChart,
        title = spec.title,
        modifier = modifier,
        footer = if (steps.size > 1) {
            {
                ArtifactStepperBar(
                    stepIndex = resolved.stepIndex,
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
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceContainerLowest,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
            ) {
                // Header row
                Row(
                    modifier = Modifier.height(IntrinsicSize.Min),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (hasRowHeaders) {
                        Box(
                            modifier = Modifier
                                .width(TABLE_ROW_HEADER_WIDTH)
                                .fillMaxHeight()
                                .padding(horizontal = 8.dp, vertical = 8.dp),
                        )
                        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
                    spec.columns.forEachIndexed { colIdx, colLabel ->
                        val tone = toneStyleFor(tableColumnHeaderTone(resolved.highlights, colIdx))
                        TableCellBox(
                            text = colLabel,
                            width = TABLE_CELL_WIDTH,
                            tone = tone,
                            isHeader = true,
                        )
                    }
                }

                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                // Body rows
                resolved.rows.forEachIndexed { rowIdx, row ->
                    if (rowIdx > 0) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
                    Row(
                        modifier = Modifier.height(IntrinsicSize.Min),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (hasRowHeaders) {
                            val headerText = spec.rowHeaders?.getOrNull(rowIdx).orEmpty()
                            val headerTone = toneStyleFor(tableRowHeaderTone(resolved.highlights, rowIdx))
                            TableCellBox(
                                text = headerText,
                                width = TABLE_ROW_HEADER_WIDTH,
                                tone = headerTone,
                                isHeader = true,
                            )
                            VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        }
                        for (colIdx in spec.columns.indices) {
                            val cellValue = row.getOrNull(colIdx)
                            val cellText = cellValue?.let { formatJsonPrimitive(it, booleanAsTruthSymbol = true) }.orEmpty()
                            val tone = toneStyleFor(tableCellTone(resolved.highlights, rowIdx, colIdx))
                            TableCellBox(
                                text = cellText,
                                width = TABLE_CELL_WIDTH,
                                tone = tone,
                                isHeader = false,
                            )
                        }
                    }
                }
            }
        }

        if (stepped && !resolved.explanation.isNullOrBlank()) {
            MarkdownText(
                markdown = resolved.explanation,
                textStyle = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun TableCellBox(
    text: String,
    width: Dp,
    tone: ToneStyle?,
    isHeader: Boolean,
) {
    val bgColor = tone?.container ?: Color.Transparent
    val textColor = tone?.content ?: MaterialTheme.colorScheme.onSurface
    val borderMod = if (tone != null) {
        Modifier.border(BorderStroke(1.dp, tone.border))
    } else {
        Modifier
    }

    Box(
        modifier = Modifier
            .width(width)
            .fillMaxHeight()
            .background(bgColor)
            .then(borderMod)
            .padding(horizontal = 8.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        MarkdownText(
            markdown = text.ifEmpty { " " },
            textStyle = if (isHeader) {
                MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
            } else {
                MaterialTheme.typography.bodySmall
            },
            textColor = textColor,
        )
    }
}
