package com.okhayp.mivra.ui

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ConceptMastery
import com.okhayp.mivra.data.CourseLessonStub
import com.okhayp.mivra.data.CourseLessonTopicRow
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.DueReviewItem
import com.okhayp.mivra.data.DueReviewQueue
import com.okhayp.mivra.data.FlashcardDeckSchedule
import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.LessonChecksProgress
import com.okhayp.mivra.data.LessonProseSection
import com.okhayp.mivra.data.LessonResponse
import com.okhayp.mivra.data.LessonView
import com.okhayp.mivra.data.MasteryEvidence
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.NoteGraph
import com.okhayp.mivra.data.NoteGraphNote
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.PrerequisiteRecommendation
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.StartDrillResponse
import com.okhayp.mivra.data.StartReviewResponse
import com.okhayp.mivra.data.SyllabusTopic
import com.okhayp.mivra.data.SyllabusView
import com.okhayp.mivra.data.VaultImportView
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.Flashcard
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.FlashcardDeckSpec
import com.okhayp.mivra.protocol.MultipleChoiceAnswer
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import com.okhayp.mivra.protocol.MultipleChoiceAttempt
import com.okhayp.mivra.protocol.MultipleChoiceGrade
import com.okhayp.mivra.protocol.MultipleChoicePublic
import com.okhayp.mivra.protocol.PublicChoiceOption
import com.okhayp.mivra.ui.courses.CourseOverviewViewModel
import com.okhayp.mivra.ui.courses.CoursesViewModel
import com.okhayp.mivra.ui.courses.LessonReaderViewModel
import com.okhayp.mivra.ui.notes.MemoryKindFilter
import com.okhayp.mivra.ui.notes.NoteDetailViewModel
import com.okhayp.mivra.ui.notes.NotesMemorySection
import com.okhayp.mivra.ui.notes.NotesMemoryViewModel
import com.okhayp.mivra.ui.review.ReviewFilter
import com.okhayp.mivra.ui.review.ReviewViewModel
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement

@OptIn(ExperimentalCoroutinesApi::class)
class LearningViewModelsTest {

    private val testDispatcher = StandardTestDispatcher()
    private val connection = ServerConnection(url = "https://mivra.example.com", token = "tok")

    @BeforeTest
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @AfterTest
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun coursesAndCourseOverviewLoadAndStartNextLesson() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        val coursesVm = CoursesViewModel(fake)
        coursesVm.bindConnection(connection)
        advanceUntilIdle()

        assertFalse(coursesVm.uiState.value.isLoading)
        assertEquals(1, coursesVm.uiState.value.courses.size)
        assertEquals("Linear Algebra", coursesVm.uiState.value.courses.first().title)

        val overviewVm = CourseOverviewViewModel(fake)
        overviewVm.openCourse(connection, "c1", "Linear Algebra")
        advanceUntilIdle()

        assertEquals("Understand eigenvectors", overviewVm.uiState.value.course?.goal)
        assertEquals("t2", overviewVm.uiState.value.lessons?.nextTopicId)

