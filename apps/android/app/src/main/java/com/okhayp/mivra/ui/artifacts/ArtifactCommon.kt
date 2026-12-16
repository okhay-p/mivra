package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.TraceCode
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors
import kotlinx.coroutines.delay

internal const val STEPPER_PLAY_INTERVAL_MS = 1500L

/**
 * Visual styling for a step highlight tone (`active`, `done`, `muted`).
 * Amber is reserved for brand accents; `done` uses semantic success (ADR-008).
 */
internal data class ToneStyle(
    val container: Color,
    val content: Color,
    val border: Color,
)

@Composable
internal fun toneStyleFor(tone: String?): ToneStyle? {
    val semantics = LocalMivraSemanticColors.current
    return when (tone) {
        "active" -> ToneStyle(
            container = MaterialTheme.colorScheme.secondaryContainer,
            content = MaterialTheme.colorScheme.onSecondaryContainer,
            border = MaterialTheme.colorScheme.onSurface,
        )
        "done" -> ToneStyle(
            container = semantics.successContainer,
            content = semantics.onSuccessContainer,
            border = semantics.success,
        )
        "muted" -> ToneStyle(
            container = MaterialTheme.colorScheme.surfaceContainerHighest,
            content = MaterialTheme.colorScheme.onSurfaceVariant,
            border = MaterialTheme.colorScheme.outlineVariant,
        )
        else -> null
    }
}

/**
 * Consistent Material 3 card frame shared across native v1 artifact renderers.
 */
