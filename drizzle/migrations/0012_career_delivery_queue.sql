CREATE TABLE IF NOT EXISTS `career_delivery_queue` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`),
	`discovered_job_id` text NOT NULL REFERENCES `career_discovered_jobs`(`id`) ON DELETE cascade,
	`job_id` text REFERENCES `career_jobs`(`id`) ON DELETE set null,
	`final_id` text REFERENCES `career_finals`(`id`) ON DELETE set null,
	`platform` text DEFAULT 'boss' NOT NULL,
	`company` text NOT NULL,
	`title` text NOT NULL,
	`url` text DEFAULT '' NOT NULL,
	`greeting` text DEFAULT '' NOT NULL,
	`mode` text DEFAULT 'dry_run' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`result_message` text DEFAULT '' NOT NULL,
	`fault_code` text DEFAULT '' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`sent_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_delivery_queue_user_status` ON `career_delivery_queue` (`user_id`, `status`, `platform`);
