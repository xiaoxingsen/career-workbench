import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { resumes, users } from './schema';

/**
 * Career workbench records (see src/lib/career). Each table is one business
 * object of the implementation plan:
 *
 *   master revision  → one save of the master résumé, with its conflicts
 *   job              → company, title, the JD as written, requirements, research
 *   draft            → one tailored version, backed by an editable JadeAI résumé
 *   final            → the version that was sent, frozen, with its export files
 *
 * Everything the app needs to show a past application exactly as it was sent
 * is copied into the row at the time (paragraphs, picks, JD, content), so a
 * later edit of the master résumé or the draft cannot change it.
 */

export const careerMasterRevisions = sqliteTable('career_master_revisions', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  revision: integer('revision').notNull(),
  facts: text('facts', { mode: 'json' }).notNull(),
  conflicts: text('conflicts', { mode: 'json' }).notNull().default([]),
  note: text('note').notNull().default(''),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerJobs = sqliteTable('career_jobs', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  company: text('company').notNull(),
  title: text('title').notNull(),
  jd: text('jd').notNull(),
  link: text('link').notNull().default(''),
  requirements: text('requirements', { mode: 'json' }).notNull().default([]),
  research: text('research', { mode: 'json' }).notNull().default({}),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerDrafts = sqliteTable('career_drafts', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  jobId: text('job_id').notNull().references(() => careerJobs.id, { onDelete: 'cascade' }),
  resumeId: text('resume_id').notNull().references(() => resumes.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  masterRevision: integer('master_revision').notNull(),
  pages: integer('pages').notNull().default(1),
  mode: text('mode', { enum: ['model', 'local'] }).notNull(),
  template: text('template').notNull().default('classic'),
  /** True when the draft quotes a title, date or contact field the user has not confirmed yet. */
  provisional: integer('provisional', { mode: 'boolean' }).notNull().default(false),
  facts: text('facts', { mode: 'json' }).notNull(),
  picks: text('picks', { mode: 'json' }).notNull(),
  /** What the user decided on top of the automatic selection: kept, removed, reworded, reordered. */
  overrides: text('overrides', { mode: 'json' }).notNull().default({}),
  evidence: text('evidence', { mode: 'json' }).notNull().default([]),
  gaps: text('gaps', { mode: 'json' }).notNull().default([]),
  /** Monotonic save counter. Both editors compare this, never a timestamp: SQLite stores seconds. */
  revision: integer('revision').notNull().default(1),
  /** The job description and company background exactly as they stood when this draft was generated. */
  snapshot: text('snapshot', { mode: 'json' }).notNull().default({}),
  pageCount: integer('page_count').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerFinals = sqliteTable('career_finals', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  draftId: text('draft_id').notNull().references(() => careerDrafts.id, { onDelete: 'cascade' }),
  jobId: text('job_id').notNull().references(() => careerJobs.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  /** Digest of what the files contain, so the same content cannot become two versions. */
  fingerprint: text('fingerprint').notNull().default(''),
  company: text('company').notNull(),
  title: text('title').notNull(),
  jd: text('jd').notNull(),
  content: text('content', { mode: 'json' }).notNull(),
  sources: text('sources', { mode: 'json' }).notNull().default([]),
  docxPath: text('docx_path').notNull().default(''),
  pdfPath: text('pdf_path').notNull().default(''),
  pageCount: integer('page_count').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerApplications = sqliteTable('career_applications', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  jobId: text('job_id').notNull().references(() => careerJobs.id, { onDelete: 'cascade' }),
  finalId: text('final_id').references(() => careerFinals.id, { onDelete: 'set null' }),
  status: text('status', {
    enum: ['pending', 'applied', 'screening', 'interview_1', 'interview_2', 'hr', 'offer', 'closed'],
  }).notNull().default('pending'),
  appliedAt: integer('applied_at', { mode: 'timestamp' }),
  notes: text('notes').notNull().default(''),
  debrief: text('debrief', { mode: 'json' }).notNull().default({}),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerSkillsGrowth = sqliteTable('career_skills_growth', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  skillName: text('skill_name').notNull(),
  sourceType: text('source_type', { enum: ['jd_gap', 'interview', 'manual'] }).notNull().default('jd_gap'),
  targetJobIds: text('target_job_ids', { mode: 'json' }).notNull().default([]),
  status: text('status', { enum: ['recommended', 'learning', 'mastered'] }).notNull().default('recommended'),
  learningPlan: text('learning_plan').notNull().default(''),
  evidenceFactIds: text('evidence_fact_ids', { mode: 'json' }).notNull().default([]),
  notes: text('notes').notNull().default(''),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});
