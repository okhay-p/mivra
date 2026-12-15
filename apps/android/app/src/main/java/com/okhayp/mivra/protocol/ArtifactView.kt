package com.okhayp.mivra.protocol

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Client-visible Mivra artifact views (`ArtifactView` in `@mivra/protocol`, ADR-006, ADR-020).
 *
 * Unknown artifact kinds deserialize to [UnknownArtifactView] so newer servers never crash older APKs.
 */
@Serializable(with = ArtifactViewSerializer::class)
sealed interface ArtifactView {
    val id: String
    val createdAt: String
    val kind: String
    val version: Int
}

@Serializable
data class UnknownArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String,
    override val version: Int,
    val raw: JsonObject,
) : ArtifactView

// ---------------------------------------------------------------------------
// Shared trace / variable models
// ---------------------------------------------------------------------------

@Serializable
data class TraceVariable(
    val name: String,
    val value: JsonPrimitive,
)

@Serializable
data class TraceCode(
    val language: String,
    val source: String,
)

// ---------------------------------------------------------------------------
// algorithm_trace
// ---------------------------------------------------------------------------

@Serializable
data class TracePointer(
    val name: String,
    val index: Int,
)

@Serializable
data class TraceRange(
    val start: Int,
    val end: Int,
    val label: String? = null,
    val tone: String? = null,
)

@Serializable
data class TraceStep(
    val explanation: String,
    val values: List<JsonPrimitive>? = null,
    val pointers: List<TracePointer>? = null,
    val ranges: List<TraceRange>? = null,
    val variables: List<TraceVariable>? = null,
    val lines: List<Int>? = null,
)

@Serializable
data class AlgorithmTraceSpec(
    val title: String,
    val values: List<JsonPrimitive>,
    val code: TraceCode? = null,
    val steps: List<TraceStep>,
)

@Serializable
data class AlgorithmTraceArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "algorithm_trace",
    override val version: Int = 1,
    val spec: AlgorithmTraceSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// code_exercise (read-only desktop-only card on Android, ADR-020)
// ---------------------------------------------------------------------------

@Serializable
data class ExerciseExpected(
    val stdout: String? = null,
    val returned: String? = null,
)

@Serializable
data class ExercisePublicCase(
    val kind: String,
    val stdin: String? = null,
    val args: String? = null,
    val hidden: Boolean,
    val expected: ExerciseExpected? = null,
)

@Serializable
data class CodeExercisePublic(
    val concept: String,
    val title: String,
    val instructions: String,
    val language: String,
    val starterCode: String,
    val functionName: String? = null,
    val cases: List<ExercisePublicCase>,
)

@Serializable
data class ExerciseCaseRun(
    val stdout: String,
    val stderr: String? = null,
    val returned: String? = null,
    val error: String? = null,
)

@Serializable
data class CodeExerciseAnswer(
    val code: String,
    val results: List<ExerciseCaseRun>,
)

@Serializable
data class CodeExerciseCaseGrade(
    val passed: Boolean,
)

@Serializable
data class CodeExerciseGrade(
    val correct: Boolean,
    val passed: Int,
    val total: Int,
    val cases: List<CodeExerciseCaseGrade>,
)

@Serializable
data class CodeExerciseAttempt(
    val answer: CodeExerciseAnswer,
    val grade: CodeExerciseGrade,
    val createdAt: String,
)

@Serializable
data class CodeExerciseArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "code_exercise",
    override val version: Int = 1,
    val spec: CodeExercisePublic,
    val latestAttempt: CodeExerciseAttempt? = null,
) : ArtifactView

// ---------------------------------------------------------------------------
// code_walkthrough
// ---------------------------------------------------------------------------

@Serializable
data class CodeWalkthroughStep(
    val explanation: String,
    val label: String? = null,
    val lines: List<Int>? = null,
    val variables: List<TraceVariable>,
    val output: String,
)

