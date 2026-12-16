package com.okhayp.mivra.ui.artifacts

import com.okhayp.mivra.data.FlashcardSchedule
import com.okhayp.mivra.protocol.AlgorithmTraceSpec
import com.okhayp.mivra.protocol.CodeWalkthroughSpec
import com.okhayp.mivra.protocol.MilestoneAttempt
import com.okhayp.mivra.protocol.MilestoneCaseResult
import com.okhayp.mivra.protocol.MilestonePublicCase
import com.okhayp.mivra.protocol.MivraJson
import com.okhayp.mivra.protocol.ProjectMilestonePublic
import com.okhayp.mivra.protocol.TableHighlight
import com.okhayp.mivra.protocol.TableSpec
import com.okhayp.mivra.protocol.TracePointer
import com.okhayp.mivra.protocol.TraceRange
import com.okhayp.mivra.protocol.TraceVariable
import java.time.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull

/** Maximum characters allowed in an `interview_context` answer (matches `@mivra/protocol`). */
const val MAX_INTERVIEW_CONTEXT_CHARS = 2000

/** Maximum lines rendered per disclosure page in [ArtifactCodePane] to bound Compose layout cost. */
const val CODE_PANE_PAGE_LINES = 120

private const val DAY_MS = 24L * 60L * 60L * 1000L

/**
 * Placement question choice submitted to `POST /api/artifacts/:id/attempts`.
 */
sealed interface PlacementChoice {
    data class Option(val index: Int) : PlacementChoice
    data object Unsure : PlacementChoice
    data object Skipped : PlacementChoice
}

fun buildPlacementAnswer(choice: PlacementChoice): JsonObject = buildJsonObject {
    when (choice) {
        is PlacementChoice.Option -> put("optionIndex", JsonPrimitive(choice.index))
        PlacementChoice.Unsure -> put("unsure", JsonPrimitive(true))
        PlacementChoice.Skipped -> put("skipped", JsonPrimitive(true))
    }
}

fun buildInterviewContextAnswer(text: String?, skipped: Boolean): JsonObject = buildJsonObject {
    if (skipped) {
        put("skipped", JsonPrimitive(true))
    } else {
        val trimmed = text.orEmpty().trim().take(MAX_INTERVIEW_CONTEXT_CHARS)
        if (trimmed.isEmpty()) {
            put("skipped", JsonPrimitive(true))
        } else {
            put("text", JsonPrimitive(trimmed))
        }
    }
}

/**
 * Splits source code into lines, normalizing CRLF/CR and ignoring a single trailing newline
 * (matching `codeLines()` in `@mivra/protocol`).
 */
fun splitCodeLines(source: String): List<String> {
    val normalized = source.replace("\r\n", "\n").replace("\r", "\n")
    val withoutSingleTrailingNewline = if (normalized.endsWith("\n")) {
        normalized.dropLast(1)
    } else {
        normalized
    }
    return withoutSingleTrailingNewline.split("\n")
}

data class CodePaneWindow(
    val visibleLines: List<String>,
    val totalLineCount: Int,
    val remainingLineCount: Int,
)

/**
 * Bounds the number of source lines rendered at once in [ArtifactCodePane] so large or hostile
 * newline-heavy code payloads (up to 50,000 chars in `@mivra/protocol`) never compose tens of
 * thousands of rows in one lazy-list item.
 */
fun paginateCodeLines(
    lines: List<String>,
    visibleLimit: Int,
    activeLines: Set<Int> = emptySet(),
    pageSize: Int = CODE_PANE_PAGE_LINES,
): CodePaneWindow {
    if (lines.isEmpty()) {
        return CodePaneWindow(visibleLines = emptyList(), totalLineCount = 0, remainingLineCount = 0)
    }
    val safeLimit = visibleLimit.coerceAtLeast(pageSize)
    val highestActive = activeLines.filter { it in 1..lines.size }.maxOrNull() ?: 0
    val targetCount = maxOf(safeLimit, highestActive).coerceAtMost(lines.size)
    return CodePaneWindow(
        visibleLines = lines.subList(0, targetCount),
        totalLineCount = lines.size,
        remainingLineCount = (lines.size - targetCount).coerceAtLeast(0),
    )
}

/**
 * Computes a uniform cell width (in dp) for `algorithm_trace` sequence cells so values up to the
 * 24-character protocol limit remain legible without truncating into indistinguishable ellipses.
 */
fun traceCellWidthDp(
    values: List<JsonPrimitive>,
    pointers: List<TracePointer>,
): Int {
    val longestValue = values.maxOfOrNull { formatJsonPrimitive(it).length } ?: 0
    val longestPointerGroup = pointers
        .groupBy { it.index }
        .values
        .maxOfOrNull { group -> group.joinToString(", ") { it.name }.length + 2 }
        ?: 0
    val longest = maxOf(longestValue, longestPointerGroup)
    return (32 + longest * 8).coerceIn(56, 184)
}

