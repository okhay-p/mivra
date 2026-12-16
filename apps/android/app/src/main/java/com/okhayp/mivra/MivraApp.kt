package com.okhayp.mivra

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.Style
import androidx.compose.material.icons.outlined.School
import androidx.compose.material.icons.outlined.Style
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.PairingRepository
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SessionSummary
import com.okhayp.mivra.ui.chat.ChatScreen
import com.okhayp.mivra.ui.chat.ChatViewModel
import com.okhayp.mivra.ui.courses.CourseOverviewScreen
import com.okhayp.mivra.ui.courses.CourseOverviewViewModel
import com.okhayp.mivra.ui.courses.CoursesScreen
import com.okhayp.mivra.ui.courses.CoursesViewModel
import com.okhayp.mivra.ui.courses.LessonReaderScreen
import com.okhayp.mivra.ui.courses.LessonReaderViewModel
import com.okhayp.mivra.ui.notes.NoteDetailScreen
import com.okhayp.mivra.ui.notes.NoteDetailViewModel
import com.okhayp.mivra.ui.notes.NotesMemoryScreen
import com.okhayp.mivra.ui.notes.NotesMemoryViewModel
import com.okhayp.mivra.ui.pairing.PairingScreen
import com.okhayp.mivra.ui.pairing.PairingViewModel
import com.okhayp.mivra.ui.review.ReviewScreen
import com.okhayp.mivra.ui.review.ReviewViewModel
import com.okhayp.mivra.ui.roadmap.RoadmapScreen
import com.okhayp.mivra.ui.roadmap.RoadmapViewModel
import com.okhayp.mivra.ui.sessions.SessionsScreen
import com.okhayp.mivra.ui.sessions.SessionsViewModel
import com.okhayp.mivra.ui.share.IncomingShare
import com.okhayp.mivra.ui.share.ShareTargetViewModel
import com.okhayp.mivra.ui.share.ShareToSourcesDialog
import com.okhayp.mivra.ui.theme.MivraTheme
import java.security.MessageDigest

internal enum class MivraTopLevelTab(
    val key: String,
    val label: String,
    val icon: ImageVector,
    val selectedIcon: ImageVector,
) {
    Courses(
        key = "courses",
        label = "Courses",
        icon = Icons.Outlined.School,
        selectedIcon = Icons.Filled.School,
    ),
    Sessions(
        key = "sessions",
        label = "Chats",
        icon = Icons.AutoMirrored.Outlined.Chat,
        selectedIcon = Icons.AutoMirrored.Filled.Chat,
    ),
    Review(
        key = "review",
        label = "Review",
        icon = Icons.Outlined.Style,
        selectedIcon = Icons.Filled.Style,
    ),
    Notes(
        key = "notes",
        label = "Notes",
        icon = Icons.AutoMirrored.Outlined.MenuBook,
        selectedIcon = Icons.AutoMirrored.Filled.MenuBook,
    ),
    ;

    fun toDestination(): MivraDestination = when (this) {
        Courses -> MivraDestination.Courses
        Sessions -> MivraDestination.Sessions
        Review -> MivraDestination.Review
        Notes -> MivraDestination.Notes
    }

    companion object {
        fun fromKey(key: String?): MivraTopLevelTab =
            entries.firstOrNull { it.key == key } ?: Courses
    }
}

internal sealed interface MivraDestination {
    data object Courses : MivraDestination
    data object Sessions : MivraDestination
    data object Review : MivraDestination
    data object Notes : MivraDestination

    data class CourseOverview(
        val courseId: String,
        val title: String,
    ) : MivraDestination

    data class LessonReader(
        val courseId: String,
        val lessonId: String,
        val courseTitle: String,
        val focusSectionId: String? = null,
    ) : MivraDestination

    data class NoteDetail(
        val noteId: String,
        val title: String,
    ) : MivraDestination

    data class Chat(
        val session: SessionSummary,
        val returnTab: MivraTopLevelTab = MivraTopLevelTab.Sessions,
    ) : MivraDestination

