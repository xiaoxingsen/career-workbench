ALTER TABLE `career_drafts` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `career_drafts` ADD `snapshot` text DEFAULT '{}' NOT NULL;