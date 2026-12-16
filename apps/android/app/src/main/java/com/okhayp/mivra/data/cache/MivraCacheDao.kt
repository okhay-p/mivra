package com.okhayp.mivra.data.cache

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

@Dao
interface MivraCacheDao {

    // Courses
    @Query("SELECT * FROM courses WHERE serverKey = :serverKey AND courseId = :courseId LIMIT 1")
    suspend fun getCourse(serverKey: String, courseId: String): CachedCourseEntity?

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertCourseIfAbsent(entity: CachedCourseEntity)

    @Query(
        "UPDATE courses SET courseJson = :courseJson, cachedAtMs = :cachedAtMs " +
            "WHERE serverKey = :serverKey AND courseId = :courseId",
    )
    suspend fun updateCourseJson(
        serverKey: String,
        courseId: String,
        courseJson: String,
        cachedAtMs: Long,
    )

    @Query(
        "UPDATE courses SET lessonsIndexJson = :lessonsIndexJson, cachedAtMs = :cachedAtMs " +
            "WHERE serverKey = :serverKey AND courseId = :courseId",
    )
    suspend fun updateCourseLessonsIndexJson(
        serverKey: String,
        courseId: String,
        lessonsIndexJson: String,
        cachedAtMs: Long,
    )

    @Query(
        "UPDATE courses SET masteryJson = :masteryJson, cachedAtMs = :cachedAtMs " +
            "WHERE serverKey = :serverKey AND courseId = :courseId",
    )
    suspend fun updateCourseMasteryJson(
        serverKey: String,
        courseId: String,
        masteryJson: String,
        cachedAtMs: Long,
    )

    @Transaction
    suspend fun upsertCourseDetail(
        serverKey: String,
        courseId: String,
        courseJson: String,
        cachedAtMs: Long,
    ) {
        insertCourseIfAbsent(
            CachedCourseEntity(
                serverKey = serverKey,
                courseId = courseId,
                courseJson = courseJson,
                lessonsIndexJson = null,
                masteryJson = null,
                cachedAtMs = cachedAtMs,
            ),
        )
        updateCourseJson(serverKey, courseId, courseJson, cachedAtMs)
    }

    @Transaction
    suspend fun upsertCourseLessonsIndex(
        serverKey: String,
        courseId: String,
        lessonsIndexJson: String,
        cachedAtMs: Long,
    ) {
        insertCourseIfAbsent(
            CachedCourseEntity(
                serverKey = serverKey,
                courseId = courseId,
                courseJson = null,
                lessonsIndexJson = lessonsIndexJson,
                masteryJson = null,
                cachedAtMs = cachedAtMs,
            ),
        )
        updateCourseLessonsIndexJson(serverKey, courseId, lessonsIndexJson, cachedAtMs)
    }

    @Transaction
    suspend fun upsertCourseMastery(
        serverKey: String,
        courseId: String,
        masteryJson: String,
        cachedAtMs: Long,
    ) {
        insertCourseIfAbsent(
            CachedCourseEntity(
                serverKey = serverKey,
                courseId = courseId,
                courseJson = null,
                lessonsIndexJson = null,
                masteryJson = masteryJson,
                cachedAtMs = cachedAtMs,
            ),
        )
        updateCourseMasteryJson(serverKey, courseId, masteryJson, cachedAtMs)
    }

    // Lessons
    @Query("SELECT * FROM lessons WHERE serverKey = :serverKey AND lessonId = :lessonId LIMIT 1")
    suspend fun getLesson(serverKey: String, lessonId: String): CachedLessonEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertLesson(entity: CachedLessonEntity)

    // Sessions
    @Query("SELECT * FROM sessions WHERE serverKey = :serverKey ORDER BY updatedAt DESC")
    suspend fun listSessions(serverKey: String): List<CachedSessionEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSessions(entities: List<CachedSessionEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSession(entity: CachedSessionEntity)

    @Query("DELETE FROM sessions WHERE serverKey = :serverKey")
    suspend fun deleteAllSessions(serverKey: String)

    @Query("DELETE FROM sessions WHERE serverKey = :serverKey AND sessionId = :sessionId")
    suspend fun deleteSession(serverKey: String, sessionId: String)

    @Transaction
    suspend fun replaceSessions(serverKey: String, entities: List<CachedSessionEntity>) {
        deleteAllSessions(serverKey)
        if (entities.isNotEmpty()) {
            upsertSessions(entities)
        }
    }

    // Messages
    @Query("SELECT * FROM messages WHERE serverKey = :serverKey AND sessionId = :sessionId ORDER BY position ASC")
    suspend fun listMessages(serverKey: String, sessionId: String): List<CachedMessageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertMessages(entities: List<CachedMessageEntity>)

    @Query("DELETE FROM messages WHERE serverKey = :serverKey AND sessionId = :sessionId")
    suspend fun deleteMessagesForSession(serverKey: String, sessionId: String)

    @Transaction
    suspend fun replaceMessages(serverKey: String, sessionId: String, entities: List<CachedMessageEntity>) {
        deleteMessagesForSession(serverKey, sessionId)
        if (entities.isNotEmpty()) {
            upsertMessages(entities)
        }
    }

    // Artifacts
    @Query("SELECT * FROM artifacts WHERE serverKey = :serverKey AND artifactId = :artifactId LIMIT 1")
    suspend fun getArtifact(serverKey: String, artifactId: String): CachedArtifactEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertArtifacts(entities: List<CachedArtifactEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertArtifact(entity: CachedArtifactEntity)

    // Flashcard schedules
    @Query("SELECT * FROM flashcard_schedules WHERE serverKey = :serverKey AND artifactId = :artifactId LIMIT 1")
    suspend fun getFlashcardSchedule(serverKey: String, artifactId: String): CachedFlashcardScheduleEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertFlashcardSchedule(entity: CachedFlashcardScheduleEntity)

    // Notes & import graphs
    @Query("SELECT * FROM notes WHERE serverKey = :serverKey AND noteId = :noteId LIMIT 1")
    suspend fun getNote(serverKey: String, noteId: String): CachedNoteEntity?

    @Query(
        "SELECT * FROM notes WHERE serverKey = :serverKey AND importId = :importId " +
            "ORDER BY title ASC, noteId ASC LIMIT :limit OFFSET :offset",
    )
    suspend fun listNotesForImportPage(
        serverKey: String,
        importId: String,
        limit: Int,
        offset: Int,
    ): List<CachedNoteEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertNote(entity: CachedNoteEntity)

    @Query("SELECT * FROM import_graphs WHERE serverKey = :serverKey AND importId = :importId LIMIT 1")
    suspend fun getImportGraph(serverKey: String, importId: String): CachedImportGraphEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertImportGraph(entity: CachedImportGraphEntity)

    // Snapshots (courses list, sessions list marker, due reviews, mastery, memories, imports, models)
    @Query("SELECT * FROM snapshots WHERE serverKey = :serverKey AND snapshotKey = :snapshotKey LIMIT 1")
    suspend fun getSnapshot(serverKey: String, snapshotKey: String): CachedSnapshotEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSnapshot(entity: CachedSnapshotEntity)

    // Course downloads
    @Query("SELECT * FROM course_downloads WHERE serverKey = :serverKey")
    fun observeCourseDownloads(serverKey: String): Flow<List<CachedCourseDownloadEntity>>

    @Query("SELECT * FROM course_downloads WHERE serverKey = :serverKey AND courseId = :courseId LIMIT 1")
    suspend fun getCourseDownload(serverKey: String, courseId: String): CachedCourseDownloadEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCourseDownload(entity: CachedCourseDownloadEntity)
}
