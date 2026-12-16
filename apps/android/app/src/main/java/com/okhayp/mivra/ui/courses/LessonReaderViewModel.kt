package com.okhayp.mivra.ui.courses

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.LessonView
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.ui.artifacts.PlacementChoice
import com.okhayp.mivra.ui.artifacts.buildInterviewContextAnswer
import com.okhayp.mivra.ui.artifacts.buildPlacementAnswer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

data class LessonReaderUiState(
    val courseId: String = "",
    val lessonId: String = "",
    val courseTitle: String = "Lesson",
    val focusSectionId: String? = null,
    val isLoading: Boolean = true,
    val lesson: LessonView? = null,
    val revision: String? = null,
    val courseLessons: CourseLessonsView? = null,
    val isFinishing: Boolean = false,
    val isRetrying: Boolean = false,
    val isStartingNext: Boolean = false,
    val submittingArtifactIds: Set<String> = emptySet(),
    val flashcardSchedules: Map<String, Map<String, FlashcardSchedule>> = emptyMap(),
    val ratingFlashcardKeys: Set<String> = emptySet(),
    val errorMessage: String? = null,
)

class LessonReaderViewModel(
    private val apiClient: MivraLearningClient,
    private val enableLongPoll: Boolean = true,
    private val isOfflineProvider: () -> Boolean = { false },
) : ViewModel() {

    private val _uiState = MutableStateFlow(LessonReaderUiState())
    val uiState: StateFlow<LessonReaderUiState> = _uiState.asStateFlow()

    private var connection: ServerConnection? = null
    private var generation: Long = 0L
    private var followJob: Job? = null
    private var courseLessonsJob: Job? = null
    private var actionJob: Job? = null
    private val loadedFlashcardDecks = mutableSetOf<String>()

    fun openLesson(
        connection: ServerConnection,
        courseId: String,
        lessonId: String,
        courseTitle: String,
        focusSectionId: String? = null,
    ) {
        val sameLesson = this.connection == connection && _uiState.value.lessonId == lessonId
        this.connection = connection
        if (sameLesson && _uiState.value.lesson != null) {
            if (focusSectionId != null) {
                _uiState.update { it.copy(focusSectionId = focusSectionId) }
            }
            ensureFollowing()
            return
        }
        generation += 1L
        followJob?.cancel()
        courseLessonsJob?.cancel()
        actionJob?.cancel()
        loadedFlashcardDecks.clear()

        _uiState.value = LessonReaderUiState(
            courseId = courseId,
            lessonId = lessonId,
            courseTitle = courseTitle.ifBlank { "Lesson" },
            focusSectionId = focusSectionId,
            isLoading = true,
        )
        startFollowingLesson(lessonId)
        loadCourseLessons(courseId)
    }

    fun ensureFollowing() {
        val lessonId = _uiState.value.lessonId
        val lesson = _uiState.value.lesson
        if (connection == null || lessonId.isEmpty()) return
        if (lesson != null && lesson.isFrozen) return
        if (followJob?.isActive == true) return
        startFollowingLesson(lessonId, initialRevision = _uiState.value.revision)
    }

    fun stopFollowing() {
        followJob?.cancel()
        followJob = null
    }

    fun clearConnection() {
        generation += 1L
        followJob?.cancel()
        followJob = null
        courseLessonsJob?.cancel()
        courseLessonsJob = null
        actionJob?.cancel()
        actionJob = null
        loadedFlashcardDecks.clear()
        connection = null
        _uiState.value = LessonReaderUiState()
    }

    fun consumeFocusSection() {
        _uiState.update { it.copy(focusSectionId = null) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun refresh() {
        val lessonId = _uiState.value.lessonId
        if (connection == null || lessonId.isEmpty()) return
        startFollowingLesson(lessonId)
        val courseId = _uiState.value.courseId
        if (courseId.isNotEmpty()) loadCourseLessons(courseId)
    }

    fun submitMultipleChoice(artifactId: String, optionIndex: Int) {
        val answer = buildJsonObject { put("optionIndex", JsonPrimitive(optionIndex)) }
        submitArtifactAttempt(artifactId, answer)
    }

    fun submitPlacementQuestion(artifactId: String, choice: PlacementChoice) {
        submitArtifactAttempt(artifactId, buildPlacementAnswer(choice))
    }

    fun submitInterviewContext(artifactId: String, text: String?, skipped: Boolean) {
        submitArtifactAttempt(artifactId, buildInterviewContextAnswer(text, skipped))
    }

    private fun submitArtifactAttempt(artifactId: String, answer: JsonElement) {
        val conn = connection ?: return
        if (artifactId in _uiState.value.submittingArtifactIds) return
        val expectedGen = generation
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    submittingArtifactIds = it.submittingArtifactIds + artifactId,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.submitArtifactAttempt(conn, artifactId, answer)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    applyUpdatedArtifact(result.data)
                    _uiState.update { it.copy(submittingArtifactIds = it.submittingArtifactIds - artifactId) }
                    // Refresh lesson once so server-computed checks.answered and canFinish stay exact.
                    refreshLessonSnapshot(conn, _uiState.value.lessonId, expectedGen)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update {
                        it.copy(
                            submittingArtifactIds = it.submittingArtifactIds - artifactId,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun rateFlashcard(
        artifactId: String,
        cardId: String,
        rating: String,
        onSuccess: () -> Unit = {},
    ) {
        val conn = connection ?: return
        val key = "$artifactId:$cardId"
        if (key in _uiState.value.ratingFlashcardKeys) return
        val expectedGen = generation
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    ratingFlashcardKeys = it.ratingFlashcardKeys + key,
                    errorMessage = null,
                )
            }
            when (val result = apiClient.rateFlashcard(conn, artifactId, cardId, rating)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update { state ->
                        val deckMap = state.flashcardSchedules[artifactId].orEmpty() + (cardId to result.data)
                        state.copy(
                            ratingFlashcardKeys = state.ratingFlashcardKeys - key,
                            flashcardSchedules = state.flashcardSchedules + (artifactId to deckMap),
                        )
                    }
                    onSuccess()
                }
                is ApiResult.Failure -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update {
                        it.copy(
                            ratingFlashcardKeys = it.ratingFlashcardKeys - key,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun finishLesson() {
        val conn = connection ?: return
        val lesson = _uiState.value.lesson ?: return
        if (!lesson.canFinish || _uiState.value.isFinishing) return
        val expectedGen = generation
        actionJob?.cancel()
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(isFinishing = true, errorMessage = null) }
            when (val result = apiClient.finishLesson(conn, lesson.id)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    applyLessonResponse(result.data)
                    _uiState.update { it.copy(isFinishing = false) }
                    followJob?.cancel()
                    loadCourseLessons(_uiState.value.courseId)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update {
                        it.copy(
                            isFinishing = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun retryLesson() {
        val conn = connection ?: return
        val lesson = _uiState.value.lesson ?: return
        if (_uiState.value.isRetrying) return
        val expectedGen = generation
        actionJob?.cancel()
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(isRetrying = true, errorMessage = null) }
            when (val result = apiClient.retryLesson(conn, lesson.id)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    applyLessonResponse(result.data)
                    _uiState.update { it.copy(isRetrying = false) }
                    startFollowingLesson(lesson.id, initialRevision = result.data.revision)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update {
                        it.copy(
                            isRetrying = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    fun startNextLesson(topicId: String, onStarted: (LessonResponse) -> Unit) {
        val conn = connection ?: return
        val courseId = _uiState.value.courseId
        if (courseId.isEmpty() || _uiState.value.isStartingNext) return
        val expectedGen = generation
        actionJob?.cancel()
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(isStartingNext = true, errorMessage = null) }
            when (val result = apiClient.startLesson(conn, courseId, topicId)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update { it.copy(isStartingNext = false) }
                    onStarted(result.data)
                }
                is ApiResult.Failure -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update {
                        it.copy(
                            isStartingNext = false,
                            errorMessage = result.message,
                        )
                    }
                }
            }
        }
    }

    private fun startFollowingLesson(lessonId: String, initialRevision: String? = null) {
        val conn = connection ?: return
        val expectedGen = generation
        followJob?.cancel()
        followJob = viewModelScope.launch {
            var currentRevision = initialRevision
            var consecutiveFailures = 0
            try {
                while (expectedGen == generation) {
                    val result = apiClient.getLesson(conn, lessonId, after = currentRevision)
                    if (expectedGen != generation) return@launch
                    when (result) {
                        is ApiResult.Success -> {
                            consecutiveFailures = 0
                            currentRevision = result.data.revision
                            applyLessonResponse(result.data)
                            // A finished lesson is frozen (ADR-011), and offline mode skips long-poll retries.
                            if (result.data.lesson.isFrozen || !enableLongPoll || isOfflineProvider()) {
                                return@launch
                            }
                        }
                        is ApiResult.Failure -> {
                            _uiState.update {
                                it.copy(
                                    isLoading = false,
                                    errorMessage = result.message,
                                )
                            }
                            if (!enableLongPoll || isOfflineProvider() || result.statusCode == 404 || result.isAuthError) {
                                return@launch
                            }
                            val backoffMs = (1000L * (1L shl consecutiveFailures.coerceAtMost(4))).coerceAtMost(10_000L)
                            consecutiveFailures += 1
                            delay(backoffMs)
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            }
        }
    }

    private suspend fun refreshLessonSnapshot(
        conn: ServerConnection,
        lessonId: String,
        expectedGen: Long,
    ) {
        if (lessonId.isEmpty()) return
        when (val result = apiClient.getLesson(conn, lessonId, after = null)) {
            is ApiResult.Success -> {
                if (expectedGen == generation) {
                    applyLessonResponse(result.data)
                }
            }
            is ApiResult.Failure -> Unit
        }
    }

    private fun applyLessonResponse(response: LessonResponse) {
        _uiState.update { state ->
            state.copy(
                isLoading = false,
                lesson = response.lesson,
                revision = response.revision,
                errorMessage = null,
            )
        }
        loadFlashcardSchedulesIfNeeded(response.lesson)
    }

    private fun applyUpdatedArtifact(updated: ArtifactView) {
        _uiState.update { state ->
            val currentLesson = state.lesson ?: return@update state
            val updatedSections = currentLesson.sections.map { section ->
                if (section is LessonArtifactSection && section.artifact.id == updated.id) {
                    section.copy(artifact = updated)
                } else {
                    section
                }
            }
            state.copy(lesson = currentLesson.copy(sections = updatedSections))
        }
    }

    private fun loadFlashcardSchedulesIfNeeded(lesson: LessonView) {
        val conn = connection ?: return
        val expectedGen = generation
        val deckIds = lesson.sections
            .filterIsInstance<LessonArtifactSection>()
            .mapNotNull { (it.artifact as? FlashcardDeckArtifactView)?.id }
            .filter { loadedFlashcardDecks.add(it) }

        for (deckId in deckIds) {
            viewModelScope.launch {
                when (val result = apiClient.getFlashcardSchedule(conn, deckId)) {
                    is ApiResult.Success -> {
                        if (expectedGen != generation) return@launch
                        applyDeckSchedule(result.data)
                    }
                    is ApiResult.Failure -> {
                        loadedFlashcardDecks.remove(deckId)
                    }
                }
            }
        }
    }

    private fun applyDeckSchedule(schedule: FlashcardDeckSchedule) {
        val byCard = schedule.cards.associateBy { it.cardId }
        _uiState.update { state ->
            state.copy(
                flashcardSchedules = state.flashcardSchedules + (schedule.artifactId to byCard),
            )
        }
    }

    private fun loadCourseLessons(courseId: String) {
        val conn = connection ?: return
        if (courseId.isEmpty()) return
        val expectedGen = generation
        courseLessonsJob?.cancel()
        courseLessonsJob = viewModelScope.launch {
            when (val result = apiClient.listCourseLessons(conn, courseId)) {
                is ApiResult.Success -> {
                    if (expectedGen != generation) return@launch
                    _uiState.update { it.copy(courseLessons = result.data) }
                }
                is ApiResult.Failure -> Unit
            }
        }
    }

    class Factory(
        private val apiClient: MivraLearningClient,
        private val isOfflineProvider: () -> Boolean = { false },
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            LessonReaderViewModel(
                apiClient = apiClient,
                isOfflineProvider = isOfflineProvider,
            ) as T
    }
}
