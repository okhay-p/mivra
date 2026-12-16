package com.okhayp.mivra.ui.notes

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.NoteGraphNote
import com.okhayp.mivra.data.NoteGraphView
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.VaultImportView
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

const val GRAPH_SCOPE_ALL_CONCEPTS = "__concepts"

enum class NotesMemorySection(val label: String) {
    Memory("Memory"),
    Notes("Notes"),
    Graph("Graph"),
}

enum class MemoryKindFilter(val label: String, val kindKey: String?) {
    All("All", null),
    Goal("Goals", "goal"),
    Preference("Preferences", "preference"),
    Misconception("Misconceptions", "misconception"),
    Known("Known", "known"),
}

data class NotesMemoryUiState(
    val selectedSection: NotesMemorySection = NotesMemorySection.Memory,
    val memoryFilter: MemoryKindFilter = MemoryKindFilter.All,
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val mastery: MasteryRecord? = null,
    val memories: List<MemoryView> = emptyList(),
    val imports: List<VaultImportView> = emptyList(),
    val selectedImportId: String? = null,
    val isLoadingNotes: Boolean = false,
    val notes: List<NoteGraphNote> = emptyList(),
    val searchQuery: String = "",
    val searchResults: List<NoteSummary>? = null,
    val graphScope: String = GRAPH_SCOPE_ALL_CONCEPTS,
    val isLoadingGraph: Boolean = false,
    val graphView: NoteGraphView? = null,
    val errorMessage: String? = null,
) {
    val filteredMemories: List<MemoryView>
        get() = when (val key = memoryFilter.kindKey) {
            null -> memories
            else -> memories.filter { it.kind == key }
        }
}

