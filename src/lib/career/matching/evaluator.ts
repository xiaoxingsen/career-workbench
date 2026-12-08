import { generateText, type LanguageModel } from 'ai';
import { and, desc, eq } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerDiscoveredJobs,
  careerMasterRevisions,
  careerReferenceMaterials,
  careerSkillsGrowth,
} from '@/lib/db/schema-career';
import type { DiscoveredJobView, DiscoverySettingsView } from '../discovery-types';
import { eligibleFacts } from '../master';
import { listTargetDirections } from '../materials';
import { getDirectionEvidenceGuide, type ReferenceMaterialView } from '../materials-types';
import { DE_AI_WRITING_RULES, wrapUntrustedJd } from '../model';
import type { Fact } from '../types';
import { prepareScoringMaterials, scoreJobWithContext, type ScoringContext } from './dimensions';
import { getMatchLens } from './lenses';
import { getCareerProfile } from './profile';
import {
  QUADRANT_X_THRESHOLD,
  QUADRANT_Y_THRESHOLD,
  type CareerProfileView,
  type DiscoveryQuadrant,
  type DiscoveryVisualSummary,
  type JobAiSemanticReview,
  type JobLensEvaluation,
  type MatchLensView,
} from './types';

export { QUADRANT_X_THRESHOLD, QUADRANT_Y_THRESHOLD };

function readPersistedAiReview(sourceMeta: Record<string, unknown>): JobAiSemanticReview | null {
  const raw = sourceMeta?.aiReview;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.verdict !== 'string' || typeof r.rationale !== 'string') return null;
  const verdict =
    r.verdict === 'strong_go' ||
    r.verdict === 'worth_tailoring' ||
    r.verdict === 'stretch' ||
    r.verdict === 'skip'
      ? r.verdict
      : 'worth_tailoring';
  return {
    verdict,
    verdictLabel: String(r.verdictLabel ?? '待精修冲刺'),
    scoreAdjustment: Number.isFinite(Number(r.scoreAdjustment)) ? Number(r.scoreAdjustment) : 0,
    rationale: String(r.rationale),
    matchedStrengths: Array.isArray(r.matchedStrengths) ? r.matchedStrengths.map(String) : [],
    keyRisks: Array.isArray(r.keyRisks) ? r.keyRisks.map(String) : [],
    suggestedAngle: String(r.suggestedAngle ?? ''),
    recommendedDirectionKey: String(r.recommendedDirectionKey ?? ''),
    recommendedMaterialIds: Array.isArray(r.recommendedMaterialIds)
      ? r.recommendedMaterialIds.map(String)
      : [],
    modelUsed: String(r.modelUsed ?? 'local'),
    reviewedAt: String(r.reviewedAt ?? ''),
    profileUpdatedAt:
      typeof r.profileUpdatedAt === 'string' && r.profileUpdatedAt ? r.profileUpdatedAt : null,
    lensId: typeof r.lensId === 'string' ? r.lensId : undefined,
    masterRevision: Number.isFinite(Number(r.masterRevision)) && r.masterRevision !== undefined
      ? Number(r.masterRevision)
      : undefined,
  };
}

/**
 * Determines whether a persisted AI review is out of date relative to the current scoring context.
 * A review is stale when the career profile was saved after the review, the active lens differs,
 * or the master resume revision moved on. Stale reviews keep their text but never adjust scores.
 */
export function detectAiReviewStaleness(
  review: JobAiSemanticReview,
  ctx: Pick<ScoringContext, 'lens' | 'profile'>,
): string[] {
  const reasons: string[] = [];
  const profileUpdatedAt = ctx.profile.stored.updatedAt;
  if (profileUpdatedAt) {
    if (review.profileUpdatedAt !== undefined && review.profileUpdatedAt !== null) {
      if (review.profileUpdatedAt !== profileUpdatedAt) reasons.push('职业画像已更新');
    } else {
      const reviewedMs = Date.parse(review.reviewedAt);
      const profileMs = Date.parse(profileUpdatedAt);
      if (!Number.isFinite(reviewedMs) || (Number.isFinite(profileMs) && profileMs > reviewedMs)) {
        reasons.push('职业画像已更新');
      }
    }
  }
  if (review.lensId && ctx.lens.id && review.lensId !== ctx.lens.id) {
    reasons.push('评分视角已切换');
  }
  const currentRevision = ctx.profile.snapshot.masterRevision;
  if (
    typeof review.masterRevision === 'number' &&
    currentRevision > 0 &&
    review.masterRevision !== currentRevision
  ) {
    reasons.push('母简历已更新');
  }
  return reasons;
}

