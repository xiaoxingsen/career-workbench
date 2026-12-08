CREATE TABLE IF NOT EXISTS `career_rag_chunks` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
  `source_type` text NOT NULL,
  `source_id` text NOT NULL,
  `source_title` text NOT NULL DEFAULT '',
  `positioning` text NOT NULL DEFAULT 'unassigned',
  `heading_path` text NOT NULL DEFAULT '',
  `chunk_index` integer NOT NULL DEFAULT 0,
  `content` text NOT NULL,
  `token_estimate` integer NOT NULL DEFAULT 0,
  `terms_json` text NOT NULL DEFAULT '[]',
  `content_hash` text NOT NULL DEFAULT '',
  `embedding_json` text,
  `embedding_model` text NOT NULL DEFAULT '',
  `updated_at` integer NOT NULL DEFAULT (unixepoch())
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_rag_chunks_user_source` ON `career_rag_chunks` (`user_id`, `source_type`, `source_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_career_rag_chunks_user_hash` ON `career_rag_chunks` (`user_id`, `content_hash`);
