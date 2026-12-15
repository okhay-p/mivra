package com.okhayp.mivra.ui.pairing

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.PairingPayloadParseResult
import com.okhayp.mivra.data.PairingPayloadParser
import com.okhayp.mivra.data.PairingRepository
import com.okhayp.mivra.data.PairingVerificationResult
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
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
    private val repository: PairingRepository,
    private val apiClient: MivraApiClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(PairingUiState())
    val uiState: StateFlow<PairingUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            repository.connection.collect { saved ->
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
        _uiState.update { it.copy(isEditingConnection = false, tokenInput = "", feedback = null) }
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
        viewModelScope.launch {
            _uiState.update { it.copy(isVerifying = true, feedback = null) }
            val result = apiClient.verifyConnection(saved.url, saved.token)
            _uiState.update { state ->
                state.copy(
                    isVerifying = false,
                    feedback = feedbackFor(result),
                )
            }
        }
    }

    fun disconnect() {
        viewModelScope.launch {
            repository.clear()
            _uiState.update {
                it.copy(
                    savedConnection = null,
                    isEditingConnection = false,
                    urlInput = "",
                    tokenInput = "",
                    feedback = null,
                )
            }
        }
    }

    private fun verifyAndSave(rawUrl: String, rawToken: String) {
        if (_uiState.value.isVerifying) return
        viewModelScope.launch {
            _uiState.update { it.copy(isVerifying = true, feedback = null) }
            val result = apiClient.verifyConnection(rawUrl, rawToken)
            if (result is PairingVerificationResult.Success) {
                repository.save(ServerConnection(url = result.normalizedUrl, token = rawToken.trim()))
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
        private val repository: PairingRepository,
        private val apiClient: MivraApiClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            PairingViewModel(repository = repository, apiClient = apiClient) as T
    }
}
