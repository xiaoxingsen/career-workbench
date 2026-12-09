import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { type LanguageModel } from 'ai';
import { db, dbReady } from '@/lib/db';
import { careerDiscoveredJobs, careerDrafts, careerFinals, careerJobs, careerMasterRevisions, careerReferenceMaterials } from '@/lib/db/schema-career';
import { resumes, resumeSections } from '@/lib/db/schema';
import { interviewSessions } from '@/lib/db/schema';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { interviewRepository } from '@/lib/db/repositories/interview.repository';
// The renderers below are imported lazily, inside the functions that use them.
//
// The master résumé routes import this module too, and a static import here would
// load puppeteer-core on every one of them: on 2026-11-26 a single missing
// transitive file (semver/index.js) turned plain text import, preview and master
// reads into 500s. Keeping the export path one `await import()` away means a
// broken or absent PDF engine degrades exports only — text work keeps working.
import { parseDocx } from './docx';
import { parsePptxText, parseXlsxText } from './office-extract';
import { finalizeFacts, linesFromJson, linesFromText, structureLines } from './structure';
import { adoptBaseline, canonicalize, eligibleFacts, mergeFacts, reopenDisputed } from './master';
import { splitRequirements } from './jd';
import { conceptsOf } from './lexicon';
import { tailor } from './engine';
import { buildSections, plainText, type ResumeSection } from './render';
import { researchCompany } from './research';
import { inspectRewriteRisks, suggestBatchProposals, suggestSkillFusionProposals } from './model';
import { loadSelectedMaterials } from './optimizer/context';
import { findMetricPlaceholders, REWRITE_DEPTH_PRESETS } from './optimizer/pm-rubric';
import { resolveDepthPolicyText, resolveEffectivePromptPack } from './optimizer/prompts';
import {
  createNewThreadInSession,
  deleteThreadInSession,
  normalizeAgentSessionThreads,
  renameThreadInSession,
  switchThreadInSession,
  upsertThreadInSession,
} from './optimizer/agent-threads';
import { runFastOptimize, prepareInvestigate, executeInvestigateRun } from './optimizer/runner';
import { listMaterialsLinkedToTarget, listTargetDirections, updateReferenceMaterial } from './materials';
import { canonicalSection, parseEntryMeta } from './structure';
import { parseProjectDoc, looksLikeProjectDoc } from './project-doc';
import { detectDelivery, extractNumbers, similarity, stableFactId } from './text';
import { APPROVED_NOTE, type CompanyResearch, type Conflict, type Draft, type DraftClarification, type Evidence, type Fact, type FinalRecord, type HeadingEdit, type HolisticPlanSnapshot, type JdRevision, type Job, type ManualItem, type Overrides, type Pick, type ProposalStyle, type Requirement, type ResumeAgentSession, type ResumeAgentSnapshot, type RewriteDepth, type RewriteProposal, type StretchLedgerEntry, type SynthesisScaleId } from './types';
import type { InterviewerConfig, StretchInterviewItem } from '@/types/interview';

/**
 * Everything the career pages do, in one place. Routes only parse the request
 * and check the user; the rules live here.
 *
 * One rule runs through all of it: an application that was finalised never
 * changes. A final copies the résumé content, the JD and the source references
 * at the moment of finalising, and its files are written once.
 */

const now = () => new Date();
const DEFAULT_TEMPLATE = 'classic';
/**
 * A job-targeted draft is a one-page Chinese résumé, and Word's own spacing runs
 * a page and a half for the content the PDF fits on one. `compact` asks the Word
 * export for the tight layout (smaller type, A4, theme margins) instead of the
 * upstream default. Kept in one place so a re-render of a frozen final renders
 * exactly like the draft it came from.
 */
const THEME_CONFIG = {
  // A job draft is a one-page Chinese résumé. Word's default spacing spends
  // 1.5 pages on the same text that fits one page in the PDF, so the docx side
  // gets the compact layout and the tight rhythm measured to still fit one page
  // (see docs/career/进度与执行计划.md). Both exports stay one page and carry the
  // same content.
  compact: true,
  fontSize: 'small',
  lineSpacing: 1.4,
  sectionSpacing: 14,
  margin: { top: 18, right: 18, bottom: 18, left: 18 },
};

type ResumeRow = NonNullable<Awaited<ReturnType<typeof resumeRepository.findById>>>;

