package com.okhayp.mivra.ui.courses

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Flip
import androidx.compose.material.icons.outlined.Style
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

/**
 * Interactive native Material 3 flashcard deck card (ADR-006, ADR-009, ADR-020).
 *
 * Self-ratings (Again / Good / Easy) schedule when the card comes back; they are never
 * graded mastery evidence.
 */
@Composable
fun FlashcardDeckCard(
    artifact: FlashcardDeckArtifactView,
    schedules: Map<String, FlashcardSchedule>,
    ratingInFlightCardIds: Set<String>,
    onRateCard: (cardId: String, rating: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val cards = artifact.spec.cards
    if (cards.isEmpty()) return

    var currentIndex by remember(artifact.id) { mutableIntStateOf(0) }
    val safeIndex = currentIndex.coerceIn(0, cards.lastIndex)
    val card = cards[safeIndex]
    var isFlipped by remember(artifact.id, card.id) { mutableStateOf(false) }
    val schedule = schedules[card.id]
    val isRating = card.id in ratingInFlightCardIds
    val semantics = LocalMivraSemanticColors.current

    ElevatedCard(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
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
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Style,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = artifact.spec.title,
                        style = MaterialTheme.typography.titleSmall,
                    )
                }
                Text(
                    text = "${safeIndex + 1} / ${cards.size}",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { isFlipped = !isFlipped },
                shape = MaterialTheme.shapes.medium,
                color = if (isFlipped) {
                    MaterialTheme.colorScheme.secondaryContainer
                } else {
                    MaterialTheme.colorScheme.surfaceContainerHighest
                },
                contentColor = if (isFlipped) {
                    MaterialTheme.colorScheme.onSecondaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurface
                },
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (isFlipped) "Answer" else "Prompt",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        card.concept?.let { concept ->
                            Text(
                                text = concept,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    MarkdownText(
                        markdown = if (isFlipped) card.back else card.front,
                        textStyle = MaterialTheme.typography.bodyLarge,
                        textColor = if (isFlipped) {
                            MaterialTheme.colorScheme.onSecondaryContainer
                        } else {
                            MaterialTheme.colorScheme.onSurface
                        },
                    )

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Flip,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            text = if (isFlipped) "Tap to show prompt" else "Tap to flip",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            if (isFlipped) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = { onRateCard(card.id, "again") },
                        enabled = !isRating,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = semantics.destructive,
                        ),
                    ) {
                        Text("Again")
                    }
                    FilledTonalButton(
                        onClick = { onRateCard(card.id, "good") },
                        enabled = !isRating,
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("Good")
                    }
                    Button(
                        onClick = { onRateCard(card.id, "easy") },
                        enabled = !isRating,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = semantics.success,
                            contentColor = semantics.onSuccess,
                        ),
                    ) {
                        Text("Easy")
                    }
                }
            }

            schedule?.let { sched ->
                val intervalText = when (sched.intervalDays) {
                    0 -> "Due again soon"
                    1 -> "Next in 1 day"
                    else -> "Next in ${sched.intervalDays} days"
                }
                Text(
                    text = "Last rated ${sched.rating} · $intervalText (self-schedule only)",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(
                    onClick = {
                        if (safeIndex > 0) {
                            currentIndex = safeIndex - 1
                            isFlipped = false
                        }
                    },
                    enabled = safeIndex > 0,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowLeft,
                        contentDescription = "Previous card",
                    )
                }
                Spacer(modifier = Modifier.size(8.dp))
                IconButton(
                    onClick = {
                        if (safeIndex < cards.lastIndex) {
                            currentIndex = safeIndex + 1
                            isFlipped = false
                        }
                    },
                    enabled = safeIndex < cards.lastIndex,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                        contentDescription = "Next card",
                    )
                }
            }
        }
    }
}