    data class Roadmap(
        val roadmapId: String,
        val title: String,
        val returnTab: MivraTopLevelTab = MivraTopLevelTab.Courses,
    ) : MivraDestination

    data class ServerSettings(
        val returnTab: MivraTopLevelTab = MivraTopLevelTab.Courses,
    ) : MivraDestination
}

internal fun MivraDestination.topLevelTabOrNull(): MivraTopLevelTab? = when (this) {
    MivraDestination.Courses -> MivraTopLevelTab.Courses
    MivraDestination.Sessions -> MivraTopLevelTab.Sessions
    MivraDestination.Review -> MivraTopLevelTab.Review
    MivraDestination.Notes -> MivraTopLevelTab.Notes
    else -> null
}

internal val MivraDestinationSaver: Saver<MivraDestination, Any> = listSaver(
    save = { dest ->
        when (dest) {
            MivraDestination.Courses -> listOf("courses")
            MivraDestination.Sessions -> listOf("sessions")
            MivraDestination.Review -> listOf("review")
            MivraDestination.Notes -> listOf("notes")
            is MivraDestination.CourseOverview -> listOf("course", dest.courseId, dest.title)
            is MivraDestination.LessonReader -> listOf(
                "lesson",
                dest.courseId,
                dest.lessonId,
                dest.courseTitle,
                dest.focusSectionId.orEmpty(),
            )
            is MivraDestination.NoteDetail -> listOf("note", dest.noteId, dest.title)
            is MivraDestination.Roadmap -> listOf("roadmap", dest.roadmapId, dest.title, dest.returnTab.key)
            is MivraDestination.ServerSettings -> listOf("settings", dest.returnTab.key)
            is MivraDestination.Chat -> listOf(
                "chat",
                dest.session.id,
                dest.session.title,
                dest.session.createdAt,
                dest.session.updatedAt,
                dest.session.courseId.orEmpty(),
                dest.session.icon.orEmpty(),
                dest.session.roadmapId.orEmpty(),
                dest.session.roadmapNodeId.orEmpty(),
                dest.returnTab.key,
            )
        }
    },
    restore = { saved ->
        when (saved.firstOrNull()) {
            "courses" -> MivraDestination.Courses
            "sessions" -> MivraDestination.Sessions
            "review" -> MivraDestination.Review
            "notes" -> MivraDestination.Notes
            "course" -> if (saved.size >= 3) {
                MivraDestination.CourseOverview(courseId = saved[1], title = saved[2])
            } else {
                MivraDestination.Courses
            }
            "lesson" -> if (saved.size >= 5) {
                MivraDestination.LessonReader(
                    courseId = saved[1],
                    lessonId = saved[2],
                    courseTitle = saved[3],
                    focusSectionId = saved[4].ifEmpty { null },
                )
            } else {
                MivraDestination.Courses
            }
            "note" -> if (saved.size >= 3) {
                MivraDestination.NoteDetail(noteId = saved[1], title = saved[2])
            } else {
                MivraDestination.Notes
            }
            "roadmap" -> if (saved.size >= 3) {
                MivraDestination.Roadmap(
                    roadmapId = saved[1],
                    title = saved[2],
                    returnTab = MivraTopLevelTab.fromKey(saved.getOrNull(3)),
                )
            } else {
                MivraDestination.Courses
            }
            "settings" -> MivraDestination.ServerSettings(
                returnTab = MivraTopLevelTab.fromKey(saved.getOrNull(1)),
            )
            "chat" -> if (saved.size >= 9) {
                MivraDestination.Chat(
                    session = SessionSummary(
                        id = saved[1],
                        title = saved[2],
                        createdAt = saved[3],
                        updatedAt = saved[4],
                        courseId = saved[5].ifEmpty { null },
                        icon = saved[6].ifEmpty { null },
                        roadmapId = saved[7].ifEmpty { null },
                        roadmapNodeId = saved[8].ifEmpty { null },
                    ),
                    returnTab = MivraTopLevelTab.fromKey(saved.getOrNull(9) ?: MivraTopLevelTab.Sessions.key),
                )
            } else {
                MivraDestination.Sessions
            }
            else -> MivraDestination.Courses
        }
    },
)

