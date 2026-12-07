import { basename } from 'node:path';
import { asc, eq, inArray } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerApplications,
  careerDeliveryQueue,
  careerDiscoveredJobs,
  careerDiscoverySettings,
  careerDrafts,
  careerFinals,
  careerJobs,
  careerMasterRevisions,
  careerReferenceMaterials,
  careerPromptPacks,
  careerMatchLenses,
  careerSkillsGrowth,
  careerTargetDirections,
} from '@/lib/db/schema-career';
import { resumeSections, resumes } from '@/lib/db/schema';
import type { Conflict, Fact } from './types';

/**
 * Moving the master résumé between installations.
 *
 * The master résumé is the one thing in this app the user cannot recreate by
 * clicking: it is every paragraph they ever wrote, with the wording they chose
 * where their files disagree, and where each paragraph came from. A reinstall
 * used to mean losing it, so this module reads it out into a versioned file and
 * writes it back — without carrying keys, drafts, finals or interviews.
 *
 * Rules the format keeps:
 *   - every revision in order, so a restored master looks like the one exported;
 *   - fact IDs kept as they are, because conflicts point at them;
 *   - the user's own choice inside each conflict kept (`chosenFactId`);
 *   - nothing bound to this machine: no user id, no API key, no file paths.
 */

export const EXCHANGE_FORMAT = 'career-workbench/master';
/** Bump when the shape changes in a way older readers cannot handle. */
export const EXCHANGE_VERSION = 1;

export interface ExchangeRevision {
  revision: number;
  note: string;
  /** ISO timestamp of the save, so the restored history keeps its dates. */
  createdAt: string;
  facts: Fact[];
  conflicts: Conflict[];
}

export interface MasterExchange {
  format: typeof EXCHANGE_FORMAT;
  version: number;
  exportedAt: string;
  /** What the file covers, and what the user should back up another way. */
  scope: { includes: string[]; excludes: string[] };
  revisions: ExchangeRevision[];
}

export interface RestoreCounts {
  revisions: number;
  facts: number;
  visible: number;
  confirmed: number;
  conflicts: number;
  resolved: number;
  archived: number;
}

/** A request the user can fix, carrying the status the route should answer with. */
export class TransferError extends Error {
  status = 400;
  code: string;
  problems: string[];
  existing?: { revisions: number; facts: number };

  constructor(code: string, message: string, options: { status?: number; problems?: string[]; existing?: RestoreCounts } = {}) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
    this.status = options.status ?? 400;
    this.problems = options.problems ?? [];
    this.existing = options.existing;
  }
}

const FACT_KINDS = new Set(['field', 'header', 'bullet']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Reads the whole history, oldest revision first. */
export async function exportMaster(userId: string): Promise<MasterExchange> {
  await dbReady;
  const rows = await db
    .select()
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(asc(careerMasterRevisions.revision));
  if (rows.length === 0) {
    throw new TransferError('empty', '这台机器上还没有母简历，没有可导出的内容。', { status: 409 });
  }
  return {
    format: EXCHANGE_FORMAT,
    version: EXCHANGE_VERSION,
    exportedAt: new Date().toISOString(),
    scope: {
      includes: ['母简历的全部修订', '每段原文与出处定位', '冲突候选与你已选定的写法', '确认／暂用／归档状态'],
      excludes: ['模型密钥与设置', '岗位与岗位稿', '已定稿的投递件与面试记录'],
    },
    revisions: rows.map((row: { revision: number; note: string; createdAt: Date; facts: unknown; conflicts: unknown }) => ({
      revision: row.revision,
      note: row.note,
      createdAt: new Date(row.createdAt).toISOString(),
      facts: (row.facts as Fact[]) ?? [],
      conflicts: (row.conflicts as Conflict[]) ?? [],
    })),
  };
}

/**
 * Checks a file the user picked before anything is written. Problems are
 * collected (not thrown on the first one) so the message can list them all.
 */
export function readExchange(payload: unknown): MasterExchange {
  const problems: string[] = [];
  const fail = () => {
    const detail = problems.length ? ` ${problems.slice(0, 5).join('；')}${problems.length > 5 ? `（另有 ${problems.length - 5} 处）` : ''}` : '';
    throw new TransferError('invalid', `这个文件不能用来恢复母简历。${detail}`, { problems, status: 400 });
  };
  if (!isRecord(payload)) fail();

  const root = payload as Record<string, unknown>;
  if (root.format !== EXCHANGE_FORMAT) {
    problems.push(`不是母简历备份文件（format 应为 ${EXCHANGE_FORMAT}）`);
  }
  const version = Number(root.version);
  if (!Number.isInteger(version) || version < 1) {
    problems.push('缺少格式版本号');
  } else if (version > EXCHANGE_VERSION) {
    problems.push(`这个备份来自更新的版本（v${version}），当前应用只认到 v${EXCHANGE_VERSION}`);
  }
  const rawRevisions = root.revisions;
  if (!Array.isArray(rawRevisions) || rawRevisions.length === 0) {
    problems.push('文件里没有任何修订');
    fail();
  }

  const seenRevisions = new Set<number>();
  const revisions: ExchangeRevision[] = [];
  for (const [index, raw] of (rawRevisions as unknown[]).entries()) {
    const where = `第 ${index + 1} 个修订`;
    if (!isRecord(raw)) {
      problems.push(`${where}不是对象`);
      continue;
    }
    const revision = Number(raw.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      problems.push(`${where}的修订号无效`);
      continue;
    }
    if (seenRevisions.has(revision)) {
      problems.push(`修订号 ${revision} 出现了两次`);
      continue;
    }
    seenRevisions.add(revision);

    const createdAt = new Date(text(raw.createdAt));
    if (Number.isNaN(createdAt.getTime())) problems.push(`修订 ${revision} 的保存时间无法解析`);

    const rawFacts = Array.isArray(raw.facts) ? raw.facts : null;
    if (!rawFacts) {
      problems.push(`修订 ${revision} 没有段落列表`);
      continue;
    }
    const ids = new Set<string>();
    const facts: Fact[] = [];
    for (const [factIndex, candidate] of rawFacts.entries()) {
      if (!isRecord(candidate)) {
        problems.push(`修订 ${revision} 第 ${factIndex + 1} 段不是对象`);
        continue;
      }
      const id = text(candidate.id);
      if (!id) {
        problems.push(`修订 ${revision} 第 ${factIndex + 1} 段缺少 id`);
        continue;
      }
      if (ids.has(id)) {
        problems.push(`修订 ${revision} 里段落 id ${id} 重复`);
        continue;
      }
      ids.add(id);
      if (!FACT_KINDS.has(text(candidate.kind))) {
        problems.push(`修订 ${revision} 的段落 ${id} 类型无效`);
      }
      if (typeof candidate.text !== 'string') {
        problems.push(`修订 ${revision} 的段落 ${id} 没有原文`);
      }
      facts.push({
        ...(candidate as unknown as Fact),
        id,
        text: text(candidate.text),
        tags: Array.isArray(candidate.tags) ? (candidate.tags as string[]) : [],
        numbers: Array.isArray(candidate.numbers) ? (candidate.numbers as string[]) : [],
        sources: Array.isArray(candidate.sources) ? (candidate.sources as Fact['sources']) : [],
        confirmed: candidate.confirmed === true,
      });
    }

    const rawConflicts = Array.isArray(raw.conflicts) ? raw.conflicts : [];
    const conflicts: Conflict[] = [];
    for (const conflict of rawConflicts) {
      if (!isRecord(conflict)) continue;
      const candidates = Array.isArray(conflict.candidates) ? conflict.candidates : [];
      for (const candidate of candidates) {
        if (!isRecord(candidate)) continue;
        for (const factId of Array.isArray(candidate.factIds) ? candidate.factIds : []) {
          if (!ids.has(text(factId))) {
            problems.push(`修订 ${revision} 的冲突 ${text(conflict.id)} 引用了不存在的段落 ${text(factId)}`);
          }
        }
      }
      const chosen = text(conflict.chosenFactId);
      if (chosen) {
        const referenced = candidates.some((candidate) => isRecord(candidate) && Array.isArray(candidate.factIds) && candidate.factIds.map(text).includes(chosen));
        if (!referenced) problems.push(`修订 ${revision} 的冲突 ${text(conflict.id)} 选定的段落不在候选里`);
      }
      conflicts.push(conflict as unknown as Conflict);
    }

    revisions.push({ revision, note: text(raw.note), createdAt: createdAt.toISOString(), facts, conflicts });
  }

  if (revisions.length === 0) fail();
  if (problems.length > 0) fail();
  revisions.sort((left, right) => left.revision - right.revision);
  return {
    format: EXCHANGE_FORMAT,
    version: EXCHANGE_VERSION,
    exportedAt: new Date(text((payload as Record<string, unknown>).exportedAt) || Date.now()).toISOString(),
    scope: isRecord(root.scope)
      ? {
          includes: Array.isArray(root.scope.includes) ? (root.scope.includes as string[]) : [],
          excludes: Array.isArray(root.scope.excludes) ? (root.scope.excludes as string[]) : [],
        }
      : { includes: [], excludes: [] },
    revisions,
  };
}

export function countFacts(revisions: ExchangeRevision[]): RestoreCounts {
  const latest = revisions[revisions.length - 1];
  const facts = latest?.facts ?? [];
  const visible = facts.filter((fact) => !fact.archived);
  return {
    revisions: revisions.length,
    facts: facts.length,
    visible: visible.length,
    confirmed: visible.filter((fact) => fact.confirmed).length,
    conflicts: latest?.conflicts.length ?? 0,
    resolved: (latest?.conflicts ?? []).filter((conflict) => conflict.chosenFactId).length,
    archived: facts.filter((fact) => fact.archived).length,
  };
}

/**
 * Writes an exported file back. The whole history goes in inside one SQLite
 * transaction, so a file that fails halfway leaves the previous master exactly
 * as it was — and importing the same file twice does not double the facts
 * because the target history is replaced, not appended to.
 */
export async function restoreMaster(userId: string, payload: unknown, options: { replace?: boolean } = {}) {
  await dbReady;
  const exchange = readExchange(payload);
  const existing = await db
    .select({ revision: careerMasterRevisions.revision, facts: careerMasterRevisions.facts })
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(asc(careerMasterRevisions.revision));
  if (existing.length > 0 && options.replace !== true) {
    const latestFacts = (existing[existing.length - 1].facts as Fact[]) ?? [];
    throw new TransferError('non-empty', `这台机器上已有母简历（第 ${existing[existing.length - 1].revision} 次修订，${latestFacts.length} 段）。恢复会替换它。`, {
      status: 409,
      existing: {
        revisions: existing.length,
        facts: latestFacts.length,
        visible: latestFacts.filter((fact) => !fact.archived).length,
        confirmed: latestFacts.filter((fact) => fact.confirmed && !fact.archived).length,
        conflicts: 0,
        resolved: 0,
        archived: latestFacts.filter((fact) => fact.archived).length,
      },
    });
  }

  // better-sqlite3 transactions are synchronous: no awaits inside this callback,
  // or the transaction commits before the inserts run. `db` is typed `any` by the
  // adapter interface, so the handle is described here rather than imported.
  type WriteHandle = { insert: typeof db.insert; delete: typeof db.delete };
  db.transaction((tx: WriteHandle) => {
    if (existing.length > 0) {
      tx.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).run();
    }
    for (const revision of exchange.revisions) {
      tx.insert(careerMasterRevisions)
        .values({
          id: crypto.randomUUID(),
          userId,
          revision: revision.revision,
          facts: revision.facts,
          conflicts: revision.conflicts,
          note: revision.note,
          createdAt: new Date(revision.createdAt),
        })
        .run();
    }
  });

  const counts = countFacts(exchange.revisions);
  return { ...counts, replaced: existing.length > 0 };
}

