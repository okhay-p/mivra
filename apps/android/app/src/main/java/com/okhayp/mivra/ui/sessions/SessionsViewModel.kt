package com.okhayp.mivra.ui.sessions

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class SessionsUiState(
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val isCreating: Boolean = false,
    val sessions: List<SessionSummary> = emptyList(),
    val errorMessage: String? = null,
    val renamingSession: SessionSummary? = null,
    val deletingSession: SessionSummary? = null,
)

class SessionsViewModel(
    private val apiClient: MivraChatClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(SessionsUiState())
    val uiState: StateFlow<SessionsUiState> = _uiState.asStateFlow()

    private var currentConnection: ServerConnection? = null
    private var connectionGeneration: Long = 0L
    private var loadJob: Job? = null
    private var createJob: Job? = null
    private var renameJob: Job? = null
    private var deleteJob: Job? = null

    fun bindConnection(connection: ServerConnection) {
        if (currentConnection == connection && !_uiState.value.isLoading) return
        val connectionChanged = currentConnection != connection
        currentConnection = connection
        if (connectionChanged) {
            connectionGeneration += 1L
            cancelActiveJobs()
            _uiState.value = SessionsUiState(isLoading = true)
        }
        loadSessions(isInitial = true)
    }

    fun clearConnection() {
        connectionGeneration += 1L
        cancelActiveJobs()
        currentConnection = null
        _uiState.value = SessionsUiState(isLoading = true)
    }

    fun refresh() {
        if (currentConnection == null) return
        loadSessions(isInitial = false)
    }

    fun createSession(onCreated: (SessionSummary) -> Unit) {
        val connection = currentConnection ?: return
        if (_uiState.value.isCreating) return
        val expectedGen = connectionGeneration
        createJob?.cancel()
        createJob = viewModelScope.launch {
            _uiState.update { it.copy(isCreating = true, errorMessage = null) }
            when (val result = apiClient.createSession(connection)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { state ->
                        state.copy(
                            isCreating = false,
                            sessions = listOf(result.data) + state.sessions.filterNot { it.id == result.data.id },
                        )
                    }
                    onCreated(result.data)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { it.copy(isCreating = false, errorMessage = result.message) }
                }
            }
        }
    }

    fun requestRename(session: SessionSummary) {
        _uiState.update { it.copy(renamingSession = session, errorMessage = null) }
    }

    fun dismissRename() {
        _uiState.update { it.copy(renamingSession = null) }
    }

    fun confirmRename(sessionId: String, newTitle: String) {
        val connection = currentConnection ?: return
        val trimmed = newTitle.trim()
        if (trimmed.isEmpty()) return
        val expectedGen = connectionGeneration
        renameJob?.cancel()
        renameJob = viewModelScope.launch {
            _uiState.update { it.copy(renamingSession = null, errorMessage = null) }
            when (val result = apiClient.renameSession(connection, sessionId, trimmed)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { state ->
                        state.copy(
                            sessions = state.sessions.map { if (it.id == sessionId) result.data else it },
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { it.copy(errorMessage = result.message) }
                }
            }
        }
    }

    fun requestDelete(session: SessionSummary) {
        _uiState.update { it.copy(deletingSession = session, errorMessage = null) }
    }

    fun dismissDelete() {
        _uiState.update { it.copy(deletingSession = null) }
    }

    fun confirmDelete(sessionId: String) {
        val connection = currentConnection ?: return
        val expectedGen = connectionGeneration
        deleteJob?.cancel()
        deleteJob = viewModelScope.launch {
            _uiState.update { it.copy(deletingSession = null, errorMessage = null) }
            when (val result = apiClient.deleteSession(connection, sessionId)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { state ->
                        state.copy(sessions = state.sessions.filterNot { it.id == sessionId })
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { it.copy(errorMessage = result.message) }
                }
            }
        }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun cancelActiveJobs() {
        loadJob?.cancel()
        loadJob = null
        createJob?.cancel()
        createJob = null
        renameJob?.cancel()
        renameJob = null
        deleteJob?.cancel()
        deleteJob = null
    }

    private fun loadSessions(isInitial: Boolean) {
        val connection = currentConnection ?: return
        val expectedGen = connectionGeneration
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.sessions.isEmpty(),
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.listSessions(connection)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            sessions = result.data,
                            errorMessage = null,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    class Factory(
        private val apiClient: MivraChatClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            SessionsViewModel(apiClient = apiClient) as T
    }
}
