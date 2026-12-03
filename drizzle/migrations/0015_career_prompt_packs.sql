CREATE TABLE IF NOT EXISTS `career_prompt_packs` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `users`(`id`),
  `key` text NOT NULL,
  `name` text NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `builtin` integer DEFAULT 0 NOT NULL,
  `direction_key` text DEFAULT '' NOT NULL,
  `stages` text DEFAULT '{}' NOT NULL,
  `writing_guard` text DEFAULT '{}' NOT NULL,
  `options` text DEFAULT '{}' NOT NULL,
  `is_default` integer DEFAULT 0 NOT NULL,
  `sort_order` integer DEFAULT 0 NOT NULL,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_prompt_packs_user` ON `career_prompt_packs` (`user_id`);
