package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class SessionSummary(
    val id: String,
    val title: String,
    val createdAt: String,
    val updatedAt: String,
    val courseId: String? = null,
    val icon: String? = null,
    val roadmapId: String? = null,
    val roadmapNodeId: String? = null,
)

@Serializable
data class ModelSelection(
    val model: String,
    val effort: String? = null,
)

@Serializable
data class CatalogModelPrice(
    val input: Double,
    val output: Double,
)

@Serializable
data class CatalogModelReasoning(
    val efforts: List<String> = emptyList(),
    val defaultEffort: String? = null,
)

@Serializable
data class CatalogModel(
    val id: String,
    val name: String,
    val contextLength: Int? = null,
    val price: CatalogModelPrice? = null,
    val reasoning: CatalogModelReasoning? = null,
    val verification: String? = null,
)

@Serializable
data class CustomProviderName(
    val id: String,
    val name: String,
    val removed: Boolean = false,
)

@Serializable
data class ModelPickerState(
    val current: ModelSelection,
    val recent: List<String> = emptyList(),
    val pinned: List<String> = emptyList(),
    val suggested: List<String> = emptyList(),
    val models: List<CatalogModel> = emptyList(),
    val catalog: String = "fresh",
    val providers: List<CustomProviderName> = emptyList(),
    val unavailable: String? = null,
)

sealed interface ApiResult<out T> {
    data class Success<T>(
        val data: T,
        val fromCache: Boolean = false,
    ) : ApiResult<T>
    data class Failure(
        val message: String,
        val statusCode: Int? = null,
        val isAuthError: Boolean = false,
    ) : ApiResult<Nothing>
}

sealed interface ChatStreamEvent {
    data class ContinuationOpened(
        val stopId: String? = null,
        val errorHeader: String? = null,
    ) : ChatStreamEvent
    data class Chunk(val chunk: UiMessageStreamChunk) : ChatStreamEvent
    data class Failure(
        val message: String,
        val statusCode: Int? = null,
        val isAuthError: Boolean = false,
    ) : ChatStreamEvent
    data object Closed : ChatStreamEvent
}

interface MivraChatClient {
    suspend fun listSessions(connection: ServerConnection): ApiResult<List<SessionSummary>>
    suspend fun createSession(connection: ServerConnection, title: String? = null): ApiResult<SessionSummary>
    suspend fun renameSession(connection: ServerConnection, sessionId: String, title: String): ApiResult<SessionSummary>
    suspend fun deleteSession(connection: ServerConnection, sessionId: String): ApiResult<Unit>
    suspend fun listMessages(connection: ServerConnection, sessionId: String): ApiResult<List<UiMessage>>
    suspend fun stopChat(connection: ServerConnection, sessionId: String, messageId: String): ApiResult<Unit>
    suspend fun listModels(connection: ServerConnection): ApiResult<ModelPickerState>
    suspend fun selectModel(connection: ServerConnection, selection: ModelSelection): ApiResult<ModelSelection>
    fun streamChat(connection: ServerConnection, sessionId: String, userMessage: UiMessage): Flow<ChatStreamEvent>
    suspend fun submitArtifactAttempt(
        connection: ServerConnection,
        artifactId: String,
        answer: JsonElement,
    ): ApiResult<ArtifactView> = ApiResult.Failure("Artifact submission is not supported.")

    fun streamContinuation(
        connection: ServerConnection,
        sessionId: String,
    ): Flow<ChatStreamEvent> = flowOf(ChatStreamEvent.Closed)

    suspend fun getFlashcardSchedule(
        connection: ServerConnection,
        artifactId: String,
    ): ApiResult<FlashcardDeckSchedule> = ApiResult.Failure("Flashcard schedules are not supported.")

    suspend fun rateFlashcard(
        connection: ServerConnection,
        artifactId: String,
        cardId: String,
        rating: String,
    ): ApiResult<FlashcardSchedule> = ApiResult.Failure("Flashcard rating is not supported.")
}
