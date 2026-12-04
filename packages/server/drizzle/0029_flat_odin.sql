CREATE TABLE `roadmap_edges` (
	`roadmap_id` text NOT NULL,
	`version` integer NOT NULL,
	`from_node_key` text NOT NULL,
	`to_node_key` text NOT NULL,
	PRIMARY KEY(`roadmap_id`, `version`, `from_node_key`, `to_node_key`),
	FOREIGN KEY (`roadmap_id`) REFERENCES `roadmaps`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `roadmap_edges_roadmap_version_idx` ON `roadmap_edges` (`roadmap_id`,`version`);--> statement-breakpoint
CREATE TABLE `roadmap_nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`roadmap_id` text NOT NULL,
	`version` integer NOT NULL,
	`node_key` text NOT NULL,
	`title` text NOT NULL,
	`goal` text NOT NULL,
	`suggested_kind` text NOT NULL,
	`concept_keys` text DEFAULT '[]' NOT NULL,
	`assertion` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`roadmap_id`) REFERENCES `roadmaps`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roadmap_nodes_roadmap_version_key_idx` ON `roadmap_nodes` (`roadmap_id`,`version`,`node_key`);--> statement-breakpoint
CREATE INDEX `roadmap_nodes_roadmap_version_idx` ON `roadmap_nodes` (`roadmap_id`,`version`);--> statement-breakpoint
CREATE TABLE `roadmap_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`roadmap_id` text NOT NULL,
	`version` integer NOT NULL,
	`source` text DEFAULT 'interview' NOT NULL,
	`reason` text,
	`run_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`roadmap_id`) REFERENCES `roadmaps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roadmap_versions_roadmap_version_idx` ON `roadmap_versions` (`roadmap_id`,`version`);--> statement-breakpoint
CREATE TABLE `roadmaps` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`goal` text NOT NULL,
	`placement_depth` text DEFAULT 'quick' NOT NULL,
	`placement_summary` text,
	`placement_completed_at` integer,
	`active_version` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roadmaps_session_idx` ON `roadmaps` (`session_id`);--> statement-breakpoint
ALTER TABLE `courses` ADD `roadmap_node_id` text REFERENCES roadmap_nodes(id) ON DELETE set null;--> statement-breakpoint
CREATE UNIQUE INDEX `courses_roadmap_node_idx` ON `courses` (`roadmap_node_id`) WHERE "courses"."roadmap_node_id" is not null;