import { generateText, type LanguageModel } from 'ai';
import {
  buildResumeSkeleton,
  loadSelectedMaterials,
  prepareInvestigationContext,
} from './context';
import {
  assembleInvestigateSelectPrompt,
  assembleReviewPrompt,
  assembleRewritePrompt,
  resolveEffectivePromptPack,
} from './prompts';
import { hasSevereRisk, verifyProposalHonesty } from './verifier';
import type { DirectionContext } from '../model';
import type {
  ContextMaterialItem,
  EffectivePromptPack,
  InvestigatePrepareResult,
  InvestigateRunResult,
  ResumeSkeleton,
} from './types';
import type {
  Draft,
  DraftClarification,
  Fact,
  ProposalClaim,
  ProposalRiskFlag,
  ProposalStyle,
  Requirement,
  RewriteDepth,
  RewriteProposal,
} from '../types';

function parseJsonObject<T extends Record<string, unknown>>(raw: string): T | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function normalizeClaims(rawClaims: unknown): ProposalClaim[] | undefined {
  if (!Array.isArray(rawClaims) || rawClaims.length === 0) return undefined;
  const out: ProposalClaim[] = [];
  for (const raw of rawClaims.slice(0, 8)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 200) : '';
    if (!text) continue;
    const actor =
      item.actor === 'team' || item.actor === 'reference_only' ? item.actor : 'candidate';
    const refsRaw = Array.isArray(item.evidenceRefs) ? item.evidenceRefs : [];
    const evidenceRefs = refsRaw
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      .slice(0, 4)
      .map((r) => ({
        sourceKind: (r.sourceKind === 'clarification' || r.sourceKind === 'reference_material'
          ? r.sourceKind
          : 'master_fact') as 'master_fact' | 'clarification' | 'reference_material',
        sourceId: typeof r.sourceId === 'string' ? r.sourceId.trim() : '',
        label: typeof r.label === 'string' ? r.label.trim().slice(0, 60) : '',
        excerpt: typeof r.excerpt === 'string' ? r.excerpt.trim().slice(0, 120) : '',
      }))
      .filter((r) => r.sourceId);
    out.push({ text, actor, evidenceRefs });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeElaboratedPoints(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map((x) => x.trim().slice(0, 180))
    .slice(0, 6);
  return items.length > 0 ? items : undefined;
}

function normalizeDefenseTip(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 420);
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface FastOptimizeInput {
  userId: string;
  model?: LanguageModel;
  targetFact: Fact;
  allFacts?: Fact[];
  siblingBullets?: string[];
  contextFactIds?: string[];
  materialIds?: string[];
  clarifications?: DraftClarification[];
  promptPackId?: string;
  direction?: DirectionContext & { key?: string };
  jdText?: string;
  jobLabel?: string;
  style?: ProposalStyle;
  styleHint?: string;
  rewriteDepth?: RewriteDepth;
  autoLinkMaterials?: boolean;
  customInstruction?: string;
  deepReview?: boolean;
  includeGlobalSkeleton?: boolean;
  autoRetryOnSevereRisk?: boolean;
  previewPromptOnly?: boolean;
}

export interface FastOptimizeResult {
  previewPrompt?: string;
  estimatedChars?: number;
  promptPackId: string;
  promptPackName: string;
  rewriteDepth: RewriteDepth;
  original: string;
  suggested: string;
  reason: string;
  elaboratedPoints?: string[];
  defenseTip?: string;
  reviewerCritique?: string;
  interviewQuestion?: string;
  draftBeforeReview?: string;
  claims?: ProposalClaim[];
  unresolved?: string[];
  usedMaterials: Array<{ id: string; title: string; positioning: string }>;
  riskFlags: ProposalRiskFlag[];
  retriedForRisk: boolean;
}

export async function runFastOptimize(input: FastOptimizeInput): Promise<FastOptimizeResult> {
  const rewriteDepth: RewriteDepth = input.rewriteDepth ?? 'faithful';
  const pack: EffectivePromptPack = await resolveEffectivePromptPack(
    input.userId,
    input.promptPackId,
    input.direction?.key,
  );
  const effectivePack: EffectivePromptPack =
    input.includeGlobalSkeleton === false
      ? { ...pack, options: { ...pack.options, includeGlobalSkeleton: false } }
      : pack;

  const allFacts = input.allFacts && input.allFacts.length > 0 ? input.allFacts : [input.targetFact];
  const skeleton: ResumeSkeleton | undefined = effectivePack.options.includeGlobalSkeleton
    ? buildResumeSkeleton(allFacts, input.targetFact.group)
    : undefined;

  const contextFactSet = new Set(input.contextFactIds ?? []);
  contextFactSet.delete(input.targetFact.id);
  const contextFacts = allFacts
    .filter((f) => contextFactSet.has(f.id) && f.kind === 'bullet')
    .slice(0, 3);

  const materials: ContextMaterialItem[] = await loadSelectedMaterials(
    input.userId,
    input.materialIds ?? [],
    Math.max(effectivePack.options.maxMaterials, 6),
    input.autoLinkMaterials === false
      ? { queryText: `${input.targetFact.text} ${input.jdText ?? ''}` }
      : {
          queryText: `${input.targetFact.text} ${input.jdText ?? ''}`,
          autoLinkGroup: input.targetFact.group,
          autoLinkFactId: input.targetFact.id,
        },
  );

  const prompt = assembleRewritePrompt({
    pack: effectivePack,
    targetFact: input.targetFact,
    siblingBullets: input.siblingBullets ?? [],
    contextFacts,
    clarifications: input.clarifications,
    materials,
    skeleton,
    direction: input.direction,
    jdText: input.jdText,
    jobLabel: input.jobLabel,
    customInstruction: input.customInstruction,
    styleHint: input.styleHint,
    rewriteDepth,
  });

  const usedMaterials = materials.map((m) => ({
    id: m.id,
    title: m.title,
    positioning: m.positioning,
  }));

  if (input.previewPromptOnly) {
    return {
      previewPrompt: prompt,
      estimatedChars: prompt.length,
      promptPackId: effectivePack.id,
      promptPackName: effectivePack.name,
      rewriteDepth,
      original: input.targetFact.text,
      suggested: input.targetFact.text,
      reason: 'Prompt 预览模式（未消耗模型 Token）',
      usedMaterials,
      riskFlags: [],
      retriedForRisk: false,
    };
  }

  if (!input.model) {
    throw Object.assign(new Error('请先在右上角「设置」中配置模型密钥'), { status: 400 });
  }

  const first = await generateText({
    model: input.model,
    prompt,
    abortSignal: AbortSignal.timeout(35000),
  });
  const parsedFirst = parseJsonObject(first.text);
  let suggested =
    parsedFirst && typeof parsedFirst.text === 'string' && parsedFirst.text.trim()
      ? parsedFirst.text.trim()
      : input.targetFact.text;
  let reason =
    parsedFirst && typeof parsedFirst.reason === 'string' && parsedFirst.reason.trim()
      ? parsedFirst.reason.trim().slice(0, 260)
      : effectivePack.description || '已完成优化';
  let elaboratedPoints = normalizeElaboratedPoints(parsedFirst?.elaboratedPoints);
  let defenseTip = normalizeDefenseTip(parsedFirst?.defenseTip);
  let interviewQuestion =
    parsedFirst && typeof parsedFirst.interviewQuestion === 'string' && parsedFirst.interviewQuestion.trim()
      ? parsedFirst.interviewQuestion.trim().slice(0, 240)
      : undefined;
  let claims = normalizeClaims(parsedFirst?.claims);
  let unresolved = Array.isArray(parsedFirst?.unresolved)
    ? parsedFirst.unresolved.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 5)
    : undefined;

  let reviewerCritique: string | undefined;
  let draftBeforeReview: string | undefined;
  const runDeepReview = input.deepReview ?? effectivePack.options.enableDeepReview;

  if (runDeepReview && suggested !== input.targetFact.text) {
    const reviewPrompt = assembleReviewPrompt({
      pack: effectivePack,
      original: input.targetFact.text,
      draftText: suggested,
      siblingBullets: input.siblingBullets ?? [],
      skeleton,
      direction: input.direction,
      jdText: input.jdText,
      jobLabel: input.jobLabel,
      materials,
      rewriteDepth,
    });
    try {
      const rev = await generateText({
        model: input.model,
        prompt: reviewPrompt,
        abortSignal: AbortSignal.timeout(30000),
      });
      const parsedRev = parseJsonObject(rev.text);
      if (parsedRev) {
        if (typeof parsedRev.critique === 'string' && parsedRev.critique.trim()) {
          reviewerCritique = parsedRev.critique.trim().slice(0, 300);
        }
        if (typeof parsedRev.text === 'string' && parsedRev.text.trim()) {
          draftBeforeReview = suggested;
          suggested = parsedRev.text.trim();
        }
        if (typeof parsedRev.reason === 'string' && parsedRev.reason.trim()) {
          reason = parsedRev.reason.trim().slice(0, 260);
        }
        if (typeof parsedRev.interviewQuestion === 'string' && parsedRev.interviewQuestion.trim()) {
          interviewQuestion = parsedRev.interviewQuestion.trim().slice(0, 240);
        }
        elaboratedPoints = normalizeElaboratedPoints(parsedRev.elaboratedPoints) ?? elaboratedPoints;
        defenseTip = normalizeDefenseTip(parsedRev.defenseTip) ?? defenseTip;
      } else {
        reviewerCritique = '双轮审稿未完整返回，已保留初稿供你人工核对。';
      }
    } catch {
      reviewerCritique = '双轮审稿超时，已保留初稿供你人工核对。';
    }
  }

  const authorizedPersonalFacts = [input.targetFact, ...contextFacts];
  let riskFlags = verifyProposalHonesty({
    original: input.targetFact.text,
    suggested,
    jdText: input.jdText,
    personalFacts: authorizedPersonalFacts,
    clarifications: input.clarifications,
    materials,
    claims,
    rewriteDepth,
  });

  let retriedForRisk = false;
  // Never auto-retry/discard elaborated content in enrich or elevate depths
  const allowAutoRetry =
    rewriteDepth === 'faithful' && (input.autoRetryOnSevereRisk ?? effectivePack.options.autoRetryOnSevereRisk);
  if (allowAutoRetry && hasSevereRisk(riskFlags)) {
    const retryPrompt = assembleRewritePrompt({
      pack: effectivePack,
      targetFact: input.targetFact,
      siblingBullets: input.siblingBullets ?? [],
      contextFacts,
      clarifications: input.clarifications,
      materials,
      skeleton,
      direction: input.direction,
      jdText: input.jdText,
      jobLabel: input.jobLabel,
      customInstruction: input.customInstruction,
      styleHint: input.styleHint,
      rewriteDepth,
      retryRisks: riskFlags.map((f) => `${f.label}：${f.detail}`),
    });
    try {
      const retryRes = await generateText({
        model: input.model,
        prompt: retryPrompt,
        abortSignal: AbortSignal.timeout(30000),
      });
      const parsedRetry = parseJsonObject(retryRes.text);
      if (parsedRetry && typeof parsedRetry.text === 'string' && parsedRetry.text.trim()) {
        const nextSuggested = parsedRetry.text.trim();
        const nextClaims = normalizeClaims(parsedRetry.claims) ?? claims;
        const nextRisks = verifyProposalHonesty({
          original: input.targetFact.text,
          suggested: nextSuggested,
          jdText: input.jdText,
          personalFacts: authorizedPersonalFacts,
          clarifications: input.clarifications,
          materials,
          claims: nextClaims,
          rewriteDepth,
        });
        suggested = nextSuggested;
        claims = nextClaims;
        riskFlags = nextRisks;
        retriedForRisk = true;
        if (typeof parsedRetry.reason === 'string' && parsedRetry.reason.trim()) {
          reason = `${parsedRetry.reason.trim().slice(0, 220)}（已自动纠偏风控）`;
        }
        elaboratedPoints = normalizeElaboratedPoints(parsedRetry.elaboratedPoints) ?? elaboratedPoints;
        defenseTip = normalizeDefenseTip(parsedRetry.defenseTip) ?? defenseTip;
        if (typeof parsedRetry.interviewQuestion === 'string' && parsedRetry.interviewQuestion.trim()) {
          interviewQuestion = parsedRetry.interviewQuestion.trim().slice(0, 240);
        }
        if (Array.isArray(parsedRetry.unresolved)) {
          unresolved = parsedRetry.unresolved
            .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
            .slice(0, 5);
        }
      }
    } catch {
      // Keep original flagged result so user still sees warning flags
    }
  }

  return {
    promptPackId: effectivePack.id,
    promptPackName: effectivePack.name,
    rewriteDepth,
    original: input.targetFact.text,
    suggested,
    reason,
    ...(elaboratedPoints ? { elaboratedPoints } : {}),
    ...(defenseTip ? { defenseTip } : {}),
    ...(reviewerCritique ? { reviewerCritique } : {}),
    ...(interviewQuestion ? { interviewQuestion } : {}),
    ...(draftBeforeReview ? { draftBeforeReview } : {}),
    ...(claims ? { claims } : {}),
    ...(unresolved && unresolved.length > 0 ? { unresolved } : {}),
    usedMaterials,
    riskFlags,
    retriedForRisk,
  };
}

