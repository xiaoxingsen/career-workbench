ALTER TABLE `career_discovery_settings` ADD COLUMN `career_profile` text NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE TABLE `career_match_lenses` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `users`(`id`),
  `name` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `is_builtin` integer NOT NULL DEFAULT 0,
  `is_default` integer NOT NULL DEFAULT 0,
  `weights` text NOT NULL DEFAULT '{}',
  `direction_boost` text NOT NULL DEFAULT '[]',
  `preference_overrides` text NOT NULL DEFAULT '{}',
  `sort_order` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL DEFAULT (unixepoch()),
  `updated_at` integer NOT NULL DEFAULT (unixepoch())
);
--> statement-breakpoint
CREATE INDEX `idx_career_match_lenses_user` ON `career_match_lenses` (`user_id`);