@Serializable
data class CodeWalkthroughSpec(
    val title: String,
    val code: TraceCode,
    val steps: List<CodeWalkthroughStep>,
)

@Serializable
data class CodeWalkthroughArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "code_walkthrough",
    override val version: Int = 1,
    val spec: CodeWalkthroughSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// composition
// ---------------------------------------------------------------------------

@Serializable
data class CompositionProperty(
    val name: String,
    val value: JsonPrimitive,
)

@Serializable
data class CompositionBlock(
    val type: String,
    val text: String? = null,
    val language: String? = null,
    val code: String? = null,
    val source: String? = null,
)

@Serializable
data class CompositionGroup(
    val id: String,
    val label: String,
    val ordered: Boolean,
)

@Serializable
data class CompositionEntity(
    val id: String,
    val label: String,
    val properties: List<CompositionProperty>,
    val body: List<CompositionBlock>? = null,
)

@Serializable
data class CompositionConnection(
    val id: String,
    val from: String,
    val to: String,
    val label: String? = null,
)

@Serializable
data class CompositionPlacement(
    val groupId: String,
    val entityIds: List<String>,
)

@Serializable
data class CompositionEntityState(
    val entityId: String,
    val properties: List<CompositionProperty>,
)

@Serializable
data class CompositionEmphasis(
    val entityId: String,
    val tone: String,
)

@Serializable
data class CompositionCallout(
    val entityId: String,
    val text: String,
)

@Serializable
data class CompositionStep(
    val label: String? = null,
    val explanation: String,
    val placements: List<CompositionPlacement>,
    val hidden: List<String>,
    val connections: List<String>,
    val state: List<CompositionEntityState>? = null,
    val emphasis: List<CompositionEmphasis>? = null,
    val callouts: List<CompositionCallout>? = null,
)

@Serializable
data class CompositionSpec(
    val title: String,
    val groups: List<CompositionGroup>,
    val entities: List<CompositionEntity>,
    val connections: List<CompositionConnection>,
    val steps: List<CompositionStep>,
)

@Serializable
data class CompositionArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "composition",
    override val version: Int = 1,
    val spec: CompositionSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// flashcard_deck
// ---------------------------------------------------------------------------

@Serializable
data class Flashcard(
    val id: String,
    val front: String,
    val back: String,
    val concept: String? = null,
)

@Serializable
data class FlashcardDeckSpec(
    val title: String,
    val cards: List<Flashcard>,
)

@Serializable
data class FlashcardDeckArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "flashcard_deck",
    override val version: Int = 1,
    val spec: FlashcardDeckSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// graph
// ---------------------------------------------------------------------------

@Serializable
data class GraphNode(
    val id: String,
    val label: String? = null,
)

@Serializable
data class GraphEdge(
    val from: String,
    val to: String,
    val side: String? = null,
    val weight: Double? = null,
    val label: String? = null,
)

@Serializable
data class GraphNodeState(
    val id: String,
    val tone: String? = null,
)

@Serializable
data class GraphEdgeState(
    val from: String,
    val to: String,
    val nth: Int? = null,
    val tone: String? = null,
)

@Serializable
data class GraphStep(
    val explanation: String,
    val nodeStates: List<GraphNodeState>? = null,
    val edgeStates: List<GraphEdgeState>? = null,
    val variables: List<TraceVariable>? = null,
)

@Serializable
data class GraphSpec(
    val title: String,
    val directed: Boolean,
    val kind: String? = null,
    val nodes: List<GraphNode>,
    val edges: List<GraphEdge>,
    val steps: List<GraphStep>? = null,
)

@Serializable
data class GraphArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "graph",
    override val version: Int = 1,
    val spec: GraphSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// interview_context
// ---------------------------------------------------------------------------

@Serializable
data class InterviewContextSpec(
    val question: String,
)

@Serializable
data class InterviewContextAnswer(
    val text: String? = null,
    val skipped: Boolean? = null,
)