internal fun connectionFingerprint(connection: ServerConnection): String {
    val digest = MessageDigest.getInstance("SHA-256")
        .digest("${connection.url}\u0000${connection.token}".toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }
}

private val ServerConnectionKeySaver: Saver<String?, Any> = Saver(
    save = { it.orEmpty() },
    restore = { (it as? String)?.ifEmpty { null } },
)

private val ADAPTIVE_RAIL_MIN_WIDTH = 600.dp

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun MivraApp(
    incomingShareEvent: Pair<Long, IncomingShare>? = null,
    onConsumedShareEvent: () -> Unit = {},
    requestedOpenTab: String? = null,
    onConsumedOpenTab: () -> Unit = {},
) {
    MivraTheme {
        val context = LocalContext.current
        val app = context.applicationContext as MivraApplication
        val rawApiClient = app.rawApiClient
        val cachingApiClient = app.cachingApiClient
        val cacheStore = app.cacheStore
        val reachabilityMonitor = app.reachabilityMonitor
        val courseDownloader = app.courseOfflineDownloader
        val reachabilityState by reachabilityMonitor.state.collectAsStateWithLifecycle()

        val pairingFactory = remember(context, rawApiClient) {
            PairingViewModel.Factory(
                repository = PairingRepository(context),
                apiClient = rawApiClient,
            )
        }
        val sessionsFactory = remember(cachingApiClient) { SessionsViewModel.Factory(cachingApiClient) }
        val chatFactory = remember(cachingApiClient) { ChatViewModel.Factory(cachingApiClient) }
        val coursesFactory = remember(cachingApiClient, cacheStore) {
            CoursesViewModel.Factory(cachingApiClient, cacheStore)
        }
        val courseOverviewFactory = remember(cachingApiClient, courseDownloader, cacheStore) {
            CourseOverviewViewModel.Factory(cachingApiClient, courseDownloader, cacheStore)
        }
        val lessonReaderFactory = remember(cachingApiClient, reachabilityMonitor) {
            LessonReaderViewModel.Factory(
                apiClient = cachingApiClient,
                isOfflineProvider = { reachabilityMonitor.isOffline },
            )
        }
        val reviewFactory = remember(cachingApiClient) { ReviewViewModel.Factory(cachingApiClient) }
        val notesMemoryFactory = remember(cachingApiClient) { NotesMemoryViewModel.Factory(cachingApiClient) }
        val noteDetailFactory = remember(cachingApiClient) { NoteDetailViewModel.Factory(cachingApiClient) }
        val roadmapFactory = remember(cachingApiClient) { RoadmapViewModel.Factory(cachingApiClient) }
        val shareTargetFactory = remember(cachingApiClient) { ShareTargetViewModel.Factory(cachingApiClient) }

        val pairingViewModel: PairingViewModel = viewModel(factory = pairingFactory)
        val sessionsViewModel: SessionsViewModel = viewModel(factory = sessionsFactory)
        val chatViewModel: ChatViewModel = viewModel(factory = chatFactory)
        val coursesViewModel: CoursesViewModel = viewModel(factory = coursesFactory)
        val courseOverviewViewModel: CourseOverviewViewModel = viewModel(factory = courseOverviewFactory)
        val lessonReaderViewModel: LessonReaderViewModel = viewModel(factory = lessonReaderFactory)
        val reviewViewModel: ReviewViewModel = viewModel(factory = reviewFactory)
        val notesMemoryViewModel: NotesMemoryViewModel = viewModel(factory = notesMemoryFactory)
        val noteDetailViewModel: NoteDetailViewModel = viewModel(factory = noteDetailFactory)
        val roadmapViewModel: RoadmapViewModel = viewModel(factory = roadmapFactory)
        val shareTargetViewModel: ShareTargetViewModel = viewModel(factory = shareTargetFactory)

        LaunchedEffect(incomingShareEvent?.first) {
            val event = incomingShareEvent ?: return@LaunchedEffect
            shareTargetViewModel.receiveShare(event.second, context.contentResolver)
            onConsumedShareEvent()
        }

        val pairingState by pairingViewModel.uiState.collectAsStateWithLifecycle()
        val reviewState by reviewViewModel.uiState.collectAsStateWithLifecycle()
        val connection = pairingState.savedConnection
        val connectionKey = remember(connection) { connection?.let(::connectionFingerprint) }

        var destination by rememberSaveable(stateSaver = MivraDestinationSaver) {
            mutableStateOf<MivraDestination>(MivraDestination.Courses)
        }
        var lastConnectionKey by rememberSaveable(stateSaver = ServerConnectionKeySaver) {
            mutableStateOf<String?>(null)
        }

        LaunchedEffect(pairingState.isLoadingSaved, connectionKey) {
            if (pairingState.isLoadingSaved) return@LaunchedEffect
            reachabilityMonitor.bindConnection(connection)
            if (connection == null) {
                destination = MivraDestination.Courses
                lastConnectionKey = null
                chatViewModel.clearConnection()
                sessionsViewModel.clearConnection()
                coursesViewModel.clearConnection()
                courseOverviewViewModel.clearConnection()
                lessonReaderViewModel.clearConnection()
                reviewViewModel.clearConnection()
                notesMemoryViewModel.clearConnection()
                noteDetailViewModel.clearConnection()
                roadmapViewModel.clearConnection()
            } else {
                val connectionChanged = lastConnectionKey != null && lastConnectionKey != connectionKey
                lastConnectionKey = connectionKey
                if (connectionChanged) {
                    destination = MivraDestination.Courses
                    courseOverviewViewModel.clearConnection()
                    lessonReaderViewModel.clearConnection()
                    noteDetailViewModel.clearConnection()
                    roadmapViewModel.clearConnection()
                }
                chatViewModel.syncConnection(connection)
                sessionsViewModel.bindConnection(connection)
                coursesViewModel.bindConnection(connection)
                reviewViewModel.bindConnection(connection)
                notesMemoryViewModel.bindConnection(connection)

                when (val currentDest = destination) {
                    is MivraDestination.Chat -> {
                        if (chatViewModel.uiState.value.sessionId != currentDest.session.id) {
                            chatViewModel.openSession(connection, currentDest.session)
                        }
                    }
                    is MivraDestination.CourseOverview -> {
                        if (courseOverviewViewModel.uiState.value.courseId != currentDest.courseId) {
                            courseOverviewViewModel.openCourse(connection, currentDest.courseId, currentDest.title)
                        }
                    }
                    is MivraDestination.LessonReader -> {
                        if (lessonReaderViewModel.uiState.value.lessonId != currentDest.lessonId) {
                            lessonReaderViewModel.openLesson(
                                connection = connection,
                                courseId = currentDest.courseId,
                                lessonId = currentDest.lessonId,
                                courseTitle = currentDest.courseTitle,
                                focusSectionId = currentDest.focusSectionId,
                            )
                        }
                    }
                    is MivraDestination.NoteDetail -> {
                        if (noteDetailViewModel.uiState.value.noteId != currentDest.noteId) {
                            noteDetailViewModel.openNote(connection, currentDest.noteId, currentDest.title)
                        }
                    }
                    is MivraDestination.Roadmap -> {
                        if (roadmapViewModel.uiState.value.roadmapId != currentDest.roadmapId) {
                            roadmapViewModel.openRoadmap(connection, currentDest.roadmapId, currentDest.title)
                        }
                    }
                    else -> Unit
                }
            }
        }

        LaunchedEffect(requestedOpenTab, connectionKey) {
            if (requestedOpenTab != null && connection != null) {
                val targetTab = MivraTopLevelTab.fromKey(requestedOpenTab)
                destination = targetTab.toDestination()
                if (targetTab == MivraTopLevelTab.Review) {
                    reviewViewModel.refresh()
                }
                onConsumedOpenTab()
            }
        }

        when {
            pairingState.isLoadingSaved -> {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        LoadingIndicator()
                    }
                }
            }
            connection == null -> {
                PairingScreen(viewModel = pairingViewModel)
            }
            else -> {
                val topLevelTab = destination.topLevelTabOrNull()
                if (topLevelTab != null) {
                    AdaptiveTopLevelScaffold(
                        selectedTab = topLevelTab,
                        dueReviewCount = reviewState.queue.total + reviewState.dueFlashcards.dueCount,
                        onSelectTab = { tab ->
                            destination = tab.toDestination()
                            when (tab) {
                                MivraTopLevelTab.Courses -> coursesViewModel.refresh()
                                MivraTopLevelTab.Sessions -> sessionsViewModel.refresh()
                                MivraTopLevelTab.Review -> reviewViewModel.refresh()
                                MivraTopLevelTab.Notes -> notesMemoryViewModel.refresh()
                            }
                        },
                    ) { contentModifier ->
                        when (topLevelTab) {
                            MivraTopLevelTab.Courses -> {
                                CoursesScreen(
                                    viewModel = coursesViewModel,
                                    onOpenCourse = { course ->
                                        courseOverviewViewModel.openCourse(connection, course.id, course.title)
                                        destination = MivraDestination.CourseOverview(
                                            courseId = course.id,
                                            title = course.title,
                                        )
                                    },
                                    onOpenServerSettings = {
                                        destination = MivraDestination.ServerSettings(MivraTopLevelTab.Courses)
                                    },
                                    reachability = reachabilityState,
                                    onRetryReachability = reachabilityMonitor::checkNow,
                                    modifier = contentModifier,
                                )
                            }
                            MivraTopLevelTab.Sessions -> {
                                SessionsScreen(
                                    viewModel = sessionsViewModel,
                                    onOpenSession = { session ->
                                        chatViewModel.openSession(connection, session)
                                        destination = MivraDestination.Chat(
                                            session = session,
                                            returnTab = MivraTopLevelTab.Sessions,
                                        )
                                    },
                                    onOpenServerSettings = {
                                        destination = MivraDestination.ServerSettings(MivraTopLevelTab.Sessions)
                                    },
                                    onOpenRoadmap = { roadmapId, title ->
                                        roadmapViewModel.openRoadmap(connection, roadmapId, title)
                                        destination = MivraDestination.Roadmap(
                                            roadmapId = roadmapId,
                                            title = title,
                                            returnTab = MivraTopLevelTab.Sessions,
                                        )
                                    },
                                    reachability = reachabilityState,
                                    onRetryReachability = reachabilityMonitor::checkNow,
                                    modifier = contentModifier,
                                )
                            }
                            MivraTopLevelTab.Review -> {
                                ReviewScreen(
                                    viewModel = reviewViewModel,
                                    onStartReviewSession = { session, initialMessage ->
                                        chatViewModel.openSession(
                                            connection = connection,
                                            session = session,
                                            initialMessage = initialMessage,
                                        )
                                        destination = MivraDestination.Chat(
                                            session = session,
                                            returnTab = MivraTopLevelTab.Review,
                                        )
                                    },
                                    onOpenServerSettings = {
                                        destination = MivraDestination.ServerSettings(MivraTopLevelTab.Review)
                                    },
                                    reachability = reachabilityState,
                                    onRetryReachability = reachabilityMonitor::checkNow,
                                    modifier = contentModifier,
                                )
                            }
                            MivraTopLevelTab.Notes -> {
                                NotesMemoryScreen(
                                    viewModel = notesMemoryViewModel,
                                    onOpenNote = { noteId, title ->
                                        noteDetailViewModel.openNote(connection, noteId, title)
                                        destination = MivraDestination.NoteDetail(noteId = noteId, title = title)
                                    },
                                    onOpenServerSettings = {
                                        destination = MivraDestination.ServerSettings(MivraTopLevelTab.Notes)
                                    },
                                    reachability = reachabilityState,
                                    onRetryReachability = reachabilityMonitor::checkNow,
                                    modifier = contentModifier,
                                )
                            }
                        }
                    }
                } else {
                    when (val dest = destination) {
                        is MivraDestination.CourseOverview -> {
                            BackHandler {
                                destination = MivraDestination.Courses
                                coursesViewModel.refresh()
                            }
                            CourseOverviewScreen(
                                viewModel = courseOverviewViewModel,
                                onNavigateBack = {
                                    destination = MivraDestination.Courses
                                    coursesViewModel.refresh()
                                },
                                onOpenLesson = { lessonId ->
                                    lessonReaderViewModel.openLesson(
                                        connection = connection,
                                        courseId = dest.courseId,
                                        lessonId = lessonId,
                                        courseTitle = dest.title,
                                    )
                                    destination = MivraDestination.LessonReader(
                                        courseId = dest.courseId,
                                        lessonId = lessonId,
                                        courseTitle = dest.title,
                                    )
                                },
                                onOpenCourseChat = { session ->
                                    chatViewModel.openSession(connection, session)
                                    destination = MivraDestination.Chat(
                                        session = session,
                                        returnTab = MivraTopLevelTab.Courses,
                                    )
                                },
                                onOpenRoadmap = { roadmapId, title ->
                                    roadmapViewModel.openRoadmap(connection, roadmapId, title)
                                    destination = MivraDestination.Roadmap(
                                        roadmapId = roadmapId,
                                        title = title,
                                        returnTab = MivraTopLevelTab.Courses,
                                    )
                                },
                                reachability = reachabilityState,
                                onRetryReachability = reachabilityMonitor::checkNow,
                            )
                        }
                        is MivraDestination.LessonReader -> {
                            BackHandler {
                                courseOverviewViewModel.openCourse(connection, dest.courseId, dest.courseTitle)
                                destination = MivraDestination.CourseOverview(dest.courseId, dest.courseTitle)
                            }
                            LessonReaderScreen(
                                viewModel = lessonReaderViewModel,
                                onNavigateBack = {
                                    courseOverviewViewModel.openCourse(connection, dest.courseId, dest.courseTitle)
                                    destination = MivraDestination.CourseOverview(dest.courseId, dest.courseTitle)
                                },
                                onOpenLesson = { nextLessonId, focusSectionId ->
                                    lessonReaderViewModel.openLesson(
                                        connection = connection,
                                        courseId = dest.courseId,
                                        lessonId = nextLessonId,
                                        courseTitle = dest.courseTitle,
                                        focusSectionId = focusSectionId,
                                    )
                                    destination = MivraDestination.LessonReader(
                                        courseId = dest.courseId,
                                        lessonId = nextLessonId,
                                        courseTitle = dest.courseTitle,
                                        focusSectionId = focusSectionId,
                                    )
                                },
                                reachability = reachabilityState,
                                onRetryReachability = reachabilityMonitor::checkNow,
                            )
                        }
                        is MivraDestination.NoteDetail -> {
                            BackHandler {
                                destination = MivraDestination.Notes
                            }
                            NoteDetailScreen(
                                viewModel = noteDetailViewModel,
                                onNavigateBack = { destination = MivraDestination.Notes },
                                reachability = reachabilityState,
                                onRetryReachability = reachabilityMonitor::checkNow,
                            )
                        }
                        is MivraDestination.Chat -> {
                            BackHandler {
                                destination = dest.returnTab.toDestination()
                                sessionsViewModel.refresh()
                                if (dest.returnTab == MivraTopLevelTab.Review) {
                                    reviewViewModel.refresh()
                                }
                            }
                            ChatScreen(
                                viewModel = chatViewModel,
                                onNavigateBack = {
                                    destination = dest.returnTab.toDestination()
                                    sessionsViewModel.refresh()
                                    if (dest.returnTab == MivraTopLevelTab.Review) {
                                        reviewViewModel.refresh()
                                    }
                                },
                                reachability = reachabilityState,
                                onRetryReachability = reachabilityMonitor::checkNow,
                            )
                        }
                        is MivraDestination.Roadmap -> {
                            BackHandler {
                                destination = dest.returnTab.toDestination()
                            }
                            RoadmapScreen(
                                viewModel = roadmapViewModel,
                                onNavigateBack = { destination = dest.returnTab.toDestination() },
                                onOpenCourse = { course ->
                                    courseOverviewViewModel.openCourse(connection, course.id, course.title)
                                    destination = MivraDestination.CourseOverview(
                                        courseId = course.id,
                                        title = course.title,
                                    )
                                },
                                onOpenRoadmapChat = { session ->
                                    chatViewModel.openSession(connection, session)
                                    destination = MivraDestination.Chat(
                                        session = session,
                                        returnTab = dest.returnTab,
                                    )
                                },
                            )
                        }
                        is MivraDestination.ServerSettings -> {
                            BackHandler {
                                destination = dest.returnTab.toDestination()
                            }
                            PairingScreen(
                                viewModel = pairingViewModel,
                                onBack = { destination = dest.returnTab.toDestination() },
                            )
                        }
                        else -> Unit
                    }
                }
            }
        }

        ShareToSourcesDialog(
            viewModel = shareTargetViewModel,
            connection = connection,
            isOffline = reachabilityState.isOffline,
        )
    }
}

