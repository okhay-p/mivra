package com.okhayp.mivra.ui

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.ConceptMastery
import com.okhayp.mivra.data.CourseLessonStub
import com.okhayp.mivra.data.CourseLessonTopicRow
import com.okhayp.mivra.data.CourseLessonsView
import com.okhayp.mivra.data.CourseSummaryView
import com.okhayp.mivra.data.CourseView
import com.okhayp.mivra.data.DueFlashcardItem
import com.okhayp.mivra.data.DueFlashcardDeck
import com.okhayp.mivra.data.DueFlashcardsSummary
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
import com.okhayp.mivra.data.NoteGraphView
import com.okhayp.mivra.data.NoteSummary
import com.okhayp.mivra.data.NoteView
import com.okhayp.mivra.data.PrerequisiteRecommendation
import com.okhayp.mivra.data.RoadmapView
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.SourceView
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
import com.okhayp.mivra.ui.courses.lessonArtifactInteractionMode
import com.okhayp.mivra.ui.markdown.LazyMarkdownItem
import com.okhayp.mivra.ui.markdown.MAX_LAZY_TABLE_COLUMNS
import com.okhayp.mivra.ui.markdown.MarkdownParser
import com.okhayp.mivra.ui.markdown.flattenMarkdownBlocksForLazyList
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
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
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

        // Frozen lessons freeze checks but still allow flashcard rating for spaced repetition.
        val frozenMode = lessonArtifactInteractionMode(isFrozenLesson = true)
        assertTrue(frozenMode.checksReadOnly)
        assertFalse(frozenMode.flashcardsReadOnly)

        var confirmedOnFrozen = false
        vm.rateFlashcard("deck-1", "card-1", "easy") { confirmedOnFrozen = true }
        advanceUntilIdle()
        assertTrue(confirmedOnFrozen)
        assertEquals("easy", vm.uiState.value.flashcardSchedules["deck-1"]?.get("card-1")?.rating)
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

        // Reopening the same note revalidates against the server.
        fake.noteBody = "# Vectors\nUpdated after vault re-import."
        detailVm.openNote(connection, "n1", "Vectors")
        advanceUntilIdle()
        assertTrue(detailVm.uiState.value.note?.body?.contains("Updated after vault re-import") == true)
    }

    @Test
    fun dueFlashcardSequentialRatingNeverSkipsNextCard() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        val remainingCards = mutableListOf(
            DueFlashcardItem(id = "card-A", front = "Q A", back = "Ans A"),
            DueFlashcardItem(id = "card-B", front = "Q B", back = "Ans B"),
            DueFlashcardItem(id = "card-C", front = "Q C", back = "Ans C"),
        )
        fake.getDueFlashcardsOverride = {
            val snapshot = remainingCards.toList()
            ApiResult.Success(
                DueFlashcardsSummary(
                    dueCount = snapshot.size,
                    asOf = "2026-12-16T00:00:00.000Z",
                    decks = if (snapshot.isEmpty()) {
                        emptyList()
                    } else {
                        listOf(
                            DueFlashcardDeck(
                                artifactId = "deck-1",
                                sessionId = "s-1",
                                title = "Calculus Recall",
                                dueCount = snapshot.size,
                                cards = snapshot,
                            ),
                        )
                    },
                ),
            )
        }
        fake.rateFlashcardOverride = { _, cardId, rating ->
            if (rating != "again") {
                remainingCards.removeAll { it.id == cardId }
            }
            ApiResult.Success(
                FlashcardSchedule(
                    cardId = cardId,
                    rating = rating,
                    intervalDays = if (rating == "again") 0 else 3,
                ),
            )
        }

        val vm = ReviewViewModel(fake)
        vm.bindConnection(connection)
        advanceUntilIdle()

        assertEquals(
            listOf("card-A", "card-B", "card-C"),
            vm.uiState.value.dueFlashcards.decks.single().cards.map { it.id },
        )

        // Simulate pager at index 0 ("card-A"). Rating A "good" removes A from due list;
        // onSuccess must NOT fire so the pager stays at index 0 (now "card-B") instead of
        // advancing to index 1 ("card-C") and skipping "card-B".
        var pagerIndex = 0
        var onSuccessCalls = 0
        vm.rateDueFlashcard("deck-1", "card-A", "good") {
            onSuccessCalls += 1
            pagerIndex += 1
        }
        advanceUntilIdle()

        assertEquals(0, onSuccessCalls)
        val afterA = vm.uiState.value.dueFlashcards.decks.single().cards.map { it.id }
        assertEquals(listOf("card-B", "card-C"), afterA)
        assertEquals("card-B", afterA[pagerIndex.coerceIn(0, afterA.lastIndex)])

        // Rating B "again" keeps B in the due list; onSuccess MUST fire so the learner advances to C.
        vm.rateDueFlashcard("deck-1", "card-B", "again") {
            onSuccessCalls += 1
            pagerIndex += 1
        }
        advanceUntilIdle()

        assertEquals(1, onSuccessCalls)
        val afterB = vm.uiState.value.dueFlashcards.decks.single().cards.map { it.id }
        assertEquals(listOf("card-B", "card-C"), afterB)
        assertEquals("card-C", afterB[pagerIndex.coerceIn(0, afterB.lastIndex)])

        // Rating C "easy" removes C; onSuccess does not fire, and clamped index returns to B.
        vm.rateDueFlashcard("deck-1", "card-C", "easy") {
            onSuccessCalls += 1
            pagerIndex += 1
        }
        advanceUntilIdle()

        assertEquals(1, onSuccessCalls)
        val afterC = vm.uiState.value.dueFlashcards.decks.single().cards.map { it.id }
        assertEquals(listOf("card-B"), afterC)
        assertEquals("card-B", afterC[pagerIndex.coerceIn(0, afterC.lastIndex)])
    }

    @Test
    fun lessonReaderRestartsLiveFollowingOnReopenAndRotation() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        val pollGate1 = CompletableDeferred<Unit>()
        val pollGate2 = CompletableDeferred<Unit>()
        var pollCalls = 0
        fake.getLessonOverride = { _, after ->
            pollCalls += 1
            when (after) {
                null -> ApiResult.Success(
                    LessonResponse(
                        lesson = fake.sampleGeneratingLesson(sectionCount = 1),
                        revision = "rev-1",
                    ),
                )
                "rev-1" -> {
                    pollGate1.await()
                    ApiResult.Success(
                        LessonResponse(
                            lesson = fake.sampleGeneratingLesson(sectionCount = 2),
                            revision = "rev-2",
                        ),
                    )
                }
                else -> {
                    pollGate2.await()
                    ApiResult.Success(
                        LessonResponse(
                            lesson = fake.sampleGeneratingLesson(sectionCount = 2, status = "finished"),
                            revision = "rev-3",
                        ),
                    )
                }
            }
        }

        val vm = LessonReaderViewModel(fake, enableLongPoll = true)
        vm.openLesson(connection, "c1", "l1", "Linear Algebra")
        testDispatcher.scheduler.runCurrent()
        assertEquals(1, vm.uiState.value.lesson?.sections?.size)

        // Navigate away (cancels followJob), then reopen the same active lesson.
        vm.stopFollowing()
        vm.openLesson(connection, "c1", "l1", "Linear Algebra")
        pollGate1.complete(Unit)
        testDispatcher.scheduler.runCurrent()
        assertEquals(2, vm.uiState.value.lesson?.sections?.size)

        // Simulate configuration recreation: DisposableEffect disposes then re-enters via ensureFollowing().
        vm.stopFollowing()
        vm.ensureFollowing()
        pollGate2.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.lesson?.isFrozen == true)

        // Once frozen, ensureFollowing() does not poll again.
        val callsAfterFreeze = pollCalls
        vm.ensureFollowing()
        advanceUntilIdle()
        assertEquals(callsAfterFreeze, pollCalls)
    }

    @Test
    fun courseOverviewMutuallyExcludesStartLessonAndUndoSyllabus() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        fake.canUndoSyllabus = true

        // Ordering 1: startLesson in flight -> undoSyllabusChange is ignored, flag clears cleanly.
        val startGate = CompletableDeferred<Unit>()
        fake.startLessonGate = startGate
        val vm1 = CourseOverviewViewModel(fake)
        vm1.openCourse(connection, "c1", "Linear Algebra")
        advanceUntilIdle()

        var startedCount = 0
        vm1.startLesson("t2") { startedCount += 1 }
        testDispatcher.scheduler.runCurrent()
        assertTrue(vm1.uiState.value.isActionInFlight)
        assertEquals("t2", vm1.uiState.value.startingTopicId)

        vm1.undoSyllabusChange()
        assertFalse(vm1.uiState.value.isUndoingSyllabus)
        assertEquals("t2", vm1.uiState.value.startingTopicId)

        startGate.complete(Unit)
        advanceUntilIdle()
        assertEquals(1, startedCount)
        assertFalse(vm1.uiState.value.isActionInFlight)
        assertNull(vm1.uiState.value.startingTopicId)

        // Ordering 2: undoSyllabusChange in flight -> startLesson is ignored, flag clears cleanly.
        val undoGate = CompletableDeferred<Unit>()
        fake.startLessonGate = null
        fake.undoSyllabusGate = undoGate
        val vm2 = CourseOverviewViewModel(fake)
        vm2.openCourse(connection, "c1", "Linear Algebra")
        advanceUntilIdle()

        vm2.undoSyllabusChange()
        testDispatcher.scheduler.runCurrent()
        assertTrue(vm2.uiState.value.isActionInFlight)
        assertTrue(vm2.uiState.value.isUndoingSyllabus)

        var blockedStart = false
        vm2.startLesson("t2") { blockedStart = true }
        assertNull(vm2.uiState.value.startingTopicId)
        assertTrue(vm2.uiState.value.isUndoingSyllabus)

        undoGate.complete(Unit)
        advanceUntilIdle()
        assertFalse(blockedStart)
        assertFalse(vm2.uiState.value.isActionInFlight)
    }

    @Test
    fun switchingVaultsClearsPreviousVaultNotesOnFailure() = runTest(testDispatcher) {
        val fake = FakeLearningClient()
        fake.extraVaults = listOf(VaultImportView(id = "imp-2", name = "Broken Vault", noteCount = 3))
        fake.failGraphForImportId = "imp-2"

        val vm = NotesMemoryViewModel(fake)
        vm.bindConnection(connection)
        advanceUntilIdle()

        vm.selectSection(NotesMemorySection.Notes)
        advanceUntilIdle()
        assertEquals(1, vm.uiState.value.notes.size)

        vm.selectImport("imp-2")
        advanceUntilIdle()
        assertEquals("imp-2", vm.uiState.value.selectedImportId)
        assertTrue(vm.uiState.value.notes.isEmpty())
        assertNotNull(vm.uiState.value.errorMessage)
    }

    @Test
    fun denseImportedNoteFlattensIntoIndividualVirtualizedItems() {
        val denseMarkdown = "- a\n".repeat(20_000)
        val blocks = MarkdownParser.parse(denseMarkdown)
        val lazyItems = flattenMarkdownBlocksForLazyList(blocks)

        assertEquals(20_000, lazyItems.size)
        assertTrue(lazyItems.all { it is LazyMarkdownItem.BulletEntry })

        // Dense 20,000-row table also flattens into individual virtualized row items.
        val denseTable = buildString {
            append("a|b\n")
            append("---|---\n")
            repeat(20_000) { append("a|b\n") }
        }
        val tableItems = flattenMarkdownBlocksForLazyList(MarkdownParser.parse(denseTable))
        assertEquals(20_001, tableItems.size)
        assertTrue(tableItems.first() is LazyMarkdownItem.TableHeader)
        assertTrue(tableItems.drop(1).all { it is LazyMarkdownItem.TableRow })

        // Oversized column count is bounded to MAX_LAZY_TABLE_COLUMNS.
        val wideHeader = (1..40).joinToString("|") { "c$it" }
        val wideSep = (1..40).joinToString("|") { "---" }
        val wideRow = (1..40).joinToString("|") { "v$it" }
        val wideItems = flattenMarkdownBlocksForLazyList(
            MarkdownParser.parse("$wideHeader\n$wideSep\n$wideRow\n"),
        )
        val header = wideItems[0] as LazyMarkdownItem.TableHeader
        val row = wideItems[1] as LazyMarkdownItem.TableRow
        assertEquals(MAX_LAZY_TABLE_COLUMNS, header.cells.size)
        assertEquals(MAX_LAZY_TABLE_COLUMNS, row.cells.size)
        assertTrue(header.truncatedColumns)
        assertTrue(row.truncatedColumns)

        // Uneven rows are padded to match the table's column count.
        val uneven = "h1|h2|h3\n---|---|---\nonly1|only2\n"
        val unevenItems = flattenMarkdownBlocksForLazyList(MarkdownParser.parse(uneven))
        val unevenHeader = unevenItems[0] as LazyMarkdownItem.TableHeader
        val unevenRow = unevenItems[1] as LazyMarkdownItem.TableRow
        assertEquals(3, unevenHeader.cells.size)
        assertEquals(3, unevenRow.cells.size)
        assertEquals(unevenHeader.tableId, unevenRow.tableId)
    }

    private class FakeLearningClient : MivraLearningClient {
        val sampleRecommendation = PrerequisiteRecommendation(
            concept = "chain rule",
            prerequisite = "derivatives",
            prerequisiteStatus = "focus",
        )

        private var mcAnswered = false
        private var lessonFinished = false
        var canUndoSyllabus = false
        var startLessonGate: CompletableDeferred<Unit>? = null
        var undoSyllabusGate: CompletableDeferred<Unit>? = null
        var getLessonOverride: (suspend (String, String?) -> ApiResult<LessonResponse>)? = null
        var extraVaults: List<VaultImportView> = emptyList()
        var failGraphForImportId: String? = null
        var noteBody: String = "# Vectors\nMagnitude and direction."

        fun sampleGeneratingLesson(sectionCount: Int, status: String = "generating"): LessonView {
            val secs = (1..sectionCount).map { idx ->
                LessonProseSection(id = "s$idx", title = "Section $idx", markdown = "Body $idx")
            }
            return LessonView(
                id = "l1",
                courseId = "c1",
                topicId = "t1",
                topicTitle = "Determinants",
                status = status,
                sections = secs,
            )
        }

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
                        version = 2,
                        source = if (canUndoSyllabus) "adaptive" else "interview",
                        reason = if (canUndoSyllabus) "Added refresher" else null,
                        canUndo = canUndoSyllabus,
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
        ): ApiResult<LessonResponse> {
            startLessonGate?.await()
            return ApiResult.Success(
                LessonResponse(
                    lesson = buildLesson().copy(id = "l-new", topicId = topicId, status = "generating"),
                    revision = "rev-new",
                ),
            )
        }

        override suspend fun getLesson(
            connection: ServerConnection,
            lessonId: String,
            after: String?,
        ): ApiResult<LessonResponse> {
            getLessonOverride?.let { return it(lessonId, after) }
            return ApiResult.Success(LessonResponse(buildLesson(), "rev-1"))
        }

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
        ): ApiResult<CourseView> {
            undoSyllabusGate?.await()
            canUndoSyllabus = false
            return getCourse(connection, courseId)
        }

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

        var getDueFlashcardsOverride: (suspend () -> ApiResult<DueFlashcardsSummary>)? = null
        var rateFlashcardOverride: (suspend (String, String, String) -> ApiResult<FlashcardSchedule>)? = null

        override suspend fun rateFlashcard(
            connection: ServerConnection,
            artifactId: String,
            cardId: String,
            rating: String,
        ): ApiResult<FlashcardSchedule> {
            rateFlashcardOverride?.let { return it(artifactId, cardId, rating) }
            return ApiResult.Success(
                FlashcardSchedule(cardId = cardId, rating = rating, intervalDays = 3),
            )
        }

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
            ApiResult.Success(listOf(VaultImportView(id = "imp-1", name = "Math Vault", noteCount = 1)) + extraVaults)

        override suspend fun getImportGraph(connection: ServerConnection, importId: String): ApiResult<NoteGraph> {
            if (importId == failGraphForImportId) {
                return ApiResult.Failure("Failed to load vault $importId")
            }
            return ApiResult.Success(
                NoteGraph(notes = listOf(NoteGraphNote(id = "n1", path = "Math/Vectors.md", title = "Vectors", tags = listOf("math")))),
            )
        }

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
                    body = noteBody,
                ),
            )

        override suspend fun getDueFlashcards(connection: ServerConnection): ApiResult<DueFlashcardsSummary> {
            getDueFlashcardsOverride?.let { return it() }
            return ApiResult.Success(DueFlashcardsSummary(dueCount = 0))
        }

        override suspend fun getImportGraphView(
            connection: ServerConnection,
            importId: String,
            mode: String,
            focus: String?,
            depth: Int,
            tag: String?,
            folder: String?,
        ): ApiResult<NoteGraphView> = ApiResult.Success(NoteGraphView())

        override suspend fun getConceptGraphView(
            connection: ServerConnection,
            mode: String,
            focus: String?,
            depth: Int,
        ): ApiResult<NoteGraphView> = ApiResult.Success(NoteGraphView())

        override suspend fun getRoadmap(connection: ServerConnection, roadmapId: String): ApiResult<RoadmapView> =
            ApiResult.Success(RoadmapView(id = roadmapId, sessionId = "s-rm", title = "Roadmap", goal = "Goal"))

        override suspend fun getSessionRoadmap(connection: ServerConnection, sessionId: String): ApiResult<RoadmapView> =
            ApiResult.Success(RoadmapView(id = "rm-1", sessionId = sessionId, title = "Roadmap", goal = "Goal"))

        override suspend fun listSources(connection: ServerConnection): ApiResult<List<SourceView>> =
            ApiResult.Success(emptyList())

        override suspend fun createTextSource(
            connection: ServerConnection,
            title: String?,
            content: String,
            kind: String,
            sessionId: String?,
        ): ApiResult<SourceView> = ApiResult.Success(
            SourceView(id = "src-1", filename = title ?: "note.txt", kind = kind),
        )

        override suspend fun uploadSourceFile(
            connection: ServerConnection,
            filename: String,
            mimeType: String,
            bytes: ByteArray,
        ): ApiResult<SourceView> = ApiResult.Success(
            SourceView(id = "src-2", filename = filename, kind = "pdf", byteSize = bytes.size),
        )
    }
}