fun formatJsonPrimitive(value: JsonPrimitive, booleanAsTruthSymbol: Boolean = false): String {
    if (booleanAsTruthSymbol) {
        val bool = value.booleanOrNull
        if (bool != null && !value.isString) {
            return if (bool) "T" else "F"
        }
    }
    return value.contentOrNull ?: value.toString()
}

// ---------------------------------------------------------------------------
// Algorithm trace state resolution
// ---------------------------------------------------------------------------

data class TraceResolvedState(
    val stepIndex: Int,
    val values: List<JsonPrimitive>,
    val explanation: String,
    val pointers: List<TracePointer>,
    val ranges: List<TraceRange>,
    val variables: List<TraceVariable>,
    val activeLines: Set<Int>,
)

/**
 * Resolves the state of an `algorithm_trace` at [index]:
 * `values` persists from the latest step that set it; `pointers`, `ranges`, `variables`, and `lines`
 * belong to the current step only. Out-of-bounds indices/lines are skipped defensively.
 */
fun traceStateAt(spec: AlgorithmTraceSpec, index: Int): TraceResolvedState {
    val steps = spec.steps
    if (steps.isEmpty()) {
        return TraceResolvedState(
            stepIndex = 0,
            values = spec.values,
            explanation = "",
            pointers = emptyList(),
            ranges = emptyList(),
            variables = emptyList(),
            activeLines = emptySet(),
        )
    }
    val safeIndex = index.coerceIn(0, steps.lastIndex)
    var values = spec.values
    for (i in 0..safeIndex) {
        steps[i].values?.let { values = it }
    }
    val step = steps[safeIndex]
    val n = values.size
    val validRanges = step.ranges.orEmpty().filter { it.start >= 0 && it.start <= it.end && it.end < n }
    val validPointers = step.pointers.orEmpty().filter { it.index in 0 until n }
    val sourceLineCount = spec.code?.let { splitCodeLines(it.source).size } ?: 0
    val validLines = step.lines.orEmpty().filter { it in 1..sourceLineCount }.toSet()

    return TraceResolvedState(
        stepIndex = safeIndex,
        values = values,
        explanation = step.explanation,
        pointers = validPointers,
        ranges = validRanges,
        variables = step.variables.orEmpty(),
        activeLines = validLines,
    )
}

/**
 * Returns the first range's tone covering cell [cellIndex] (matching web `AlgorithmTrace.tsx`).
 */
fun traceToneAt(ranges: List<TraceRange>, cellIndex: Int): String? {
    val range = ranges.firstOrNull { cellIndex in it.start..it.end } ?: return null
    return range.tone ?: "active"
}

// ---------------------------------------------------------------------------
// Code walkthrough state resolution
// ---------------------------------------------------------------------------

data class WalkthroughResolvedState(
    val stepIndex: Int,
    val label: String?,
    val explanation: String,
    val activeLines: Set<Int>,
    val variables: List<TraceVariable>,
    val output: String,
)

fun walkthroughStateAt(spec: CodeWalkthroughSpec, index: Int): WalkthroughResolvedState {
    val steps = spec.steps
    if (steps.isEmpty()) {
        return WalkthroughResolvedState(
            stepIndex = 0,
            label = null,
            explanation = "",
            activeLines = emptySet(),
            variables = emptyList(),
            output = "",
        )
    }
    val safeIndex = index.coerceIn(0, steps.lastIndex)
    val step = steps[safeIndex]
    val sourceLineCount = splitCodeLines(spec.code.source).size
    val validLines = step.lines.orEmpty().filter { it in 1..sourceLineCount }.toSet()
    return WalkthroughResolvedState(
        stepIndex = safeIndex,
        label = step.label,
        explanation = step.explanation,
        activeLines = validLines,
        variables = step.variables,
        output = step.output,
    )
}

// ---------------------------------------------------------------------------
// Table state resolution
// ---------------------------------------------------------------------------

data class TableResolvedState(
    val stepIndex: Int,
    val rows: List<List<JsonPrimitive>>,
    val explanation: String?,
    val highlights: List<TableHighlight>,
)

/**
 * Resolves the state of a `table` at [index]:
 * cell changes persist cumulatively from steps `0..index`; highlights belong to step [index] only.
 */
fun tableStateAt(spec: TableSpec, index: Int): TableResolvedState {
    val mutableRows = spec.rows.map { it.toMutableList() }
    val steps = spec.steps.orEmpty()
    if (steps.isEmpty()) {
        return TableResolvedState(
            stepIndex = 0,
            rows = mutableRows,
            explanation = null,
            highlights = emptyList(),
        )
    }
    val safeIndex = index.coerceIn(0, steps.lastIndex)
    for (i in 0..safeIndex) {
        for (change in steps[i].cells.orEmpty()) {
            val row = mutableRows.getOrNull(change.row) ?: continue
            if (change.column in row.indices) {
                row[change.column] = change.value
            }
        }
    }
    val current = steps[safeIndex]
    return TableResolvedState(
        stepIndex = safeIndex,
        rows = mutableRows,
        explanation = current.explanation,
        highlights = current.highlight.orEmpty(),
    )
}

