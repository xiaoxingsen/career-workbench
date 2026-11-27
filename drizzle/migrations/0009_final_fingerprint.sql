ALTER TABLE `career_finals` ADD `fingerprint` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `career_finals` SET `fingerprint` = coalesce(json_extract(`content`, '$.fingerprint'), '') WHERE `fingerprint` = '';--> statement-breakpoint
DELETE FROM `career_finals` WHERE rowid NOT IN (SELECT MIN(rowid) FROM `career_finals` GROUP BY `draft_id`, `fingerprint`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `career_finals_draft_fingerprint_unique` ON `career_finals` (`draft_id`,`fingerprint`);