/** Where exported applications live: next to the database, i.e. inside the app's own data directory. */
export function exportsDir(): string {
  const dir = join(dirname(process.env.SQLITE_PATH || './data/jade.db'), 'career-exports');
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ───────────── reading a source file ─────────────

export interface ImportInput {
  name: string;
  bytes?: Buffer;
  modifiedAt?: string;
  /** Plain text the user pasted, instead of a file. */
  text?: string;
  /** A JadeAI résumé export, instead of a file. */
  json?: { title?: string; sections: { type?: string; title?: string; content?: Record<string, unknown> }[] };
  /** Pre-structured paragraphs adjusted by the user in import preview. */
  facts?: Fact[];
  /** The user looked at the preview and accepts the undisputed paragraphs as their own wording. */
  adopt?: boolean;
  /** With `adopt`: disputed titles, dates and contact fields take the newest file's wording, marked provisional. */
  provisionalLatest?: boolean;
  /**
   * What the file is. A résumé is read as career history; a project document
   * (`project`) only contributes its authorised sections, and nothing in it is
   * ever confirmed on import.
   */
  context?: 'resume' | 'project';
  /** With `context: 'project'`, the sections the user authorised. Defaults to 功能清单 + 验证状态. */
  contextSections?: string[];
}

export interface ImportPreview {
  facts: Fact[];
  warnings: string[];
}

/** Normalises user-adjusted preview facts so ids, delivery state, numbers, and headers stay consistent. */
function normalizePreviewFacts(rawFacts: Fact[], fallbackFile: string): Fact[] {
  const out: Fact[] = [];
  for (const item of rawFacts) {
    if (!item || typeof item.text !== 'string') continue;
    const text = item.text.trim();
    if (!text) continue;
    const kind: Fact['kind'] = item.kind === 'field' || item.kind === 'header' ? item.kind : 'bullet';
    const section = canonicalSection(typeof item.section === 'string' && item.section.trim() ? item.section.trim() : '补充说明');
    const group = typeof item.group === 'string' && item.group.trim() ? item.group.trim() : kind === 'header' ? text : section;
    const block = typeof item.block === 'string' && item.block.trim() ? item.block.trim() : group;
    const sources =
      Array.isArray(item.sources) && item.sources.length > 0
        ? item.sources
            .filter((s) => s && typeof s.file === 'string' && typeof s.location === 'string')
            .map((s) => ({ file: s.file, location: s.location, ...(s.modifiedAt ? { modifiedAt: s.modifiedAt } : {}) }))
        : [{ file: fallbackFile, location: '导入预览调整' }];
    const entry = kind === 'header' ? (parseEntryMeta(text) ?? undefined) : undefined;
    out.push({
      id: stableFactId(section, '', kind, text),
      section,
      group,
      block,
      kind,
      text,
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [],
      confirmed: false,
      delivery: kind === 'bullet' ? detectDelivery(text) : 'unknown',
      numbers: kind === 'bullet' ? extractNumbers(text) : [],
      sources: sources.length > 0 ? sources : [{ file: fallbackFile, location: '导入预览调整' }],
      ...(entry ? { entry } : {}),
    });
  }
  return out;
}

/** Reads one file (or pasted text, or a structured résumé) into paragraphs with their positions. */
export async function readSource(input: ImportInput): Promise<ImportPreview> {
  const name = input.name;
  if (Array.isArray(input.facts)) {
    const facts = normalizePreviewFacts(input.facts, name);
    if (facts.length === 0) throw new Error('预览内容为空，至少保留一条有效段落后再导入');
    return { facts, warnings: [] };
  }
  if (input.context === 'project') {
    const text = input.text ?? (input.bytes ?? Buffer.alloc(0)).toString('utf8');
    const parsed = parseProjectDoc(text, name, input.contextSections);
    if (parsed.facts.length === 0) throw new Error(parsed.warnings.join(' '));
    return parsed;
  }
  if (input.json) {
    return { facts: finalizeFacts(structureLines(linesFromJson(input.json, name), input.json.title || name).facts), warnings: [] };
  }
  if (input.text !== undefined) {
    const warnings = looksLikeProjectDoc(input.text)
      ? ['这段文字包含「功能清单 / 验证状态」，更像项目说明而非个人履历；如只取系统功能与验证结论，请把材料类型改为「项目说明」。']
      : [];
    return { facts: finalizeFacts(structureLines(linesFromText(input.text, name), name).facts), warnings };
  }
  const lower = name.toLowerCase();
  const finish = (parsed: { facts: Fact[]; warnings: string[] }): ImportPreview => {
    if (parsed.facts.length === 0) {
      throw new Error(`没有从「${name}」里读到文字。可能是扫描件、图片或已损坏的文件；Word 请另存为 .docx，扫描版 PDF 需要先做文字识别，也可以直接把内容粘贴进来。`);
    }
    return parsed;
  };
  if (lower.endsWith('.docx')) {
    const parsed = parseDocx(input.bytes ?? Buffer.alloc(0));
    return finish({ facts: finalizeFacts(structureLines(parsed.lines, name).facts), warnings: parsed.warnings });
  }
  if (lower.endsWith('.pdf')) {
    const { parsePdf } = await import('./pdf');
    const parsed = await parsePdf(input.bytes ?? Buffer.alloc(0));
    return finish({ facts: finalizeFacts(structureLines(parsed.lines, name).facts), warnings: parsed.warnings });
  }
  if (lower.endsWith('.pptx')) {
    const parsed = parsePptxText(input.bytes ?? Buffer.alloc(0));
    const lines = linesFromText(parsed.text, name);
    return finish({ facts: finalizeFacts(structureLines(lines, name).facts), warnings: parsed.warnings });
  }
  if (lower.endsWith('.xlsx')) {
    const parsed = parseXlsxText(input.bytes ?? Buffer.alloc(0));
    const lines = linesFromText(parsed.text, name);
    return finish({ facts: finalizeFacts(structureLines(lines, name).facts), warnings: parsed.warnings });
  }
  if (/\.(md|markdown|txt)$/i.test(lower)) {
    const raw = (input.bytes ?? Buffer.alloc(0)).toString('utf8');
    const lines = linesFromText(raw, name);
    const warnings = looksLikeProjectDoc(raw)
      ? ['这份文档包含「功能清单 / 验证状态」，更像项目说明而非个人履历；建议将材料类型切换为「项目说明」。']
      : [];
    return finish({ facts: finalizeFacts(structureLines(lines, name).facts), warnings });
  }
  throw new Error('不支持的文件格式。可导入 .docx、文字版 .pdf、.pptx、.xlsx、.md/.txt，或直接粘贴文本；旧版 .doc 请先另存为 .docx');
}

const withTimestamp = (facts: Fact[], modifiedAt?: string): Fact[] =>
  modifiedAt ? facts.map((fact) => ({ ...fact, sources: fact.sources.map((source) => ({ ...source, modifiedAt })) })) : facts;

// ───────────── master résumé ─────────────

export async function getMaster(userId: string) {
  await dbReady;
  const rows = await db
    .select()
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(desc(careerMasterRevisions.revision))
    .limit(1);
  return rows[0] ?? null;
}

export interface SaveMasterInput {
  baseRevision: number;
  facts: Fact[];
  note: string;
  /** Mark the newest wording of disputed titles, dates and contact fields as provisional. */
  provisionalLatest?: boolean;
}

/** One save, one revision. A save built on a revision that is no longer the latest is refused, not merged. */
export async function triggerDiscoveryRescore(userId: string): Promise<void> {
  try {
    const { rescoreDiscoveredJobs } = await import('./discovery');
    await rescoreDiscoveredJobs(userId);
  } catch (error) {
    console.warn(`[career] rescore discovered jobs skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function saveMaster(userId: string, input: SaveMasterInput) {
  await dbReady;
  const latest = await getMaster(userId);
  const current = latest?.revision ?? 0;
  if (input.baseRevision !== current) throw revisionConflict(current);
  // Figures and delivery state are read off the wording again: the user may have edited it on the page.
  const facts = input.facts.map((fact) => ({
    ...fact,
    numbers: fact.kind === 'bullet' ? extractNumbers(fact.text) : [],
    delivery: fact.kind === 'bullet' ? detectDelivery(fact.text) : fact.delivery,
  }));
  if (input.provisionalLatest) adoptBaseline(facts, canonicalize(facts).conflicts, true);
  const canonical = canonicalize(facts);
  const row = {
    id: crypto.randomUUID(),
    userId,
    revision: current + 1,
    facts: canonical.facts,
    conflicts: canonical.conflicts,
    note: input.note,
    createdAt: now(),
  };
  await db.insert(careerMasterRevisions).values(row);
  await triggerDiscoveryRescore(userId);
  return row;
}

/** Adds paragraphs from one source to the latest revision, without growing a second copy of an experience. */
export async function importIntoMaster(userId: string, input: ImportInput) {
  await dbReady;
  const latest = await getMaster(userId);
  const existing = (latest?.facts as Fact[]) ?? [];
  const source = await readSource(input);
  // Something typed now is the newest wording there is.
  const stamp = input.modifiedAt ?? (input.bytes ? undefined : new Date().toISOString());
  const merged = mergeFacts(existing, withTimestamp(source.facts, stamp));
  const known = new Set(((latest?.conflicts as Conflict[]) ?? []).map((conflict) => conflict.id));
  const canonical = canonicalize(merged);
  // A paragraph adopted from an earlier file is not a decision about the
  // wording this import brings: wherever the two now disagree, the conflict is
  // open and the older wording is reopened too — whether or not this import
  // adopts anything.
  reopenDisputed(canonical.facts, canonical.conflicts);
  // Only what this import brought in is adopted. A paragraph the user marked
  // "to be checked" earlier stays that way, whatever is imported later.
  const incoming = canonical.facts.filter((fact) => !fact.archived && fact.sources.some((origin) => origin.file === input.name));
  // A project document describes a system, not the reader: even when the user
  // adopts an ordinary import, these paragraphs stay for them to confirm.
  const adoption =
    input.adopt === true && input.context !== 'project'
      ? adoptBaseline(incoming, canonical.conflicts, input.provisionalLatest === true, true)
      : { confirmed: 0, provisional: 0, skipped: 0 };
  const row = {
    id: crypto.randomUUID(),
    userId,
    revision: (latest?.revision ?? 0) + 1,
    facts: canonical.facts,
    conflicts: canonical.conflicts,
    note: `导入 ${input.name}`,
    createdAt: now(),
  };
  await db.insert(careerMasterRevisions).values(row);
  await triggerDiscoveryRescore(userId);
  return {
    revision: row.revision,
    added: merged.length - existing.length,
    mergedIntoExisting: Math.max(0, source.facts.length - (merged.length - existing.length)),
    newConflicts: canonical.conflicts.filter((conflict) => !known.has(conflict.id)),
    confirmed: adoption.confirmed,
    provisional: adoption.provisional,
    waiting: canonical.facts.filter((fact) => !fact.confirmed && !fact.provisional && !fact.archived).length,
    warnings: source.warnings,
  };
}

export interface AppendInput {
  baseRevision: number;
  section: string;
  /** The experience the paragraph belongs to: an existing group name, or a new heading. */
  group: string;
  text: string;
  /** `header` when the text is a new experience heading ("岗位｜单位　2026.01—至今"). */
  kind?: 'bullet' | 'header' | 'field';
  provisional?: boolean;
  note?: string;
}

export interface AppendBatchItem {
  section: string;
  group?: string;
  text: string;
  kind?: 'bullet' | 'header' | 'field';
  provisional?: boolean;
  note?: string;
}

function buildManualFact(item: AppendBatchItem, fallbackGroup: string): Fact {
  const section = canonicalSection(item.section.trim());
  const rawText = item.text.trim();
  const isBasic = section === '基本信息';
  const kind: Fact['kind'] = item.kind ?? (isBasic ? 'field' : 'bullet');
  let group = (item.group ?? '').trim();
  let text = rawText;

  if (kind === 'field') {
    const m = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(rawText);
    if (!group) {
      group = m ? m[1].trim() : '基本信息';
    }
    if (!m && group && group !== '基本信息') {
      text = `${group}：${rawText}`;
    }
  } else {
    group = group || fallbackGroup || section;
  }

  const isProvisional = item.provisional === true;
  return {
    id: stableFactId(section, group, kind, text),
    section,
    group,
    block: group,
    kind,
    text,
    tags: [],
    confirmed: !isProvisional,
    ...(isProvisional ? { provisional: true } : {}),
    note: item.note?.trim() || (isProvisional ? '3档升维待核准变体（未污染已确认原句）' : '你手工添加'),
    delivery: detectDelivery(text),
    numbers: kind === 'bullet' ? extractNumbers(text) : [],
    sources: [{ file: isProvisional ? 'AI 升维变体' : '手工添加', location: '母简历页' }],
    ...(kind === 'header' ? { entry: parseEntryMeta(text) ?? undefined } : {}),
  };
}

/** Batch-adds formatted paragraphs/fields for a section into one revision. */
export async function appendParagraphs(
  userId: string,
  input: { baseRevision: number; items: AppendBatchItem[] },
) {
  await dbReady;
  const cleaned = input.items
    .map((item) => ({ ...item, section: item.section.trim(), text: item.text.trim() }))
    .filter((item) => item.section && item.text);
  if (cleaned.length === 0) throw new Error('段落内容不能为空');

  const latest = await getMaster(userId);
  const current = latest?.revision ?? 0;
  if (input.baseRevision !== current) throw revisionConflict(current);
  const existing = (latest?.facts as Fact[]) ?? [];

  let activeGroupBySection = '';
  let activeSection = '';
  const newFacts: Fact[] = [];

  for (const item of cleaned) {
    const sec = canonicalSection(item.section);
    if (sec !== activeSection) {
      activeSection = sec;
      activeGroupBySection = '';
    }
    const fact = buildManualFact(item, activeGroupBySection);
    if (fact.kind === 'header') {
      activeGroupBySection = fact.text;
    }
    newFacts.push(fact);
  }

  const canonical = canonicalize([...existing.map((item) => ({ ...item })), ...newFacts]);
  const summaryLabel = newFacts[0]?.text.slice(0, 30) ?? '';
  const note =
    newFacts.length === 1
      ? `新增段落：${summaryLabel}`
      : `新增 ${newFacts.length} 条（${newFacts[0]?.section ?? ''}：${summaryLabel}）`;

  const row = {
    id: crypto.randomUUID(),
    userId,
    revision: current + 1,
    facts: canonical.facts,
    conflicts: canonical.conflicts,
    note,
    createdAt: now(),
  };
  await db.insert(careerMasterRevisions).values(row);
  await triggerDiscoveryRescore(userId);
  return { revision: row.revision, factIds: newFacts.map((f) => f.id) };
}

/** Adds one paragraph the user typed. It is theirs, so it is confirmed, and marked as not from a file. */
export async function appendParagraph(userId: string, input: AppendInput) {
  const res = await appendParagraphs(userId, {
    baseRevision: input.baseRevision,
    items: [input],
  });
  return { revision: res.revision, factId: res.factIds[0] };
}

function revisionConflict(serverRevision: number) {
  const error = new Error('母稿已被另一次保存更新。你当前输入的内容仍在页面上，请核对后再保存。') as Error & {
    status: number;
    serverRevision: number;
  };
  error.status = 409;
  error.serverRevision = serverRevision;
  return error;
}

export interface ResolveInput {
  conflictId: string;
  /** Paragraphs of the candidate the user confirmed. */
  factIds: string[];
}

/**
 * Settles a conflict in one place: the chosen wording is confirmed for every
 * later draft, the other wordings are put away (not deleted). Choosing again
 * later is always possible.
 */
export async function resolveConflict(userId: string, input: ResolveInput) {
  await dbReady;
  const latest = await getMaster(userId);
  if (!latest) throw new Error('还没有母简历');
  const conflict = ((latest.conflicts as Conflict[]) ?? []).find((item) => item.id === input.conflictId);
  if (!conflict) throw new Error('这处冲突已不存在，请刷新后重试');
  const valid = new Set(conflict.candidates.flatMap((candidate) => candidate.factIds));
  const chosen = new Set(input.factIds.filter((id) => valid.has(id)));
  if (chosen.size === 0) throw new Error('请选择一种写法');
  const facts = (latest.facts as Fact[]).map((fact) => {
    if (chosen.has(fact.id)) return { ...fact, confirmed: true, provisional: false, archived: false, note: APPROVED_NOTE };
    if (valid.has(fact.id)) return { ...fact, confirmed: false, provisional: false, archived: true, note: `未采用（${conflict.subject} 的另一种写法）` };    return { ...fact };
  });
  const canonical = canonicalize(facts);
  const row = {
    id: crypto.randomUUID(),
    userId,
    revision: latest.revision + 1,
    facts: canonical.facts,
    conflicts: canonical.conflicts,
    note: `核准「${conflict.subject}」的写法`,
    createdAt: now(),
  };
  await db.insert(careerMasterRevisions).values(row);
  await triggerDiscoveryRescore(userId);
  return { revision: row.revision };
}

// ───────────── jobs and company background ─────────────

export async function listJobs(userId: string) {
  await dbReady;
  return db.select().from(careerJobs).where(eq(careerJobs.userId, userId)).orderBy(desc(careerJobs.updatedAt));
}

export async function getJob(userId: string, jobId: string) {
  await dbReady;
  const rows = await db.select().from(careerJobs).where(and(eq(careerJobs.id, jobId), eq(careerJobs.userId, userId))).limit(1);
  return (rows[0] as unknown as Job) ?? null;
}

export async function createJob(userId: string, input: { company: string; title: string; jd: string; link?: string }) {
  await dbReady;
  if (!input.company?.trim() || !input.title?.trim() || !input.jd?.trim()) {
    throw new Error('公司、岗位名称和岗位描述都要填写');
  }
  const link = (input.link ?? '').trim();
  if (link) {
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      parsed = new URL('invalid:');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('招聘页链接请粘贴以 http:// 或 https:// 开头的完整网址，不需要可以留空');
    }
  }
  const skipped: CompanyResearch = { status: 'skipped', background: '', sources: [], candidates: [], message: '尚未查询公司背景' };
  const stamp = now();
  const jdText = input.jd.trim();
  const jdRevisions: JdRevision[] = [{ version: 1, jd: jdText, savedAt: stamp.toISOString() }];
  const row = {
    id: crypto.randomUUID(),
    userId,
    company: input.company.trim(),
    title: input.title.trim(),
    jd: jdText,
    link,
    requirements: splitRequirements(jdText),
    jdRevisions,
    research: skipped,
    createdAt: stamp,
    updatedAt: stamp,
  };
  await db.insert(careerJobs).values(row);
  return row;
}

export async function updateJob(
  userId: string,
  jobId: string,
  input: {
    company?: string;
    title?: string;
    jd?: string;
    link?: string;
    requirements?: Requirement[];
  },
) {
  await dbReady;
  const existing = await getJob(userId, jobId);
  if (!existing) throw Object.assign(new Error('岗位不存在'), { status: 404 });

  const company = input.company !== undefined ? input.company.trim() : existing.company;
  const title = input.title !== undefined ? input.title.trim() : existing.title;
  const jd = input.jd !== undefined ? input.jd.trim() : existing.jd;
  const link = input.link !== undefined ? input.link.trim() : existing.link;
  if (!company || !title || !jd) {
    throw new Error('公司、岗位名称和岗位描述都要填写');
  }
  if (link) {
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      parsed = new URL('invalid:');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('招聘页链接请粘贴以 http:// 或 https:// 开头的完整网址，不需要可以留空');
    }
  }

  const stamp = now();
  const prevRevs: JdRevision[] =
    Array.isArray(existing.jdRevisions) && existing.jdRevisions.length > 0
      ? [...existing.jdRevisions]
      : [
          {
            version: 1,
            jd: existing.jd,
            savedAt: existing.createdAt
              ? new Date(existing.createdAt as unknown as string | number | Date).toISOString()
              : stamp.toISOString(),
          },
        ];

  const jdChanged = jd !== existing.jd;
  const jdRevisions = jdChanged
    ? [...prevRevs, { version: prevRevs.length + 1, jd, savedAt: stamp.toISOString() }]
    : prevRevs;

  let requirements: Requirement[];
  if (Array.isArray(input.requirements)) {
    requirements = input.requirements.map((r) => ({
      id: r.id,
      kind: r.kind === '硬性要求' || r.kind === '加分项' ? r.kind : '职责',
      text: r.text,
      concepts: Array.isArray(r.concepts) && r.concepts.length > 0 ? r.concepts : [...conceptsOf(r.text)],
      manualKind: Boolean(r.manualKind),
    }));
  } else if (jdChanged) {
    // Preserve user's manual kind classifications on unchanged requirement clauses
    const manualById = new Map<string, Requirement['kind']>();
    const manualByText = new Map<string, Requirement['kind']>();
    for (const prevReq of existing.requirements ?? []) {
      if (prevReq.manualKind) {
        manualById.set(prevReq.id, prevReq.kind);
        manualByText.set(prevReq.text, prevReq.kind);
      }
    }
    requirements = splitRequirements(jd).map((req) => {
      const override = manualById.get(req.id) ?? manualByText.get(req.text);
      return override ? { ...req, kind: override, manualKind: true } : req;
    });
  } else {
    requirements = existing.requirements ?? [];
  }

  await db
    .update(careerJobs)
    .set({
      company,
      title,
      jd,
      link,
      requirements,
      jdRevisions,
      updatedAt: stamp,
    })
    .where(and(eq(careerJobs.id, jobId), eq(careerJobs.userId, userId)));

  // Keep any linked discovered job in sync with edited company / title / link / requirements / JD, without touching finals
  const infoChanged = company !== existing.company || title !== existing.title || link !== existing.link;
  if (jdChanged || Array.isArray(input.requirements) || infoChanged) {
    try {
      const linked = await db
        .select({ id: careerDiscoveredJobs.id, url: careerDiscoveredJobs.url })
        .from(careerDiscoveredJobs)
        .where(and(eq(careerDiscoveredJobs.linkedJobId, jobId), eq(careerDiscoveredJobs.userId, userId)));
      if (linked.length > 0) {
        let scorePatch: Record<string, unknown> = {};
        if (jdChanged || Array.isArray(input.requirements)) {
          const [{ scoreDiscoveredJob, readConfirmedYearsOverride }, master] = await Promise.all([
            import('./discovery'),
            getMaster(userId),
          ]);
          const yearsExperienceOverride = await readConfirmedYearsOverride(userId);
          const masterFacts = (master?.facts as Fact[] | undefined) ?? [];
          const masterRevision = master?.revision ?? 0;
          const score = scoreDiscoveredJob(jd, requirements, masterFacts, { yearsExperienceOverride });
          scorePatch = {
            jd,
            requirements,
            matchScore: score.matchScore,
            fitLevel: score.fitLevel,
            missingSkills: score.missingSkills,
            highlights: score.highlights,
            matchBreakdown: score.matchBreakdown,
            scoredMasterRevision: masterRevision,
          };
        }
        for (const row of linked as Array<{ id: string; url: string }>) {
          await db
            .update(careerDiscoveredJobs)
            .set({
              company,
              title,
              ...(link ? { url: link } : {}),
              ...scorePatch,
              updatedAt: stamp,
            })
            .where(eq(careerDiscoveredJobs.id, row.id));
        }
      }
    } catch {
      // ignore optional sync errors
    }
  }

  return await getJob(userId, jobId);
}

/** Looks the company up. A failure is a status on the job, never an error: the JD alone is enough to go on. */
export async function researchJob(userId: string, jobId: string, officialLink?: string) {
  const job = await getJob(userId, jobId);
  if (!job) throw new Error('岗位不存在');
  const research = await researchCompany({ company: job.company, link: job.link, officialLink });
  // The reading time is part of the evidence: a draft must be able to say when
  // the company background it used was actually read.
  const stamped = { ...research, readAt: research.readAt ?? new Date().toISOString() };
  await db.update(careerJobs).set({ research: stamped, updatedAt: now() }).where(eq(careerJobs.id, jobId));
  return stamped;
}

// ───────────── drafts ─────────────

/** Replaces the résumé's sections with the generated ones, keeping section ids stable where the type matches. */
async function writeSections(resumeId: string, sections: ResumeSection[]): Promise<void> {
  const resume = await resumeRepository.findById(resumeId);
  const existing = (resume?.sections ?? []) as { id: string; type: string }[];
  const kept = new Set<string>();
  for (const [index, section] of sections.entries()) {
    const match = existing.find((item) => item.type === section.type && !kept.has(item.id));
    if (match) {
      kept.add(match.id);
      await resumeRepository.updateSection(match.id, { title: section.title, sortOrder: index, visible: true, content: section.content });
    } else {
      await resumeRepository.createSection({ resumeId, type: section.type, title: section.title, sortOrder: index, visible: true, content: section.content });
    }
  }
  for (const item of existing) {
    if (!kept.has(item.id)) await resumeRepository.deleteSection(item.id);
  }
}

/** Real page count of a résumé, by rendering it. 0 when no browser engine is available (tests, CI). */
async function measurePages(resume: ResumeRow): Promise<number> {
  try {
    const [{ countPdfPages }, { generatePdf }, { generateHtml }] = await Promise.all([
      import('./pdf'),
      import('@/lib/pdf/generate-pdf'),
      import('@/app/api/resume/[id]/export/builders'),
    ]);
    return await countPdfPages(await generatePdf(await generateHtml(resume, true)));
  } catch (error) {
    // Exports are the only feature that needs a browser engine; say so instead of
    // reporting a plausible-looking 0 pages.
    console.warn(`[career] page measurement unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

/**
 * Fits the résumé to the chosen page count by rendering it: while it runs
 * over, the least relevant paragraph the user did not choose by hand is taken
 * out — never the last paragraph under a job heading — and it is rendered again.
 */
async function fitPages(
  resumeId: string,
  facts: Fact[],
  picks: Pick[],
  jobTitle: string,
  pages: number,
  overrides?: Overrides,
): Promise<{ picks: Pick[]; pageCount: number; dropped: string[] }> {
  const resume = await resumeRepository.findById(resumeId);
  let pageCount = await measurePages(resume);
  // pages 0 = “内容优先”: measure for the record, but never delete a paragraph to hit a page count.
  if (pages <= 0) return { picks, pageCount, dropped: [] };
  const dropped: string[] = [];
  const bulletUnder = (pick: Pick) => picks.filter((other) => other.factId !== pick.factId && !dropped.includes(other.factId) && other.text !== undefined && facts.find((fact) => fact.id === other.factId)?.group === facts.find((fact) => fact.id === pick.factId)?.group && facts.find((fact) => fact.id === other.factId)?.kind === 'bullet').length;
  // The automatic order puts the most relevant paragraph first, so the end of the list goes first.
  const candidates = [...picks].reverse().filter((pick) => !pick.pinned && facts.find((fact) => fact.id === pick.factId)?.kind === 'bullet');
  for (let round = 0; round < 8 && pageCount > pages; round++) {
    const next = candidates.find((pick) => !dropped.includes(pick.factId) && bulletUnder(pick) > 0);
    if (!next) break;
    dropped.push(next.factId);
    const remaining = picks.filter((pick) => !dropped.includes(pick.factId));
    // Measure the candidate layout without touching the stored sections: the
    // save that follows is the only write, and it is one transaction.
    pageCount = await measurePages({ ...(resume as object), sections: buildSections(facts, remaining, jobTitle, overrides) });
  }
  return { picks: picks.filter((pick) => !dropped.includes(pick.factId)), pageCount, dropped };
}

/** Replays the user's decisions on top of a fresh automatic selection. */
function applyOverrides(output: ReturnType<typeof tailor>, overrides: Overrides): { picks: Pick[]; gaps: string[]; evidence: Evidence[] } {
  const removed = new Set(overrides.removed ?? []);
  const position = new Map((overrides.order ?? []).map((id, index) => [id, index] as const));
  const automatic = new Map(output.picks.map((pick, index) => [pick.factId, index]));
  const picks = output.picks
    .filter((pick) => !removed.has(pick.factId))
    .map((pick) => {
      const edited = overrides.edits?.[pick.factId];
      return {
        ...pick,
        // An empty string is a decision, not a missing edit: the user cleared
        // this line on purpose (a contact detail they do not want printed).
        text: edited !== undefined ? edited.trim() : pick.text,
        ...(overrides.pinned?.includes(pick.factId) ? { pinned: true } : {}),
      };
    })
    .sort((a, b) => {
      const pa = position.get(a.factId);
      const pb = position.get(b.factId);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return (automatic.get(a.factId) ?? 0) - (automatic.get(b.factId) ?? 0);
    });
  // Sentences or generated experiences added in this draft ride on top of the automatic selection.
  // Their id is their address: rebuilding never re-derives it from a position.
  const activeAddedBulletsByGroup = new Set(
    (overrides.added ?? [])
      .filter((item) => (item.kind ?? 'bullet') === 'bullet' && item.text.trim() && !removed.has(item.id))
      .map((item) => item.group),
  );
  const added = (overrides.added ?? [])
    .filter((item) => {
      if (!item.text.trim() || removed.has(item.id)) return false;
      if (item.kind === 'header' && !activeAddedBulletsByGroup.has(item.group)) return false;
      return true;
    })
    .map((item) => {
      const edited = overrides.edits?.[item.id];
      const orig = item.text.trim();
      return {
        factId: item.id,
        text: edited !== undefined ? edited.trim() : orig,
        original: orig,
        requirementIds: [],
        reason: item.sourceLabel || '手工新增',
        pinned: true,
      };
    });
  return { picks: [...picks, ...added], gaps: output.gaps, evidence: output.evidence };
}

/**
 * The facts behind `overrides.added`, shaped like master paragraphs so the
 * renderer puts each sentence under the entry it was typed under.
 */
export function manualFacts(overrides: Overrides): Fact[] {
  return (overrides.added ?? []).map((item) => {
    const kind = item.kind ?? 'bullet';
    return {
      id: item.id,
      section: item.section,
      group: item.group,
      kind,
      text: item.text,
      block: item.group,
      confirmed: true,
      tags: [],
      delivery: 'unknown',
      numbers: kind === 'bullet' ? extractNumbers(item.text) : [],
      sources: [{ file: item.sourceLabel || '手工新增', location: '本稿编辑' }],
      ...(kind === 'header' ? { entry: parseEntryMeta(item.text) ?? undefined } : {}),
    };
  });
}

/**
 * The draft moved on since this window loaded it. The save is refused with the
 * revision the server holds, so the page can offer to reload instead of
 * overwriting the other window's work.
 */
export class DraftConflictError extends Error {
  status = 409;
  /** The revision the server holds. Send it back after reloading, or re-merge. */
  serverRevision: number;
  serverUpdatedAt: string;
  constructor(current: { revision?: number; updatedAt: Date | string }) {
    super('这份稿件在另一个窗口里已经改过了。先刷新再保存，刚才输入的内容还在这一页。');
    this.name = 'DraftConflictError';
    this.serverRevision = current.revision ?? 0;
    this.serverUpdatedAt = new Date(current.updatedAt).toISOString();
  }
}

export interface GenerateInput {
  /** 0 means "do not trim to fit a page count": keep the selection and let the layout flow. */
  pages: 0 | 1 | 2;
  template?: string;
  /** True only when the user has been told what would be sent and agreed. */
  allowModel?: boolean;
  /** Whether disputed titles, dates and contact fields may be used provisionally. */
  allowProvisional?: boolean;
}

/** Generates a new version for a job from the latest master revision. Earlier versions are left as they are. */
export async function generateDraft(
  userId: string,
  jobId: string,
  input: GenerateInput,
  model?: LanguageModel,
): Promise<{ draft: Draft; note: string; pageCount: number }> {
  await dbReady;
  const job = await getJob(userId, jobId);
  if (!job) throw new Error('岗位不存在');
  const master = await getMaster(userId);
  if (!master) throw new Error('还没有母简历。请先在「母简历」导入或填写内容。');
  const facts = eligibleFacts(master.facts as Fact[], input.allowProvisional === true);
  if (!facts.some((fact) => fact.kind === 'bullet')) {
    throw new Error('母稿里还没有已确认的经历段落。请先在「母简历」确认段落，或允许暂用待核准的表述。');
  }
  const requirements = job.requirements;
  const research = job.research;
  const automatic = tailor({
    facts,
    requirements,
    background: research.status === 'official' ? research.background : '',
    pages: input.pages,
  });

  let mode: Draft['mode'] = 'local';
  let note = '本地选材：按已确认的原文选段，没有改写任何句子。';
  const initialOverrides: Overrides = {};
  if (model && input.allowModel === true) {
    // Only experience paragraphs go to the model: never the name, phone, e-mail or a heading.
    // All generated rewrites enter `overrides.proposals` as pending human-reviewed cards.
    const quoted = facts.filter((fact) => fact.kind === 'bullet' && automatic.picks.some((pick) => pick.factId === fact.id));
    const outcome = await suggestBatchProposals(model, quoted, requirements);
    note = outcome.note;
    if (outcome.proposals.length > 0) {
      mode = 'model';
      initialOverrides.proposals = outcome.proposals;
    }
  }

  const applied = applyOverrides(automatic, initialOverrides);
  const template = input.template ?? DEFAULT_TEMPLATE;
  const versions = await db.select().from(careerDrafts).where(and(eq(careerDrafts.jobId, jobId), eq(careerDrafts.userId, userId)));
  const version = Math.max(0, ...versions.map((row: DraftRow) => row.version)) + 1;
  const resume = await resumeRepository.create({ userId, title: `${job.company}·${job.title}`, template, language: 'zh' });
  if (!resume) throw new Error('创建简历失败');
  await resumeRepository.update(resume.id, { themeConfig: THEME_CONFIG });
  await writeSections(resume.id, buildSections(facts, applied.picks, job.title, initialOverrides));
  const fitted = await fitPages(resume.id, facts, applied.picks, job.title, input.pages, initialOverrides);

  const provisional = facts.some((fact) => fact.provisional && fitted.picks.some((pick) => pick.factId === fact.id));
  // Freeze the job description and the company background as they are right now:
  // re-researching the company later must not rewrite what an old draft was
  // written against, and finalising an old draft as it stands has to use these.
  const snapshot = {
    jd: job.jd ?? '',
    jobLink: job.link ?? '',
    background: research.status === 'official' ? research.background : '',
    backgroundStatus: research.status ?? 'skipped',
    backgroundReadAt: research.readAt ?? '',
  };
  const draft: Draft = {
    id: crypto.randomUUID(),
    company: job.company,
    jobTitle: job.title,
    provisional,
    jobId,
    resumeId: resume.id,
    version,
    masterRevision: master.revision,
    pages: input.pages as Draft['pages'],
    mode,
    template,
    facts,
    picks: fitted.picks,
    overrides: initialOverrides,
    evidence: applied.evidence,
    gaps: applied.gaps,
    pageCount: fitted.pageCount,
    revision: 1,
    snapshot,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await db.insert(careerDrafts).values({
    id: draft.id,
    userId,
    jobId,
    resumeId: draft.resumeId,
    version,
    masterRevision: draft.masterRevision,
    pages: draft.pages,
    mode,
    template,
    provisional,
    facts: draft.facts,
    picks: draft.picks,
    overrides: initialOverrides,
    evidence: draft.evidence,
    gaps: draft.gaps,
    pageCount: fitted.pageCount,
    revision: 1,
    snapshot,
    createdAt: now(),
    updatedAt: now(),
  });
  await db.update(careerJobs).set({ updatedAt: now() }).where(eq(careerJobs.id, jobId));
  return { draft, note, pageCount: fitted.pageCount };
}

type DraftRow = typeof careerDrafts.$inferSelect;
type FinalRow = typeof careerFinals.$inferSelect;

export async function listDrafts(userId: string, jobId?: string) {
  await dbReady;
  const rows = await db
    .select({ draft: careerDrafts, company: careerJobs.company, title: careerJobs.title })
    .from(careerDrafts)
    .innerJoin(careerJobs, eq(careerDrafts.jobId, careerJobs.id))
    .where(jobId ? and(eq(careerDrafts.userId, userId), eq(careerDrafts.jobId, jobId)) : eq(careerDrafts.userId, userId))
    .orderBy(desc(careerDrafts.createdAt));
  return rows.map((row: { draft: DraftRow; company: string; title: string }) => toDraft(row.draft, row.company, row.title));
}

function toDraft(row: DraftRow, company: string, jobTitle: string): Draft {
  const { userId: _ignoredUserId, ...rest } = row;
  void _ignoredUserId;
  return {
    ...rest,
    pages: row.pages === 2 ? 2 : row.pages === 0 ? 0 : 1,
    revision: row.revision ?? 1,
    snapshot: (row.snapshot ?? {}) as Record<string, unknown>,
    company,
    jobTitle,
    provisional: Boolean(row.provisional),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  } as unknown as Draft;
}

/** The revision of the draft backing a résumé, if it is a career draft. */
export async function draftRevisionOf(userId: string, resumeId: string): Promise<number | null> {
  await dbReady;
  const rows = await db
    .select()
    .from(careerDrafts)
    .where(and(eq(careerDrafts.userId, userId), eq(careerDrafts.resumeId, resumeId)))
    .limit(1);
  return rows[0]?.revision ?? null;
}

export interface UnconfirmedDraftItem {
  factId: string;
  section: string;
  group: string;
  text: string;
  status: 'provisional' | 'unconfirmed' | 'elevated';
  note: string;
}

export function collectUnconfirmedItems(draft: { facts: Fact[]; picks: Pick[] }): UnconfirmedDraftItem[] {
  const factOf = new Map(draft.facts.map((fact) => [fact.id, fact]));
  const out: UnconfirmedDraftItem[] = [];
  for (const pick of draft.picks) {
    const fact = factOf.get(pick.factId);
    if (!fact) continue;
    if (fact.provisional || !fact.confirmed) {
      out.push({
        factId: fact.id,
        section: fact.section,
        group: fact.group,
        text: pick.text || fact.text,
        status: fact.provisional ? 'provisional' : 'unconfirmed',
        note: fact.note || (fact.provisional ? '暂用待核准' : '尚未确认'),
      });
    }
  }
  return out;
}

export async function getDraft(
  userId: string,
  draftId: string,
): Promise<(Draft & { latestMasterRevision: number; provisional: boolean; editedInEditor: boolean; previewText: string; requirements: Requirement[]; unconfirmedItems: UnconfirmedDraftItem[] }) | null> {
  await dbReady;
  const rows = await db
    .select({ draft: careerDrafts, job: careerJobs })
    .from(careerDrafts)
    .innerJoin(careerJobs, eq(careerDrafts.jobId, careerJobs.id))
    .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const draft = toDraft(row.draft, row.job.company, row.job.title);
  const [resume, latestMaster] = await Promise.all([
    resumeRepository.findById(draft.resumeId),
    getMaster(userId),
  ]);
  const fromPicks = plainText(buildSections(draft.facts, draft.picks, row.job.title, draft.overrides)).replace(/\s/g, '');
  const fromResume = resume ? plainText((resume.sections as ResumeSection[]).filter((section) => section.visible !== false)).replace(/\s/g, '') : '';
  const unconfirmedItems = collectUnconfirmedItems(draft);
  return {
    ...draft,
    latestMasterRevision: latestMaster?.revision ?? draft.masterRevision,
    provisional: draft.provisional || unconfirmedItems.length > 0,
    requirements: (row.job.requirements as Requirement[]) ?? [],
    editedInEditor: fromPicks !== fromResume,
    previewText: resume ? plainText((resume.sections as ResumeSection[]).filter((section) => section.visible !== false)) : fromPicks,
    unconfirmedItems,
  };
}

/** Applies the user's choices (keep, take out, restore, reword, reorder) to a version and fits the page again. */
export async function reviseDraft(
  userId: string,
  draftId: string,
  overrides: Overrides,
  expectedRevision?: number,
  options?: { replaceOverrides?: boolean },
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  // Two windows, one draft: the second save is refused instead of silently
  // overwriting what the other window wrote.
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }
  const job = await getJob(userId, current.jobId);
  if (!job) throw new Error('岗位不存在');
  const facts = current.facts;
  const replaceMode = options?.replaceOverrides === true;
  // A sentence the model reworded is kept as an edit of its own, so rebuilding the draft keeps it.
  const reworded = replaceMode
    ? {}
    : Object.fromEntries(
        current.picks.filter((pick) => pick.text !== pick.original).map((pick) => [pick.factId, pick.text]),
      );
  const merged: Overrides = {
    pinned: replaceMode
      ? [...new Set(overrides.pinned ?? [])]
      : [...new Set([...(current.overrides.pinned ?? []), ...(overrides.pinned ?? [])])],
    removed: replaceMode
      ? [...new Set(overrides.removed ?? [])]
      : [...new Set([...(current.overrides.removed ?? []), ...(overrides.removed ?? [])])],
    edits: replaceMode
      ? { ...(overrides.edits ?? {}) }
      : { ...reworded, ...current.overrides.edits, ...(overrides.edits ?? {}) },
    order: overrides.order ?? (replaceMode ? undefined : current.overrides.order),
    headingEdits: replaceMode
      ? { ...(overrides.headingEdits ?? {}) }
      : { ...(current.overrides.headingEdits ?? {}), ...(overrides.headingEdits ?? {}) },
    proposals: overrides.proposals ?? current.overrides.proposals,
    exportSections: overrides.exportSections ?? current.overrides.exportSections,
    ...(current.overrides.initialContext || overrides.initialContext
      ? { initialContext: overrides.initialContext ?? current.overrides.initialContext }
      : {}),
    ...(current.overrides.holisticPlan || overrides.holisticPlan
      ? { holisticPlan: overrides.holisticPlan ?? current.overrides.holisticPlan }
      : {}),
    ...(current.overrides.clarifications || overrides.clarifications
      ? { clarifications: overrides.clarifications ?? current.overrides.clarifications }
      : {}),
    ...(overrides.stretchLedger !== undefined
      ? { stretchLedger: overrides.stretchLedger }
      : current.overrides.stretchLedger !== undefined
        ? { stretchLedger: current.overrides.stretchLedger }
        : {}),
    ...(overrides.agentSession !== undefined
      ? { agentSession: overrides.agentSession }
      : current.overrides.agentSession !== undefined
        ? { agentSession: current.overrides.agentSession }
        : {}),
    ...(overrides.lockedItems !== undefined
      ? { lockedItems: overrides.lockedItems }
      : current.overrides.lockedItems !== undefined
        ? { lockedItems: current.overrides.lockedItems }
        : {}),
  };
  // Taking a paragraph back in cancels taking it out; restoring its wording cancels the edit.
  merged.pinned = merged.pinned?.filter((id) => !merged.removed?.includes(id));
  if (overrides.restore?.length) {
    merged.edits = Object.fromEntries(Object.entries(merged.edits ?? {}).filter(([id]) => !overrides.restore?.includes(id)));
    merged.headingEdits = Object.fromEntries(Object.entries(merged.headingEdits ?? {}).filter(([id]) => !overrides.restore?.includes(id)));
    if (merged.stretchLedger?.length) {
      merged.stretchLedger = merged.stretchLedger.filter((entry) => !overrides.restore?.includes(entry.factId));
    }
  }
  if (overrides.edits && merged.stretchLedger?.length) {
    merged.stretchLedger = merged.stretchLedger.map((entry) =>
      typeof overrides.edits?.[entry.factId] === 'string'
        ? { ...entry, finalText: overrides.edits[entry.factId] }
        : entry,
    );
  }
  if (merged.removed?.length && merged.stretchLedger?.length) {
    merged.stretchLedger = merged.stretchLedger.filter((entry) => !merged.removed?.includes(entry.factId));
  }
  if (overrides.unremoved?.length) {
    merged.removed = merged.removed?.filter((id) => !overrides.unremoved?.includes(id));
    // A paragraph brought back is one the user wants kept.
    merged.pinned = [...new Set([...(merged.pinned ?? []), ...overrides.unremoved])];
  }
  // Manual sentences are merged by id, so retrying a save cannot add them twice.
  const addedById = replaceMode
    ? new Map((overrides.added ?? []).map((item) => [item.id, item] as const))
    : new Map([...(current.overrides.added ?? []), ...(overrides.added ?? [])].map((item) => [item.id, item] as const));
  merged.added = [...addedById.values()];
  const automatic = tailor({
    facts,
    requirements: job.requirements,
    background: job.research?.status === 'official' ? job.research.background : '',
    pages: current.pages,
    pinned: merged.pinned,
    removed: merged.removed,
  });
  const applied = applyOverrides(automatic, merged);
  const allFacts = [...facts, ...manualFacts(merged)];
  // Fitting measures the rendered page; it writes nothing, so the only write is
  // the transaction below. A save is all-or-nothing.
  const fitted = await fitPages(current.resumeId, allFacts, applied.picks, job.title, current.pages, merged);
  await writeDraftState({
    userId,
    draft: current,
    resumeId: current.resumeId,
    sections: buildSections(allFacts, fitted.picks, job.title, merged),
    overrides: merged,
    patch: { picks: fitted.picks, gaps: applied.gaps, evidence: applied.evidence, pageCount: fitted.pageCount },
    expectedRevision,
  });
  return getDraft(userId, draftId);
}

/** Incrementally syncs an existing draft with the latest master revision while preserving manual edits, pins, removals, and proposals. */
export async function syncDraftWithLatestMaster(
  userId: string,
  draftId: string,
  expectedRevision?: number,
  options: { includeProvisional?: boolean } = {},
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }
  const latestMaster = await getMaster(userId);
  if (!latestMaster) return current;
  const job = await getJob(userId, current.jobId);
  if (!job) throw new Error('岗位不存在');

  const hadProvisional = options.includeProvisional === true || current.facts.some((f) => f.provisional);
  const facts = eligibleFacts(latestMaster.facts as Fact[], hadProvisional);
  const reworded = Object.fromEntries(
    current.picks.filter((pick) => pick.text !== pick.original).map((pick) => [pick.factId, pick.text]),
  );
  const merged: Overrides = {
    ...current.overrides,
    edits: { ...reworded, ...(current.overrides.edits ?? {}) },
  };
  const automatic = tailor({
    facts,
    requirements: job.requirements,
    background: job.research?.status === 'official' ? job.research.background : '',
    pages: current.pages,
    pinned: merged.pinned,
    removed: merged.removed,
  });
  const applied = applyOverrides(automatic, merged);
  const allFacts = [...facts, ...manualFacts(merged)];
  const fitted = await fitPages(current.resumeId, allFacts, applied.picks, job.title, current.pages, merged);
  const provisional = facts.some((fact) => fact.provisional && fitted.picks.some((pick) => pick.factId === fact.id));

  await writeDraftState({
    userId,
    draft: current,
    resumeId: current.resumeId,
    sections: buildSections(allFacts, fitted.picks, job.title, merged),
    overrides: merged,
    patch: {
      facts,
      masterRevision: latestMaster.revision,
      provisional,
      picks: fitted.picks,
      gaps: applied.gaps,
      evidence: applied.evidence,
      pageCount: fitted.pageCount,
    },
    expectedRevision,
  });
  return getDraft(userId, draftId);
}

export interface AddExperienceToDraftInput {
  section: '项目经历' | '工作经历';
  header: string;
  bullets: Array<{ text: string; elaboratedPoints?: string[]; defenseTip?: string }>;
  rewriteDepth?: RewriteDepth;
  usedMaterials?: Array<{ id: string; title: string; positioning: string; relPath?: string }>;
  target: 'draft_only' | 'master_and_draft';
  provisionalInMaster?: boolean;
  expectedRevision?: number;
}

/** Inserts a brand-new experience (e.g. generated from company materials) into a draft (or master + draft) and records StretchLedger entries. */
export async function addExperienceToDraft(
  userId: string,
  draftId: string,
  input: AddExperienceToDraftInput,
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }

  const section = canonicalSection(input.section) === '工作经历' ? '工作经历' : '项目经历';
  const header = input.header.trim();
  const cleanBullets = input.bullets
    .map((b) => ({
      text: b.text.trim(),
      elaboratedPoints: (b.elaboratedPoints ?? []).filter(Boolean),
      defenseTip: b.defenseTip?.trim() || undefined,
    }))
    .filter((b) => b.text.length > 0);
  if (!header) throw new Error('经历标题不能为空');
  if (cleanBullets.length === 0) throw new Error('请至少保留 1 条经历要点');

  const ledgerDepth: 'enrich' | 'elevate' = input.rewriteDepth === 'elevate' ? 'elevate' : 'enrich';
  const usedIds = Array.from(new Set((input.usedMaterials ?? []).map((m) => m.id).filter(Boolean)));
  const matRows =
    usedIds.length > 0
      ? ((await db
          .select()
          .from(careerReferenceMaterials)
          .where(and(eq(careerReferenceMaterials.userId, userId), inArray(careerReferenceMaterials.id, usedIds)))) as Array<
          Record<string, unknown>
        >)
      : [];
  const relPathMap = new Map(matRows.map((r) => [String(r.id), String(r.relPath ?? '')]));
  const existingGroupsMap = new Map(
    matRows.map((r) => [
      String(r.id),
      Array.isArray(r.linkedGroups) ? r.linkedGroups.map(String) : [],
    ]),
  );
  const enrichedMaterials = (input.usedMaterials ?? []).map((m) => ({
    id: m.id,
    title: m.title,
    positioning: m.positioning,
    ...(m.relPath || relPathMap.get(m.id) ? { relPath: m.relPath || relPathMap.get(m.id) } : {}),
  }));

  const nowIso = new Date().toISOString();
  const existingLedger = current.overrides.stretchLedger ?? [];

  if (input.target === 'master_and_draft') {
    const latestMaster = await getMaster(userId);
    const provisional = input.provisionalInMaster === true;
    const appendItems: AppendBatchItem[] = [
      {
        section,
        group: header,
        kind: 'header',
        text: header,
        provisional,
        note: provisional ? '基于公司素材生成（待核准）' : '基于公司素材生成并确认',
      },
      ...cleanBullets.map((b) => ({
        section,
        group: header,
        kind: 'bullet' as const,
        text: b.text,
        provisional,
        note: b.defenseTip ? `素材生成 · ${b.defenseTip.slice(0, 60)}` : '基于公司素材生成',
      })),
    ];
    const appended = await appendParagraphs(userId, {
      baseRevision: latestMaster?.revision ?? 0,
      items: appendItems,
    });

    // Auto-bind used materials' linkedGroups to the new experience group
    for (const matId of usedIds) {
      const prevGroups = existingGroupsMap.get(matId) ?? [];
      if (!prevGroups.includes(header)) {
        await updateReferenceMaterial(userId, matId, {
          linkedGroups: [...prevGroups, header],
        }).catch(() => {});
      }
    }

    const synced = await syncDraftWithLatestMaster(userId, draftId, input.expectedRevision, {
      includeProvisional: provisional,
    });
    const bulletFactIds = appended.factIds.slice(1);
    const newLedgerEntries: StretchLedgerEntry[] = cleanBullets.map((b, idx) => ({
      factId: bulletFactIds[idx] ?? stableFactId(section, header, 'bullet', b.text),
      section,
      group: header,
      depth: ledgerDepth,
      original: '（基于公司素材新生成经历）',
      finalText: b.text,
      elaboratedPoints: b.elaboratedPoints,
      ...(b.defenseTip ? { defenseTip: b.defenseTip } : {}),
      usedMaterials: enrichedMaterials,
      decidedAt: nowIso,
      updatedAt: nowIso,
    }));
    const mergedLedger = [
      ...newLedgerEntries,
      ...existingLedger.filter((e) => !newLedgerEntries.some((n) => n.factId === e.factId)),
    ];
    const updatedDraft = await reviseDraft(
      userId,
      draftId,
      {
        pinned: appended.factIds,
        unremoved: appended.factIds,
        stretchLedger: mergedLedger,
      },
      synced?.revision,
    );
    return {
      draft: updatedDraft,
      masterRevision: appended.revision,
      addedCount: cleanBullets.length,
    };
  }

  // draft_only mode: persist inside draft.overrides.added + stretchLedger
  const batchKey = crypto.randomUUID().slice(0, 8);
  const headerItem: ManualItem = {
    id: `manual-exp-${batchKey}-h`,
    section,
    group: header,
    text: header,
    kind: 'header',
    sourceLabel: '公司素材新生成经历',
  };
  const bulletItems: ManualItem[] = cleanBullets.map((b, idx) => ({
    id: `manual-exp-${batchKey}-b${idx}`,
    section,
    group: header,
    text: b.text,
    kind: 'bullet',
    sourceLabel: '公司素材新生成经历',
  }));
  const newLedgerEntries: StretchLedgerEntry[] = cleanBullets.map((b, idx) => ({
    factId: bulletItems[idx].id,
    section,
    group: header,
    depth: ledgerDepth,
    original: '（基于公司素材新生成经历）',
    finalText: b.text,
    elaboratedPoints: b.elaboratedPoints,
    ...(b.defenseTip ? { defenseTip: b.defenseTip } : {}),
    usedMaterials: enrichedMaterials,
    decidedAt: nowIso,
    updatedAt: nowIso,
  }));
  const updatedDraft = await reviseDraft(
    userId,
    draftId,
    {
      added: [headerItem, ...bulletItems],
      stretchLedger: [
        ...newLedgerEntries,
        ...existingLedger.filter((e) => !newLedgerEntries.some((n) => n.factId === e.factId)),
      ],
    },
    input.expectedRevision,
  );
  return {
    draft: updatedDraft,
    addedCount: cleanBullets.length,
  };
}

/** Promotes a liked section/experience from a single job draft into the master resume (A-library). */
export async function promoteDraftSectionToMaster(
  userId: string,
  draftId: string,
  input: {
    section: '项目经历' | '工作经历' | '专业技能' | '个人简介';
    header?: string;
    targetGroup?: string;
    bullets: string[];
  },
): Promise<{ masterRevision: number; addedCount: number }> {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw Object.assign(new Error('稿件不存在'), { status: 404 });

  const cleanBullets = (input.bullets ?? []).map((b) => b.trim()).filter(Boolean);
  if (cleanBullets.length === 0) {
    throw Object.assign(new Error('请至少提供 1 条要收入底稿的要点'), { status: 400 });
  }

  const latestMaster = await getMaster(userId);
  const baseRevision = latestMaster?.revision ?? 0;
  const masterFacts = (latestMaster?.facts ?? []) as Fact[];
  const existingTexts = new Set(masterFacts.map((f) => `${f.section}::${f.group}::${f.text.trim()}`));

  const items: AppendBatchItem[] = [];
  if (input.section === '项目经历' || input.section === '工作经历') {
    const group = (input.targetGroup || input.header || '').trim();
    if (!group) {
      throw Object.assign(new Error('请提供经历标题再收入底稿'), { status: 400 });
    }
    const headerExists = masterFacts.some(
      (f) => f.kind === 'header' && f.section === input.section && f.group === group,
    );
    if (!headerExists && input.header?.trim()) {
      items.push({
        section: input.section,
        group,
        kind: 'header',
        text: input.header.trim(),
        provisional: false,
        note: `从岗位定制稿（${current.company}·${current.jobTitle}）收入底稿`,
      });
    }
    for (const b of cleanBullets) {
      if (existingTexts.has(`${input.section}::${group}::${b}`)) continue;
      items.push({
        section: input.section,
        group,
        kind: 'bullet',
        text: b,
        provisional: false,
        note: `从岗位定制稿（${current.company}·${current.jobTitle}）收入底稿`,
      });
    }
  } else {
    for (const b of cleanBullets) {
      if (existingTexts.has(`${input.section}::${input.section}::${b}`)) continue;
      items.push({
        section: input.section,
        group: input.section,
        kind: 'bullet',
        text: b,
        provisional: false,
        note: `从岗位定制稿（${current.company}·${current.jobTitle}）收入底稿`,
      });
    }
  }

  if (items.length === 0) {
    return { masterRevision: baseRevision, addedCount: 0 };
  }

  const appended = await appendParagraphs(userId, { baseRevision, items });
  return { masterRevision: appended.revision, addedCount: items.length };
}

/** Switches the template of a career draft and updates its backing resume atomically. */
export async function updateDraftTemplate(
  userId: string,
  draftId: string,
  template: string,
  expectedRevision?: number,
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }
  const resume = await resumeRepository.findById(current.resumeId);
  if (!resume) throw new Error('稿件对应的简历不存在');
  await writeDraftState({
    userId,
    draft: current,
    resumeId: current.resumeId,
    sections: (resume.sections ?? []) as ResumeSection[],
    overrides: current.overrides,
    patch: { template },
    resumePatch: { template },
    expectedRevision,
  });
  return getDraft(userId, draftId);
}

/** Generates batch, single-bullet styled, or skill-fusion proposals as pending cards. */
export async function generateDraftProposals(
  userId: string,
  draftId: string,
  params: {
    mode: 'batch' | 'single' | 'skill_fusion';
    factId?: string;
    factIds?: string[];
    style?: Exclude<ProposalStyle, 'batch' | 'skill_fusion' | 'investigate'>;
    rewriteDepth?: RewriteDepth;
    deepReview?: boolean;
    skillName?: string;
    learnedText?: string;
    promptPackId?: string;
    customInstruction?: string;
    directionId?: string;
    contextFactIds?: string[];
    materialIds?: string[];
    includeGlobalSkeleton?: boolean;
    autoRetryOnSevereRisk?: boolean;
    previewPromptOnly?: boolean;
  },
  model?: LanguageModel,
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  const job = await getJob(userId, current.jobId);
  if (!job) throw new Error('岗位不存在');
  const rewriteDepth: RewriteDepth = params.rewriteDepth ?? 'faithful';

  let generated: RewriteProposal[] = [];
  let note = '';

  const directions = params.directionId ? await listTargetDirections(userId) : [];
  const chosenDir = params.directionId
    ? directions.find((d) => d.id === params.directionId || d.key === params.directionId)
    : undefined;
  const directionCtx = chosenDir
    ? {
        key: chosenDir.key,
        name: chosenDir.name,
        focusKeywords: chosenDir.focusKeywords,
        prioritySkills: chosenDir.prioritySkills,
        pitchHint: chosenDir.pitchHint,
      }
    : undefined;

  const allDraftFacts = [...current.facts, ...manualFacts(current.overrides)];

  if (params.mode === 'skill_fusion') {
    generated = await suggestSkillFusionProposals(model, {
      skillName: params.skillName || '新学技能',
      learnedText: params.learnedText || params.skillName || '',
      targetFacts: allDraftFacts,
      job: { company: job.company, title: job.title, jd: job.jd, requirements: job.requirements },
    });
    note = generated.length > 0 ? `已生成 ${generated.length} 条技能融合提案` : '暂无可融合的提案';
  } else if (params.mode === 'single') {
    const fact = allDraftFacts.find((f) => f.id === params.factId);
    if (!fact) throw new Error('找不到要改写的段落');
    const currentPick = current.picks.find((p) => p.factId === fact.id);
    const effectiveFact = currentPick ? { ...fact, text: currentPick.text } : fact;
    const siblingBullets = allDraftFacts
      .filter((f) => f.kind === 'bullet' && f.id !== fact.id && f.group === fact.group)
      .map((f) => current.picks.find((p) => p.factId === f.id)?.text ?? f.text);

    const STYLE_HINTS: Record<'clear' | 'quantify' | 'star' | 'jd', string> = {
      clear: '精炼去冗余，保留核心动作、范围和数字，使其更干脆利落',
      quantify: '突出已有数字、规模、频次或效率结果（绝对不能编造新数字；若原句无数字则强化客观范围与交付物）',
      star: '按 STAR（情境/任务-行动-结果）逻辑梳理因果链，不新增虚构细节',
      jd: '贴合目标岗位 JD 用词与考察重点调整表述，不夸大职责边界',
    };
    const fastOut = await runFastOptimize({
      userId,
      model,
      targetFact: effectiveFact,
      allFacts: allDraftFacts,
      siblingBullets,
      contextFactIds: params.contextFactIds,
      materialIds: params.materialIds,
      clarifications: current.overrides.clarifications,
      promptPackId: params.promptPackId,
      direction: directionCtx,
      jdText: job.jd,
      jobLabel: `${job.company} · ${job.title}`,
      styleHint: params.style ? STYLE_HINTS[params.style] : undefined,
      rewriteDepth,
      customInstruction: params.customInstruction,
      deepReview: params.deepReview,
      includeGlobalSkeleton: params.includeGlobalSkeleton,
      autoRetryOnSevereRisk: params.autoRetryOnSevereRisk,
      previewPromptOnly: params.previewPromptOnly,
    });

    if (params.previewPromptOnly) {
      return {
        draft: current,
        generated: [],
        note: 'Prompt 预览模式',
        previewPrompt: fastOut.previewPrompt,
        estimatedChars: fastOut.estimatedChars,
        promptPackName: fastOut.promptPackName,
        usedMaterials: fastOut.usedMaterials,
      };
    }

    const proposal: RewriteProposal = {
      id: crypto.randomUUID(),
      factId: fact.id,
      style: params.style ?? 'clear',
      rewriteDepth: fastOut.rewriteDepth,
      section: fact.section,
      group: fact.group,
      original: effectiveFact.text,
      suggested: fastOut.suggested,
      reason: fastOut.reason,
      ...(fastOut.elaboratedPoints ? { elaboratedPoints: fastOut.elaboratedPoints } : {}),
      ...(fastOut.defenseTip ? { defenseTip: fastOut.defenseTip } : {}),
      ...(fastOut.reviewerCritique ? { reviewerCritique: fastOut.reviewerCritique } : {}),
      ...(fastOut.interviewQuestion ? { interviewQuestion: fastOut.interviewQuestion } : {}),
      ...(fastOut.claims ? { claims: fastOut.claims } : {}),
      usedMaterials: fastOut.usedMaterials,
      promptPackId: fastOut.promptPackId,
      ...(fastOut.unresolved ? { unresolved: fastOut.unresolved } : {}),
      retriedForRisk: fastOut.retriedForRisk,
      riskFlags: fastOut.riskFlags,
      status: 'pending',
    };
    generated = [proposal];
    note = fastOut.retriedForRisk
      ? '已生成改写提案并自动完成风控纠偏，请审阅后决定是否采纳'
      : `已按「${REWRITE_DEPTH_PRESETS[fastOut.rewriteDepth].label}」生成单句改写提案${params.deepReview ? '（含双轮审稿）' : ''}，请审阅后决定是否采纳`;
  } else {
    if (!model) throw new Error('请先在右上角「设置」中配置模型密钥后再生成改写提案');
    const targetIdSet =
      Array.isArray(params.factIds) && params.factIds.length > 0 ? new Set(params.factIds) : null;
    const quoted = allDraftFacts
      .filter(
        (fact) =>
          fact.kind === 'bullet' &&
          (targetIdSet ? targetIdSet.has(fact.id) : current.picks.some((pick) => pick.factId === fact.id)),
      )
      .map((fact) => {
        const pickedText = current.picks.find((pick) => pick.factId === fact.id)?.text;
        return pickedText ? { ...fact, text: pickedText } : fact;
      });
    const linkedMaterialIds = new Set<string>(params.materialIds ?? []);
    const quotedGroups = Array.from(new Set(quoted.map((q) => q.group).filter(Boolean)));
    for (const grp of quotedGroups) {
      const linkedForGroup = await listMaterialsLinkedToTarget(userId, { group: grp });
      for (const lm of linkedForGroup) linkedMaterialIds.add(lm.id);
    }
    const materials = await loadSelectedMaterials(userId, Array.from(linkedMaterialIds), 6, {
      queryText: job.jd,
    });
    const pack = await resolveEffectivePromptPack(userId, params.promptPackId, directionCtx?.key);
    const depthRuleText = resolveDepthPolicyText(pack, rewriteDepth);
    const outcome = await suggestBatchProposals(model, quoted, job.requirements, {
      rewriteDepth,
      materials,
      depthRuleText,
    });
    generated = outcome.proposals.map((p) => ({
      ...p,
      promptPackId: pack.id,
    }));
    note = outcome.note;
  }

  const existing = current.overrides.proposals ?? [];
  const nextProposals = [
    ...generated,
    ...existing.filter((item) => !generated.some((g) => g.factId === item.factId && item.status === 'pending')),
  ];
  const resume = await resumeRepository.findById(current.resumeId);
  const nextOverrides: Overrides = { ...current.overrides, proposals: nextProposals };
  await writeDraftState({
    userId,
    draft: current,
    resumeId: current.resumeId,
    sections: ((resume?.sections ?? []) as ResumeSection[]),
    overrides: nextOverrides,
    patch: { mode: generated.length > 0 ? 'model' : current.mode },
  });
  return { draft: await getDraft(userId, draftId), generated, note };
}

/**
 * Path B: Investigate a JD requirement against ALL confirmed master facts + company materials.
 * Supports `prepare` (0-token dual recall), `run` (evidence check & single-question clarification),
 * and `answer` (record clarification, optionally save to master, and generate claim-grounded proposal).
 */
export async function investigateDraftRequirement(
  userId: string,
  draftId: string,
  params: {
    phase: 'prepare' | 'run' | 'answer';
    requirementId: string;
    promptPackId?: string;
    directionId?: string;
    manualFactIds?: string[];
    manualMaterialIds?: string[];
    rewriteDepth?: RewriteDepth;
    deepReview?: boolean;
    targetFactId?: string;
    clarificationGroup?: string;
    clarificationQuestion?: string;
    clarificationAnswer?: string;
    clarificationScope?: 'draft_only' | 'saved_to_master';
  },
  model?: LanguageModel,
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  const job = await getJob(userId, current.jobId);
  if (!job) throw new Error('岗位不存在');
  const requirement = job.requirements.find((r) => r.id === params.requirementId);
  if (!requirement) throw new Error('找不到对应的 JD 要求条款');

  const master = await getMaster(userId);
  let masterFacts = (master?.facts as Fact[] | undefined) ?? [];
  const directions = params.directionId ? await listTargetDirections(userId) : [];
  const chosenDir = params.directionId
    ? directions.find((d) => d.id === params.directionId || d.key === params.directionId)
    : undefined;
  const directionCtx = chosenDir
    ? {
        id: chosenDir.id,
        key: chosenDir.key,
        name: chosenDir.name,
        focusKeywords: chosenDir.focusKeywords,
        prioritySkills: chosenDir.prioritySkills,
        pitchHint: chosenDir.pitchHint,
      }
    : undefined;

  if (params.phase === 'prepare') {
    const prep = await prepareInvestigate(userId, current, requirement, {
      masterFacts,
      directionId: chosenDir?.id,
      directionKey: chosenDir?.key,
      manualFactIds: params.manualFactIds,
      manualMaterialIds: params.manualMaterialIds,
      promptPackId: params.promptPackId,
    });
    return { phase: 'prepare' as const, prep, draft: current };
  }

  if (!model) {
    throw Object.assign(new Error('请先在右上角「设置」中配置模型密钥'), { status: 400 });
  }

  let answeredClarification: DraftClarification | undefined;
  let nextMasterRevision: number | undefined;
  let updatedFactsForDraft: Fact[] | undefined;

  if (params.phase === 'answer') {
    const answerText = (params.clarificationAnswer ?? '').trim();
    if (!answerText) throw Object.assign(new Error('请填写补充事实后再继续'), { status: 400 });
    const groupName = (params.clarificationGroup ?? '').trim() || '工作经历';
    const scope = params.clarificationScope === 'saved_to_master' ? 'saved_to_master' : 'draft_only';
    let savedFactId: string | undefined;

    if (scope === 'saved_to_master' && master) {
      const targetFact = masterFacts.find((f) => f.id === params.targetFactId);
      const section = targetFact?.section ?? '工作经历';
      const group = targetFact?.group ?? groupName;
      const appended = await appendParagraph(userId, {
        baseRevision: master.revision,
        section,
        group,
        text: answerText,
        kind: 'bullet',
      });
      nextMasterRevision = appended.revision;
      await triggerDiscoveryRescore(userId);
      const refreshedMaster = await getMaster(userId);
      masterFacts = (refreshedMaster?.facts as Fact[] | undefined) ?? masterFacts;
      const createdFact = masterFacts.find((f) => f.text === answerText && f.group === group);
      savedFactId = createdFact?.id;
      if (createdFact && !current.facts.some((f) => f.id === createdFact.id)) {
        updatedFactsForDraft = [...current.facts, createdFact];
      }
    }

    answeredClarification = {
      id: `clar-${crypto.randomUUID().slice(0, 8)}`,
      requirementId: requirement.id,
      group: groupName,
      question: (params.clarificationQuestion ?? '补充本人真实动作与边界').trim(),
      answer: answerText,
      scope,
      ...(savedFactId ? { savedFactId } : {}),
      answeredAt: new Date().toISOString(),
    };
  }

  // Merge any master facts missing from draft.facts so omitted master experiences can be pinned cleanly upon acceptance
  const existingDraftFactIds = new Set((updatedFactsForDraft ?? current.facts).map((f) => f.id));
  const extraConfirmed = masterFacts.filter(
    (f) => (f.confirmed || f.provisional) && !f.archived && !existingDraftFactIds.has(f.id),
  );
  const mergedDraftFacts = [...(updatedFactsForDraft ?? current.facts), ...extraConfirmed];

  const runResult = await executeInvestigateRun({
    userId,
    model,
    draft: { ...current, facts: mergedDraftFacts },
    requirement,
    masterFacts,
    direction: directionCtx,
    promptPackId: params.promptPackId,
    manualFactIds: params.manualFactIds,
    manualMaterialIds: params.manualMaterialIds,
    rewriteDepth: params.rewriteDepth,
    deepReview: params.deepReview,
    answeredClarification,
    forcedTargetFactId: params.targetFactId,
  });

  const nextClarifications = answeredClarification
    ? [...(current.overrides.clarifications ?? []), answeredClarification]
    : current.overrides.clarifications;

  if (runResult.proposal) {
    const existingProposals = current.overrides.proposals ?? [];
    const nextProposals = [
      runResult.proposal,
      ...existingProposals.filter((p) => !(p.factId === runResult.proposal!.factId && p.status === 'pending')),
    ];
    const resume = await resumeRepository.findById(current.resumeId);
    const nextOverrides: Overrides = {
      ...current.overrides,
      proposals: nextProposals,
      ...(nextClarifications ? { clarifications: nextClarifications } : {}),
    };
    await writeDraftState({
      userId,
      draft: current,
      resumeId: current.resumeId,
      sections: ((resume?.sections ?? []) as ResumeSection[]),
      overrides: nextOverrides,
      patch: {
        mode: 'model',
        ...(mergedDraftFacts.length > current.facts.length ? { facts: mergedDraftFacts } : {}),
      },
    });
  } else if (answeredClarification) {
    const resume = await resumeRepository.findById(current.resumeId);
    await writeDraftState({
      userId,
      draft: current,
      resumeId: current.resumeId,
      sections: ((resume?.sections ?? []) as ResumeSection[]),
      overrides: {
        ...current.overrides,
        clarifications: nextClarifications,
      },
      patch: mergedDraftFacts.length > current.facts.length ? { facts: mergedDraftFacts } : undefined,
    });
  }

  return {
    phase: params.phase,
    outcome: runResult.outcome,
    proposal: runResult.proposal,
    usedMaterials: runResult.usedMaterials,
    nextMasterRevision,
    draft: await getDraft(userId, draftId),
  };
}

/** Applies or rejects one human-reviewed AI proposal without touching other pending items or master text. */
export async function decideDraftProposal(
  userId: string,
  draftId: string,
  params: {
    proposalId: string;
    action: 'accept' | 'edit' | 'reject';
    editedText?: string;
    confirmRisk?: boolean;
    expectedRevision?: number;
  },
) {
  await dbReady;
  const current = await getDraft(userId, draftId);
  if (!current) throw new Error('稿件不存在');
  if (params.expectedRevision !== undefined && params.expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }
  const proposals = current.overrides.proposals ?? [];
  const target = proposals.find((p) => p.id === params.proposalId);
  if (!target) throw new Error('找不到这条改写提案');

  const chosenText = params.action === 'edit' ? (params.editedText ?? '').trim() : target.suggested.trim();
  if (params.action !== 'reject' && !chosenText) throw new Error('采纳的文本不能为空');

  const effectiveRisks =
    params.action === 'edit'
      ? inspectRewriteRisks(target.original, chosenText, { isSkillFusion: target.style === 'skill_fusion' })
      : target.riskFlags;
  const blockingRisks = effectiveRisks.filter((r) => r.code !== 'placeholder_unfilled');

  if (params.action === 'accept' && blockingRisks.length > 0 && params.confirmRisk !== true) {
    const err = new Error('该改写包含事实或口径风险提示，请二次确认后再采纳，或选择手改。') as Error & {
      status: number;
      code: string;
    };
    err.status = 400;
    err.code = 'RISK_CONFIRM_REQUIRED';
    throw err;
  }

  const nextProposals: RewriteProposal[] = proposals.map((p) =>
    p.id === params.proposalId
      ? {
          ...p,
          status: params.action === 'reject' ? 'rejected' : params.action === 'edit' ? 'edited' : 'accepted',
          ...(params.action !== 'reject' ? { finalText: chosenText } : {}),
          decidedAt: new Date().toISOString(),
        }
      : p,
  );

  if (params.action === 'reject') {
    const resume = await resumeRepository.findById(current.resumeId);
    await writeDraftState({
      userId,
      draft: current,
      resumeId: current.resumeId,
      sections: ((resume?.sections ?? []) as ResumeSection[]),
      overrides: { ...current.overrides, proposals: nextProposals },
      expectedRevision: params.expectedRevision,
    });
    return getDraft(userId, draftId);
  }

  // Update Stretch Ledger for 2nd/3rd tier (enrich / elevate); clear when re-accepted under 1st tier (faithful)
  const depth: RewriteDepth = target.rewriteDepth ?? 'faithful';
  const existingLedger = current.overrides.stretchLedger ?? [];
  let nextLedger: StretchLedgerEntry[];
  if (depth === 'enrich' || depth === 'elevate') {
    const usedIds = (target.usedMaterials ?? []).map((m) => m.id).filter(Boolean);
    const matRows =
      usedIds.length > 0
        ? ((await db
            .select()
            .from(careerReferenceMaterials)
            .where(and(eq(careerReferenceMaterials.userId, userId), inArray(careerReferenceMaterials.id, usedIds)))) as Array<
            Record<string, unknown>
          >)
        : [];
    const relPathMap = new Map(matRows.map((r) => [String(r.id), String(r.relPath ?? '')]));
    const entry: StretchLedgerEntry = {
      factId: target.factId,
      group: target.group,
      section: target.section,
      depth,
      original: target.original,
      finalText: chosenText,
      elaboratedPoints: target.elaboratedPoints ?? [],
      ...(target.defenseTip ? { defenseTip: target.defenseTip } : {}),
      usedMaterials: (target.usedMaterials ?? []).map((m) => ({
        id: m.id,
        title: m.title,
        positioning: m.positioning,
        ...(relPathMap.get(m.id) ? { relPath: relPathMap.get(m.id) } : {}),
      })),
      proposalId: target.id,
      decidedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    nextLedger = [entry, ...existingLedger.filter((item) => item.factId !== target.factId)];
  } else {
    nextLedger = existingLedger.filter((item) => item.factId !== target.factId);
  }

  // Ensure the fact is pinned/unremoved and apply the chosen text into edits.
  return reviseDraft(
    userId,
    draftId,
    {
      pinned: [target.factId],
      unremoved: [target.factId],
      edits: { [target.factId]: chosenText },
      proposals: nextProposals,
      stretchLedger: nextLedger,
    },
    params.expectedRevision,
  );
}

// ───────────── finals ─────────────

export async function listFinals(userId: string) {
  await dbReady;
  const rows = (await db.select().from(careerFinals).where(eq(careerFinals.userId, userId)).orderBy(desc(careerFinals.createdAt))) as FinalRow[];
  return rows.map((row) => {
    const content = row.content as FinalContent | undefined;
    const stretchCount = Array.isArray(content?.stretchLedger) ? content.stretchLedger.length : 0;
    return {
      ...row,
      pdfFileName: row.pdfPath ? basename(row.pdfPath) : '',
      stretchCount,
    };
  });
}

export async function getFinal(userId: string, finalId: string) {
  await dbReady;
  const rows = await db.select().from(careerFinals).where(and(eq(careerFinals.id, finalId), eq(careerFinals.userId, userId))).limit(1);
  return rows[0] ?? null;
}

type FinalLike = { company: string; title: string; version: number; createdAt: Date | string };

/** `姓名_公司_岗位_日期_版本`, without the characters Windows and mail clients cannot take. */
export function finalFileName(final: FinalLike, fullName: string, extension: string): string {
  const date = new Date(final.createdAt).toISOString().slice(0, 10).replace(/-/g, '');
  const safe = (text: string) => text.replace(/[\\/:*?"<>|\r\n]+/g, '').trim().slice(0, 40);
  return [fullName, final.company, final.title, date, `v${final.version}`].map(safe).filter(Boolean).join('_') + extension;
}

function fullNameOf(picks: Pick[], facts: Fact[]): string {
  const name = picks.map((pick) => facts.find((fact) => fact.id === pick.factId)).find((fact) => fact?.group === '姓名');
  return name?.text.replace(/^[^：:]+[：:]\s*/, '') ?? '简历';
}

async function renderFinal(resume: unknown) {
  const [{ generateDocxBuffer }, { generateHtml }, { generatePdf }, { countPdfPages }] = await Promise.all([
    import('@/app/api/resume/[id]/export/docx'),
    import('@/app/api/resume/[id]/export/builders'),
    import('@/lib/pdf/generate-pdf'),
    import('./pdf'),
  ]);
  const docx = await generateDocxBuffer(resume as ResumeRow);
  const pdf = await generatePdf(await generateHtml(resume as ResumeRow, true));
  return { docx, pdf, pageCount: await countPdfPages(pdf) };
}

interface FinalContent {
  title: string;
  template: string;
  sections: unknown[];
  /** The theme the files were actually rendered with, so a re-render looks the same. */
  theme?: Record<string, unknown>;
  /**
   * The job description and the company background the draft was written
   * against, frozen as they stood at finalisation. A later edit of the job must
   * not change what an old final says it was written for.
   */
  jd?: string;
  background?: string;
  backgroundStatus?: string;
  /** Where the posting came from, frozen with the draft. */
  jobLink?: string;
  /** When the company background was read, so a later re-run cannot rewrite it. */
  backgroundReadAt?: string;
  /** Frozen Stretch Ledger entries for 2nd/3rd tier rewrites on this finalised resume. */
  stretchLedger?: StretchLedgerEntry[];
  /** Digest of the content at finalisation; equal content finalised twice is the same final. */
  fingerprint: string;
  fullName: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type FinalFingerprintInput = {
  title: string;
  template: string;
  sections: unknown[];
  jd: string;
  /** The company background the draft was written against; empty when research ran short. */
  background?: string;
  backgroundStatus?: string;
  jobLink?: string;
  backgroundReadAt?: string;
  sources: unknown[];
  theme: Record<string, unknown>;
  stretchLedger?: StretchLedgerEntry[];
};

/**
 * Rendering the same draft again must hash the same thing. `resume_sections`
 * rows carry `createdAt`/`updatedAt` (and a row id) that change on every rebuild
 * without changing a word of what is sent; hashing them turned two identical
 * finalisations into two versions. Only content is hashed.
 */
function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'createdAt' || key === 'updatedAt' || key === 'sortOrder') continue;
      out[key] = stripVolatile(item);
    }
    return out;
  }
  return value;
}

/** The digest a final is identified by: text, sources, job, template and theme. */
export function finalizeFingerprint(input: FinalFingerprintInput): string {
  return createHash('sha1')
    .update(
      JSON.stringify({
        title: input.title,
        template: input.template,
        sections: stripVolatile(input.sections),
        jd: input.jd,
        background: input.background ?? '',
        backgroundStatus: input.backgroundStatus ?? '',
        jobLink: input.jobLink ?? '',
        backgroundReadAt: input.backgroundReadAt ?? '',
        sources: stripVolatile(input.sources),
        theme: input.theme,
        ...(input.stretchLedger && input.stretchLedger.length > 0
          ? { stretchLedger: stripVolatile(input.stretchLedger) }
          : {}),
      }),
    )
    .digest('hex');
}

/**
 * One transaction for everything a save touches: compare the version, replace
 * the sections, store the derived wording and bump the draft's `updatedAt`.
 *
 * `updatedAt` is the version token: it is bumped monotonically (never backwards,
 * never equal for two saves), so two windows saving inside the same millisecond
 * cannot both succeed on the same token.
 */
/** Sections come back from the database with an id and go out to the renderer without one. */
function sectionId(section: ResumeSection): string {
  return (section as ResumeSection & { id?: string }).id ?? crypto.randomUUID();
}

async function writeDraftState(params: {
  userId: string;
  draft: { id: string };
  resumeId: string;
  sections: ResumeSection[];
  overrides: Overrides;
  patch?: Record<string, unknown>;
  /** Title, template or theme, written with the sections and only when the revision matches. */
  resumePatch?: Record<string, unknown>;
  /** The revision the caller last saw; a different one is a conflict, not an overwrite. */
  expectedRevision?: number;
}): Promise<number> {
  await dbReady;
  const stamp = db.transaction((tx: {
    select: typeof db.select;
    delete: typeof db.delete;
    insert: typeof db.insert;
    update: typeof db.update;
  }) => {
    const rows = tx
      .select()
      .from(careerDrafts)
      .where(and(eq(careerDrafts.id, params.draft.id), eq(careerDrafts.userId, params.userId)))
      .limit(1)
      .all();
    const current = rows[0];
    if (!current) throw new Error('稿件不存在');
    const stored = current.revision ?? 0;
    if (params.expectedRevision !== undefined && params.expectedRevision !== stored) {
      // Nothing is written: the caller reloads and re-merges instead of losing a change.
      throw new DraftConflictError(current);
    }
    const next = stored + 1;
    tx.delete(resumeSections).where(eq(resumeSections.resumeId, params.resumeId)).run();
    params.sections.forEach((section, index) => {
      tx.insert(resumeSections)
        .values({
          id: sectionId(section),
          resumeId: params.resumeId,
          type: section.type,
          title: section.title,
          sortOrder: index,
          visible: section.visible !== false,
          content: section.content as never,
        })
        .run();
    });
    tx.update(careerDrafts)
      .set({ overrides: params.overrides, revision: next, updatedAt: new Date(), ...(params.patch ?? {}) })
      .where(eq(careerDrafts.id, params.draft.id))
      .run();
    tx.update(resumes)
      .set({ ...(params.resumePatch ?? {}), updatedAt: new Date() })
      .where(eq(resumes.id, params.resumeId))
      .run();
    return next;
  });
  return stamp as number;
}

/**
 * Carries text changed in the full editor back into the draft's per-sentence
 * edits, and writes both places in one transaction.
 *
 * The two editors address different storage: the full editor posts résumé
 * sections, the per-sentence editor posts `overrides`. Before this function the
 * sections were written first and the overrides derived afterwards, so a
 * concurrent save — or a crash between the two writes — left a window where the
 * other editor rebuilt the draft from stale overrides and dropped the change
 * (an edited email came back as the old one; a sentence typed in the full
 * editor disappeared). Now the comparison, both writes and the version bump are
 * one SQLite transaction guarded by the draft's `updatedAt`.
 */

/** The label printed in front of a contact field, on the article itself. */
const FIELD_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['fullName', '姓名'],
  ['jobTitle', '职位'],
  ['email', '邮箱'],
  ['phone', '电话'],
  ['location', '住址'],
  ['jobIntention', '求职意向'],
  ['age', '年龄'],
  ['gender', '性别'],
  ['yearsOfExperience', '工作年限'],
  ['educationLevel', '学历'],
  ['hometown', '籍贯'],
  ['wechat', '微信'],
  ['website', '个人网站'],
  ['politicalStatus', '政治面貌'],
  ['ethnicity', '民族'],
  ['maritalStatus', '婚姻状况'],
];

