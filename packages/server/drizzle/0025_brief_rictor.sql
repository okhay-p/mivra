CREATE TABLE `review_sessions` (
	`session_id` text PRIMARY KEY NOT NULL,
	`concepts` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
