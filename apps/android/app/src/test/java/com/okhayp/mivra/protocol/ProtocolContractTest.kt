package com.okhayp.mivra.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class ProtocolContractTest {
    private fun loadFixture(name: String): String {
        val stream = checkNotNull(javaClass.classLoader?.getResourceAsStream("fixtures/$name")) {
            "Missing test resource fixtures/$name"
        }
        return stream.bufferedReader().use { it.readText() }
    }

    @Test
    fun `deserializes every ArtifactView fixture exported from @mivra-protocol`() {
        val raw = loadFixture("artifact-views.json")
        val views = MivraJson.decodeFromString<List<ArtifactView>>(raw)

        val expectedKinds = setOf(
            "algorithm_trace",
            "code_exercise",
            "code_walkthrough",
            "composition",
            "flashcard_deck",
            "graph",
            "interview_context",
            "multiple_choice",
            "placement_question",
            "project_milestone",
            "set_diagram",
            "table",
            "worked_steps",
        )
        assertEquals(expectedKinds, views.map { it.kind }.toSet())
        assertTrue(views.none { it is UnknownArtifactView }, "Every registered kind must map to a typed ArtifactView")

        val byKind = views.associateBy { it.kind }

        val trace = assertIs<AlgorithmTraceArtifactView>(byKind["algorithm_trace"])
        assertEquals("Binary search", trace.spec.title)
        assertEquals(2, trace.spec.steps.size)

        val exercise = assertIs<CodeExerciseArtifactView>(byKind["code_exercise"])
        assertEquals("javascript", exercise.spec.language)
        assertEquals(true, exercise.latestAttempt?.grade?.correct)

        val walkthrough = assertIs<CodeWalkthroughArtifactView>(byKind["code_walkthrough"])
        assertEquals("JSX", walkthrough.spec.code.language)

        val composition = assertIs<CompositionArtifactView>(byKind["composition"])
        assertEquals(2, composition.spec.groups.size)

        val flashcards = assertIs<FlashcardDeckArtifactView>(byKind["flashcard_deck"])
        assertEquals(2, flashcards.spec.cards.size)

        val graph = assertIs<GraphArtifactView>(byKind["graph"])
        assertEquals("tree", graph.spec.kind)
        assertEquals(3, graph.spec.nodes.size)

        val interview = assertIs<InterviewContextArtifactView>(byKind["interview_context"])
        assertEquals("answered", interview.latestAttempt?.grade?.result)

        val mc = assertIs<MultipleChoiceArtifactView>(byKind["multiple_choice"])
        assertEquals(0, mc.latestAttempt?.grade?.correctOptionIndex)

        val placement = assertIs<PlacementQuestionArtifactView>(byKind["placement_question"])
        assertEquals("unsure", placement.latestAttempt?.grade?.result)

        val milestone = assertIs<ProjectMilestoneArtifactView>(byKind["project_milestone"])
        assertEquals(true, milestone.passed)
        assertEquals(true, milestone.latestReview?.review?.approved)
        assertEquals("disp-1", milestone.spec.disputes.single().id)
        assertEquals("basic", milestone.spec.disputes.single().caseName)

        val setDiagram = assertIs<SetDiagramArtifactView>(byKind["set_diagram"])
        assertEquals(listOf("a", "b"), setDiagram.spec.regions[1].inside)

        val table = assertIs<TableArtifactView>(byKind["table"])
        assertEquals(3, table.spec.columns.size)

        val worked = assertIs<WorkedStepsArtifactView>(byKind["worked_steps"])
        assertEquals("Base case", worked.spec.steps.first().label)
    }

    @Test
    fun `deserializes UIMessage fixtures including forward-compatible unknown parts and artifacts`() {
        val raw = loadFixture("ui-messages.json")
        val messages = MivraJson.decodeFromString<List<UiMessage>>(raw)

        assertEquals(3, messages.size)

        val userMsg = messages[0]
        assertEquals(UiMessageRole.User, userMsg.role)
        val userText = assertIs<UiMessagePart.Text>(userMsg.parts.single())
        assertEquals("Quiz me on binary search.", userText.text)

        val assistantMsg = messages[1]
        assertEquals(UiMessageRole.Assistant, assistantMsg.role)
        assertEquals("openai/gpt-5", assistantMsg.metadata?.model)
        assertIs<UiMessagePart.StepStart>(assistantMsg.parts[0])
        assertIs<UiMessagePart.Reasoning>(assistantMsg.parts[1])
        assertIs<UiMessagePart.Text>(assistantMsg.parts[2])
        val artifactPart = assertIs<UiMessagePart.DataArtifact>(assistantMsg.parts[3])
        assertIs<MultipleChoiceArtifactView>(artifactPart.data)

        val futureMsg = messages[2]
        val unknownPart = assertIs<UiMessagePart.Unknown>(futureMsg.parts[0])
        assertEquals("future-part-type", unknownPart.type)
        val futureArtifactPart = assertIs<UiMessagePart.DataArtifact>(futureMsg.parts[1])
        val unknownArtifact = assertIs<UnknownArtifactView>(futureArtifactPart.data)
        assertEquals("future_interactive_widget", unknownArtifact.kind)
        assertEquals("art-future-kind", unknownArtifact.id)
    }
}