class NotesMemoryViewModel(
    private val apiClient: MivraLearningClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(NotesMemoryUiState())
    val uiState: StateFlow<NotesMemoryUiState> = _uiState.asStateFlow()

    private var currentConnection: ServerConnection? = null
    private var connectionGeneration: Long = 0L
    private var loadJob: Job? = null
    private var notesJob: Job? = null
    private var searchJob: Job? = null
    private var graphJob: Job? = null

    fun bindConnection(connection: ServerConnection) {
        if (currentConnection == connection) return
        val connectionChanged = currentConnection != null
        currentConnection = connection
        if (connectionChanged) {
            connectionGeneration += 1L
            loadJob?.cancel()
            notesJob?.cancel()
            searchJob?.cancel()
            graphJob?.cancel()
            _uiState.value = NotesMemoryUiState(isLoading = true)
        }
        loadOverview(isInitial = true)
    }

    fun clearConnection() {
        connectionGeneration += 1L
        loadJob?.cancel()
        loadJob = null
        notesJob?.cancel()
        notesJob = null
        searchJob?.cancel()
        searchJob = null
        graphJob?.cancel()
        graphJob = null
        currentConnection = null
        _uiState.value = NotesMemoryUiState(isLoading = true)
    }

    fun refresh() {
        if (currentConnection == null) return
        loadOverview(isInitial = false)
    }

    fun selectSection(section: NotesMemorySection) {
        _uiState.update { it.copy(selectedSection = section) }
        if (section == NotesMemorySection.Notes) {
            val importId = _uiState.value.selectedImportId ?: _uiState.value.imports.firstOrNull()?.id
            if (importId != null && _uiState.value.notes.isEmpty() && !_uiState.value.isLoadingNotes) {
                selectImport(importId)
            }
        } else if (section == NotesMemorySection.Graph) {
            if (_uiState.value.graphView == null && !_uiState.value.isLoadingGraph) {
                selectGraphScope(_uiState.value.graphScope)
            }
        }
    }

    fun selectGraphScope(scope: String) {
        val conn = currentConnection ?: return
        val expectedGen = connectionGeneration
        graphJob?.cancel()
        val switchingScope = _uiState.value.graphScope != scope
        _uiState.update {
            it.copy(
                graphScope = scope,
                isLoadingGraph = true,
                graphView = if (switchingScope) null else it.graphView,
                errorMessage = null,
            )
        }
        graphJob = viewModelScope.launch {
            val result = if (scope == GRAPH_SCOPE_ALL_CONCEPTS) {
                apiClient.getConceptGraphView(conn)
            } else {
                apiClient.getImportGraphView(conn, scope)
            }
            if (expectedGen != connectionGeneration) return@launch
            when (result) {
                is ApiResult.Success -> {
                    _uiState.update {
                        it.copy(
                            isLoadingGraph = false,
                            graphView = result.data,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    _uiState.update {
                        it.copy(
                            isLoadingGraph = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun selectMemoryFilter(filter: MemoryKindFilter) {
        _uiState.update { it.copy(memoryFilter = filter) }
    }

    fun selectImport(importId: String) {
        val conn = currentConnection ?: return
        val expectedGen = connectionGeneration
        searchJob?.cancel()
        notesJob?.cancel()
        val switchingVault = _uiState.value.selectedImportId != importId
        _uiState.update {
            it.copy(
                selectedImportId = importId,
                isLoadingNotes = true,
                notes = if (switchingVault) emptyList() else it.notes,
                searchQuery = "",
                searchResults = null,
                errorMessage = null,
            )
        }
        notesJob = viewModelScope.launch {
            when (val result = apiClient.getImportGraph(conn, importId)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            isLoadingNotes = false,
                            notes = result.data.notes.sortedBy { note -> note.title.lowercase() },
                        )
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            isLoadingNotes = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun onSearchQueryChanged(query: String) {
        _uiState.update { it.copy(searchQuery = query) }
        val conn = currentConnection ?: return
        val importId = _uiState.value.selectedImportId ?: return
        val trimmed = query.trim()
        searchJob?.cancel()
        if (trimmed.isEmpty()) {
            _uiState.update { it.copy(searchResults = null) }
            return
        }
        val expectedGen = connectionGeneration
        searchJob = viewModelScope.launch {
            when (val result = apiClient.findImportNotes(conn, importId, trimmed)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { it.copy(searchResults = result.data) }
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

    private fun loadOverview(isInitial: Boolean) {
        val conn = currentConnection ?: return
        val expectedGen = connectionGeneration
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.mastery == null && state.memories.isEmpty(),
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            val (masteryResult, memoriesResult, importsResult) = coroutineScope {
                val masteryDeferred = async { apiClient.getMastery(conn) }
                val memoriesDeferred = async { apiClient.listMemories(conn) }
                val importsDeferred = async { apiClient.listImports(conn) }
                Triple(masteryDeferred.await(), memoriesDeferred.await(), importsDeferred.await())
            }
            if (expectedGen != connectionGeneration) return@launch

            val mastery = (masteryResult as? ApiResult.Success)?.data
            val memories = (memoriesResult as? ApiResult.Success)?.data
            val imports = (importsResult as? ApiResult.Success)?.data
            val error = (masteryResult as? ApiResult.Failure)?.message
                ?: (memoriesResult as? ApiResult.Failure)?.message
                ?: (importsResult as? ApiResult.Failure)?.message

            val effectiveImports = imports ?: _uiState.value.imports
            val selectedId = _uiState.value.selectedImportId
                ?.takeIf { id -> effectiveImports.any { it.id == id } }
                ?: effectiveImports.firstOrNull()?.id

            _uiState.update { state ->
                state.copy(
                    isLoading = false,
                    isRefreshing = false,
                    mastery = mastery ?: state.mastery,
                    memories = memories ?: state.memories,
                    imports = effectiveImports,
                    selectedImportId = selectedId,
                    errorMessage = error,
                )
            }

            if (selectedId != null && (_uiState.value.selectedSection == NotesMemorySection.Notes || !isInitial)) {
                selectImport(selectedId)
            }
            if (_uiState.value.selectedSection == NotesMemorySection.Graph) {
                val activeScope = _uiState.value.graphScope
                val validScope = if (activeScope == GRAPH_SCOPE_ALL_CONCEPTS || effectiveImports.any { it.id == activeScope }) {
                    activeScope
                } else {
                    GRAPH_SCOPE_ALL_CONCEPTS
                }
                selectGraphScope(validScope)
            }
        }
    }

    class Factory(
        private val apiClient: MivraLearningClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            NotesMemoryViewModel(apiClient = apiClient) as T
    }
}