/** The filename the browser should save an export as. */
export function exchangeFilename(iso = new Date().toISOString()): string {
  const stamp = iso.slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return `母简历备份-${stamp}.json`;
}

// ───────────── Unified Portable Workbench Bundle (v2 / v3) ─────────────

export const BUNDLE_FORMAT = 'career-workbench/bundle';
export const BUNDLE_VERSION = 3;

export interface BundleCounts {
  revisions: number;
  facts: number;
  jobs: number;
  drafts: number;
  finals: number;
  applications: number;
  skillsGrowth: number;
  discoveredJobs: number;
  shortlistedJobs: number;
  deliveryQueue: number;
  targetDirections: number;
  customDirections: number;
  referenceMaterials: number;
  promptPacks?: number;
  customPromptPacks?: number;
  matchLenses?: number;
  customMatchLenses?: number;
  hasDiscoverySettings: boolean;
}

export interface WorkbenchBundle {
  format: typeof BUNDLE_FORMAT;
  version: number;
  exportedAt: string;
  scope: { includes: string[]; excludes: string[] };
  revisions: ExchangeRevision[];
  jobs: Array<{
    id: string;
    company: string;
    title: string;
    jd: string;
    link: string;
    requirements: unknown[];
    jdRevisions?: unknown[];
    research: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  }>;
  resumes: Array<{
    id: string;
    title: string;
    template: string;
    themeConfig: Record<string, unknown>;
    language: string;
    createdAt: string;
    updatedAt: string;
  }>;
  resumeSections: Array<{
    id: string;
    resumeId: string;
    type: string;
    title: string;
    sortOrder: number;
    visible: boolean;
    content: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  }>;
  drafts: Array<{
    id: string;
    jobId: string;
    resumeId: string;
    version: number;
    masterRevision: number;
    pages: number;
    mode: 'model' | 'local';
    template: string;
    provisional: boolean;
    facts: unknown[];
    picks: unknown[];
    overrides: Record<string, unknown>;
    evidence: unknown[];
    gaps: unknown[];
    revision: number;
    snapshot: Record<string, unknown>;
    pageCount: number;
    createdAt: string;
    updatedAt: string;
  }>;
  finals: Array<{
    id: string;
    draftId: string;
    jobId: string;
    version: number;
    fingerprint: string;
    company: string;
    title: string;
    jd: string;
    content: Record<string, unknown>;
    sources: unknown[];
    docxFile: string;
    pdfFile: string;
    pageCount: number;
    createdAt: string;
  }>;
  applications: Array<{
    id: string;
    jobId: string;
    finalId: string | null;
    status: string;
    appliedAt: string | null;
    notes: string;
    debrief: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  }>;
  skillsGrowth: Array<{
    id: string;
    skillName: string;
    sourceType: 'jd_gap' | 'interview' | 'manual';
    targetJobIds: string[];
    status: 'recommended' | 'learning' | 'mastered';
    learningPlan: string;
    evidenceFactIds: string[];
    notes: string;
    createdAt: string;
    updatedAt: string;
  }>;
  discoveredJobs: Array<{
    id: string;
    platform: string;
    externalId: string;
    company: string;
    title: string;
    salary: string;
    city: string;
    experience: string;
    education: string;
    hrName: string;
    hrActive: string;
    headhunter: boolean;
    publishTime: string;
    url: string;
    jd: string;
    requirements: unknown[];
    matchScore: number;
    fitLevel: string;
    missingSkills: unknown[];
    highlights: unknown[];
    matchBreakdown: unknown[];
    scoredMasterRevision: number;
    greetingDraft: string;
    status: string;
    filterReasons: unknown[];
    linkedJobId: string | null;
    sourceMeta: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  }>;
  discoverySettings: {
    platforms: unknown[];
    companyBlacklist: unknown[];
    keywordBlacklist: unknown[];
    excludeHeadhunter: boolean;
    excludeInactiveHr: boolean;
    interviewMode: 'any' | 'online' | 'onsite';
    minSalaryK: number;
    customGreetingPrompt: string;
    careerProfile?: Record<string, unknown>;
    updatedAt: string;
  } | null;
  deliveryQueue: Array<{
    id: string;
    discoveredJobId: string;
    jobId: string | null;
    finalId: string | null;
    platform: string;
    company: string;
    title: string;
    url: string;
    greeting: string;
    mode: 'dry_run' | 'semi_auto' | 'auto';
    status: string;
    resultMessage: string;
    faultCode: string;
    attempts: number;
    sentAt: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  targetDirections: Array<{
    id: string;
    key: string;
    name: string;
    builtin: boolean;
    enabled: boolean;
    confirmed: boolean;
    focusKeywords: unknown[];
    prioritySkills: unknown[];
    pitchHint: string;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }>;
  referenceMaterials: Array<{
    id: string;
    externalId: string;
    sourceGroup: string;
    category: string;
    title: string;
    summary: string;
    org: string;
    materialDate: string;
    pmTracks: unknown[];
    domains: unknown[];
    valueScore: number;
    relPath: string;
    contentSnippet: string;
    status: 'pool' | 'shortlisted' | 'learning' | 'internalized' | 'archived';
    learningNotes: string;
    positioning: 'unassigned' | 'portfolio_case' | 'domain_study' | 'verified_work';
    linkedSkillId: string | null;
    linkedFactId: string;
    linkedGroups?: string[];
    linkedFactIds?: string[];
    createdAt: string;
    updatedAt: string;
  }>;
  promptPacks?: Array<{
    id: string;
    key: string;
    name: string;
    description: string;
    builtin: boolean;
    directionKey: string;
    stages: Record<string, unknown>;
    writingGuard: Record<string, unknown>;
    options: Record<string, unknown>;
    isDefault: boolean;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }>;
  matchLenses?: Array<{
    id: string;
    name: string;
    description: string;
    isBuiltin: boolean;
    isDefault: boolean;
    weights: Record<string, unknown>;
    directionBoost: string[];
    preferenceOverrides: Record<string, unknown>;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }>;
}

export function summarizeBundle(bundle: WorkbenchBundle): BundleCounts {
  const latestFacts = bundle.revisions[bundle.revisions.length - 1]?.facts ?? [];
  const promptPacks = Array.isArray(bundle.promptPacks) ? bundle.promptPacks : [];
  const matchLenses = Array.isArray(bundle.matchLenses) ? bundle.matchLenses : [];
  return {
    revisions: bundle.revisions.length,
    facts: latestFacts.length,
    jobs: bundle.jobs.length,
    drafts: bundle.drafts.length,
    finals: bundle.finals.length,
    applications: bundle.applications.length,
    skillsGrowth: bundle.skillsGrowth.length,
    discoveredJobs: bundle.discoveredJobs.length,
    shortlistedJobs: bundle.discoveredJobs.filter((j) => j.status === 'shortlisted').length,
    deliveryQueue: bundle.deliveryQueue.length,
    targetDirections: bundle.targetDirections.length,
    customDirections: bundle.targetDirections.filter((d) => !d.builtin).length,
    referenceMaterials: bundle.referenceMaterials.length,
    promptPacks: promptPacks.length,
    customPromptPacks: promptPacks.filter((p) => !p.builtin).length,
    matchLenses: matchLenses.length,
    customMatchLenses: matchLenses.filter((l) => !l.isBuiltin).length,
    hasDiscoverySettings: Boolean(bundle.discoverySettings),
  };
}

export type ParsedBackup =
  | { kind: 'master'; exchange: MasterExchange }
  | { kind: 'bundle'; bundle: WorkbenchBundle };

function isoDate(value: unknown, fallback = new Date()): string {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : fallback.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return fallback.toISOString();
}

export function bundleFilename(iso = new Date().toISOString()): string {
  const stamp = iso.slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return `工作台全量备份-${stamp}.json`;
}

/** Returns category-by-category counts currently stored for this user. */
export async function getWorkbenchCounts(userId: string): Promise<BundleCounts> {
  await dbReady;
  const [
    revisionRows,
    jobRows,
    draftRows,
    finalRows,
    appRows,
    growthRows,
    discoveredRows,
    settingsRows,
    queueRows,
    directionRows,
    materialRows,
    promptPackRows,
    matchLensRows,
  ] = await Promise.all([
    db.select({ revision: careerMasterRevisions.revision, facts: careerMasterRevisions.facts }).from(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).orderBy(asc(careerMasterRevisions.revision)),
    db.select({ id: careerJobs.id }).from(careerJobs).where(eq(careerJobs.userId, userId)),
    db.select({ id: careerDrafts.id }).from(careerDrafts).where(eq(careerDrafts.userId, userId)),
    db.select({ id: careerFinals.id }).from(careerFinals).where(eq(careerFinals.userId, userId)),
    db.select({ id: careerApplications.id }).from(careerApplications).where(eq(careerApplications.userId, userId)),
    db.select({ id: careerSkillsGrowth.id }).from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)),
    db.select({ status: careerDiscoveredJobs.status }).from(careerDiscoveredJobs).where(eq(careerDiscoveredJobs.userId, userId)),
    db.select({ id: careerDiscoverySettings.id }).from(careerDiscoverySettings).where(eq(careerDiscoverySettings.userId, userId)).limit(1),
    db.select({ id: careerDeliveryQueue.id }).from(careerDeliveryQueue).where(eq(careerDeliveryQueue.userId, userId)),
    db.select({ builtin: careerTargetDirections.builtin }).from(careerTargetDirections).where(eq(careerTargetDirections.userId, userId)),
    db.select({ id: careerReferenceMaterials.id }).from(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, userId)),
    db.select({ builtin: careerPromptPacks.builtin }).from(careerPromptPacks).where(eq(careerPromptPacks.userId, userId)),
    db.select({ isBuiltin: careerMatchLenses.isBuiltin }).from(careerMatchLenses).where(eq(careerMatchLenses.userId, userId)),
  ]);

  const latestFacts = (revisionRows[revisionRows.length - 1]?.facts as Fact[] | undefined) ?? [];
  return {
    revisions: revisionRows.length,
    facts: latestFacts.length,
    jobs: jobRows.length,
    drafts: draftRows.length,
    finals: finalRows.length,
    applications: appRows.length,
    skillsGrowth: growthRows.length,
    discoveredJobs: discoveredRows.length,
    shortlistedJobs: (discoveredRows as Array<{ status: string }>).filter((d) => d.status === 'shortlisted').length,
    deliveryQueue: queueRows.length,
    targetDirections: directionRows.length,
    customDirections: (directionRows as Array<{ builtin: boolean }>).filter((d) => !d.builtin).length,
    referenceMaterials: materialRows.length,
    promptPacks: promptPackRows.length,
    customPromptPacks: (promptPackRows as Array<{ builtin: boolean }>).filter((p) => !p.builtin).length,
    matchLenses: matchLensRows.length,
    customMatchLenses: (matchLensRows as Array<{ isBuiltin: boolean }>).filter((l) => !l.isBuiltin).length,
    hasDiscoverySettings: settingsRows.length > 0,
  };
}

