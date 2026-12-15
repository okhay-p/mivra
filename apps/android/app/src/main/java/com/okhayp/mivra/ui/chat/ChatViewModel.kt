package com.okhayp.mivra.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ChatStreamEvent
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.data.ModelSelection
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.protocol.StreamingMessageAccumulator
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessageMetadata
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ChatUiState(
    val sessionId: String = "",
    val sessionTitle: String = "Chat",
    val isLoadingMessages: Boolean = true,
    val messages: List<UiMessage> = emptyList(),
    val streamingMessage: UiMessage? = null,
    val isStreaming: Boolean = false,
    val composerText: String = "",
    val errorMessage: String? = null,
    val modelPicker: ModelPickerState? = null,
    val isLoadingModels: Boolean = false,
    val isUpdatingModel: Boolean = false,
    val isModelPickerOpen: Boolean = false,
)

class ChatViewModel(
    private val apiClient: MivraChatClient,
    private val idGenerator: () -> String = { UUID.randomUUID().toString() },
) : ViewModel() {

    private val _uiState = MutableStateFlow(ChatUiState())
    val uiState: StateFlow<ChatUiState> = _uiState.asStateFlow()

    private var connection: ServerConnection? = null
    private var loadMessagesJob: Job? = null
    private var loadModelsJob: Job? = null
    private var streamJob: Job? = null
    private var activeUserMessageId: String? = null

    fun openSession(connection: ServerConnection, session: SessionSummary) {
        val sameSession = this.connection == connection && _uiState.value.sessionId == session.id
        this.connection = connection
        if (sameSession) {
            _uiState.update { it.copy(sessionTitle = session.title) }
            return
        }

        streamJob?.cancel()
        streamJob = null
        activeUserMessageId = null

        _uiState.update { state ->
            state.copy(
                sessionId = session.id,
                sessionTitle = session.title,
                isLoadingMessages = true,
                messages = emptyList(),
                streamingMessage = null,
                isStreaming = false,
                composerText = "",
                errorMessage = null,
            )
        }
        loadMessages(session.id)
        loadModels()
    }

    fun onComposerChanged(text: String) {
        _uiState.update { it.copy(composerText = text) }
    }

    fun sendMessage() {
        val conn = connection ?: return
        val current = _uiState.value
        val sessionId = current.sessionId
        val text = current.composerText.trim()
        if (sessionId.isEmpty() || text.isEmpty() || current.isStreaming) return

        val userMessageId = idGenerator()
        val userMessage = UiMessage(
            id = userMessageId,
            role = UiMessageRole.User,
            parts = listOf(UiMessagePart.Text(text = text)),
        )
        val initialModel = current.modelPicker?.current?.model
        val accumulator = StreamingMessageAccumulator(
            initialMessageId = "streaming-${idGenerator()}",
            initialMetadata = initialModel?.let { UiMessageMetadata(model = it) },
        )

        activeUserMessageId = userMessageId
        _uiState.update { state ->
            state.copy(
                messages = state.messages + userMessage,
                streamingMessage = accumulator.snapshot().message,
                isStreaming = true,
                composerText = "",
                errorMessage = null,
            )
        }

        streamJob?.cancel()
        streamJob = viewModelScope.launch {
            var streamError: String? = null
            try {
                apiClient.streamChat(conn, sessionId, userMessage).collect { event ->
                    when (event) {
                        is ChatStreamEvent.Chunk -> {
                            val snapshot = accumulator.apply(event.chunk)
                            if (event.chunk is UiMessageStreamChunk.Error) {
                                streamError = event.chunk.errorText
                            }
                            _uiState.update { state ->
                                state.copy(
                                    streamingMessage = snapshot.message,
                                    errorMessage = streamError ?: state.errorMessage,
                                )
                            }
                        }
                        is ChatStreamEvent.Failure -> {
                            streamError = event.message
                            _uiState.update { it.copy(errorMessage = event.message) }
                        }
                        ChatStreamEvent.Closed -> Unit
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } finally {
                val finalSnapshot = accumulator.snapshot()
                val finalizedMessage = finalSnapshot.message
                _uiState.update { state ->
                    val updatedMessages = if (finalizedMessage.parts.isNotEmpty()) {
                        state.messages + finalizedMessage
                    } else {
                        state.messages
                    }
                    state.copy(
                        messages = updatedMessages,
                        streamingMessage = null,
                        isStreaming = false,
                        errorMessage = streamError ?: state.errorMessage,
                    )
                }
                activeUserMessageId = null
            }

            if (streamError == null && _uiState.value.sessionId == sessionId) {
                refreshMessagesSilently(conn, sessionId)
            }
        }
    }

    fun stopStreaming() {
        val conn = connection ?: return
        val sessionId = _uiState.value.sessionId
        val messageId = activeUserMessageId
        streamJob?.cancel()
        streamJob = null
        if (sessionId.isNotEmpty() && !messageId.isNullOrEmpty()) {
            viewModelScope.launch {
                apiClient.stopChat(conn, sessionId, messageId)
            }
        }
    }

    fun openModelPicker() {
        _uiState.update { it.copy(isModelPickerOpen = true) }
        if (_uiState.value.modelPicker == null) {
            loadModels()
        }
    }

    fun dismissModelPicker() {
        _uiState.update { it.copy(isModelPickerOpen = false) }
    }

    fun selectModel(modelId: String, effort: String?, closeAfter: Boolean = true) {
        val conn = connection ?: return
        if (_uiState.value.isUpdatingModel) return
        viewModelScope.launch {
            _uiState.update { it.copy(isUpdatingModel = true, errorMessage = null) }
            when (val result = apiClient.selectModel(conn, ModelSelection(model = modelId, effort = effort))) {
                is ApiResult.Success -> {
                    _uiState.update { state ->
                        val updatedPicker = state.modelPicker?.copy(
                            current = result.data,
                            recent = (listOf(result.data.model) + state.modelPicker.recent).distinct(),
                            unavailable = null,
                        )
                        state.copy(
                            isUpdatingModel = false,
                            modelPicker = updatedPicker,
                            isModelPickerOpen = if (closeAfter) false else state.isModelPickerOpen,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    _uiState.update {
                        it.copy(
                            isUpdatingModel = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun reloadMessages() {
        val sessionId = _uiState.value.sessionId
        if (sessionId.isNotEmpty()) loadMessages(sessionId)
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun loadMessages(sessionId: String) {
        val conn = connection ?: return
        loadMessagesJob?.cancel()
        loadMessagesJob = viewModelScope.launch {
            _uiState.update { it.copy(isLoadingMessages = true, errorMessage = null) }
            when (val result = apiClient.listMessages(conn, sessionId)) {
                is ApiResult.Success -> {
                    if (_uiState.value.sessionId != sessionId) return@launch
                    _uiState.update {
                        it.copy(
                            isLoadingMessages = false,
                            messages = result.data,
                            errorMessage = null,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (_uiState.value.sessionId != sessionId) return@launch
                    _uiState.update {
                        it.copy(
                            isLoadingMessages = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    private suspend fun refreshMessagesSilently(conn: ServerConnection, sessionId: String) {
        when (val result = apiClient.listMessages(conn, sessionId)) {
            is ApiResult.Success -> {
                if (_uiState.value.sessionId == sessionId && !_uiState.value.isStreaming) {
                    _uiState.update { it.copy(messages = result.data) }
                }
            }
            is ApiResult.Failure -> Unit
        }
    }

    private fun loadModels() {
        val conn = connection ?: return
        loadModelsJob?.cancel()
        loadModelsJob = viewModelScope.launch {
            _uiState.update { it.copy(isLoadingModels = true) }
            when (val result = apiClient.listModels(conn)) {
                is ApiResult.Success -> {
                    _uiState.update {
                        it.copy(
                            isLoadingModels = false,
                            modelPicker = result.data,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    _uiState.update { it.copy(isLoadingModels = false) }
                }
            }
        }
    }

    class Factory(
        private val apiClient: MivraChatClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ChatViewModel(apiClient = apiClient) as T
    }
}
