package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.LessonArtifactSection
import com.okhayp.mivra.data.MivraChatClient
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.protocol.FlashcardDeckArtifactView
import com.okhayp.mivra.protocol.UiMessagePart
import kotlinx.coroutines.CancellationException

sealed interface CourseDownloadProgress {
    data object Idle : CourseDownloadProgress
    data class Downloading(
        val completedSteps: Int,
        val totalSteps: Int,
        val statusLabel: String,
    ) : CourseDownloadProgress {
        val fraction: Float
            get() = if (totalSteps > 0) {
                (completedSteps.toFloat() / totalSteps.toFloat()).coerceIn(0f, 1f)
            } else {
                0f
            }
    }
    data class Downloaded(val record: CourseDownloadRecord) : CourseDownloadProgress
    data class Failed(val message: String) : CourseDownloadProgress
}

/**
 * Pre-fetches a full course's syllabus, lessons, course chat, flashcards, and related notes
 * into the Room offline cache ("Download course for offline", ADR-020, issue #204).
 */
class CourseOfflineDownloader(
    private val chatClient: MivraChatClient,
    private val learningClient: MivraLearningClient,
    private val cache: OfflineCacheStore,
    private val clock: () -> Long = System::currentTimeMillis,
    private val maxNotesPerDownload: Int = DEFAULT_MAX_NOTES,
) {

    suspend fun downloadCourse(
        connection: ServerConnection,
        courseId: String,
        onProgress: (CourseDownloadProgress.Downloading) -> Unit = {},
    ): Result<CourseDownloadRecord> {
        val serverKey = serverCacheKey(connection.url)
        try {
            onProgress(
                CourseDownloadProgress.Downloading(
                    completedSteps = 0,
                    totalSteps = 4,
                    statusLabel = "Downloading syllabus & course info…",
                ),
            )

            val course = when (val res = learningClient.getCourse(connection, courseId)) {
                is ApiResult.Success -> res.data
                is ApiResult.Failure -> return Result.failure(IllegalStateException(res.message))
            }
            val lessonsIndex = when (val res = learningClient.listCourseLessons(connection, courseId)) {
                is ApiResult.Success -> res.data
                is ApiResult.Failure -> return Result.failure(IllegalStateException(res.message))
            }
            // Mastery is optional — keep going even if it fails.
            learningClient.getCourseMastery(connection, courseId)

            val lessonIds = lessonsIndex.topics.mapNotNull { it.lesson?.id }.distinct()
            val flashcardDeckIds = linkedSetOf<String>()

            // Pre-estimate total steps: course(1) + lessons + course chat(1) + notes phase(1)
            var totalSteps = 1 + lessonIds.size + 2
            var completedSteps = 1
            var cachedLessonsCount = 0

            // 1. Download every existing lesson (frozen lessons already in Room are served locally).
            for ((index, lessonId) in lessonIds.withIndex()) {
                onProgress(
                    CourseDownloadProgress.Downloading(
                        completedSteps = completedSteps,
                        totalSteps = totalSteps,
                        statusLabel = "Downloading lesson ${index + 1} of ${lessonIds.size}…",
                    ),
                )
                when (val lessonRes = learningClient.getLesson(connection, lessonId, after = null)) {
                    is ApiResult.Success -> {
                        cachedLessonsCount += 1
                        lessonRes.data.lesson.sections
                            .filterIsInstance<LessonArtifactSection>()
                            .mapNotNull { (it.artifact as? FlashcardDeckArtifactView)?.id }
                            .forEach { flashcardDeckIds.add(it) }
                    }
                    is ApiResult.Failure -> {
                        return Result.failure(
                            IllegalStateException("Could not download lesson ${index + 1}: ${lessonRes.message}"),
                        )
                    }
                }
                completedSteps += 1
            }

            // 2. Download course chat session messages & any flashcard decks inside chat.
            if (course.sessionId.isNotBlank()) {
                onProgress(
                    CourseDownloadProgress.Downloading(
                        completedSteps = completedSteps,
                        totalSteps = totalSteps,
                        statusLabel = "Downloading course chat…",
                    ),
                )
                when (val messagesRes = chatClient.listMessages(connection, course.sessionId)) {
                    is ApiResult.Success -> {
                        messagesRes.data
                            .asSequence()
                            .flatMap { it.parts.asSequence() }
                            .filterIsInstance<UiMessagePart.DataArtifact>()
                            .mapNotNull { (it.data as? FlashcardDeckArtifactView)?.id }
                            .forEach { flashcardDeckIds.add(it) }
                    }
                    is ApiResult.Failure -> {
                        return Result.failure(
                            IllegalStateException("Could not download course chat: ${messagesRes.message}"),
                        )
                    }
                }
            }
            completedSteps += 1

            // 3. Download flashcard schedules for every discovered deck.
            var cachedFlashcardDecksCount = 0
            if (flashcardDeckIds.isNotEmpty()) {
                totalSteps += flashcardDeckIds.size
                for ((idx, deckId) in flashcardDeckIds.withIndex()) {
                    onProgress(
                        CourseDownloadProgress.Downloading(
                            completedSteps = completedSteps,
                            totalSteps = totalSteps,
                            statusLabel = "Downloading flashcards (${idx + 1}/${flashcardDeckIds.size})…",
                        ),
                    )
                    when (val scheduleRes = learningClient.getFlashcardSchedule(connection, deckId)) {
                        is ApiResult.Success -> cachedFlashcardDecksCount += 1
                        is ApiResult.Failure -> {
                            return Result.failure(
                                IllegalStateException("Could not download flashcard deck: ${scheduleRes.message}"),
                            )
                        }
                    }
                    completedSteps += 1
                }
            }

            // 4. Download memories, vault imports, and notes (prioritizing memory-linked & topic-matching notes).
            onProgress(
                CourseDownloadProgress.Downloading(
                    completedSteps = completedSteps,
                    totalSteps = totalSteps,
                    statusLabel = "Downloading notes & memory…",
                ),
            )
            val prioritizedNoteIds = linkedSetOf<String>()
            when (val memoriesRes = learningClient.listMemories(connection)) {
                is ApiResult.Success -> {
                    memoriesRes.data.mapNotNull { it.source?.noteId }.forEach { prioritizedNoteIds.add(it) }
                }
                is ApiResult.Failure -> {
                    return Result.failure(
                        IllegalStateException("Could not download learner memory: ${memoriesRes.message}"),
                    )
                }
            }
            val courseKeywords = buildSet {
                course.syllabus?.topics?.forEach { topic ->
                    add(topic.title.lowercase())
                    topic.concepts.forEach { add(it.lowercase()) }
                }
            }
            val remainingNoteIds = linkedSetOf<String>()
            val imports = when (val importsRes = learningClient.listImports(connection)) {
                is ApiResult.Success -> importsRes.data
                is ApiResult.Failure -> {
                    return Result.failure(
                        IllegalStateException("Could not download note vaults: ${importsRes.message}"),
                    )
                }
            }
            for (vault in imports) {
                val graph = when (val graphRes = learningClient.getImportGraph(connection, vault.id)) {
                    is ApiResult.Success -> graphRes.data
                    is ApiResult.Failure -> {
                        return Result.failure(
                            IllegalStateException("Could not download notes from ${vault.name}: ${graphRes.message}"),
                        )
                    }
                }
                for (node in graph.notes) {
                    val titleLower = node.title.lowercase()
                    val matchesCourse = courseKeywords.any { kw ->
                        kw.length >= 3 && (titleLower.contains(kw) || kw.contains(titleLower))
                    }
                    if (matchesCourse) {
                        prioritizedNoteIds.add(node.id)
                    } else {
                        remainingNoteIds.add(node.id)
                    }
                }
            }

            val allCandidateNoteIds = (prioritizedNoteIds + remainingNoteIds).toList()
            val noteIdsToFetch = allCandidateNoteIds.take(maxNotesPerDownload)
            var cachedNotesCount = 0
            if (noteIdsToFetch.isNotEmpty()) {
                totalSteps += noteIdsToFetch.size
                for ((idx, noteId) in noteIdsToFetch.withIndex()) {
                    onProgress(
                        CourseDownloadProgress.Downloading(
                            completedSteps = completedSteps,
                            totalSteps = totalSteps,
                            statusLabel = "Downloading note ${idx + 1} of ${noteIdsToFetch.size}…",
                        ),
                    )
                    when (val noteRes = learningClient.getNote(connection, noteId)) {
                        is ApiResult.Success -> cachedNotesCount += 1
                        is ApiResult.Failure -> {
                            return Result.failure(
                                IllegalStateException("Could not download note ${idx + 1}: ${noteRes.message}"),
                            )
                        }
                    }
                    completedSteps += 1
                }
            } else {
                completedSteps += 1
            }

            val record = CourseDownloadRecord(
                courseId = courseId,
                downloadedAtMs = clock(),
                lessonCount = cachedLessonsCount,
                flashcardDeckCount = cachedFlashcardDecksCount,
                noteCount = cachedNotesCount,
                totalAvailableNotes = allCandidateNoteIds.size,
            )
            cache.saveCourseDownload(serverKey, record)
            return Result.success(record)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return Result.failure(e)
        }
    }

    companion object {
        const val DEFAULT_MAX_NOTES = 200
    }
}
