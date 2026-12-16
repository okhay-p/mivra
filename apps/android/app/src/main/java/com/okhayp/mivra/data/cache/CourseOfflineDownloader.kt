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
 *
 * Uses raw network clients for mutable resources so an interrupted download can never silently
 * succeed from stale cache, while still reusing locally cached frozen lessons (ADR-011).
 */
class CourseOfflineDownloader(
    private val chatClient: MivraChatClient,
    private val learningClient: MivraLearningClient,
    private val cache: OfflineCacheStore,
    private val clock: () -> Long = System::currentTimeMillis,
    private val maxNotesPerDownload: Int = DEFAULT_MAX_NOTES,
    private val onNetworkFailure: () -> Unit = {},
    private val onNetworkSuccess: () -> Unit = {},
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

            val course = requireFresh(learningClient.getCourse(connection, courseId)) {
                return Result.failure(IllegalStateException(it.message))
            }
            cache.saveCourse(serverKey, course)

            val lessonsIndex = requireFresh(learningClient.listCourseLessons(connection, courseId)) {
                return Result.failure(IllegalStateException(it.message))
            }
            cache.saveCourseLessons(serverKey, courseId, lessonsIndex)

            // Mastery is optional — keep going even if it fails, unless transport fails.
            when (val masteryRes = learningClient.getCourseMastery(connection, courseId)) {
                is ApiResult.Success -> {
                    if (!masteryRes.fromCache) {
                        onNetworkSuccess()
                        cache.saveCourseMastery(serverKey, courseId, masteryRes.data)
                    }
                }
                is ApiResult.Failure -> {
                    if (masteryRes.statusCode == null && !masteryRes.isAuthError) {
                        onNetworkFailure()
                        return Result.failure(IllegalStateException(masteryRes.message))
                    }
                }
            }

            val lessonIds = lessonsIndex.topics.mapNotNull { it.lesson?.id }.distinct()
            val flashcardDeckIds = linkedSetOf<String>()

            // Pre-estimate total steps: course(1) + lessons + course chat(1) + notes phase(1)
            var totalSteps = 1 + lessonIds.size + 2
            var completedSteps = 1
            var cachedLessonsCount = 0

            // 1. Download every existing lesson (reuse already-cached frozen lessons locally).
            for ((index, lessonId) in lessonIds.withIndex()) {
                onProgress(
                    CourseDownloadProgress.Downloading(
                        completedSteps = completedSteps,
                        totalSteps = totalSteps,
                        statusLabel = "Downloading lesson ${index + 1} of ${lessonIds.size}…",
                    ),
                )
                val cachedFrozen = cache.getLesson(serverKey, lessonId)?.takeIf { it.isFrozen }
                val lessonResponse = if (cachedFrozen != null) {
                    cachedFrozen.response
                } else {
                    val fresh = requireFresh(learningClient.getLesson(connection, lessonId, after = null)) {
                        return Result.failure(
                            IllegalStateException("Could not download lesson ${index + 1}: ${it.message}"),
                        )
                    }
                    cache.saveLesson(serverKey, fresh)
                    fresh
                }
                cachedLessonsCount += 1
                lessonResponse.lesson.sections
                    .filterIsInstance<LessonArtifactSection>()
                    .mapNotNull { (it.artifact as? FlashcardDeckArtifactView)?.id }
                    .forEach { flashcardDeckIds.add(it) }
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
                val messages = requireFresh(chatClient.listMessages(connection, course.sessionId)) {
                    return Result.failure(
                        IllegalStateException("Could not download course chat: ${it.message}"),
                    )
                }
                cache.saveMessages(serverKey, course.sessionId, messages)
                messages
                    .asSequence()
                    .flatMap { it.parts.asSequence() }
                    .filterIsInstance<UiMessagePart.DataArtifact>()
                    .mapNotNull { (it.data as? FlashcardDeckArtifactView)?.id }
                    .forEach { flashcardDeckIds.add(it) }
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
                    val schedule = requireFresh(learningClient.getFlashcardSchedule(connection, deckId)) {
                        return Result.failure(
                            IllegalStateException("Could not download flashcard deck: ${it.message}"),
                        )
                    }
                    cache.saveFlashcardSchedule(serverKey, schedule)
                    cachedFlashcardDecksCount += 1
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
            val memories = requireFresh(learningClient.listMemories(connection)) {
                return Result.failure(
                    IllegalStateException("Could not download learner memory: ${it.message}"),
                )
            }
            cache.saveMemories(serverKey, memories)
            memories.mapNotNull { it.source?.noteId }.forEach { prioritizedNoteIds.add(it) }

            val courseKeywords = buildSet {
                course.syllabus?.topics?.forEach { topic ->
                    add(topic.title.lowercase())
                    topic.concepts.forEach { add(it.lowercase()) }
                }
            }
            val remainingNoteIds = linkedSetOf<String>()
            val imports = requireFresh(learningClient.listImports(connection)) {
                return Result.failure(
                    IllegalStateException("Could not download note vaults: ${it.message}"),
                )
            }
            cache.saveImports(serverKey, imports)
            for (vault in imports) {
                val graph = requireFresh(learningClient.getImportGraph(connection, vault.id)) {
                    return Result.failure(
                        IllegalStateException("Could not download notes from ${vault.name}: ${it.message}"),
                    )
                }
                if (!cache.saveImportGraph(serverKey, vault.id, graph)) {
                    return Result.failure(
                        IllegalStateException("Vault \"${vault.name}\" is too large to cache offline on this device."),
                    )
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
            var skippedOversizedNotes = 0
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
                    val note = requireFresh(learningClient.getNote(connection, noteId)) {
                        return Result.failure(
                            IllegalStateException("Could not download note ${idx + 1}: ${it.message}"),
                        )
                    }
                    if (cache.saveNote(serverKey, note)) {
                        cachedNotesCount += 1
                    } else {
                        skippedOversizedNotes += 1
                    }
                    completedSteps += 1
                }
            } else {
                completedSteps += 1
            }

            if (skippedOversizedNotes > 0) {
                return Result.failure(
                    IllegalStateException(
                        "Download incomplete: $skippedOversizedNotes note${if (skippedOversizedNotes == 1) "" else "s"} exceeded the offline cache size limit.",
                    ),
                )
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

    private inline fun <T> requireFresh(
        result: ApiResult<T>,
        onFailure: (ApiResult.Failure) -> Nothing,
    ): T = when (result) {
        is ApiResult.Success -> {
            if (result.fromCache) {
                onFailure(ApiResult.Failure("Connection lost while updating offline copy."))
            }
            onNetworkSuccess()
            result.data
        }
        is ApiResult.Failure -> {
            if (result.statusCode == null && !result.isAuthError) {
                onNetworkFailure()
            }
            onFailure(result)
        }
    }

    companion object {
        const val DEFAULT_MAX_NOTES = 200
    }
}
