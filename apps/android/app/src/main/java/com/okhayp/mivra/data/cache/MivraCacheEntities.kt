package com.okhayp.mivra.data.cache

import androidx.room.Entity
import androidx.room.Index

@Entity(
    tableName = "courses",
    primaryKeys = ["serverKey", "courseId"],
)
data class CachedCourseEntity(
    val serverKey: String,
    val courseId: String,
    val courseJson: String?,
    val lessonsIndexJson: String?,
    val masteryJson: String?,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "lessons",
    primaryKeys = ["serverKey", "lessonId"],
    indices = [Index(value = ["serverKey", "courseId"])],
)
data class CachedLessonEntity(
    val serverKey: String,
    val lessonId: String,
    val courseId: String,
    val revision: String,
    val isFrozen: Boolean,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "sessions",
    primaryKeys = ["serverKey", "sessionId"],
)
data class CachedSessionEntity(
    val serverKey: String,
    val sessionId: String,
    val updatedAt: String,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "messages",
    primaryKeys = ["serverKey", "sessionId", "messageId"],
    indices = [Index(value = ["serverKey", "sessionId", "position"])],
)
data class CachedMessageEntity(
    val serverKey: String,
    val sessionId: String,
    val messageId: String,
    val position: Int,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "artifacts",
    primaryKeys = ["serverKey", "artifactId"],
    indices = [Index(value = ["serverKey", "sourceType", "sourceId"])],
)
data class CachedArtifactEntity(
    val serverKey: String,
    val artifactId: String,
    val kind: String,
    val sourceType: String,
    val sourceId: String,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "flashcard_schedules",
    primaryKeys = ["serverKey", "artifactId"],
)
data class CachedFlashcardScheduleEntity(
    val serverKey: String,
    val artifactId: String,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "notes",
    primaryKeys = ["serverKey", "noteId"],
    indices = [Index(value = ["serverKey", "importId"])],
)
data class CachedNoteEntity(
    val serverKey: String,
    val noteId: String,
    val importId: String,
    val title: String,
    val path: String,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "import_graphs",
    primaryKeys = ["serverKey", "importId"],
)
data class CachedImportGraphEntity(
    val serverKey: String,
    val importId: String,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "snapshots",
    primaryKeys = ["serverKey", "snapshotKey"],
)
data class CachedSnapshotEntity(
    val serverKey: String,
    val snapshotKey: String,
    val payloadJson: String,
    val cachedAtMs: Long,
)

@Entity(
    tableName = "course_downloads",
    primaryKeys = ["serverKey", "courseId"],
)
data class CachedCourseDownloadEntity(
    val serverKey: String,
    val courseId: String,
    val downloadedAtMs: Long,
    val lessonCount: Int,
    val flashcardDeckCount: Int,
    val noteCount: Int,
    val totalAvailableNotes: Int = noteCount,
)