/** Exports the entire portable career workbench bundle (v3), excluding API keys and host paths. */
export async function exportBundle(userId: string): Promise<WorkbenchBundle> {
  await dbReady;
  const [
    revisionRows,
    jobRows,
    draftRows,
    finalRows,
    appRows,
    growthRows,
    discoveredRows,
    settingsRows,
    queueRows,
    directionRows,
    materialRows,
    promptPackRows,
    matchLensRows,
  ] = await Promise.all([
    db.select().from(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).orderBy(asc(careerMasterRevisions.revision)),
    db.select().from(careerJobs).where(eq(careerJobs.userId, userId)).orderBy(asc(careerJobs.createdAt)),
    db.select().from(careerDrafts).where(eq(careerDrafts.userId, userId)).orderBy(asc(careerDrafts.createdAt)),
    db.select().from(careerFinals).where(eq(careerFinals.userId, userId)).orderBy(asc(careerFinals.createdAt)),
    db.select().from(careerApplications).where(eq(careerApplications.userId, userId)).orderBy(asc(careerApplications.createdAt)),
    db.select().from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)).orderBy(asc(careerSkillsGrowth.createdAt)),
    db.select().from(careerDiscoveredJobs).where(eq(careerDiscoveredJobs.userId, userId)).orderBy(asc(careerDiscoveredJobs.createdAt)),
    db.select().from(careerDiscoverySettings).where(eq(careerDiscoverySettings.userId, userId)).limit(1),
    db.select().from(careerDeliveryQueue).where(eq(careerDeliveryQueue.userId, userId)).orderBy(asc(careerDeliveryQueue.createdAt)),
    db.select().from(careerTargetDirections).where(eq(careerTargetDirections.userId, userId)).orderBy(asc(careerTargetDirections.sortOrder)),
    db.select().from(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, userId)).orderBy(asc(careerReferenceMaterials.createdAt)),
    db.select().from(careerPromptPacks).where(eq(careerPromptPacks.userId, userId)).orderBy(asc(careerPromptPacks.sortOrder)),
    db.select().from(careerMatchLenses).where(eq(careerMatchLenses.userId, userId)).orderBy(asc(careerMatchLenses.sortOrder)),
  ]);

  const hasCustomDirection = (directionRows as Array<{ builtin?: boolean; confirmed?: boolean }>).some(
    (d) => !d.builtin || d.confirmed,
  );
  const hasCustomPromptPack = (promptPackRows as Array<{ builtin?: boolean }>).some((p) => !p.builtin);
  const hasCustomMatchLens = (matchLensRows as Array<{ isBuiltin?: boolean }>).some((l) => !l.isBuiltin);
  if (
    revisionRows.length === 0 &&
    jobRows.length === 0 &&
    growthRows.length === 0 &&
    discoveredRows.length === 0 &&
    materialRows.length === 0 &&
    queueRows.length === 0 &&
    settingsRows.length === 0 &&
    !hasCustomDirection &&
    !hasCustomPromptPack &&
    !hasCustomMatchLens
  ) {
    throw new TransferError('empty', '这台机器上还没有可导出的工作台数据。', { status: 409 });
  }

  const resumeIds = Array.from(
    new Set((draftRows as Array<{ resumeId?: string }>).map((d) => d.resumeId).filter((v): v is string => Boolean(v))),
  );
  const resumeRows =
    resumeIds.length > 0 ? await db.select().from(resumes).where(inArray(resumes.id, resumeIds)) : [];
  const sectionRows =
    resumeIds.length > 0
      ? await db.select().from(resumeSections).where(inArray(resumeSections.resumeId, resumeIds))
      : [];

  const settingsRow = settingsRows[0] as Record<string, unknown> | undefined;

  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    scope: {
      includes: [
        '母简历全部修订、出处与冲突选择',
        '目标岗位 JD、修订历史、需求拆分与公司资料',
        '岗位草稿、提案记录与排版配置',
        '已定稿的投递简历快照（相对文件名）',
        '投递台账与面试复盘',
        '发现岗位池（含收藏状态、匹配依据）与投递队列',
        '平台配置、黑名单规则、目标方向（含自定义）、AI 提示词库与参考素材池',
        '技能成长清单与学习成果记录',
      ],
      excludes: ['模型密钥与设置', '本机绝对磁盘路径'],
    },
    revisions: (revisionRows as Array<Record<string, unknown>>).map((row) => ({
      revision: Number(row.revision),
      note: text(row.note),
      createdAt: isoDate(row.createdAt),
      facts: Array.isArray(row.facts) ? (row.facts as Fact[]) : [],
      conflicts: Array.isArray(row.conflicts) ? (row.conflicts as Conflict[]) : [],
    })),
    jobs: (jobRows as Array<Record<string, unknown>>).map((j) => ({
      id: String(j.id),
      company: text(j.company),
      title: text(j.title),
      jd: text(j.jd),
      link: text(j.link),
      requirements: Array.isArray(j.requirements) ? j.requirements : [],
      jdRevisions: Array.isArray(j.jdRevisions) ? j.jdRevisions : [],
      research: isRecord(j.research) ? j.research : {},
      createdAt: isoDate(j.createdAt),
      updatedAt: isoDate(j.updatedAt),
    })),
    resumes: (resumeRows as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      title: text(r.title) || '岗位简历',
      template: text(r.template) || 'classic',
      themeConfig: isRecord(r.themeConfig) ? r.themeConfig : {},
      language: text(r.language) || 'zh',
      createdAt: isoDate(r.createdAt),
      updatedAt: isoDate(r.updatedAt),
    })),
    resumeSections: (sectionRows as Array<Record<string, unknown>>).map((s) => ({
      id: String(s.id),
      resumeId: String(s.resumeId),
      type: text(s.type),
      title: text(s.title),
      sortOrder: Number(s.sortOrder ?? 0),
      visible: s.visible !== false,
      content: isRecord(s.content) ? s.content : {},
      createdAt: isoDate(s.createdAt),
      updatedAt: isoDate(s.updatedAt),
    })),
    drafts: (draftRows as Array<Record<string, unknown>>).map((d) => ({
      id: String(d.id),
      jobId: String(d.jobId),
      resumeId: String(d.resumeId),
      version: Number(d.version ?? 1),
      masterRevision: Number(d.masterRevision ?? 1),
      pages: Number(d.pages ?? 1),
      mode: d.mode === 'model' ? 'model' : 'local',
      template: text(d.template) || 'classic',
      provisional: Boolean(d.provisional),
      facts: Array.isArray(d.facts) ? d.facts : [],
      picks: Array.isArray(d.picks) ? d.picks : [],
      overrides: isRecord(d.overrides) ? d.overrides : {},
      evidence: Array.isArray(d.evidence) ? d.evidence : [],
      gaps: Array.isArray(d.gaps) ? d.gaps : [],
      revision: Number(d.revision ?? 1),
      snapshot: isRecord(d.snapshot) ? d.snapshot : {},
      pageCount: Number(d.pageCount ?? 0),
      createdAt: isoDate(d.createdAt),
      updatedAt: isoDate(d.updatedAt),
    })),
    finals: (finalRows as Array<Record<string, unknown>>).map((f) => ({
      id: String(f.id),
      draftId: String(f.draftId),
      jobId: String(f.jobId),
      version: Number(f.version ?? 1),
      fingerprint: text(f.fingerprint),
      company: text(f.company),
      title: text(f.title),
      jd: text(f.jd),
      content: isRecord(f.content) ? f.content : {},
      sources: Array.isArray(f.sources) ? f.sources : [],
      docxFile: text(f.docxPath) ? basename(text(f.docxPath)) : '',
      pdfFile: text(f.pdfPath) ? basename(text(f.pdfPath)) : '',
      pageCount: Number(f.pageCount ?? 0),
      createdAt: isoDate(f.createdAt),
    })),
    applications: (appRows as Array<Record<string, unknown>>).map((a) => ({
      id: String(a.id),
      jobId: String(a.jobId),
      finalId: typeof a.finalId === 'string' && a.finalId ? a.finalId : null,
      status: text(a.status) || 'pending',
      appliedAt: a.appliedAt ? isoDate(a.appliedAt) : null,
      notes: text(a.notes),
      debrief: isRecord(a.debrief) ? a.debrief : {},
      createdAt: isoDate(a.createdAt),
      updatedAt: isoDate(a.updatedAt),
    })),
    skillsGrowth: (growthRows as Array<Record<string, unknown>>).map((g) => ({
      id: String(g.id),
      skillName: text(g.skillName),
      sourceType: (text(g.sourceType) as WorkbenchBundle['skillsGrowth'][number]['sourceType']) || 'jd_gap',
      targetJobIds: Array.isArray(g.targetJobIds) ? g.targetJobIds.map(String) : [],
      status: (text(g.status) as WorkbenchBundle['skillsGrowth'][number]['status']) || 'recommended',
      learningPlan: text(g.learningPlan),
      evidenceFactIds: Array.isArray(g.evidenceFactIds) ? g.evidenceFactIds.map(String) : [],
      notes: text(g.notes),
      createdAt: isoDate(g.createdAt),
      updatedAt: isoDate(g.updatedAt),
    })),
    discoveredJobs: (discoveredRows as Array<Record<string, unknown>>).map((dj) => ({
      id: String(dj.id),
      platform: text(dj.platform) || 'boss',
      externalId: text(dj.externalId),
      company: text(dj.company),
      title: text(dj.title),
      salary: text(dj.salary),
      city: text(dj.city),
      experience: text(dj.experience),
      education: text(dj.education),
      hrName: text(dj.hrName),
      hrActive: text(dj.hrActive),
      headhunter: Boolean(dj.headhunter),
      publishTime: text(dj.publishTime),
      url: text(dj.url),
      jd: text(dj.jd),
      requirements: Array.isArray(dj.requirements) ? dj.requirements : [],
      matchScore: Number(dj.matchScore ?? 0),
      fitLevel: text(dj.fitLevel) || 'unknown',
      missingSkills: Array.isArray(dj.missingSkills) ? dj.missingSkills : [],
      highlights: Array.isArray(dj.highlights) ? dj.highlights : [],
      matchBreakdown: Array.isArray(dj.matchBreakdown) ? dj.matchBreakdown : [],
      scoredMasterRevision: Number(dj.scoredMasterRevision ?? 0),
      greetingDraft: text(dj.greetingDraft),
      status: text(dj.status) || 'new',
      filterReasons: Array.isArray(dj.filterReasons) ? dj.filterReasons : [],
      linkedJobId: typeof dj.linkedJobId === 'string' && dj.linkedJobId ? dj.linkedJobId : null,
      sourceMeta: isRecord(dj.sourceMeta) ? dj.sourceMeta : {},
      createdAt: isoDate(dj.createdAt),
      updatedAt: isoDate(dj.updatedAt),
    })),
    discoverySettings: settingsRow
      ? {
          platforms: Array.isArray(settingsRow.platforms) ? settingsRow.platforms : [],
          companyBlacklist: Array.isArray(settingsRow.companyBlacklist) ? settingsRow.companyBlacklist : [],
          keywordBlacklist: Array.isArray(settingsRow.keywordBlacklist) ? settingsRow.keywordBlacklist : [],
          excludeHeadhunter: Boolean(settingsRow.excludeHeadhunter),
          excludeInactiveHr: Boolean(settingsRow.excludeInactiveHr),
          interviewMode:
            settingsRow.interviewMode === 'online' || settingsRow.interviewMode === 'onsite'
              ? settingsRow.interviewMode
              : 'any',
          minSalaryK: Number(settingsRow.minSalaryK ?? 0),
          customGreetingPrompt: text(settingsRow.customGreetingPrompt),
          careerProfile: isRecord(settingsRow.careerProfile) ? settingsRow.careerProfile : {},
          updatedAt: isoDate(settingsRow.updatedAt),
        }
      : null,
    deliveryQueue: (queueRows as Array<Record<string, unknown>>).map((q) => ({
      id: String(q.id),
      discoveredJobId: String(q.discoveredJobId),
      jobId: typeof q.jobId === 'string' && q.jobId ? q.jobId : null,
      finalId: typeof q.finalId === 'string' && q.finalId ? q.finalId : null,
      platform: text(q.platform) || 'boss',
      company: text(q.company),
      title: text(q.title),
      url: text(q.url),
      greeting: text(q.greeting),
      mode: q.mode === 'semi_auto' || q.mode === 'auto' ? q.mode : 'dry_run',
      status: text(q.status) || 'queued',
      resultMessage: text(q.resultMessage),
      faultCode: text(q.faultCode),
      attempts: Number(q.attempts ?? 0),
      sentAt: q.sentAt ? isoDate(q.sentAt) : null,
      createdAt: isoDate(q.createdAt),
      updatedAt: isoDate(q.updatedAt),
    })),
    targetDirections: (directionRows as Array<Record<string, unknown>>).map((td) => ({
      id: String(td.id),
      key: text(td.key),
      name: text(td.name),
      builtin: Boolean(td.builtin),
      enabled: td.enabled !== false,
      confirmed: Boolean(td.confirmed),
      focusKeywords: Array.isArray(td.focusKeywords) ? td.focusKeywords : [],
      prioritySkills: Array.isArray(td.prioritySkills) ? td.prioritySkills : [],
      pitchHint: text(td.pitchHint),
      sortOrder: Number(td.sortOrder ?? 0),
      createdAt: isoDate(td.createdAt),
      updatedAt: isoDate(td.updatedAt),
    })),
    referenceMaterials: (materialRows as Array<Record<string, unknown>>).map((m) => ({
      id: String(m.id),
      externalId: text(m.externalId),
      sourceGroup: text(m.sourceGroup),
      category: text(m.category),
      title: text(m.title),
      summary: text(m.summary),
      org: text(m.org),
      materialDate: text(m.materialDate),
      pmTracks: Array.isArray(m.pmTracks) ? m.pmTracks : [],
      domains: Array.isArray(m.domains) ? m.domains : [],
      valueScore: Number(m.valueScore ?? 50),
      relPath: text(m.relPath),
      contentSnippet: text(m.contentSnippet),
      status: (text(m.status) as WorkbenchBundle['referenceMaterials'][number]['status']) || 'pool',
      learningNotes: text(m.learningNotes),
      positioning:
        (text(m.positioning) as WorkbenchBundle['referenceMaterials'][number]['positioning']) || 'unassigned',
      linkedSkillId: typeof m.linkedSkillId === 'string' && m.linkedSkillId ? m.linkedSkillId : null,
      linkedFactId: text(m.linkedFactId),
      linkedGroups: Array.isArray(m.linkedGroups) ? m.linkedGroups.map(String) : [],
      linkedFactIds: Array.isArray(m.linkedFactIds) ? m.linkedFactIds.map(String) : [],
      createdAt: isoDate(m.createdAt),
      updatedAt: isoDate(m.updatedAt),
    })),
    promptPacks: (promptPackRows as Array<Record<string, unknown>>).map((p) => ({
      id: String(p.id),
      key: text(p.key),
      name: text(p.name),
      description: text(p.description),
      builtin: Boolean(p.builtin),
      directionKey: text(p.directionKey),
      stages: isRecord(p.stages) ? p.stages : {},
      writingGuard: isRecord(p.writingGuard) ? p.writingGuard : {},
      options: isRecord(p.options) ? p.options : {},
      isDefault: Boolean(p.isDefault),
      sortOrder: Number(p.sortOrder ?? 0),
      createdAt: isoDate(p.createdAt),
      updatedAt: isoDate(p.updatedAt),
    })),
    matchLenses: (matchLensRows as Array<Record<string, unknown>>).map((l) => ({
      id: String(l.id),
      name: text(l.name),
      description: text(l.description),
      isBuiltin: Boolean(l.isBuiltin),
      isDefault: Boolean(l.isDefault),
      weights: isRecord(l.weights) ? l.weights : {},
      directionBoost: Array.isArray(l.directionBoost) ? l.directionBoost.map(String) : [],
      preferenceOverrides: isRecord(l.preferenceOverrides) ? l.preferenceOverrides : {},
      sortOrder: Number(l.sortOrder ?? 0),
      createdAt: isoDate(l.createdAt),
      updatedAt: isoDate(l.updatedAt),
    })),
  };
}

