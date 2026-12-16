package com.okhayp.mivra.ui.artifacts

import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.protocol.AlgorithmTraceArtifactView
import com.okhayp.mivra.protocol.AlgorithmTraceSpec
import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.CodeExerciseArtifactView
import com.okhayp.mivra.protocol.CodeWalkthroughArtifactView
import com.okhayp.mivra.protocol.CodeWalkthroughSpec
import com.okhayp.mivra.protocol.CodeWalkthroughStep
import com.okhayp.mivra.protocol.MilestoneAttempt
import com.okhayp.mivra.protocol.MilestoneCaseGrade
import com.okhayp.mivra.protocol.MilestoneCaseResult
import com.okhayp.mivra.protocol.MilestoneCheckView
import com.okhayp.mivra.protocol.MilestoneGrade
import com.okhayp.mivra.protocol.MilestonePublicCase
import com.okhayp.mivra.protocol.MivraJson
import com.okhayp.mivra.protocol.ProjectMilestoneArtifactView
import com.okhayp.mivra.protocol.ProjectMilestonePublic
import com.okhayp.mivra.protocol.TableArtifactView
import com.okhayp.mivra.protocol.TableCellChange
import com.okhayp.mivra.protocol.TableHighlight
import com.okhayp.mivra.protocol.TableSpec
import com.okhayp.mivra.protocol.TableStep
import com.okhayp.mivra.protocol.TraceCode
import com.okhayp.mivra.protocol.TracePointer
import com.okhayp.mivra.protocol.TraceRange
import com.okhayp.mivra.protocol.TraceStep
import com.okhayp.mivra.protocol.TraceVariable
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive

class ArtifactStateHelpersTest {

    @Test
    fun placementAnswerEncodesAllThreeVariants() {
        val option = buildPlacementAnswer(PlacementChoice.Option(2))
        assertEquals(2, option["optionIndex"]?.jsonPrimitive?.int)
        assertNull(option["unsure"])
        assertNull(option["skipped"])

        val unsure = buildPlacementAnswer(PlacementChoice.Unsure)
        assertEquals(true, unsure["unsure"]?.jsonPrimitive?.boolean)
        assertNull(unsure["optionIndex"])

        val skipped = buildPlacementAnswer(PlacementChoice.Skipped)
        assertEquals(true, skipped["skipped"]?.jsonPrimitive?.boolean)
        assertNull(skipped["optionIndex"])
    }

    @Test
    fun interviewContextAnswerTrimsCapsAndHandlesBlankAsSkip() {
        val answered = buildInterviewContextAnswer("  Focus on graph proofs  ", skipped = false)
        assertEquals("Focus on graph proofs", answered["text"]?.jsonPrimitive?.content)
        assertNull(answered["skipped"])

        val blank = buildInterviewContextAnswer("   ", skipped = false)
        assertEquals(true, blank["skipped"]?.jsonPrimitive?.boolean)
        assertNull(blank["text"])

        val explicitSkip = buildInterviewContextAnswer("ignored", skipped = true)
        assertEquals(true, explicitSkip["skipped"]?.jsonPrimitive?.boolean)
        assertNull(explicitSkip["text"])

        val tooLong = "x".repeat(MAX_INTERVIEW_CONTEXT_CHARS + 50)
        val capped = buildInterviewContextAnswer(tooLong, skipped = false)
        assertEquals(MAX_INTERVIEW_CONTEXT_CHARS, capped["text"]?.jsonPrimitive?.content?.length)
    }