/** `邮箱：xk@example.com` → `xk@example.com`; a line without a label is itself. */
function fieldValueOf(text: string): string {
  const at = text.search(/[：:]/);
  return (at >= 0 ? text.slice(at + 1) : text).trim();
}

function labelled(group: string, value: string): string {
  return value === '' ? '' : `${group}：${value}`;
}

interface LineAlignment {
  pairs: Array<[number, number]>;
  onlyPrevious: number[];
  onlyNext: number[];
}

/**
 * Lines that came from the draft and lines that came back from the editor, in
 * order. The editor may have inserted, deleted or swapped lines, so identical
 * text wins first, then a similarity floor — never a bare index.
 */
function alignLines(previous: string[], next: string[]): LineAlignment {
  const used = new Set<number>();
  const pairs: Array<[number, number]> = [];
  next.forEach((line, at) => {
    const exact = previous.findIndex((candidate, index) => !used.has(index) && candidate === line);
    if (exact >= 0) {
      used.add(exact);
      pairs.push([exact, at]);
    }
  });
  next.forEach((line, at) => {
    if (pairs.some(([, to]) => to === at)) return;
    let best = -1;
    let bestScore = 0.55;
    previous.forEach((candidate, index) => {
      if (used.has(index)) return;
      const score = similarity(candidate, line);
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
    });
    if (best >= 0) {
      used.add(best);
      pairs.push([best, at]);
    }
  });
  const onlyPrevious = previous.map((_, index) => index).filter((index) => !used.has(index));
  const pairedNext = new Set(pairs.map(([, to]) => to));
  const onlyNext = next.map((_, index) => index).filter((index) => !pairedNext.has(index));
  return { pairs, onlyPrevious, onlyNext };
}