/** Validates either a legacy v1 master backup or a v2/v3 portable workbench bundle. */
export function readBundle(payload: unknown): ParsedBackup {
  if (isRecord(payload) && payload.format === EXCHANGE_FORMAT) {
    return { kind: 'master', exchange: readExchange(payload) };
  }
  const problems: string[] = [];
  const fail = () => {
    const detail = problems.length ? ` ${problems.slice(0, 5).join('；')}` : '';
    throw new TransferError('invalid', `这个文件不是有效的工作台备份。${detail}`, { problems, status: 400 });
  };
  if (!isRecord(payload)) fail();
  const root = payload as Record<string, unknown>;
  if (root.format !== BUNDLE_FORMAT) {
    problems.push(`备份格式不受支持（format 应为 ${BUNDLE_FORMAT} 或 ${EXCHANGE_FORMAT}）`);
  }
  const version = Number(root.version);
  if (!Number.isInteger(version) || version < 1) {
    problems.push('缺少备份版本号');
  } else if (version > BUNDLE_VERSION) {
    problems.push(`该备份来自更新的版本（v${version}），当前仅支持到 v${BUNDLE_VERSION}`);
  }
  for (const key of [
    'revisions',
    'jobs',
    'resumes',
    'resumeSections',
    'drafts',
    'finals',
    'applications',
    'skillsGrowth',
    'discoveredJobs',
    'deliveryQueue',
    'targetDirections',
    'referenceMaterials',
    'promptPacks',
    'matchLenses',
  ] as const) {
    if (root[key] !== undefined && !Array.isArray(root[key])) {
      problems.push(`备份字段 ${key} 格式损坏`);
    }
  }
  if (root.discoverySettings !== undefined && root.discoverySettings !== null && !isRecord(root.discoverySettings)) {
    problems.push('备份字段 discoverySettings 格式损坏');
  }
  if (problems.length > 0) fail();

  const rawRevisions = Array.isArray(root.revisions) ? root.revisions : [];
  let revisions: ExchangeRevision[] = [];
  if (rawRevisions.length > 0) {
    const validated = readExchange({
      format: EXCHANGE_FORMAT,
      version: EXCHANGE_VERSION,
      exportedAt: root.exportedAt,
      scope: root.scope,
      revisions: rawRevisions,
    });
    revisions = validated.revisions;
  }

  return {
    kind: 'bundle',
    bundle: {
      format: BUNDLE_FORMAT,
      version,
      exportedAt: isoDate(root.exportedAt),
      scope: isRecord(root.scope)
        ? {
            includes: Array.isArray(root.scope.includes) ? root.scope.includes.map(String) : [],
            excludes: Array.isArray(root.scope.excludes) ? root.scope.excludes.map(String) : [],
          }
        : { includes: [], excludes: [] },
      revisions,
      jobs: (Array.isArray(root.jobs) ? root.jobs : []) as WorkbenchBundle['jobs'],
      resumes: (Array.isArray(root.resumes) ? root.resumes : []) as WorkbenchBundle['resumes'],
      resumeSections: (Array.isArray(root.resumeSections) ? root.resumeSections : []) as WorkbenchBundle['resumeSections'],
      drafts: (Array.isArray(root.drafts) ? root.drafts : []) as WorkbenchBundle['drafts'],
      finals: (Array.isArray(root.finals) ? root.finals : []) as WorkbenchBundle['finals'],
      applications: (Array.isArray(root.applications) ? root.applications : []) as WorkbenchBundle['applications'],
      skillsGrowth: (Array.isArray(root.skillsGrowth) ? root.skillsGrowth : []) as WorkbenchBundle['skillsGrowth'],
      discoveredJobs: (Array.isArray(root.discoveredJobs) ? root.discoveredJobs : []) as WorkbenchBundle['discoveredJobs'],
      discoverySettings: isRecord(root.discoverySettings)
        ? (root.discoverySettings as WorkbenchBundle['discoverySettings'])
        : null,
      deliveryQueue: (Array.isArray(root.deliveryQueue) ? root.deliveryQueue : []) as WorkbenchBundle['deliveryQueue'],
      targetDirections: (Array.isArray(root.targetDirections) ? root.targetDirections : []) as WorkbenchBundle['targetDirections'],
      referenceMaterials: (Array.isArray(root.referenceMaterials) ? root.referenceMaterials : []) as WorkbenchBundle['referenceMaterials'],
      promptPacks: (Array.isArray(root.promptPacks) ? root.promptPacks : []) as WorkbenchBundle['promptPacks'],
      matchLenses: (Array.isArray(root.matchLenses) ? root.matchLenses : []) as WorkbenchBundle['matchLenses'],
    },
  };
}

