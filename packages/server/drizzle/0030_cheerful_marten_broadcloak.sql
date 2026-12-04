ALTER TABLE `courses` ADD `preferred_language` text;--> statement-breakpoint
ALTER TABLE `memories` ADD `roadmap_node_id` text REFERENCES roadmap_nodes(id) ON DELETE set null;--> statement-breakpoint
CREATE INDEX `memories_roadmap_node_idx` ON `memories` (`roadmap_node_id`);