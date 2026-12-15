package com.okhayp.mivra.ui.pairing

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.PairingPayloadParseResult
import com.okhayp.mivra.data.PairingPayloadParser
import com.okhayp.mivra.data.PairingStore
import com.okhayp.mivra.data.PairingVerificationResult
import com.okhayp.mivra.data.PairingVerifier
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class PairingInputMode {
    ScanQr,
    Manual,
}

enum class PairingFeedbackTone {
    Success,
    Error,
}

data class PairingFeedback(
    val message: String,
    val tone: PairingFeedbackTone,
)

data class PairingUiState(
    val isLoadingSaved: Boolean = true,
    val savedConnection: ServerConnection? = null,
    val isEditingConnection: Boolean = false,
    val mode: PairingInputMode = PairingInputMode.ScanQr,
    val urlInput: String = "",
    val tokenInput: String = "",
    val isVerifying: Boolean = false,
    val feedback: PairingFeedback? = null,
)

class PairingViewModel(
    private val repository: PairingStore,
    private val apiClient: PairingVerifier,
) : ViewModel() {

    private val _uiState = MutableStateFlow(PairingUiState())
    val uiState: StateFlow<PairingUiState> = _uiState.asStateFlow()

    private var verificationJob: Job? = null
    private var verificationGeneration: Long = 0L

    init {
        viewModelScope.launch {
            repository.connection
                .catch {
                    _uiState.update { state ->
                        state.copy(
                            isLoadingSaved = false,
                            savedConnection = null,
                            feedback = PairingFeedback(
                                message = "Could not load saved credentials. Please pair again.",
                                tone = PairingFeedbackTone.Error,
                            ),
                        )
                    }
                }
                .collect { saved ->
                    _uiState.update { state ->
                        state.copy(
                            isLoadingSaved = false,
                            savedConnection = saved,
                            isEditingConnection = if (saved == null) false else state.isEditingConnection,
                            urlInput = if (state.urlInput.isEmpty() && saved != null) saved.url else state.urlInput,
                        )
                    }
                }
        }
    }

    fun selectMode(mode: PairingInputMode) {
        _uiState.update { it.copy(mode = mode, feedback = null) }
    }

    fun onUrlChanged(value: String) {
        _uiState.update { it.copy(urlInput = value, feedback = null) }
    }

    fun onTokenChanged(value: String) {
        _uiState.update { it.copy(tokenInput = value, feedback = null) }
    }

    fun startEditingConnection() {
        cancelPendingVerification()
        _uiState.update { state ->
            state.copy(
                isEditingConnection = true,
                urlInput = state.savedConnection?.url.orEmpty(),
                tokenInput = "",
                feedback = null,
            )
        }
    }

    fun cancelEditingConnection() {
        cancelPendingVerification()
        _uiState.update {
            it.copy(
                isEditingConnection = false,
                isVerifying = false,
                tokenInput = "",
                feedback = null,
            )
        }
    }

    fun onQrScanned(rawText: String) {
        if (_uiState.value.isVerifying) return
        when (val parsed = PairingPayloadParser.parse(rawText)) {
            is PairingPayloadParseResult.Invalid -> {
                _uiState.update {
                    it.copy(feedback = PairingFeedback(parsed.message, PairingFeedbackTone.Error))
                }
            }
            is PairingPayloadParseResult.Valid -> {
                _uiState.update {
                    it.copy(
                        urlInput = parsed.payload.url,
                        tokenInput = parsed.payload.token,
                        feedback = null,
                    )
                }
                verifyAndSave(parsed.payload.url, parsed.payload.token)
            }
        }
    }

    fun submitManual() {
        val current = _uiState.value
        verifyAndSave(current.urlInput, current.tokenInput)
    }

    fun testSavedConnection() {
        val saved = _uiState.value.savedConnection ?: return
        if (_uiState.value.isVerifying) return
        val generation = nextVerificationGeneration()
        verificationJob = viewModelScope.launch {
            _uiState.update { it.copy(isVerifying = true, feedback = null) }
            val result = apiClient.verifyConnection(saved.url, saved.token)
            if (generation != verificationGeneration) return@launch
            _uiState.update { state ->
                state.copy(
                    isVerifying = false,
                    feedback = feedbackFor(result),
                )
            }
        }
    }

    fun disconnect() {
        cancelPendingVerification()
        viewModelScope.launch {
            try {
                repository.clear()
                _uiState.update {
                    it.copy(
                        savedConnection = null,
                        isEditingConnection = false,
                        isVerifying = false,
                        urlInput = "",
                        tokenInput = "",
                        feedback = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _uiState.update {
                    it.copy(
                        isVerifying = false,
                        feedback = PairingFeedback(
                            message = "Could not clear saved credentials. Please try again.",
                            tone = PairingFeedbackTone.Error,
                        ),
                    )
                }
            }
        }
    }

    private fun verifyAndSave(rawUrl: String, rawToken: String) {
        if (_uiState.value.isVerifying) return
        val generation = nextVerificationGeneration()
        verificationJob = viewModelScope.launch {
            _uiState.update { it.copy(isVerifying = true, feedback = null) }
            val result = apiClient.verifyConnection(rawUrl, rawToken)
            if (generation != verificationGeneration) return@launch
            if (result is PairingVerificationResult.Success) {
                try {
                    repository.save(ServerConnection(url = result.normalizedUrl, token = rawToken.trim()))
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    if (generation != verificationGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            isVerifying = false,
                            feedback = PairingFeedback(
                                message = "Connected to server, but failed to store credentials securely on device.",
                                tone = PairingFeedbackTone.Error,
                            ),
                        )
                    }
                    return@launch
                }
                if (generation != verificationGeneration) return@launch
                _uiState.update {
                    it.copy(
                        isVerifying = false,
                        isEditingConnection = false,
                        urlInput = result.normalizedUrl,
                        tokenInput = "",
                        feedback = PairingFeedback(
                            message = "Connected to ${result.normalizedUrl}",
                            tone = PairingFeedbackTone.Success,
                        ),
                    )
                }
            } else {
                _uiState.update {
                    it.copy(
                        isVerifying = false,
                        feedback = feedbackFor(result),
                    )
                }
            }
        }
    }

    private fun nextVerificationGeneration(): Long {
        verificationJob?.cancel()
        verificationGeneration += 1L
        return verificationGeneration
    }

    private fun cancelPendingVerification() {
        verificationGeneration += 1L
        verificationJob?.cancel()
        verificationJob = null
    }

    private fun feedbackFor(result: PairingVerificationResult): PairingFeedback = when (result) {
        is PairingVerificationResult.Success -> PairingFeedback(
            message = "Server reachable and token verified.",
            tone = PairingFeedbackTone.Success,
        )
        is PairingVerificationResult.InvalidInput -> PairingFeedback(
            message = result.message,
            tone = PairingFeedbackTone.Error,
        )
        PairingVerificationResult.Unauthorized -> PairingFeedback(
            message = "Server rejected the access token (HTTP 401). Scan a fresh QR code from Settings.",
            tone = PairingFeedbackTone.Error,
        )
        PairingVerificationResult.HostNotAllowed -> PairingFeedback(
            message = "Server rejected this hostname (HTTP 403). Add it to MIVRA_ALLOWED_HOSTS on your server.",
            tone = PairingFeedbackTone.Error,
        )
        is PairingVerificationResult.Unreachable -> PairingFeedback(
            message = result.message,
            tone = PairingFeedbackTone.Error,
        )
    }

    class Factory(
        private val repository: PairingStore,
        private val apiClient: PairingVerifier,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            PairingViewModel(repository = repository, apiClient = apiClient) as T
    }
}