    @Test
    fun traceStatePersistsValuesAndFiltersOutOfBoundsAnnotations() {
        val spec = AlgorithmTraceSpec(
            title = "Two pointers",
            values = listOf(JsonPrimitive(1), JsonPrimitive(2), JsonPrimitive(3)),
            code = TraceCode(language = "Python", source = "lo = 0\nhi = 2"),
            steps = listOf(
                TraceStep(
                    explanation = "Step 1",
                    values = listOf(JsonPrimitive(10), JsonPrimitive(20), JsonPrimitive(30)),
                    pointers = listOf(TracePointer("lo", 0), TracePointer("oob", 9)),
                    ranges = listOf(
                        TraceRange(start = 0, end = 1, label = "ok"),
                        TraceRange(start = 2, end = 5, label = "oob"),
                    ),
                    variables = listOf(TraceVariable("sum", JsonPrimitive(30))),
                    lines = listOf(1, 99),
                ),
                TraceStep(
                    explanation = "Step 2",
                    // values omitted -> must persist from step 1
                    lines = listOf(0, 2),
                ),
            ),
        )

        val step0 = traceStateAt(spec, 0)
        assertEquals(listOf(JsonPrimitive(10), JsonPrimitive(20), JsonPrimitive(30)), step0.values)
        assertEquals(listOf(TracePointer("lo", 0)), step0.pointers)
        assertEquals(1, step0.ranges.size)
        assertEquals("active", traceToneAt(step0.ranges, 0))
        assertNull(traceToneAt(step0.ranges, 2))
        assertEquals(setOf(1), step0.activeLines)

        val step1 = traceStateAt(spec, 1)
        assertEquals(listOf(JsonPrimitive(10), JsonPrimitive(20), JsonPrimitive(30)), step1.values)
        assertTrue(step1.pointers.isEmpty())
        assertTrue(step1.ranges.isEmpty())
        assertTrue(step1.variables.isEmpty())
        assertEquals(setOf(2), step1.activeLines)
    }

    @Test
    fun tableStateAppliesCumulativeCellsAndLastHighlightWins() {
        val spec = TableSpec(
            title = "Truth table",
            columns = listOf("P", "Q", "P ∧ Q"),
            rows = listOf(
                listOf(JsonPrimitive(true), JsonPrimitive(true), JsonPrimitive("")),
                listOf(JsonPrimitive(true), JsonPrimitive(false), JsonPrimitive("")),
            ),
            rowHeaders = listOf("r1", "r2"),
            steps = listOf(
                TableStep(
                    explanation = "Fill row 1",
                    highlight = listOf(
                        TableHighlight(row = 0, tone = "active"),
                        TableHighlight(row = 0, column = 2, tone = "done"),
                    ),
                    cells = listOf(TableCellChange(row = 0, column = 2, value = JsonPrimitive(true))),
                ),
                TableStep(
                    explanation = "Fill row 2",
                    highlight = listOf(TableHighlight(column = 2, tone = "muted")),
                    cells = listOf(
                        TableCellChange(row = 1, column = 2, value = JsonPrimitive(false)),
                        TableCellChange(row = 99, column = 0, value = JsonPrimitive("ignored")),
                    ),
                ),
            ),
        )

        val s0 = tableStateAt(spec, 0)
        assertEquals("T", formatJsonPrimitive(s0.rows[0][2], booleanAsTruthSymbol = true))
        assertEquals("active", tableRowHeaderTone(s0.highlights, 0))
        assertNull(tableRowHeaderTone(s0.highlights, 1))
        assertEquals("active", tableCellTone(s0.highlights, 0, 0))
        // Later overlapping highlight wins
        assertEquals("done", tableCellTone(s0.highlights, 0, 2))

        val s1 = tableStateAt(spec, 1)
        // Step 0 cell change persists into step 1
        assertEquals("T", formatJsonPrimitive(s1.rows[0][2], booleanAsTruthSymbol = true))
        assertEquals("F", formatJsonPrimitive(s1.rows[1][2], booleanAsTruthSymbol = true))
        assertEquals("muted", tableColumnHeaderTone(s1.highlights, 2))
        assertNull(tableColumnHeaderTone(s1.highlights, 0))
        // String "true" is NOT converted to "T"
        assertEquals("true", formatJsonPrimitive(JsonPrimitive("true"), booleanAsTruthSymbol = true))
    }

