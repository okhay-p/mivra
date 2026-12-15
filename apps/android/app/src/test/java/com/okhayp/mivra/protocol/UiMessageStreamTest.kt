package com.okhayp.mivra.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class UiMessageStreamTest {

    @Test
    fun parsesAllSupportedChunkTypesAndSentinel() {
        assertNull(UiMessageStreamParser.parse("   "))
        assertEquals(UiMessageStreamChunk.Done, UiMessageStreamParser.parse("[DONE]"))

        val start = assertIs<UiMessageStreamChunk.Start>(
            UiMessageStreamParser.parse("""{"type":"start","messageId":"msg-1","messageMetadata":{"model":"openai:gpt-6-luna"}}"""),
        )
        assertEquals("msg-1", start.messageId)
        assertEquals("openai:gpt-6-luna", start.messageMetadata?.model)

        assertEquals(UiMessageStreamChunk.StartStep, UiMessageStreamParser.parse("""{"type":"start-step"}"""))
        assertEquals(UiMessageStreamChunk.FinishStep, UiMessageStreamParser.parse("""{"type":"finish-step"}"""))
        assertEquals(UiMessageStreamChunk.ResetStep, UiMessageStreamParser.parse("""{"type":"reset-step"}"""))
        assertEquals(UiMessageStreamChunk.TextStart("text-1"), UiMessageStreamParser.parse("""{"type":"text-start","id":"text-1"}"""))
        assertEquals(UiMessageStreamChunk.TextDelta("text-1", "Hello"), UiMessageStreamParser.parse("""{"type":"text-delta","id":"text-1","delta":"Hello"}"""))
        assertEquals(UiMessageStreamChunk.TextEnd("text-1"), UiMessageStreamParser.parse("""{"type":"text-end","id":"text-1"}"""))
        assertEquals(UiMessageStreamChunk.ReasoningStart("r-1"), UiMessageStreamParser.parse("""{"type":"reasoning-start","id":"r-1"}"""))
        assertEquals(UiMessageStreamChunk.ReasoningDelta("r-1", "Think"), UiMessageStreamParser.parse("""{"type":"reasoning-delta","id":"r-1","delta":"Think"}"""))
        assertEquals(UiMessageStreamChunk.ReasoningEnd("r-1"), UiMessageStreamParser.parse("""{"type":"reasoning-end","id":"r-1"}"""))
        assertEquals(UiMessageStreamChunk.Finish("stop"), UiMessageStreamParser.parse("""{"type":"finish","finishReason":"stop"}"""))
        assertEquals(UiMessageStreamChunk.Abort, UiMessageStreamParser.parse("""{"type":"abort"}"""))

        val err = assertIs<UiMessageStreamChunk.Error>(
            UiMessageStreamParser.parse("""{"type":"error","errorText":"Provider timed out"}"""),
        )
        assertEquals("Provider timed out", err.errorText)

        val unknown = assertIs<UiMessageStreamChunk.Unknown>(
            UiMessageStreamParser.parse("""{"type":"future-chunk-v9","foo":"bar"}"""),
        )
        assertEquals("future-chunk-v9", unknown.type)

        assertIs<UiMessageStreamChunk.Error>(UiMessageStreamParser.parse("{not-json"))
    }

    @Test
    fun parsesDataArtifactChunkForKnownAndFutureKinds() {
        val knownChunk = assertIs<UiMessageStreamChunk.DataArtifact>(
            UiMessageStreamParser.parse(
                """
                {
                  "type": "data-artifact",
                  "id": "art-1",
                  "data": {
                    "id": "art-1",
                    "createdAt": "2026-12-16T00:00:00.000Z",
                    "kind": "multiple_choice",
                    "version": 1,
                    "spec": {
                      "concept": "limits",
                      "question": "What is ${'$'}\\lim_{x \\to 0} \\frac{\\sin x}{x}${'$'}?",
                      "options": [{"text": "1"}, {"text": "0"}]
                    }
                  }
                }
                """.trimIndent(),
            ),
        )
        assertEquals("art-1", knownChunk.id)
        val mc = assertIs<MultipleChoiceArtifactView>(knownChunk.data)
        assertEquals("limits", mc.spec.concept)

        val futureChunk = assertIs<UiMessageStreamChunk.DataArtifact>(
            UiMessageStreamParser.parse(
                """
                {
                  "type": "data-artifact",
                  "id": "art-future",
                  "data": {
                    "id": "art-future",
                    "createdAt": "2026-12-16T00:00:00.000Z",
                    "kind": "future_widget",
                    "version": 1,
                    "spec": {"title": "New"}
                  }
                }
                """.trimIndent(),
            ),
        )
        assertIs<UnknownArtifactView>(futureChunk.data)
    }

    @Test
    fun accumulatorFoldsReasoningTextArtifactAndFinish() {
        val acc = StreamingMessageAccumulator(initialMessageId = "temp-1")

        acc.apply(UiMessageStreamChunk.Start("msg-42", UiMessageMetadata(model = "google:gemini-4-neon")))
        acc.apply(UiMessageStreamChunk.StartStep)
        acc.apply(UiMessageStreamChunk.ReasoningStart("r-1"))
        acc.apply(UiMessageStreamChunk.ReasoningDelta("r-1", "Step 1. "))
        acc.apply(UiMessageStreamChunk.ReasoningDelta("r-1", "Step 2."))
        acc.apply(UiMessageStreamChunk.ReasoningEnd("r-1"))
        acc.apply(UiMessageStreamChunk.TextStart("t-1"))
        acc.apply(UiMessageStreamChunk.TextDelta("t-1", "Answer: "))
        val mid = acc.apply(UiMessageStreamChunk.TextDelta("t-1", "\$x^2\$"))

        assertTrue(mid.isStreaming)
        assertEquals("msg-42", mid.message.id)
        assertEquals("google:gemini-4-neon", mid.message.metadata?.model)
        assertEquals(3, mid.message.parts.size)
        val reasoningPart = assertIs<UiMessagePart.Reasoning>(mid.message.parts[1])
        assertEquals("Step 1. Step 2.", reasoningPart.text)
        assertEquals("done", reasoningPart.state)
        val textPart = assertIs<UiMessagePart.Text>(mid.message.parts[2])
        assertEquals("Answer: \$x^2\$", textPart.text)
        assertEquals("streaming", textPart.state)

        val done = acc.apply(UiMessageStreamChunk.Finish("stop"))
        assertFalse(done.isStreaming)
        assertEquals("stop", done.finishReason)
        val finalizedText = assertIs<UiMessagePart.Text>(done.message.parts[2])
        assertEquals("done", finalizedText.state)
    }

    @Test
    fun accumulatorResetStepDropsPartsAfterLastStepStart() {
        val acc = StreamingMessageAccumulator(initialMessageId = "temp-2")
        acc.apply(UiMessageStreamChunk.StartStep)
        acc.apply(UiMessageStreamChunk.TextDelta("t-1", "Kept"))
        acc.apply(UiMessageStreamChunk.StartStep)
        acc.apply(UiMessageStreamChunk.TextDelta("t-2", "Discarded"))
        val snap = acc.apply(UiMessageStreamChunk.ResetStep)

        assertEquals(3, snap.message.parts.size)
        val kept = assertIs<UiMessagePart.Text>(snap.message.parts[1])
        assertEquals("Kept", kept.text)
        assertIs<UiMessagePart.StepStart>(snap.message.parts[2])
    }

    @Test
    fun accumulatorScopesReusedTextIdsAfterArtifactInOrder() {
        val acc = StreamingMessageAccumulator(initialMessageId = "temp-3")
        acc.apply(UiMessageStreamChunk.TextStart("text-1"))
        acc.apply(UiMessageStreamChunk.TextDelta("text-1", "Before card"))
        acc.apply(UiMessageStreamChunk.TextEnd("text-1"))
        acc.apply(
            UiMessageStreamChunk.DataArtifact(
                id = "art-1",
                data = UnknownArtifactView(
                    id = "art-1",
                    createdAt = "2026-12-16T00:00:00.000Z",
                    kind = "demo",
                    version = 1,
                    raw = MivraJson.parseToJsonElement("{}").let { it as kotlinx.serialization.json.JsonObject },
                ),
            ),
        )
        acc.apply(UiMessageStreamChunk.TextStart("text-1"))
        acc.apply(UiMessageStreamChunk.TextDelta("text-1", "After card"))
        val snap = acc.apply(UiMessageStreamChunk.Finish("stop"))

        assertEquals(3, snap.message.parts.size)
        assertEquals("Before card", assertIs<UiMessagePart.Text>(snap.message.parts[0]).text)
        assertIs<UiMessagePart.DataArtifact>(snap.message.parts[1])
        assertEquals("After card", assertIs<UiMessagePart.Text>(snap.message.parts[2]).text)
    }
}
