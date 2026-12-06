import { generateText, type LanguageModel } from 'ai';
import { and, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerApplications,
  careerDiscoveredJobs,
  careerDrafts,
  careerJobs,
  careerMasterRevisions,
  careerSkillsGrowth,
} from '@/lib/db/schema-career';
import { platformDisplayName } from './discovery-types';
import { conceptsOf } from './lexicon';
import { canonicalize, eligibleFacts } from './master';
import { canonicalSection, parseEntryMeta } from './structure';
import { generateDraftProposals } from './service';
import { detectDelivery, extractNumbers, normalize, stableFactId } from './text';
import type { Evidence, Fact, Requirement, RewriteProposal } from './types';

export type SkillGrowthSource = 'jd_gap' | 'interview' | 'manual';
export type SkillGrowthStatus = 'recommended' | 'learning' | 'mastered';

export interface SkillGrowthView {
  id: string | null;
  skillName: string;
  sourceType: SkillGrowthSource;
  targetJobIds: string[];
  targetJobLabels: string[];
  status: SkillGrowthStatus;
  learningPlan: string;
  evidenceFactIds: string[];
  notes: string;
  score: number;
  jobFrequency: number;
  mandatoryHits: number;
  interviewHits: number;
  updatedAt: string | null;
}

const TOOL_TOKEN_RE = /\b[A-Za-z][A-Za-z0-9._+-]{1,24}\b/g;
const TOOL_STOPWORDS = new Set([
  'ai', 'llm', 'prd', 'sop', 'kpi', 'okr', 'ui', 'ux', 'api', 'sdk', 'app', 'pc', 'h5',
  'b2b', 'b2c', 'saas', 'crm', 'erp', 'pm', 'iot', 'ar', 'vr', 'hr', 'jd', 'pdf', 'word',
  'excel', 'ppt', 'office', 'http', 'https', 'json', 'csv', 'md', 'the', 'and', 'for', 'with',
]);
const SKILL_PHRASE_RE = /(?:精通|熟练掌握|熟练使用|熟悉|掌握|了解|具备)\s*([\u4e00-\u9fffA-Za-z0-9._+-]{2,18})/g;

export function extractNamedSkills(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.replace(/[，。；、：:（）()【】\[\]]+$/g, '').trim();
    const key = normalize(clean);
    if (!clean || clean.length < 2 || seen.has(key)) return;
    if (TOOL_STOPWORDS.has(key)) return;
    seen.add(key);
    found.push(clean);
  };

  for (const m of text.matchAll(TOOL_TOKEN_RE)) {
    push(m[0]);
  }
  for (const m of text.matchAll(SKILL_PHRASE_RE)) {
    const phrase = m[1].split(/[、，,。；;及与和或等]/)[0]?.trim() ?? '';
    if (phrase.length >= 2 && phrase.length <= 16) {
      push(phrase);
    }
  }
  return found;
}

function factTextCorpus(facts: Fact[]): string {
  return normalize(
    eligibleFacts(facts)
      .map((f) => f.text)
      .join(' '),
  );
}

function factConceptsSet(facts: Fact[]): Set<string> {
  const out = new Set<string>();
  for (const f of eligibleFacts(facts)) {
    for (const c of conceptsOf(f.text)) out.add(c);
  }
  return out;
}

export interface AggregateSkillInput {
  jobs: Array<{ id: string; company: string; title: string; requirements: Requirement[] }>;
  drafts: Array<{ id: string; jobId: string; evidence: Evidence[] }>;
  masterFacts: Fact[];
  applications: Array<{ jobId: string; debrief: { missingSkills?: string[] } }>;
  savedRows: Array<{
    id: string;
    skillName: string;
    sourceType: SkillGrowthSource;
    targetJobIds: string[];
    status: SkillGrowthStatus;
    learningPlan: string;
    evidenceFactIds: string[];
    notes: string;
    updatedAt: string | null;
  }>;
  filterJobIds?: string[];
}