interface SectionSync {
  edits: Record<string, string>;
  headingEdits: Record<string, HeadingEdit>;
  added: ManualItem[];
  removed: Set<string>;
  synced: number;
  skipped: number;
}

function headingSignature(type: string, item: Record<string, unknown>): { display: string; structured: HeadingEdit } {
  if (type === 'work_experience') {
    const company = String(item.company ?? item.org ?? '').trim();
    const position = String(item.position ?? item.role ?? '').trim();
    const startDate = String(item.startDate ?? '').trim();
    const endDate = item.endDate === null ? null : String(item.endDate ?? '').trim() || null;
    const current = Boolean(item.current);
    const display = [position, company].filter(Boolean).join('｜');
    return { display, structured: { company, position, startDate, endDate, current } };
  }
  if (type === 'education') {
    const institution = String(item.institution ?? item.school ?? '').trim();
    const degree = String(item.degree ?? '').trim();
    const field = String(item.field ?? item.major ?? '').trim();
    const startDate = String(item.startDate ?? '').trim();
    const endDate = item.endDate ? String(item.endDate).trim() : null;
    const display = [institution, degree, field].filter(Boolean).join('｜');
    return { display, structured: { institution, degree, field, startDate, endDate } };
  }
  if (type === 'custom') {
    const title = String(item.title ?? item.name ?? '').trim();
    return { display: title, structured: { title } };
  }
  const name = String(item.name ?? item.title ?? '').trim();
  const startDate = String(item.startDate ?? '').trim();
  const endDate = item.endDate ? String(item.endDate).trim() : null;
  return { display: name, structured: { name, startDate, endDate } };
}

