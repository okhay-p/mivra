package com.okhayp.mivra.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ChatStreamEvent
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.data.ModelSelection
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.StreamingMessageAccumulator
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessageMetadata
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import com.okhayp.mivra.ui.artifacts.PlacementChoice
import com.okhayp.mivra.ui.artifacts.buildInterviewContextAnswer
import com.okhayp.mivra.ui.artifacts.buildPlacementAnswer
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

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
    val submittingArtifactIds: Set<String> = emptySet(),
    val flashcardSchedules: Map<String, Map<String, FlashcardSchedule>> = emptyMap(),
    val ratingFlashcardKeys: Set<String> = emptySet(),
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
    private var updateModelJob: Job? = null
    private var streamJob: Job? = null
    private var activeUserMessageId: String? = null
    private var isFollowingContinuation: Boolean = false
    private var pendingContinuationStop: Boolean = false
    private var pendingContinuationCheck: Boolean = false
    private var connectionGeneration: Long = 0L
    private var sessionGeneration: Long = 0L
    private var streamGeneration: Long = 0L
    private var modelSelectionGeneration: Long = 0L
    private val loadedFlashcardDecks = mutableSetOf<String>()

    /**
     * Synchronizes connection changes without disrupting an active session or stream when
     * the Activity is recreated with the same paired server.
     */
    fun syncConnection(newConnection: ServerConnection?) {
        if (newConnection == null) {
            clearConnection()
            return
        }
        if (connection != null && connection != newConnection) {
            clearConnection()
        }
    }

    fun openSession(
        connection: ServerConnection,
        session: SessionSummary,
        initialMessage: String? = null,
    ) {
        val connectionChanged = this.connection != connection
        val sameSession = !connectionChanged && _uiState.value.sessionId == session.id
        this.connection = connection
        if (connectionChanged) {
            connectionGeneration += 1L
            updateModelJob?.cancel()
            updateModelJob = null
        }

        if (sameSession) {
            _uiState.update { it.copy(sessionTitle = session.title) }
            val trimmedInitial = initialMessage?.trim().orEmpty()
            if (trimmedInitial.isNotEmpty() && !_uiState.value.isStreaming) {
                _uiState.update { it.copy(composerText = trimmedInitial) }
                sendMessage()
            } else if (!_uiState.value.isStreaming && !isFollowingContinuation) {
                loadMessages(
                    sessionId = session.id,
                    showLoading = _uiState.value.messages.isEmpty(),
                    checkContinuationAfter = true,
                )
            }
            if (_uiState.value.modelPicker == null) {
                loadModels()
            }
            return
        }

        sessionGeneration += 1L
        streamGeneration += 1L
        streamJob?.cancel()
        streamJob = null
        loadMessagesJob?.cancel()
        loadMessagesJob = null
        activeUserMessageId = null
        isFollowingContinuation = false
        pendingContinuationStop = false
        pendingContinuationCheck = false
        loadedFlashcardDecks.clear()

        val trimmedInitial = initialMessage?.trim().orEmpty()
        _uiState.update { state ->
            state.copy(
                sessionId = session.id,
                sessionTitle = session.title,
                isLoadingMessages = trimmedInitial.isEmpty(),
                messages = emptyList(),
                streamingMessage = null,
                isStreaming = false,
                composerText = trimmedInitial,
                errorMessage = null,
                modelPicker = if (connectionChanged) null else state.modelPicker,
                isUpdatingModel = if (connectionChanged) false else state.isUpdatingModel,
                isModelPickerOpen = false,
                submittingArtifactIds = emptySet(),
                flashcardSchedules = emptyMap(),
                ratingFlashcardKeys = emptySet(),
            )
        }
        loadModels()
        if (trimmedInitial.isNotEmpty()) {
            sendMessage()
        } else {
            loadMessages(session.id, showLoading = true, checkContinuationAfter = true)
        }
    }

    fun clearConnection() {
        connectionGeneration += 1L
        sessionGeneration += 1L
        streamGeneration += 1L
        modelSelectionGeneration += 1L
        streamJob?.cancel()
        streamJob = null
        loadMessagesJob?.cancel()
        loadMessagesJob = null
        loadModelsJob?.cancel()
        loadModelsJob = null
        updateModelJob?.cancel()
        updateModelJob = null
        activeUserMessageId = null
        isFollowingContinuation = false
        pendingContinuationStop = false
        pendingContinuationCheck = false
        loadedFlashcardDecks.clear()
        connection = null
        _uiState.value = ChatUiState()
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

        // Cancel any in-flight history GET so it cannot overwrite the optimistic turn.
        loadMessagesJob?.cancel()
        loadMessagesJob = null

        val expectedSessionGen = sessionGeneration
        val expectedStreamGen = ++streamGeneration
        activeUserMessageId = userMessageId
        isFollowingContinuation = false
        pendingContinuationStop = false
        pendingContinuationCheck = false

        _uiState.update { state ->
            state.copy(
                isLoadingMessages = false,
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
            var receivedAnyChunk = false
            var rejectedBeforeStream = false
            try {
                apiClient.streamChat(conn, sessionId, userMessage).collect { event ->
                    if (expectedSessionGen != sessionGeneration || expectedStreamGen != streamGeneration) {
                        return@collect
                    }
                    when (event) {
                        is ChatStreamEvent.Chunk -> {
                            if (pendingContinuationStop) {
                                pendingContinuationStop = false
                                streamJob?.cancel()
                                return@collect
                            }
                            receivedAnyChunk = true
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
                            if (!receivedAnyChunk) {
                                rejectedBeforeStream = true
                            }
                            _uiState.update { it.copy(errorMessage = event.message) }
                        }
                        is ChatStreamEvent.ContinuationOpened, ChatStreamEvent.Closed -> Unit
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } finally {
                if (expectedSessionGen == sessionGeneration && expectedStreamGen == streamGeneration) {
                    val finalizedMessage = accumulator.snapshot().message
                    _uiState.update { state ->
                        if (rejectedBeforeStream) {
                            state.copy(
                                messages = state.messages.filterNot { it.id == userMessageId },
                                streamingMessage = null,
                                isStreaming = false,
                                composerText = state.composerText.ifBlank { text },
                                errorMessage = streamError ?: state.errorMessage,
                            )
                        } else {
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
                    }
                    activeUserMessageId = null
                }
            }

            if (streamError == null &&
                expectedSessionGen == sessionGeneration &&
                expectedStreamGen == streamGeneration
            ) {
                refreshMessagesSilently(conn, sessionId, expectedSessionGen)
            }
        }
    }

    fun submitMultipleChoice(artifactId: String, optionIndex: Int) {
        val answer = buildJsonObject { put("optionIndex", JsonPrimitive(optionIndex)) }
        submitArtifactAttempt(artifactId, answer)
    }

    fun submitPlacementQuestion(artifactId: String, choice: PlacementChoice) {
        submitArtifactAttempt(artifactId, buildPlacementAnswer(choice))
    }

    fun submitInterviewContext(artifactId: String, text: String?, skipped: Boolean) {
        submitArtifactAttempt(artifactId, buildInterviewContextAnswer(text, skipped))
    }

    private fun submitArtifactAttempt(artifactId: String, answer: JsonElement) {
        val conn = connection ?: return
        val sessionId = _uiState.value.sessionId
        if (sessionId.isEmpty() || artifactId in _uiState.value.submittingArtifactIds) return
        val expectedSessionGen = sessionGeneration

        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    submittingArtifactIds = it.submittingArtifactIds + artifactId,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.submitArtifactAttempt(conn, artifactId, answer)) {
                is ApiResult.Success -> {
                    if (expectedSessionGen != sessionGeneration) return@launch
                    applyUpdatedArtifact(result.data)
                    _uiState.update {
                        it.copy(submittingArtifactIds = it.submittingArtifactIds - artifactId)
                    }
                    if (_uiState.value.isStreaming || isFollowingContinuation) {
                        pendingContinuationCheck = true
                    } else {
                        followContinuation(
                            conn = conn,
                            sessionId = sessionId,
                            expectedSessionGen = expectedSessionGen,
                            eagerStreamingUi = true,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedSessionGen != sessionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            submittingArtifactIds = it.submittingArtifactIds - artifactId,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun rateFlashcard(
        artifactId: String,
        cardId: String,
        rating: String,
        onSuccess: () -> Unit = {},
    ) {
        val conn = connection ?: return
        val key = "$artifactId:$cardId"
        if (key in _uiState.value.ratingFlashcardKeys) return
        val expectedSessionGen = sessionGeneration
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    ratingFlashcardKeys = it.ratingFlashcardKeys + key,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.rateFlashcard(conn, artifactId, cardId, rating)) {
                is ApiResult.Success -> {
                    if (expectedSessionGen != sessionGeneration) return@launch
                    _uiState.update { state ->
                        val deckMap = state.flashcardSchedules[artifactId].orEmpty() + (cardId to result.data)
                        state.copy(
                            ratingFlashcardKeys = state.ratingFlashcardKeys - key,
                            flashcardSchedules = state.flashcardSchedules + (artifactId to deckMap),
                        )
                    }
                    onSuccess()
                }
                is ApiResult.Failure -> {
                    if (expectedSessionGen != sessionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            ratingFlashcardKeys = it.ratingFlashcardKeys - key,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    private fun loadFlashcardSchedulesIfNeeded(messages: List<UiMessage>) {
        val conn = connection ?: return
        val expectedSessionGen = sessionGeneration
        val deckIds = messages
            .asSequence()
            .flatMap { it.parts.asSequence() }
            .filterIsInstance<UiMessagePart.DataArtifact>()
            .mapNotNull { (it.data as? FlashcardDeckArtifactView)?.id }
            .filter { loadedFlashcardDecks.add(it) }
            .toList()

        for (deckId in deckIds) {
            viewModelScope.launch {
                when (val result = apiClient.getFlashcardSchedule(conn, deckId)) {
                    is ApiResult.Success -> {
                        if (expectedSessionGen != sessionGeneration) return@launch
                        applyDeckSchedule(result.data)
                    }
                    is ApiResult.Failure -> {
                        loadedFlashcardDecks.remove(deckId)
                    }
                }
            }
        }
    }

    private fun applyDeckSchedule(schedule: FlashcardDeckSchedule) {
        val byCard = schedule.cards.associateBy { it.cardId }
        _uiState.update { state ->
            // Preserve any local rating made while the initial snapshot was in flight.
            val merged = byCard + state.flashcardSchedules[schedule.artifactId].orEmpty()
            state.copy(
                flashcardSchedules = state.flashcardSchedules + (schedule.artifactId to merged),
            )
        }
    }

    private fun applyUpdatedArtifact(updated: ArtifactView) {
        _uiState.update { state ->
            val updatedMessages = state.messages.map { msg ->
                var changed = false
                val newParts = msg.parts.map { part ->
                    if (part is UiMessagePart.DataArtifact && part.data.id == updated.id) {
                        changed = true
                        part.copy(data = updated)
                    } else {
                        part
                    }
                }
                if (changed) msg.copy(parts = newParts) else msg
            }
            state.copy(messages = updatedMessages)
        }
    }

    private fun followContinuation(
        conn: ServerConnection,
        sessionId: String,
        expectedSessionGen: Long,
        eagerStreamingUi: Boolean = true,
    ) {
        val initialModel = _uiState.value.modelPicker?.current?.model
        val accumulator = StreamingMessageAccumulator(
            initialMessageId = "continuation-${idGenerator()}",
            initialMetadata = initialModel?.let { UiMessageMetadata(model = it) },
        )
        loadMessagesJob?.cancel()
        loadMessagesJob = null

        val expectedStreamGen = ++streamGeneration
        streamJob?.cancel()
        activeUserMessageId = null
        isFollowingContinuation = true
        pendingContinuationStop = false
        streamJob = viewModelScope.launch {
            var streamError: String? = null
            var receivedAnyChunk = false
            var streamingUiActivated = eagerStreamingUi
            if (eagerStreamingUi) {
                _uiState.update {
                    it.copy(
                        streamingMessage = accumulator.snapshot().message,
                        isStreaming = true,
                        errorMessage = null,
                    )
                }
            }
            try {
                apiClient.streamContinuation(conn, sessionId).collect { event ->
                    if (expectedSessionGen != sessionGeneration || expectedStreamGen != streamGeneration) {
                        return@collect
                    }
                    when (event) {
                        is ChatStreamEvent.ContinuationOpened -> {
                            if (!event.stopId.isNullOrBlank()) {
                                activeUserMessageId = event.stopId
                                if (pendingContinuationStop) {
                                    pendingContinuationStop = false
                                    viewModelScope.launch {
                                        apiClient.stopChat(conn, sessionId, event.stopId)
                                    }
                                    streamJob?.cancel()
                                    return@collect
                                }
                            }
                            if (!streamingUiActivated) {
                                streamingUiActivated = true
                                _uiState.update {
                                    it.copy(
                                        streamingMessage = accumulator.snapshot().message,
                                        isStreaming = true,
                                    )
                                }
                            }
                            if (!event.errorHeader.isNullOrBlank()) {
                                streamError = event.errorHeader
                                _uiState.update { it.copy(errorMessage = event.errorHeader) }
                            }
                        }
                        is ChatStreamEvent.Chunk -> {
                            if (pendingContinuationStop) {
                                pendingContinuationStop = false
                                streamJob?.cancel()
                                return@collect
                            }
                            receivedAnyChunk = true
                            streamingUiActivated = true
                            val snapshot = accumulator.apply(event.chunk)
                            if (event.chunk is UiMessageStreamChunk.Error) {
                                streamError = event.chunk.errorText
                            }
                            _uiState.update { state ->
                                state.copy(
                                    streamingMessage = snapshot.message,
                                    isStreaming = true,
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
                if (expectedSessionGen == sessionGeneration && expectedStreamGen == streamGeneration) {
                    val finalizedMessage = accumulator.snapshot().message
                    if (streamingUiActivated) {
                        _uiState.update { state ->
                            val updatedMessages = if (receivedAnyChunk && finalizedMessage.parts.isNotEmpty()) {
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
                    }
                    activeUserMessageId = null
                    isFollowingContinuation = false
                    pendingContinuationStop = false
                }
            }

            if (expectedSessionGen == sessionGeneration && expectedStreamGen == streamGeneration) {
                refreshMessagesSilently(conn, sessionId, expectedSessionGen)
                if (pendingContinuationCheck &&
                    expectedSessionGen == sessionGeneration &&
                    expectedStreamGen == streamGeneration
                ) {
                    pendingContinuationCheck = false
                    followContinuation(
                        conn = conn,
                        sessionId = sessionId,
                        expectedSessionGen = expectedSessionGen,
                        eagerStreamingUi = true,
                    )
                }
            }
        }
    }

    fun stopStreaming() {
        val conn = connection ?: return
        val sessionId = _uiState.value.sessionId
        val messageId = activeUserMessageId
        if (isFollowingContinuation && messageId.isNullOrEmpty()) {
            // Keep the continuation subscription open until ContinuationOpened delivers
            // x-mivra-continuation-stop-id, then immediately call /stop and cancel.
            pendingContinuationStop = true
            return
        }
        pendingContinuationStop = false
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
        loadModels()
    }

    fun dismissModelPicker() {
        _uiState.update { it.copy(isModelPickerOpen = false) }
    }

    fun selectModel(modelId: String, effort: String?, closeAfter: Boolean = true) {
        val conn = connection ?: return
        if (_uiState.value.isUpdatingModel) return
        val expectedConnectionGen = connectionGeneration
        updateModelJob?.cancel()
        updateModelJob = viewModelScope.launch {
            _uiState.update { it.copy(isUpdatingModel = true, errorMessage = null) }
            when (val result = apiClient.selectModel(conn, ModelSelection(model = modelId, effort = effort))) {
                is ApiResult.Success -> {
                    if (expectedConnectionGen != connectionGeneration) return@launch
                    modelSelectionGeneration += 1L
                    loadModelsJob?.cancel()
                    loadModelsJob = null
                    _uiState.update { state ->
                        val updatedPicker = state.modelPicker?.copy(
                            current = result.data,
                            unavailable = null,
                        )
                        state.copy(
                            isLoadingModels = false,
                            isUpdatingModel = false,
                            modelPicker = updatedPicker,
                            isModelPickerOpen = if (closeAfter) false else state.isModelPickerOpen,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedConnectionGen != connectionGeneration) return@launch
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
        if (sessionId.isNotEmpty()) loadMessages(sessionId, showLoading = true)
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun loadMessages(
        sessionId: String,
        showLoading: Boolean,
        checkContinuationAfter: Boolean = false,
    ) {
        val conn = connection ?: return
        val expectedSessionGen = sessionGeneration
        val expectedStreamGen = streamGeneration
        loadMessagesJob?.cancel()
        loadMessagesJob = viewModelScope.launch {
            if (showLoading) {
                _uiState.update { it.copy(isLoadingMessages = true, errorMessage = null) }
            }
            when (val result = apiClient.listMessages(conn, sessionId)) {
                is ApiResult.Success -> {
                    if (expectedSessionGen != sessionGeneration ||
                        expectedStreamGen != streamGeneration ||
                        _uiState.value.sessionId != sessionId
                    ) {
                        return@launch
                    }
                    _uiState.update {
                        it.copy(
                            isLoadingMessages = false,
                            messages = result.data,
                            errorMessage = null,
                        )
                    }
                    loadFlashcardSchedulesIfNeeded(result.data)
                    if (checkContinuationAfter &&
                        !_uiState.value.isStreaming &&
                        !isFollowingContinuation
                    ) {
                        followContinuation(
                            conn = conn,
                            sessionId = sessionId,
                            expectedSessionGen = expectedSessionGen,
                            eagerStreamingUi = false,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedSessionGen != sessionGeneration ||
                        expectedStreamGen != streamGeneration ||
                        _uiState.value.sessionId != sessionId
                    ) {
                        return@launch
                    }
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

    private suspend fun refreshMessagesSilently(
        conn: ServerConnection,
        sessionId: String,
        expectedSessionGen: Long,
    ) {
        when (val result = apiClient.listMessages(conn, sessionId)) {
            is ApiResult.Success -> {
                // Never overwrite newly streamed in-memory messages with a stale cache fallback.
                if (result.fromCache) return
                if (expectedSessionGen == sessionGeneration &&
                    _uiState.value.sessionId == sessionId &&
                    !_uiState.value.isStreaming
                ) {
                    _uiState.update { it.copy(messages = result.data) }
                    loadFlashcardSchedulesIfNeeded(result.data)
                }
            }
            is ApiResult.Failure -> Unit
        }
    }

    private fun loadModels() {
        val conn = connection ?: return
        val expectedConnection = conn
        val expectedConnectionGen = connectionGeneration
        val expectedSelectionGen = modelSelectionGeneration
        loadModelsJob?.cancel()
        loadModelsJob = viewModelScope.launch {
            _uiState.update { it.copy(isLoadingModels = true) }
            when (val result = apiClient.listModels(conn)) {
                is ApiResult.Success -> {
                    if (connection != expectedConnection || expectedConnectionGen != connectionGeneration) return@launch
                    _uiState.update { state ->
                        val mergedPicker = if (expectedSelectionGen != modelSelectionGeneration && state.modelPicker != null) {
                            val newerSelection = state.modelPicker.current
                            result.data.copy(
                                current = newerSelection,
                                unavailable = null,
                            )
                        } else {
                            result.data
                        }
                        state.copy(
                            isLoadingModels = false,
                            modelPicker = mergedPicker,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (connection != expectedConnection || expectedConnectionGen != connectionGeneration) return@launch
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