export function aggregateSkillGaps(input: AggregateSkillInput): SkillGrowthView[] {
  const allowedJobs =
    input.filterJobIds && input.filterJobIds.length > 0 ? new Set(input.filterJobIds) : null;
  const jobs = input.jobs.filter((j) => !allowedJobs || allowedJobs.has(j.id));
  const jobLabelById = new Map<string, string>(jobs.map((j) => [j.id, `${j.company} · ${j.title}`]));
  const allJobLabels = new Map<string, string>(input.jobs.map((j) => [j.id, `${j.company} · ${j.title}`]));

  const latestDraftByJob = new Map<string, { id: string; jobId: string; evidence: Evidence[] }>();
  for (const d of input.drafts) {
    if (!latestDraftByJob.has(d.jobId)) latestDraftByJob.set(d.jobId, d);
  }

  const corpus = factTextCorpus(input.masterFacts);
  const masterConcepts = factConceptsSet(input.masterFacts);

  interface Bucket {
    displayName: string;
    jobIds: Set<string>;
    mandatoryHits: number;
    interviewHits: number;
    sourceType: SkillGrowthSource;
  }
  const buckets = new Map<string, Bucket>();
  const touch = (rawName: string, jobId: string, opts: { mandatory?: boolean; interview?: boolean }) => {
    const clean = rawName.trim();
    const key = normalize(clean);
    if (!key) return;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        displayName: clean,
        jobIds: new Set<string>(),
        mandatoryHits: 0,
        interviewHits: 0,
        sourceType: opts.interview ? 'interview' : 'jd_gap',
      };
      buckets.set(key, bucket);
    }
    if (jobId) bucket.jobIds.add(jobId);
    if (opts.mandatory) bucket.mandatoryHits += 1;
    if (opts.interview) {
      bucket.interviewHits += 1;
      bucket.sourceType = 'interview';
    }
  };

  for (const job of jobs) {
    const draft = latestDraftByJob.get(job.id);
    const reqById = new Map<string, Requirement>(job.requirements.map((r) => [r.id, r]));
    const gapReqs: Requirement[] = [];

    if (draft && Array.isArray(draft.evidence) && draft.evidence.length > 0) {
      for (const ev of draft.evidence) {
        if (ev.type === 'gap') {
          const req = reqById.get(ev.requirementId);
          if (req) gapReqs.push(req);
        }
      }
    } else {
      for (const req of job.requirements) {
        const reqTools = extractNamedSkills(req.text);
        const toolUncovered = reqTools.some((t) => !corpus.includes(normalize(t)));
        const conceptUncovered = req.concepts.some((c) => !masterConcepts.has(c));
        if (toolUncovered || conceptUncovered) gapReqs.push(req);
      }
    }

    for (const req of gapReqs) {
      const mandatory = req.kind === '硬性要求';
      const named = extractNamedSkills(req.text);
      const candidates =
        named.length > 0
          ? named.filter((t) => !corpus.includes(normalize(t)))
          : req.concepts.filter((c) => !masterConcepts.has(c));
      for (const item of candidates) {
        touch(item, job.id, { mandatory });
      }
    }
  }

  for (const app of input.applications) {
    if (allowedJobs && !allowedJobs.has(app.jobId)) continue;
    for (const missing of app.debrief.missingSkills ?? []) {
      touch(missing, app.jobId, { interview: true });
    }
  }

  const savedByKey = new Map<string, (typeof input.savedRows)[number]>();
  for (const row of input.savedRows) {
    savedByKey.set(normalize(row.skillName), row);
  }

  const items: SkillGrowthView[] = [];
  const emittedKeys = new Set<string>();

  for (const [key, bucket] of buckets) {
    const saved = savedByKey.get(key);
    if (allowedJobs && saved && !bucket.jobIds.size) continue;
    emittedKeys.add(key);

    const targetJobIds = Array.from(
      new Set([...(saved?.targetJobIds ?? []), ...bucket.jobIds]),
    );
    const targetJobLabels = targetJobIds
      .map((id) => jobLabelById.get(id) ?? allJobLabels.get(id))
      .filter((v): v is string => Boolean(v));
    const jobFrequency = bucket.jobIds.size;
    const score = jobFrequency * 10 + bucket.mandatoryHits * 5 + bucket.interviewHits * 12;

    items.push({
      id: saved?.id ?? null,
      skillName: saved?.skillName ?? bucket.displayName,
      sourceType: saved?.sourceType ?? bucket.sourceType,
      targetJobIds,
      targetJobLabels,
      status: saved?.status ?? 'recommended',
      learningPlan: saved?.learningPlan ?? '',
      evidenceFactIds: saved?.evidenceFactIds ?? [],
      notes: saved?.notes ?? '',
      score,
      jobFrequency,
      mandatoryHits: bucket.mandatoryHits,
      interviewHits: bucket.interviewHits,
      updatedAt: saved?.updatedAt ?? null,
    });
  }

  for (const saved of input.savedRows) {
    const key = normalize(saved.skillName);
    if (emittedKeys.has(key)) continue;
    if (allowedJobs && !saved.targetJobIds.some((id) => allowedJobs.has(id))) continue;
    items.push({
      id: saved.id,
      skillName: saved.skillName,
      sourceType: saved.sourceType,
      targetJobIds: saved.targetJobIds,
      targetJobLabels: saved.targetJobIds
        .map((id) => allJobLabels.get(id))
        .filter((v): v is string => Boolean(v)),
      status: saved.status,
      learningPlan: saved.learningPlan,
      evidenceFactIds: saved.evidenceFactIds,
      notes: saved.notes,
      score: saved.status === 'mastered' ? 1 : 5,
      jobFrequency: saved.targetJobIds.length,
      mandatoryHits: 0,
      interviewHits: saved.sourceType === 'interview' ? 1 : 0,
      updatedAt: saved.updatedAt,
    });
  }

  const statusOrder: Record<SkillGrowthStatus, number> = {
    learning: 0,
    recommended: 1,
    mastered: 2,
  };

  return items.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return statusOrder[a.status] - statusOrder[b.status];
  });
}