/**
 * Quadrant thresholds are shared with the visual board so that dot colour, quadrant counts and
 * list filtering always agree: X (composite) split at 65, Y (preference) split at 60.
 */
export function classifyQuadrant(
  compositeScore: number,
  preferenceScore: number,
): DiscoveryQuadrant {
  const highFit = compositeScore >= QUADRANT_X_THRESHOLD;
  const highPref = preferenceScore >= QUADRANT_Y_THRESHOLD;
  if (highFit && highPref) return 'priority_target';
  if (highFit) return 'high_fit_low_pref';
  if (highPref) return 'stretch_high_value';
  return 'low_priority';
}

export function evaluateJobsWithLens(
  jobs: DiscoveredJobView[],
  ctx: ScoringContext,
): {
  items: DiscoveredJobView[];
  visualSummary: DiscoveryVisualSummary;
} {
  const dirStatsMap = new Map<
    string,
    { directionName: string; count: number; highFitCount: number; scoreSum: number }
  >();
  for (const dir of ctx.directions.filter((d) => d.enabled)) {
    dirStatsMap.set(dir.key, {
      directionName: dir.name,
      count: 0,
      highFitCount: 0,
      scoreSum: 0,
    });
  }

  const tiers = { priority: 0, tailorable: 0, exploratory: 0, filtered: 0 };
  const funnel = {
    discovered: jobs.length,
    shortlisted: 0,
    promoted: 0,
    greetedOrQueued: 0,
    applied: 0,
  };
  const quadrantCounts: Record<DiscoveryQuadrant, number> = {
    priority_target: 0,
    high_fit_low_pref: 0,
    stretch_high_value: 0,
    low_priority: 0,
  };
  const points: DiscoveryVisualSummary['points'] = [];

  const materials = jobs.length ? prepareScoringMaterials(ctx.materials) : [];
  const evaluated = jobs.map((job) => {
    const scored = scoreJobWithContext(job, ctx, materials);
    const persistedReview = readPersistedAiReview(job.sourceMeta);
    const staleReasons = persistedReview ? detectAiReviewStaleness(persistedReview, ctx) : [];
    const aiReview: JobAiSemanticReview | null = persistedReview
      ? { ...persistedReview, stale: staleReasons.length > 0, staleReasons }
      : null;
    const adjustedComposite =
      aiReview && !aiReview.stale
        ? Math.max(0, Math.min(100, Math.round(scored.compositeScore + aiReview.scoreAdjustment)))
        : scored.compositeScore;
    const quadrant = classifyQuadrant(adjustedComposite, scored.preferenceScore);

    const lensEvaluation: JobLensEvaluation = {
      lensId: ctx.lens.id,
      lensName: ctx.lens.name,
      compositeScore: adjustedComposite,
      resumeEvidenceScore: scored.resumeEvidenceScore,
      potentialScore: scored.potentialScore,
      preferenceScore: scored.preferenceScore,
      bestDirectionKey: scored.bestDirectionKey,
      bestDirectionName: scored.bestDirectionName,
      recommendedMaterials: scored.recommendedMaterials,
      dimensions: scored.dimensions,
      quadrant,
      salaryMidK: scored.salaryMidK,
      aiReview,
    };

    if (job.filterReasons.length > 0 || job.status === 'ignored') {
      tiers.filtered += 1;
    } else if (adjustedComposite >= 75) {
      tiers.priority += 1;
    } else if (adjustedComposite >= 55) {
      tiers.tailorable += 1;
    } else {
      tiers.exploratory += 1;
    }

    if (job.status === 'shortlisted') funnel.shortlisted += 1;
    if (job.linkedJobId || job.status === 'imported') funnel.promoted += 1;
    if (job.status === 'greeted') funnel.greetedOrQueued += 1;
    if (job.status === 'applied') funnel.applied += 1;

    quadrantCounts[quadrant] += 1;

    if (scored.bestDirectionKey) {
      const current = dirStatsMap.get(scored.bestDirectionKey) ?? {
        directionName: scored.bestDirectionName,
        count: 0,
        highFitCount: 0,
        scoreSum: 0,
      };
      current.count += 1;
      if (adjustedComposite >= 70) current.highFitCount += 1;
      current.scoreSum += adjustedComposite;
      dirStatsMap.set(scored.bestDirectionKey, current);
    }

    points.push({
      jobId: job.id,
      company: job.company,
      title: job.title,
      platform: job.platform,
      status: job.status,
      xScore: adjustedComposite,
      yScore: scored.preferenceScore,
      salaryMidK: scored.salaryMidK,
      quadrant,
      bestDirectionKey: scored.bestDirectionKey,
      hasAiReview: Boolean(aiReview),
    });

    return {
      ...job,
      lensEvaluation,
    };
  });

  const byDirection = Array.from(dirStatsMap.entries()).map(([directionKey, s]) => ({
    directionKey,
    directionName: s.directionName,
    count: s.count,
    highFitCount: s.highFitCount,
    avgCompositeScore: s.count > 0 ? Math.round(s.scoreSum / s.count) : 0,
  }));

  return {
    items: evaluated,
    visualSummary: {
      lensId: ctx.lens.id,
      lensName: ctx.lens.name,
      total: jobs.length,
      tiers,
      funnel,
      byDirection,
      quadrantCounts,
      points,
      directionsMeta: ctx.directions
        .filter((d) => d.enabled)
        .map((d) => ({ key: d.key, name: d.name, confirmed: d.confirmed })),
    },
  };
}

