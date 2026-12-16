package com.okhayp.mivra.ui.artifacts

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.protocol.AlgorithmTraceArtifactView
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.CodeExerciseArtifactView
import com.okhayp.mivra.protocol.CodeWalkthroughArtifactView
import com.okhayp.mivra.protocol.CompositionArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.GraphArtifactView
import com.okhayp.mivra.protocol.InterviewContextArtifactView
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import com.okhayp.mivra.protocol.PlacementQuestionArtifactView
import com.okhayp.mivra.protocol.ProjectMilestoneArtifactView
import com.okhayp.mivra.protocol.SetDiagramArtifactView
import com.okhayp.mivra.protocol.TableArtifactView
import com.okhayp.mivra.protocol.UnknownArtifactView
import com.okhayp.mivra.protocol.WorkedStepsArtifactView

/**
 * Unified native Material 3 renderer for every v1 Mivra [ArtifactView] kind (ADR-006, ADR-020).
 *
 * v2-only canvas kinds (`graph`, `set_diagram`, `composition`) and unknown future artifact kinds
 * render [UnsupportedArtifactCard] for forward compatibility.
 */
@Composable
fun ArtifactViewCard(
    artifact: ArtifactView,
    modifier: Modifier = Modifier,
    readOnly: Boolean = false,
    readOnlyHint: String? = null,
    flashcardsReadOnly: Boolean = false,
    flashcardsReadOnlyHint: String? = null,
    isOffline: Boolean = false,
    isSubmitting: Boolean = false,
    flashcardSchedules: Map<String, FlashcardSchedule> = emptyMap(),
    ratingInFlightCardIds: Set<String> = emptySet(),
    onSubmitMultipleChoice: (optionIndex: Int) -> Unit = {},
    onSubmitPlacement: (choice: PlacementChoice) -> Unit = {},
    onSubmitInterviewContext: (text: String?, skipped: Boolean) -> Unit = { _, _ -> },
    onRateFlashcard: (cardId: String, rating: String, onSuccess: () -> Unit) -> Unit = { _, _, _ -> },
) {
    when (artifact) {
        is FlashcardDeckArtifactView -> {
            FlashcardDeckArtifact(
                artifact = artifact,
                schedules = flashcardSchedules,
                ratingInFlightCardIds = ratingInFlightCardIds,
                readOnly = flashcardsReadOnly,
                readOnlyHint = flashcardsReadOnlyHint,
                onRateCard = onRateFlashcard,
                modifier = modifier,
            )
        }
        is MultipleChoiceArtifactView -> {
            MultipleChoiceArtifact(
                artifact = artifact,
                readOnly = readOnly,
                readOnlyHint = readOnlyHint,
                isSubmitting = isSubmitting,
                onSubmit = onSubmitMultipleChoice,
                modifier = modifier,
            )
        }
        is PlacementQuestionArtifactView -> {
            PlacementQuestionArtifact(
                artifact = artifact,
                readOnly = readOnly,
                readOnlyHint = readOnlyHint,
                isSubmitting = isSubmitting,
                onSubmit = onSubmitPlacement,
                modifier = modifier,
            )
        }
        is InterviewContextArtifactView -> {
            InterviewContextArtifact(
                artifact = artifact,
                readOnly = readOnly,
                readOnlyHint = readOnlyHint,
                isSubmitting = isSubmitting,
                onSubmit = onSubmitInterviewContext,
                modifier = modifier,
            )
        }
        is WorkedStepsArtifactView -> {
            WorkedStepsArtifact(
                artifact = artifact,
                modifier = modifier,
            )
        }
        is TableArtifactView -> {
            TableArtifact(
                artifact = artifact,
                modifier = modifier,
            )
        }
        is AlgorithmTraceArtifactView -> {
            AlgorithmTraceArtifact(
                artifact = artifact,
                modifier = modifier,
            )
        }
        is CodeWalkthroughArtifactView -> {
            CodeWalkthroughArtifact(
                artifact = artifact,
                modifier = modifier,
            )
        }
        is ProjectMilestoneArtifactView -> {
            ProjectMilestoneArtifact(
                artifact = artifact,
                isOffline = isOffline,
                modifier = modifier,
            )
        }
        is CodeExerciseArtifactView -> {
            CodeExerciseArtifact(
                artifact = artifact,
                modifier = modifier,
            )
        }
        is GraphArtifactView -> {
            UnsupportedArtifactCard(
                kind = artifact.kind,
                title = artifact.spec.title,
                modifier = modifier,
            )
        }
        is SetDiagramArtifactView -> {
            UnsupportedArtifactCard(
                kind = artifact.kind,
                title = artifact.spec.title,
                modifier = modifier,
            )
        }
        is CompositionArtifactView -> {
            UnsupportedArtifactCard(
                kind = artifact.kind,
                title = artifact.spec.title,
                modifier = modifier,
            )
        }
        is UnknownArtifactView -> {
            UnsupportedArtifactCard(
                kind = artifact.kind,
                modifier = modifier,
            )
        }
    }
}
