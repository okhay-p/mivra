package com.okhayp.mivra.ui.artifacts

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Flip
import androidx.compose.material.icons.outlined.Style
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.protocol.Flashcard
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText
import kotlinx.coroutines.launch

private val FLASHCARD_RATINGS = listOf("again", "good", "easy")

/**
 * Interactive native Material 3 flashcard deck renderer (ADR-006, ADR-008, ADR-009, ADR-020).
 *
 * Supports tapping to flip with 3D spring rotation, horizontal swiping between cards via
 * [HorizontalPager], and neutral self-rating buttons (Again / Good / Easy). Self-ratings
 * only schedule review intervals and never use grading success/destructive tokens.
 */
@Composable
fun FlashcardDeckArtifact(
    artifact: FlashcardDeckArtifactView,
    schedules: Map<String, FlashcardSchedule>,
    ratingInFlightCardIds: Set<String>,
    readOnly: Boolean,
    onRateCard: (cardId: String, rating: String, onSuccess: () -> Unit) -> Unit,
    modifier: Modifier = Modifier,
    readOnlyHint: String? = null,
) {
    val cards = artifact.spec.cards
    if (cards.isEmpty()) return

    val pagerState = rememberPagerState(initialPage = 0, pageCount = { cards.size })
    val flippedByCardId = remember(artifact.id) { mutableStateMapOf<String, Boolean>() }
    val latestCards by rememberUpdatedState(cards)
    val coroutineScope = rememberCoroutineScope()

    LaunchedEffect(cards) {
        val validIds = cards.mapTo(HashSet(cards.size)) { it.id }
        flippedByCardId.keys.retainAll(validIds)
    }

    val currentIndex = pagerState.currentPage.coerceIn(0, cards.lastIndex)
    val currentCard = cards[currentIndex]
    val isCurrentFlipped = flippedByCardId[currentCard.id] == true
    val schedule = schedules[currentCard.id]
    val isRating = currentCard.id in ratingInFlightCardIds
    val ratedCount = cards.count { schedules.containsKey(it.id) }

    ArtifactCardFrame(
        kindLabel = "Flashcards",
        icon = Icons.Outlined.Style,
        title = artifact.spec.title,
        aside = "$ratedCount of ${cards.size} rated",
        modifier = modifier,
    ) {
        Text(
            text = "Card ${currentIndex + 1} of ${cards.size} · ${if (isCurrentFlipped) "answer" else "question"}",
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        HorizontalPager(
            state = pagerState,
            key = { page -> cards[page].id },
            pageSpacing = 12.dp,
            modifier = Modifier.fillMaxWidth(),
        ) { page ->
            val card = cards[page]
            val flipped = flippedByCardId[card.id] == true
            FlipFlashcardFace(
                card = card,
                flipped = flipped,
                onToggleFlip = { flippedByCardId[card.id] = !flipped },
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            IconButton(
                onClick = {
                    if (currentIndex > 0) {
                        coroutineScope.launch { pagerState.animateScrollToPage(currentIndex - 1) }
                    }
                },
                enabled = currentIndex > 0,
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowLeft,
                    contentDescription = "Previous card",
                )
            }

            TextButton(
                onClick = { flippedByCardId[currentCard.id] = !isCurrentFlipped },
            ) {
                Icon(
                    imageVector = Icons.Outlined.Flip,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(if (isCurrentFlipped) "Show question" else "Flip")
            }

            IconButton(
                onClick = {
                    if (currentIndex < cards.lastIndex) {
                        coroutineScope.launch { pagerState.animateScrollToPage(currentIndex + 1) }
                    }
                },
                enabled = currentIndex < cards.lastIndex,
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                    contentDescription = "Next card",
                )
            }
        }

        if (isCurrentFlipped) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = if (readOnly && !readOnlyHint.isNullOrBlank()) {
                        readOnlyHint
                    } else {
                        "How well did you recall it? Your rating only sets when this card comes back."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    for (rating in FLASHCARD_RATINGS) {
                        val isMiddle = rating == "good"
                        val onClickRating = {
                            val ratedCardId = currentCard.id
                            onRateCard(ratedCardId, rating) {
                                flippedByCardId.remove(ratedCardId)
                                val latestIndex = latestCards.indexOfFirst { it.id == ratedCardId }
                                if (
                                    latestIndex >= 0 &&
                                    latestIndex < latestCards.lastIndex &&
                                    pagerState.currentPage == latestIndex
                                ) {
                                    coroutineScope.launch {
                                        pagerState.animateScrollToPage(latestIndex + 1)
                                    }
                                }
                            }
                        }
                        if (isMiddle) {
                            FilledTonalButton(
                                onClick = onClickRating,
                                enabled = !isRating && !readOnly,
                                modifier = Modifier.weight(1f),
                            ) {
                                Text(formatFlashcardRatingLabel(rating))
                            }
                        } else {
                            OutlinedButton(
                                onClick = onClickRating,
                                enabled = !isRating && !readOnly,
                                modifier = Modifier.weight(1f),
                            ) {
                                Text(formatFlashcardRatingLabel(rating))
                            }
                        }
                    }
                }
            }
        }

        schedule?.let { sched ->
            Text(
                text = formatFlashcardScheduleSummary(sched),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun FlipFlashcardFace(
    card: Flashcard,
    flipped: Boolean,
    onToggleFlip: () -> Unit,
) {
    val rotation by animateFloatAsState(
        targetValue = if (flipped) 180f else 0f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioNoBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "flashcard-flip",
    )
    val density = LocalDensity.current.density
    val showingBack = rotation >= 90f

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 148.dp)
            .graphicsLayer {
                rotationY = rotation
                cameraDistance = 12f * density
            }
            .clickable(onClick = onToggleFlip),
        shape = MaterialTheme.shapes.medium,
        color = if (showingBack) {
            MaterialTheme.colorScheme.secondaryContainer
        } else {
            MaterialTheme.colorScheme.surfaceContainerHighest
        },
        contentColor = if (showingBack) {
            MaterialTheme.colorScheme.onSecondaryContainer
        } else {
            MaterialTheme.colorScheme.onSurface
        },
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .graphicsLayer {
                    if (showingBack) {
                        rotationY = 180f
                    }
                }
                .padding(18.dp),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (showingBack) "Answer" else "Prompt",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    card.concept?.takeIf { it.isNotBlank() }?.let { concept ->
                        Text(
                            text = concept,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                MarkdownText(
                    markdown = if (showingBack) card.back else card.front,
                    textStyle = MaterialTheme.typography.bodyLarge,
                    textColor = if (showingBack) {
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
                        text = if (showingBack) "Tap to show prompt · swipe for more" else "Tap to flip · swipe for more",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}
