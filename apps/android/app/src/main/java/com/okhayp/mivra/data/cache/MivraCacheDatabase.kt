package com.okhayp.mivra.data.cache

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [
        CachedCourseEntity::class,
        CachedLessonEntity::class,
        CachedSessionEntity::class,
        CachedMessageEntity::class,
        CachedArtifactEntity::class,
        CachedFlashcardScheduleEntity::class,
        CachedNoteEntity::class,
        CachedImportGraphEntity::class,
        CachedSnapshotEntity::class,
        CachedCourseDownloadEntity::class,
    ],
    version = 1,
    exportSchema = false,
)
abstract class MivraCacheDatabase : RoomDatabase() {
    abstract fun cacheDao(): MivraCacheDao

    companion object {
        private const val DB_NAME = "mivra-offline-cache.db"

        @Volatile
        private var instance: MivraCacheDatabase? = null

        fun getInstance(context: Context): MivraCacheDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    MivraCacheDatabase::class.java,
                    DB_NAME,
                )
                    // Read-only cache: safe to rebuild from server if schema changes.
                    .fallbackToDestructiveMigration(dropAllTables = true)
                    .build()
                    .also { instance = it }
            }
    }
}