/** Reads the shape the renderer emitted for one section (fields, prose, skills or entries). */
function syncOneSection(
  section: ResumeSection,
  previous: ResumeSection | undefined,
  picks: Pick[],
  facts: Map<string, Fact>,
  result: SectionSync,
): void {
  const next = (section.content ?? {}) as Record<string, unknown>;
  const before = (previous?.content ?? {}) as Record<string, unknown>;
  const title = section.title ?? section.type;
  const pickOfGroup = (group: string, kind: 'field' | 'bullet') =>
    picks.find((pick) => {
      const fact = facts.get(pick.factId);
      return fact?.group === group && fact?.kind === kind;
    });

  // Contact block: one value per column, printed without a label by the template.
  if (!Array.isArray(next.items) && !Array.isArray(next.categories) && typeof next.text !== 'string') {
    for (const [key, group] of FIELD_LABELS) {
      if (!(key in next)) continue;
      const pick = pickOfGroup(group, 'field');
      const wanted = String(next[key] ?? '').trim();
      if (pick) {
        if (wanted === fieldValueOf(pick.text)) continue;
        result.edits[pick.factId] = labelled(group, wanted);
        result.synced += 1;
        continue;
      }
      if (key !== 'jobTitle' && wanted !== '' && wanted !== String(before[key] ?? '').trim()) {
        result.added.push({
          id: manualId('基本信息', group, labelled(group, wanted)),
          section: '基本信息',
          group,
          kind: 'field',
          text: labelled(group, wanted),
        });
        result.synced += 1;
      }
    }
    return;
  }

  // Personal summary: one paragraph.
  if (typeof next.text === 'string') {
    const pick = pickOfGroup('个人简介', 'bullet') ?? picks.find((candidate) => facts.get(candidate.factId)?.group === '个人简介');
    if (!pick) return;
    const wanted = next.text.trim();
    if (wanted !== (typeof before.text === 'string' ? before.text.trim() : pick.text.trim())) {
      result.edits[pick.factId] = wanted;
      result.synced += 1;
    }
    return;
  }

  // Skills: one line per category, `名称：条目，条目`.
  if (Array.isArray(next.categories)) {
    const skills = picks.filter((pick) => {
      const fact = facts.get(pick.factId);
      return fact?.group === '专业技能';
    });
    const previousCategories = Array.isArray(before.categories) ? (before.categories as Array<Record<string, unknown>>) : [];
    const seen = new Set<string>();
    for (const raw of next.categories) {
      if (!isRecord(raw)) continue;
      const name = String(raw.name ?? '').trim();
      // The renderer calls this list `skills`; older payloads said `items`.
      const source = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.skills) ? raw.skills : [];
      const items = source.map((item) => String(item).trim()).filter(Boolean);
      if (!name) continue;
      const pick = skills.find((candidate) => !seen.has(candidate.factId) && fieldValueOf(candidate.text).startsWith(name))
        ?? skills.find((candidate) => !seen.has(candidate.factId) && candidate.text.includes(name));
      const line = `${name}：${items.join(items.some((item) => item.includes('，') || item.includes('、')) ? '' : '、')}`;
      if (pick) {
        seen.add(pick.factId);
        const wasKnown = previousCategories.some((category) => String(category.name ?? '').trim() === name);
        if (wasKnown && pick.text.trim() !== line) {
          result.edits[pick.factId] = line;
          result.synced += 1;
        }
        continue;
      }
      result.added.push({ id: manualId(title, '专业技能', line), section: title, group: '专业技能', text: line });
    }
    for (const pick of skills) if (!seen.has(pick.factId)) result.removed.add(pick.factId);
    return;
  }

  // Custom sections (e.g. 荣誉奖项, 项目说明): body text lives in `item.description`,
  // and item.id may be a synthetic `custom-0` when a group had only bullets and no header fact.
  if (section.type === 'custom' && Array.isArray(next.items)) {
    const previousItems = Array.isArray(before.items) ? (before.items as Array<Record<string, unknown>>) : [];
    const nextItems = next.items as Array<Record<string, unknown>>;
    const sectionPicks = picks.filter((pick) => facts.get(pick.factId)?.section === title);
    const availableGroups = [
      ...new Set(sectionPicks.map((pick) => facts.get(pick.factId)?.group ?? '').filter(Boolean)),
    ];

    if (section.visible === false || nextItems.length === 0) {
      for (const pick of sectionPicks) {
        result.removed.add(pick.factId);
      }
      if (sectionPicks.length > 0 || previousItems.length > 0) result.synced += 1;
      return;
    }

    const keptGroups = new Set<string>();
    nextItems.forEach((raw, idx) => {
      if (!isRecord(raw)) return;
      const headingId = typeof raw.id === 'string' ? raw.id : '';
      const heading = headingId ? facts.get(headingId) : undefined;
      const beforeItem =
        previousItems.find((item) => headingId && String(item.id ?? '') === headingId) ??
        previousItems[idx];
      const rawTitle = String(raw.title ?? raw.name ?? '').trim();
      const beforeTitle = beforeItem ? String(beforeItem.title ?? beforeItem.name ?? '').trim() : '';

      const matchedGroup =
        heading?.group ??
        availableGroups.find(
          (g) =>
            !keptGroups.has(g) &&
            ((beforeTitle && g === beforeTitle) || (rawTitle && g === rawTitle)),
        ) ??
        (beforeItem ? availableGroups[idx] : undefined) ??
        (rawTitle || title);

      keptGroups.add(matchedGroup);

      if (heading && beforeItem && rawTitle !== beforeTitle) {
        if (rawTitle) result.edits[heading.id] = rawTitle;
        result.headingEdits[heading.id] = { title: rawTitle };
        result.synced += 1;
      }

      const bullets = sectionPicks.filter((pick) => {
        const fact = facts.get(pick.factId);
        return fact?.group === matchedGroup && fact?.kind === 'bullet';
      });
      const descLines =
        typeof raw.description === 'string'
          ? raw.description
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
          : [];
      const hlLines = Array.isArray(raw.highlights)
        ? raw.highlights.map((line) => String(line).trim()).filter(Boolean)
        : [];
      const nextLines = descLines.length > 0 ? descLines : hlLines;

      const { pairs, onlyPrevious, onlyNext } = alignLines(
        bullets.map((pick) => pick.text.trim()),
        nextLines,
      );
      for (const [from, to] of pairs) {
        if (bullets[from].text.trim() === nextLines[to]) continue;
        result.edits[bullets[from].factId] = nextLines[to];
        result.synced += 1;
      }
      for (const rmIdx of onlyPrevious) {
        result.removed.add(bullets[rmIdx].factId);
        result.synced += 1;
      }
      for (const addIdx of onlyNext) {
        const text = nextLines[addIdx];
        if (!text) continue;
        result.added.push({
          id: manualId(title, matchedGroup, text),
          section: title,
          group: matchedGroup,
          text,
        });
        result.synced += 1;
      }
    });

    for (const pick of sectionPicks) {
      const fact = facts.get(pick.factId);
      if (fact && !keptGroups.has(fact.group)) {
        result.removed.add(pick.factId);
        result.synced += 1;
      }
    }
    return;
  }

  // Entries: a heading line plus its bullets.
  const previousItems = Array.isArray(before.items) ? (before.items as Array<Record<string, unknown>>) : [];
  const nextItems = Array.isArray(next.items) ? (next.items as Array<Record<string, unknown>>) : [];
  const previousIds = new Set(previousItems.map((item) => String(item.id ?? '')));
  for (const raw of nextItems) {
    if (!isRecord(raw)) continue;
    const headingId = typeof raw.id === 'string' ? raw.id : '';
    const heading = headingId ? facts.get(headingId) : undefined;
    if (!heading) {
      result.skipped += 1;
      continue;
    }
    const beforeItem = previousItems.find((item) => String(item.id ?? '') === String(raw.id ?? ''));
    const nextHeading = headingSignature(section.type, raw);
    const beforeHeading = beforeItem ? headingSignature(section.type, beforeItem) : null;
    if (
      beforeItem &&
      beforeHeading &&
      previousIds.has(headingId) &&
      JSON.stringify(nextHeading.structured) !== JSON.stringify(beforeHeading.structured)
    ) {
      if (nextHeading.display) result.edits[headingId] = nextHeading.display;
      result.headingEdits[headingId] = nextHeading.structured;
      result.synced += 1;
    }
    const bullets = picks.filter((pick) => {
      const fact = facts.get(pick.factId);
      return fact?.group === heading.group && fact?.kind === 'bullet';
    });
    const nextLines = Array.isArray(raw.highlights) ? raw.highlights.map((line) => String(line).trim()).filter(Boolean) : [];
    const { pairs, onlyPrevious, onlyNext } = alignLines(bullets.map((pick) => pick.text.trim()), nextLines);
    for (const [from, to] of pairs) {
      if (bullets[from].text.trim() === nextLines[to]) continue;
      result.edits[bullets[from].factId] = nextLines[to];
      result.synced += 1;
    }
    for (const index of onlyPrevious) result.removed.add(bullets[index].factId);
    for (const index of onlyNext) {
      const text = nextLines[index];
      if (!text) continue;
      result.added.push({ id: manualId(title, heading.group, text), section: title, group: heading.group, text });
      result.synced += 1;
    }
  }
  // An entry removed wholesale takes its paragraphs with it.
  const keptIds = new Set(nextItems.map((item) => String(item.id ?? '')));
  for (const item of previousItems) {
    const headingId = String(item.id ?? '');
    if (!headingId || keptIds.has(headingId)) continue;
    result.removed.add(headingId);
    for (const pick of picks) {
      const fact = facts.get(pick.factId);
      if (fact && fact.group === (facts.get(headingId)?.group ?? '\u0000') && fact.kind === 'bullet') result.removed.add(pick.factId);
    }
  }
}