@Serializable
data class InterviewContextGrade(
    val result: String,
)

@Serializable
data class InterviewContextAttempt(
    val answer: InterviewContextAnswer,
    val grade: InterviewContextGrade,
    val createdAt: String,
)

@Serializable
data class InterviewContextArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "interview_context",
    override val version: Int = 1,
    val spec: InterviewContextSpec,
    val latestAttempt: InterviewContextAttempt? = null,
) : ArtifactView

// ---------------------------------------------------------------------------
// multiple_choice
// ---------------------------------------------------------------------------

@Serializable
data class PublicChoiceOption(
    val text: String,
)

@Serializable
data class MultipleChoicePublic(
    val concept: String,
    val question: String,
    val options: List<PublicChoiceOption>,
)

@Serializable
data class MultipleChoiceAnswer(
    val optionIndex: Int,
)

@Serializable
data class MultipleChoiceGrade(
    val correct: Boolean,
    val correctOptionIndex: Int,
    val explanation: String,
    val feedback: String? = null,
)

@Serializable
data class MultipleChoiceAttempt(
    val answer: MultipleChoiceAnswer,
    val grade: MultipleChoiceGrade,
    val createdAt: String,
)

@Serializable
data class MultipleChoiceArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "multiple_choice",
    override val version: Int = 1,
    val spec: MultipleChoicePublic,
    val latestAttempt: MultipleChoiceAttempt? = null,
) : ArtifactView

// ---------------------------------------------------------------------------
// placement_question
// ---------------------------------------------------------------------------

@Serializable
data class PlacementQuestionPublic(
    val concept: String,
    val question: String,
    val options: List<PublicChoiceOption>,
)

@Serializable
data class PlacementAnswer(
    val optionIndex: Int? = null,
    val unsure: Boolean? = null,
    val skipped: Boolean? = null,
)

@Serializable
data class PlacementGrade(
    val result: String,
    val correctOptionIndex: Int,
    val explanation: String,
)

@Serializable
data class PlacementAttempt(
    val answer: PlacementAnswer,
    val grade: PlacementGrade,
    val createdAt: String,
)

@Serializable
data class PlacementQuestionArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "placement_question",
    override val version: Int = 1,
    val spec: PlacementQuestionPublic,
    val latestAttempt: PlacementAttempt? = null,
) : ArtifactView

// ---------------------------------------------------------------------------
// project_milestone
// ---------------------------------------------------------------------------

@Serializable
data class MilestonePublicCase(
    val name: String,
    val input: String,
    val compare: String,
    val expected: String,
    val withdrawn: Boolean? = null,
)

@Serializable
data class MilestoneDisputeBefore(
    val input: String,
    val expected: String,
)

@Serializable
data class MilestoneDispute(
    val id: String,
    val target: String,
    val caseIndex: Int? = null,
    val caseName: String? = null,
    val reason: String,
    val outcome: String,
    val explanation: String,
    val before: MilestoneDisputeBefore? = null,
    val createdAt: String,
)

@Serializable
data class ProjectMilestonePublic(
    val concept: String,
    val title: String,
    val spec: String,
    val outputFormat: String,
    val checkType: String,
    val reviewFocus: String? = null,
    val cases: List<MilestonePublicCase>,
    val disputes: List<MilestoneDispute>,
)

@Serializable
data class MilestoneCaseResult(
    val stdout: String,
    val truncated: Boolean? = null,
    val stderr: String? = null,
    val exitCode: Int? = null,
    val error: String? = null,
)

@Serializable
data class MilestoneSkippedFile(
    val path: String,
    val reason: String,
)

@Serializable
data class MilestoneCheckView(
    val results: List<MilestoneCaseResult>,
    val files: List<String>,
    val skipped: List<MilestoneSkippedFile>? = null,
    val source: String? = null,
)

@Serializable
data class MilestoneCaseGrade(
    val passed: Boolean,
    val case: Int? = null,
)

