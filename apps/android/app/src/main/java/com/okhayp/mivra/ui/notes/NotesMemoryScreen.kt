package com.okhayp.mivra.ui.notes

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.ConceptMastery
import com.okhayp.mivra.data.MasteryRecord
import com.okhayp.mivra.data.MemoryView
import com.okhayp.mivra.data.VaultImportView
import com.okhayp.mivra.data.cache.ReachabilityState
import com.okhayp.mivra.ui.common.OfflineStatusBanner
import com.okhayp.mivra.ui.courses.CoursesErrorBanner
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
fun NotesMemoryScreen(
    viewModel: NotesMemoryViewModel,
    onOpenNote: (noteId: String, title: String) -> Unit,
    onOpenServerSettings: () -> Unit,
    modifier: Modifier = Modifier,
    reachability: ReachabilityState = ReachabilityState(),
    onRetryReachability: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            LargeTopAppBar(
                title = { Text("Notes & Memory") },
                actions = {
                    IconButton(
                        onClick = viewModel::refresh,
                        enabled = !state.isLoading && !state.isRefreshing,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = "Refresh notes and memory",
                        )
                    }
                    IconButton(onClick = onOpenServerSettings) {
                        Icon(
                            imageVector = Icons.Outlined.Settings,
                            contentDescription = "Server settings",
                        )
                    }
                },
                scrollBehavior = scrollBehavior,
            )
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            OfflineStatusBanner(
                reachability = reachability,
                onRetry = onRetryReachability,
            )
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) {
                when {
                state.isLoading -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        LoadingIndicator()
                        Text(
                            text = "Loading memory & notes…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(
                            start = 16.dp,
                            end = 16.dp,
                            top = 8.dp,
                            bottom = 32.dp,
                        ),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        state.errorMessage?.let { message ->
                            item(key = "error") {
                                CoursesErrorBanner(
                                    message = message,
                                    onRetry = viewModel::refresh,
                                    onDismiss = viewModel::clearError,
                                )
                            }
                        }

                        item(key = "section-switcher") {
                            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                                NotesMemorySection.entries.forEachIndexed { idx, section ->
                                    SegmentedButton(
                                        selected = state.selectedSection == section,
                                        onClick = { viewModel.selectSection(section) },
                                        shape = SegmentedButtonDefaults.itemShape(
                                            index = idx,
                                            count = NotesMemorySection.entries.size,
                                        ),
                                        icon = {
                                            Icon(
                                                imageVector = when (section) {
                                                    NotesMemorySection.Memory -> Icons.Outlined.Psychology
                                                    NotesMemorySection.Notes -> Icons.AutoMirrored.Outlined.MenuBook
                                                    NotesMemorySection.Graph -> Icons.Outlined.Hub
                                                },
                                                contentDescription = null,
                                                modifier = Modifier.size(18.dp),
                                            )
                                        },
                                    ) {
                                        Text(section.label)
                                    }
                                }
                            }
                        }

                        when (state.selectedSection) {
                            NotesMemorySection.Memory -> {
                                state.mastery?.let { mastery ->
                                    item(key = "mastery-summary") {
                                        MasterySummaryCard(mastery = mastery)
                                    }
                                }

                                item(key = "memories-heading") {
                                    Text(
                                        text = "What Mivra remembers",
                                        style = MaterialTheme.typography.titleMedium,
                                    )
                                }

                                item(key = "memory-filters") {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        for (filter in MemoryKindFilter.entries) {
                                            FilterChip(
                                                selected = state.memoryFilter == filter,
                                                onClick = { viewModel.selectMemoryFilter(filter) },
                                                label = { Text(filter.label) },
                                            )
                                        }
                                    }
                                }

                                val filtered = state.filteredMemories
                                if (filtered.isEmpty()) {
                                    item(key = "empty-memories") {
                                        OutlinedCard(
                                            modifier = Modifier.fillMaxWidth(),
                                            shape = MaterialTheme.shapes.large,
                                        ) {
                                            Text(
                                                text = if (state.memories.isEmpty()) {
                                                    "No saved memories yet. Goals, preferences, and misconceptions Mivra learns will appear here."
                                                } else {
                                                    "No memories under \"${state.memoryFilter.label}\"."
                                                },
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                modifier = Modifier.padding(16.dp),
                                            )
                                        }
                                    }
                                } else {
                                    items(
                                        items = filtered,
                                        key = { it.id },
                                    ) { memory ->
                                        MemoryItemCard(
                                            memory = memory,
                                            onOpenSourceNote = onOpenNote,
                                        )
                                    }
                                }
                            }

                            NotesMemorySection.Notes -> {
                                if (state.imports.isEmpty()) {
                                    item(key = "empty-imports") {
                                        ElevatedCard(
                                            modifier = Modifier.fillMaxWidth(),
                                            shape = MaterialTheme.shapes.large,
                                            colors = CardDefaults.elevatedCardColors(
                                                containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                                            ),
                                        ) {
                                            Column(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(24.dp),
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                Icon(
                                                    imageVector = Icons.AutoMirrored.Outlined.MenuBook,
                                                    contentDescription = null,
                                                    tint = MaterialTheme.colorScheme.primary,
                                                )
                                                Text(
                                                    text = "No imported notes yet",
                                                    style = MaterialTheme.typography.titleMedium,
                                                )
                                                Text(
                                                    text = "Import an Obsidian vault from the web UI or CLI to browse and read your notes here.",
                                                    style = MaterialTheme.typography.bodyMedium,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                            }
                                        }
                                    }
                                } else {
                                    item(key = "vault-chips") {
                                        FlowRow(
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            verticalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            for (vault in state.imports) {
                                                FilterChip(
                                                    selected = vault.id == state.selectedImportId,
                                                    onClick = { viewModel.selectImport(vault.id) },
                                                    leadingIcon = {
                                                        Icon(
                                                            imageVector = Icons.Outlined.Folder,
                                                            contentDescription = null,
                                                            modifier = Modifier.size(16.dp),
                                                        )
                                                    },
                                                    label = { Text("${vault.name} (${vault.noteCount})") },
                                                )
                                            }
                                        }
                                    }

                                    state.imports.firstOrNull { it.id == state.selectedImportId }?.let { activeVault ->
                                        item(key = "vault-meta-${activeVault.id}") {
                                            VaultDistillationStrip(vault = activeVault)
                                        }
                                    }

                                    item(key = "notes-search") {
                                        OutlinedTextField(
                                            value = state.searchQuery,
                                            onValueChange = viewModel::onSearchQueryChanged,
                                            singleLine = true,
                                            leadingIcon = {
                                                Icon(Icons.Outlined.Search, contentDescription = null)
                                            },
                                            label = { Text("Search notes") },
                                            modifier = Modifier.fillMaxWidth(),
                                        )
                                    }

                                    if (state.isLoadingNotes) {
                                        item(key = "loading-notes") {
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(24.dp),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                LoadingIndicator()
                                            }
                                        }
                                    } else {
                                        val searchResults = state.searchResults
                                        if (searchResults != null) {
                                            if (searchResults.isEmpty()) {
                                                item(key = "no-search-results") {
                                                    Text(
                                                        text = "No notes matched \"${state.searchQuery.trim()}\".",
                                                        style = MaterialTheme.typography.bodyMedium,
                                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    )
                                                }
                                            } else {
                                                items(
                                                    items = searchResults,
                                                    key = { "search-${it.id}" },
                                                ) { summary ->
                                                    NoteRowCard(
                                                        title = summary.title,
                                                        path = summary.path,
                                                        tags = emptyList(),
                                                        onClick = { onOpenNote(summary.id, summary.title) },
                                                    )
                                                }
                                            }
                                        } else {
                                            items(
                                                items = state.notes,
                                                key = { "note-${it.id}" },
                                            ) { note ->
                                                NoteRowCard(
                                                    title = note.title,
                                                    path = note.path,
                                                    tags = note.tags,
                                                    onClick = { onOpenNote(note.id, note.title) },
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            NotesMemorySection.Graph -> {
                                item(key = "graph-scope-chips") {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        FilterChip(
                                            selected = state.graphScope == GRAPH_SCOPE_ALL_CONCEPTS,
                                            onClick = { viewModel.selectGraphScope(GRAPH_SCOPE_ALL_CONCEPTS) },
                                            leadingIcon = {
                                                Icon(
                                                    imageVector = Icons.Outlined.Hub,
                                                    contentDescription = null,
                                                    modifier = Modifier.size(16.dp),
                                                )
                                            },
                                            label = { Text("All concepts") },
                                        )
                                        for (vault in state.imports) {
                                            FilterChip(
                                                selected = state.graphScope == vault.id,
                                                onClick = { viewModel.selectGraphScope(vault.id) },
                                                leadingIcon = {
                                                    Icon(
                                                        imageVector = Icons.Outlined.Folder,
                                                        contentDescription = null,
                                                        modifier = Modifier.size(16.dp),
                                                    )
                                                },
                                                label = { Text(vault.name) },
                                            )
                                        }
                                    }
                                }

                                if (state.isLoadingGraph) {
                                    item(key = "loading-graph") {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(32.dp),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            LoadingIndicator()
                                        }
                                    }
                                } else {
                                    val graphView = state.graphView
                                    if (graphView == null || graphView.nodes.isEmpty()) {
                                        item(key = "empty-graph") {
                                            OutlinedCard(
                                                modifier = Modifier.fillMaxWidth(),
                                                shape = MaterialTheme.shapes.large,
                                            ) {
                                                Text(
                                                    text = "No graph nodes yet. Import an Obsidian vault or study concepts in a session to see your knowledge graph.",
                                                    style = MaterialTheme.typography.bodyMedium,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    modifier = Modifier.padding(16.dp),
                                                )
                                            }
                                        }
                                    } else {
                                        item(key = "graph-meta") {
                                            Text(
                                                text = "${graphView.nodes.size} nodes · ${graphView.edges.size} edges" +
                                                    if (graphView.truncated) " (subset shown)" else "",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        item(key = "graph-canvas") {
                                            NotesGraphCanvas(
                                                view = graphView,
                                                onOpenNote = onOpenNote,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MasterySummaryCard(mastery: MasteryRecord) {
    val semantics = LocalMivraSemanticColors.current

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "Mastery summary",
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = "${mastery.evidence.graded} graded answers · ${mastery.evidence.recent} in the last ${mastery.evidence.recentDays} days",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (mastery.strengths.isNotEmpty()) {
                MasteryGroupSection(
                    title = "Strengths (${mastery.strengths.size})",
                    concepts = mastery.strengths,
                    containerColor = semantics.successContainer,
                    contentColor = semantics.onSuccessContainer,
                )
            }
            if (mastery.focus.isNotEmpty()) {
                MasteryGroupSection(
                    title = "Focus areas (${mastery.focus.size})",
                    concepts = mastery.focus,
                    containerColor = semantics.destructiveContainer,
                    contentColor = semantics.onDestructiveContainer,
                )
            }
            if (mastery.practicing.isNotEmpty()) {
                MasteryGroupSection(
                    title = "Practicing (${mastery.practicing.size})",
                    concepts = mastery.practicing,
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    contentColor = MaterialTheme.colorScheme.onSurface,
                )
            }
            if (mastery.unsure.isNotEmpty()) {
                MasteryGroupSection(
                    title = "Unsure (${mastery.unsure.size})",
                    concepts = mastery.unsure,
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (mastery.strengths.isEmpty() &&
                mastery.focus.isEmpty() &&
                mastery.practicing.isEmpty() &&
                mastery.unsure.isEmpty()
            ) {
                Text(
                    text = "Answer checks in lessons or chats to build your mastery record.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MasteryGroupSection(
    title: String,
    concepts: List<ConceptMastery>,
    containerColor: androidx.compose.ui.graphics.Color,
    contentColor: androidx.compose.ui.graphics.Color,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            for (item in concepts.take(12)) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = containerColor,
                    contentColor = contentColor,
                ) {
                    Text(
                        text = item.concept,
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun MemoryItemCard(
    memory: MemoryView,
    onOpenSourceNote: (noteId: String, title: String) -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val kindLabel = when (memory.kind) {
        "goal" -> "Goal"
        "preference" -> "Preference"
        "misconception" -> "Misconception"
        "known" -> "Prior knowledge"
        else -> memory.kind
    }
    val basisLabel = when (memory.basis) {
        "wrong_answer" -> "Graded answer"
        "chat" -> "Chat"
        "import" -> "Imported note"
        "learner" -> "Learner"
        else -> null
    }

    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = if (memory.kind == "misconception") {
                        semantics.destructiveContainer
                    } else {
                        MaterialTheme.colorScheme.secondaryContainer
                    },
                    contentColor = if (memory.kind == "misconception") {
                        semantics.onDestructiveContainer
                    } else {
                        MaterialTheme.colorScheme.onSecondaryContainer
                    },
                ) {
                    Text(
                        text = kindLabel,
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
                memory.concept?.takeIf { it.isNotBlank() }?.let { concept ->
                    Text(
                        text = concept,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
                basisLabel?.let { basis ->
                    Text(
                        text = "· $basis",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (memory.held || memory.text.isNullOrBlank()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Lock,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = "Held until the related check is answered.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Text(
                    text = memory.text,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }

            memory.source?.let { src ->
                AssistChip(
                    onClick = { onOpenSourceNote(src.noteId, src.title) },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.Description,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                    },
                    label = {
                        Text(
                            text = "${src.importName} / ${src.title}",
                            style = MaterialTheme.typography.labelSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                )
            }
        }
    }
}

@Composable
private fun VaultDistillationStrip(vault: VaultImportView) {
    val d = vault.distillation
    val statusText = when (d.status) {
        "running" -> "Distilling (${d.groupsDone}/${d.groups} groups)…"
        "queued" -> "Distillation queued…"
        "failed" -> "Distillation failed${d.error?.let { ": $it" }.orEmpty()}"
        "cancelled" -> "Distillation paused (${d.pendingNotes} notes pending)"
        else -> "${d.concepts} concepts · ${d.memories} memories distilled"
    }
    Text(
        text = statusText,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NoteRowCard(
    title: String,
    path: String,
    tags: List<String>,
    onClick: () -> Unit,
) {
    ElevatedCard(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.Description,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = title.ifBlank { path },
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = path,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (tags.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (tag in tags.take(6)) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        ) {
                            Text(
                                text = "#$tag",
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}
