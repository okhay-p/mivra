package com.okhayp.mivra.ui.notes

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class NoteDetailUiState(
    val noteId: String = "",
    val fallbackTitle: String = "Note",
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val note: NoteView? = null,
    val errorMessage: String? = null,
)

class NoteDetailViewModel(
    private val apiClient: MivraLearningClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(NoteDetailUiState())
    val uiState: StateFlow<NoteDetailUiState> = _uiState.asStateFlow()

    private var connection: ServerConnection? = null
    private var generation: Long = 0L
    private var loadJob: Job? = null

    fun openNote(connection: ServerConnection, noteId: String, title: String) {
        val sameNote = this.connection == connection && _uiState.value.noteId == noteId
        this.connection = connection
        if (sameNote && _uiState.value.note != null) {
            // Revalidate in the background so re-imported notes pick up updated text.
            loadNote(noteId, isInitial = false)
            return
        }
        generation += 1L
        loadJob?.cancel()
        _uiState.value = NoteDetailUiState(
            noteId = noteId,
            fallbackTitle = title.ifBlank { "Note" },
            isLoading = true,
        )
        loadNote(noteId, isInitial = true)
    }

    fun clearConnection() {
        generation += 1L
        loadJob?.cancel()
        loadJob = null
        connection = null
        _uiState.value = NoteDetailUiState()
    }

    fun retry() {
        val id = _uiState.value.noteId
        if (connection == null || id.isEmpty()) return
        loadNote(id, isInitial = _uiState.value.note == null)
    }

    fun refresh() {
        val id = _uiState.value.noteId
        if (connection == null || id.isEmpty()) return
        loadNote(id, isInitial = false)
    }

    private fun loadNote(noteId: String, isInitial: Boolean) {
        val conn = connection ?: return
        val expectedGen = generation
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.note == null,
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.getNote(conn, noteId)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            note = result.data,
                            errorMessage = null,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != generation) return@launch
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
        private val apiClient: MivraLearningClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            NoteDetailViewModel(apiClient = apiClient) as T
    }
}
