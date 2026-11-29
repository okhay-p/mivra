CREATE TABLE `flashcard_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`session_id` text NOT NULL,
	`card_id` text NOT NULL,
	`rating` text NOT NULL,
	`repetitions` integer NOT NULL,
	`interval_days` integer NOT NULL,
	`ease` real NOT NULL,
	`due_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `flashcard_reviews_card_idx` ON `flashcard_reviews` (`artifact_id`,`card_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `flashcard_reviews_session_idx` ON `flashcard_reviews` (`session_id`);