@Composable
internal fun ArtifactCardFrame(
    kindLabel: String,
    icon: ImageVector,
    modifier: Modifier = Modifier,
    title: String? = null,
    aside: String? = null,
    trailingBadge: (@Composable () -> Unit)? = null,
    footer: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    ElevatedCard(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(
                            imageVector = icon,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = kindLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        if (!aside.isNullOrBlank()) {
                            Text(
                                text = "· $aside",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    trailingBadge?.invoke()
                }

                if (!title.isNullOrBlank()) {
                    MarkdownText(
                        markdown = title,
                        textStyle = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                content()
            }

            if (footer != null) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                footer()
            }
        }
    }
}

/**
 * Stepper footer bar with Prev, optional Play/Pause (auto-advancing every 1.5s), Next,
 * step pips, step counter, and optional extra actions (e.g. Show all / Start over).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ArtifactStepperBar(
    stepIndex: Int,
    stepCount: Int,
    onStepChange: (Int) -> Unit,
    showPlay: Boolean = false,
    isPlaying: Boolean = false,
    onPlayingChange: (Boolean) -> Unit = {},
    extraActions: (@Composable RowScope.() -> Unit)? = null,
) {
    if (stepCount <= 1) return
    val lastIndex = stepCount - 1
    val safeIndex = stepIndex.coerceIn(0, lastIndex)

    LaunchedEffect(isPlaying, safeIndex, lastIndex) {
        if (!isPlaying) return@LaunchedEffect
        if (safeIndex >= lastIndex) {
            onPlayingChange(false)
            return@LaunchedEffect
        }
        delay(STEPPER_PLAY_INTERVAL_MS)
        onStepChange((safeIndex + 1).coerceAtMost(lastIndex))
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = {
                        onPlayingChange(false)
                        if (safeIndex > 0) onStepChange(safeIndex - 1)
                    },
                    enabled = safeIndex > 0,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowLeft,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Text("Prev")
                }

                if (showPlay) {
                    FilledTonalButton(
                        onClick = {
                            if (isPlaying) {
                                onPlayingChange(false)
                            } else {
                                if (safeIndex >= lastIndex) {
                                    onStepChange(0)
                                }
                                onPlayingChange(true)
                            }
                        },
                    ) {
                        Icon(
                            imageVector = if (isPlaying) Icons.Outlined.Pause else Icons.Outlined.PlayArrow,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (isPlaying) "Pause" else "Play")
                    }
                }

                OutlinedButton(
                    onClick = {
                        onPlayingChange(false)
                        if (safeIndex < lastIndex) onStepChange(safeIndex + 1)
                    },
                    enabled = safeIndex < lastIndex,
                ) {
                    Text("Next")
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                }

                if (extraActions != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        content = extraActions,
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                if (stepCount <= 24) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.weight(1f),
                    ) {
                        for (i in 0 until stepCount) {
                            val pipColor = when {
                                i == safeIndex -> MaterialTheme.colorScheme.onSurface
                                i < safeIndex -> MaterialTheme.colorScheme.onSurfaceVariant
                                else -> MaterialTheme.colorScheme.outlineVariant
                            }
                            Box(
                                modifier = Modifier
                                    .weight(1f, fill = false)
                                    .width(12.dp)
                                    .height(3.dp)
                                    .clip(CircleShape)
                                    .background(pipColor),
                            )
                        }
                    }
                } else {
                    Spacer(modifier = Modifier.weight(1f))
                }
                Spacer(modifier = Modifier.width(10.dp))
                Text(
                    text = "Step ${safeIndex + 1} of $stepCount",
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * Numbered source code pane with 1-based line highlighting for `algorithm_trace`, `code_walkthrough`,
 * and `code_exercise`. Renders in bounded pages of [CODE_PANE_PAGE_LINES] lines so large payloads
 * never overwhelm Compose layout.
 */
@Composable
internal fun ArtifactCodePane(
    code: TraceCode,
    activeLines: Set<Int>,
    modifier: Modifier = Modifier,
) {
    val allLines = remember(code.source) { splitCodeLines(code.source) }
    var visibleLimit by remember(code.source) { mutableIntStateOf(CODE_PANE_PAGE_LINES) }
    val window = remember(allLines, visibleLimit, activeLines) {
        paginateCodeLines(
            lines = allLines,
            visibleLimit = visibleLimit,
            activeLines = activeLines,
        )
    }
    val gutterWidth = when {
        window.totalLineCount >= 1000 -> 44.dp
        window.totalLineCount >= 100 -> 36.dp
        else -> 28.dp
    }
    val activeAccentColor = MaterialTheme.colorScheme.primary
    val activeBackgroundColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.75f)

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            if (code.language.isNotBlank()) {
                Text(
                    text = code.language,
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 8.dp),
            ) {
                window.visibleLines.forEachIndexed { idx, lineText ->
                    val lineNumber = idx + 1
                    val isActive = lineNumber in activeLines
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(if (isActive) activeBackgroundColor else Color.Transparent)
                            .drawBehind {
                                if (isActive) {
                                    drawRect(
                                        color = activeAccentColor,
                                        size = Size(width = 3.dp.toPx(), height = size.height),
                                    )
                                }
                            }
                            .padding(start = 3.dp, end = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = lineNumber.toString(),
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontFamily = FontFamily.Monospace,
                                fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
                            ),
                            color = if (isActive) {
                                MaterialTheme.colorScheme.onSecondaryContainer
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            textAlign = TextAlign.End,
                            modifier = Modifier
                                .width(gutterWidth)
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                        Text(
                            text = lineText.ifEmpty { " " },
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontFamily = FontFamily.Monospace,
                                fontWeight = if (isActive) FontWeight.Medium else FontWeight.Normal,
                            ),
                            color = if (isActive) {
                                MaterialTheme.colorScheme.onSecondaryContainer
                            } else {
                                MaterialTheme.colorScheme.onSurface
                            },
                            softWrap = false,
                            modifier = Modifier.padding(vertical = 2.dp),
                        )
                    }
                }
            }

            if (window.remainingLineCount > 0) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = "Showing ${window.visibleLines.size} of ${window.totalLineCount} lines",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    val nextChunk = window.remainingLineCount.coerceAtMost(CODE_PANE_PAGE_LINES)
                    TextButton(onClick = { visibleLimit = window.visibleLines.size + CODE_PANE_PAGE_LINES }) {
                        Text("Show $nextChunk more")
                    }
                }
            }
        }
    }
}

/**
 * Read-only monospace output/input block used by `code_walkthrough`, `code_exercise`, and `project_milestone`.
 */
@Composable
internal fun ArtifactMonoBlock(
    label: String,
    text: String,
    modifier: Modifier = Modifier,
    emptyPlaceholder: String = "(nothing)",
    isError: Boolean = false,
) {
    val semantics = LocalMivraSemanticColors.current
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.small,
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
        ) {
            if (text.isEmpty()) {
                Text(
                    text = emptyPlaceholder,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                )
            } else {
                Text(
                    text = text,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = if (isError) semantics.destructive else MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                )
            }
        }
    }
}
