ALTER TABLE `career_reference_materials` ADD COLUMN `linked_groups` text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE `career_reference_materials` ADD COLUMN `linked_fact_ids` text NOT NULL DEFAULT '[]';
