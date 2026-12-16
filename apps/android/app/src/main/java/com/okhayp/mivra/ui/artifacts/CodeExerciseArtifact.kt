package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.CodeExerciseArtifactView
import com.okhayp.mivra.protocol.TraceCode
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

/**
 * Read-only native Material 3 code exercise view with a "Solve on desktop" chip (ADR-016, ADR-020).
 *
 * Interactive JS (QuickJS) / Python (Pyodide) execution stays desktop-only. Shows instructions,
 * starter or submitted code, grading status if attempted, and public test cases.
 */
@Composable
fun CodeExerciseArtifact(
    artifact: CodeExerciseArtifactView,
    modifier: Modifier = Modifier,
) {
    val semantics = LocalMivraSemanticColors.current
    val spec = artifact.spec
    val attempt = artifact.latestAttempt
    val grade = attempt?.grade
    val languageDisplay = when (spec.language.lowercase()) {
        "javascript" -> "JavaScript"
        "python" -> "Python"
        else -> spec.language
    }
    var showStarterCode by remember(artifact.id) { mutableStateOf(false) }

    ArtifactCardFrame(
        kindLabel = "Exercise",
        icon = Icons.Outlined.Code,
        title = spec.title,
        aside = languageDisplay,
        trailingBadge = {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.secondaryContainer,
                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.DesktopWindows,
                        contentDescription = null,
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        text = "Solve on desktop",
                        style = MaterialTheme.typography.labelSmall,
                    )
                }
            }
        },
        modifier = modifier,
    ) {
        MarkdownText(
            markdown = spec.instructions,
            textStyle = MaterialTheme.typography.bodyMedium,
        )

        // Submitted or starter code (read-only)
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = if (attempt != null && !showStarterCode) "Submitted code" else "Starter code",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                if (attempt != null) {
                    TextButton(onClick = { showStarterCode = !showStarterCode }) {
                        Text(if (showStarterCode) "Show submitted" else "Show starter")
                    }
                }
            }
            ArtifactCodePane(
                code = TraceCode(
                    language = languageDisplay,
                    source = if (attempt != null && !showStarterCode) {
                        attempt.answer.code
                    } else {
                        spec.starterCode
                    },
                ),
                activeLines = emptySet(),
            )
        }

        // Grade summary if attempted on desktop
        if (grade != null) {
            val containerColor = if (grade.correct) semantics.successContainer else semantics.destructiveContainer
            val contentColor = if (grade.correct) semantics.onSuccessContainer else semantics.onDestructiveContainer
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = containerColor,
                contentColor = contentColor,
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = if (grade.correct) "All cases passed!" else "Not quite.",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    val hasHidden = spec.cases.any { it.hidden }
                    val suffix = if (hasHidden) ", hidden ones included" else ""
                    Text(
                        text = "${grade.passed} of ${grade.total} ${if (grade.total == 1) "case" else "cases"} passed$suffix.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }

        // Test cases
        if (spec.cases.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "Test cases",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                spec.cases.forEachIndexed { idx, testCase ->
                    val passed = grade?.cases?.getOrNull(idx)?.passed
                    val run = attempt?.answer?.results?.getOrNull(idx)
                    val borderColor = when (passed) {
                        true -> semantics.success.copy(alpha = 0.5f)
                        false -> semantics.destructive.copy(alpha = 0.6f)
                        null -> MaterialTheme.colorScheme.outlineVariant
                    }
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.medium,
                        color = MaterialTheme.colorScheme.surfaceContainerLowest,
                        border = BorderStroke(1.dp, borderColor),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "Case ${idx + 1}${if (testCase.hidden) " (hidden)" else ""}",
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.Medium,
                                )
                                val statusText = when (passed) {
                                    true -> "✓ Passed"
                                    false -> "✗ Failed"
                                    null -> "Not run"
                                }
                                val statusColor = when (passed) {
                                    true -> semantics.success
                                    false -> semantics.destructive
                                    null -> MaterialTheme.colorScheme.onSurfaceVariant
                                }
                                Text(
                                    text = statusText,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = statusColor,
                                )
                            }

                            if (!testCase.hidden) {
                                if (testCase.kind == "call") {
                                    ArtifactMonoBlock(
                                        label = "Call",
                                        text = formatExerciseCall(spec.functionName, testCase.args),
                                    )
                                } else {
                                    ArtifactMonoBlock(
                                        label = "Input",
                                        text = testCase.stdin.orEmpty(),
                                    )
                                }
                                testCase.expected?.let { expected ->
                                    if (expected.stdout != null) {
                                        ArtifactMonoBlock(label = "Expected output", text = expected.stdout)
                                    } else if (expected.returned != null) {
                                        ArtifactMonoBlock(label = "Expected return value", text = expected.returned)
                                    }
                                }
                                if (run != null) {
                                    if (!run.error.isNullOrBlank()) {
                                        ArtifactMonoBlock(label = "Error", text = run.error, isError = true)
                                    } else if (testCase.kind == "call" && run.returned != null) {
                                        ArtifactMonoBlock(label = "Returned", text = run.returned)
                                    }
                                    if (testCase.kind == "stdio" || run.stdout.isNotEmpty()) {
                                        ArtifactMonoBlock(
                                            label = if (testCase.kind == "stdio") "Your output" else "Printed",
                                            text = run.stdout,
                                        )
                                    }
                                    if (!run.stderr.isNullOrBlank()) {
                                        ArtifactMonoBlock(
                                            label = if (spec.language == "python") "stderr" else "console.error / warn",
                                            text = run.stderr,
                                            isError = true,
                                        )
                                    }
                                }
                            } else if (passed == false && !run?.error.isNullOrBlank()) {
                                Text(
                                    text = run!!.error!!,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = semantics.destructive,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