/** Compares the sections the editor posted with the ones the draft rendered. */
function syncFromSections(
  previous: ResumeSection[],
  next: ResumeSection[],
  picks: Pick[],
  facts: Map<string, Fact>,
  overrides: Overrides,
): SectionSync {
  const result: SectionSync = { edits: {}, headingEdits: {}, added: [], removed: new Set(overrides.removed ?? []), synced: 0, skipped: 0 };
  const matched = new Set<string>();
  // Match on the title first: 工作经历 and 实习经历 share one type, and pairing
  // the wrong one marks every duty of the other as deleted.
  for (const section of next) {
    const before =
      previous.find((candidate) => candidate.title === section.title && !matched.has(sectionId(candidate)))
      ?? previous.find((candidate) => candidate.type === section.type && !matched.has(sectionId(candidate)));
    if (before) matched.add(sectionId(before));
    syncOneSection(section, before, picks, facts, result);
  }
  for (const section of previous) {
    if (matched.has(sectionId(section))) continue;
    for (const pick of picks) {
      const fact = facts.get(pick.factId);
      if (fact && fact.section === (section.title ?? section.type)) result.removed.add(pick.factId);
    }
  }
  return result;
}

export async function syncDraftEditsFromSections(
  userId: string,
  resumeId: string,
  sections: ResumeSection[],
  expectedRevision?: number,
  resumePatch?: Record<string, unknown>,
): Promise<{ synced: number; skipped: number; updatedAt?: string; revision?: number }> {
  await dbReady;
  const rows = await db
    .select()
    .from(careerDrafts)
    .where(and(eq(careerDrafts.userId, userId), eq(careerDrafts.resumeId, resumeId)))
    .limit(1);
  const draft = rows[0];
  if (!draft) return { synced: 0, skipped: 0 };
  const previous = await db.select().from(resumeSections).where(eq(resumeSections.resumeId, resumeId)).orderBy(resumeSections.sortOrder);
  const picks = draft.picks as Pick[];
  const overrides = draft.overrides as Overrides;
  const facts = new Map([...(draft.facts as Fact[]), ...manualFacts(overrides)].map((fact) => [fact.id, fact] as const));
  const result = syncFromSections(previous as ResumeSection[], sections, picks, facts, overrides);

  // A manual sentence still visible somewhere stays; one that is gone was deleted.
  const visible = new Set<string>();
  const collect = (list: ResumeSection[]) => {
    for (const section of list) {
      const content = section.content as { items?: Array<{ highlights?: unknown; description?: unknown }> };
      for (const item of content?.items ?? []) {
        if (typeof item?.description === 'string') {
          for (const line of item.description.split(/\r?\n/)) {
            if (line.trim()) visible.add(line.trim());
          }
        }
        if (!Array.isArray(item?.highlights)) continue;
        for (const line of item.highlights) if (typeof line === 'string') visible.add(line.trim());
      }
      const fields = content as Record<string, unknown>;
      for (const value of Object.values(fields)) if (typeof value === 'string') visible.add(value.trim());
    }
  };
  collect(sections);
  const addedById = new Map<string, ManualItem>();
  for (const item of overrides.added ?? []) {
    if (item.kind === 'header') {
      const hasChild = (overrides.added ?? []).some(
        (b) => b.id !== item.id && b.group === item.group && visible.has(b.text.trim()),
      );
      if (hasChild || visible.has(item.text.trim())) addedById.set(item.id, item);
    } else if (
      (item.kind === 'field' && visible.has(fieldValueOf(item.text))) ||
      visible.has(item.text.trim()) ||
      result.added.some((next) => next.id === item.id)
    ) {
      addedById.set(item.id, item);
    }
  }
  for (const item of result.added) addedById.set(item.id, item);
  const updatedPicks = picks.map((pick) => {
    const edited = result.edits[pick.factId];
    return edited !== undefined ? { ...pick, text: edited } : pick;
  });
  const merged: Overrides = {
    ...overrides,
    edits: { ...overrides.edits, ...result.edits },
    headingEdits: { ...(overrides.headingEdits ?? {}), ...result.headingEdits },
    added: [...addedById.values()],
    removed: [...result.removed],
  };
  const stamp = await writeDraftState({
    userId,
    draft,
    resumeId,
    sections,
    overrides: merged,
    patch: { picks: updatedPicks },
    expectedRevision,
    resumePatch,
  });
  return { synced: result.synced, skipped: result.skipped, updatedAt: new Date().toISOString(), revision: stamp };
}

/**
 * The résumé editor's save: sections, derived wording and the version bump in
 * one transaction, so the per-sentence editor can never rebuild from a draft
 * that has the old contact detail or miss a sentence typed here.
 */
export async function saveEditorSections(
  userId: string,
  resumeId: string,
  sections: ResumeSection[],
  expectedRevision?: number,
  resumePatch?: Record<string, unknown>,
): Promise<{ synced: number; skipped: number; updatedAt: string; revision: number } | null> {
  const synced = await syncDraftEditsFromSections(userId, resumeId, sections, expectedRevision, resumePatch);
  if (!synced.updatedAt || synced.revision === undefined) return null;
  return { synced: synced.synced, skipped: synced.skipped, updatedAt: synced.updatedAt, revision: synced.revision };
}


/** Stable id for a sentence that exists only in this draft: same text, same entry, same id. */
export function manualId(section: string, group: string, text: string): string {
  const digest = createHash('sha1').update(`${section}\u0000${group}\u0000${text.trim()}`).digest('hex').slice(0, 12);
  return `manual-${digest}`;
}

/** A résumé-shaped object rebuilt from what a final froze, for rendering it again. */
function finalResume(final: { id: string; content: FinalContent; createdAt: Date }, draftId: string, userId: string): ResumeRow {
  return {
    id: draftId,
    userId,
    title: final.content.title,
    template: final.content.template,
    themeConfig: final.content.theme ?? THEME_CONFIG,
    isDefault: false,
    language: 'zh',
    shareToken: null,
    isPublic: false,
    sharePassword: null,
    viewCount: 0,
    createdAt: final.createdAt,
    updatedAt: final.createdAt,
    sections: final.content.sections,
  } as unknown as ResumeRow;
}

/**
 * Freezes a version as sent. Finalising the same draft again with unchanged
 * content returns the final already made, so a double click cannot create two
 * versions; a deliberate re-finalise after an edit makes the next version.
 */
export interface UnfilledPlaceholderItem {
  factId?: string;
  group?: string;
  text: string;
  placeholders: string[];
}

export class PlaceholderBlockingError extends Error {
  status = 400;
  code = 'PLACEHOLDER_UNFILLED';
  unfilledPlaceholders: UnfilledPlaceholderItem[];
  constructor(items: UnfilledPlaceholderItem[]) {
    super(
      `草稿正文中仍有 ${items.length} 处待手工核填的数字占位符（如 ${items[0]?.placeholders[0] ?? '[建议核填量级: XX%]'}），请替换为真实或确认后的合理量级后再定稿。`,
    );
    this.name = 'PlaceholderBlockingError';
    this.unfilledPlaceholders = items;
  }
}

export class ProvisionalConfirmationError extends Error {
  status = 400;
  code = 'PROVISIONAL_CONFIRM_REQUIRED';
  unconfirmedItems: UnconfirmedDraftItem[];
  constructor(items: UnconfirmedDraftItem[]) {
    super(`这份稿件还有 ${items.length} 条未核准、暂用或 3 档升维重构的内容，请逐条核对或二次确认后再定稿。`);
    this.name = 'ProvisionalConfirmationError';
    this.unconfirmedItems = items;
  }
}

function collectPlaceholderStrings(value: unknown, out: string[]) {
  if (typeof value === 'string') {
    const hits = findMetricPlaceholders(value);
    if (hits.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPlaceholderStrings(item, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) collectPlaceholderStrings(v, out);
  }
}

function scanDraftUnfilledPlaceholders(sections: ResumeSection[], picks: Pick[], facts: Fact[]): UnfilledPlaceholderItem[] {
  const items: UnfilledPlaceholderItem[] = [];
  const seenTexts = new Set<string>();
  const factGroupMap = new Map(facts.map((f) => [f.id, f.group]));
  for (const pick of picks) {
    const hits = findMetricPlaceholders(pick.text);
    if (hits.length > 0) {
      seenTexts.add(pick.text.trim());
      items.push({ factId: pick.factId, group: factGroupMap.get(pick.factId), text: pick.text, placeholders: hits });
    }
  }
  const rawStrings: string[] = [];
  collectPlaceholderStrings(sections, rawStrings);
  for (const str of rawStrings) {
    const trimmed = str.trim();
    if (!trimmed || seenTexts.has(trimmed)) continue;
    seenTexts.add(trimmed);
    items.push({ text: trimmed, placeholders: findMetricPlaceholders(trimmed) });
  }
  return items;
}

export async function finalizeDraft(
  userId: string,
  draftId: string,
  options: { confirmProvisional?: boolean } = {},
): Promise<FinalRecord & { fileName: string }> {
  await dbReady;
  const draft = await getDraft(userId, draftId);
  if (!draft) throw new Error('稿件不存在');
  const resume = await resumeRepository.findById(draft.resumeId);
  if (!resume) throw new Error('稿件对应的简历不存在');
  const initialSections = (resume.sections as ResumeSection[]).filter((section) => section.visible !== false);
  const job = await getJob(userId, draft.jobId);
  // The full editor writes sections; the sentence editor writes picks. Freeze
  // both onto the same revision before anything is rendered or hashed, so
  // "source list" and "file" cannot describe two different drafts.
  await syncDraftEditsFromSections(userId, draft.resumeId, initialSections);
  const syncedResume = (await resumeRepository.findById(draft.resumeId)) ?? resume;
  const sections = (syncedResume.sections as ResumeSection[]).filter((section) => section.visible !== false);
  const frozen = (await getDraft(userId, draftId)) ?? draft;

  const placeholderHits = scanDraftUnfilledPlaceholders(sections, frozen.picks, frozen.facts);
  if (placeholderHits.length > 0) {
    throw new PlaceholderBlockingError(placeholderHits);
  }

  const activePickIds = new Set(frozen.picks.map((p) => p.factId));
  const activeStretch: StretchLedgerEntry[] = (frozen.overrides.stretchLedger ?? [])
    .filter((entry) => activePickIds.has(entry.factId))
    .map((entry) => {
      const currentText = frozen.picks.find((p) => p.factId === entry.factId)?.text ?? entry.finalText;
      return { ...entry, finalText: currentText };
    });

  const existingUnconfirmedIds = new Set(frozen.unconfirmedItems.map((i) => i.factId));
  const elevateGateItems: UnconfirmedDraftItem[] = activeStretch
    .filter((e) => e.depth === 'elevate' && !existingUnconfirmedIds.has(e.factId))
    .map((e) => ({
      factId: e.factId,
      section: e.section || '工作经历',
      group: e.group,
      text: e.finalText,
      status: 'elevated',
      note: e.defenseTip
        ? `3档升维 · 圆场口径：${e.defenseTip.slice(0, 90)}`
        : '3档升维重构条目：请确认已理解嫁接机制与面试圆场底牌后放行定稿',
    }));

  const gateItems = [...frozen.unconfirmedItems, ...elevateGateItems];
  if (gateItems.length > 0 && options.confirmProvisional !== true) {
    throw new ProvisionalConfirmationError(gateItems);
  }
  const sources = frozen.picks.map((pick) => ({
    factId: pick.factId,
    text: pick.text,
    original: pick.original,
    sources: frozen.facts.find((fact) => fact.id === pick.factId)?.sources ?? [],
    requirementIds: pick.requirementIds,
  }));
  const theme = (syncedResume.themeConfig ?? {}) as Record<string, unknown>;
  // What was sent is the text, where it came from, the job it was written for,
  // the template and the theme the files were made with. Hashing all of it
  // makes "the same content" mean the same files, not just the same lines.
  // Read from the draft's own snapshot. Re-researching the company later must
  // not change what an old draft says it was written against, and finalising an
  // old draft as it stands has to use the evidence of that moment.
  const snapshot = (frozen.snapshot ?? {}) as { jd?: string; jobLink?: string; background?: string; backgroundStatus?: string; backgroundReadAt?: string };
  const jd = snapshot.jd ?? job?.jd ?? '';
  const jobLink = snapshot.jobLink ?? job?.link ?? '';
  const backgroundReadAt = snapshot.backgroundReadAt ?? job?.research?.readAt ?? '';
  const background = snapshot.background ?? (job?.research?.status === 'official' ? job.research.background : '');
  // Why the background is empty is part of the record: "no research" and
  // "research said nothing" lead to different reading of the draft.
  const backgroundStatus = snapshot.backgroundStatus ?? job?.research?.status ?? 'skipped';
  const fingerprint = finalizeFingerprint({
    title: syncedResume.title,
    template: syncedResume.template,
    sections,
    jd,
    background,
    backgroundStatus,
    jobLink,
    backgroundReadAt,
    sources,
    theme,
    ...(activeStretch.length > 0 ? { stretchLedger: activeStretch } : {}),
  });
  const previous = (await listFinals(userId) as FinalRow[]).find((row) => row.draftId === draftId);
  if (previous && (previous.content as FinalContent).fingerprint === fingerprint) {
    const base = finalFileName(previous, (previous.content as FinalContent).fullName, '');
    return { ...(previous as unknown as FinalRecord), fileName: base };
  }

  const siblings = (await listFinals(userId) as FinalRow[]).filter((row) => row.jobId === draft.jobId);
  const version = Math.max(0, ...siblings.map((row) => row.version)) + 1;
  const id = crypto.randomUUID();
  const fullName = fullNameOf(frozen.picks, frozen.facts);
  const content: FinalContent = {
    title: syncedResume.title,
    template: syncedResume.template,
    sections,
    fingerprint,
    fullName,
    theme,
    jd,
    background,
    backgroundStatus,
    jobLink,
    backgroundReadAt,
    ...(activeStretch.length > 0 ? { stretchLedger: activeStretch } : {}),
  };
  const { docx, pdf, pageCount } = await renderFinal({ ...syncedResume, sections, themeConfig: theme } as typeof syncedResume);
  const dir = exportsDir();
  const docxPath = join(dir, `${id}.docx`);
  const pdfPath = join(dir, `${id}.pdf`);
  // Order matters: stage both files, commit the row, then move the files into
  // place. If the database refuses the row, nothing was renamed and the staged
  // files are removed; if a rename fails, the row is taken back out. A failed
  // attempt therefore leaves no orphan files and no half-final, and the old
  // finals are never touched.
  const staged: string[] = [];
  const cleanupStaged = () => {
    for (const temp of staged) {
      try {
        unlinkSync(temp);
      } catch {
        // already moved or never written
      }
    }
  };
  for (const [target, bytes] of [[docxPath, docx], [pdfPath, pdf]] as const) {
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, bytes);
    staged.push(temp);
  }
  const row = {
    id,
    userId,
    draftId,
    jobId: draft.jobId,
    version,
    fingerprint,
    company: draft.company,
    title: draft.jobTitle,
    jd: job?.jd ?? '',
    content,
    sources,
    docxPath,
    pdfPath,
    pageCount,
    createdAt: now(),
  };
  // Two clicks in the same instant both reach this point with the same
  // fingerprint. The unique index on (draft_id, fingerprint) decides which one
  // becomes the row; the loser cleans its staged files and answers with the
  // winner, so the caller never sees two versions of the same content.
  let inserted = 0;
  try {
    const result = await db
      .insert(careerFinals)
      .values(row)
      .onConflictDoNothing({ target: [careerFinals.draftId, careerFinals.fingerprint] })
      .run();
    inserted = Number(result?.changes ?? 0);
  } catch (error) {
    cleanupStaged();
    throw error;
  }
  if (inserted === 0) {
    cleanupStaged();
    const [existing] = await db
      .select()
      .from(careerFinals)
      .where(and(eq(careerFinals.draftId, draftId), eq(careerFinals.fingerprint, fingerprint)))
      .limit(1);
    if (!existing) throw new Error('同一份内容已经在定稿中被占用，但找不到那条定稿。');
    const existingContent = existing.content as FinalContent;
    return { ...(existing as unknown as FinalRecord), fileName: finalFileName(existing, existingContent.fullName, '') };
  }
  try {
    renameSync(staged[0], docxPath);
    renameSync(staged[1], pdfPath);
  } catch (error) {
    cleanupStaged();
    await db.delete(careerFinals).where(eq(careerFinals.id, id));
    throw error;
  }
  return { ...(row as unknown as FinalRecord), fileName: finalFileName(row, fullName, '') };
}