export async function restoreBundle(
  userId: string,
  payload: unknown,
  options: { scope?: 'master' | 'all'; replace?: boolean } = {},
) {
  await dbReady;
  const parsed = readBundle(payload);
  const zeroBundleCounts = {
    jobs: 0,
    drafts: 0,
    finals: 0,
    applications: 0,
    skillsGrowth: 0,
    discoveredJobs: 0,
    shortlistedJobs: 0,
    deliveryQueue: 0,
    targetDirections: 0,
    customDirections: 0,
    referenceMaterials: 0,
    promptPacks: 0,
    customPromptPacks: 0,
    matchLenses: 0,
    customMatchLenses: 0,
    hasDiscoverySettings: false,
  };

  if (parsed.kind === 'master') {
    const res = await restoreMaster(userId, payload, { replace: options.replace });
    try {
      const { rescoreDiscoveredJobs } = await import('./discovery');
      await rescoreDiscoveredJobs(userId);
    } catch {
      // ignore if discovery table untouched
    }
    return { ...res, scope: 'master' as const, ...zeroBundleCounts };
  }

  const bundle = parsed.bundle;
  const targetScope = options.scope ?? 'all';
  if (targetScope === 'master') {
    if (bundle.revisions.length === 0) {
      throw new TransferError('invalid', '该备份中不包含母简历修订记录。', { status: 400 });
    }
    const synthetic = {
      format: EXCHANGE_FORMAT,
      version: EXCHANGE_VERSION,
      exportedAt: bundle.exportedAt,
      scope: bundle.scope,
      revisions: bundle.revisions,
    };
    const res = await restoreMaster(userId, synthetic, { replace: options.replace });
    try {
      const { rescoreDiscoveredJobs } = await import('./discovery');
      await rescoreDiscoveredJobs(userId);
    } catch {
      // ignore if discovery table untouched
    }
    return { ...res, scope: 'master' as const, ...zeroBundleCounts };
  }

  const [
    existingRevs,
    existingJobs,
    existingDrafts,
    existingApps,
    existingGrowth,
    existingDiscovered,
    existingQueue,
    existingMaterials,
    existingSettings,
    existingDirections,
    existingPromptPacks,
    existingMatchLenses,
  ] = await Promise.all([
    db.select({ revision: careerMasterRevisions.revision, facts: careerMasterRevisions.facts }).from(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).orderBy(asc(careerMasterRevisions.revision)),
    db.select({ id: careerJobs.id }).from(careerJobs).where(eq(careerJobs.userId, userId)),
    db.select({ resumeId: careerDrafts.resumeId }).from(careerDrafts).where(eq(careerDrafts.userId, userId)),
    db.select({ id: careerApplications.id }).from(careerApplications).where(eq(careerApplications.userId, userId)),
    db.select({ id: careerSkillsGrowth.id }).from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)),
    db.select({ id: careerDiscoveredJobs.id }).from(careerDiscoveredJobs).where(eq(careerDiscoveredJobs.userId, userId)),
    db.select({ id: careerDeliveryQueue.id }).from(careerDeliveryQueue).where(eq(careerDeliveryQueue.userId, userId)),
    db.select({ id: careerReferenceMaterials.id }).from(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, userId)),
    db.select({ id: careerDiscoverySettings.id }).from(careerDiscoverySettings).where(eq(careerDiscoverySettings.userId, userId)).limit(1),
    db.select({ builtin: careerTargetDirections.builtin, confirmed: careerTargetDirections.confirmed }).from(careerTargetDirections).where(eq(careerTargetDirections.userId, userId)),
    db.select({ builtin: careerPromptPacks.builtin }).from(careerPromptPacks).where(eq(careerPromptPacks.userId, userId)),
    db.select({ isBuiltin: careerMatchLenses.isBuiltin }).from(careerMatchLenses).where(eq(careerMatchLenses.userId, userId)),
  ]);

  const hasCustomOrConfirmedDir = (existingDirections as Array<{ builtin?: boolean; confirmed?: boolean }>).some(
    (d) => !d.builtin || d.confirmed,
  );
  const hasCustomPack = (existingPromptPacks as Array<{ builtin?: boolean }>).some((p) => !p.builtin);
  const hasCustomLens = (existingMatchLenses as Array<{ isBuiltin?: boolean }>).some((l) => !l.isBuiltin);
  const hasExisting =
    existingRevs.length > 0 ||
    existingJobs.length > 0 ||
    existingApps.length > 0 ||
    existingGrowth.length > 0 ||
    existingDiscovered.length > 0 ||
    existingQueue.length > 0 ||
    existingMaterials.length > 0 ||
    existingSettings.length > 0 ||
    hasCustomOrConfirmedDir ||
    hasCustomPack ||
    hasCustomLens;

  if (hasExisting && options.replace !== true) {
    const latestFacts = (existingRevs[existingRevs.length - 1]?.facts as Fact[]) ?? [];
    throw new TransferError(
      'non-empty',
      `这台机器上已有工作台数据（${existingRevs.length} 次母简历修订、${existingJobs.length} 个岗位、${existingDiscovered.length} 条发现岗位、${existingApps.length} 条投递、${existingMaterials.length} 条参考素材）。`,
      {
        status: 409,
        existing: {
          revisions: existingRevs.length,
          facts: latestFacts.length,
          visible: latestFacts.filter((fact) => !fact.archived).length,
          confirmed: latestFacts.filter((fact) => fact.confirmed && !fact.archived).length,
          conflicts: 0,
          resolved: 0,
          archived: latestFacts.filter((fact) => fact.archived).length,
        },
      },
    );
  }

  const linkedResumeIds = Array.from(
    new Set((existingDrafts as Array<{ resumeId?: string }>).map((d) => d.resumeId).filter((v): v is string => Boolean(v))),
  );

  type WriteHandle = { insert: typeof db.insert; delete: typeof db.delete };
  db.transaction((tx: WriteHandle) => {
    tx.delete(careerDeliveryQueue).where(eq(careerDeliveryQueue.userId, userId)).run();
    tx.delete(careerApplications).where(eq(careerApplications.userId, userId)).run();
    tx.delete(careerReferenceMaterials).where(eq(careerReferenceMaterials.userId, userId)).run();
    tx.delete(careerDiscoveredJobs).where(eq(careerDiscoveredJobs.userId, userId)).run();
    tx.delete(careerDiscoverySettings).where(eq(careerDiscoverySettings.userId, userId)).run();
    tx.delete(careerPromptPacks).where(eq(careerPromptPacks.userId, userId)).run();
    tx.delete(careerMatchLenses).where(eq(careerMatchLenses.userId, userId)).run();
    tx.delete(careerTargetDirections).where(eq(careerTargetDirections.userId, userId)).run();
    tx.delete(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)).run();
    tx.delete(careerFinals).where(eq(careerFinals.userId, userId)).run();
    tx.delete(careerDrafts).where(eq(careerDrafts.userId, userId)).run();
    tx.delete(careerJobs).where(eq(careerJobs.userId, userId)).run();
    tx.delete(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).run();
    if (linkedResumeIds.length > 0) {
      tx.delete(resumes).where(inArray(resumes.id, linkedResumeIds)).run();
    }

    for (const revision of bundle.revisions) {
      tx.insert(careerMasterRevisions)
        .values({
          id: crypto.randomUUID(),
          userId,
          revision: revision.revision,
          facts: revision.facts,
          conflicts: revision.conflicts,
          note: revision.note,
          createdAt: new Date(revision.createdAt),
        })
        .run();
    }

    const jobIdMap = new Map<string, string>();
    for (const job of bundle.jobs) {
      const nextId = crypto.randomUUID();
      jobIdMap.set(job.id, nextId);
      tx.insert(careerJobs)
        .values({
          id: nextId,
          userId,
          company: job.company,
          title: job.title,
          jd: job.jd,
          link: job.link,
          requirements: job.requirements,
          jdRevisions: Array.isArray(job.jdRevisions) ? job.jdRevisions : [],
          research: job.research,
          createdAt: new Date(job.createdAt),
          updatedAt: new Date(job.updatedAt),
        })
        .run();
    }

    const resumeIdMap = new Map<string, string>();
    for (const r of bundle.resumes) {
      const nextId = crypto.randomUUID();
      resumeIdMap.set(r.id, nextId);
      tx.insert(resumes)
        .values({
          id: nextId,
          userId,
          title: r.title,
          template: r.template,
          themeConfig: r.themeConfig as never,
          language: r.language,
          createdAt: new Date(r.createdAt),
          updatedAt: new Date(r.updatedAt),
        })
        .run();
    }

    for (const s of bundle.resumeSections) {
      const mappedResumeId = resumeIdMap.get(s.resumeId);
      if (!mappedResumeId) continue;
      tx.insert(resumeSections)
        .values({
          id: crypto.randomUUID(),
          resumeId: mappedResumeId,
          type: s.type,
          title: s.title,
          sortOrder: s.sortOrder,
          visible: s.visible,
          content: s.content as never,
          createdAt: new Date(s.createdAt),
          updatedAt: new Date(s.updatedAt),
        })
        .run();
    }

    const draftIdMap = new Map<string, string>();
    for (const d of bundle.drafts) {
      const mappedJobId = jobIdMap.get(d.jobId);
      let mappedResumeId = resumeIdMap.get(d.resumeId);
      if (!mappedJobId) continue;
      if (!mappedResumeId) {
        mappedResumeId = crypto.randomUUID();
        resumeIdMap.set(d.resumeId, mappedResumeId);
        tx.insert(resumes)
          .values({
            id: mappedResumeId,
            userId,
            title: '恢复的岗位简历',
            template: d.template || 'classic',
          })
          .run();
      }
      const nextDraftId = crypto.randomUUID();
      draftIdMap.set(d.id, nextDraftId);
      tx.insert(careerDrafts)
        .values({
          id: nextDraftId,
          userId,
          jobId: mappedJobId,
          resumeId: mappedResumeId,
          version: d.version,
          masterRevision: d.masterRevision,
          pages: d.pages,
          mode: d.mode,
          template: d.template,
          provisional: d.provisional,
          facts: d.facts,
          picks: d.picks,
          overrides: d.overrides,
          evidence: d.evidence,
          gaps: d.gaps,
          revision: d.revision,
          snapshot: d.snapshot,
          pageCount: d.pageCount,
          createdAt: new Date(d.createdAt),
          updatedAt: new Date(d.updatedAt),
        })
        .run();
    }

    const finalIdMap = new Map<string, string>();
    for (const f of bundle.finals) {
      const mappedDraftId = draftIdMap.get(f.draftId);
      const mappedJobId = jobIdMap.get(f.jobId);
      if (!mappedDraftId || !mappedJobId) continue;
      const nextFinalId = crypto.randomUUID();
      finalIdMap.set(f.id, nextFinalId);
      tx.insert(careerFinals)
        .values({
          id: nextFinalId,
          userId,
          draftId: mappedDraftId,
          jobId: mappedJobId,
          version: f.version,
          fingerprint: f.fingerprint,
          company: f.company,
          title: f.title,
          jd: f.jd,
          content: f.content,
          sources: f.sources,
          docxPath: f.docxFile ? basename(f.docxFile) : '',
          pdfPath: f.pdfFile ? basename(f.pdfFile) : '',
          pageCount: f.pageCount,
          createdAt: new Date(f.createdAt),
        })
        .run();
    }

    for (const a of bundle.applications) {
      const mappedJobId = jobIdMap.get(a.jobId);
      if (!mappedJobId) continue;
      tx.insert(careerApplications)
        .values({
          id: crypto.randomUUID(),
          userId,
          jobId: mappedJobId,
          finalId: a.finalId ? finalIdMap.get(a.finalId) ?? null : null,
          status: a.status as typeof careerApplications.$inferInsert['status'],
          appliedAt: a.appliedAt ? new Date(a.appliedAt) : null,
          notes: a.notes,
          debrief: a.debrief,
          createdAt: new Date(a.createdAt),
          updatedAt: new Date(a.updatedAt),
        })
        .run();
    }

    const skillIdMap = new Map<string, string>();
    for (const g of bundle.skillsGrowth) {
      const nextSkillId = crypto.randomUUID();
      skillIdMap.set(g.id, nextSkillId);
      tx.insert(careerSkillsGrowth)
        .values({
          id: nextSkillId,
          userId,
          skillName: g.skillName,
          sourceType: g.sourceType,
          targetJobIds: g.targetJobIds.map((id) => jobIdMap.get(id) ?? id),
          status: g.status,
          learningPlan: g.learningPlan,
          evidenceFactIds: g.evidenceFactIds,
          notes: g.notes,
          createdAt: new Date(g.createdAt),
          updatedAt: new Date(g.updatedAt),
        })
        .run();
    }

    const discoveredIdMap = new Map<string, string>();
    for (const dj of bundle.discoveredJobs) {
      const nextDiscoveredId = crypto.randomUUID();
      discoveredIdMap.set(dj.id, nextDiscoveredId);
      tx.insert(careerDiscoveredJobs)
        .values({
          id: nextDiscoveredId,
          userId,
          platform: dj.platform || 'boss',
          externalId: dj.externalId || '',
          company: dj.company,
          title: dj.title,
          salary: dj.salary || '',
          city: dj.city || '',
          experience: dj.experience || '',
          education: dj.education || '',
          hrName: dj.hrName || '',
          hrActive: dj.hrActive || '',
          headhunter: Boolean(dj.headhunter),
          publishTime: dj.publishTime || '',
          url: dj.url || '',
          jd: dj.jd || '',
          requirements: Array.isArray(dj.requirements) ? dj.requirements : [],
          matchScore: Number(dj.matchScore ?? 0),
          fitLevel: (dj.fitLevel || 'unknown') as typeof careerDiscoveredJobs.$inferInsert['fitLevel'],
          missingSkills: Array.isArray(dj.missingSkills) ? dj.missingSkills : [],
          highlights: Array.isArray(dj.highlights) ? dj.highlights : [],
          matchBreakdown: Array.isArray(dj.matchBreakdown) ? dj.matchBreakdown : [],
          scoredMasterRevision: Number(dj.scoredMasterRevision ?? 0),
          greetingDraft: dj.greetingDraft || '',
          status: (dj.status || 'new') as typeof careerDiscoveredJobs.$inferInsert['status'],
          filterReasons: Array.isArray(dj.filterReasons) ? dj.filterReasons : [],
          linkedJobId: dj.linkedJobId ? jobIdMap.get(dj.linkedJobId) ?? null : null,
          sourceMeta: isRecord(dj.sourceMeta) ? dj.sourceMeta : {},
          createdAt: new Date(dj.createdAt),
          updatedAt: new Date(dj.updatedAt),
        })
        .run();
    }

    if (bundle.discoverySettings) {
      const ds = bundle.discoverySettings;
      tx.insert(careerDiscoverySettings)
        .values({
          id: crypto.randomUUID(),
          userId,
          platforms: Array.isArray(ds.platforms) ? ds.platforms : [],
          companyBlacklist: Array.isArray(ds.companyBlacklist) ? ds.companyBlacklist : [],
          keywordBlacklist: Array.isArray(ds.keywordBlacklist) ? ds.keywordBlacklist : [],
          excludeHeadhunter: Boolean(ds.excludeHeadhunter),
          excludeInactiveHr: Boolean(ds.excludeInactiveHr),
          interviewMode: ds.interviewMode || 'any',
          minSalaryK: Number(ds.minSalaryK ?? 0),
          customGreetingPrompt: ds.customGreetingPrompt || '',
          careerProfile: isRecord(ds.careerProfile) ? ds.careerProfile : {},
          updatedAt: new Date(ds.updatedAt),
        })
        .run();
    }

    for (const q of bundle.deliveryQueue) {
      const mappedDiscoveredId = discoveredIdMap.get(q.discoveredJobId);
      if (!mappedDiscoveredId) continue;
      tx.insert(careerDeliveryQueue)
        .values({
          id: crypto.randomUUID(),
          userId,
          discoveredJobId: mappedDiscoveredId,
          jobId: q.jobId ? jobIdMap.get(q.jobId) ?? null : null,
          finalId: q.finalId ? finalIdMap.get(q.finalId) ?? null : null,
          platform: q.platform || 'boss',
          company: q.company,
          title: q.title,
          url: q.url || '',
          greeting: q.greeting || '',
          mode: q.mode || 'dry_run',
          status: (q.status || 'queued') as typeof careerDeliveryQueue.$inferInsert['status'],
          resultMessage: q.resultMessage || '',
          faultCode: q.faultCode || '',
          attempts: Number(q.attempts ?? 0),
          sentAt: q.sentAt ? new Date(q.sentAt) : null,
          createdAt: new Date(q.createdAt),
          updatedAt: new Date(q.updatedAt),
        })
        .run();
    }

    for (const td of bundle.targetDirections) {
      tx.insert(careerTargetDirections)
        .values({
          id: crypto.randomUUID(),
          userId,
          key: td.key,
          name: td.name,
          builtin: Boolean(td.builtin),
          enabled: td.enabled !== false,
          confirmed: Boolean(td.confirmed),
          focusKeywords: Array.isArray(td.focusKeywords) ? td.focusKeywords : [],
          prioritySkills: Array.isArray(td.prioritySkills) ? td.prioritySkills : [],
          pitchHint: td.pitchHint || '',
          sortOrder: Number(td.sortOrder ?? 0),
          createdAt: new Date(td.createdAt),
          updatedAt: new Date(td.updatedAt),
        })
        .run();
    }

    for (const m of bundle.referenceMaterials) {
      tx.insert(careerReferenceMaterials)
        .values({
          id: crypto.randomUUID(),
          userId,
          externalId: m.externalId || '',
          sourceGroup: m.sourceGroup || '',
          category: m.category || '',
          title: m.title,
          summary: m.summary || '',
          org: m.org || '',
          materialDate: m.materialDate || '',
          pmTracks: Array.isArray(m.pmTracks) ? m.pmTracks : [],
          domains: Array.isArray(m.domains) ? m.domains : [],
          valueScore: Number(m.valueScore ?? 50),
          relPath: m.relPath || '',
          contentSnippet: m.contentSnippet || '',
          status: m.status || 'pool',
          learningNotes: m.learningNotes || '',
          positioning: m.positioning || 'unassigned',
          linkedSkillId: m.linkedSkillId ? skillIdMap.get(m.linkedSkillId) ?? null : null,
          linkedFactId: m.linkedFactId || '',
          linkedGroups: Array.isArray(m.linkedGroups) ? m.linkedGroups.map(String) : [],
          linkedFactIds: Array.isArray(m.linkedFactIds) ? m.linkedFactIds.map(String) : [],
          createdAt: new Date(m.createdAt),
          updatedAt: new Date(m.updatedAt),
        })
        .run();
    }

    for (const p of bundle.promptPacks ?? []) {
      tx.insert(careerPromptPacks)
        .values({
          id: crypto.randomUUID(),
          userId,
          key: p.key || `custom_${crypto.randomUUID().slice(0, 8)}`,
          name: p.name,
          description: p.description || '',
          builtin: Boolean(p.builtin),
          directionKey: p.directionKey || '',
          stages: isRecord(p.stages) ? p.stages : {},
          writingGuard: isRecord(p.writingGuard) ? p.writingGuard : {},
          options: isRecord(p.options) ? p.options : {},
          isDefault: Boolean(p.isDefault),
          sortOrder: Number(p.sortOrder ?? 0),
          createdAt: new Date(p.createdAt),
          updatedAt: new Date(p.updatedAt),
        })
        .run();
    }

    const seenLensIds = new Set<string>();
    for (const l of bundle.matchLenses ?? []) {
      const builtinMatch =
        l.isBuiltin && typeof l.id === 'string' ? l.id.match(/:(lens_[a-z_]+)$/) : null;
      const mappedId = builtinMatch ? `${userId}:${builtinMatch[1]}` : crypto.randomUUID();
      if (seenLensIds.has(mappedId)) continue;
      seenLensIds.add(mappedId);
      tx.insert(careerMatchLenses)
        .values({
          id: mappedId,
          userId,
          name: l.name,
          description: l.description || '',
          isBuiltin: Boolean(l.isBuiltin),
          isDefault: Boolean(l.isDefault),
          weights: isRecord(l.weights) ? l.weights : {},
          directionBoost: Array.isArray(l.directionBoost) ? l.directionBoost : [],
          preferenceOverrides: isRecord(l.preferenceOverrides) ? l.preferenceOverrides : {},
          sortOrder: Number(l.sortOrder ?? 0),
          createdAt: new Date(l.createdAt),
          updatedAt: new Date(l.updatedAt),
        })
        .run();
    }
  });

  const masterCounts = countFacts(bundle.revisions);
  const summary = summarizeBundle(bundle);
  return {
    ...masterCounts,
    scope: 'all' as const,
    replaced: hasExisting,
    jobs: summary.jobs,
    drafts: summary.drafts,
    finals: summary.finals,
    applications: summary.applications,
    skillsGrowth: summary.skillsGrowth,
    discoveredJobs: summary.discoveredJobs,
    shortlistedJobs: summary.shortlistedJobs,
    deliveryQueue: summary.deliveryQueue,
    targetDirections: summary.targetDirections,
    customDirections: summary.customDirections,
    referenceMaterials: summary.referenceMaterials,
    promptPacks: summary.promptPacks ?? 0,
    customPromptPacks: summary.customPromptPacks ?? 0,
    matchLenses: summary.matchLenses ?? 0,
    customMatchLenses: summary.customMatchLenses ?? 0,
    hasDiscoverySettings: summary.hasDiscoverySettings,
  };
}
