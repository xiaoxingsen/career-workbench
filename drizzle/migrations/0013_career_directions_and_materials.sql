CREATE TABLE IF NOT EXISTS `career_target_directions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`),
	`key` text NOT NULL,
	`name` text NOT NULL,
	`builtin` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`confirmed` integer DEFAULT 0 NOT NULL,
	`focus_keywords` text DEFAULT '[]' NOT NULL,
	`priority_skills` text DEFAULT '[]' NOT NULL,
	`pitch_hint` text DEFAULT '' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `career_reference_materials` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`),
	`external_id` text DEFAULT '' NOT NULL,
	`source_group` text DEFAULT '' NOT NULL,
	`category` text DEFAULT '' NOT NULL,
	`title` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`org` text DEFAULT '' NOT NULL,
	`material_date` text DEFAULT '' NOT NULL,
	`pm_tracks` text DEFAULT '[]' NOT NULL,
	`domains` text DEFAULT '[]' NOT NULL,
	`value_score` integer DEFAULT 50 NOT NULL,
	`rel_path` text DEFAULT '' NOT NULL,
	`content_snippet` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pool' NOT NULL,
	`learning_notes` text DEFAULT '' NOT NULL,
	`positioning` text DEFAULT 'unassigned' NOT NULL,
	`linked_skill_id` text REFERENCES `career_skills_growth`(`id`) ON DELETE set null,
	`linked_fact_id` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_target_directions_user_key` ON `career_target_directions` (`user_id`, `key`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_reference_materials_user_status` ON `career_reference_materials` (`user_id`, `status`, `value_score`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_reference_materials_user_ext` ON `career_reference_materials` (`user_id`, `external_id`);