    @Test
    fun walkthroughStateFiltersInvalidLinesAndNormalizesCrlf() {
        val spec = CodeWalkthroughSpec(
            title = "Double",
            code = TraceCode(language = "Python", source = "def dbl(x):\r\n    return x * 2"),
            steps = listOf(
                CodeWalkthroughStep(
                    explanation = "Enter function",
                    label = "Call",
                    lines = listOf(0, 1, 2, 5),
                    variables = listOf(TraceVariable("x", JsonPrimitive(4))),
                    output = "",
                ),
            ),
        )
        val state = walkthroughStateAt(spec, 0)
        assertEquals(setOf(1, 2), state.activeLines)
        assertEquals("Call", state.label)
        assertEquals(1, state.variables.size)
    }

    @Test
    fun formatExerciseCallFormatsArgsAndFallsBackSafely() {
        assertEquals("sum([1,2,3])", formatExerciseCall("sum", "[[1, 2, 3]]"))
        assertEquals("add(2, 3)", formatExerciseCall("add", "[2, 3]"))
        assertEquals("f()", formatExerciseCall(null, null))
        assertEquals("fn(not-json)", formatExerciseCall("fn", "not-json"))
    }

    @Test
    fun resolveMilestoneCasesSkipsWithdrawnAndMapsExplicitCaseIndices() {
        val spec = ProjectMilestonePublic(
            concept = "parsing",
            title = "Parse flags",
            spec = "Parse flags",
            outputFormat = "One per line",
            checkType = "tests",
            cases = listOf(
                MilestonePublicCase(name = "case-0", input = "a", compare = "stdout", expected = "A"),
                MilestonePublicCase(name = "withdrawn-1", input = "b", compare = "stdout", expected = "B", withdrawn = true),
                MilestonePublicCase(name = "case-2", input = "c", compare = "stdout", expected = "C"),
            ),
            disputes = emptyList(),
        )
        val attempt = MilestoneAttempt(
            answer = MilestoneCheckView(
                results = listOf(
                    MilestoneCaseResult(stdout = "A", exitCode = 0),
                    MilestoneCaseResult(stdout = "wrong", exitCode = 0),
                ),
                files = listOf("main.py"),
            ),
            grade = MilestoneGrade(
                correct = false,
                passed = 1,
                total = 2,
                cases = listOf(
                    MilestoneCaseGrade(passed = true, case = 0),
                    MilestoneCaseGrade(passed = false, case = 2),
                ),
            ),
            createdAt = "2026-12-16T00:00:00.000Z",
        )

        val resolved = resolveMilestoneCases(spec, attempt)
        assertEquals(3, resolved.size)
        assertEquals(true, resolved[0].passed)
        assertEquals("A", resolved[0].result?.stdout)
        assertNull(resolved[1].passed)
        assertNull(resolved[1].result)
        assertEquals(false, resolved[2].passed)
        assertEquals("wrong", resolved[2].result?.stdout)
    }

    @Test
    fun splitCodeLinesIgnoresSingleTrailingNewlineAndPaginatesHostilePayloads() {
        assertEquals(listOf("a", "b"), splitCodeLines("a\nb\n"))
        assertEquals(listOf("a", "b"), splitCodeLines("a\r\nb\r\n"))
        assertEquals(listOf("a", "b", ""), splitCodeLines("a\nb\n\n"))

        val hostileLines = splitCodeLines("\n".repeat(50_000))
        assertEquals(50_000, hostileLines.size)
        val firstPage = paginateCodeLines(hostileLines, visibleLimit = CODE_PANE_PAGE_LINES)
        assertEquals(CODE_PANE_PAGE_LINES, firstPage.visibleLines.size)
        assertEquals(50_000, firstPage.totalLineCount)
        assertEquals(50_000 - CODE_PANE_PAGE_LINES, firstPage.remainingLineCount)

        val expandedForActive = paginateCodeLines(
            lines = hostileLines,
            visibleLimit = CODE_PANE_PAGE_LINES,
            activeLines = setOf(150),
        )
        assertEquals(150, expandedForActive.visibleLines.size)
        assertEquals(50_000 - 150, expandedForActive.remainingLineCount)
    }