@Serializable
data class MilestoneGrade(
    val correct: Boolean,
    val passed: Int,
    val total: Int,
    val cases: List<MilestoneCaseGrade>,
)

@Serializable
data class MilestoneAttempt(
    val answer: MilestoneCheckView,
    val grade: MilestoneGrade,
    val createdAt: String,
)

@Serializable
data class ReviewCriterion(
    val passed: Boolean,
    val note: String,
)

@Serializable
data class MilestoneReview(
    val noHardCodedOutputs: ReviewCriterion,
    val concept: ReviewCriterion,
    val quality: ReviewCriterion,
    val summary: String,
    val suggestions: List<String>,
    val approved: Boolean,
    val judgedBy: String,
    val model: String,
)

@Serializable
data class MilestoneReviewAttempt(
    val review: MilestoneReview,
    val createdAt: String,
)

@Serializable
data class ProjectMilestoneArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "project_milestone",
    override val version: Int = 1,
    val spec: ProjectMilestonePublic,
    val latestAttempt: MilestoneAttempt? = null,
    val latestReview: MilestoneReviewAttempt? = null,
    val passed: Boolean? = null,
) : ArtifactView

// ---------------------------------------------------------------------------
// set_diagram
// ---------------------------------------------------------------------------

@Serializable
data class SetDiagramSet(
    val id: String,
    val label: String,
)

@Serializable
data class SetDiagramRegion(
    @SerialName("in") val inside: List<String>,
    val elements: List<JsonPrimitive>,
    val count: Int? = null,
)

@Serializable
data class SetDiagramHighlight(
    @SerialName("in") val inside: List<String>,
    val tone: String? = null,
)

@Serializable
data class SetDiagramStep(
    val explanation: String,
    val highlights: List<SetDiagramHighlight>? = null,
    val variables: List<TraceVariable>? = null,
)

@Serializable
data class SetDiagramSpec(
    val title: String,
    val sets: List<SetDiagramSet>,
    val universe: String? = null,
    val regions: List<SetDiagramRegion>,
    val steps: List<SetDiagramStep>? = null,
)

@Serializable
data class SetDiagramArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "set_diagram",
    override val version: Int = 1,
    val spec: SetDiagramSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// table
// ---------------------------------------------------------------------------

@Serializable
data class TableHighlight(
    val row: Int? = null,
    val column: Int? = null,
    val tone: String? = null,
)

@Serializable
data class TableCellChange(
    val row: Int,
    val column: Int,
    val value: JsonPrimitive,
)

@Serializable
data class TableStep(
    val explanation: String,
    val highlight: List<TableHighlight>? = null,
    val cells: List<TableCellChange>? = null,
)

@Serializable
data class TableSpec(
    val title: String,
    val columns: List<String>,
    val rows: List<List<JsonPrimitive>>,
    val rowHeaders: List<String>? = null,
    val steps: List<TableStep>? = null,
)

@Serializable
data class TableArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "table",
    override val version: Int = 1,
    val spec: TableSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// worked_steps
// ---------------------------------------------------------------------------

@Serializable
data class WorkedStep(
    val label: String? = null,
    val statement: String,
    val justification: String,
)

@Serializable
data class WorkedStepsSpec(
    val title: String,
    val goal: String? = null,
    val steps: List<WorkedStep>,
)

@Serializable
data class WorkedStepsArtifactView(
    override val id: String,
    override val createdAt: String,
    override val kind: String = "worked_steps",
    override val version: Int = 1,
    val spec: WorkedStepsSpec,
) : ArtifactView

// ---------------------------------------------------------------------------
// Forward-compatible serializer
// ---------------------------------------------------------------------------

