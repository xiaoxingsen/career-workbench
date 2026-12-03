import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerReferenceMaterials } from '@/lib/db/schema-career';
import { conceptsOf } from '../lexicon';
import { recommendMaterialsForTarget } from '../materials';
import { MATERIAL_POSITIONING_META, type MaterialPositioning } from '../materials-types';
import { normalize, similarity } from '../text';
import { matchTrackDictionaries } from './pm-rubric';
import type { ContextMaterialItem, PersonalCandidateItem, ResumeSkeleton } from './types';
import type { Draft, Fact, Requirement } from '../types';

const POSITIONING_PERMISSION_MAP: Record<MaterialPositioning, string> = {
  verified_work: '本人已核实参与：可补全本人真实动作与口径，仍须人工确认后采纳',
  domain_study: '行业/业务专题拆解：仅限借鉴行业术语、业务视角或起草专题研究，严禁引入其中数字作个人业绩',
  portfolio_case: '个人方案/作品集：仅限借鉴结构表达或起草个人方案作品集，严禁冒充线上生产战绩',
  unassigned: '未定性参考素材：仅作背景术语词典参考，严禁引用其中任何动作、状态与指标',
};

export function formatMaterialPermission(positioning: MaterialPositioning): string {
  return POSITIONING_PERMISSION_MAP[positioning] ?? POSITIONING_PERMISSION_MAP.unassigned;
}

/** Builds a compact read-only skeleton of the full resume with numbers stripped from other entries. */
export function buildResumeSkeleton(facts: Fact[], excludeGroup?: string): ResumeSkeleton {
  const active = facts.filter((f) => (f.confirmed || f.provisional) && !f.archived);
  const summaryFact = active.find((f) => f.section === '个人简介' && f.kind === 'bullet');
  const summary = summaryFact ? summaryFact.text.replace(/\d+(?:\.\d+)?%?/g, 'X').slice(0, 140) : '';

  const skillSet = new Set<string>();
  for (const f of active) {
    if (f.section !== '专业技能') continue;
    const cleaned = f.text.replace(/^[^：:]+[：:]/, '');
    for (const part of cleaned.split(/[、,，/；;\s]+/)) {
      const token = part.trim();
      if (token.length >= 2 && token.length <= 24) skillSet.add(token);
      if (skillSet.size >= 16) break;
    }
    if (skillSet.size >= 16) break;
  }

  const seenExp = new Set<string>();
  const experiences: Array<{ section: string; group: string }> = [];
  for (const f of active) {
    if (!['工作经历', '实习经历', '项目经历', '科研经历'].includes(f.section)) continue;
    if (excludeGroup && f.group === excludeGroup) continue;
    const key = `${f.section}::${f.group}`;
    if (seenExp.has(key)) continue;
    seenExp.add(key);
    experiences.push({ section: f.section, group: f.group });
    if (experiences.length >= 12) break;
  }

  return {
    summary,
    skills: [...skillSet],
    experiences,
  };
}

function tryReadLocalSnippet(relPath: string, currentSnippet: string): string {
  if (currentSnippet.trim().length >= 80 || !relPath.trim()) return currentSnippet.trim().slice(0, 420);
  const ext = extname(relPath).toLowerCase();
  if (ext !== '.md' && ext !== '.txt') return currentSnippet.trim().slice(0, 420);
  try {
    const abs = resolve(process.cwd(), relPath);
    if (existsSync(abs)) {
      return readFileSync(abs, 'utf-8').replace(/\s+/g, ' ').trim().slice(0, 420);
    }
  } catch {
    // ignore unreachable local files
  }
  return currentSnippet.trim().slice(0, 420);
}

export async function loadSelectedMaterials(
  userId: string,
  materialIds: string[] = [],
  maxCount = 4,
): Promise<ContextMaterialItem[]> {
  if (materialIds.length === 0) return [];
  await dbReady;
  const rows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;

  const wanted = new Set(materialIds);
  const out: ContextMaterialItem[] = [];
  for (const row of rows) {
    const id = String(row.id);
    if (!wanted.has(id)) continue;
    const pos = (String(row.positioning ?? 'unassigned') as MaterialPositioning) || 'unassigned';
    const rawSnippet = String(row.contentSnippet ?? '');
    out.push({
      id,
      title: String(row.title ?? ''),
      category: String(row.category ?? ''),
      sourceGroup: String(row.sourceGroup ?? ''),
      positioning: pos,
      permissionLabel: formatMaterialPermission(pos),
      summary: String(row.summary ?? '').slice(0, 260),
      learningNotes: String(row.learningNotes ?? '').slice(0, 260),
      contentSnippet: tryReadLocalSnippet(String(row.relPath ?? ''), rawSnippet),
      domains: Array.isArray(row.domains) ? row.domains.map(String) : [],
      matchedBy: 'manual',
    });
    if (out.length >= maxCount) break;
  }
  return out;
}