export async function getFinalFile(
  userId: string,
  finalId: string,
  format: 'docx' | 'pdf' | 'png' | 'jpg',
  sectionIds?: string[],
): Promise<{ bytes: Buffer; fileName: string }> {
  if (format === 'png' || format === 'jpg') {
    const pdfResult = await getFinalFile(userId, finalId, 'pdf', sectionIds);
    const { renderPdfToImage } = await import('./image-resume');
    const rendered = await renderPdfToImage(pdfResult.bytes, { format });
    return {
      bytes: rendered.bytes,
      fileName: pdfResult.fileName.replace(/\.pdf$/i, `.${format}`),
    };
  }
  const final = await getFinal(userId, finalId);
  if (!final) throw new Error('定稿不存在');
  const content = final.content as FinalContent;
  const cleanSections = (sectionIds ?? []).map((s) => s.trim()).filter(Boolean);
  if (cleanSections.length > 0) {
    const wanted = new Set(cleanSections);
    const filtered = (content.sections as Array<{ id?: string; type?: string }>).filter(
      (section) => (section.id && wanted.has(section.id)) || (section.type && wanted.has(section.type)),
    );
    const subsetResume = finalResume(
      { ...final, content: { ...content, sections: filtered.length > 0 ? filtered : content.sections } },
      final.draftId,
      userId,
    );
    const rendered = await renderFinal(subsetResume);
    const bytes = format === 'docx' ? rendered.docx : rendered.pdf;
    return { bytes, fileName: finalFileName(final, content.fullName, `_节选.${format}`) };
  }
  const storedPath = format === 'docx' ? final.docxPath : final.pdfPath;
  const currentDirPath = join(exportsDir(), basename(storedPath || `${final.id}.${format}`));
  let bytes: Buffer;
  if (existsSync(currentDirPath)) {
    bytes = readFileSync(currentDirPath);
  } else if (storedPath && existsSync(storedPath)) {
    bytes = readFileSync(storedPath);
  } else {
    // The file was moved or deleted (e.g. opened from another folder/machine):
    // render it again from the frozen content into the active exports dir.
    const rendered = await renderFinal(finalResume(final, final.draftId, userId));
    bytes = format === 'docx' ? rendered.docx : rendered.pdf;
    writeFileSync(currentDirPath, bytes);
  }
  return { bytes, fileName: finalFileName(final, content.fullName, format === 'docx' ? '.docx' : '.pdf') };
}

// ───────────── mock interview from a final ─────────────

export interface FocusBullet {
  section?: string;
  group?: string;
  text: string;
}

async function buildStretchInterviewFocus(
  userId: string,
  ledger: StretchLedgerEntry[] | undefined,
): Promise<StretchInterviewItem[] | undefined> {
  if (!ledger || ledger.length === 0) return undefined;
  const allMaterialIds = Array.from(
    new Set(ledger.flatMap((e) => (e.usedMaterials ?? []).map((m) => m.id)).filter(Boolean)),
  );
  const loadedMaterials =
    allMaterialIds.length > 0
      ? await loadSelectedMaterials(userId, allMaterialIds, 6, {
          queryText: ledger.map((e) => e.finalText).join(' '),
        })
      : [];
  const matMap = new Map(loadedMaterials.map((m) => [m.id, m]));
  return ledger.slice(0, 6).map((e) => ({
    factId: e.factId,
    section: e.section || '工作经历',
    group: e.group,
    depth: e.depth === 'elevate' ? 'elevate' : 'enrich',
    original: e.original,
    finalText: e.finalText,
    elaboratedPoints: e.elaboratedPoints ?? [],
    ...(e.defenseTip ? { defenseTip: e.defenseTip } : {}),
    materialSnippets: (e.usedMaterials ?? [])
      .map((m) => {
        const loaded = matMap.get(m.id);
        return {
          id: m.id,
          title: m.title,
          positioning: m.positioning,
          snippet: loaded?.contentSnippet || loaded?.summary || '',
        };
      })
      .filter((s) => s.title)
      .slice(0, 3),
  }));
}

/** Starts practice from a final: the interviewer reads the résumé exactly as it was sent. */
export async function startInterview(
  userId: string,
  finalId: string,
  interviewers: InterviewerConfig[],
  focusBullet?: FocusBullet,
  options: { focusStretch?: boolean } = {},
): Promise<{ sessionId: string }> {
  await dbReady;
  const final = await getFinal(userId, finalId);
  if (!final) throw new Error('定稿不存在');
  if (!interviewers?.length) throw new Error('请选择至少一位面试官');
  const finalContent = final.content as FinalContent;
  const stretchFocus =
    options.focusStretch !== false
      ? await buildStretchInterviewFocus(userId, finalContent.stretchLedger)
      : undefined;
  const sessionId = crypto.randomUUID();
  await db.insert(interviewSessions).values({
    id: sessionId,
    userId,
    resumeId: null,
    careerFinalId: finalId,
    resumeSnapshot: finalContent.sections,
    jobDescription: final.jd,
    jobTitle: `${final.company} ${final.title}`,
    selectedInterviewers: interviewers,
  } as never);
  for (const [index, interviewer] of interviewers.entries()) {
    const config: InterviewerConfig = {
      ...interviewer,
      ...(index === 0 && focusBullet ? { focusBullet } : {}),
      ...(stretchFocus && stretchFocus.length > 0 ? { stretchFocus } : {}),
    };
    await interviewRepository.createRound({ sessionId, interviewerType: interviewer.type, interviewerConfig: config as never, sortOrder: index });
  }
  return { sessionId };
}

/** Starts focused single-bullet or live-draft mock practice directly from the 3-column workbench. */
export async function startDraftInterview(
  userId: string,
  draftId: string,
  interviewers: InterviewerConfig[],
  focusBullet?: FocusBullet,
  options: { focusStretch?: boolean } = {},
): Promise<{ sessionId: string }> {
  await dbReady;
  const draft = await getDraft(userId, draftId);
  if (!draft) throw new Error('稿件不存在');
  if (!interviewers?.length) throw new Error('请选择至少一位面试官');
  const job = await getJob(userId, draft.jobId);
  const resume = await resumeRepository.findById(draft.resumeId);
  const sections = ((resume?.sections ?? buildSections(draft.facts, draft.picks, draft.jobTitle, draft.overrides)) as ResumeSection[]).filter(
    (s) => s.visible !== false,
  );
  const activePickIds = new Set(draft.picks.map((p) => p.factId));
  const activeLedger = (draft.overrides.stretchLedger ?? []).filter((e) => activePickIds.has(e.factId));
  const stretchFocus =
    options.focusStretch !== false
      ? await buildStretchInterviewFocus(userId, activeLedger)
      : undefined;
  const sessionId = crypto.randomUUID();
  await db.insert(interviewSessions).values({
    id: sessionId,
    userId,
    resumeId: draft.resumeId,
    careerFinalId: null,
    resumeSnapshot: sections,
    jobDescription: (draft.snapshot as { jd?: string })?.jd ?? job?.jd ?? '',
    jobTitle: `${draft.company} ${draft.jobTitle}`,
    selectedInterviewers: interviewers,
  } as never);
  for (const [index, interviewer] of interviewers.entries()) {
    const config: InterviewerConfig = {
      ...interviewer,
      ...(index === 0 && focusBullet ? { focusBullet } : {}),
      ...(stretchFocus && stretchFocus.length > 0 ? { stretchFocus } : {}),
    };
    await interviewRepository.createRound({ sessionId, interviewerType: interviewer.type, interviewerConfig: config as never, sortOrder: index });
  }
  return { sessionId };
}

// ───────────── master résumé direct export (whole or multi-select) ─────────────

/** Selects master facts for whole-resume or section/bullet subset export, preserving section headers for picked bullets. */
export function filterFactsForExport(
  facts: Fact[],
  options: { sections?: string[]; factIds?: string[] } = {},
): Fact[] {
  const active = facts.filter((f) => !f.archived);
  const pickedIds = new Set((options.factIds ?? []).map((s) => s.trim()).filter(Boolean));
  const pickedSections = new Set((options.sections ?? []).map((s) => s.trim()).filter(Boolean));

  if (pickedIds.size > 0) {
    const selectedGroups = new Set<string>();
    for (const f of active) {
      if (pickedIds.has(f.id)) {
        selectedGroups.add(`${f.section}\u0000${f.group}`);
      }
    }
    return active.filter((f) => {
      if (pickedIds.has(f.id)) return true;
      if (f.kind === 'header' && selectedGroups.has(`${f.section}\u0000${f.group}`)) return true;
      return false;
    });
  }

  if (pickedSections.size > 0) {
    return active.filter((f) => pickedSections.has(f.section));
  }

  return active;
}

function formatMasterMarkdown(selectedFacts: Fact[]): string {
  const lines: string[] = [];
  let lastSection = '';
  let lastGroup = '';
  for (const fact of selectedFacts) {
    if (fact.section !== lastSection) {
      if (lines.length > 0) lines.push('');
      lines.push(`# ${fact.section}`);
      lastSection = fact.section;
      lastGroup = '';
    }
    if (fact.kind === 'header') {
      lines.push('');
      lines.push(`## ${fact.text}`);
      lastGroup = fact.group;
      continue;
    }
    if (fact.section !== '基本信息' && fact.group && fact.group !== lastGroup && fact.group !== fact.section) {
      lines.push(`## ${fact.group}`);
      lastGroup = fact.group;
    }
    lines.push(fact.kind === 'field' ? fact.text : `- ${fact.text}`);
  }
  return `${lines.join('\n').trim()}\n`;
}

/** Converts master résumé facts into standard JadeAI template sections & theme config. */
export function buildMasterResumePayload(
  facts: Fact[],
  options: { template?: string; title?: string; sections?: string[]; factIds?: string[] } = {},
): {
  title: string;
  template: string;
  themeConfig: Record<string, unknown>;
  sections: ResumeSection[];
  factCount: number;
} {
  const selected = filterFactsForExport(facts, {
    sections: options.sections,
    factIds: options.factIds,
  });
  const picks: Pick[] = selected.map((f) => ({
    factId: f.id,
    text: f.text,
    original: f.text,
    reason: '母简历套用模板',
    requirementIds: [],
  }));
  const targetRole =
    facts.find((f) => f.kind === 'field' && f.group === '求职意向')?.text.replace(/^求职意向[：:]\s*/, '').trim() ||
    '个人简历';
  const nameFact = facts.find((f) => f.kind === 'field' && f.group === '姓名');
  const fullName = nameFact ? nameFact.text.replace(/^姓名[：:]\s*/, '').trim() : '';
  const defaultTitle = `${fullName ? `${fullName}_` : ''}母简历`;
  const template = options.template?.trim() || DEFAULT_TEMPLATE;
  const sections = buildSections(selected, picks, targetRole);
  return {
    title: options.title?.trim() || defaultTitle,
    template,
    themeConfig: { ...THEME_CONFIG },
    sections,
    factCount: selected.length,
  };
}

/** Returns template-ready sections converted from the user's latest master résumé for live preview and creation. */
export async function getMasterResumePreview(userId: string, template?: string) {
  await dbReady;
  const latest = await getMaster(userId);
  const facts = (latest?.facts as Fact[] | undefined) ?? [];
  const activeCount = facts.filter((f) => !f.archived).length;
  if (!latest || activeCount === 0) {
    return {
      hasMaster: false,
      title: '',
      template: template?.trim() || DEFAULT_TEMPLATE,
      themeConfig: { ...THEME_CONFIG },
      sections: [] as ResumeSection[],
      factCount: 0,
    };
  }
  return {
    hasMaster: true,
    ...buildMasterResumePayload(facts, { template }),
  };
}

function saveExportBytesToDir(baseName: string, ext: string, bytes: Buffer): { fileName: string; savedPath: string } {
  const dir = exportsDir();
  const preferredName = `${baseName}.${ext}`;
  const preferredPath = join(dir, preferredName);
  try {
    writeFileSync(preferredPath, bytes);
    return { fileName: preferredName, savedPath: preferredPath };
  } catch {
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const fallbackName = `${baseName}-${stamp}.${ext}`;
    const fallbackPath = join(dir, fallbackName);
    writeFileSync(fallbackPath, bytes);
    return { fileName: fallbackName, savedPath: fallbackPath };
  }
}

