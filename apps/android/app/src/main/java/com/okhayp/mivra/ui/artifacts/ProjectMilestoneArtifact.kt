package com.okhayp.mivra.ui.artifacts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.Flag
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.okhayp.mivra.protocol.MilestoneReview
import com.okhayp.mivra.protocol.ProjectMilestoneArtifactView
import com.okhayp.mivra.ui.markdown.MarkdownText
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

/**
 * Read-only native Material 3 project milestone status & review view (ADR-016, ADR-017, ADR-020).
 *
 * Checking with `mivra check` and submitting disputes remain desktop workflows.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ProjectMilestoneArtifact(
    artifact: ProjectMilestoneArtifactView,
    modifier: Modifier = Modifier,
    isOffline: Boolean = false,
) {
    val semantics = LocalMivraSemanticColors.current
    val spec = artifact.spec
    val attempt = artifact.latestAttempt
    val grade = attempt?.grade
    val reviewAttempt = artifact.latestReview
    val reviewOnly = spec.checkType == "review"
    val resolvedCases = remember(spec, attempt) { resolveMilestoneCases(spec, attempt) }

    ArtifactCardFrame(
        kindLabel = "Milestone",
        icon = Icons.Outlined.Flag,
        title = spec.title,
        aside = if (reviewOnly) "Code review" else "Checked in repo",
        trailingBadge = {
            val passed = artifact.passed
            val (label, container, content) = when (passed) {
                true -> Triple("Passed", semantics.successContainer, semantics.onSuccessContainer)
                false -> Triple("Needs work", semantics.destructiveContainer, semantics.onDestructiveContainer)
                null -> Triple(
                    "Not checked",
                    MaterialTheme.colorScheme.surfaceContainerHighest,
                    MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Surface(
                shape = MaterialTheme.shapes.small,
                color = container,
                contentColor = content,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                )
            }
        },
        modifier = modifier,
    ) {
        MarkdownText(
            markdown = spec.spec,
            textStyle = MaterialTheme.typography.bodyMedium,
        )

        if (spec.outputFormat.isNotBlank()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = "Output format",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                MarkdownText(
                    markdown = spec.outputFormat,
                    textStyle = MaterialTheme.typography.bodyMedium,
                )
            }
        }

        spec.reviewFocus?.takeIf { it.isNotBlank() }?.let { focus ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = "What the review looks for",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                MarkdownText(
                    markdown = focus,
                    textStyle = MaterialTheme.typography.bodyMedium,
                )
            }
        }

        // Desktop CLI hint
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.DesktopWindows,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = if (isOffline) {
                        "Offline — milestone checks and disputes require a desktop connection to your Mivra server."
                    } else {
                        "Run `mivra check` in your repository on desktop to submit or update this milestone."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        // Latest check status summary
        if (grade != null) {
            val isPassed = artifact.passed == true
            val containerColor = if (isPassed) semantics.successContainer else semantics.destructiveContainer
            val contentColor = if (isPassed) semantics.onSuccessContainer else semantics.onDestructiveContainer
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
                        text = if (isPassed) "Milestone passed." else "Not yet.",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    val caseSummary = if (grade.total > 0) {
                        "${grade.passed} of ${grade.total} ${if (grade.total == 1) "case" else "cases"} passed"
                    } else {
                        "Checked"
                    }
                    Text(
                        text = "Latest check: $caseSummary",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        } else {
            Text(
                text = "Not checked yet.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        // Code review section
        if (attempt != null) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLowest,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "Code review",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    if (reviewAttempt != null) {
                        MilestoneReviewSection(review = reviewAttempt.review)
                    } else {
                        val sentFiles = attempt.answer.files
                        val missingText = when {
                            grade?.correct != true -> "The review runs once every case passes."
                            attempt.answer.source == "none" -> "Nothing was sent to review: run mivra check in a git repository."
                            sentFiles.isEmpty() -> "No changed files were sent to review."
                            else -> "The review of the latest check didn't finish. Run mivra check again."
                        }
                        Text(
                            text = missingText,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    val sentFiles = attempt.answer.files
                    if (sentFiles.isNotEmpty()) {
                        val shownFiles = sentFiles.take(12).joinToString(", ")
                        val extra = if (sentFiles.size > 12) " and ${sentFiles.size - 12} more" else ""
                        Text(
                            text = "Sent for review: $shownFiles$extra.",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        // Test cases
        if (resolvedCases.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "Test cases",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                for (entry in resolvedCases) {
                    val tc = entry.testCase
                    val withdrawn = tc.withdrawn == true
                    val passed = entry.passed
                    val borderColor = when {
                        passed == false -> semantics.destructive.copy(alpha = 0.6f)
                        passed == true -> semantics.success.copy(alpha = 0.5f)
                        else -> MaterialTheme.colorScheme.outlineVariant
                    }
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.medium,
                        color = MaterialTheme.colorScheme.surfaceContainerLowest,
                        border = BorderStroke(1.dp, borderColor),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (passed == true) {
                                    Icon(
                                        imageVector = Icons.Outlined.Check,
                                        contentDescription = "Passed",
                                        tint = semantics.success,
                                        modifier = Modifier.size(16.dp),
                                    )
                                } else if (passed == false) {
                                    Icon(
                                        imageVector = Icons.Outlined.Close,
                                        contentDescription = "Failed",
                                        tint = semantics.destructive,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                                Text(
                                    text = tc.name,
                                    style = MaterialTheme.typography.titleSmall.copy(
                                        textDecoration = if (withdrawn) TextDecoration.LineThrough else TextDecoration.None,
                                    ),
                                    color = if (withdrawn) {
                                        MaterialTheme.colorScheme.onSurfaceVariant
                                    } else {
                                        MaterialTheme.colorScheme.onSurface
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                                if (withdrawn) {
                                    Text(
                                        text = "Withdrawn",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                } else if (tc.compare == "run_output") {
                                    Text(
                                        text = "runs output",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }

                            ArtifactMonoBlock(label = "Input", text = tc.input)
                            ArtifactMonoBlock(
                                label = if (tc.compare == "run_output") "Running your output prints" else "Expected output",
                                text = tc.expected,
                            )

                            val result = entry.result
                            if (passed == false && result != null) {
                                if (!result.error.isNullOrBlank()) {
                                    Text(
                                        text = formatMilestoneCaseError(result.error),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = semantics.destructive,
                                    )
                                } else {
                                    if (result.exitCode != null && result.exitCode != 0) {
                                        Text(
                                            text = "Exited with code ${result.exitCode}.",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = semantics.destructive,
                                        )
                                    }
                                    val printed = if (result.truncated == true) {
                                        "${result.stdout}\n… (cut short)"
                                    } else {
                                        result.stdout
                                    }
                                    ArtifactMonoBlock(label = "Your program printed", text = printed)
                                }
                                if (!result.stderr.isNullOrBlank()) {
                                    ArtifactMonoBlock(label = "stderr", text = result.stderr, isError = true)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Disputes history (read-only)
        if (spec.disputes.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "Disputes",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                for (dispute in spec.disputes) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.medium,
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            val targetLabel = if (dispute.target == "case") {
                                "Case \"${dispute.caseName.orEmpty()}\""
                            } else {
                                "Review verdict"
                            }
                            Text(
                                text = "$targetLabel: ${dispute.outcome}",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "You said: ${dispute.reason}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = dispute.explanation,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MilestoneReviewSection(review: MilestoneReview) {
    val semantics = LocalMivraSemanticColors.current
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = if (review.approved) "Approved" else "Changes requested",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = if (review.approved) semantics.success else semantics.destructive,
        )
        Surface(
            shape = MaterialTheme.shapes.small,
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
        ) {
            Text(
                text = "Judged by a model",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        if (review.model.isNotBlank()) {
            Text(
                text = review.model,
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }

    val criteria = listOf(
        "Computes its output" to review.noHardCodedOutputs,
        "Shows the milestone's concept" to review.concept,
        "Code quality" to review.quality,
    )
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for ((label, criterion) in criteria) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Icon(
                    imageVector = if (criterion.passed) Icons.Outlined.Check else Icons.Outlined.Close,
                    contentDescription = if (criterion.passed) "Passed" else "Not yet",
                    tint = if (criterion.passed) semantics.success else semantics.destructive,
                    modifier = Modifier
                        .padding(top = 2.dp)
                        .size(16.dp),
                )
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                    )
                    if (criterion.note.isNotBlank()) {
                        Text(
                            text = criterion.note,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }

    if (review.summary.isNotBlank()) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        MarkdownText(
            markdown = review.summary,
            textStyle = MaterialTheme.typography.bodySmall,
        )
    }

    if (review.suggestions.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            for (suggestion in review.suggestions) {
                Text(
                    text = "• $suggestion",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
