package com.okhayp.mivra.ui.review

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ConceptMastery
import com.okhayp.mivra.data.DueFlashcardsSummary
import com.okhayp.mivra.data.DueReviewItem
import com.okhayp.mivra.data.DueReviewQueue
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.PrerequisiteRecommendation
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class ReviewFilter(val label: String, val reasonKey: String?) {
    All("All", null),
    Missed("Missed", "missed"),
    Unsure("Unsure", "unsure"),
    Retention("Keep fresh", "retention"),
}

data class ReviewUiState(
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val queue: DueReviewQueue = DueReviewQueue(),
    val dueFlashcards: DueFlashcardsSummary = DueFlashcardsSummary(),
    val flashcardSchedules: Map<String, Map<String, FlashcardSchedule>> = emptyMap(),
    val ratingInFlightCardKeys: Set<String> = emptySet(),
    val masteryByConcept: Map<String, ConceptMastery> = emptyMap(),
    val filter: ReviewFilter = ReviewFilter.All,
    val isFlashcardMode: Boolean = false,
    val startingActionKey: String? = null,
    val errorMessage: String? = null,
) {
    val filteredItems: List<DueReviewItem>
        get() = when (val key = filter.reasonKey) {
            null -> queue.items
            else -> queue.items.filter { it.reason == key }
        }
}

