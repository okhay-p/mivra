package com.okhayp.mivra.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Redacted Vercel AI SDK (`ai` v7) `UIMessage` SSE stream chunks emitted by `/api/sessions/{id}/chat`
 * (see `packages/server/src/runtime/artifacts.ts` and ADR-020).
 */
sealed interface UiMessageStreamChunk {
    data object Done : UiMessageStreamChunk

    data class Start(
        val messageId: String? = null,
        val messageMetadata: UiMessageMetadata? = null,
    ) : UiMessageStreamChunk

    data class Finish(
        val finishReason: String? = null,
    ) : UiMessageStreamChunk

    data object Abort : UiMessageStreamChunk

    data class Error(
        val errorText: String,
    ) : UiMessageStreamChunk

    data object StartStep : UiMessageStreamChunk
    data object FinishStep : UiMessageStreamChunk
    data object ResetStep : UiMessageStreamChunk

    data class TextStart(val id: String) : UiMessageStreamChunk
    data class TextDelta(val id: String, val delta: String) : UiMessageStreamChunk
    data class TextEnd(val id: String) : UiMessageStreamChunk

    data class ReasoningStart(val id: String) : UiMessageStreamChunk
    data class ReasoningDelta(val id: String, val delta: String) : UiMessageStreamChunk
    data class ReasoningEnd(val id: String) : UiMessageStreamChunk

    data class DataArtifact(
        val id: String?,
        val data: ArtifactView,
    ) : UiMessageStreamChunk

    data class Unknown(val type: String) : UiMessageStreamChunk
}

object UiMessageStreamParser {
    private const val DONE_SENTINEL = "[DONE]"

    /**
     * Parses a single SSE `data:` payload into a [UiMessageStreamChunk], or `null` for blank payloads.
     * Unknown chunk types return [UiMessageStreamChunk.Unknown] for forward compatibility.
     */
    fun parse(rawData: String): UiMessageStreamChunk? {
        val trimmed = rawData.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed == DONE_SENTINEL) return UiMessageStreamChunk.Done

        val obj: JsonObject = try {
            MivraJson.parseToJsonElement(trimmed).jsonObject
        } catch (_: Exception) {
            return UiMessageStreamChunk.Error("Received a malformed stream event from server.")
        }

        val type = obj["type"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: return UiMessageStreamChunk.Unknown("missing-type")

        return when (type) {
            "start" -> {
                val messageId = obj["messageId"]?.jsonPrimitive?.contentOrNull
                val metadata = obj["messageMetadata"]?.let { element ->
                    try {
                        MivraJson.decodeFromJsonElement(UiMessageMetadata.serializer(), element)
                    } catch (_: Exception) {
                        null
                    }
                }
                UiMessageStreamChunk.Start(messageId = messageId, messageMetadata = metadata)
            }
            "finish" -> UiMessageStreamChunk.Finish(
                finishReason = obj["finishReason"]?.jsonPrimitive?.contentOrNull,
            )
            "abort" -> UiMessageStreamChunk.Abort
            "error" -> UiMessageStreamChunk.Error(
                errorText = obj["errorText"]?.jsonPrimitive?.contentOrNull
                    ?.takeIf { it.isNotBlank() }
                    ?: "The model request failed.",
            )
            "start-step" -> UiMessageStreamChunk.StartStep
            "finish-step" -> UiMessageStreamChunk.FinishStep
            "reset-step" -> UiMessageStreamChunk.ResetStep
            "text-start" -> {
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "text-default"
                UiMessageStreamChunk.TextStart(id = id)
            }
            "text-delta" -> {
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "text-default"
                val delta = obj["delta"]?.jsonPrimitive?.contentOrNull.orEmpty()
                UiMessageStreamChunk.TextDelta(id = id, delta = delta)
            }
            "text-end" -> {
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "text-default"
                UiMessageStreamChunk.TextEnd(id = id)
            }
            "reasoning-start" -> {
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "reasoning-default"
                UiMessageStreamChunk.ReasoningStart(id = id)
            }
            "reasoning-delta" -> {
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "reasoning-default"
                val delta = obj["delta"]?.jsonPrimitive?.contentOrNull.orEmpty()
                UiMessageStreamChunk.ReasoningDelta(id = id, delta = delta)
            }
            "reasoning-end" -> {
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "reasoning-default"
                UiMessageStreamChunk.ReasoningEnd(id = id)
            }
            "data-artifact" -> {
                val dataElement = obj["data"] ?: return UiMessageStreamChunk.Unknown("data-artifact")
                val artifactView = try {
                    MivraJson.decodeFromJsonElement(ArtifactViewSerializer, dataElement)
                } catch (_: Exception) {
                    return UiMessageStreamChunk.Unknown("data-artifact")
                }
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: artifactView.id
                UiMessageStreamChunk.DataArtifact(id = id, data = artifactView)
            }
            else -> UiMessageStreamChunk.Unknown(type = type)
        }
    }
}