/** Exports either the full master résumé or user-checked sections/items as PDF, Word, or Markdown, persisting to career-exports. */
export async function exportMasterResume(
  userId: string,
  options: {
    format: 'pdf' | 'docx' | 'md';
    sections?: string[];
    factIds?: string[];
    template?: string;
  },
): Promise<{ bytes: Buffer; fileName: string; contentType: string; savedPath: string }> {
  await dbReady;
  const latest = await getMaster(userId);
  if (!latest) throw new Error('母简历为空，请先导入或添加内容后再导出');

  const allFacts = (latest.facts as Fact[]) ?? [];
  const selected = filterFactsForExport(allFacts, {
    sections: options.sections,
    factIds: options.factIds,
  });
  if (selected.length === 0) {
    throw new Error('请至少勾选一条要导出的内容');
  }

  const isSubset =
    ((options.factIds?.length ?? 0) > 0 || (options.sections?.length ?? 0) > 0) &&
    selected.length < allFacts.filter((f) => !f.archived).length;
  const suffix = isSubset ? '_节选' : '';
  const nameFact = allFacts.find((f) => f.kind === 'field' && f.group === '姓名');
  const fullName = nameFact ? nameFact.text.replace(/^姓名[：:]\s*/, '').trim() : '';
  const baseName = `${fullName ? `${fullName}_` : ''}母简历${suffix}`;

  if (options.format === 'md') {
    const md = formatMasterMarkdown(selected);
    const bytes = Buffer.from(md, 'utf8');
    const saved = saveExportBytesToDir(baseName, 'md', bytes);
    return {
      bytes,
      fileName: saved.fileName,
      savedPath: saved.savedPath,
      contentType: 'text/markdown; charset=utf-8',
    };
  }

  const picks: Pick[] = selected.map((f) => ({
    factId: f.id,
    text: f.text,
    original: f.text,
    reason: '母简历导出',
    requirementIds: [],
  }));
  const targetRole =
    allFacts.find((f) => f.kind === 'field' && f.group === '求职意向')?.text.replace(/^求职意向[：:]\s*/, '').trim() ||
    '个人简历';
  const sections = buildSections(selected, picks, targetRole);
  const template = options.template || DEFAULT_TEMPLATE;
  const resumeObj = {
    id: crypto.randomUUID(),
    userId,
    title: baseName,
    template,
    themeConfig: THEME_CONFIG,
    isDefault: false,
    language: 'zh',
    shareToken: null,
    isPublic: false,
    sharePassword: null,
    viewCount: 0,
    createdAt: now(),
    updatedAt: now(),
    sections,
  } as unknown as ResumeRow;

  if (options.format === 'docx') {
    const { generateDocxBuffer } = await import('@/app/api/resume/[id]/export/docx');
    const bytes = await generateDocxBuffer(resumeObj);
    const saved = saveExportBytesToDir(baseName, 'docx', bytes);
    return {
      bytes,
      fileName: saved.fileName,
      savedPath: saved.savedPath,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  const [{ generateHtml }, { generatePdf }] = await Promise.all([
    import('@/app/api/resume/[id]/export/builders'),
    import('@/lib/pdf/generate-pdf'),
  ]);
  const bytes = await generatePdf(await generateHtml(resumeObj, true));
  const saved = saveExportBytesToDir(baseName, 'pdf', bytes);
  return {
    bytes,
    fileName: saved.fileName,
    savedPath: saved.savedPath,
    contentType: 'application/pdf',
  };
}

// ───────────── interactive resume agent session & snapshot persistence ─────────────

/**
 * Atomically updates `overrides.agentSession` (and optional `holisticPlan` metadata patch like newly
 * re-selected `selectedMaterials`) inside one synchronous SQLite transaction without touching `edits`,
 * `added`, `resume_sections`, or incrementing editor `revision`.
 */
export async function saveDraftAgentSessionOnly(
  userId: string,
  draftId: string,
  agentSession: ResumeAgentSession,
  holisticPlanPatch?: Partial<
    Record<'selectedMaterials' | 'synthesisScaleId' | 'promptPackId' | 'promptPackName', unknown>
  >,
): Promise<NonNullable<Awaited<ReturnType<typeof getDraft>>>> {
  await dbReady;
  const cappedSession: ResumeAgentSession = {
    ...agentSession,
    snapshots: (agentSession.snapshots ?? []).slice(-15),
    updatedAt: new Date().toISOString(),
  };

  const found = db.transaction((tx: {
    select: typeof db.select;
    update: typeof db.update;
  }) => {
    const rows = tx
      .select()
      .from(careerDrafts)
      .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
      .limit(1)
      .all();
    const row = rows[0];
    if (!row) return false;
    const latestOverrides = (row.overrides ?? {}) as Overrides;
    const nextPlan =
      holisticPlanPatch && latestOverrides.holisticPlan
        ? {
            ...latestOverrides.holisticPlan,
            ...(holisticPlanPatch.selectedMaterials !== undefined
              ? { selectedMaterials: holisticPlanPatch.selectedMaterials as HolisticPlanSnapshot['selectedMaterials'] }
              : {}),
            ...(holisticPlanPatch.synthesisScaleId !== undefined
              ? { synthesisScaleId: holisticPlanPatch.synthesisScaleId as SynthesisScaleId }
              : {}),
            ...(holisticPlanPatch.promptPackId !== undefined
              ? { promptPackId: String(holisticPlanPatch.promptPackId) }
              : {}),
            ...(holisticPlanPatch.promptPackName !== undefined
              ? { promptPackName: String(holisticPlanPatch.promptPackName) }
              : {}),
          }
        : latestOverrides.holisticPlan;

    const nextOverrides: Overrides = {
      ...latestOverrides,
      agentSession: cappedSession,
      ...(nextPlan ? { holisticPlan: nextPlan } : {}),
    };
    tx.update(careerDrafts)
      .set({ overrides: nextOverrides, updatedAt: new Date() })
      .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
      .run();
    return true;
  });

  if (!found) throw new Error('稿件不存在');
  const updated = await getDraft(userId, draftId);
  if (!updated) throw new Error('读取更新后的草稿失败');
  return updated;
}

/**
 * Atomically merges only `synthesisScaleId` and/or `pinnedMaterialIds` inside a single synchronous
 * SQLite transaction so concurrent `holisticPlan`, `edits`, or `revision` updates are never clobbered.
 */
export async function updateDraftAgentPrefs(
  userId: string,
  draftId: string,
  patch: {
    synthesisScaleId?: SynthesisScaleId;
    promptPackId?: string;
    pinnedMaterialIds?: string[];
    lockedItems?: Overrides['lockedItems'];
  },
): Promise<NonNullable<Awaited<ReturnType<typeof getDraft>>>> {
  await dbReady;
  const found = db.transaction((tx: {
    select: typeof db.select;
    update: typeof db.update;
  }) => {
    const rows = tx
      .select()
      .from(careerDrafts)
      .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
      .limit(1)
      .all();
    const row = rows[0];
    if (!row) return false;
    const latestOverrides = (row.overrides ?? {}) as Overrides;
    const prevSession = latestOverrides.agentSession;
    const nextScale =
      patch.synthesisScaleId !== undefined
        ? patch.synthesisScaleId
        : (prevSession?.synthesisScaleId ?? latestOverrides.holisticPlan?.synthesisScaleId ?? 'graft');
    const nextPromptPackId =
      patch.promptPackId !== undefined
        ? patch.promptPackId
        : (prevSession?.promptPackId ?? latestOverrides.initialContext?.promptPackId ?? 'auto');
    const nextPinned =
      patch.pinnedMaterialIds !== undefined
        ? patch.pinnedMaterialIds
        : (prevSession?.pinnedMaterialIds ?? []);

    const nextSession: ResumeAgentSession = {
      synthesisScaleId: nextScale,
      ...(nextPromptPackId ? { promptPackId: nextPromptPackId } : {}),
      pinnedMaterialIds: nextPinned,
      ...(prevSession?.activeSnapshotId ? { activeSnapshotId: prevSession.activeSnapshotId } : {}),
      ...(prevSession?.activeThreadId ? { activeThreadId: prevSession.activeThreadId } : {}),
      ...(prevSession?.threads ? { threads: prevSession.threads } : {}),
      ...(prevSession?.rollingSummary ? { rollingSummary: prevSession.rollingSummary } : {}),
      ...(prevSession?.summarizedMessageCount !== undefined
        ? { summarizedMessageCount: prevSession.summarizedMessageCount }
        : {}),
      ...(prevSession?.workingMemory ? { workingMemory: prevSession.workingMemory } : {}),
      messages: prevSession?.messages ?? [],
      snapshots: (prevSession?.snapshots ?? []).slice(-15),
      updatedAt: new Date().toISOString(),
    };

    const nextOverrides: Overrides = {
      ...latestOverrides,
      agentSession: nextSession,
      ...(patch.lockedItems !== undefined ? { lockedItems: patch.lockedItems } : {}),
    };

    tx.update(careerDrafts)
      .set({ overrides: nextOverrides, updatedAt: new Date() })
      .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
      .run();
    return true;
  });

  if (!found) {
    throw Object.assign(new Error('稿件不存在'), { status: 404 });
  }
  const updated = await getDraft(userId, draftId);
  if (!updated) throw new Error('读取更新后的草稿失败');
  return updated;
}

function formatSectionProjectHeader(item: Record<string, unknown>): string {
  const name = String(item.name ?? item.title ?? '').trim() || '定制项目';
  const desc = String(item.description ?? '').trim();
  const start = String(item.startDate ?? '').trim();
  const end = item.endDate === null ? '' : String(item.endDate ?? '').trim();
  const period = start && end ? `${start}–${end}` : start || end || '';
  return [name, desc, period].filter(Boolean).join('｜');
}

/**
 * Reconciles `overrides` (pinned/removed/added) and `picks` with live `nextSections`
 * produced by the Resume Agent or rolled back from a snapshot, ensuring `finalizeDraft`
 * and `syncDraftEditsFromSections` see 100% matching IDs without dropping any section.
 */
function reconcileDraftStateFromSections(
  current: NonNullable<Awaited<ReturnType<typeof getDraft>>>,
  nextSections: ResumeSection[],
  holisticPlan: HolisticPlanSnapshot | undefined,
  agentSession: ResumeAgentSession,
): {
  normalizedSections: ResumeSection[];
  overrides: Overrides;
  picks: Pick[];
} {
  const factOf = new Map(current.facts.map((f) => [f.id, f] as const));
  const oldPickOf = new Map(current.picks.map((p) => [p.factId, p] as const));
  const pinned = new Set<string>(current.overrides.pinned ?? []);
  const removed = new Set<string>(current.overrides.removed ?? []);
  const edits: Record<string, string> = { ...(current.overrides.edits ?? {}) };
  const added: ManualItem[] = [];
  const nextPicks: Pick[] = [];

  // Keep locked identity, education, and work/internship headers (plus custom non-managed picks)
  for (const f of current.facts) {
    if (f.section === '基本信息' || f.section === '教育背景') {
      pinned.add(f.id);
      removed.delete(f.id);
      const existing = oldPickOf.get(f.id);
      if (existing) nextPicks.push(existing);
      continue;
    }
    if ((f.section === '工作经历' || f.section === '实习经历') && f.kind === 'header') {
      pinned.add(f.id);
      removed.delete(f.id);
      const existing = oldPickOf.get(f.id);
      if (existing) nextPicks.push(existing);
      continue;
    }
    if (
      f.section === '个人简介' ||
      f.section === '专业技能' ||
      f.section === '项目经历' ||
      f.section === '科研经历' ||
      ((f.section === '工作经历' || f.section === '实习经历') && f.kind === 'bullet')
    ) {
      removed.add(f.id);
      delete edits[f.id];
    } else {
      const existing = oldPickOf.get(f.id);
      if (existing) nextPicks.push(existing);
    }
  }

  const pushManualPick = (item: ManualItem, reason: string) => {
    added.push(item);
    nextPicks.push({
      factId: item.id,
      text: item.text,
      original: item.text,
      requirementIds: [],
      reason,
      pinned: true,
    });
  };

  const normalizedSections: ResumeSection[] = nextSections.map((sec) => {
    const content = (sec.content ?? {}) as Record<string, unknown>;
    if (sec.type === 'summary' && typeof content.text === 'string') {
      const text = content.text.trim();
      if (text) {
        pushManualPick(
          {
            id: 'holistic-summary-0',
            section: '个人简介',
            group: '个人简介',
            kind: 'bullet',
            text,
            sourceLabel: 'Agent 定制简介',
          },
          'Agent 定制个人简介',
        );
      }
      return sec;
    }

    if (sec.type === 'skills' && Array.isArray(content.categories)) {
      const cats = content.categories as Array<Record<string, unknown>>;
      cats.forEach((cat, idx) => {
        const name = String(cat.name ?? '').trim() || '核心技能';
        const rawList = Array.isArray(cat.skills) ? cat.skills : Array.isArray(cat.items) ? cat.items : [];
        const list = rawList.map((s) => String(s).trim()).filter(Boolean);
        if (list.length === 0) return;
        const line = `${name}：${list.join('、')}`;
        pushManualPick(
          {
            id: `holistic-skill-${idx}`,
            section: '专业技能',
            group: '专业技能',
            kind: 'bullet',
            text: line,
            sourceLabel: 'Agent 定制技能',
          },
          'Agent 定制专业技能',
        );
      });
      return sec;
    }

    if (sec.type === 'work_experience' && Array.isArray(content.items)) {
      const items = content.items as Array<Record<string, unknown>>;
      items.forEach((item, wIdx) => {
        const headingId = typeof item.id === 'string' ? item.id : '';
        const headerFact = headingId ? factOf.get(headingId) : undefined;
        const sectionName =
          headerFact?.section || (sec.title === '实习经历' ? '实习经历' : '工作经历');
        const groupName =
          headerFact?.group ||
          [String(item.company ?? '').trim(), String(item.position ?? '').trim()].filter(Boolean).join(' ') ||
          `工作经历-${wIdx + 1}`;
        const highlights = Array.isArray(item.highlights)
          ? item.highlights.map((h) => String(h).trim()).filter(Boolean)
          : [];
        highlights.forEach((line, bIdx) => {
          pushManualPick(
            {
              id: `holistic-work-${sectionName === '实习经历' ? 'intern-' : ''}${wIdx}-b${bIdx}`,
              section: sectionName,
              group: groupName,
              kind: 'bullet',
              text: line,
              sourceLabel: 'Agent 工作经历定制',
            },
            'Agent 工作经历定制',
          );
        });
      });
      return sec;
    }

    if (sec.type === 'projects' && Array.isArray(content.items)) {
      const items = content.items as Array<Record<string, unknown>>;
      const updatedItems = items.map((item, pIdx) => {
        const headerText = formatSectionProjectHeader(item);
        const existingId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
        const headerId =
          existingId && !factOf.has(existingId) ? existingId : `agent-proj-${pIdx}-h`;
        const groupName = headerText || `定制项目 ${pIdx + 1}`;
        pushManualPick(
          {
            id: headerId,
            section: '项目经历',
            group: groupName,
            kind: 'header',
            text: groupName,
            sourceLabel: 'Agent 跨素材定制项目',
          },
          'Agent 跨素材定制项目',
        );
        const highlights = Array.isArray(item.highlights)
          ? item.highlights.map((h) => String(h).trim()).filter(Boolean)
          : [];
        highlights.forEach((line, bIdx) => {
          pushManualPick(
            {
              id: `${headerId}-b${bIdx}`,
              section: '项目经历',
              group: groupName,
              kind: 'bullet',
              text: line,
              sourceLabel: 'Agent 跨素材定制项目',
            },
            'Agent 跨素材定制项目',
          );
        });
        return { ...item, id: headerId };
      });
      return {
        ...sec,
        content: {
          ...content,
          items: updatedItems,
        },
      };
    }

    return sec;
  });

  const nextOverrides: Overrides = {
    ...current.overrides,
    pinned: Array.from(pinned),
    removed: Array.from(removed),
    edits,
    added,
    ...(holisticPlan ? { holisticPlan } : {}),
    agentSession: {
      ...agentSession,
      snapshots: (agentSession.snapshots ?? []).slice(-15),
      updatedAt: new Date().toISOString(),
    },
  };

  return {
    normalizedSections,
    overrides: nextOverrides,
    picks: nextPicks,
  };
}

/**
 * Atomically writes Agent-modified resume sections, reconciled overrides, updated holisticPlan,
 * and persistent `agentSession` in one SQLite transaction.
 */
export async function applyAgentSectionsAndSession(params: {
  userId: string;
  draftId: string;
  nextSections: ResumeSection[];
  holisticPlan?: HolisticPlanSnapshot;
  agentSession: ResumeAgentSession;
  expectedRevision?: number;
}): Promise<NonNullable<Awaited<ReturnType<typeof getDraft>>>> {
  await dbReady;
  const current = await getDraft(params.userId, params.draftId);
  if (!current) throw new Error('稿件不存在');
  if (params.expectedRevision !== undefined && params.expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }

  const reconciled = reconcileDraftStateFromSections(
    current,
    params.nextSections,
    params.holisticPlan ?? current.overrides.holisticPlan,
    params.agentSession,
  );

  // Also ensure snapshot sections mirror the normalized IDs
  const finalSnapshots = (reconciled.overrides.agentSession?.snapshots ?? []).map((snap) =>
    snap.id === reconciled.overrides.agentSession?.activeSnapshotId
      ? { ...snap, sections: reconciled.normalizedSections }
      : snap,
  );
  if (reconciled.overrides.agentSession) {
    reconciled.overrides.agentSession.snapshots = finalSnapshots.slice(-15);
  }

  await writeDraftState({
    userId: params.userId,
    draft: current,
    resumeId: current.resumeId,
    sections: reconciled.normalizedSections,
    overrides: reconciled.overrides,
    patch: {
      mode: 'model',
      picks: reconciled.picks,
    },
    expectedRevision: params.expectedRevision,
  });

  const updated = await getDraft(params.userId, params.draftId);
  if (!updated) throw new Error('保存 Agent 定制修改失败');
  return updated;
}

/**
 * Restores a draft's live resume sections and holisticPlan to an earlier `ResumeAgentSnapshot`.
 */
export async function rollbackDraftToAgentSnapshot(params: {
  userId: string;
  draftId: string;
  snapshotId: string;
  expectedRevision?: number;
}): Promise<{
  draft: NonNullable<Awaited<ReturnType<typeof getDraft>>>;
  restoredSnapshot: ResumeAgentSnapshot;
}> {
  await dbReady;
  const current = await getDraft(params.userId, params.draftId);
  if (!current) throw new Error('稿件不存在');
  if (params.expectedRevision !== undefined && params.expectedRevision !== current.revision) {
    throw new DraftConflictError(current);
  }
  const session = current.overrides.agentSession;
  const snapshot = session?.snapshots.find((s) => s.id === params.snapshotId);
  if (!session || !snapshot) {
    throw new Error('找不到对应的历史版本快照，无法回退');
  }

  const nowIso = new Date().toISOString();
  const rollbackMsg = {
    id: crypto.randomUUID(),
    role: 'assistant' as const,
    content: `已为你将右侧简历一键回退至版本 **「${snapshot.label}」**（${snapshot.changedScopes.join('、') || '历史版本'}）。`,
    createdAt: nowIso,
    mutatedResume: true,
    changedScopes: [`回退至 ${snapshot.label}`],
    snapshotId: snapshot.id,
    followUpSuggestions: [
      '说明当前这版简历用了哪些素材',
      '保留当前版本，仅重写某一段项目经历',
    ],
  };

  const normalized = normalizeAgentSessionThreads(session);
  const activeThread = normalized.activeThread;
  const activeThreadId = activeThread?.id || session.activeThreadId || 'thread-main';
  const nextThreadMessages = [...(activeThread?.messages ?? session.messages), rollbackMsg];
  const nextSession = upsertThreadInSession(
    {
      ...session,
      activeSnapshotId: snapshot.id,
      activeThreadId,
      ...(normalized.threads.length > 0 ? { threads: normalized.threads } : {}),
      messages: nextThreadMessages,
      updatedAt: nowIso,
    },
    {
      id: activeThreadId,
      title: activeThread?.title || '主对话',
      createdAt: activeThread?.createdAt ?? nowIso,
      updatedAt: nowIso,
      messages: nextThreadMessages,
      ...(activeThread?.rollingSummary ? { rollingSummary: activeThread.rollingSummary } : {}),
      ...(typeof activeThread?.summarizedMessageCount === 'number'
        ? { summarizedMessageCount: activeThread.summarizedMessageCount }
        : {}),
      ...(activeThread?.workingMemory ? { workingMemory: activeThread.workingMemory } : {}),
    },
  );

  const restoredSections = (Array.isArray(snapshot.sections) ? snapshot.sections : []) as ResumeSection[];
  const updatedDraft = await applyAgentSectionsAndSession({
    userId: params.userId,
    draftId: params.draftId,
    nextSections: restoredSections,
    holisticPlan: snapshot.holisticPlan ?? current.overrides.holisticPlan,
    agentSession: nextSession,
    expectedRevision: params.expectedRevision,
  });

  return {
    draft: updatedDraft,
    restoredSnapshot: snapshot,
  };
}

/**
 * Atomically manages Agent conversation threads (`create`, `switch`, `rename`, `delete`)
 * inside a synchronous SQLite transaction without modifying resume sections or revision.
 */
export async function updateDraftAgentThreads(
  userId: string,
  draftId: string,
  action:
    | { type: 'create'; title?: string }
    | { type: 'switch'; threadId: string }
    | { type: 'rename'; threadId: string; title: string }
    | { type: 'delete'; threadId: string },
): Promise<NonNullable<Awaited<ReturnType<typeof getDraft>>>> {
  await dbReady;
  const result = db.transaction((tx: {
    select: typeof db.select;
    update: typeof db.update;
  }) => {
    const rows = tx
      .select()
      .from(careerDrafts)
      .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
      .limit(1)
      .all();
    const row = rows[0];
    if (!row) return { found: false as const };

    const latestOverrides = (row.overrides ?? {}) as Overrides;
    const baseSession: ResumeAgentSession = latestOverrides.agentSession ?? {
      synthesisScaleId: latestOverrides.holisticPlan?.synthesisScaleId ?? 'graft',
      pinnedMaterialIds: [],
      messages: [],
      snapshots: [],
      updatedAt: new Date().toISOString(),
    };

    let nextSession: ResumeAgentSession;
    switch (action.type) {
      case 'create': {
        nextSession = createNewThreadInSession(baseSession, action.title).session;
        break;
      }
      case 'switch': {
        nextSession = switchThreadInSession(baseSession, action.threadId);
        break;
      }
      case 'rename': {
        nextSession = renameThreadInSession(baseSession, action.threadId, action.title);
        break;
      }
      case 'delete': {
        nextSession = deleteThreadInSession(baseSession, action.threadId);
        break;
      }
    }

    const nextOverrides: Overrides = {
      ...latestOverrides,
      agentSession: nextSession,
    };

    tx.update(careerDrafts)
      .set({ overrides: nextOverrides, updatedAt: new Date() })
      .where(and(eq(careerDrafts.id, draftId), eq(careerDrafts.userId, userId)))
      .run();
    return { found: true as const };
  });

  if (!result.found) throw Object.assign(new Error('稿件不存在'), { status: 404 });
  const updated = await getDraft(userId, draftId);
  if (!updated) throw new Error('读取更新后的稿件失败');
  return updated;
}