class ReviewViewModel(
    private val apiClient: MivraLearningClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ReviewUiState())
    val uiState: StateFlow<ReviewUiState> = _uiState.asStateFlow()

    private var currentConnection: ServerConnection? = null
    private var connectionGeneration: Long = 0L
    private var loadJob: Job? = null
    private var actionJob: Job? = null

    fun bindConnection(connection: ServerConnection) {
        if (currentConnection == connection) return
        val connectionChanged = currentConnection != null
        currentConnection = connection
        if (connectionChanged) {
            connectionGeneration += 1L
            loadJob?.cancel()
            actionJob?.cancel()
            _uiState.value = ReviewUiState(isLoading = true)
        }
        loadReviews(isInitial = true)
    }

    fun clearConnection() {
        connectionGeneration += 1L
        loadJob?.cancel()
        loadJob = null
        actionJob?.cancel()
        actionJob = null
        currentConnection = null
        _uiState.value = ReviewUiState(isLoading = true)
    }

    fun refresh() {
        if (currentConnection == null) return
        loadReviews(isInitial = false)
    }

    fun selectFilter(filter: ReviewFilter) {
        _uiState.update { it.copy(filter = filter) }
    }

    fun setFlashcardMode(enabled: Boolean) {
        _uiState.update { it.copy(isFlashcardMode = enabled) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun startReview(
        concepts: List<String>?,
        actionKey: String,
        onStarted: (session: SessionSummary, initialMessage: String) -> Unit,
    ) {
        val conn = currentConnection ?: return
        if (_uiState.value.startingActionKey != null) return
        val expectedGen = connectionGeneration
        actionJob?.cancel()
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(startingActionKey = actionKey, errorMessage = null) }
            when (val result = apiClient.startReview(conn, concepts)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { it.copy(startingActionKey = null) }
                    onStarted(result.data.session, result.data.message)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            startingActionKey = null,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun startDrill(
        recommendation: PrerequisiteRecommendation,
        onStarted: (session: SessionSummary, initialMessage: String) -> Unit,
    ) {
        val conn = currentConnection ?: return
        if (_uiState.value.startingActionKey != null) return
        val actionKey = "drill:${recommendation.prerequisite}:${recommendation.concept}"
        val expectedGen = connectionGeneration
        actionJob?.cancel()
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(startingActionKey = actionKey, errorMessage = null) }
            when (val result = apiClient.startDrill(conn, recommendation.prerequisite, recommendation.concept)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update { it.copy(startingActionKey = null) }
                    onStarted(result.data.session, result.data.message)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            startingActionKey = null,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun rateDueFlashcard(
        artifactId: String,
        cardId: String,
        rating: String,
        onSuccess: () -> Unit = {},
    ) {
        val conn = currentConnection ?: return
        val cardKey = "$artifactId:$cardId"
        if (cardKey in _uiState.value.ratingInFlightCardKeys) return
        val expectedGen = connectionGeneration
        viewModelScope.launch {
            _uiState.update { it.copy(ratingInFlightCardKeys = it.ratingInFlightCardKeys + cardKey, errorMessage = null) }
            when (val result = apiClient.rateFlashcard(conn, artifactId, cardId, rating)) {
                is ApiResult.Success -> {
                    if (expectedGen != connectionGeneration) return@launch
                    // Refresh aggregate due flashcards BEFORE deciding whether to advance the pager:
                    // if the rated card left the due list (e.g. rated "good" or "easy"), staying at the
                    // current pager index naturally reveals the next due card without skipping it.
                    val refreshed = apiClient.getDueFlashcards(conn)
                    if (expectedGen != connectionGeneration) return@launch
                    val updatedDue = if (refreshed is ApiResult.Success) {
                        refreshed.data
                    } else {
                        _uiState.value.dueFlashcards
                    }
                    val cardStillDue = updatedDue.decks
                        .firstOrNull { it.artifactId == artifactId }
                        ?.cards
                        ?.any { it.id == cardId } == true
                    _uiState.update { state ->
                        val deckMap = state.flashcardSchedules[artifactId].orEmpty() + (cardId to result.data)
                        state.copy(
                            ratingInFlightCardKeys = state.ratingInFlightCardKeys - cardKey,
                            flashcardSchedules = state.flashcardSchedules + (artifactId to deckMap),
                            dueFlashcards = updatedDue,
                        )
                    }
                    if (cardStillDue) {
                        onSuccess()
                    }
                }
                is ApiResult.Failure -> {
                    if (expectedGen != connectionGeneration) return@launch
                    _uiState.update {
                        it.copy(
                            ratingInFlightCardKeys = it.ratingInFlightCardKeys - cardKey,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    private fun loadReviews(isInitial: Boolean) {
        val conn = currentConnection ?: return
        val expectedGen = connectionGeneration
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.queue.items.isEmpty() && state.queue.asOf.isEmpty(),
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            val (dueResult, flashcardsResult, masteryResult) = coroutineScope {
                val dueDeferred = async { apiClient.getDueReviews(conn) }
                val flashcardsDeferred = async { apiClient.getDueFlashcards(conn) }
                val masteryDeferred = async { apiClient.getMastery(conn) }
                Triple(dueDeferred.await(), flashcardsDeferred.await(), masteryDeferred.await())
            }
            if (expectedGen != connectionGeneration) return@launch

            val masteryMap = (masteryResult as? ApiResult.Success)?.data?.let(::indexMastery)
            val dueFlashcards = (flashcardsResult as? ApiResult.Success)?.data
            when (dueResult) {
                is ApiResult.Success -> {
                    _uiState.update { state ->
                        state.copy(
                            isLoading = false,
                            isRefreshing = false,
                            queue = dueResult.data,
                            dueFlashcards = dueFlashcards ?: state.dueFlashcards,
                            masteryByConcept = masteryMap ?: state.masteryByConcept,
                            errorMessage = null,
                        )
                    }
                }
                is ApiResult.Failure -> {
                    _uiState.update { state ->
                        state.copy(
                            isLoading = false,
                            isRefreshing = false,
                            dueFlashcards = dueFlashcards ?: state.dueFlashcards,
                            masteryByConcept = masteryMap ?: state.masteryByConcept,
                            errorMessage = dueResult.message,
                        )
                    }
                }
            }
        }
    }

    private fun indexMastery(record: MasteryRecord): Map<String, ConceptMastery> {
        val all = record.strengths + record.focus + record.practicing + record.unsure + record.notStarted
        return all.associateBy { it.concept }
    }

    class Factory(
        private val apiClient: MivraLearningClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ReviewViewModel(apiClient = apiClient) as T
    }
}