export async function listSkillGrowth(
  userId: string,
  filterJobIds?: string[],
  options: { includeDiscovered?: boolean } = {},
) {
  await dbReady;
  const includeDiscovered = options.includeDiscovered !== false;
  const [jobs, drafts, revisions, apps, savedRows, discoveredRows] = await Promise.all([
    db.select().from(careerJobs).where(eq(careerJobs.userId, userId)).orderBy(desc(careerJobs.updatedAt)),
    db.select().from(careerDrafts).where(eq(careerDrafts.userId, userId)).orderBy(desc(careerDrafts.updatedAt)),
    db
      .select()
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    db.select().from(careerApplications).where(eq(careerApplications.userId, userId)),
    db.select().from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId)).orderBy(desc(careerSkillsGrowth.updatedAt)),
    includeDiscovered
      ? db
          .select()
          .from(careerDiscoveredJobs)
          .where(eq(careerDiscoveredJobs.userId, userId))
          .orderBy(desc(careerDiscoveredJobs.updatedAt))
      : Promise.resolve([]),
  ]);

  const masterFacts = ((revisions[0]?.facts as Fact[] | undefined) ?? []);
  const latestDraftByJob = new Map<string, string>();
  for (const d of drafts as Array<{ id: string; jobId: string }>) {
    if (!latestDraftByJob.has(d.jobId)) latestDraftByJob.set(d.jobId, d.id);
  }

  const realJobs = (jobs as Array<{ id: string; company: string; title: string; requirements: Requirement[] }>).map((j) => ({
    id: j.id,
    company: j.company,
    title: j.title,
    requirements: Array.isArray(j.requirements) ? j.requirements : [],
  }));
  const realJobIds = new Set(realJobs.map((j) => j.id));

  const extraDiscoveredJobs = includeDiscovered
    ? (discoveredRows as Array<Record<string, unknown>>)
        .filter((d) => {
          const status = String(d.status ?? 'new');
          const reasons = Array.isArray(d.filterReasons) ? d.filterReasons : [];
          const linked = typeof d.linkedJobId === 'string' && d.linkedJobId ? d.linkedJobId : null;
          if (status !== 'new' && status !== 'shortlisted') return false;
          if (reasons.length > 0) return false;
          if (linked && realJobIds.has(linked)) return false;
          return Array.isArray(d.requirements) && d.requirements.length > 0;
        })
        .map((d) => ({
          id: `discovered:${String(d.id)}`,
          company: `[${platformDisplayName(String(d.platform ?? 'boss'))}] ${String(d.company ?? '')}`,
          title: String(d.title ?? ''),
          requirements: d.requirements as Requirement[],
        }))
    : [];

  const skills = aggregateSkillGaps({
    jobs: [...realJobs, ...extraDiscoveredJobs],
    drafts: (drafts as Array<{ id: string; jobId: string; evidence: Evidence[] }>).map((d) => ({
      id: d.id,
      jobId: d.jobId,
      evidence: Array.isArray(d.evidence) ? d.evidence : [],
    })),
    masterFacts,
    applications: (apps as Array<{ jobId: string; debrief: { missingSkills?: string[] } }>).map((a) => ({
      jobId: a.jobId,
      debrief: a.debrief && typeof a.debrief === 'object' ? a.debrief : {},
    })),
    savedRows: (savedRows as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      skillName: String(r.skillName),
      sourceType: (r.sourceType as SkillGrowthSource) ?? 'jd_gap',
      targetJobIds: Array.isArray(r.targetJobIds) ? (r.targetJobIds as string[]) : [],
      status: (r.status as SkillGrowthStatus) ?? 'recommended',
      learningPlan: typeof r.learningPlan === 'string' ? r.learningPlan : '',
      evidenceFactIds: Array.isArray(r.evidenceFactIds) ? (r.evidenceFactIds as string[]) : [],
      notes: typeof r.notes === 'string' ? r.notes : '',
      updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : null,
    })),
    filterJobIds,
  });

  return {
    skills,
    discoveredCount: extraDiscoveredJobs.length,
    jobs: (jobs as Array<{ id: string; company: string; title: string }>).map((j) => ({
      jobId: j.id,
      company: j.company,
      title: j.title,
      latestDraftId: latestDraftByJob.get(j.id) ?? null,
    })),
    drafts: (drafts as Array<{ id: string; jobId: string; version: number }>).map((d) => {
      const job = (jobs as Array<{ id: string; company: string; title: string }>).find((j) => j.id === d.jobId);
      return {
        id: d.id,
        jobId: d.jobId,
        version: d.version,
        company: job?.company ?? '未知公司',
        jobTitle: job?.title ?? '未知岗位',
      };
    }),
  };
}

