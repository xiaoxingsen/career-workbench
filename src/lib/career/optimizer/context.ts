import { extname } from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import { careerReferenceMaterials } from '@/lib/db/schema-career';
import { extractNamedSkills } from '../growth';
import { conceptsOf } from '../lexicon';
import {
  listMaterialsLinkedToTarget,
  listReferenceMaterials,
  recommendMaterialsForTarget,
  resolveMaterialLocalPath,
} from '../materials';
import {
  MATERIAL_POSITIONING_META,
  type MaterialPositioning,
  type ReferenceMaterialView,
} from '../materials-types';
import { normalize, similarity } from '../text';
import { matchTrackDictionaries } from './pm-rubric';
import type { ContextMaterialItem, PersonalCandidateItem, ResumeSkeleton } from './types';
import type { Draft, Fact, Requirement, RewriteDepth } from '../types';

const POSITIONING_PERMISSION_MAP: Record<MaterialPositioning, string> = {
  verified_work: '本人已核实参与：可直接补全真实业务场景、产品动作与实测结果（仍须避免夸大头衔）',
  domain_study: '行业/标杆方案参考：单句精修严禁偷渡数字；整体跨库定制（嫁接/重构模式）可借鉴其标准产品架构、规则闭环与业务流程融入经历（严禁冒充竞品雇主）',
  portfolio_case: '个人方案/作品集：可融合产品设计思路、状态机规则与结构表达拼接为个人项目经历或作品方案（注明真实角色/校验状态）',
  unassigned: '业务/方案切片素材：批量导入的可融合业务素材，整体跨库定制（嫁接/重构模式）可参与按 JD 召回并融合拼入工作要点与项目经历',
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

const LOCAL_TEXT_CACHE = new Map<string, { mtimeMs: number; text: string }>();
const MAX_LOCAL_TEXT_CACHE = 300;

export function getCachedLocalMaterialText(relPath: string): string {
  const trimmed = relPath.trim();
  if (!trimmed) return '';
  const ext = extname(trimmed).toLowerCase();
  if (ext !== '.md' && ext !== '.markdown' && ext !== '.txt') return '';
  try {
    const abs = resolveMaterialLocalPath(trimmed);
    if (!abs || !existsSync(abs)) return '';
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(abs).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    const cached = LOCAL_TEXT_CACHE.get(abs);
    if (cached && cached.mtimeMs === mtimeMs && mtimeMs > 0) {
      return cached.text;
    }
    const text = readFileSync(abs, 'utf-8').slice(0, 60000);
    if (LOCAL_TEXT_CACHE.size >= MAX_LOCAL_TEXT_CACHE) {
      const oldestKey = LOCAL_TEXT_CACHE.keys().next().value;
      if (oldestKey) LOCAL_TEXT_CACHE.delete(oldestKey);
    }
    LOCAL_TEXT_CACHE.set(abs, { mtimeMs, text });
    return text;
  } catch {
    // ignore unreachable local files
  }
  return '';
}

function readFullLocalMaterialText(relPath: string): string {
  return getCachedLocalMaterialText(relPath);
}

function splitMarkdownParagraphs(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let buf: string[] = [];
  let activeHeading = '';

  const flush = () => {
    const body = buf.join(' ').replace(/\s+/g, ' ').trim();
    if (body.length >= 16) {
      blocks.push(activeHeading && !body.startsWith(activeHeading) ? `${activeHeading}：${body}` : body);
    }
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flush();
      activeHeading = headingMatch[1].trim();
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    buf.push(trimmed);
  }
  flush();

  if (blocks.length === 0) {
    return [normalized.replace(/\s+/g, ' ').slice(0, 1400)];
  }
  return blocks;
}

/**
 * Extracts up to `maxChars` (default 1400) of the most relevant sections from a local
 * `.md/.txt` file (or stored snippet/notes fallback) scored against `queryText`.
 */
export function extractRelevantMaterialSnippet(input: {
  relPath?: string;
  currentSnippet?: string;
  summary?: string;
  learningNotes?: string;
  queryText?: string;
  maxChars?: number;
}): string {
  const maxChars = Math.max(200, Math.min(4000, input.maxChars ?? 1600));
  const localFull = input.relPath ? readFullLocalMaterialText(input.relPath) : '';
  const fallbackPool = [input.currentSnippet?.trim(), input.summary?.trim(), input.learningNotes?.trim()]
    .filter(Boolean)
    .join('\n\n');
  const sourceText = localFull || fallbackPool;
  if (!sourceText) return '';

  const paragraphs = splitMarkdownParagraphs(sourceText);
  if (paragraphs.length <= 1 || !input.queryText?.trim()) {
    return paragraphs.join('\n').slice(0, maxChars);
  }

  const query = input.queryText.trim();
  const queryNorm = normalize(query);
  const queryConcepts = conceptsOf(query);
  const queryTokens = new Set<string>();
  for (const c of queryConcepts) queryTokens.add(normalize(c));
  for (const tok of query.match(/[A-Za-z][A-Za-z0-9_-]{1,20}/g) ?? []) {
    queryTokens.add(tok.toLowerCase());
  }
  for (const seg of query.split(/[\s、，,。；;：:（）()【】「」|/]+/)) {
    const s = seg.trim();
    if (/^[\u4e00-\u9fff]{2,8}$/.test(s) && !TERM_STOPWORDS.has(s)) {
      queryTokens.add(normalize(s));
    }
  }

  const scored = paragraphs.map((p, idx) => {
    const pNorm = normalize(p);
    let score = 0;
    for (const tok of queryTokens) {
      if (tok && pNorm.includes(tok)) {
        score += tok.length >= 4 ? 14 : 9;
      }
    }
    const sim = similarity(queryNorm, pNorm);
    if (sim > 0.05) score += Math.round(sim * 40);
    // Slight preference for substantive paragraphs with rules/numbers/metrics
    if (/\d+|规则|校验|异常|兜底|验收|口径|流程|评测/.test(p)) score += 3;
    return { idx, p, score };
  });

  const maxParagraphs = maxChars >= 2400 ? 7 : 4;
  const hasMatches = scored.some((s) => s.score > 3);
  const ranked = (
    hasMatches ? scored.filter((s) => s.score > 3).sort((a, b) => b.score - a.score) : scored
  ).slice(0, maxParagraphs);

  const chosen: typeof ranked = [];
  let total = 0;
  for (const item of ranked) {
    if (total + item.p.length > maxChars && chosen.length > 0) continue;
    chosen.push(item);
    total += item.p.length + 1;
    if (total >= maxChars) break;
  }
  chosen.sort((a, b) => a.idx - b.idx);
  return chosen
    .map((item) => item.p)
    .join('\n')
    .slice(0, maxChars);
}

function tokenizeSearchQuery(query: string): string[] {
  const clean = query.trim();
  if (!clean) return [];
  const tokens = new Set<string>();
  for (const c of conceptsOf(clean)) {
    const nc = normalize(c);
    if (nc.length >= 2) tokens.add(nc);
  }
  for (const tok of clean.match(/[A-Za-z][A-Za-z0-9._-]{1,24}/g) ?? []) {
    tokens.add(tok.toLowerCase());
  }
  for (const seg of clean.split(/[\s、，,。；;：:（）()【】「」|/+\n]+/)) {
    const s = seg.trim();
    if (/^[\u4e00-\u9fff]{2,12}$/.test(s) && !TERM_STOPWORDS.has(s)) {
      const ns = normalize(s);
      if (ns.length >= 2) tokens.add(ns);
      // Extract 2-3 char bigrams/phrases inside long Chinese clauses
      if (s.length >= 4 && s.length <= 12) {
        for (let i = 0; i <= s.length - 2; i += 1) {
          const sub = s.slice(i, i + 2);
          if (!TERM_STOPWORDS.has(sub)) tokens.add(normalize(sub));
        }
      }
    }
  }
  return Array.from(tokens).slice(0, 60);
}

export interface MaterialPoolSearchHit {
  material: ReferenceMaterialView;
  score: number;
  matchedTerms: string[];
  previewExcerpt: string;
}

/**
 * Full-pool relevance search across SQLite metadata AND cached disk `.md/.txt` slice text.
 * Treats `verified_work`, `unassigned`, `portfolio_case`, and `domain_study` fairly with only
 * a modest +8 tie-breaker for `verified_work`, so high-relevance industry/project slices are never starved.
 */
export async function searchMaterialsInPool(input: {
  userId: string;
  query: string;
  positioning?: string;
  excludeIds?: string[];
  topK?: number;
}): Promise<MaterialPoolSearchHit[]> {
  await dbReady;
  const poolRes = await listReferenceMaterials(input.userId, { limit: 400 });
  const excludeSet = new Set((input.excludeIds ?? []).map((x) => x.trim()).filter(Boolean));
  const targetPos = input.positioning?.trim();
  const activePool = poolRes.items.filter(
    (m) => m.status !== 'archived' && !excludeSet.has(m.id) && (!targetPos || m.positioning === targetPos),
  );
  if (activePool.length === 0) return [];

  const queryText = input.query.trim();
  const queryNorm = normalize(queryText);
  const queryConcepts = new Set(conceptsOf(queryText));
  const querySkills = new Set(extractNamedSkills(queryText).map((s) => normalize(s)));
  const queryTokens = tokenizeSearchQuery(queryText);
  const topK = Math.max(1, Math.min(30, input.topK ?? 12));

  const scored: MaterialPoolSearchHit[] = activePool.map((m) => {
    const diskText = m.relPath ? getCachedLocalMaterialText(m.relPath).slice(0, 12000) : '';
    const metaHay = `${m.title} ${m.summary} ${m.category} ${m.sourceGroup} ${m.pmTracks.join(' ')} ${m.domains.join(' ')} ${m.learningNotes}`;
    const fullHay = `${metaHay}\n${m.contentSnippet.slice(0, 1600)}\n${diskText}`;
    const metaNorm = normalize(metaHay);
    const fullNorm = normalize(fullHay);

    let score = Math.round(m.valueScore * 0.2);
    // Gentle tie-breaker for verified_work without starving unassigned/domain_study slices
    if (m.positioning === 'verified_work') score += 8;
    else if (m.positioning === 'portfolio_case') score += 4;
    if (m.status === 'shortlisted' || m.status === 'learning') score += 3;

    const matchedTerms = new Set<string>();

    const matConcepts = new Set(conceptsOf(fullHay));
    let conceptHits = 0;
    for (const c of queryConcepts) {
      if (matConcepts.has(c)) {
        conceptHits += 1;
        matchedTerms.add(c);
      }
    }
    score += Math.min(36, conceptHits * 8);

    let skillHits = 0;
    for (const sk of querySkills) {
      if (sk.length >= 2 && fullNorm.includes(sk)) {
        skillHits += 1;
        matchedTerms.add(sk);
      }
    }
    score += Math.min(24, skillHits * 6);

    let tokenHits = 0;
    for (const tok of queryTokens) {
      if (tok && fullNorm.includes(tok)) {
        tokenHits += metaNorm.includes(tok) ? 1.5 : 1;
        if (matchedTerms.size < 8) matchedTerms.add(tok);
      }
    }
    score += Math.min(28, Math.round(tokenHits * 3.5));

    const titleNorm = normalize(m.title);
    if (titleNorm && queryNorm.includes(titleNorm)) {
      score += 14;
      matchedTerms.add(m.title);
    }

    const previewExcerpt = extractRelevantMaterialSnippet({
      relPath: m.relPath,
      currentSnippet: m.contentSnippet,
      summary: m.summary,
      learningNotes: m.learningNotes,
      queryText,
      maxChars: 420,
    });

    return {
      material: m,
      score: Math.min(120, score),
      matchedTerms: Array.from(matchedTerms).slice(0, 6),
      previewExcerpt,
    };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.material.valueScore - a.material.valueScore ||
      a.material.title.localeCompare(b.material.title, 'zh-CN'),
  );
  return scored.slice(0, topK);
}

export interface DeepMaterialDetail {
  id: string;
  title: string;
  positioning: MaterialPositioning;
  category: string;
  sourceGroup: string;
  domains: string[];
  summary: string;
  fullExcerpt: string;
}

/** Reads deep query-focused excerpts (default 3200 chars) from up to 5 specified materials. */
export async function readMaterialsDeepDetail(input: {
  userId: string;
  materialIds: string[];
  queryText?: string;
  maxCharsPerItem?: number;
}): Promise<DeepMaterialDetail[]> {
  const maxChars = Math.max(400, Math.min(4000, input.maxCharsPerItem ?? 3200));
  const cleanIds = Array.from(new Set(input.materialIds.map((x) => x.trim()).filter(Boolean))).slice(0, 5);
  if (cleanIds.length === 0) return [];
  const loaded = await loadSelectedMaterials(input.userId, cleanIds, cleanIds.length, {
    queryText: input.queryText,
    maxCharsPerItem: maxChars,
  });
  return loaded.map((item) => ({
    id: item.id,
    title: item.title,
    positioning: item.positioning,
    category: item.category,
    sourceGroup: item.sourceGroup,
    domains: item.domains,
    summary: item.summary,
    fullExcerpt: item.contentSnippet,
  }));
}

export async function loadSelectedMaterials(
  userId: string,
  materialIds: string[] = [],
  maxCount = 6,
  options: {
    queryText?: string;
    autoLinkGroup?: string;
    autoLinkFactId?: string;
    maxCharsPerItem?: number;
  } = {},
): Promise<ContextMaterialItem[]> {
  await dbReady;
  const linkedRows =
    options.autoLinkGroup || options.autoLinkFactId
      ? await listMaterialsLinkedToTarget(userId, {
          group: options.autoLinkGroup,
          factId: options.autoLinkFactId,
        })
      : [];

  if (materialIds.length === 0 && linkedRows.length === 0) return [];

  const rows = (await db
    .select()
    .from(careerReferenceMaterials)
    .where(eq(careerReferenceMaterials.userId, userId))) as Array<Record<string, unknown>>;

  const rowById = new Map<string, Record<string, unknown>>(rows.map((r) => [String(r.id), r]));
  const orderedIds: Array<{ id: string; matchedBy: ContextMaterialItem['matchedBy'] }> = [];
  const seen = new Set<string>();

  for (const id of materialIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push({ id, matchedBy: 'manual' });
  }
  const targetFactId = options.autoLinkFactId?.trim() ?? '';
  for (const linked of linkedRows) {
    if (seen.has(linked.id)) continue;
    seen.add(linked.id);
    const isFactHit = Boolean(targetFactId && (linked.linkedFactIds.includes(targetFactId) || linked.linkedFactId === targetFactId));
    orderedIds.push({ id: linked.id, matchedBy: isFactHit ? 'linked_fact' : 'linked_group' });
  }

  const out: ContextMaterialItem[] = [];
  for (const entry of orderedIds) {
    const row = rowById.get(entry.id);
    if (!row) continue;
    const pos = (String(row.positioning ?? 'unassigned') as MaterialPositioning) || 'unassigned';
    const rawSnippet = String(row.contentSnippet ?? '');
    const summary = String(row.summary ?? '').slice(0, 360);
    const learningNotes = String(row.learningNotes ?? '').slice(0, 360);
    const relPath = String(row.relPath ?? '');
    out.push({
      id: entry.id,
      title: String(row.title ?? ''),
      category: String(row.category ?? ''),
      sourceGroup: String(row.sourceGroup ?? ''),
      positioning: pos,
      permissionLabel: formatMaterialPermission(pos),
      summary,
      learningNotes,
      relPath,
      contentSnippet: extractRelevantMaterialSnippet({
        relPath,
        currentSnippet: rawSnippet,
        summary,
        learningNotes,
        queryText: options.queryText,
        maxChars: options.maxCharsPerItem ?? 2400,
      }),
      domains: Array.isArray(row.domains) ? row.domains.map(String) : [],
      linkedGroups: Array.isArray(row.linkedGroups) ? row.linkedGroups.map(String) : [],
      linkedFactIds: Array.isArray(row.linkedFactIds) ? row.linkedFactIds.map(String) : [],
      matchedBy: entry.matchedBy,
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
  recommendedDepth: RewriteDepth;
  depthRecommendationReason: string;
}> {
  const maxMaterials = Math.max(1, Math.min(6, options.maxMaterials ?? 5));
  const poolFacts = (options.masterFacts && options.masterFacts.length > 0 ? options.masterFacts : draft.facts).filter(
    (f) => f.kind === 'bullet' && (f.confirmed || f.provisional) && !f.archived && !['求职意向', '补充说明'].includes(f.section),
  );
  const inDraftIds = new Set(draft.picks.map((p) => p.factId));
  const reqConcepts = new Set(requirement.concepts ?? []);
  for (const c of conceptsOf(requirement.text)) reqConcepts.add(c);

  // 1. Company reference materials (linked materials + JD recommendation)
  let materialCandidates: ContextMaterialItem[] = [];
  if (options.manualMaterialIds && options.manualMaterialIds.length > 0) {
    materialCandidates = await loadSelectedMaterials(userId, options.manualMaterialIds, maxMaterials, {
      queryText: requirement.text,
    });
  } else {
    const rec = await recommendMaterialsForTarget(userId, {
      directionId: options.directionId,
      jobId: draft.jobId,
      limit: maxMaterials + 4,
    });
    const draftGroups = Array.from(new Set(poolFacts.map((f) => normalize(f.group)).filter(Boolean)));
    const reqLower = normalize(requirement.text);
    const scoredMats = rec.recommendations
      .map((r) => {
        const m = r.material;
        const snippet = extractRelevantMaterialSnippet({
          relPath: m.relPath,
          currentSnippet: m.contentSnippet,
          summary: m.summary,
          learningNotes: m.learningNotes,
          queryText: requirement.text,
          maxChars: 1400,
        });
        const text = normalize(`${m.title} ${m.summary} ${m.learningNotes} ${m.domains.join(' ')} ${snippet}`);
        let reqScore = r.matchScore;
        for (const c of reqConcepts) {
          if (text.includes(normalize(c))) reqScore += 18;
        }
        if (similarity(reqLower, text) > 0.12) reqScore += 15;
        const isLinkedGroup = m.linkedGroups.some((g) => draftGroups.includes(normalize(g)));
        if (isLinkedGroup) reqScore += 16;
        const pos = m.positioning || 'unassigned';
        return {
          item: {
            id: m.id,
            title: m.title,
            category: m.category,
            sourceGroup: m.sourceGroup,
            positioning: pos,
            permissionLabel: `${MATERIAL_POSITIONING_META[pos === 'unassigned' ? 'domain_study' : pos]?.label ?? '参考素材'}：${formatMaterialPermission(pos)}`,
            summary: m.summary.slice(0, 320),
            learningNotes: m.learningNotes.slice(0, 320),
            relPath: m.relPath,
            contentSnippet: snippet,
            domains: m.domains,
            linkedGroups: m.linkedGroups,
            linkedFactIds: m.linkedFactIds,
            matchedBy: isLinkedGroup ? ('linked_group' as const) : ('jd_recommend' as const),
            matchScore: Math.min(100, reqScore),
            matchReasons: isLinkedGroup ? ['已绑定母简历经历组', ...r.matchReasons] : r.matchReasons,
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

  // 4. Recommend rewrite depth based on direct master hit vs verified_work vs study blueprint hit
  const directMasterHit = personalCandidates.some((c) => c.matchReasons.some((r) => r.startsWith('直接命中要求')));
  const materialMatchesReq = (m: ContextMaterialItem) => {
    const mNorm = normalize(`${m.title} ${m.summary} ${m.learningNotes} ${m.contentSnippet} ${m.domains.join(' ')}`);
    return [...reqConcepts].some((c) => mNorm.includes(normalize(c))) || similarity(normalize(requirement.text), mNorm) >= 0.12;
  };
  const verifiedWorkHit = materialCandidates.find((m) => m.positioning === 'verified_work' && materialMatchesReq(m));
  const blueprintHit = materialCandidates.find(
    (m) => (m.positioning === 'domain_study' || m.positioning === 'portfolio_case') && materialMatchesReq(m),
  );

  let recommendedDepth: RewriteDepth = 'faithful';
  let depthRecommendationReason = '母简历原句已直接命中要求，建议先用【1档·原貌精修】微调表达。';

  if (!directMasterHit && verifiedWorkHit) {
    recommendedDepth = 'enrich';
    depthRecommendationReason = `母简历原句未直接写出细节，但📘原档《${verifiedWorkHit.title}》含相关证据，推荐用【2档·素材扩写】还原过程细节。`;
  } else if (!directMasterHit && blueprintHit) {
    recommendedDepth = 'elevate';
    depthRecommendationReason = `母简历存在冲刺缺口，但📙蓝本《${blueprintHit.title}》命中目标要求，可借该蓝本用【3档·升维重构】嫁接机制（含圆场底牌）。`;
  } else if (directMasterHit && verifiedWorkHit) {
    recommendedDepth = 'enrich';
    depthRecommendationReason = `原句已命中，且📘原档《${verifiedWorkHit.title}》可补齐业务边界细节，可选【2档·素材扩写】。`;
  }

  return {
    personalCandidates: personalCandidates.slice(0, 14),
    materialCandidates,
    expandedTerms,
    skeleton: buildResumeSkeleton(options.masterFacts && options.masterFacts.length > 0 ? options.masterFacts : draft.facts),
    recommendedDepth,
    depthRecommendationReason,
  };
}
