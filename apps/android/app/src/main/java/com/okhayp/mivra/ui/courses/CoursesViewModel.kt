package com.okhayp.mivra.ui.courses

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.cache.CourseDownloadRecord
import com.okhayp.mivra.data.cache.OfflineCacheStore
import com.okhayp.mivra.data.cache.serverCacheKey
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class CoursesUiState(
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val courses: List<CourseSummaryView> = emptyList(),
    val downloadedCourses: Map<String, CourseDownloadRecord> = emptyMap(),
    val errorMessage: String? = null,
)

class CoursesViewModel(
    private val apiClient: MivraLearningClient,
    private val cacheStore: OfflineCacheStore? = null,
) : ViewModel() {

    private val _uiState = MutableStateFlow(CoursesUiState())
    val uiState: StateFlow<CoursesUiState> = _uiState.asStateFlow()

    private var currentConnection: ServerConnection? = null
    private var connectionGeneration: Long = 0L
    private var loadJob: Job? = null
    private var downloadsJob: Job? = null

    fun bindConnection(connection: ServerConnection) {
        if (currentConnection == connection) return
        val connectionChanged = currentConnection != null
        currentConnection = connection
        if (connectionChanged) {
            connectionGeneration += 1L
            loadJob?.cancel()
            loadJob = null
            downloadsJob?.cancel()
            downloadsJob = null
            _uiState.value = CoursesUiState(isLoading = true)
        }
        observeDownloads(connection)
        loadCourses(isInitial = true)
    }

    fun clearConnection() {
        connectionGeneration += 1L
        loadJob?.cancel()
        loadJob = null
        downloadsJob?.cancel()
        downloadsJob = null
        currentConnection = null
        _uiState.value = CoursesUiState(isLoading = true)
    }

    private fun observeDownloads(connection: ServerConnection) {
        val store = cacheStore ?: return
        val expectedGen = connectionGeneration
        val key = serverCacheKey(connection.url)
        downloadsJob?.cancel()
        downloadsJob = viewModelScope.launch {
            store.observeCourseDownloads(key).collect { records ->
                if (expectedGen == connectionGeneration) {
                    _uiState.update { it.copy(downloadedCourses = records) }
                }
            }
        }
    }

    fun refresh() {
        if (currentConnection == null) return
        loadCourses(isInitial = false)
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun loadCourses(isInitial: Boolean) {
        val connection = currentConnection ?: return
        val expectedGen = connectionGeneration
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.courses.isEmpty(),
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.listCourses(connection)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            courses = result.data,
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
        private val apiClient: MivraLearningClient,
        private val cacheStore: OfflineCacheStore? = null,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            CoursesViewModel(apiClient = apiClient, cacheStore = cacheStore) as T
    }
}