export async function generateLearningPlan(
  model: LanguageModel | undefined,
  skillName: string,
  targetJobLabels: string[],
): Promise<string> {
  if (!model) {
    throw Object.assign(new Error('请先在右上角「设置」中配置模型密钥，再生成 AI 学习建议'), { status: 400 });
  }
  const { text } = await generateText({
    model,
    prompt: [
      `你要帮一位求职者制定针对性学习计划。目标技能：「${skillName}」。`,
      targetJobLabels.length > 0 ? `目标岗位参考：${targetJobLabels.join('、')}` : '',
      '请用简明中文分 3 点输出（总字数不超过 260 字）：',
      '1. 先掌握哪 2~3 个核心知识点；',
      '2. 1 个可在一两天内做出来的实战 Demo 想法；',
      '3. 学完并做完 Demo 后，写进简历时重点体现什么成果/指标（避免空话）。',
    ]
      .filter(Boolean)
      .join('\n'),
  });
  return text.trim();
}

export async function upsertSkillGrowth(
  userId: string,
  input: {
    id?: string | null;
    skillName: string;
    sourceType?: SkillGrowthSource;
    targetJobIds?: string[];
    status?: SkillGrowthStatus;
    learningPlan?: string;
    notes?: string;
    generatePlan?: boolean;
  },
  model?: LanguageModel,
) {
  await dbReady;
  const skillName = input.skillName.trim();
  if (!skillName) throw Object.assign(new Error('技能名称不能为空'), { status: 400 });

  const existingRows = await db
    .select()
    .from(careerSkillsGrowth)
    .where(eq(careerSkillsGrowth.userId, userId));
  const existing = input.id
    ? existingRows.find((r: { id: string }) => r.id === input.id)
    : existingRows.find((r: { skillName: string }) => normalize(r.skillName) === normalize(skillName));

  let learningPlan =
    input.learningPlan !== undefined ? input.learningPlan : (existing?.learningPlan as string | undefined) ?? '';

  if (input.generatePlan) {
    const jobs = await db.select().from(careerJobs).where(eq(careerJobs.userId, userId));
    const targetIds = input.targetJobIds ?? (existing?.targetJobIds as string[] | undefined) ?? [];
    const labels = (jobs as Array<{ id: string; company: string; title: string }>)
      .filter((j) => targetIds.includes(j.id))
      .map((j) => `${j.company} · ${j.title}`);
    learningPlan = await generateLearningPlan(model, skillName, labels);
  }

  const now = new Date();
  const mergedTargetJobs = Array.from(
    new Set([...((existing?.targetJobIds as string[] | undefined) ?? []), ...(input.targetJobIds ?? [])]),
  );

  if (existing) {
    await db
      .update(careerSkillsGrowth)
      .set({
        skillName,
        sourceType: input.sourceType ?? existing.sourceType,
        targetJobIds: mergedTargetJobs,
        status: input.status ?? existing.status,
        learningPlan,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        updatedAt: now,
      })
      .where(and(eq(careerSkillsGrowth.id, existing.id), eq(careerSkillsGrowth.userId, userId)));
    return { id: existing.id as string, skillName, learningPlan };
  }

  const id = crypto.randomUUID();
  await db.insert(careerSkillsGrowth).values({
    id,
    userId,
    skillName,
    sourceType: input.sourceType ?? 'manual',
    targetJobIds: mergedTargetJobs,
    status: input.status ?? (learningPlan ? 'learning' : 'recommended'),
    learningPlan,
    evidenceFactIds: [],
    notes: input.notes ?? '',
    createdAt: now,
    updatedAt: now,
  });
  return { id, skillName, learningPlan };
}

