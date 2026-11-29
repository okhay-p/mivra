CREATE TABLE `note_aliases` (
	`note_id` text NOT NULL,
	`alias_key` text NOT NULL,
	PRIMARY KEY(`note_id`, `alias_key`),
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `note_aliases_alias_idx` ON `note_aliases` (`alias_key`,`note_id`);--> statement-breakpoint
ALTER TABLE `concept_session_edges` ADD `run_id` text REFERENCES runs(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `concept_session_edges` ADD `status` text DEFAULT 'active' NOT NULL;--> statement-breakpoint
CREATE INDEX `concept_session_edges_run_idx` ON `concept_session_edges` (`run_id`);--> statement-breakpoint
ALTER TABLE `concept_session_sources` ADD `run_id` text REFERENCES runs(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `concept_session_sources` ADD `status` text DEFAULT 'active' NOT NULL;--> statement-breakpoint
CREATE INDEX `concept_session_sources_run_idx` ON `concept_session_sources` (`run_id`);--> statement-breakpoint
INSERT OR IGNORE INTO `note_aliases` (`note_id`, `alias_key`)
	SELECT n.`id`, j.`value` FROM `notes` n, json_each(n.`aliases`) j
	WHERE n.`aliases` != '[]' AND json_valid(n.`aliases`) AND j.`type` = 'text' AND j.`value` != '';
