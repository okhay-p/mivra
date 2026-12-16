package com.okhayp.mivra.ui.roadmap

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.RoadmapView
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class RoadmapUiState(
    val roadmapId: String? = null,
    val fallbackTitle: String = "",
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val roadmap: RoadmapView? = null,
    val selectedNodeKey: String? = null,
    val errorMessage: String? = null,
)

class RoadmapViewModel(
    private val apiClient: MivraLearningClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(RoadmapUiState())
    val uiState: StateFlow<RoadmapUiState> = _uiState.asStateFlow()

    private var currentConnection: ServerConnection? = null
    private var currentRoadmapId: String? = null
    private var loadGeneration: Long = 0L
    private var loadJob: Job? = null

    fun openRoadmap(
        connection: ServerConnection,
        roadmapId: String,
        title: String,
    ) {
        val sameTarget = currentConnection == connection && currentRoadmapId == roadmapId
        currentConnection = connection
        currentRoadmapId = roadmapId
        if (sameTarget && _uiState.value.roadmap != null) {
            refresh()
            return
        }
        loadGeneration += 1L
        loadJob?.cancel()
        _uiState.value = RoadmapUiState(
            roadmapId = roadmapId,
            fallbackTitle = title,
            isLoading = true,
        )
        fetch(isInitial = true)
    }

    fun clearConnection() {
        loadGeneration += 1L
        loadJob?.cancel()
        loadJob = null
        currentConnection = null
        currentRoadmapId = null
        _uiState.value = RoadmapUiState(isLoading = true)
    }

    fun refresh() {
        if (currentConnection == null || currentRoadmapId == null) return
        fetch(isInitial = false)
    }

    fun selectNode(nodeKey: String?) {
        _uiState.update { it.copy(selectedNodeKey = nodeKey) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun fetch(isInitial: Boolean) {
        val conn = currentConnection ?: return
        val id = currentRoadmapId ?: return
        val expectedGen = loadGeneration
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.roadmap == null,
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.getRoadmap(conn, id)) {
                is ApiResult.Success -> {
                    if (expectedGen != loadGeneration) return@launch
                    val rm = result.data
                    _uiState.update { state ->
                        val keepSelected = state.selectedNodeKey?.takeIf { key ->
                            rm.nodes.any { it.nodeKey == key }
                        }
                        state.copy(
                            isLoading = false,
                            isRefreshing = false,
                            roadmap = rm,
                            fallbackTitle = rm.title.ifBlank { state.fallbackTitle },
                            selectedNodeKey = keepSelected,
                            errorMessage = null,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != loadGeneration) return@launch
                    _uiState.update { state ->
                        state.copy(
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
            RoadmapViewModel(apiClient = apiClient) as T
    }
}