const TERM_STOPWORDS = new Set(['产品', '系统', '平台', '方案', '项目', '业务', '工作', '管理', '设计', '优化', '经验', '分析', '数据', '支持', '流程']);

/** Extracts reusable domain terms from materials & track dictionaries to catch omitted master bullets. */
export function extractExpansionTerms(
  requirementText: string,
  materials: ContextMaterialItem[],
  directionKey?: string,
): string[] {
  const terms = new Set<string>();
  for (const m of materials) {
    for (const d of m.domains) {
      const clean = d.trim();
      if (clean.length >= 2 && !TERM_STOPWORDS.has(clean)) terms.add(clean);
    }
    const textPool = `${m.title} ${m.summary} ${m.learningNotes}`;
    for (const c of conceptsOf(textPool)) {
      if (c.length >= 2 && !TERM_STOPWORDS.has(c)) terms.add(c);
    }
    for (const token of textPool.match(/[A-Za-z][A-Za-z0-9-]{1,15}/g) ?? []) {
      terms.add(token);
    }
    // Extract 2-4 char Chinese domain noun phrases separated by punctuation or spaces
    for (const seg of textPool.split(/[\s、，,。；;：:（）()【】「」]+/)) {
      const s = seg.trim();
      if (/^[\u4e00-\u9fff]{2,6}$/.test(s) && !TERM_STOPWORDS.has(s)) {
        terms.add(s);
      }
    }
  }
  for (const dict of matchTrackDictionaries(requirementText, directionKey)) {
    for (const metric of dict.metrics) terms.add(metric);
    for (const deliv of dict.deliverables) {
      for (const seg of deliv.split(/[\s/与和、()（）]+/)) {
        if (seg.trim().length >= 2) terms.add(seg.trim());
      }
    }
  }
  return [...terms].slice(0, 24);
}

/**
 * Step 1 of Investigate mode (pure local, deterministic, 0 tokens):
 * 1. Scans ALL confirmed master bullets (including omitted old projects) + draft clarifications.
 * 2. Recommends relevant company reference materials separately (never crowds out personal facts).
 * 3. Extracts terms from matched materials & track rubric to perform secondary expansion search over omitted master bullets.
 */
