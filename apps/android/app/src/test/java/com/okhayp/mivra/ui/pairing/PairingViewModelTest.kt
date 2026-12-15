package com.okhayp.mivra.ui.pairing

import com.okhayp.mivra.data.PairingStore
import com.okhayp.mivra.data.PairingVerificationResult
import com.okhayp.mivra.data.PairingVerifier
import com.okhayp.mivra.data.ServerConnection
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain

@OptIn(ExperimentalCoroutinesApi::class)
class PairingViewModelTest {
    private val testDispatcher = StandardTestDispatcher()

    @BeforeTest
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @AfterTest
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private class FakePairingStore(
        initial: ServerConnection? = null,
        var failOnSave: Boolean = false,
    ) : PairingStore {
        private val state = MutableStateFlow(initial)
        override val connection: Flow<ServerConnection?> = state
        val savedHistory = mutableListOf<ServerConnection>()

        override suspend fun save(connection: ServerConnection) {
            if (failOnSave) throw IllegalStateException("Keystore unavailable")
            savedHistory += connection
            state.value = connection
        }

        override suspend fun clear() {
            state.value = null
        }
    }

    @Test
    fun `canceling re-pairing prevents delayed verification from overwriting saved credentials`() = runTest(testDispatcher) {
        val original = ServerConnection("https://old.example.ts.net", "old-token")
        val store = FakePairingStore(initial = original)
        val pendingResult = CompletableDeferred<PairingVerificationResult>()
        val verifier = object : PairingVerifier {
            override suspend fun verifyConnection(rawUrl: String, rawToken: String): PairingVerificationResult =
                pendingResult.await()
        }

        val viewModel = PairingViewModel(repository = store, apiClient = verifier)
        advanceUntilIdle()
        assertEquals(original, viewModel.uiState.value.savedConnection)

        viewModel.startEditingConnection()
        viewModel.onUrlChanged("https://new.example.ts.net")
        viewModel.onTokenChanged("new-token")
        viewModel.submitManual()
        advanceUntilIdle()
        assertEquals(true, viewModel.uiState.value.isVerifying)

        viewModel.cancelEditingConnection()
        advanceUntilIdle()
        assertFalse(viewModel.uiState.value.isVerifying)
        assertFalse(viewModel.uiState.value.isEditingConnection)

        // Even if the delayed verification completes with Success, it must not overwrite original credentials.
        pendingResult.complete(PairingVerificationResult.Success("https://new.example.ts.net"))
        advanceUntilIdle()

        assertEquals(emptyList(), store.savedHistory)
        assertEquals(original, viewModel.uiState.value.savedConnection)
        assertFalse(viewModel.uiState.value.isVerifying)
    }

    @Test
    fun `storage failure on save surfaces recoverable error feedback`() = runTest(testDispatcher) {
        val store = FakePairingStore(initial = null, failOnSave = true)
        val verifier = object : PairingVerifier {
            override suspend fun verifyConnection(rawUrl: String, rawToken: String): PairingVerificationResult =
                PairingVerificationResult.Success("https://mivra.example.ts.net")
        }

        val viewModel = PairingViewModel(repository = store, apiClient = verifier)
        advanceUntilIdle()

        viewModel.onUrlChanged("https://mivra.example.ts.net")
        viewModel.onTokenChanged("valid-token")
        viewModel.submitManual()
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.isVerifying)
        assertEquals(PairingFeedbackTone.Error, viewModel.uiState.value.feedback?.tone)
    }
}
