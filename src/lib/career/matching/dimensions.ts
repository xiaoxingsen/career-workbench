import { parseSalaryRangeK } from '../discovery';
import type { DiscoveredJobView, DiscoverySettingsView } from '../discovery-types';
import { conceptsOf } from '../lexicon';
import type { ReferenceMaterialView, TargetDirectionView } from '../materials-types';
import { normalize } from '../text';
import type {
  CareerProfileView,
  JobDimensionScore,
  MatchDimensionId,
  MatchLensView,
} from './types';

export interface ScoringContext {
  lens: MatchLensView;
  profile: CareerProfileView;
  settings: DiscoverySettingsView;
  directions: TargetDirectionView[];
  materials: ReferenceMaterialView[];
  learningSkills: string[];
}

export function prepareScoringMaterials(materials: ReferenceMaterialView[]) {
  return materials.filter((m) => m.status !== 'archived').map((material) => {
    const text = `${material.title} ${material.summary} ${material.pmTracks.join(' ')} ${material.domains.join(' ')} ${material.learningNotes}`;
    return { material, normalizedText: normalize(text), concepts: Array.from(conceptsOf(text)) };
  });
}
type PreparedMaterials = ReturnType<typeof prepareScoringMaterials>;

export interface ScoredDimensionsResult {
  dimensions: JobDimensionScore[];
  compositeScore: number;
  resumeEvidenceScore: number;
  potentialScore: number;
  preferenceScore: number;
  bestDirectionKey: string;
  bestDirectionName: string;
  salaryMidK: number | null;
  recommendedMaterials: Array<{
    id: string;
    title: string;
    positioning: string;
    reason: string;
  }>;
}

