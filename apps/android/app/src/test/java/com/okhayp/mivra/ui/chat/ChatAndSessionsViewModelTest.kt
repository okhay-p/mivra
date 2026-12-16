package com.okhayp.mivra.ui.chat

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.CatalogModel
import com.okhayp.mivra.data.CatalogModelReasoning
import com.okhayp.mivra.data.ChatStreamEvent
import com.okhayp.mivra.data.CustomProviderName
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.ModelPickerState
import com.okhayp.mivra.data.ModelSelection
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.Flashcard
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckSpec
import com.okhayp.mivra.protocol.InterviewContextAnswer
import com.okhayp.mivra.protocol.InterviewContextArtifactView
import com.okhayp.mivra.protocol.InterviewContextAttempt
import com.okhayp.mivra.protocol.InterviewContextGrade
import com.okhayp.mivra.protocol.InterviewContextSpec
import com.okhayp.mivra.protocol.MultipleChoiceAnswer
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import com.okhayp.mivra.protocol.MultipleChoiceAttempt
import com.okhayp.mivra.protocol.MultipleChoiceGrade
import com.okhayp.mivra.protocol.MultipleChoicePublic
import com.okhayp.mivra.protocol.PlacementAnswer
import com.okhayp.mivra.protocol.PlacementAttempt
import com.okhayp.mivra.protocol.PlacementGrade
import com.okhayp.mivra.protocol.PlacementQuestionArtifactView
import com.okhayp.mivra.protocol.PlacementQuestionPublic
import com.okhayp.mivra.protocol.PublicChoiceOption
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessageMetadata
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import com.okhayp.mivra.ui.artifacts.PlacementChoice
import com.okhayp.mivra.ui.sessions.SessionsViewModel
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@OptIn(ExperimentalCoroutinesApi::class)
class ChatAndSessionsViewModelTest {

    private val testDispatcher = StandardTestDispatcher()
    private val connection = ServerConnection(url = "https://mivra.example.com", token = "tok")
    private val sampleSession = SessionSummary(
        id = "sess-1",
        title = "Calculus",
        createdAt = "2026-12-16T00:00:00.000Z",
        updatedAt = "2026-12-16T01:00:00.000Z",
    )

    @BeforeTest
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @AfterTest
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun sessionsViewModelLoadsCreatesRenamesAndDeletes() = runTest(testDispatcher) {
        val fakeClient = FakeMivraChatClient(
            sessions = mutableListOf(sampleSession),
        )
        val vm = SessionsViewModel(fakeClient)
        vm.bindConnection(connection)
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isLoading)
        assertEquals(1, vm.uiState.value.sessions.size)

        var opened: SessionSummary? = null
        vm.createSession { opened = it }
        advanceUntilIdle()
        assertEquals("sess-new", opened?.id)
        assertEquals(2, vm.uiState.value.sessions.size)

        vm.confirmRename("sess-1", "Multivariable Calculus")
        advanceUntilIdle()
        assertEquals(
            "Multivariable Calculus",
            vm.uiState.value.sessions.first { it.id == "sess-1" }.title,
        )

