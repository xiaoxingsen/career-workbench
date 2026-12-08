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
  jdRevisions: text('jd_revisions', { mode: 'json' }).notNull().default([]),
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
    enum: [
      'pending',
      'greeted',
      'platform_resume',
      'attachment_sent',
      'applied',
      'screening',
      'interview_1',
      'interview_2',
      'hr',
      'offer',
      'closed',
    ],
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

export const careerDiscoveredJobs = sqliteTable('career_discovered_jobs', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  platform: text('platform').notNull().default('boss'),
  externalId: text('external_id').notNull().default(''),
  company: text('company').notNull(),
  title: text('title').notNull(),
  salary: text('salary').notNull().default(''),
  city: text('city').notNull().default(''),
  experience: text('experience').notNull().default(''),
  education: text('education').notNull().default(''),
  hrName: text('hr_name').notNull().default(''),
  hrActive: text('hr_active').notNull().default(''),
  headhunter: integer('headhunter', { mode: 'boolean' }).notNull().default(false),
  publishTime: text('publish_time').notNull().default(''),
  url: text('url').notNull().default(''),
  jd: text('jd').notNull().default(''),
  requirements: text('requirements', { mode: 'json' }).notNull().default([]),
  matchScore: integer('match_score').notNull().default(0),
  fitLevel: text('fit_level', {
    enum: ['strong', 'match', 'cautious', 'unfit', 'unknown'],
  }).notNull().default('unknown'),
  missingSkills: text('missing_skills', { mode: 'json' }).notNull().default([]),
  highlights: text('highlights', { mode: 'json' }).notNull().default([]),
  matchBreakdown: text('match_breakdown', { mode: 'json' }).notNull().default([]),
  scoredMasterRevision: integer('scored_master_revision').notNull().default(0),
  greetingDraft: text('greeting_draft').notNull().default(''),
  status: text('status', {
    enum: ['new', 'shortlisted', 'imported', 'greeted', 'applied', 'ignored'],
  }).notNull().default('new'),
  filterReasons: text('filter_reasons', { mode: 'json' }).notNull().default([]),
  linkedJobId: text('linked_job_id').references(() => careerJobs.id, { onDelete: 'set null' }),
  sourceMeta: text('source_meta', { mode: 'json' }).notNull().default({}),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerDiscoverySettings = sqliteTable('career_discovery_settings', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().unique().references(() => users.id),
  platforms: text('platforms', { mode: 'json' }).notNull().default([]),
  companyBlacklist: text('company_blacklist', { mode: 'json' }).notNull().default([]),
  keywordBlacklist: text('keyword_blacklist', { mode: 'json' }).notNull().default([]),
  excludeHeadhunter: integer('exclude_headhunter', { mode: 'boolean' }).notNull().default(false),
  excludeInactiveHr: integer('exclude_inactive_hr', { mode: 'boolean' }).notNull().default(true),
  interviewMode: text('interview_mode', { enum: ['any', 'online', 'onsite'] }).notNull().default('any'),
  minSalaryK: integer('min_salary_k').notNull().default(0),
  customGreetingPrompt: text('custom_greeting_prompt').notNull().default(''),
  careerProfile: text('career_profile', { mode: 'json' }).notNull().default({}),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerDeliveryQueue = sqliteTable('career_delivery_queue', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  discoveredJobId: text('discovered_job_id')
    .notNull()
    .references(() => careerDiscoveredJobs.id, { onDelete: 'cascade' }),
  jobId: text('job_id').references(() => careerJobs.id, { onDelete: 'set null' }),
  finalId: text('final_id').references(() => careerFinals.id, { onDelete: 'set null' }),
  platform: text('platform').notNull().default('boss'),
  company: text('company').notNull(),
  title: text('title').notNull(),
  url: text('url').notNull().default(''),
  greeting: text('greeting').notNull().default(''),
  mode: text('mode', { enum: ['dry_run', 'semi_auto', 'auto'] }).notNull().default('dry_run'),
  status: text('status', {
    enum: [
      'queued',
      'running',
      'dry_run_ok',
      'awaiting_confirm',
      'sent',
      'skipped',
      'paused_challenge',
      'failed',
      'cancelled',
    ],
  })
    .notNull()
    .default('queued'),
  resultMessage: text('result_message').notNull().default(''),
  faultCode: text('fault_code').notNull().default(''),
  attempts: integer('attempts').notNull().default(0),
  sentAt: integer('sent_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerTargetDirections = sqliteTable('career_target_directions', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  key: text('key').notNull(),
  name: text('name').notNull(),
  builtin: integer('builtin', { mode: 'boolean' }).notNull().default(false),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  confirmed: integer('confirmed', { mode: 'boolean' }).notNull().default(false),
  focusKeywords: text('focus_keywords', { mode: 'json' }).notNull().default([]),
  prioritySkills: text('priority_skills', { mode: 'json' }).notNull().default([]),
  pitchHint: text('pitch_hint').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerReferenceMaterials = sqliteTable('career_reference_materials', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  externalId: text('external_id').notNull().default(''),
  sourceGroup: text('source_group').notNull().default(''),
  category: text('category').notNull().default(''),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  org: text('org').notNull().default(''),
  materialDate: text('material_date').notNull().default(''),
  pmTracks: text('pm_tracks', { mode: 'json' }).notNull().default([]),
  domains: text('domains', { mode: 'json' }).notNull().default([]),
  valueScore: integer('value_score').notNull().default(50),
  relPath: text('rel_path').notNull().default(''),
  contentSnippet: text('content_snippet').notNull().default(''),
  status: text('status', {
    enum: ['pool', 'shortlisted', 'learning', 'internalized', 'archived'],
  })
    .notNull()
    .default('pool'),
  learningNotes: text('learning_notes').notNull().default(''),
  positioning: text('positioning', {
    enum: ['unassigned', 'portfolio_case', 'domain_study', 'verified_work'],
  })
    .notNull()
    .default('unassigned'),
  linkedSkillId: text('linked_skill_id').references(() => careerSkillsGrowth.id, { onDelete: 'set null' }),
  linkedFactId: text('linked_fact_id').notNull().default(''),
  linkedGroups: text('linked_groups', { mode: 'json' }).notNull().default([]),
  linkedFactIds: text('linked_fact_ids', { mode: 'json' }).notNull().default([]),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerPromptPacks = sqliteTable('career_prompt_packs', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  builtin: integer('builtin', { mode: 'boolean' }).notNull().default(false),
  directionKey: text('direction_key').notNull().default(''),
  stages: text('stages', { mode: 'json' }).notNull().default({}),
  writingGuard: text('writing_guard', { mode: 'json' }).notNull().default({}),
  options: text('options', { mode: 'json' }).notNull().default({}),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerMatchLenses = sqliteTable('career_match_lenses', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  isBuiltin: integer('is_builtin', { mode: 'boolean' }).notNull().default(false),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  weights: text('weights', { mode: 'json' }).notNull().default({}),
  directionBoost: text('direction_boost', { mode: 'json' }).notNull().default([]),
  preferenceOverrides: text('preference_overrides', { mode: 'json' }).notNull().default({}),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

export const careerRagChunks = sqliteTable('career_rag_chunks', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sourceType: text('source_type', { enum: ['master_fact', 'reference_material'] }).notNull(),
  sourceId: text('source_id').notNull(),
  sourceTitle: text('source_title').notNull().default(''),
  positioning: text('positioning').notNull().default('unassigned'),
  headingPath: text('heading_path').notNull().default(''),
  chunkIndex: integer('chunk_index').notNull().default(0),
  content: text('content').notNull(),
  tokenEstimate: integer('token_estimate').notNull().default(0),
  termsJson: text('terms_json').notNull().default('[]'),
  contentHash: text('content_hash').notNull().default(''),
  embeddingJson: text('embedding_json'),
  embeddingModel: text('embedding_model').notNull().default(''),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});