export async function loadScoringContext(
  userId: string,
  options: {
    lensId?: string;
    settings?: DiscoverySettingsView;
    profile?: CareerProfileView;
    lens?: MatchLensView;
  } = {},
): Promise<ScoringContext> {
  await dbReady;
  const [lens, profile, directions, materialRows, growthRows] = await Promise.all([
    options.lens ? Promise.resolve(options.lens) : getMatchLens(userId, options.lensId),
    options.profile ? Promise.resolve(options.profile) : getCareerProfile(userId),
    listTargetDirections(userId),
    db
      .select()
      .from(careerReferenceMaterials)
      .where(eq(careerReferenceMaterials.userId, userId)),
    db
      .select({ skillName: careerSkillsGrowth.skillName, status: careerSkillsGrowth.status })
      .from(careerSkillsGrowth)
      .where(eq(careerSkillsGrowth.userId, userId)),
  ]);

  const materials: ReferenceMaterialView[] = (
    materialRows as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    externalId: String(r.externalId ?? ''),
    sourceGroup: String(r.sourceGroup ?? ''),
    category: String(r.category ?? ''),
    title: String(r.title ?? ''),
    summary: String(r.summary ?? ''),
    org: String(r.org ?? ''),
    materialDate: String(r.materialDate ?? ''),
    pmTracks: Array.isArray(r.pmTracks) ? r.pmTracks.map(String) : [],
    domains: Array.isArray(r.domains) ? r.domains.map(String) : [],
    valueScore: Number(r.valueScore ?? 50),
    relPath: String(r.relPath ?? ''),
    contentSnippet: String(r.contentSnippet ?? ''),
    status: (r.status as ReferenceMaterialView['status']) ?? 'pool',
    learningNotes: String(r.learningNotes ?? ''),
    positioning: (r.positioning as ReferenceMaterialView['positioning']) ?? 'unassigned',
    linkedSkillId: typeof r.linkedSkillId === 'string' ? r.linkedSkillId : null,
    linkedFactId: String(r.linkedFactId ?? ''),
    linkedGroups: Array.isArray(r.linkedGroups) ? r.linkedGroups.map(String) : [],
    linkedFactIds: Array.isArray(r.linkedFactIds) ? r.linkedFactIds.map(String) : [],
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : '',
    updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : '',
  }));

  const learningSkills: string[] = Array.from(
    new Set(
      (growthRows as Array<{ skillName: string; status: string }>)
        .filter((g) => g.status === 'learning' || g.status === 'recommended')
        .map((g) => String(g.skillName ?? '').trim())
        .filter(Boolean),
    ),
  );

  const settings: DiscoverySettingsView = options.settings ?? {
    platforms: [],
    companyBlacklist: [],
    keywordBlacklist: [],
    excludeHeadhunter: false,
    excludeInactiveHr: true,
    interviewMode: 'any',
    minSalaryK: profile.stored.targetSalaryMinK || 0,
    customGreetingPrompt: '',
    updatedAt: null,
  };

  return {
    lens,
    profile,
    settings,
    directions,
    materials,
    learningSkills,
  };
}