export async function prepareInvestigationContext(
  userId: string,
  draft: Draft,
  requirement: Requirement,
  options: {
    masterFacts?: Fact[];
    directionId?: string;
    directionKey?: string;
    manualMaterialIds?: string[];
    manualFactIds?: string[];
    maxMaterials?: number;
  } = {},
): Promise<{
  personalCandidates: PersonalCandidateItem[];
  materialCandidates: ContextMaterialItem[];
  expandedTerms: string[];
  skeleton: ResumeSkeleton;
}> {
  const maxMaterials = Math.max(1, Math.min(6, options.maxMaterials ?? 4));
  const poolFacts = (options.masterFacts && options.masterFacts.length > 0 ? options.masterFacts : draft.facts).filter(
    (f) => f.kind === 'bullet' && (f.confirmed || f.provisional) && !f.archived && !['求职意向', '补充说明'].includes(f.section),
  );
  const inDraftIds = new Set(draft.picks.map((p) => p.factId));
  const reqConcepts = new Set(requirement.concepts ?? []);
  for (const c of conceptsOf(requirement.text)) reqConcepts.add(c);

  // 1. Company reference materials (separate ranking)
  let materialCandidates: ContextMaterialItem[] = [];
  if (options.manualMaterialIds && options.manualMaterialIds.length > 0) {
    materialCandidates = await loadSelectedMaterials(userId, options.manualMaterialIds, maxMaterials);
  } else {
    const rec = await recommendMaterialsForTarget(userId, {
      directionId: options.directionId,
      jobId: draft.jobId,
      limit: maxMaterials + 2,
    });
    const reqLower = normalize(requirement.text);
    const scoredMats = rec.recommendations
      .map((r) => {
        const m = r.material;
        const text = normalize(`${m.title} ${m.summary} ${m.learningNotes} ${m.domains.join(' ')}`);
        let reqScore = r.matchScore;
        for (const c of reqConcepts) {
          if (text.includes(normalize(c))) reqScore += 18;
        }
        if (similarity(reqLower, text) > 0.12) reqScore += 15;
        const pos = m.positioning || 'unassigned';
        return {
          item: {
            id: m.id,
            title: m.title,
            category: m.category,
            sourceGroup: m.sourceGroup,
            positioning: pos,
            permissionLabel: `${MATERIAL_POSITIONING_META[pos === 'unassigned' ? 'domain_study' : pos]?.label ?? '参考素材'}：${formatMaterialPermission(pos)}`,
            summary: m.summary.slice(0, 260),
            learningNotes: m.learningNotes.slice(0, 260),
            contentSnippet: tryReadLocalSnippet(m.relPath, m.contentSnippet),
            domains: m.domains,
            matchedBy: 'jd_recommend' as const,
            matchScore: Math.min(100, reqScore),
            matchReasons: r.matchReasons,
          },
          reqScore,
        };
      })
      .sort((a, b) => b.reqScore - a.reqScore)
      .slice(0, maxMaterials)
      .map((x) => x.item);
    materialCandidates = scoredMats;
  }

  // 2. Extract expansion terms from materials & PM track rubric
  const expandedTerms = extractExpansionTerms(requirement.text, materialCandidates, options.directionKey);
  const manualSet = new Set(options.manualFactIds ?? []);

  // 3. Score ALL personal confirmed bullets (including omitted ones)
  const personalCandidates: PersonalCandidateItem[] = [];
  for (const f of poolFacts) {
    const textLower = normalize(`${f.group} ${f.text} ${f.tags.join(' ')}`);
    const factConcepts = conceptsOf(textLower);
    const reasons: string[] = [];
    let score = 0;
    let matchedBy: PersonalCandidateItem['matchedBy'] = 'direct_concept';

    const inDraft = inDraftIds.has(f.id);
    if (inDraft) {
      score += 10;
      matchedBy = 'in_draft';
      reasons.push('已在当前草稿中');
    }

    const hitConcepts = [...reqConcepts].filter((c) => factConcepts.has(c) || textLower.includes(normalize(c)));
    if (hitConcepts.length > 0) {
      score += hitConcepts.length * 16;
      reasons.push(`直接命中要求：${hitConcepts.slice(0, 3).join('、')}`);
    }

    const sim = similarity(requirement.text, f.text);
    if (sim >= 0.14) {
      score += Math.round(sim * 40);
      reasons.push('语义相近');
    }

    const termHits = expandedTerms.filter((t) => textLower.includes(normalize(t)));
    if (termHits.length > 0) {
      score += termHits.length * 12;
      if (!inDraft && hitConcepts.length === 0) {
        matchedBy = 'material_term_expansion';
      }
      reasons.push(`关联术语补查命中：${termHits.slice(0, 3).join('、')}`);
    }

    if (manualSet.has(f.id)) {
      score += 100;
      matchedBy = 'manual';
      reasons.unshift('你手动固定');
    }

    if (score > 0 || inDraft || manualSet.has(f.id)) {
      personalCandidates.push({
        factId: f.id,
        section: f.section,
        group: f.group,
        text: f.text,
        delivery: f.delivery,
        inDraft,
        matchedBy,
        matchReasons: reasons,
        score,
      });
    }
  }

  personalCandidates.sort((a, b) => {
    if (a.matchedBy === 'manual' && b.matchedBy !== 'manual') return -1;
    if (b.matchedBy === 'manual' && a.matchedBy !== 'manual') return 1;
    return b.score - a.score;
  });

  return {
    personalCandidates: personalCandidates.slice(0, 14),
    materialCandidates,
    expandedTerms,
    skeleton: buildResumeSkeleton(options.masterFacts && options.masterFacts.length > 0 ? options.masterFacts : draft.facts),
  };
}
