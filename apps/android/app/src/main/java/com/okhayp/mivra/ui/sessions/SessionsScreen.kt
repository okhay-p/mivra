package com.okhayp.mivra.ui.sessions

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Route
import androidx.compose.material.icons.outlined.School
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.data.cache.ReachabilityState
import com.okhayp.mivra.ui.common.OfflineStatusBanner
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SessionsScreen(
    viewModel: SessionsViewModel,
    onOpenSession: (SessionSummary) -> Unit,
    onOpenServerSettings: () -> Unit,
    onOpenRoadmap: (roadmapId: String, title: String) -> Unit = { _, _ -> },
    modifier: Modifier = Modifier,
    reachability: ReachabilityState = ReachabilityState(),
    onRetryReachability: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val isOffline = reachability.isOffline
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            LargeTopAppBar(
                title = { Text("Chats") },
                actions = {
                    IconButton(
                        onClick = viewModel::refresh,
                        enabled = !state.isLoading && !state.isRefreshing,
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = "Refresh chats",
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
        floatingActionButton = {
            if (!isOffline) {
                ExtendedFloatingActionButton(
                    onClick = {
                        viewModel.createSession(onCreated = onOpenSession)
                    },
                    icon = {
                        Icon(
                            imageVector = Icons.Outlined.Add,
                            contentDescription = null,
                        )
                    },
                    text = { Text(if (state.isCreating) "Creating…" else "New chat") },
                )
            }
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
                                text = "Loading sessions…",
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
                                bottom = 96.dp,
                            ),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            state.errorMessage?.let { message ->
                                item(key = "error-banner") {
                                    SessionsErrorBanner(
                                        message = message,
                                        onRetry = viewModel::refresh,
                                        onDismiss = viewModel::clearError,
                                    )
                                }
                            }
                            if (state.sessions.isEmpty() && state.errorMessage == null) {
                                item(key = "empty-state") {
                                    EmptySessionsCard(
                                        isOffline = isOffline,
                                        onNewChat = { viewModel.createSession(onCreated = onOpenSession) },
                                    )
                                }
                            } else {
                                items(
                                    items = state.sessions,
                                    key = { it.id },
                                ) { session ->
                                    SessionRowCard(
                                        session = session,
                                        isOffline = isOffline,
                                        onClick = { onOpenSession(session) },
                                        onOpenRoadmap = session.roadmapId?.let { rmId ->
                                            { onOpenRoadmap(rmId, session.title.ifBlank { "Roadmap" }) }
                                        },
                                        onRename = { viewModel.requestRename(session) },
                                        onDelete = { viewModel.requestDelete(session) },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    state.renamingSession?.let { target ->
        RenameSessionDialog(
            initialTitle = target.title,
            isOffline = isOffline,
            onDismiss = viewModel::dismissRename,
            onConfirm = { newTitle -> viewModel.confirmRename(target.id, newTitle) },
        )
    }

    state.deletingSession?.let { target ->
        DeleteSessionDialog(
            session = target,
            isOffline = isOffline,
            onDismiss = viewModel::dismissDelete,
            onConfirm = { viewModel.confirmDelete(target.id) },
        )
    }
}

@Composable
private fun SessionRowCard(
    session: SessionSummary,
    isOffline: Boolean,
    onClick: () -> Unit,
    onOpenRoadmap: (() -> Unit)?,
    onRename: () -> Unit,
    onDelete: () -> Unit,
) {
    var menuExpanded by remember { mutableStateOf(false) }

    ElevatedCard(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, top = 14.dp, bottom = 14.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = when {
                    session.courseId != null -> Icons.Outlined.School
                    session.roadmapId != null -> Icons.Outlined.Route
                    else -> Icons.AutoMirrored.Outlined.Chat
                },
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
            )
            Spacer(modifier = Modifier.width(14.dp))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = session.title.ifBlank { "Untitled chat" },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val subtitle = buildString {
                    when {
                        session.courseId != null -> append("Course")
                        session.roadmapId != null -> append("Roadmap")
                        else -> append("Free chat")
                    }
                    val date = formatShortTimestamp(session.updatedAt)
                    if (date.isNotEmpty()) {
                        append(" · ")
                        append(date)
                    }
                }
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Box {
                IconButton(onClick = { menuExpanded = true }) {
                    Icon(
                        imageVector = Icons.Outlined.MoreVert,
                        contentDescription = "Session actions",
                    )
                }
                DropdownMenu(
                    expanded = menuExpanded,
                    onDismissRequest = { menuExpanded = false },
                ) {
                    if (onOpenRoadmap != null) {
                        DropdownMenuItem(
                            text = { Text("View roadmap") },
                            leadingIcon = { Icon(Icons.Outlined.Route, contentDescription = null) },
                            onClick = {
                                menuExpanded = false
                                onOpenRoadmap()
                            },
                        )
                    }
                    DropdownMenuItem(
                        text = { Text(if (isOffline) "Rename (offline)" else "Rename") },
                        leadingIcon = { Icon(Icons.Outlined.Edit, contentDescription = null) },
                        enabled = !isOffline,
                        onClick = {
                            menuExpanded = false
                            onRename()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(if (isOffline) "Delete (offline)" else "Delete") },
                        leadingIcon = { Icon(Icons.Outlined.Delete, contentDescription = null) },
                        enabled = !isOffline,
                        onClick = {
                            menuExpanded = false
                            onDelete()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun EmptySessionsCard(
    isOffline: Boolean,
    onNewChat: () -> Unit,
) {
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
                imageVector = Icons.AutoMirrored.Outlined.Chat,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = "No chats yet",
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = if (isOffline) {
                    "Offline — reconnect to your Mivra server to start a new chat."
                } else {
                    "Start a new chat with your Mivra tutor to explore concepts with math, code, and interactive checks."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(4.dp))
            TextButton(
                onClick = onNewChat,
                enabled = !isOffline,
            ) {
                Text("Start a chat")
            }
        }
    }
}

@Composable
private fun SessionsErrorBanner(
    message: String,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = semantics.destructiveContainer,
        contentColor = semantics.onDestructiveContainer,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(Icons.Outlined.ErrorOutline, contentDescription = null)
            Text(
                text = message,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRetry) {
                Text("Retry", color = semantics.onDestructiveContainer)
            }
            TextButton(onClick = onDismiss) {
                Text("Dismiss", color = semantics.onDestructiveContainer)
            }
        }
    }
}

@Composable
private fun RenameSessionDialog(
    initialTitle: String,
    isOffline: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var title by remember(initialTitle) { mutableStateOf(initialTitle) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Rename chat") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { if (it.length <= 120) title = it },
                    singleLine = true,
                    enabled = !isOffline,
                    label = { Text("Title") },
                    modifier = Modifier.fillMaxWidth(),
                )
                if (isOffline) {
                    Text(
                        text = "Offline — reconnect to rename this chat.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(title) },
                enabled = !isOffline && title.trim().isNotEmpty(),
            ) {
                Text("Save")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}

@Composable
private fun DeleteSessionDialog(
    session: SessionSummary,
    isOffline: Boolean,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current
    val displayTitle = session.title.ifBlank { "Untitled chat" }
    val isRoadmap = session.roadmapId != null && session.courseId == null
    val isCourse = session.courseId != null

    val description = when {
        isRoadmap ->
            "This deletes the roadmap and its placement chat. It can't be undone. Its courses are kept, with their lessons and everything you've answered in them: they're only detached from the roadmap and move back into your list."
        isCourse ->
            "This deletes the course with its syllabus, lessons and every lesson's chat. It can't be undone. What Mivra remembers about you and your library sources are kept."
        else ->
            "This deletes the session and its messages. It can't be undone. What Mivra remembers about you and your library sources are kept."
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Delete \"$displayTitle\"?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(description)
                if (isOffline) {
                    Text(
                        text = "Offline — reconnect to delete this chat.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = onConfirm,
                enabled = !isOffline,
            ) {
                Text(
                    "Delete",
                    color = if (isOffline) MaterialTheme.colorScheme.onSurfaceVariant else semantics.destructive,
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}

private fun formatShortTimestamp(iso: String): String {
    // ISO-8601 e.g. 2026-12-16T03:22:58.000Z -> 2026-12-16 03:22
    val tIdx = iso.indexOf('T')
    if (tIdx <= 0) return iso.take(10)
    val date = iso.substring(0, tIdx)
    val time = iso.substring(tIdx + 1).take(5)
    return if (time.length == 5) "$date $time" else date
}