function buildFallbackSemanticReview(
  job: DiscoveredJobView,
  evaluation: JobLensEvaluation,
): JobAiSemanticReview {
  const verdict: JobAiSemanticReview['verdict'] =
    evaluation.compositeScore >= 78
      ? 'strong_go'
      : evaluation.compositeScore >= 60
        ? 'worth_tailoring'
        : evaluation.compositeScore >= 42
          ? 'stretch'
          : 'skip';
  const verdictLabels: Record<JobAiSemanticReview['verdict'], string> = {
    strong_go: '高度匹配・优先冲刺',
    worth_tailoring: '值得精修・补齐重点',
    stretch: '可尝试突破・需强针对性包装',
    skip: '匹配度偏低・建议慎投',
  };

  const strengths = evaluation.dimensions
    .flatMap((d) => (d.isPotentialOnly ? [] : d.highlights))
    .slice(0, 4);
  const risks = evaluation.dimensions.flatMap((d) => d.gaps).slice(0, 4);

  const directionGuide = getDirectionEvidenceGuide(evaluation.bestDirectionKey);
  const guideSuffix = directionGuide ? ` 赛道证据重点：${directionGuide}` : '';

  return {
    verdict,
    verdictLabel: verdictLabels[verdict],
    scoreAdjustment: 0,
    rationale: `基于当前「${evaluation.lensName}」视角综合评分 ${evaluation.compositeScore}（母简历硬凭证 ${evaluation.resumeEvidenceScore}，方向契合 ${evaluation.bestDirectionName}，偏好 ${evaluation.preferenceScore}）。`,
    matchedStrengths: strengths.length ? strengths : ['具备核心岗位基础履历背景'],
    keyRisks: risks.length ? risks : ['暂无明显硬伤风险'],
    suggestedAngle:
      evaluation.recommendedMaterials.length > 0
        ? `主打「${evaluation.bestDirectionName}」叙事视角，并可结合参考素材《${evaluation.recommendedMaterials[0].title}》准备行业/项目话术（严禁直接伪造为已线上实绩）。${guideSuffix}`
        : `围绕「${evaluation.bestDirectionName}」突出已有可验证成果，补充关键缺口词的具体方法论。${guideSuffix}`,
    recommendedDirectionKey: evaluation.bestDirectionKey,
    recommendedMaterialIds: evaluation.recommendedMaterials.map((m) => m.id),
    modelUsed: 'local',
    reviewedAt: new Date().toISOString(),
  };
}

