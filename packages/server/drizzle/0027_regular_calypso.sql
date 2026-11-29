CREATE TABLE `session_documents` (
	`session_id` text NOT NULL,
	`document_id` text NOT NULL,
	`message_id` text,
	`attached_at` integer NOT NULL,
	PRIMARY KEY(`session_id`, `document_id`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `session_documents_session_idx` ON `session_documents` (`session_id`,`attached_at`);--> statement-breakpoint
CREATE INDEX `session_documents_document_idx` ON `session_documents` (`document_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text,
	`message_id` text,
	`filename` text NOT NULL,
	`kind` text NOT NULL,
	`byte_size` integer NOT NULL,
	`text_chars` integer NOT NULL,
	`page_count` integer NOT NULL,
	`pages_with_text` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_documents`("id", "session_id", "message_id", "filename", "kind", "byte_size", "text_chars", "page_count", "pages_with_text", "status", "created_at") SELECT "id", "session_id", "message_id", "filename", "kind", "byte_size", "text_chars", "page_count", "pages_with_text", "status", "created_at" FROM `documents`;--> statement-breakpoint
DROP TABLE `documents`;--> statement-breakpoint
ALTER TABLE `__new_documents` RENAME TO `documents`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `documents_session_idx` ON `documents` (`session_id`,`created_at`);--> statement-breakpoint
-- Hand-written: backfill existing session-owned documents into session_documents in original upload order (ADR-018).
INSERT OR IGNORE INTO `session_documents` (`session_id`, `document_id`, `message_id`, `attached_at`)
SELECT `session_id`, `id`, `message_id`, `created_at`
FROM `documents`
WHERE `session_id` IS NOT NULL
ORDER BY `rowid` ASC;