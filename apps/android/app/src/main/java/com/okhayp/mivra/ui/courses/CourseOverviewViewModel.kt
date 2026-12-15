package com.okhayp.mivra.ui.courses

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class CourseOverviewUiState(
    val courseId: String = "",
    val fallbackTitle: String = "Course",
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val startingTopicId: String? = null,
    val isUndoingSyllabus: Boolean = false,
    val course: CourseView? = null,
    val lessons: CourseLessonsView? = null,
    val mastery: MasteryRecord? = null,
    val errorMessage: String? = null,
) {
    val isActionInFlight: Boolean get() = startingTopicId != null || isUndoingSyllabus
}

class CourseOverviewViewModel(
    private val apiClient: MivraLearningClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(CourseOverviewUiState())
    val uiState: StateFlow<CourseOverviewUiState> = _uiState.asStateFlow()

    private var connection: ServerConnection? = null
    private var generation: Long = 0L
    private var loadJob: Job? = null
    private var actionJob: Job? = null

    fun openCourse(connection: ServerConnection, courseId: String, title: String) {
        val sameCourse = this.connection == connection && _uiState.value.courseId == courseId
        this.connection = connection
        if (sameCourse && _uiState.value.course != null) {
            refresh()
            return
        }
        generation += 1L
        loadJob?.cancel()
        actionJob?.cancel()
        _uiState.value = CourseOverviewUiState(
            courseId = courseId,
            fallbackTitle = title.ifBlank { "Course" },
            isLoading = true,
        )
        loadCourse(courseId, isInitial = true)
    }

    fun clearConnection() {
        generation += 1L
        loadJob?.cancel()
        loadJob = null
        actionJob?.cancel()
        actionJob = null
        connection = null
        _uiState.value = CourseOverviewUiState()
    }

    fun refresh() {
        val courseId = _uiState.value.courseId
        if (connection == null || courseId.isEmpty()) return
        loadCourse(courseId, isInitial = false)
    }

    fun startLesson(topicId: String, onStarted: (LessonResponse) -> Unit) {
        val conn = connection ?: return
        val courseId = _uiState.value.courseId
        if (courseId.isEmpty() || _uiState.value.isActionInFlight) return
        val expectedGen = generation
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(startingTopicId = topicId, errorMessage = null) }
            try {
                when (val result = apiClient.startLesson(conn, courseId, topicId)) {
                    is ApiResult.Success -> {
                        if (expectedGen != generation) return@launch
                        _uiState.update { it.copy(startingTopicId = null) }
                        onStarted(result.data)
                        loadCourse(courseId, isInitial = false)
                    }
                    is ApiResult.Failure -> {
                        if (expectedGen != generation) return@launch
                        _uiState.update {
                            it.copy(
                                startingTopicId = null,
                                errorMessage = result.message,
                            )
                        }
                        if (result.statusCode == 409) {
                            loadCourse(courseId, isInitial = false)
                        }
                    }
                }
            } finally {
                if (expectedGen == generation && _uiState.value.startingTopicId == topicId) {
                    _uiState.update { it.copy(startingTopicId = null) }
                }
            }
        }
    }

    fun undoSyllabusChange() {
        val conn = connection ?: return
        val course = _uiState.value.course ?: return
        val syllabus = course.syllabus ?: return
        if (!syllabus.canUndo || _uiState.value.isActionInFlight) return
        val expectedGen = generation
        actionJob = viewModelScope.launch {
            _uiState.update { it.copy(isUndoingSyllabus = true, errorMessage = null) }
            try {
                when (val result = apiClient.undoSyllabusChange(conn, course.id, syllabus.version)) {
                    is ApiResult.Success -> {
                        if (expectedGen != generation) return@launch
                        _uiState.update { it.copy(isUndoingSyllabus = false, course = result.data) }
                        loadCourse(course.id, isInitial = false)
                    }
                    is ApiResult.Failure -> {
                        if (expectedGen != generation) return@launch
                        _uiState.update {
                            it.copy(
                                isUndoingSyllabus = false,
                                errorMessage = result.message,
                            )
                        }
                        if (result.statusCode == 409) {
                            loadCourse(course.id, isInitial = false)
                        }
                    }
                }
            } finally {
                if (expectedGen == generation && _uiState.value.isUndoingSyllabus) {
                    _uiState.update { it.copy(isUndoingSyllabus = false) }
                }
            }
        }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    private fun loadCourse(courseId: String, isInitial: Boolean) {
        val conn = connection ?: return
        val expectedGen = generation
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            _uiState.update { state ->
                state.copy(
                    isLoading = isInitial && state.course == null,
                    isRefreshing = !isInitial,
                    errorMessage = null,
                )
            }
            val (courseResult, lessonsResult, masteryResult) = coroutineScope {
                val courseDeferred = async { apiClient.getCourse(conn, courseId) }
                val lessonsDeferred = async { apiClient.listCourseLessons(conn, courseId) }
                val masteryDeferred = async { apiClient.getCourseMastery(conn, courseId) }
                Triple(courseDeferred.await(), lessonsDeferred.await(), masteryDeferred.await())
            }
            if (expectedGen != generation) return@launch

            val course = (courseResult as? ApiResult.Success)?.data
            val lessons = (lessonsResult as? ApiResult.Success)?.data
            val mastery = (masteryResult as? ApiResult.Success)?.data
            val error = (courseResult as? ApiResult.Failure)?.message
                ?: (lessonsResult as? ApiResult.Failure)?.message

            _uiState.update { state ->
                state.copy(
                    isLoading = false,
                    isRefreshing = false,
                    course = course ?: state.course,
                    lessons = lessons ?: state.lessons,
                    mastery = mastery ?: state.mastery,
                    errorMessage = error,
                )
            }
        }
    }

    class Factory(
        private val apiClient: MivraLearningClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            CourseOverviewViewModel(apiClient = apiClient) as T
    }
}
