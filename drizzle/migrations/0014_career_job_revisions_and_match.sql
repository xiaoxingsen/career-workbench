ALTER TABLE `career_jobs` ADD `jd_revisions` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `career_discovered_jobs` ADD `scored_master_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `career_discovered_jobs` ADD `match_breakdown` text DEFAULT '[]' NOT NULL;