object ArtifactViewSerializer : KSerializer<ArtifactView> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("ArtifactView")

    override fun deserialize(decoder: Decoder): ArtifactView {
        val jsonDecoder = decoder as? JsonDecoder
            ?: error("ArtifactViewSerializer requires JsonDecoder")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        val kind = obj["kind"]?.jsonPrimitive?.content.orEmpty()
        val json = jsonDecoder.json

        return when (kind) {
            "algorithm_trace" -> json.decodeFromJsonElement(AlgorithmTraceArtifactView.serializer(), obj)
            "code_exercise" -> json.decodeFromJsonElement(CodeExerciseArtifactView.serializer(), obj)
            "code_walkthrough" -> json.decodeFromJsonElement(CodeWalkthroughArtifactView.serializer(), obj)
            "composition" -> json.decodeFromJsonElement(CompositionArtifactView.serializer(), obj)
            "flashcard_deck" -> json.decodeFromJsonElement(FlashcardDeckArtifactView.serializer(), obj)
            "graph" -> json.decodeFromJsonElement(GraphArtifactView.serializer(), obj)
            "interview_context" -> json.decodeFromJsonElement(InterviewContextArtifactView.serializer(), obj)
            "multiple_choice" -> json.decodeFromJsonElement(MultipleChoiceArtifactView.serializer(), obj)
            "placement_question" -> json.decodeFromJsonElement(PlacementQuestionArtifactView.serializer(), obj)
            "project_milestone" -> json.decodeFromJsonElement(ProjectMilestoneArtifactView.serializer(), obj)
            "set_diagram" -> json.decodeFromJsonElement(SetDiagramArtifactView.serializer(), obj)
            "table" -> json.decodeFromJsonElement(TableArtifactView.serializer(), obj)
            "worked_steps" -> json.decodeFromJsonElement(WorkedStepsArtifactView.serializer(), obj)
            else -> UnknownArtifactView(
                id = obj["id"]?.jsonPrimitive?.content.orEmpty(),
                createdAt = obj["createdAt"]?.jsonPrimitive?.content.orEmpty(),
                kind = kind,
                version = obj["version"]?.jsonPrimitive?.intOrNull ?: 0,
                raw = obj,
            )
        }
    }

    override fun serialize(encoder: Encoder, value: ArtifactView) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: error("ArtifactViewSerializer requires JsonEncoder")
        val json = jsonEncoder.json
        val element = when (value) {
            is AlgorithmTraceArtifactView -> json.encodeToJsonElement(AlgorithmTraceArtifactView.serializer(), value)
            is CodeExerciseArtifactView -> json.encodeToJsonElement(CodeExerciseArtifactView.serializer(), value)
            is CodeWalkthroughArtifactView -> json.encodeToJsonElement(CodeWalkthroughArtifactView.serializer(), value)
            is CompositionArtifactView -> json.encodeToJsonElement(CompositionArtifactView.serializer(), value)
            is FlashcardDeckArtifactView -> json.encodeToJsonElement(FlashcardDeckArtifactView.serializer(), value)
            is GraphArtifactView -> json.encodeToJsonElement(GraphArtifactView.serializer(), value)
            is InterviewContextArtifactView -> json.encodeToJsonElement(InterviewContextArtifactView.serializer(), value)
            is MultipleChoiceArtifactView -> json.encodeToJsonElement(MultipleChoiceArtifactView.serializer(), value)
            is PlacementQuestionArtifactView -> json.encodeToJsonElement(PlacementQuestionArtifactView.serializer(), value)
            is ProjectMilestoneArtifactView -> json.encodeToJsonElement(ProjectMilestoneArtifactView.serializer(), value)
            is SetDiagramArtifactView -> json.encodeToJsonElement(SetDiagramArtifactView.serializer(), value)
            is TableArtifactView -> json.encodeToJsonElement(TableArtifactView.serializer(), value)
            is WorkedStepsArtifactView -> json.encodeToJsonElement(WorkedStepsArtifactView.serializer(), value)
            is UnknownArtifactView -> value.raw
        }
        jsonEncoder.encodeJsonElement(element)
    }
}