export async function runAiSemanticReview(
  userId: string,
  discoveredId: string,
  model?: LanguageModel,
  options: { lensId?: string; settings?: DiscoverySettingsView } = {},
): Promise<{ review: JobAiSemanticReview; mode: 'model' | 'local' }> {
  await dbReady;
  const [row] = await db
    .select()
    .from(careerDiscoveredJobs)
    .where(and(eq(careerDiscoveredJobs.id, discoveredId), eq(careerDiscoveredJobs.userId, userId)))
    .limit(1);
  if (!row) throw Object.assign(new Error('找不到该发现岗位'), { status: 404 });

  const [latestRevRows, ctx] = await Promise.all([
    db
      .select({ facts: careerMasterRevisions.facts })
      .from(careerMasterRevisions)
      .where(eq(careerMasterRevisions.userId, userId))
      .orderBy(desc(careerMasterRevisions.revision))
      .limit(1),
    loadScoringContext(userId, { lensId: options.lensId, settings: options.settings }),
  ]);

  const jobView: DiscoveredJobView = {
    id: String(row.id),
    platform: (row.platform as DiscoveredJobView['platform']) || 'boss',
    platformName: String(row.platform ?? 'boss'),
    externalId: String(row.externalId ?? ''),
    company: String(row.company ?? ''),
    title: String(row.title ?? ''),
    salary: String(row.salary ?? ''),
    city: String(row.city ?? ''),
    experience: String(row.experience ?? ''),
    education: String(row.education ?? ''),
    hrName: String(row.hrName ?? ''),
    hrActive: String(row.hrActive ?? ''),
    headhunter: Boolean(row.headhunter),
    publishTime: String(row.publishTime ?? ''),
    url: String(row.url ?? ''),
    jd: String(row.jd ?? ''),
    requirements: Array.isArray(row.requirements) ? (row.requirements as DiscoveredJobView['requirements']) : [],
    matchScore: Number(row.matchScore ?? 0),
    fitLevel: (row.fitLevel as DiscoveredJobView['fitLevel']) || 'unknown',
    missingSkills: Array.isArray(row.missingSkills) ? row.missingSkills.map(String) : [],
    highlights: Array.isArray(row.highlights) ? row.highlights.map(String) : [],
    matchBreakdown: Array.isArray(row.matchBreakdown)
      ? (row.matchBreakdown as DiscoveredJobView['matchBreakdown'])
      : [],
    unverifiedThresholds: [],
    scoredMasterRevision: Number(row.scoredMasterRevision ?? 0),
    greetingDraft: String(row.greetingDraft ?? ''),
    status: (row.status as DiscoveredJobView['status']) || 'new',
    filterReasons: Array.isArray(row.filterReasons) ? row.filterReasons.map(String) : [],
    linkedJobId: typeof row.linkedJobId === 'string' && row.linkedJobId ? row.linkedJobId : null,
    latestDraftId: null,
    latestFinalId: null,
    sourceMeta:
      row.sourceMeta && typeof row.sourceMeta === 'object'
        ? (row.sourceMeta as Record<string, unknown>)
        : {},
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : '',
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : '',
  };

  const { items } = evaluateJobsWithLens([jobView], ctx);
  const evaluation = items[0].lensEvaluation!;
  const fallback = buildFallbackSemanticReview(jobView, evaluation);

  const rawFacts = (latestRevRows[0]?.facts as Fact[] | undefined) ?? [];
  const confirmedFacts = eligibleFacts(rawFacts, false);

  let review = fallback;
  let mode: 'model' | 'local' = 'local';

  if (model && confirmedFacts.length > 0) {
    const factLines = confirmedFacts
      .slice(0, 24)
      .map((f) => `- [${f.section}${f.group ? ` / ${f.group}` : ''}] ${f.text}`)
      .join('\n');
    const recMaterials = evaluation.recommendedMaterials
      .map((m) => `- (${m.id}) ${m.title}: ${m.reason}`)
      .join('\n');

    const directionGuide = getDirectionEvidenceGuide(evaluation.bestDirectionKey);
    const prompt = [
      '你是候选人的求职决策参谋。请结合候选人的「已确认母简历事实」「职业定位偏好」和目标岗位 JD，做一次冷静客观的语义匹配点评。',
      '铁律：',
      '1. 严禁把“参考素材”当作候选人已有履历；参考素材只能作为“准备面试/作品集参考角度”。',
      '2. 明确指出真实优势与核心风险（例如行业跨度、年限、核心缺失能力）。',
      `3. 语言遵守去 AI 味：${DE_AI_WRITING_RULES}`,
      directionGuide ? `4. 目标赛道（${evaluation.bestDirectionName}）简历证据准则：${directionGuide}` : '',
      '',
      `当前评分视角：${ctx.lens.name}`,
      `候选人定位：${ctx.profile.stored.headline || ctx.profile.snapshot.recentTitles.join('/') || '产品/业务候选人'}`,
      `偏好城市：${ctx.profile.stored.preferredCities.join('、') || '灵活'}；期望薪资：${ctx.profile.stored.targetSalaryMinK || 0}K+`,
      `岗位信息：${jobView.company} - ${jobView.title}（${jobView.salary || '薪资未标'} · ${jobView.city || '城市未标'}）`,
      '',
      wrapUntrustedJd(jobView.jd || `${jobView.title}`),
      '',
      '候选人已确认母简历事实：',
      factLines,
      recMaterials ? `\n关联外部参考素材（仅潜力补充，非已有实绩）：\n${recMaterials}` : '',
      '',
      '请只返回合法 JSON（无 Markdown 包裹）：',
      '{"verdict":"strong_go|worth_tailoring|stretch|skip","verdictLabel":"6-10字结论标签","scoreAdjustment":-10到+10的整数,"rationale":"80字内总体判断理由","matchedStrengths":["2-4条真实命中优势"],"keyRisks":["1-3条风险/缺口"],"suggestedAngle":"60字内简历切入或准备建议"}',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const res = await generateText({ model, prompt, temperature: 0.2 });
      const cleaned = res.text
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '');
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;
      const verdict =
        parsed.verdict === 'strong_go' ||
        parsed.verdict === 'worth_tailoring' ||
        parsed.verdict === 'stretch' ||
        parsed.verdict === 'skip'
          ? parsed.verdict
          : fallback.verdict;
      const rawAdj = Number(parsed.scoreAdjustment ?? 0);
      const adj = Number.isFinite(rawAdj) ? Math.max(-12, Math.min(12, Math.round(rawAdj))) : 0;

      review = {
        verdict,
        verdictLabel:
          typeof parsed.verdictLabel === 'string' && parsed.verdictLabel.trim()
            ? parsed.verdictLabel.trim().slice(0, 24)
            : fallback.verdictLabel,
        scoreAdjustment: adj,
        rationale:
          typeof parsed.rationale === 'string' && parsed.rationale.trim()
            ? parsed.rationale.trim().slice(0, 240)
            : fallback.rationale,
        matchedStrengths:
          Array.isArray(parsed.matchedStrengths) && parsed.matchedStrengths.length > 0
            ? parsed.matchedStrengths.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
            : fallback.matchedStrengths,
        keyRisks:
          Array.isArray(parsed.keyRisks) && parsed.keyRisks.length > 0
            ? parsed.keyRisks.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
            : fallback.keyRisks,
        suggestedAngle:
          typeof parsed.suggestedAngle === 'string' && parsed.suggestedAngle.trim()
            ? parsed.suggestedAngle.trim().slice(0, 200)
            : fallback.suggestedAngle,
        recommendedDirectionKey: evaluation.bestDirectionKey,
        recommendedMaterialIds: evaluation.recommendedMaterials.map((m) => m.id),
        modelUsed: (model as { modelId?: string }).modelId ?? 'ai',
        reviewedAt: new Date().toISOString(),
      };
      mode = 'model';
    } catch {
      review = fallback;
      mode = 'local';
    }
  }

  // Snapshot the context the review was based on so later profile / lens / master changes can mark it stale.
  review = {
    ...review,
    profileUpdatedAt: ctx.profile.stored.updatedAt ?? null,
    lensId: ctx.lens.id,
    masterRevision: ctx.profile.snapshot.masterRevision,
    stale: false,
    staleReasons: [],
  };
  const { stale: _stale, staleReasons: _staleReasons, ...persistable } = review;
  void _stale;
  void _staleReasons;
  const nextMeta = {
    ...(jobView.sourceMeta ?? {}),
    aiReview: persistable,
  };
  await db
    .update(careerDiscoveredJobs)
    .set({ sourceMeta: nextMeta, updatedAt: new Date() })
    .where(and(eq(careerDiscoveredJobs.id, discoveredId), eq(careerDiscoveredJobs.userId, userId)));

  return { review, mode };
}