/**
 * Material 3 adaptive navigation shell (ADR-020, issue #202):
 * - Compact width (< 600dp, phones): bottom [NavigationBar].
 * - Medium/Expanded width (>= 600dp, tablets & unfolded foldables): start [NavigationRail].
 */
@Composable
private fun AdaptiveTopLevelScaffold(
    selectedTab: MivraTopLevelTab,
    dueReviewCount: Int,
    onSelectTab: (MivraTopLevelTab) -> Unit,
    content: @Composable (Modifier) -> Unit,
) {
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val useNavigationRail = maxWidth >= ADAPTIVE_RAIL_MIN_WIDTH
        if (useNavigationRail) {
            Row(modifier = Modifier.fillMaxSize()) {
                NavigationRail(modifier = Modifier.fillMaxHeight()) {
                    for (tab in MivraTopLevelTab.entries) {
                        val selected = tab == selectedTab
                        NavigationRailItem(
                            selected = selected,
                            onClick = { onSelectTab(tab) },
                            icon = {
                                TopLevelTabIcon(
                                    tab = tab,
                                    selected = selected,
                                    dueReviewCount = dueReviewCount,
                                )
                            },
                            label = { Text(tab.label) },
                        )
                    }
                }
                VerticalDivider()
                Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                    content(Modifier.fillMaxSize())
                }
            }
        } else {
            Scaffold(
                modifier = Modifier.fillMaxSize(),
                contentWindowInsets = WindowInsets(0, 0, 0, 0),
                bottomBar = {
                    NavigationBar {
                        for (tab in MivraTopLevelTab.entries) {
                            val selected = tab == selectedTab
                            NavigationBarItem(
                                selected = selected,
                                onClick = { onSelectTab(tab) },
                                icon = {
                                    TopLevelTabIcon(
                                        tab = tab,
                                        selected = selected,
                                        dueReviewCount = dueReviewCount,
                                    )
                                },
                                label = { Text(tab.label) },
                            )
                        }
                    }
                },
            ) { innerPadding ->
                content(Modifier.fillMaxSize().padding(innerPadding))
            }
        }
    }
}

@Composable
private fun TopLevelTabIcon(
    tab: MivraTopLevelTab,
    selected: Boolean,
    dueReviewCount: Int,
) {
    val iconVector = if (selected) tab.selectedIcon else tab.icon
    if (tab == MivraTopLevelTab.Review && dueReviewCount > 0) {
        BadgedBox(
            badge = {
                Badge {
                    Text(if (dueReviewCount > 99) "99+" else dueReviewCount.toString())
                }
            },
        ) {
            Icon(imageVector = iconVector, contentDescription = tab.label)
        }
    } else {
        Icon(imageVector = iconVector, contentDescription = tab.label)
    }
}