    @Test
    fun traceCellWidthExpandsForLongValuesWithoutOverflowingBounds() {
        val narrow = traceCellWidthDp(
            values = listOf(JsonPrimitive(1), JsonPrimitive(2)),
            pointers = listOf(TracePointer("i", 0)),
        )
        assertEquals(56, narrow)

        val wide = traceCellWidthDp(
            values = listOf(JsonPrimitive("123456789012345678901234")),
            pointers = emptyList(),
        )
        assertEquals(184, wide)
    }

    @Test
    fun flashcardScheduleSummaryComputesRemainingDaysFromDueAtWithFixedClock() {
        val now = Instant.parse("2026-12-16T12:00:00Z").toEpochMilli()

        assertEquals(
            "Rated Again · Back again this session",
            formatFlashcardScheduleSummary(
                FlashcardSchedule("c1", "again", intervalDays = 0, dueAt = "2026-12-16T12:00:00Z", ratedAt = "2026-12-16T12:00:00Z"),
                nowMillis = now,
            ),
        )
        assertEquals(
            "Rated Good · Next review in 1 day",
            formatFlashcardScheduleSummary(
                FlashcardSchedule("c1", "good", intervalDays = 1, dueAt = "2026-12-17T12:00:00Z", ratedAt = "2026-12-16T12:00:00Z"),
                nowMillis = now,
            ),
        )
        assertEquals(
            "Rated Easy · Next review in 4 days",
            formatFlashcardScheduleSummary(
                FlashcardSchedule("c1", "easy", intervalDays = 4, dueAt = "2026-12-20T12:00:00Z", ratedAt = "2026-12-16T12:00:00Z"),
                nowMillis = now,
            ),
        )
        // Due right now
        assertEquals(
            "Rated Good · Due for review now",
            formatFlashcardScheduleSummary(
                FlashcardSchedule("c1", "good", intervalDays = 1, dueAt = "2026-12-16T12:00:00Z", ratedAt = "2026-12-15T12:00:00Z"),
                nowMillis = now,
            ),
        )
        // Overdue by 2 days (reopened deck)
        assertEquals(
            "Rated Good · Due for review now",
            formatFlashcardScheduleSummary(
                FlashcardSchedule("c1", "good", intervalDays = 1, dueAt = "2026-12-14T12:00:00Z", ratedAt = "2026-12-13T12:00:00Z"),
                nowMillis = now,
            ),
        )
    }

    @Test
    fun protocolArtifactFixturesResolveCleanlyThroughV1Helpers() {
        val stream = javaClass.classLoader!!.getResourceAsStream("fixtures/artifact-views.json")
        assertNotNull(stream)
        val views = MivraJson.decodeFromString(
            ListSerializer(ArtifactView.serializer()),
            stream.bufferedReader().use { it.readText() },
        )
        val trace = views.filterIsInstance<AlgorithmTraceArtifactView>().single()
        assertEquals(2, trace.spec.steps.size)
        assertEquals(setOf(1, 2), traceStateAt(trace.spec, 0).activeLines)

        val walkthrough = views.filterIsInstance<CodeWalkthroughArtifactView>().single()
        assertEquals(setOf(1, 2), walkthroughStateAt(walkthrough.spec, 0).activeLines)

        val table = views.filterIsInstance<TableArtifactView>().single()
        val resolvedTable = tableStateAt(table.spec, 0)
        assertEquals("done", tableRowHeaderTone(resolvedTable.highlights, 0))

        val milestone = views.filterIsInstance<ProjectMilestoneArtifactView>().single()
        val resolvedMilestone = resolveMilestoneCases(milestone.spec, milestone.latestAttempt)
        assertEquals(listOf(true), resolvedMilestone.map { it.passed })

        val exercise = views.filterIsInstance<CodeExerciseArtifactView>().single()
        assertEquals("sum([1,2,3])", formatExerciseCall(exercise.spec.functionName, exercise.spec.cases.first().args))
    }
}