export interface DimensionScorer {
  id: MatchDimensionId;
  label: string;
  isPotentialOnly: boolean;
  score: (job: DiscoveredJobView, ctx: ScoringContext, materials?: PreparedMaterials) => {
    score: number;
    summary: string;
    highlights: string[];
    gaps: string[];
    meta?: Record<string, unknown>;
  };
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

function textHits(haystack: string, keywords: string[]): string[] {
  return normalizedTextHits(normalize(haystack), keywords);
}

function normalizedTextHits(norm: string, keywords: string[]): string[] {
  const hits: string[] = [];
  for (const kw of keywords) {
    const clean = kw.trim();
    if (!clean) continue;
    const normKw = normalize(clean);
    if (normKw && norm.includes(normKw)) {
      hits.push(clean);
    }
  }
  return Array.from(new Set(hits));
}

const resumeEvidenceScorer: DimensionScorer = {
  id: 'resume_evidence',
  label: '母简历硬凭证',
  isPotentialOnly: false,
  score: (job) => {
    const hasJd = Boolean(job.jd?.trim() || (job.requirements && job.requirements.length > 0));
    if (!hasJd) {
      return {
        score: 0,
        summary: '未采集到完整 JD，暂无法核验母简历硬凭证（可重新采集或手动粘贴 JD 补齐）',
        highlights: [],
        gaps: ['缺少岗位 JD 正文，补齐后可自动核验硬凭证与技能缺口'],
      };
    }

    const base = clampScore(job.matchScore);
    const verifiedHighlights = (job.highlights ?? []).slice(0, 4);
    const missing = (job.missingSkills ?? []).slice(0, 4);
    const evidenceCount = (job.matchBreakdown ?? []).reduce(
      (sum, item) =>
        sum + (item.signals ?? []).reduce((acc, s) => acc + (s.evidenceFacts?.length ?? 0), 0),
      0,
    );
    const summary =
      base >= 75
        ? `母简历已确认事实强匹配（含 ${evidenceCount} 条证据片段）`
        : base >= 55
          ? `母简历具备核心基础（${evidenceCount} 条可举证经历），部分要求需补充细节`
          : `母简历直接命中较少（${evidenceCount} 条证据），建议谨慎投递或看清缺口`;

    return {
      score: base,
      summary,
      highlights: verifiedHighlights,
      gaps: missing.map((s) => `待验证/缺口：${s}`),
    };
  },
};

const directionFitScorer: DimensionScorer = {
  id: 'direction_fit',
  label: '求职方向匹配',
  isPotentialOnly: false,
  score: (job, ctx) => {
    const enabled = ctx.directions.filter((d) => d.enabled);
    if (enabled.length === 0) {
      return {
        score: 50,
        summary: '尚未启用求职方向预设，默认按通用 PM 视角评估',
        highlights: [],
        gaps: [],
        meta: { bestDirectionKey: '', bestDirectionName: '未指定方向' },
      };
    }

    const jobText = `${job.title} ${job.jd} ${job.requirements.map((r) => r.text).join(' ')}`;
    const jobConcepts = new Set(conceptsOf(jobText));
    const boosted = new Set(ctx.lens.directionBoost);
    const primaryKey = ctx.profile.stored.primaryDirectionKey;

    let best = enabled[0];
    let bestScore = -1;
    let bestHits: string[] = [];
    let bestMisses: string[] = [];

    for (const dir of enabled) {
      const kwList = Array.from(new Set([...dir.focusKeywords, ...dir.prioritySkills]));
      const hits = textHits(jobText, kwList);
      const conceptHits = kwList.filter((kw) =>
        [...conceptsOf(kw)].some((c) => jobConcepts.has(c)),
      );
      const mergedHits = Array.from(new Set([...hits, ...conceptHits]));
      const titleBoost = textHits(job.title, dir.focusKeywords).length * 10;
      const ratio = kwList.length > 0 ? mergedHits.length / Math.min(kwList.length, 6) : 0.4;
      let score = Math.round(ratio * 72 + titleBoost);
      // Single source of truth: the career profile's primary direction gets the full boost.
      // Directions merely ticked as "confirmed" in 方向与素材 (or listed as secondary) get a smaller boost,
      // so that switching the primary direction actually changes the ranking.
      if (dir.key === primaryKey) score += 12;
      else if (ctx.profile.stored.secondaryDirectionKeys.includes(dir.key) || dir.confirmed) score += 6;
      if (boosted.has(dir.key)) score += 15;
      score = clampScore(score);

      if (score > bestScore) {
        bestScore = score;
        best = dir;
        bestHits = mergedHits.slice(0, 5);
        bestMisses = kwList.filter((k) => !mergedHits.includes(k)).slice(0, 3);
      }
    }

    return {
      score: clampScore(bestScore),
      summary: `最贴近「${best.name}」方向${boosted.has(best.key) ? '（视角加权）' : ''}`,
      highlights: bestHits.map((k) => `命中方向关键词：${k}`),
      gaps: bestMisses.length ? [`该方向可重点挖掘：${bestMisses.join('、')}`] : [],
      meta: {
        bestDirectionKey: best.key,
        bestDirectionName: best.name,
      },
    };
  },
};

const materialPotentialScorer: DimensionScorer = {
  id: 'material_potential',
  label: '参考素材与成长潜力',
  isPotentialOnly: true,
  score: (job, ctx, materials = prepareScoringMaterials(ctx.materials)) => {
    const missing = job.missingSkills ?? [];
    const jobText = `${job.title} ${job.jd} ${missing.join(' ')}`;
    const jobConcepts = new Set(conceptsOf(jobText));

    const scoredMaterials = materials
      .map(({ material: m, normalizedText, concepts }) => {
        const overlap = concepts.filter((c) => jobConcepts.has(c));
        const missingHits = normalizedTextHits(normalizedText, missing);
        let pts = overlap.length * 8 + missingHits.length * 14 + Math.round((m.valueScore ?? 50) * 0.25);
        if (m.status === 'learning' || m.status === 'shortlisted') pts += 10;
        if (m.positioning === 'portfolio_case' || m.positioning === 'domain_study') pts += 8;
        if (m.positioning === 'verified_work') pts += 10;
        const reasonParts: string[] = [];
        if (missingHits.length) reasonParts.push(`可补缺口 ${missingHits.slice(0, 2).join('、')}`);
        else if (overlap.length) reasonParts.push(`领域/概念重叠 ${overlap.slice(0, 2).join('、')}`);
        if (m.positioning === 'verified_work') reasonParts.push('📘项目原档·可2档扩写');
        else if (m.positioning === 'portfolio_case') reasonParts.push('📙升维蓝本·作品集案例');
        else if (m.positioning === 'domain_study') reasonParts.push('📙升维蓝本·行业方案');
        if (m.linkedGroups && m.linkedGroups.length > 0) {
          reasonParts.push(`已绑「${m.linkedGroups[0]}」`);
        }
        return {
          material: m,
          pts,
          overlapCount: overlap.length + missingHits.length,
          reason: reasonParts.join(' · ') || '通用 PM 参考沉淀',
        };
      })
      .filter((entry) => entry.overlapCount > 0)
      .sort((a, b) => b.pts - a.pts);

    const topMaterials = scoredMaterials.slice(0, 3).map((e) => ({
      id: e.material.id,
      title: e.material.title,
      positioning: e.material.positioning,
      reason: e.reason,
    }));

    const learningHits = textHits(jobText, ctx.learningSkills);
    const rawScore =
      topMaterials.length > 0 || learningHits.length > 0
        ? clampScore(
            35 +
              Math.min(40, scoredMaterials.slice(0, 3).reduce((acc, s) => acc + s.overlapCount * 9, 0)) +
              Math.min(25, learningHits.length * 12),
          )
        : 20;

    return {
      score: rawScore,
      summary:
        topMaterials.length > 0
          ? `发现 ${topMaterials.length} 份公司/行业参考素材与在学技能可辅助准备（仅作潜力提示，不改写母简历分）`
          : '暂无强关联外部参考素材（不影响母简历实证分）',
      highlights: [
        ...topMaterials.map((m) => `参考素材：${m.title}（${m.reason}）`),
        ...learningHits.slice(0, 2).map((s) => `在学技能：${s}`),
      ],
      gaps:
        missing.length > 0 && topMaterials.length === 0
          ? [`缺口技能「${missing.slice(0, 2).join('、')}」尚无对应参考素材`]
          : [],
      meta: { recommendedMaterials: topMaterials },
    };
  },
};

const preferenceFitScorer: DimensionScorer = {
  id: 'preference_fit',
  label: '偏好与条件匹配',
  isPotentialOnly: false,
  score: (job, ctx) => {
    const prefOverrides = ctx.lens.preferenceOverrides;
    const minSalaryK =
      prefOverrides.minSalaryK ??
      (ctx.profile.stored.targetSalaryMinK > 0
        ? ctx.profile.stored.targetSalaryMinK
        : ctx.settings.minSalaryK);
    const maxSalaryK = ctx.profile.stored.targetSalaryMaxK;
    const preferredCities =
      prefOverrides.preferredCities && prefOverrides.preferredCities.length > 0
        ? prefOverrides.preferredCities
        : ctx.profile.stored.preferredCities;
    const workModes =
      prefOverrides.workModes && prefOverrides.workModes.length > 0
        ? prefOverrides.workModes
        : ctx.profile.stored.workModes;
    const companyStages =
      prefOverrides.companyStages && prefOverrides.companyStages.length > 0
        ? prefOverrides.companyStages
        : ctx.profile.stored.companyStages;

    const range = parseSalaryRangeK(job.salary);
    const salaryMidK = range ? Math.round((range.minK + range.maxK) / 2) : null;

    let score = 65;
    const highlights: string[] = [];
    const gaps: string[] = [];

    if (range) {
      if (minSalaryK > 0) {
        if (range.maxK < minSalaryK) {
          score -= 32;
          gaps.push(`薪资上限 ${range.maxK}K 低于期望下限 ${minSalaryK}K`);
        } else if (range.minK >= minSalaryK) {
          score += 18;
          highlights.push(`薪资 ${job.salary} 达标（≥${minSalaryK}K）`);
        } else {
          score += 5;
          highlights.push(`薪资区间 ${job.salary} 覆盖期望下限 ${minSalaryK}K`);
        }
      } else {
        score += 8;
        highlights.push(`已标明薪资：${job.salary}`);
      }
      if (maxSalaryK > 0 && range.maxK >= maxSalaryK) {
        score += 6;
      }
    } else if (minSalaryK > 0) {
      score -= 8;
      gaps.push('岗位未标明薪资区间');
    }

    if (preferredCities.length > 0) {
      const cityHit = preferredCities.some(
        (c) => job.city.includes(c) || c.includes(job.city),
      );
      if (job.city && cityHit) {
        score += 12;
        highlights.push(`目标城市命中：${job.city}`);
      } else if (job.city) {
        score -= 22;
        gaps.push(`城市「${job.city}」不在偏好（${preferredCities.join('/')}）`);
      }
    }

    const fullText = `${job.title} ${job.company} ${job.jd}`;
    if (workModes.length > 0) {
      const modeHits = textHits(fullText, workModes);
      if (modeHits.length > 0) {
        score += 8;
        highlights.push(`工作模式匹配：${modeHits.join('/')}`);
      }
    }
    if (companyStages.length > 0) {
      const stageHits = textHits(fullText, companyStages);
      if (stageHits.length > 0) {
        score += 6;
        highlights.push(`公司阶段命中：${stageHits.join('/')}`);
      }
    }

    if (prefOverrides.mustIncludeKeywords?.length) {
      const mustHits = textHits(fullText, prefOverrides.mustIncludeKeywords);
      if (mustHits.length > 0) {
        score += Math.min(14, mustHits.length * 7);
        highlights.push(`必含关键词命中：${mustHits.join('、')}`);
      } else {
        score -= 18;
        gaps.push(`未命中视角必含词：${prefOverrides.mustIncludeKeywords.join('、')}`);
      }
    }

    const allExcludes = Array.from(
      new Set([
        ...(prefOverrides.excludeKeywords ?? []),
        ...ctx.profile.stored.dealbreakers,
      ]),
    );
    if (allExcludes.length > 0) {
      const badHits = textHits(fullText, allExcludes);
      if (badHits.length > 0) {
        score -= Math.min(40, badHits.length * 20);
        gaps.push(`触发避坑/排除词：${badHits.join('、')}`);
      }
    }

    if (job.filterReasons.length > 0) {
      score -= 25;
      gaps.push(`命中采集过滤规则：${job.filterReasons[0]}`);
    }

    const clamped = clampScore(score);
    return {
      score: clamped,
      summary:
        clamped >= 75
          ? '薪资、城市与个人偏好高度契合'
          : clamped >= 50
            ? '条件基本可接受，建议留意标注的差异项'
            : '薪资/城市或避坑条件存在明显冲突',
      highlights,
      gaps,
      meta: { salaryMidK },
    };
  },
};

export const DIMENSION_SCORERS: DimensionScorer[] = [
  resumeEvidenceScorer,
  directionFitScorer,
  materialPotentialScorer,
  preferenceFitScorer,
];

export function scoreJobWithContext(
  job: DiscoveredJobView,
  ctx: ScoringContext,
  materials?: PreparedMaterials,
): ScoredDimensionsResult {
  const weights = ctx.lens.weights;
  const totalWeight =
    Math.max(1, weights.resume_evidence + weights.direction_fit + weights.material_potential + weights.preference_fit);

  const dimensions: JobDimensionScore[] = [];
  let weightedSum = 0;
  let resumeEvidenceScore = clampScore(job.matchScore);
  let potentialScore = 0;
  let preferenceScore = 50;
  let bestDirectionKey = '';
  let bestDirectionName = '通用';
  let salaryMidK: number | null = null;
  let recommendedMaterials: ScoredDimensionsResult['recommendedMaterials'] = [];

  for (const scorer of DIMENSION_SCORERS) {
    const raw = scorer.score(job, ctx, materials);
    const weight = weights[scorer.id] ?? 0;
    const contribution = Math.round(((raw.score * weight) / totalWeight) * 10) / 10;
    weightedSum += (raw.score * weight) / totalWeight;

    dimensions.push({
      id: scorer.id,
      label: scorer.label,
      score: raw.score,
      weight,
      weightedContribution: contribution,
      summary: raw.summary,
      highlights: raw.highlights,
      gaps: raw.gaps,
      isPotentialOnly: scorer.isPotentialOnly,
    });

    if (scorer.id === 'resume_evidence') resumeEvidenceScore = raw.score;
    if (scorer.id === 'material_potential') {
      potentialScore = raw.score;
      if (Array.isArray(raw.meta?.recommendedMaterials)) {
        recommendedMaterials = raw.meta
          .recommendedMaterials as ScoredDimensionsResult['recommendedMaterials'];
      }
    }
    if (scorer.id === 'preference_fit') {
      preferenceScore = raw.score;
      salaryMidK = typeof raw.meta?.salaryMidK === 'number' ? raw.meta.salaryMidK : null;
    }
    if (scorer.id === 'direction_fit') {
      bestDirectionKey = String(raw.meta?.bestDirectionKey ?? '');
      bestDirectionName = String(raw.meta?.bestDirectionName ?? '通用');
    }
  }

  return {
    dimensions,
    compositeScore: clampScore(weightedSum),
    resumeEvidenceScore,
    potentialScore,
    preferenceScore,
    bestDirectionKey,
    bestDirectionName,
    salaryMidK,
    recommendedMaterials,
  };
}