data class StreamingMessageSnapshot(
    val message: UiMessage,
    val isStreaming: Boolean,
    val finishReason: String? = null,
    val isAborted: Boolean = false,
    val errorText: String? = null,
)

/**
 * Incrementally folds [UiMessageStreamChunk] events into a client-visible assistant [UiMessage].
 */
class StreamingMessageAccumulator(
    initialMessageId: String,
    initialMetadata: UiMessageMetadata? = null,
) {
    private sealed interface Entry {
        data class TextEntry(
            val streamId: String,
            val builder: StringBuilder = StringBuilder(),
            var state: String = "streaming",
        ) : Entry

        data class ReasoningEntry(
            val streamId: String,
            val builder: StringBuilder = StringBuilder(),
            var state: String = "streaming",
        ) : Entry

        data object StepStartEntry : Entry

        data class ArtifactEntry(
            val id: String?,
            val view: ArtifactView,
        ) : Entry
    }

    private var messageId: String = initialMessageId
    private var metadata: UiMessageMetadata? = initialMetadata
    private val entries = mutableListOf<Entry>()
    private val textIndexById = mutableMapOf<String, Int>()
    private val reasoningIndexById = mutableMapOf<String, Int>()
    private var isStreaming: Boolean = true
    private var finishReason: String? = null
    private var isAborted: Boolean = false
    private var errorText: String? = null

    fun apply(chunk: UiMessageStreamChunk): StreamingMessageSnapshot {
        when (chunk) {
            is UiMessageStreamChunk.Start -> {
                chunk.messageId?.takeIf { it.isNotBlank() }?.let { messageId = it }
                if (chunk.messageMetadata != null) metadata = chunk.messageMetadata
            }
            UiMessageStreamChunk.StartStep -> {
                textIndexById.clear()
                reasoningIndexById.clear()
                entries.add(Entry.StepStartEntry)
            }
            UiMessageStreamChunk.FinishStep -> {
                // Step boundary closed; keep accumulated parts.
            }
            UiMessageStreamChunk.ResetStep -> {
                val lastStepIndex = entries.indexOfLast { it is Entry.StepStartEntry }
                if (lastStepIndex >= 0) {
                    while (entries.size > lastStepIndex + 1) {
                        entries.removeAt(entries.lastIndex)
                    }
                } else {
                    entries.clear()
                }
                rebuildPartIndices()
            }
            is UiMessageStreamChunk.TextStart -> {
                ensureTextEntry(chunk.id)
            }
            is UiMessageStreamChunk.TextDelta -> {
                val entry = ensureTextEntry(chunk.id)
                entry.builder.append(chunk.delta)
            }
            is UiMessageStreamChunk.TextEnd -> {
                textIndexById.remove(chunk.id)?.let { idx ->
                    (entries[idx] as? Entry.TextEntry)?.state = "done"
                }
            }
            is UiMessageStreamChunk.ReasoningStart -> {
                ensureReasoningEntry(chunk.id)
            }
            is UiMessageStreamChunk.ReasoningDelta -> {
                val entry = ensureReasoningEntry(chunk.id)
                entry.builder.append(chunk.delta)
            }
            is UiMessageStreamChunk.ReasoningEnd -> {
                reasoningIndexById.remove(chunk.id)?.let { idx ->
                    (entries[idx] as? Entry.ReasoningEntry)?.state = "done"
                }
            }
            is UiMessageStreamChunk.DataArtifact -> {
                textIndexById.clear()
                reasoningIndexById.clear()
                val existingIndex = entries.indexOfFirst {
                    it is Entry.ArtifactEntry && it.view.id == chunk.data.id
                }
                val entry = Entry.ArtifactEntry(id = chunk.id ?: chunk.data.id, view = chunk.data)
                if (existingIndex >= 0) {
                    entries[existingIndex] = entry
                } else {
                    entries.add(entry)
                }
            }
            is UiMessageStreamChunk.Finish -> {
                finishReason = chunk.finishReason
                finalizeStreamingParts()
                isStreaming = false
            }
            UiMessageStreamChunk.Abort -> {
                isAborted = true
                finalizeStreamingParts()
                isStreaming = false
            }
            is UiMessageStreamChunk.Error -> {
                errorText = chunk.errorText
                finalizeStreamingParts()
                isStreaming = false
            }
            UiMessageStreamChunk.Done -> {
                finalizeStreamingParts()
                isStreaming = false
            }
            is UiMessageStreamChunk.Unknown -> {
                // Ignore unknown chunk types for forward compatibility.
            }
        }
        return snapshot()
    }

    fun snapshot(): StreamingMessageSnapshot {
        val parts = entries.map { entry ->
            when (entry) {
                is Entry.TextEntry -> UiMessagePart.Text(
                    text = entry.builder.toString(),
                    state = entry.state,
                )
                is Entry.ReasoningEntry -> UiMessagePart.Reasoning(
                    text = entry.builder.toString(),
                    state = entry.state,
                )
                Entry.StepStartEntry -> UiMessagePart.StepStart()
                is Entry.ArtifactEntry -> UiMessagePart.DataArtifact(
                    id = entry.id,
                    data = entry.view,
                )
            }
        }
        return StreamingMessageSnapshot(
            message = UiMessage(
                id = messageId,
                role = UiMessageRole.Assistant,
                metadata = metadata,
                parts = parts,
            ),
            isStreaming = isStreaming,
            finishReason = finishReason,
            isAborted = isAborted,
            errorText = errorText,
        )
    }

    private fun ensureTextEntry(streamId: String): Entry.TextEntry {
        val existingIdx = textIndexById[streamId]
        if (existingIdx != null) {
            return entries[existingIdx] as Entry.TextEntry
        }
        val entry = Entry.TextEntry(streamId = streamId)
        entries.add(entry)
        textIndexById[streamId] = entries.lastIndex
        return entry
    }

    private fun ensureReasoningEntry(streamId: String): Entry.ReasoningEntry {
        val existingIdx = reasoningIndexById[streamId]
        if (existingIdx != null) {
            return entries[existingIdx] as Entry.ReasoningEntry
        }
        val entry = Entry.ReasoningEntry(streamId = streamId)
        entries.add(entry)
        reasoningIndexById[streamId] = entries.lastIndex
        return entry
    }

    private fun finalizeStreamingParts() {
        for (entry in entries) {
            when (entry) {
                is Entry.TextEntry -> entry.state = "done"
                is Entry.ReasoningEntry -> entry.state = "done"
                else -> Unit
            }
        }
    }

    private fun rebuildPartIndices() {
        textIndexById.clear()
        reasoningIndexById.clear()
        entries.forEachIndexed { index, entry ->
            when (entry) {
                is Entry.TextEntry -> if (entry.state == "streaming") textIndexById[entry.streamId] = index
                is Entry.ReasoningEntry -> if (entry.state == "streaming") reasoningIndexById[entry.streamId] = index
                else -> Unit
            }
        }
    }
}
