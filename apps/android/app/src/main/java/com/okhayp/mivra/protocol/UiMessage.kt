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
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable
enum class UiMessageRole {
    @SerialName("system")
    System,

    @SerialName("user")
    User,

    @SerialName("assistant")
    Assistant,
}

@Serializable
data class UiMessageMetadata(
    val model: String? = null,
)

/**
 * Client-visible Vercel AI SDK `UIMessage` as redacted by `packages/server/src/runtime/artifacts.ts`.
 */
@Serializable
data class UiMessage(
    val id: String,
    val role: UiMessageRole,
    val metadata: UiMessageMetadata? = null,
    val parts: List<UiMessagePart>,
)

@Serializable(with = UiMessagePartSerializer::class)
sealed interface UiMessagePart {
    val type: String

    @Serializable
    data class Text(
        override val type: String = "text",
        val text: String,
        val state: String? = null,
    ) : UiMessagePart

    @Serializable
    data class Reasoning(
        override val type: String = "reasoning",
        val text: String,
        val state: String? = null,
    ) : UiMessagePart

    @Serializable
    data class StepStart(
        override val type: String = "step-start",
    ) : UiMessagePart

    @Serializable
    data class DataArtifact(
        override val type: String = "data-artifact",
        val id: String? = null,
        val data: ArtifactView,
    ) : UiMessagePart

    data class Unknown(
        override val type: String,
        val raw: JsonObject,
    ) : UiMessagePart
}

object UiMessagePartSerializer : KSerializer<UiMessagePart> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("UiMessagePart")

    override fun deserialize(decoder: Decoder): UiMessagePart {
        val jsonDecoder = decoder as? JsonDecoder
            ?: error("UiMessagePartSerializer requires JsonDecoder")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        val type = obj["type"]?.jsonPrimitive?.content.orEmpty()
        val json = jsonDecoder.json

        return when (type) {
            "text" -> json.decodeFromJsonElement(UiMessagePart.Text.serializer(), obj)
            "reasoning" -> json.decodeFromJsonElement(UiMessagePart.Reasoning.serializer(), obj)
            "step-start" -> json.decodeFromJsonElement(UiMessagePart.StepStart.serializer(), obj)
            "data-artifact" -> json.decodeFromJsonElement(UiMessagePart.DataArtifact.serializer(), obj)
            else -> UiMessagePart.Unknown(type = type, raw = obj)
        }
    }

    override fun serialize(encoder: Encoder, value: UiMessagePart) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: error("UiMessagePartSerializer requires JsonEncoder")
        val json = kotlinx.serialization.json.Json(jsonEncoder.json) {
            encodeDefaults = true
        }
        val element = when (value) {
            is UiMessagePart.Text -> json.encodeToJsonElement(UiMessagePart.Text.serializer(), value)
            is UiMessagePart.Reasoning -> json.encodeToJsonElement(UiMessagePart.Reasoning.serializer(), value)
            is UiMessagePart.StepStart -> json.encodeToJsonElement(UiMessagePart.StepStart.serializer(), value)
            is UiMessagePart.DataArtifact -> json.encodeToJsonElement(UiMessagePart.DataArtifact.serializer(), value)
            is UiMessagePart.Unknown -> value.raw
        }
        jsonEncoder.encodeJsonElement(element)
    }
}
