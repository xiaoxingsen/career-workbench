import { basename } from 'node:path';
import { asc, eq, inArray } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerApplications,
  careerDrafts,
  careerFinals,
  careerJobs,
  careerMasterRevisions,
  careerSkillsGrowth,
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

// ───────────── Unified Portable Workbench Bundle (v2) ─────────────

export const BUNDLE_FORMAT = 'career-workbench/bundle';
export const BUNDLE_VERSION = 2;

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
    status: 'pending' | 'applied' | 'screening' | 'interview_1' | 'interview_2' | 'hr' | 'offer' | 'closed';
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

/** Exports the entire portable career workbench bundle (v2), excluding API keys and host paths. */
export async function exportBundle(userId: string): Promise<WorkbenchBundle> {
  await dbReady;
  const [revisionRows, jobRows, draftRows, finalRows, appRows, growthRows] = await Promise.all([
    db.select().from(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).orderBy(asc(careerMasterRevisions.revision)),
    db.select().from(careerJobs).where(eq(careerJobs.userId, userId)).orderBy(asc(careerJobs.createdAt)),
    db.select().from(careerDrafts).where(eq(careerDrafts.userId, userId)).orderBy(asc(careerDrafts.createdAt)),
    db.select().from(careerFinals).where(eq(careerFinals.userId, userId)).orderBy(asc(careerFinals.createdAt)),
    db.select().from(careerApplications).where(eq(careerApplications.userId, userId)).orderBy(asc(careerApplications.createdAt)),
    db.select().from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)).orderBy(asc(careerSkillsGrowth.createdAt)),
  ]);

  if (revisionRows.length === 0 && jobRows.length === 0 && growthRows.length === 0) {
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

  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    scope: {
      includes: [
        '母简历全部修订、出处与冲突选择',
        '目标岗位 JD、需求拆分与公司资料',
        '岗位草稿、提案记录与排版配置',
        '已定稿的投递简历快照（相对文件名）',
        '投递台账与面试复盘',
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
      status: (text(a.status) as WorkbenchBundle['applications'][number]['status']) || 'pending',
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
  };
}

/** Validates either a legacy v1 master backup or a v2 portable workbench bundle. */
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
  for (const key of ['revisions', 'jobs', 'resumes', 'resumeSections', 'drafts', 'finals', 'applications', 'skillsGrowth'] as const) {
    if (root[key] !== undefined && !Array.isArray(root[key])) {
      problems.push(`备份字段 ${key} 格式损坏`);
    }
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
      version: BUNDLE_VERSION,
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
  if (parsed.kind === 'master') {
    const res = await restoreMaster(userId, payload, { replace: options.replace });
    return { ...res, scope: 'master' as const, jobs: 0, drafts: 0, finals: 0, applications: 0, skillsGrowth: 0 };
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
    return { ...res, scope: 'master' as const, jobs: 0, drafts: 0, finals: 0, applications: 0, skillsGrowth: 0 };
  }

  const [existingRevs, existingJobs, existingDrafts, existingApps, existingGrowth] = await Promise.all([
    db.select({ revision: careerMasterRevisions.revision, facts: careerMasterRevisions.facts }).from(careerMasterRevisions).where(eq(careerMasterRevisions.userId, userId)).orderBy(asc(careerMasterRevisions.revision)),
    db.select({ id: careerJobs.id }).from(careerJobs).where(eq(careerJobs.userId, userId)),
    db.select({ resumeId: careerDrafts.resumeId }).from(careerDrafts).where(eq(careerDrafts.userId, userId)),
    db.select({ id: careerApplications.id }).from(careerApplications).where(eq(careerApplications.userId, userId)),
    db.select({ id: careerSkillsGrowth.id }).from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)),
  ]);

  const hasExisting = existingRevs.length > 0 || existingJobs.length > 0 || existingApps.length > 0 || existingGrowth.length > 0;
  if (hasExisting && options.replace !== true) {
    const latestFacts = (existingRevs[existingRevs.length - 1]?.facts as Fact[]) ?? [];
    throw new TransferError(
      'non-empty',
      `这台机器上已有工作台数据（${existingRevs.length} 次母简历修订、${existingJobs.length} 个岗位、${existingApps.length} 条投递、${existingGrowth.length} 条技能成长）。`,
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
    tx.delete(careerApplications).where(eq(careerApplications.userId, userId)).run();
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
          status: a.status,
          appliedAt: a.appliedAt ? new Date(a.appliedAt) : null,
          notes: a.notes,
          debrief: a.debrief,
          createdAt: new Date(a.createdAt),
          updatedAt: new Date(a.updatedAt),
        })
        .run();
    }

    for (const g of bundle.skillsGrowth) {
      tx.insert(careerSkillsGrowth)
        .values({
          id: crypto.randomUUID(),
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
  });

  const masterCounts = countFacts(bundle.revisions);
  return {
    ...masterCounts,
    scope: 'all' as const,
    replaced: hasExisting,
    jobs: bundle.jobs.length,
    drafts: bundle.drafts.length,
    finals: bundle.finals.length,
    applications: bundle.applications.length,
    skillsGrowth: bundle.skillsGrowth.length,
  };
}