        var startedLessonId: String? = null
        overviewVm.startLesson("t2") { startedLessonId = it.lesson.id }
        advanceUntilIdle()
        assertEquals("l-new", startedLessonId)
    }

    @Test
    fun lessonReaderSubmitsCheckRatesFlashcardAndFinishesLesson() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        val vm = LessonReaderViewModel(fake, enableLongPoll = false)
        vm.openLesson(connection, "c1", "l1", "Linear Algebra")
        advanceUntilIdle()

        val initialLesson = vm.uiState.value.lesson
        assertNotNull(initialLesson)
        assertFalse(initialLesson.isFrozen)
        assertEquals(0, initialLesson.checks.answered)

        vm.submitMultipleChoice("mc-1", 1)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.lesson?.canFinish == true)
        assertEquals(1, vm.uiState.value.lesson?.checks?.answered)

        vm.rateFlashcard("deck-1", "card-1", "good")
        advanceUntilIdle()
        assertEquals(3, vm.uiState.value.flashcardSchedules["deck-1"]?.get("card-1")?.intervalDays)

        vm.finishLesson()
        advanceUntilIdle()
        assertTrue(vm.uiState.value.lesson?.isFrozen == true)
    }

    @Test
    fun reviewViewModelFiltersQueueAndStartsReviewAndDrill() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        val vm = ReviewViewModel(fake)
        vm.bindConnection(connection)
        advanceUntilIdle()

        assertEquals(2, vm.uiState.value.queue.total)
        assertEquals(2, vm.uiState.value.filteredItems.size)

        vm.selectFilter(ReviewFilter.Missed)
        assertEquals(1, vm.uiState.value.filteredItems.size)
        assertEquals("chain rule", vm.uiState.value.filteredItems.first().concept)

        var startedMessage: String? = null
        vm.startReview(listOf("chain rule"), "batch") { _, msg -> startedMessage = msg }
        advanceUntilIdle()
        assertEquals("Let's check chain rule.", startedMessage)

        var drillMessage: String? = null
        vm.startDrill(fake.sampleRecommendation) { _, msg -> drillMessage = msg }
        advanceUntilIdle()
        assertEquals("Let's drill derivatives first.", drillMessage)
    }

    @Test
    fun notesMemoryAndNoteDetailLoadFilterAndSearch() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        val vm = NotesMemoryViewModel(fake)
        vm.bindConnection(connection)
        advanceUntilIdle()

        assertEquals(2, vm.uiState.value.memories.size)
        vm.selectMemoryFilter(MemoryKindFilter.Goal)
        assertEquals(1, vm.uiState.value.filteredMemories.size)

        vm.selectSection(NotesMemorySection.Notes)
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.notes.size)

        vm.onSearchQueryChanged("Vec")
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.searchResults?.size)

        val detailVm = NoteDetailViewModel(fake)
        detailVm.openNote(connection, "n1", "Vectors")
        advanceUntilIdle()
        assertEquals("Vectors", detailVm.uiState.value.note?.title)
        assertTrue(detailVm.uiState.value.note?.body?.contains("Magnitude") == true)
    }

    private class FakeLearningClient : MivraLearningClient {
        val sampleRecommendation = PrerequisiteRecommendation(
            concept = "chain rule",
            prerequisite = "derivatives",
            prerequisiteStatus = "focus",
        )

        private var mcAnswered = false
        private var lessonFinished = false

        private fun buildLesson(): LessonView {
            val mc = MultipleChoiceArtifactView(
                id = "mc-1",
                createdAt = "2026-12-16T00:00:00.000Z",
                spec = MultipleChoicePublic(
                    concept = "determinant",
                    question = "What is det(I)?",
                    options = listOf(PublicChoiceOption("0"), PublicChoiceOption("1")),
                ),
                latestAttempt = if (mcAnswered) {
                    MultipleChoiceAttempt(
                        answer = MultipleChoiceAnswer(1),
                        grade = MultipleChoiceGrade(true, 1, "Identity preserves area."),
                        createdAt = "2026-12-16T00:05:00.000Z",
                    )
                } else {
                    null
                },
            )
            val deck = FlashcardDeckArtifactView(
                id = "deck-1",
                createdAt = "2026-12-16T00:00:00.000Z",
                spec = FlashcardDeckSpec(
                    title = "Key terms",
                    cards = listOf(Flashcard(id = "card-1", front = "det(I)", back = "1")),
                ),
            )
            return LessonView(
                id = "l1",
                courseId = "c1",
                topicId = "t1",
                topicTitle = "Determinants",
                status = if (lessonFinished) "finished" else "ready",
                sections = listOf(
                    LessonProseSection(id = "s1", title = "Intro", markdown = "Determinants scale area."),
                    LessonArtifactSection(id = "s2", title = "Check", artifact = mc),
                    LessonArtifactSection(id = "s3", title = "Flashcards", artifact = deck),
                ),
                checks = LessonChecksProgress(total = 1, answered = if (mcAnswered) 1 else 0),
                canFinish = mcAnswered && !lessonFinished,
                finishedAt = if (lessonFinished) "2026-12-16T00:10:00.000Z" else null,
            )
        }

        override suspend fun listCourses(connection: ServerConnection): ApiResult<List<CourseSummaryView>> =
            ApiResult.Success(
                listOf(
                    CourseSummaryView(
                        id = "c1",
                        sessionId = "sess-c1",
                        title = "Linear Algebra",
                        icon = "sigma",
                        lessonsFinished = 1,
                        topicCount = 2,
                    ),
                ),
            )

        override suspend fun getCourse(connection: ServerConnection, courseId: String): ApiResult<CourseView> =
            ApiResult.Success(
                CourseView(
                    id = courseId,
                    sessionId = "sess-c1",
                    goal = "Understand eigenvectors",
                    syllabus = SyllabusView(
                        version = 1,
                        source = "interview",
                        topics = listOf(
                            SyllabusTopic("t1", "Determinants", "Area scaling", "Foundation", false, listOf("determinant")),
                            SyllabusTopic("t2", "Eigenvalues", "Invariant directions", "Core goal", true, listOf("eigenvalues")),
                        ),
                    ),
                ),
            )

        override suspend fun listCourseLessons(connection: ServerConnection, courseId: String): ApiResult<CourseLessonsView> =
            ApiResult.Success(
                CourseLessonsView(
                    topics = listOf(
                        CourseLessonTopicRow("t1", "Determinants", CourseLessonStub("l1", "finished")),
                        CourseLessonTopicRow("t2", "Eigenvalues", null),
                    ),
                    currentLessonId = "l1",
                    nextTopicId = "t2",
                ),
            )

        override suspend fun getCourseMastery(connection: ServerConnection, courseId: String): ApiResult<MasteryRecord> =
            ApiResult.Success(MasteryRecord(scope = "course", courseId = courseId))

        override suspend fun startLesson(
            connection: ServerConnection,
            courseId: String,
            topicId: String,
        ): ApiResult<LessonResponse> = ApiResult.Success(
            LessonResponse(
                lesson = buildLesson().copy(id = "l-new", topicId = topicId, status = "generating"),
                revision = "rev-new",
            ),
        )

        override suspend fun getLesson(
            connection: ServerConnection,
            lessonId: String,
            after: String?,
        ): ApiResult<LessonResponse> = ApiResult.Success(LessonResponse(buildLesson(), "rev-1"))

        override suspend fun finishLesson(connection: ServerConnection, lessonId: String): ApiResult<LessonResponse> {
            lessonFinished = true
            return ApiResult.Success(LessonResponse(buildLesson(), "rev-final"))
        }

        override suspend fun retryLesson(connection: ServerConnection, lessonId: String): ApiResult<LessonResponse> =
            ApiResult.Success(LessonResponse(buildLesson().copy(status = "generating"), "rev-retry"))

        override suspend fun undoSyllabusChange(
            connection: ServerConnection,
            courseId: String,
            version: Int,
        ): ApiResult<CourseView> = getCourse(connection, courseId)

        override suspend fun submitArtifactAttempt(
            connection: ServerConnection,
            artifactId: String,
            answer: JsonElement,
        ): ApiResult<ArtifactView> {
            mcAnswered = true
            val section = buildLesson().sections.filterIsInstance<LessonArtifactSection>()
                .first { it.artifact.id == artifactId }
            return ApiResult.Success(section.artifact)
        }

        override suspend fun getDueReviews(connection: ServerConnection): ApiResult<DueReviewQueue> =
            ApiResult.Success(
                DueReviewQueue(
                    items = listOf(
                        DueReviewItem(
                            concept = "chain rule",
                            reason = "missed",
                            lastAttemptAt = "2026-12-15T00:00:00.000Z",
                            dueAt = "2026-12-15T00:00:00.000Z",
                            overdueDays = 1,
                        ),
                        DueReviewItem(
                            concept = "product rule",
                            reason = "retention",
                            lastAttemptAt = "2026-12-10T00:00:00.000Z",
                            streak = 2,
                            intervalDays = 5,
                            dueAt = "2026-12-15T00:00:00.000Z",
                            overdueDays = 1,
                        ),
                    ),
                    total = 2,
                    asOf = "2026-12-16T00:00:00.000Z",
                    recommendations = listOf(sampleRecommendation),
                ),
            )

        override suspend fun startReview(
            connection: ServerConnection,
            concepts: List<String>?,
        ): ApiResult<StartReviewResponse> = ApiResult.Success(
            StartReviewResponse(
                session = SessionSummary("s-rev", "Review", "2026-12-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"),
                message = "Let's check ${concepts?.firstOrNull() ?: "due concepts"}.",
            ),
        )

        override suspend fun startDrill(
            connection: ServerConnection,
            prerequisite: String,
            concept: String,
        ): ApiResult<StartDrillResponse> = ApiResult.Success(
            StartDrillResponse(
                session = SessionSummary("s-drill", "Drill", "2026-12-16T00:00:00.000Z", "2026-12-16T00:00:00.000Z"),
                message = "Let's drill $prerequisite first.",
            ),
        )

        override suspend fun getFlashcardSchedule(
            connection: ServerConnection,
            artifactId: String,
        ): ApiResult<FlashcardDeckSchedule> = ApiResult.Success(FlashcardDeckSchedule(artifactId = artifactId))

        override suspend fun rateFlashcard(
            connection: ServerConnection,
            artifactId: String,
            cardId: String,
            rating: String,
        ): ApiResult<FlashcardSchedule> = ApiResult.Success(
            FlashcardSchedule(cardId = cardId, rating = rating, intervalDays = 3),
        )

        override suspend fun listMemories(connection: ServerConnection): ApiResult<List<MemoryView>> =
            ApiResult.Success(
                listOf(
                    MemoryView(id = "m1", kind = "goal", text = "Master calculus"),
                    MemoryView(id = "m2", kind = "misconception", text = "Confuses dot and cross product", concept = "dot product"),
                ),
            )

        override suspend fun getMastery(connection: ServerConnection): ApiResult<MasteryRecord> =
            ApiResult.Success(
                MasteryRecord(
                    evidence = MasteryEvidence(attempts = 4, graded = 4, recent = 4),
                    strengths = listOf(ConceptMastery(concept = "determinant", status = "strength", attempts = 2, correct = 2)),
                    focus = listOf(ConceptMastery(concept = "chain rule", status = "focus", attempts = 2, incorrect = 2)),
                ),
            )

        override suspend fun listImports(connection: ServerConnection): ApiResult<List<VaultImportView>> =
            ApiResult.Success(listOf(VaultImportView(id = "imp-1", name = "Math Vault", noteCount = 1)))

        override suspend fun getImportGraph(connection: ServerConnection, importId: String): ApiResult<NoteGraph> =
            ApiResult.Success(
                NoteGraph(notes = listOf(NoteGraphNote(id = "n1", path = "Math/Vectors.md", title = "Vectors", tags = listOf("math")))),
            )

        override suspend fun findImportNotes(
            connection: ServerConnection,
            importId: String,
            query: String,
        ): ApiResult<List<NoteSummary>> = ApiResult.Success(
            listOf(NoteSummary(id = "n1", title = "Vectors", path = "Math/Vectors.md")),
        )

        override suspend fun getNote(connection: ServerConnection, noteId: String): ApiResult<NoteView> =
            ApiResult.Success(
                NoteView(
                    id = noteId,
                    importId = "imp-1",
                    path = "Math/Vectors.md",
                    title = "Vectors",
                    tags = listOf("math"),
                    body = "# Vectors\nMagnitude and direction.",
                ),
            )
    }
}