export async function importLearnedSkill(
  userId: string,
  idOrKey: string,
  input: {
    skillName?: string;
    text: string;
    delivery?: 'prototype' | 'pilot' | 'live';
    section?: string;
    group?: string;
  },
) {
  await dbReady;
  const text = input.text.trim();
  if (!text) throw Object.assign(new Error('请填写你学到的技能或实战 Demo 成果描述'), { status: 400 });

  const existingRows = await db
    .select()
    .from(careerSkillsGrowth)
    .where(eq(careerSkillsGrowth.userId, userId));

  let skillRow = existingRows.find((r: { id: string }) => r.id === idOrKey);
  if (!skillRow && input.skillName) {
    const key = normalize(input.skillName);
    skillRow = existingRows.find((r: { skillName: string }) => normalize(r.skillName) === key);
  }
  const skillName = (skillRow?.skillName as string | undefined) || input.skillName?.trim() || decodeURIComponent(idOrKey);
  if (!skillRow) {
    const upserted = await upsertSkillGrowth(userId, {
      skillName,
      sourceType: 'manual',
      status: 'mastered',
    });
    const [fresh] = await db
      .select()
      .from(careerSkillsGrowth)
      .where(and(eq(careerSkillsGrowth.id, upserted.id), eq(careerSkillsGrowth.userId, userId)))
      .limit(1);
    skillRow = fresh;
  }

  const [latestMaster] = await db
    .select()
    .from(careerMasterRevisions)
    .where(eq(careerMasterRevisions.userId, userId))
    .orderBy(desc(careerMasterRevisions.revision))
    .limit(1);

  const existingFacts = (latestMaster?.facts as Fact[] | undefined) ?? [];
  const section = canonicalSection((input.section ?? '项目经历').trim() || '项目经历');
  const group = (input.group?.trim() || `${skillName} 实战记录`);
  const additions: Fact[] = [];

  if ((section === '工作经历' || section === '项目经历') && !existingFacts.some((f) => f.kind === 'header' && f.group === group)) {
    const today = new Date().toISOString().slice(0, 7).replace('-', '.');
    const headerText = `${group}　${today}`;
    additions.push({
      id: stableFactId(section, group, 'header', headerText),
      section,
      group,
      block: group,
      kind: 'header',
      text: headerText,
      tags: [skillName],
      confirmed: true,
      note: '技能学习导入',
      delivery: input.delivery ?? detectDelivery(text),
      numbers: [],
      sources: [{ file: '技能学习导入', location: skillName }],
      entry: parseEntryMeta(headerText) ?? { org: group, title: skillName, start: today, end: '至今', current: true },
    });
  }

  const fact: Fact = {
    id: stableFactId(section, group, 'bullet', text),
    section,
    group,
    block: group,
    kind: 'bullet',
    text,
    tags: [skillName],
    confirmed: true,
    note: '技能学习导入',
    delivery: input.delivery ?? detectDelivery(text),
    numbers: extractNumbers(text),
    sources: [{ file: '技能学习导入', location: skillName }],
  };
  additions.push(fact);

  const canonical = canonicalize([...existingFacts.map((item) => ({ ...item })), ...additions]);
  const nextRevision = (latestMaster?.revision ?? 0) + 1;
  await db.insert(careerMasterRevisions).values({
    id: crypto.randomUUID(),
    userId,
    revision: nextRevision,
    facts: canonical.facts,
    conflicts: canonical.conflicts,
    note: `技能学习导入：${skillName}`,
    createdAt: new Date(),
  });

  const prevIds = Array.isArray(skillRow.evidenceFactIds) ? (skillRow.evidenceFactIds as string[]) : [];
  const nextIds = Array.from(new Set([...prevIds, fact.id]));
  await db
    .update(careerSkillsGrowth)
    .set({
      status: 'mastered',
      evidenceFactIds: nextIds,
      notes: text,
      updatedAt: new Date(),
    })
    .where(and(eq(careerSkillsGrowth.id, skillRow.id), eq(careerSkillsGrowth.userId, userId)));

  try {
    const { triggerDiscoveryRescore } = await import('./service');
    await triggerDiscoveryRescore(userId);
  } catch {
    // Non-fatal: discovery rescore is best-effort
  }

  return {
    skillId: skillRow.id as string,
    skillName,
    factId: fact.id,
    masterRevision: nextRevision,
  };
}

export async function applySkillToDrafts(
  userId: string,
  idOrKey: string,
  draftIds: string[],
  model?: LanguageModel,
  learnedTextOverride?: string,
) {
  await dbReady;
  const rows = await db.select().from(careerSkillsGrowth).where(eq(careerSkillsGrowth.userId, userId));
  const skillRow = rows.find((r: { id: string }) => r.id === idOrKey);
  if (!skillRow) throw Object.assign(new Error('找不到该技能成长记录'), { status: 404 });

  const learnedText = (learnedTextOverride ?? (skillRow.notes as string) ?? '').trim() || `已掌握并实践 ${skillRow.skillName}`;
  const results: Array<{
    draftId: string;
    proposalCount: number;
    note: string;
    proposals: RewriteProposal[];
  }> = [];

  for (const draftId of draftIds) {
    const out = await generateDraftProposals(
      userId,
      draftId,
      {
        mode: 'skill_fusion',
        skillName: String(skillRow.skillName),
        learnedText,
      },
      model,
    );
    results.push({
      draftId,
      proposalCount: out.generated.length,
      note: out.note,
      proposals: out.generated,
    });
  }

  return {
    skillId: String(skillRow.id),
    skillName: String(skillRow.skillName),
    results,
  };
}