        vm.confirmDelete("sess-new")
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.sessions.size)
    }

    @Test
    fun chatViewModelStreamsReplyAndSwitchesModel() = runTest(testDispatcher) {
        val fakeClient = FakeMivraChatClient(
            streamEvents = listOf(
                ChatStreamEvent.Chunk(UiMessageStreamChunk.Start("asst-1", UiMessageMetadata(model = "google:gemini-4-neon"))),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.TextStart("t-1")),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t-1", "Derivative of \$x^2\$ is \$2x\$.")),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.TextEnd("t-1")),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.Finish("stop")),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.Done),
            ),
        )
        var nextId = 0
        val vm = ChatViewModel(fakeClient, idGenerator = { "id-${++nextId}" })
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isLoadingMessages)
        assertEquals("google:gemini-4-neon", vm.uiState.value.modelPicker?.current?.model)

        vm.onComposerChanged("What is d/dx of x^2?")
        vm.sendMessage()
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        assertNull(vm.uiState.value.streamingMessage)
        assertEquals(2, vm.uiState.value.messages.size)
        val replyText = (vm.uiState.value.messages[1].parts.first() as UiMessagePart.Text).text
        assertEquals("Derivative of \$x^2\$ is \$2x\$.", replyText)

        vm.openModelPicker()
        assertTrue(vm.uiState.value.isModelPickerOpen)
        vm.selectModel("openai:gpt-6-luna", "high")
        advanceUntilIdle()
        assertFalse(vm.uiState.value.isModelPickerOpen)
        assertEquals("openai:gpt-6-luna", vm.uiState.value.modelPicker?.current?.model)
        assertEquals("high", vm.uiState.value.modelPicker?.current?.effort)
    }

    @Test
    fun chatViewModelStopStreamingCancelsAndNotifiesServer() = runTest(testDispatcher) {
        val liveFlow = MutableSharedFlow<ChatStreamEvent>()
        val fakeClient = FakeMivraChatClient(customStreamFlow = liveFlow)
        val vm = ChatViewModel(fakeClient, idGenerator = { "user-msg-99" })
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.onComposerChanged("Explain Fourier series")
        vm.sendMessage()
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isStreaming)

        vm.stopStreaming()
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        assertEquals("sess-1" to "user-msg-99", fakeClient.lastStopped)
    }

    @Test
    fun switchingSessionsMidStreamDoesNotPolluteNextSession() = runTest(testDispatcher) {
        val liveFlow = MutableSharedFlow<ChatStreamEvent>()
        val fakeClient = FakeMivraChatClient(customStreamFlow = liveFlow)
        val vm = ChatViewModel(fakeClient, idGenerator = { "u-stream" })
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.onComposerChanged("Start streaming in session 1")
        vm.sendMessage()
        advanceUntilIdle()
        liveFlow.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t-1", "Partial reply from sess-1")))
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isStreaming)

        val secondSession = sampleSession.copy(id = "sess-2", title = "Topology")
        vm.openSession(connection, secondSession)
        advanceUntilIdle()

        assertEquals("sess-2", vm.uiState.value.sessionId)
        assertFalse(vm.uiState.value.isStreaming)
        assertNull(vm.uiState.value.streamingMessage)
        assertTrue(
            vm.uiState.value.messages.none { msg ->
                msg.parts.any { it is UiMessagePart.Text && it.text.contains("Partial reply from sess-1") }
            },
        )
    }

    @Test
    fun delayedSessionCreateAfterRePairingDoesNotInvokeCallbackOrMutateNewServer() = runTest(testDispatcher) {
        val createGate = CompletableDeferred<Unit>()
        val fakeClient = FakeMivraChatClient(
            sessions = mutableListOf(sampleSession),
            createGate = createGate,
        )
        val vm = SessionsViewModel(fakeClient)
        vm.bindConnection(connection)
        advanceUntilIdle()

        var callbackInvoked = false
        vm.createSession { callbackInvoked = true }
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isCreating)

        val secondServer = ServerConnection(url = "https://other.example.com", token = "tok-2")
        vm.clearConnection()
        vm.bindConnection(secondServer)
        createGate.complete(Unit)
        advanceUntilIdle()

        assertFalse(callbackInvoked)
        assertFalse(vm.uiState.value.isCreating)
        assertTrue(vm.uiState.value.sessions.none { it.id == "sess-new" })
    }

    @Test
    fun delayedHistoryLoadDoesNotOverwriteMessageSentDuringLoad() = runTest(testDispatcher) {
        val listMessagesGate = CompletableDeferred<Unit>()
        val liveFlow = MutableSharedFlow<ChatStreamEvent>()
        val fakeClient = FakeMivraChatClient(
            listMessagesGate = listMessagesGate,
            customStreamFlow = liveFlow,
        )
        val vm = ChatViewModel(fakeClient, idGenerator = { "u-early" })
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isLoadingMessages)

        vm.onComposerChanged("Sent while loading")
        vm.sendMessage()
        listMessagesGate.complete(Unit)
        advanceUntilIdle()

        assertTrue(vm.uiState.value.isStreaming)
        assertEquals(1, vm.uiState.value.messages.size)
        assertEquals("u-early", vm.uiState.value.messages.first().id)
    }

    @Test
    fun switchingSessionsDuringModelUpdateClearsUpdatingFlagOnCompletion() = runTest(testDispatcher) {
        val selectModelGate = CompletableDeferred<Unit>()
        val fakeClient = FakeMivraChatClient(selectModelGate = selectModelGate)
        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.selectModel("openai:gpt-6-luna", "high")
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isUpdatingModel)

        vm.openSession(connection, sampleSession.copy(id = "sess-2", title = "Second"))
        selectModelGate.complete(Unit)
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isUpdatingModel)
        assertEquals("openai:gpt-6-luna", vm.uiState.value.modelPicker?.current?.model)
    }

    @Test
    fun syncConnectionWithSameServerPreservesActiveStreamAndDraft() = runTest(testDispatcher) {
        val liveFlow = MutableSharedFlow<ChatStreamEvent>()
        val fakeClient = FakeMivraChatClient(customStreamFlow = liveFlow)
        val vm = ChatViewModel(fakeClient, idGenerator = { "u-rot" })
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.onComposerChanged("Unsent draft before streaming")
        vm.syncConnection(connection)
        assertEquals("Unsent draft before streaming", vm.uiState.value.composerText)

        vm.sendMessage()
        advanceUntilIdle()
        liveFlow.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t-1", "Streaming chunk")))
        advanceUntilIdle()

        // Simulate Activity recreation with the exact same server connection.
        vm.syncConnection(connection)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isStreaming)
        assertEquals("sess-1", vm.uiState.value.sessionId)
        val partial = (vm.uiState.value.streamingMessage?.parts?.first() as UiMessagePart.Text).text
        assertEquals("Streaming chunk", partial)

        // Switching to a different server must clear active session and stream state.
        vm.syncConnection(ServerConnection(url = "https://other.example.com", token = "tok-2"))
        advanceUntilIdle()
        assertFalse(vm.uiState.value.isStreaming)
        assertEquals("", vm.uiState.value.sessionId)
        assertTrue(vm.uiState.value.messages.isEmpty())
    }

    @Test
    fun rejectedChatRequestRemovesOptimisticMessageAndRestoresDraft() = runTest(testDispatcher) {
        val fakeClient = FakeMivraChatClient(
            streamEvents = listOf(
                ChatStreamEvent.Failure(
                    message = "A reply is already in progress for this session.",
                    statusCode = 409,
                ),
            ),
        )
        val vm = ChatViewModel(fakeClient, idGenerator = { "u-rejected" })
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.onComposerChanged("My carefully written question")
        vm.sendMessage()
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        assertTrue(vm.uiState.value.messages.isEmpty())
        assertEquals("My carefully written question", vm.uiState.value.composerText)
        assertEquals(
            "A reply is already in progress for this session.",
            vm.uiState.value.errorMessage,
        )
    }

    @Test
    fun delayedModelCatalogDoesNotRevertNewerModelSelection() = runTest(testDispatcher) {
        val fakeClient = FakeMivraChatClient()
        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()
        assertEquals("google:gemini-4-neon", vm.uiState.value.modelPicker?.current?.model)

        // Switching sessions triggers a fresh catalog GET; hold it while user picks a new model.
        val listModelsGate = CompletableDeferred<Unit>()
        fakeClient.listModelsGate = listModelsGate
        vm.openSession(connection, sampleSession.copy(id = "sess-2", title = "Second"))
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isLoadingModels)

        vm.selectModel("openai:gpt-6-luna", "high")
        advanceUntilIdle()
        assertFalse(vm.uiState.value.isUpdatingModel)
        assertFalse(vm.uiState.value.isLoadingModels)

        // Release the stale catalog GET that captured the old model.
        listModelsGate.complete(Unit)
        advanceUntilIdle()

        assertEquals("openai:gpt-6-luna", vm.uiState.value.modelPicker?.current?.model)
        assertEquals("high", vm.uiState.value.modelPicker?.current?.effort)
        assertFalse(vm.uiState.value.isLoadingModels)
    }

    @Test
    fun customProviderLabelResolvesProviderNameAndVerification() {
        val providers = mapOf(
            "custom:ollama" to CustomProviderName(id = "custom:ollama", name = "Local Ollama"),
        )
        val verifiedModel = CatalogModel(
            id = "custom:ollama/qwen3:32b",
            name = "Qwen 3 32B",
            verification = "verified",
        )
        assertEquals(
            "Local Ollama · verified · custom:ollama/qwen3:32b",
            modelSupportingLabel(verifiedModel, providers),
        )

        val failedModel = CatalogModel(
            id = "custom:vllm/mistral",
            name = "Mistral",
            verification = "failed",
        )
        assertEquals(
            "vllm · check failed · custom:vllm/mistral",
            modelSupportingLabel(failedModel, providers),
        )
    }

    private class FakeMivraChatClient(
        private val sessions: MutableList<SessionSummary> = mutableListOf(),
        private val streamEvents: List<ChatStreamEvent> = emptyList(),
        private val customStreamFlow: Flow<ChatStreamEvent>? = null,
        private val createGate: CompletableDeferred<Unit>? = null,
        private val listMessagesGate: CompletableDeferred<Unit>? = null,
        var listModelsGate: CompletableDeferred<Unit>? = null,
        private val selectModelGate: CompletableDeferred<Unit>? = null,
    ) : MivraChatClient {
        val storedMessages = mutableListOf<UiMessage>()
        var lastStopped: Pair<String, String>? = null
        private var currentSelection = ModelSelection("google:gemini-4-neon", "medium")

        override suspend fun listSessions(connection: ServerConnection): ApiResult<List<SessionSummary>> =
            ApiResult.Success(sessions.toList())

        override suspend fun createSession(connection: ServerConnection, title: String?): ApiResult<SessionSummary> {
            createGate?.await()
            val created = SessionSummary(
                id = "sess-new",
                title = title ?: "New chat",
                createdAt = "2026-12-16T03:00:00.000Z",
                updatedAt = "2026-12-16T03:00:00.000Z",
            )
            sessions.add(0, created)
            return ApiResult.Success(created)
        }

        override suspend fun renameSession(
            connection: ServerConnection,
            sessionId: String,
            title: String,
        ): ApiResult<SessionSummary> {
            val idx = sessions.indexOfFirst { it.id == sessionId }
            val updated = sessions[idx].copy(title = title)
            sessions[idx] = updated
            return ApiResult.Success(updated)
        }

        override suspend fun deleteSession(connection: ServerConnection, sessionId: String): ApiResult<Unit> {
            sessions.removeAll { it.id == sessionId }
            return ApiResult.Success(Unit)
        }

        override suspend fun listMessages(connection: ServerConnection, sessionId: String): ApiResult<List<UiMessage>> {
            listMessagesGate?.await()
            return ApiResult.Success(storedMessages.toList())
        }

        override suspend fun stopChat(
            connection: ServerConnection,
            sessionId: String,
            messageId: String,
        ): ApiResult<Unit> {
            lastStopped = sessionId to messageId
            return ApiResult.Success(Unit)
        }

        override suspend fun listModels(connection: ServerConnection): ApiResult<ModelPickerState> {
            val snapshotSelection = currentSelection
            listModelsGate?.await()
            return ApiResult.Success(
                ModelPickerState(
                    current = snapshotSelection,
                    suggested = listOf("google:gemini-4-neon", "openai:gpt-6-luna"),
                    models = listOf(
                        CatalogModel(
                            id = "google:gemini-4-neon",
                            name = "Gemini 4 Neon",
                            reasoning = CatalogModelReasoning(efforts = listOf("low", "medium", "high"), defaultEffort = "medium"),
                        ),
                        CatalogModel(
                            id = "openai:gpt-6-luna",
                            name = "GPT-6 Luna",
                            reasoning = CatalogModelReasoning(efforts = listOf("low", "medium", "high"), defaultEffort = "high"),
                        ),
                    ),
                ),
            )
        }

        override suspend fun selectModel(
            connection: ServerConnection,
            selection: ModelSelection,
        ): ApiResult<ModelSelection> {
            selectModelGate?.await()
            currentSelection = selection
            return ApiResult.Success(selection)
        }

        override fun streamChat(
            connection: ServerConnection,
            sessionId: String,
            userMessage: UiMessage,
        ): Flow<ChatStreamEvent> {
            storedMessages.add(userMessage)
            if (customStreamFlow != null) return customStreamFlow
            val assistantText = streamEvents
                .filterIsInstance<ChatStreamEvent.Chunk>()
                .map { it.chunk }
                .filterIsInstance<UiMessageStreamChunk.TextDelta>()
                .joinToString("") { it.delta }
            val assistantParts = buildList {
                if (assistantText.isNotEmpty()) {
                    add(UiMessagePart.Text(text = assistantText, state = "done"))
                }
                streamEvents
                    .filterIsInstance<ChatStreamEvent.Chunk>()
                    .map { it.chunk }
                    .filterIsInstance<UiMessageStreamChunk.DataArtifact>()
                    .forEach { add(UiMessagePart.DataArtifact(id = it.id, data = it.data)) }
            }
            if (assistantParts.isNotEmpty()) {
                storedMessages.add(
                    UiMessage(
                        id = "asst-1",
                        role = UiMessageRole.Assistant,
                        metadata = UiMessageMetadata(model = currentSelection.model),
                        parts = assistantParts,
                    ),
                )
            }
            return flowOf(*streamEvents.toTypedArray())
        }

        var continuationEvents: List<ChatStreamEvent> = emptyList()
        var customContinuationFlow: Flow<ChatStreamEvent>? = null
        var continuationFlowProvider: (() -> Flow<ChatStreamEvent>)? = null
        var gradedAttemptHandler: ((String, JsonElement) -> ApiResult<ArtifactView>)? = null
        var flashcardScheduleHandler: (suspend (String) -> ApiResult<FlashcardDeckSchedule>)? = null
        var rateFlashcardHandler: (suspend (String, String, String) -> ApiResult<FlashcardSchedule>)? = null

        override suspend fun submitArtifactAttempt(
            connection: ServerConnection,
            artifactId: String,
            answer: JsonElement,
        ): ApiResult<ArtifactView> {
            return gradedAttemptHandler?.invoke(artifactId, answer)
                ?: ApiResult.Failure("No handler")
        }

        override suspend fun getFlashcardSchedule(
            connection: ServerConnection,
            artifactId: String,
        ): ApiResult<FlashcardDeckSchedule> {
            return flashcardScheduleHandler?.invoke(artifactId)
                ?: ApiResult.Success(FlashcardDeckSchedule(artifactId = artifactId, cards = emptyList()))
        }

        override suspend fun rateFlashcard(
            connection: ServerConnection,
            artifactId: String,
            cardId: String,
            rating: String,
        ): ApiResult<FlashcardSchedule> {
            return rateFlashcardHandler?.invoke(artifactId, cardId, rating)
                ?: ApiResult.Failure("No flashcard rating handler")
        }

        override fun streamContinuation(
            connection: ServerConnection,
            sessionId: String,
        ): Flow<ChatStreamEvent> {
            continuationFlowProvider?.let { return it() }
            customContinuationFlow?.let { return it }
            val contText = continuationEvents
                .filterIsInstance<ChatStreamEvent.Chunk>()
                .map { it.chunk }
                .filterIsInstance<UiMessageStreamChunk.TextDelta>()
                .joinToString("") { it.delta }
            if (contText.isNotEmpty()) {
                storedMessages.add(
                    UiMessage(
                        id = "cont-1",
                        role = UiMessageRole.Assistant,
                        metadata = UiMessageMetadata(model = currentSelection.model),
                        parts = listOf(UiMessagePart.Text(text = contText, state = "done")),
                    ),
                )
            }
            return flowOf(*continuationEvents.toTypedArray())
        }
    }

    @Test
    fun reviewChatSubmitsMultipleChoiceAndFollowsContinuation() = runTest(testDispatcher) {
        val ungradedMc = MultipleChoiceArtifactView(
            id = "mc-rev-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = MultipleChoicePublic(
                concept = "chain rule",
                question = "What is the derivative of sin(x^2)?",
                options = listOf(PublicChoiceOption("cos(x^2)"), PublicChoiceOption("2x cos(x^2)")),
            ),
        )
        val fakeClient = FakeMivraChatClient(
            streamEvents = listOf(
                ChatStreamEvent.Chunk(UiMessageStreamChunk.Start("asst-rev-1")),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.DataArtifact(id = "mc-rev-1", data = ungradedMc)),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.Finish("stop")),
                ChatStreamEvent.Chunk(UiMessageStreamChunk.Done),
            ),
        )
        fakeClient.gradedAttemptHandler = { artifactId, answer ->
            val idx = answer.jsonObject["optionIndex"]!!.jsonPrimitive.int
            val graded = ungradedMc.copy(
                latestAttempt = MultipleChoiceAttempt(
                    answer = MultipleChoiceAnswer(idx),
                    grade = MultipleChoiceGrade(
                        correct = idx == 1,
                        correctOptionIndex = 1,
                        explanation = "Multiply by the inner derivative 2x.",
                    ),
                    createdAt = "2026-12-16T00:01:00.000Z",
                ),
            )
            // Update stored messages as server would.
            fakeClient.storedMessages.clear()
            fakeClient.storedMessages.add(
                UiMessage(
                    id = "u-init",
                    role = UiMessageRole.User,
                    parts = listOf(UiMessagePart.Text(text = "Let's review chain rule.")),
                ),
            )
            fakeClient.storedMessages.add(
                UiMessage(
                    id = "asst-rev-1",
                    role = UiMessageRole.Assistant,
                    parts = listOf(UiMessagePart.DataArtifact(id = artifactId, data = graded)),
                ),
            )
            ApiResult.Success(graded)
        }
        fakeClient.continuationEvents = listOf(
            ChatStreamEvent.Chunk(UiMessageStreamChunk.Start("cont-1")),
            ChatStreamEvent.Chunk(UiMessageStreamChunk.TextStart("t-c")),
            ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t-c", "Nice! Chain rule is cleared.")),
            ChatStreamEvent.Chunk(UiMessageStreamChunk.TextEnd("t-c")),
            ChatStreamEvent.Chunk(UiMessageStreamChunk.Finish("stop")),
            ChatStreamEvent.Chunk(UiMessageStreamChunk.Done),
        )

        var nextId = 0
        val vm = ChatViewModel(fakeClient, idGenerator = { "id-${++nextId}" })
        vm.openSession(connection, sampleSession, initialMessage = "Let's review chain rule.")
        advanceUntilIdle()

        // First reply contains the ungraded multiple-choice check.
        val mcBefore = vm.uiState.value.messages
            .flatMap { it.parts }
            .filterIsInstance<UiMessagePart.DataArtifact>()
            .map { it.data }
            .filterIsInstance<MultipleChoiceArtifactView>()
            .single()
        assertNull(mcBefore.latestAttempt)

        // Submit the correct option and verify grading + automatic continuation reply.
        vm.submitMultipleChoice("mc-rev-1", 1)
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        val mcAfter = vm.uiState.value.messages
            .flatMap { it.parts }
            .filterIsInstance<UiMessagePart.DataArtifact>()
            .map { it.data }
            .filterIsInstance<MultipleChoiceArtifactView>()
            .single()
        assertEquals(true, mcAfter.latestAttempt?.grade?.correct)
        assertTrue(
            vm.uiState.value.messages.any { msg ->
                msg.parts.filterIsInstance<UiMessagePart.Text>().any { it.text.contains("Chain rule is cleared") }
            },
        )
    }

    @Test
    fun stopStreamingCancelsLiveContinuationWithServerStopId() = runTest(testDispatcher) {
        val ungradedMc = MultipleChoiceArtifactView(
            id = "mc-stop-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = MultipleChoicePublic(
                concept = "chain rule",
                question = "Derivative of sin(x^2)?",
                options = listOf(PublicChoiceOption("cos(x^2)"), PublicChoiceOption("2x cos(x^2)")),
            ),
        )
        val liveCont = MutableSharedFlow<ChatStreamEvent>(replay = 0)
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "asst-1",
                role = UiMessageRole.Assistant,
                parts = listOf(UiMessagePart.DataArtifact(id = "mc-stop-1", data = ungradedMc)),
            ),
        )
        fakeClient.gradedAttemptHandler = { _, _ ->
            ApiResult.Success(
                ungradedMc.copy(
                    latestAttempt = MultipleChoiceAttempt(
                        answer = MultipleChoiceAnswer(1),
                        grade = MultipleChoiceGrade(true, 1, "Correct"),
                        createdAt = "2026-12-16T00:01:00.000Z",
                    ),
                ),
            )
        }
        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        fakeClient.customContinuationFlow = liveCont
        vm.submitMultipleChoice("mc-stop-1", 1)
        testDispatcher.scheduler.runCurrent()
        assertTrue(vm.uiState.value.isStreaming)

        liveCont.emit(ChatStreamEvent.ContinuationOpened(stopId = "cont-stop-99"))
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t1", "Working...")))
        testDispatcher.scheduler.runCurrent()

        vm.stopStreaming()
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        assertEquals(sampleSession.id to "cont-stop-99", fakeClient.lastStopped)
    }

    @Test
    fun stopStreamingBeforeContinuationOpenedRetainsPendingStopAndCancelsOnOpen() = runTest(testDispatcher) {
        val ungradedMc = MultipleChoiceArtifactView(
            id = "mc-early-stop-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = MultipleChoicePublic(
                concept = "chain rule",
                question = "Derivative of sin(x^2)?",
                options = listOf(PublicChoiceOption("cos(x^2)"), PublicChoiceOption("2x cos(x^2)")),
            ),
        )
        val liveCont = MutableSharedFlow<ChatStreamEvent>(replay = 0)
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "asst-1",
                role = UiMessageRole.Assistant,
                parts = listOf(UiMessagePart.DataArtifact(id = "mc-early-stop-1", data = ungradedMc)),
            ),
        )
        fakeClient.gradedAttemptHandler = { _, _ ->
            ApiResult.Success(
                ungradedMc.copy(
                    latestAttempt = MultipleChoiceAttempt(
                        answer = MultipleChoiceAnswer(1),
                        grade = MultipleChoiceGrade(true, 1, "Correct"),
                        createdAt = "2026-12-16T00:01:00.000Z",
                    ),
                ),
            )
        }
        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        fakeClient.customContinuationFlow = liveCont
        vm.submitMultipleChoice("mc-early-stop-1", 1)
        testDispatcher.scheduler.runCurrent()
        assertTrue(vm.uiState.value.isStreaming)

        // Tap Stop BEFORE ContinuationOpened delivers the server stop ID.
        vm.stopStreaming()
        testDispatcher.scheduler.runCurrent()
        assertNull(fakeClient.lastStopped)
        assertTrue(vm.uiState.value.isStreaming)

        // Once ContinuationOpened arrives, /stop is immediately sent and the stream cancels.
        liveCont.emit(ChatStreamEvent.ContinuationOpened(stopId = "cont-stop-early-7"))
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        assertEquals(sampleSession.id to "cont-stop-early-7", fakeClient.lastStopped)
    }

    @Test
    fun clean204ContinuationStillReconcilesCompletedTutorReply() = runTest(testDispatcher) {
        val ungradedMc = MultipleChoiceArtifactView(
            id = "mc-fast-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = MultipleChoicePublic(
                concept = "chain rule",
                question = "Derivative of sin(x^2)?",
                options = listOf(PublicChoiceOption("cos(x^2)"), PublicChoiceOption("2x cos(x^2)")),
            ),
        )
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "asst-1",
                role = UiMessageRole.Assistant,
                parts = listOf(UiMessagePart.DataArtifact(id = "mc-fast-1", data = ungradedMc)),
            ),
        )
        fakeClient.gradedAttemptHandler = { _, _ ->
            val graded = ungradedMc.copy(
                latestAttempt = MultipleChoiceAttempt(
                    answer = MultipleChoiceAnswer(1),
                    grade = MultipleChoiceGrade(true, 1, "Correct"),
                    createdAt = "2026-12-16T00:01:00.000Z",
                ),
            )
            // Simulate continuation already persisted before Android subscribes (so GET /continuation returns 204).
            fakeClient.storedMessages.clear()
            fakeClient.storedMessages.add(
                UiMessage(
                    id = "asst-1",
                    role = UiMessageRole.Assistant,
                    parts = listOf(UiMessagePart.DataArtifact(id = "mc-fast-1", data = graded)),
                ),
            )
            fakeClient.storedMessages.add(
                UiMessage(
                    id = "cont-persisted",
                    role = UiMessageRole.Assistant,
                    parts = listOf(UiMessagePart.Text(text = "Already finished continuation reply.")),
                ),
            )
            ApiResult.Success(graded)
        }
        fakeClient.continuationEvents = listOf(ChatStreamEvent.Closed)

        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.submitMultipleChoice("mc-fast-1", 1)
        advanceUntilIdle()

        assertTrue(
            vm.uiState.value.messages.any { msg ->
                msg.parts.filterIsInstance<UiMessagePart.Text>()
                    .any { it.text.contains("Already finished continuation reply.") }
            },
        )
    }

    @Test
    fun openSessionSubscribesToLiveContinuationAndRecoversReply() = runTest(testDispatcher) {
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "u-1",
                role = UiMessageRole.User,
                parts = listOf(UiMessagePart.Text(text = "Review chain rule")),
            ),
        )
        val liveCont = MutableSharedFlow<ChatStreamEvent>(replay = 0)
        fakeClient.customContinuationFlow = liveCont

        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        testDispatcher.scheduler.runCurrent()

        // No UI flicker before ContinuationOpened arrives.
        assertFalse(vm.uiState.value.isStreaming)

        // Live continuation arrives on the reopened session.
        liveCont.emit(ChatStreamEvent.ContinuationOpened(stopId = "cont-reopen-1"))
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.Start("cont-msg-1")))
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextStart("t-1")))
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t-1", "Continuing your review.")))
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.TextEnd("t-1")))
        testDispatcher.scheduler.runCurrent()

        assertTrue(vm.uiState.value.isStreaming)
        assertTrue(
            vm.uiState.value.streamingMessage?.parts
                ?.filterIsInstance<UiMessagePart.Text>()
                ?.any { it.text.contains("Continuing your review.") } == true,
        )

        fakeClient.storedMessages.add(
            UiMessage(
                id = "cont-msg-1",
                role = UiMessageRole.Assistant,
                parts = listOf(UiMessagePart.Text(text = "Continuing your review.")),
            ),
        )
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.Finish("stop")))
        liveCont.emit(ChatStreamEvent.Chunk(UiMessageStreamChunk.Done))
        // Complete the flow by switching provider? MutableSharedFlow never closes on its own,
        // so cancel via stop or verify via finite flow:
        vm.stopStreaming()
        advanceUntilIdle()
        assertFalse(vm.uiState.value.isStreaming)
        assertEquals(sampleSession.id to "cont-reopen-1", fakeClient.lastStopped)
    }

    @Test
    fun overlappingCheckAnswersReplayPendingContinuationCheck() = runTest(testDispatcher) {
        val mc1 = MultipleChoiceArtifactView(
            id = "mc-overlap-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = MultipleChoicePublic(
                concept = "derivatives",
                question = "Q1",
                options = listOf(PublicChoiceOption("A"), PublicChoiceOption("B")),
            ),
        )
        val mc2 = MultipleChoiceArtifactView(
            id = "mc-overlap-2",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = MultipleChoicePublic(
                concept = "chain rule",
                question = "Q2",
                options = listOf(PublicChoiceOption("C"), PublicChoiceOption("D")),
            ),
        )
        val firstContGate = CompletableDeferred<Unit>()
        var continuationCallCount = 0

        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "asst-checks",
                role = UiMessageRole.Assistant,
                parts = listOf(
                    UiMessagePart.DataArtifact(id = mc1.id, data = mc1),
                    UiMessagePart.DataArtifact(id = mc2.id, data = mc2),
                ),
            ),
        )
        fakeClient.gradedAttemptHandler = { artifactId, _ ->
            val base = if (artifactId == mc1.id) mc1 else mc2
            ApiResult.Success(
                base.copy(
                    latestAttempt = MultipleChoiceAttempt(
                        answer = MultipleChoiceAnswer(0),
                        grade = MultipleChoiceGrade(true, 0, "Good"),
                        createdAt = "2026-12-16T00:01:00.000Z",
                    ),
                ),
            )
        }
        fakeClient.continuationFlowProvider = {
            continuationCallCount += 1
            when (continuationCallCount) {
                // Initial openSession check -> 204
                1 -> flowOf(ChatStreamEvent.Closed)
                // First answer's continuation GET -> delayed 204 (waiting for second check)
                2 -> kotlinx.coroutines.flow.flow {
                    firstContGate.await()
                    emit(ChatStreamEvent.Closed)
                }
                // Replayed pending check -> actual continuation reply!
                else -> {
                    fakeClient.storedMessages.add(
                        UiMessage(
                            id = "cont-final",
                            role = UiMessageRole.Assistant,
                            parts = listOf(UiMessagePart.Text(text = "Both checks answered!")),
                        ),
                    )
                    flowOf(
                        ChatStreamEvent.Chunk(UiMessageStreamChunk.Start("cont-final")),
                        ChatStreamEvent.Chunk(UiMessageStreamChunk.TextStart("t1")),
                        ChatStreamEvent.Chunk(UiMessageStreamChunk.TextDelta("t1", "Both checks answered!")),
                        ChatStreamEvent.Chunk(UiMessageStreamChunk.TextEnd("t1")),
                        ChatStreamEvent.Chunk(UiMessageStreamChunk.Finish("stop")),
                        ChatStreamEvent.Chunk(UiMessageStreamChunk.Done),
                    )
                }
            }
        }

        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()
        assertEquals(1, continuationCallCount)

        // Submit first check -> starts delayed continuation GET (#2).
        vm.submitMultipleChoice(mc1.id, 0)
        testDispatcher.scheduler.runCurrent()
        assertEquals(2, continuationCallCount)

        // Submit second check while #2 is still in flight -> queues pending continuation check.
        vm.submitMultipleChoice(mc2.id, 0)
        testDispatcher.scheduler.runCurrent()
        assertEquals(2, continuationCallCount)

        // Release #2 (returns 204) -> ViewModel automatically replays #3 and receives the tutor reply!
        firstContGate.complete(Unit)
        advanceUntilIdle()

        assertEquals(3, continuationCallCount)
        assertTrue(
            vm.uiState.value.messages.any { msg ->
                msg.parts.filterIsInstance<UiMessagePart.Text>()
                    .any { it.text.contains("Both checks answered!") }
            },
        )
    }

    @Test
    fun openSessionReconcilesContinuationFinishedBefore204() = runTest(testDispatcher) {
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "u-1",
                role = UiMessageRole.User,
                parts = listOf(UiMessagePart.Text(text = "Review chain rule")),
            ),
        )
        // Simulate a continuation finishing right between initial listMessages and GET /continuation -> 204.
        fakeClient.continuationFlowProvider = {
            fakeClient.storedMessages.add(
                UiMessage(
                    id = "cont-raced",
                    role = UiMessageRole.Assistant,
                    parts = listOf(UiMessagePart.Text(text = "Completed just before 204.")),
                ),
            )
            flowOf(ChatStreamEvent.Closed)
        }

        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isStreaming)
        assertTrue(
            vm.uiState.value.messages.any { msg ->
                msg.parts.filterIsInstance<UiMessagePart.Text>()
                    .any { it.text.contains("Completed just before 204.") }
            },
        )
    }

    @Test
    fun chatSubmitsPlacementQuestionAndInterviewContextWithContinuation() = runTest(testDispatcher) {
        val placement = PlacementQuestionArtifactView(
            id = "pq-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = PlacementQuestionPublic(
                concept = "recursion",
                question = "Does recursion need a base case?",
                options = listOf(PublicChoiceOption("Yes"), PublicChoiceOption("No")),
            ),
        )
        val contextCard = InterviewContextArtifactView(
            id = "ic-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = InterviewContextSpec(question = "Anything else to focus on?"),
        )
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "asst-placement",
                role = UiMessageRole.Assistant,
                parts = listOf(
                    UiMessagePart.DataArtifact(id = placement.id, data = placement),
                    UiMessagePart.DataArtifact(id = contextCard.id, data = contextCard),
                ),
            ),
        )
        val submittedPayloads = mutableMapOf<String, JsonElement>()
        fakeClient.gradedAttemptHandler = { artifactId, answer ->
            submittedPayloads[artifactId] = answer
            when (artifactId) {
                placement.id -> {
                    val updated = placement.copy(
                        latestAttempt = PlacementAttempt(
                            answer = PlacementAnswer(unsure = true),
                            grade = PlacementGrade(
                                result = "unsure",
                                correctOptionIndex = 0,
                                explanation = "A base case stops recursion.",
                            ),
                            createdAt = "2026-12-16T00:01:00.000Z",
                        ),
                    )
                    ApiResult.Success(updated)
                }
                contextCard.id -> {
                    val text = answer.jsonObject["text"]!!.jsonPrimitive.content
                    val updated = contextCard.copy(
                        latestAttempt = InterviewContextAttempt(
                            answer = InterviewContextAnswer(text = text),
                            grade = InterviewContextGrade(result = "answered"),
                            createdAt = "2026-12-16T00:01:00.000Z",
                        ),
                    )
                    ApiResult.Success(updated)
                }
                else -> ApiResult.Failure("Unexpected artifact $artifactId")
            }
        }

        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        advanceUntilIdle()

        vm.submitPlacementQuestion(placement.id, PlacementChoice.Unsure)
        advanceUntilIdle()
        assertEquals("true", submittedPayloads[placement.id]?.jsonObject?.get("unsure")?.jsonPrimitive?.content)

        vm.submitInterviewContext(contextCard.id, "  Focus on proofs  ", skipped = false)
        advanceUntilIdle()
        assertEquals("Focus on proofs", submittedPayloads[contextCard.id]?.jsonObject?.get("text")?.jsonPrimitive?.content)
    }

    @Test
    fun chatLoadsFlashcardSchedulesAndPreservesNewerLocalRating() = runTest(testDispatcher) {
        val deck = FlashcardDeckArtifactView(
            id = "deck-chat-1",
            createdAt = "2026-12-16T00:00:00.000Z",
            spec = FlashcardDeckSpec(
                title = "HTTP codes",
                cards = listOf(Flashcard(id = "c1", front = "401?", back = "Unauthorized")),
            ),
        )
        val scheduleGate = CompletableDeferred<Unit>()
        val fakeClient = FakeMivraChatClient()
        fakeClient.storedMessages.add(
            UiMessage(
                id = "asst-deck",
                role = UiMessageRole.Assistant,
                parts = listOf(UiMessagePart.DataArtifact(id = deck.id, data = deck)),
            ),
        )
        fakeClient.flashcardScheduleHandler = { artifactId ->
            scheduleGate.await()
            ApiResult.Success(
                FlashcardDeckSchedule(
                    artifactId = artifactId,
                    cards = listOf(
                        FlashcardSchedule(
                            cardId = "c1",
                            rating = "again",
                            intervalDays = 0,
                            dueAt = "2026-12-16T00:00:00.000Z",
                            ratedAt = "2026-12-16T00:00:00.000Z",
                        ),
                    ),
                ),
            )
        }
        fakeClient.rateFlashcardHandler = { _, cardId, rating ->
            ApiResult.Success(
                FlashcardSchedule(
                    cardId = cardId,
                    rating = rating,
                    intervalDays = 4,
                    dueAt = "2026-12-20T00:00:00.000Z",
                    ratedAt = "2026-12-16T00:05:00.000Z",
                ),
            )
        }

        val vm = ChatViewModel(fakeClient)
        vm.openSession(connection, sampleSession)
        testDispatcher.scheduler.runCurrent()

        // Rate locally while initial schedule fetch is still in flight.
        var ratingConfirmed = false
        vm.rateFlashcard(deck.id, "c1", "easy") { ratingConfirmed = true }
        testDispatcher.scheduler.runCurrent()
        assertTrue(ratingConfirmed)
        assertEquals("easy", vm.uiState.value.flashcardSchedules[deck.id]?.get("c1")?.rating)

        // Release stale schedule snapshot -> newer local rating must win.
        scheduleGate.complete(Unit)
        advanceUntilIdle()
        assertEquals("easy", vm.uiState.value.flashcardSchedules[deck.id]?.get("c1")?.rating)
        assertEquals(4, vm.uiState.value.flashcardSchedules[deck.id]?.get("c1")?.intervalDays)

        // Failed rating must NOT invoke onSuccess callback.
        fakeClient.rateFlashcardHandler = { _, _, _ -> ApiResult.Failure("Network error") }
        var failedConfirmed = false
        vm.rateFlashcard(deck.id, "c1", "again") { failedConfirmed = true }
        advanceUntilIdle()
        assertFalse(failedConfirmed)
        assertEquals("Network error", vm.uiState.value.errorMessage)
    }
}