/**
 * Resolves the highlight tone for a table cell, column header, or row header.
 * When multiple highlights overlap, the last matching highlight wins (matching `@mivra/protocol`).
 */
fun tableCellTone(highlights: List<TableHighlight>, row: Int, column: Int): String? {
    val matched = highlights.lastOrNull { h ->
        (h.row == null || h.row == row) && (h.column == null || h.column == column)
    } ?: return null
    return matched.tone ?: "active"
}

fun tableColumnHeaderTone(highlights: List<TableHighlight>, column: Int): String? {
    val matched = highlights.lastOrNull { h -> h.column == column && h.row == null } ?: return null
    return matched.tone ?: "active"
}

fun tableRowHeaderTone(highlights: List<TableHighlight>, row: Int): String? {
    val matched = highlights.lastOrNull { h -> h.row == row && h.column == null } ?: return null
    return matched.tone ?: "active"
}

// ---------------------------------------------------------------------------
// Code exercise & project milestone formatting helpers
// ---------------------------------------------------------------------------

/** Formats a call-style code exercise case like `sum([1, 2, 3])`. */
fun formatExerciseCall(functionName: String?, argsJson: String?): String {
    val fn = functionName?.takeIf { it.isNotBlank() } ?: "f"
    val raw = argsJson.orEmpty()
    if (raw.isBlank()) return "$fn()"
    return try {
        val parsed = MivraJson.parseToJsonElement(raw)
        if (parsed is JsonArray) {
            "$fn(${parsed.joinToString(", ") { it.toString() }})"
        } else {
            "$fn($raw)"
        }
    } catch (_: Exception) {
        "$fn($raw)"
    }
}

data class ResolvedMilestoneCase(
    val index: Int,
    val testCase: MilestonePublicCase,
    val passed: Boolean?,
    val result: MilestoneCaseResult?,
)

/**
 * Matches each milestone case to its latest check result.
 * Withdrawn cases are skipped by the runner, so `grade.cases` records the original case index in `c.case`.
 */
fun resolveMilestoneCases(
    spec: ProjectMilestonePublic,
    attempt: MilestoneAttempt?,
): List<ResolvedMilestoneCase> {
    val gradeCases = attempt?.grade?.cases.orEmpty()
    val results = attempt?.answer?.results.orEmpty()
    val byCase = buildMap<Int, Pair<Boolean, MilestoneCaseResult?>> {
        gradeCases.forEachIndexed { idx, caseGrade ->
            val targetIndex = caseGrade.case ?: idx
            put(targetIndex, caseGrade.passed to results.getOrNull(idx))
        }
    }
    return spec.cases.mapIndexed { index, testCase ->
        if (testCase.withdrawn == true) {
            ResolvedMilestoneCase(index = index, testCase = testCase, passed = null, result = null)
        } else {
            val found = byCase[index]
            ResolvedMilestoneCase(
                index = index,
                testCase = testCase,
                passed = found?.first,
                result = found?.second,
            )
        }
    }
}

fun formatMilestoneCaseError(errorCode: String): String = when (errorCode) {
    "timeout" -> "Stopped: it took longer than the time limit."
    "output_limit" -> "Stopped: it printed more than the output limit."
    "start_failed" -> "Your command couldn't start."
    "no_run_output_command" -> "This case runs your program's output: set a command for that with --run-output."
    else -> errorCode
}

fun formatFlashcardRatingLabel(rating: String): String = when (rating.lowercase()) {
    "again" -> "Again"
    "good" -> "Good"
    "easy" -> "Easy"
    else -> rating.replaceFirstChar { it.uppercase() }
}

/**
 * Formats when a rated flashcard comes back, computed from `dueAt` relative to [nowMillis]
 * (matching `nextReviewText` in web `FlashcardDeck.tsx`).
 */
fun formatFlashcardScheduleSummary(
    schedule: FlashcardSchedule,
    nowMillis: Long = System.currentTimeMillis(),
): String {
    val intervalText = if (schedule.intervalDays == 0) {
        "Back again this session"
    } else {
        val dueMillis = runCatching { Instant.parse(schedule.dueAt).toEpochMilli() }.getOrNull()
        if (dueMillis != null) {
            val diffMs = dueMillis - nowMillis
            val days = if (diffMs <= 0L) 0L else (diffMs + DAY_MS - 1L) / DAY_MS
            when {
                days <= 0L -> "Due for review now"
                days == 1L -> "Next review in 1 day"
                else -> "Next review in $days days"
            }
        } else {
            when (schedule.intervalDays) {
                1 -> "Next review in 1 day"
                else -> "Next review in ${schedule.intervalDays} days"
            }
        }
    }
    return "Rated ${formatFlashcardRatingLabel(schedule.rating)} · $intervalText"
}