export async function prepareInvestigate(
  userId: string,
  draft: Draft,
  requirement: Requirement,
  options: {
    masterFacts?: Fact[];
    directionId?: string;
    directionKey?: string;
    manualMaterialIds?: string[];
    manualFactIds?: string[];
    promptPackId?: string;
  } = {},
): Promise<InvestigatePrepareResult> {
  const pack = await resolveEffectivePromptPack(userId, options.promptPackId, options.directionKey);
  const ctx = await prepareInvestigationContext(userId, draft, requirement, {
    ...options,
    maxMaterials: pack.options.maxMaterials,
  });
  return {
    requirement,
    personalCandidates: ctx.personalCandidates,
    materialCandidates: ctx.materialCandidates,
    expandedTerms: ctx.expandedTerms,
    clarifications: draft.overrides.clarifications ?? [],
    skeleton: ctx.skeleton,
    recommendedDepth: ctx.recommendedDepth,
    depthRecommendationReason: ctx.depthRecommendationReason,
  };
}

export async function executeInvestigateRun(input: {
  userId: string;
  model: LanguageModel;
  draft: Draft;
  requirement: Requirement;
  masterFacts?: Fact[];
  direction?: DirectionContext & { key?: string; id?: string };
  promptPackId?: string;
  manualFactIds?: string[];
  manualMaterialIds?: string[];
  rewriteDepth?: RewriteDepth;
  deepReview?: boolean;
  /** When answering a clarification, skip Step 2 selection and jump directly to Step 3 with this targetFactId & answer. */
  answeredClarification?: DraftClarification;
  forcedTargetFactId?: string;
}): Promise<{
  outcome: InvestigateRunResult;
  proposal?: RewriteProposal;
  usedMaterials: Array<{ id: string; title: string; positioning: string }>;
}> {
  const rewriteDepth: RewriteDepth = input.rewriteDepth ?? 'faithful';
  const pack = await resolveEffectivePromptPack(input.userId, input.promptPackId, input.direction?.key);
  const prep = await prepareInvestigationContext(input.userId, input.draft, input.requirement, {
    masterFacts: input.masterFacts,
    directionId: input.direction?.id,
    directionKey: input.direction?.key,
    manualFactIds: input.manualFactIds,
    manualMaterialIds: input.manualMaterialIds,
    maxMaterials: pack.options.maxMaterials,
  });

  const allPoolFacts = input.masterFacts && input.masterFacts.length > 0 ? input.masterFacts : input.draft.facts;
  const clarifications = [
    ...(input.draft.overrides.clarifications ?? []),
    ...(input.answeredClarification ? [input.answeredClarification] : []),
  ];
  const usedMaterials = prep.materialCandidates.map((m) => ({
    id: m.id,
    title: m.title,
    positioning: m.positioning,
  }));

  let targetFactId = input.forcedTargetFactId;
  let supportingFactIds: string[] = [];

  if (!input.answeredClarification) {
    if (prep.personalCandidates.length === 0) {
      const fallbackSkeleton =
        rewriteDepth === 'elevate' && prep.materialCandidates.length > 0
          ? allPoolFacts.find((f) => f.kind === 'bullet' && !['求职意向', '补充说明'].includes(f.section))
          : undefined;
      if (!fallbackSkeleton) {
        return {
          outcome: {
            status: 'gap',
            note: '个人母简历及补充材料中暂未找到对应经历（仅参考素材无法直接充当个人业绩）。',
            missingConcepts: input.requirement.concepts.slice(0, 6),
            suggestedAction: prep.materialCandidates.length > 0 ? 'draft_study' : 'learn_skill',
            recommendedMaterialIds: prep.materialCandidates.map((m) => m.id),
          },
          usedMaterials,
        };
      }
      targetFactId = fallbackSkeleton.id;
    } else {
      const selectPrompt = assembleInvestigateSelectPrompt({
        pack,
        requirement: input.requirement,
        personalCandidates: prep.personalCandidates,
        materialCandidates: prep.materialCandidates,
        clarifications,
        jobLabel: `${input.draft.company} · ${input.draft.jobTitle}`,
        directionKey: input.direction?.key,
      });

      const selectRes = await generateText({
        model: input.model,
        prompt: selectPrompt,
        abortSignal: AbortSignal.timeout(35000),
      });
      const decisionObj = parseJsonObject(selectRes.text);
      const decision =
        decisionObj?.decision === 'needs_clarify' || decisionObj?.decision === 'gap'
          ? decisionObj.decision
          : 'ready';

      if (decision === 'gap' && !(rewriteDepth === 'elevate' && prep.materialCandidates.length > 0)) {
        const missingConcepts = Array.isArray(decisionObj?.missingConcepts)
          ? decisionObj.missingConcepts.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 6)
          : input.requirement.concepts.slice(0, 6);
        return {
          outcome: {
            status: 'gap',
            note:
              typeof decisionObj?.note === 'string' && decisionObj.note.trim()
                ? decisionObj.note.trim()
                : '个人库中暂无足以支撑该条要求的真实经历依据，建议保留缺口或先到「技能成长」补足。',
            missingConcepts,
            suggestedAction: prep.materialCandidates.length > 0 ? 'draft_study' : 'learn_skill',
            recommendedMaterialIds: prep.materialCandidates.map((m) => m.id),
          },
          usedMaterials,
        };
      }

      if (decision === 'needs_clarify' && typeof decisionObj?.question === 'string' && decisionObj.question.trim()) {
        const chosenId =
          typeof decisionObj.targetFactId === 'string' &&
          prep.personalCandidates.some((c) => c.factId === decisionObj.targetFactId)
            ? decisionObj.targetFactId
            : prep.personalCandidates[0]?.factId;
        const chosenCand = prep.personalCandidates.find((c) => c.factId === chosenId);
        const suggestedMetrics = Array.isArray(decisionObj.suggestedMetrics)
          ? decisionObj.suggestedMetrics.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 4)
          : undefined;

        return {
          outcome: {
            status: 'needs_clarify',
            note:
              typeof decisionObj.note === 'string' && decisionObj.note.trim()
                ? decisionObj.note.trim()
                : '找到相关经历，但缺少 1 个决定写法的关键事实，请先核实确认。',
            clarification: {
              requirementId: input.requirement.id,
              group:
                typeof decisionObj.questionGroup === 'string' && decisionObj.questionGroup.trim()
                  ? decisionObj.questionGroup.trim()
                  : chosenCand?.group ?? '目标经历',
              question: decisionObj.question.trim().slice(0, 260),
              reason:
                typeof decisionObj.questionReason === 'string' && decisionObj.questionReason.trim()
                  ? decisionObj.questionReason.trim().slice(0, 200)
                  : '该信息决定职责边界与交付阶段写法',
              targetFactId: chosenId,
              suggestedMetrics,
            },
          },
          usedMaterials,
        };
      }

      targetFactId =
        typeof decisionObj?.targetFactId === 'string' &&
        allPoolFacts.some((f) => f.id === decisionObj.targetFactId)
          ? decisionObj.targetFactId
          : prep.personalCandidates[0]?.factId;

      supportingFactIds = Array.isArray(decisionObj?.supportingFactIds)
        ? decisionObj.supportingFactIds.filter((id): id is string => typeof id === 'string' && id !== targetFactId)
        : [];
    }
  }

  const targetFact =
    allPoolFacts.find((f) => f.id === targetFactId) ??
    allPoolFacts.find((f) => f.id === prep.personalCandidates[0]?.factId);

  if (!targetFact) {
    return {
      outcome: {
        status: 'gap',
        note: '未找到可用的目标经历条目，已保留缺口。',
        missingConcepts: input.requirement.concepts.slice(0, 6),
        suggestedAction: 'learn_skill',
        recommendedMaterialIds: prep.materialCandidates.map((m) => m.id),
      },
      usedMaterials,
    };
  }

  const siblingBullets = allPoolFacts
    .filter((f) => f.kind === 'bullet' && f.id !== targetFact.id && f.group === targetFact.group)
    .map((f) => f.text);

  const fastOut = await runFastOptimize({
    userId: input.userId,
    model: input.model,
    targetFact,
    allFacts: allPoolFacts,
    siblingBullets,
    contextFactIds: [...new Set([...(input.manualFactIds ?? []), ...supportingFactIds])].slice(0, 3),
    materialIds: prep.materialCandidates.map((m) => m.id),
    clarifications,
    promptPackId: pack.id,
    direction: input.direction,
    jdText: input.requirement.text,
    jobLabel: `${input.draft.company} · ${input.draft.jobTitle}`,
    rewriteDepth,
    deepReview: input.deepReview,
  });

  const proposal: RewriteProposal = {
    id: crypto.randomUUID(),
    factId: targetFact.id,
    requirementId: input.requirement.id,
    style: 'investigate',
    rewriteDepth: fastOut.rewriteDepth,
    section: targetFact.section,
    group: targetFact.group,
    original: targetFact.text,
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

  return {
    outcome: {
      status: 'proposal',
      proposalId: proposal.id,
      rewriteDepth: fastOut.rewriteDepth,
      note:
        fastOut.rewriteDepth === 'elevate'
          ? '已按【3档·升维重构】嫁接蓝本机制并生成圆场底牌，请核填任何占位符并牢记应答口径后采纳'
          : fastOut.rewriteDepth === 'enrich'
            ? '已按【2档·素材扩写】结合原档补全细节，请核对后采纳'
            : fastOut.retriedForRisk
              ? '已基于查证证据生成提案，并完成风控自动纠偏，请人工核对后采纳'
              : '已基于查证证据生成主张级改写提案，请核对依据后采纳',
      ...(fastOut.elaboratedPoints ? { elaboratedPoints: fastOut.elaboratedPoints } : {}),
      ...(fastOut.defenseTip ? { defenseTip: fastOut.defenseTip } : {}),
      claims: fastOut.claims ?? [],
      riskFlags: fastOut.riskFlags,
      usedMaterials: fastOut.usedMaterials,
      retriedForRisk: fastOut.retriedForRisk,
    },
    proposal,
    usedMaterials,
  };
}
