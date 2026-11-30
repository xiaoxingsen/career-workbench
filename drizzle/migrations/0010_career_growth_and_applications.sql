CREATE TABLE IF NOT EXISTS `career_applications` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`),
	`job_id` text NOT NULL REFERENCES `career_jobs`(`id`) ON DELETE cascade,
	`final_id` text REFERENCES `career_finals`(`id`) ON DELETE set null,
	`status` text DEFAULT 'pending' NOT NULL,
	`applied_at` integer,
	`notes` text DEFAULT '' NOT NULL,
	`debrief` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `career_skills_growth` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`),
	`skill_name` text NOT NULL,
	`source_type` text DEFAULT 'jd_gap' NOT NULL,
	`target_job_ids` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'recommended' NOT NULL,
	`learning_plan` text DEFAULT '' NOT NULL,
	`evidence_fact_ids` text DEFAULT '[]' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
