import { type LanguageModel } from 'ai';
import { resumeRepository } from '@/lib/db/repositories/resume.repository';
import { extractNamedSkills } from '../growth';
import { conceptsOf } from '../lexicon';
import {
  getDraft,
  getJob,
  getMaster,
  reviseDraft,
  saveDraftAgentSessionOnly,
  syncDraftWithLatestMaster,
} from '../service';
import type {
  Fact,
  HolisticComposeProgressEvent,
  HolisticMetricCheckItem,
  HolisticPlanSnapshot,
  HolisticSelectedMaterialItem,
  ManualItem,
  Overrides,
  ResumeAgentMessage,
  ResumeAgentSession,
  ResumeAgentSnapshot,
  SectionProvenanceItem,
  SynthesisScaleId,
  SynthesisStrategyDefinition,
} from '../types';
import { loadSelectedMaterials, searchMaterialsInPool } from './context';
import { normalizeAgentSessionThreads, upsertThreadInSession } from './agent-threads';
import { recordAiTrace } from './ai-trace-log';
import {
  retrieveMultiQueryVaultRag,
  retrieveVaultRagChunks,
  type EmbeddingConfig,
} from './vault-rag';
import type { RerankerConfig } from './rag-reranker';
import {
  buildHolisticWritingStylePrompt,
  resolvePromptPackForDraftJob,
} from './prompts';
import {
  cleanBulletText,
  parseJsonObjectRobust,
  streamModelPromptWithTelemetry,
  stripThinkBlocks,
} from './stream-runner';
import {
  resolveSynthesisStrategy,
} from './synthesis-presets';
import {
  buildTelemetrySnapshot,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from './telemetry';
import type { ContextMaterialItem } from './types';

export type { HolisticComposeProgressEvent };

export interface ComposeTailoredResumeInput {
  userId: string;
  draftId: string;
  model?: LanguageModel;
  materialIds?: string[];
  pinnedMaterialIds?: string[];
  synthesisScaleId?: SynthesisScaleId;
  promptPackId?: string;
  customSynthesisStrategy?: SynthesisStrategyDefinition;
  embeddingConfig?: EmbeddingConfig;
  rerankerConfig?: RerankerConfig;
  customInstruction?: string;
  expectedRevision?: number;
  allowLocalFallback?: boolean;
  signal?: AbortSignal;
  modelMeta?: {
    provider?: string;
    modelId?: string;
    baseURL?: string;
  };
  customPricing?: Partial<CustomModelPricingOverride>;
  onProgress?: (event: HolisticComposeProgressEvent) => void;
}

export interface ComposeTailoredResumeResult {
  draft: NonNullable<Awaited<ReturnType<typeof getDraft>>>;
  holisticPlan: HolisticPlanSnapshot;
}

interface WorkAnchor {
  headerId: string;
  section: '工作经历' | '实习经历';
  group: string;
  headerText: string;
  org: string;
  role: string;
  period: string;
  oldBullets: string[];
}

function materialRoleTag(positioning: string): string {
  if (positioning === 'verified_work') return '📘亲历项目底稿';
  if (positioning === 'unassigned') return '🧩业务/方案素材';
  if (positioning === 'portfolio_case') return '📙个人方案/作品集';
  return '📙行业/标杆参考';
}

function defaultMaterialUsageNote(positioning: string, pinned: boolean, matchedTerms: string[] = []): string {
  const termHint = matchedTerms.length > 0 ? `（命中：${matchedTerms.slice(0, 3).join('、')}）` : '';
  if (pinned) {
    return positioning === 'verified_work'
      ? `手动钉住 · 亲历项目素材${termHint}`
      : `手动钉住 · 跨库融合素材${termHint}`;
  }
  if (positioning === 'verified_work') {
    return `高相关亲历项目底稿，深化工作与项目实绩${termHint}`;
  }
  if (positioning === 'unassigned') {
    return `高相关业务/方案切片，跨库融合拼入工作与项目经历${termHint}`;
  }
  return `高相关行业/标杆参考，融合架构设计与专业表达${termHint}`;
}

async function selectCoreMaterials(input: {
  userId: string;
  jobTitle: string;
  jobJd: string;
  customInstruction?: string;
  explicitMaterialIds?: string[];
  pinnedMaterialIds?: string[];
  embeddingConfig?: EmbeddingConfig;
  rerankerConfig?: RerankerConfig;
  workAnchors: WorkAnchor[];
  maxMaterials?: number;
  isReconstruct?: boolean;
  model?: LanguageModel;
}): Promise<{ materials: ContextMaterialItem[]; reasonMap: Map<string, string>; ragHitsCount: number }> {
  const reasonMap = new Map<string, string>();
  const queryText = [input.jobTitle, input.jobJd, input.customInstruction].filter(Boolean).join('\n');
  const maxMaterials = Math.max(4, Math.min(12, input.maxMaterials ?? 8));

  if (
    Array.isArray(input.explicitMaterialIds) &&
    input.explicitMaterialIds.length > 0 &&
    input.pinnedMaterialIds === undefined
  ) {
    const cleanIds = Array.from(new Set(input.explicitMaterialIds.map((x) => x.trim()).filter(Boolean))).slice(0, maxMaterials);
    const loaded = await loadSelectedMaterials(input.userId, cleanIds, maxMaterials, {
      queryText,
      maxCharsPerItem: 3200,
    });
    for (const m of loaded) {
      reasonMap.set(m.id, defaultMaterialUsageNote(m.positioning, true));
    }
    return { materials: loaded, reasonMap, ragHitsCount: 0 };
  }

  const cleanPinned = Array.from(
    new Set((input.pinnedMaterialIds ?? []).map((x) => x.trim()).filter(Boolean)),
  ).slice(0, maxMaterials);

  const [ragRes, multiRagRes, poolHits] = await Promise.all([
    retrieveVaultRagChunks({
      userId: input.userId,
      query: queryText,
      sourceTypeFilter: 'reference_material',
      pinnedMaterialIds: cleanPinned,
      embeddingConfig: input.embeddingConfig,
      rerankerConfig: input.rerankerConfig,
      expandNeighbors: true,
      topK: input.isReconstruct ? 20 : 14,
      maxChunksPerSource: input.isReconstruct ? 3 : 2,
    }).catch(() => ({
      hits: [],
      stats: {
        totalSources: 0,
        totalChunks: 0,
        retrievalMode: 'bm25' as const,
        rerankMode: 'local_structural' as const,
        filteredOutCount: 0,
        droppedBelowThreshold: 0,
        neighborExpandedCount: 0,
      },
    })),
    input.jobJd.trim()
      ? retrieveMultiQueryVaultRag({
          userId: input.userId,
          jobTitle: input.jobTitle,
          jdText: input.jobJd,
          pinnedMaterialIds: cleanPinned,
          embeddingConfig: input.embeddingConfig,
          rerankerConfig: input.rerankerConfig,
          topK: 10,
        }).catch(() => ({ hits: [], subQueries: [], rerankMode: 'local_structural' as const }))
      : Promise.resolve({ hits: [], subQueries: [], rerankMode: 'local_structural' as const }),
    cleanPinned.length < maxMaterials
      ? searchMaterialsInPool({
          userId: input.userId,
          query: queryText,
          excludeIds: cleanPinned,
          topK: input.isReconstruct ? 16 : 12,
        })
      : Promise.resolve([]),
  ]);

  const ragChunksBySource = new Map<string, string[]>();
  const ragOrderedIds: string[] = [];
  const combinedRagHits = [...ragRes.hits];
  const seenChunkIds = new Set(combinedRagHits.map((h) => h.chunkId));
  for (const mh of multiRagRes.hits) {
    if (!seenChunkIds.has(mh.chunkId)) {
      seenChunkIds.add(mh.chunkId);
      combinedRagHits.push(mh);
    }
  }
  for (const h of combinedRagHits) {
    if (h.sourceType !== 'reference_material') continue;
    const list = ragChunksBySource.get(h.sourceId) ?? [];
    list.push(`【${h.headingPath}】\n${h.content}`);
    ragChunksBySource.set(h.sourceId, list);
    if (!ragOrderedIds.includes(h.sourceId)) ragOrderedIds.push(h.sourceId);
  }

  const poolIdOrder = poolHits.map((h) => h.material.id);
  const autoIdsMerged = Array.from(
    new Set([...ragOrderedIds.filter((id) => !cleanPinned.includes(id)), ...poolIdOrder]),
  );

  if (cleanPinned.length === 0 && autoIdsMerged.length === 0) {
    return { materials: [], reasonMap, ragHitsCount: 0 };
  }

  const remainingSlots = Math.max(0, maxMaterials - cleanPinned.length);
  const chosenIds = [...cleanPinned, ...autoIdsMerged.slice(0, remainingSlots)].slice(0, maxMaterials);
  const hitMap = new Map(poolHits.map((h) => [h.material.id, h]));

  const loaded = await loadSelectedMaterials(input.userId, chosenIds, maxMaterials, {
    queryText,
    maxCharsPerItem: 3200,
  });
  const pinnedSet = new Set(cleanPinned);
  for (const m of loaded) {
    const ragBlocks = ragChunksBySource.get(m.id);
    if (ragBlocks && ragBlocks.length > 0) {
      const mergedRag = ragBlocks.join('\n\n').slice(0, 3200);
      if (mergedRag.length > 120) {
        m.contentSnippet = mergedRag;
      }
    }
    const hit = hitMap.get(m.id);
    reasonMap.set(m.id, defaultMaterialUsageNote(m.positioning, pinnedSet.has(m.id), hit?.matchedTerms ?? []));
  }
  return { materials: loaded, reasonMap, ragHitsCount: ragRes.hits.length };
}

function detectLiveSectionHint(outputText: string): string {
  const keys: Array<[string, string]> = [
    ['"provenance"', '正在整理每段经历的素材溯源配方…'],
    ['"metricsToVerify"', '正在整理待核对量化指标清单…'],
    ['"projects"', '正在跨素材融合高匹配项目经历…'],
    ['"workExperiences"', '正在锁定锚点并融合嫁接工作经历要点…'],
    ['"skills"', '正在按 JD 优先级重组专业技能…'],
    ['"summary"', '正在撰写针对性个人简介…'],
    ['"strategySummary"', '正在构思排兵布阵与取舍策略…'],
  ];
  let latestIdx = -1;
  let hint = '正在流式主笔生成定制简历内容…';
  for (const [marker, label] of keys) {
    const idx = outputText.lastIndexOf(marker);
    if (idx > latestIdx) {
      latestIdx = idx;
      hint = label;
    }
  }
  return hint;
}

function buildWorkAnchors(facts: Fact[]): WorkAnchor[] {
  const anchors: WorkAnchor[] = [];
  const seenGroup = new Set<string>();
  for (const f of facts) {
    if ((f.section !== '工作经历' && f.section !== '实习经历') || f.kind !== 'header') continue;
    if (seenGroup.has(f.group)) continue;
    seenGroup.add(f.group);
    const meta = f.entry;
    const period = meta?.start ? `${meta.start}–${meta.current ? '至今' : meta.end || ''}` : '';
    const oldBullets = facts
      .filter((b) => b.group === f.group && b.kind === 'bullet' && b.text.trim())
      .map((b) => b.text.trim());
    anchors.push({
      headerId: f.id,
      section: f.section,
      group: f.group,
      headerText: f.text,
      org: meta?.org || f.group.split(/[｜|]/)[0]?.trim() || f.text,
      role: meta?.title || f.group.split(/[｜|]/)[1]?.trim() || '',
      period,
      oldBullets,
    });
  }
  return anchors;
}

const LOCAL_DIM_LABELS = [
  '需求与场景定义',
  '核心方案与边界设计',
  '落地验证与指标复盘',
  '跨团队协作与标准化',
] as const;

function composeLocalFallback(input: {
  jobTitle: string;
  jobJd: string;
  workAnchors: WorkAnchor[];
  existingSummary: string;
  existingSkills: string[];
  existingProjects: Array<{ header: string; bullets: string[] }>;
  materials: ContextMaterialItem[];
  reasonMap: Map<string, string>;
  customInstruction?: string;
  isReconstruct?: boolean;
}): {
  strategySummary: string[];
  summary: string;
  skills: string[];
  workExperiences: Array<{ anchorId: string; bullets: string[] }>;
  projects: Array<{ header: string; bullets: string[] }>;
  metricsToVerify: HolisticMetricCheckItem[];
} {
  const jobConcepts = Array.from(conceptsOf(`${input.jobTitle} ${input.jobJd}`)).slice(0, 6);
  const jobSkills = extractNamedSkills(`${input.jobTitle} ${input.jobJd}`).slice(0, 8);
  const verifiedMats = input.materials.filter((m) => m.positioning === 'verified_work');
  const focusMats = verifiedMats.length > 0 ? verifiedMats : input.materials;

  const summary =
    input.isReconstruct || !input.existingSummary
      ? `围绕「${input.jobTitle}」核心职责，具备${jobConcepts.slice(0, 3).join('、') || '复杂业务拆解与产品落地'}实战经验，擅长从真实场景痛点出发推进方案设计、跨团队交付与可验证验收闭环。`
      : input.existingSummary;

  const skills =
    !input.isReconstruct && input.existingSkills.length > 0
      ? input.existingSkills
      : [
          `核心产品能力：${jobConcepts.slice(0, 4).join('、') || '需求拆解、PRD设计、状态机与规则边界、跨团队推进'}`,
          `工具与技术栈：${jobSkills.join('、') || '数据分析、原型设计、验收测试与评测集管理'}`,
        ];

  const workExperiences = input.workAnchors.map((anchor, aIdx) => ({
    anchorId: anchor.headerId,
    bullets:
      !input.isReconstruct && anchor.oldBullets.length > 0
        ? anchor.oldBullets.slice(0, 5)
        : [
            `核心产品重构：在${anchor.org}围绕「${jobConcepts[aIdx % Math.max(1, jobConcepts.length)] || input.jobTitle}」牵头需求拆解、状态机规则定义与核心流程重构，打通跨团队交付上线链路。`,
            ...(input.materials[aIdx % Math.max(1, input.materials.length)]
              ? [
                  `方案机制落地：吸收《${input.materials[aIdx % input.materials.length].title}》设计方法，建立异常兜底边界与量化验收基线，保障阶段里程碑稳定达成。`,
                ]
              : []),
          ],
  }));

  const projects: Array<{ header: string; bullets: string[] }> = [];
  if (focusMats.length > 0) {
    const chunkSize = Math.max(1, Math.ceil(focusMats.length / 2));
    const chunks = [focusMats.slice(0, chunkSize), focusMats.slice(chunkSize)].filter((c) => c.length > 0);
    chunks.slice(0, 2).forEach((groupMats, idx) => {
      const lead = groupMats[0];
      const cleanName = lead.title.replace(/\.[^.]+$/, '').slice(0, 28);
      const projHeader = `${cleanName}｜核心产品经理｜近期专项`;
      const bullets = LOCAL_DIM_LABELS.slice(0, 3).map((dim, bIdx) => {
        const refMat = groupMats[bIdx % groupMats.length];
        const snippet = (refMat.summary || refMat.contentSnippet || refMat.title)
          .replace(/[#|`>*\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 64);
        return `${dim}：结合《${refMat.title}》核心内容推进${snippet || '端到端方案设计、异常兜底与验收交付'}，支撑效率提升约 20%。`;
      });
      projects.push({ header: projHeader, bullets });
    });
  } else if (input.existingProjects.length > 0) {
    projects.push(...input.existingProjects.slice(0, 2));
  }

  const metricsToVerify: HolisticMetricCheckItem[] = projects.map((p, idx) => ({
    id: `metric-local-${idx}`,
    section: '项目经历',
    label: p.header.split(/[｜|]/)[0]?.trim() || `项目 ${idx + 1}`,
    metricText: '20%',
    context: '本地规则骨架中填入的参考提效幅度，请核对并替换为真实量化数据。',
    sourceType: 'ai_suggested',
  }));

  const strategySummary = [
    `锁定保留 ${input.workAnchors.length} 段真实在职公司、时间段与岗位头衔，确保背调口径一致。`,
    focusMats.length > 0
      ? `综合选用 ${focusMats.length} 份高相关素材（${focusMats.slice(0, 3).map((m) => `《${m.title}》`).join('、')}）融合重组为 ${projects.length} 段契合「${input.jobTitle}」的项目经历。`
      : `基于母简历现有经历围绕「${input.jobTitle}」核心要求重组呈现顺序。`,
    ...(input.customInstruction?.trim() ? [`已按你的补充指令调整：${input.customInstruction.trim()}`] : []),
  ];

  return { strategySummary, summary, skills, workExperiences, projects, metricsToVerify };
}

/**
 * Holistic two-stage AI resume composer for module C:
 * 1. Scans the entire A-library (master resume + all materials) and selects Top 5~8 relevant materials.
 * 2. Locks hard anchors (identity, education, employer org/title/dates) while boldly rewriting
 *    summary, skills, work bullets, and synthesized projects into one cohesive job-specific draft.
 */
export async function composeTailoredResumeForDraft(
  input: ComposeTailoredResumeInput,
): Promise<ComposeTailoredResumeResult> {
  let current = await getDraft(input.userId, input.draftId);
  if (!current) throw Object.assign(new Error('稿件不存在'), { status: 404 });

  const [job, latestMaster] = await Promise.all([
    getJob(input.userId, current.jobId),
    getMaster(input.userId),
  ]);
  if (!job) throw Object.assign(new Error('对应岗位不存在'), { status: 404 });

  if (latestMaster && latestMaster.revision > current.masterRevision) {
    const synced = await syncDraftWithLatestMaster(input.userId, current.id, current.revision, {
      includeProvisional: true,
    });
    if (synced) current = synced;
  }

  const masterFacts = (latestMaster?.facts as Fact[] | undefined) ?? current.facts;
  const activeFacts = masterFacts.filter((f) => f && !f.archived && (f.confirmed || f.provisional));
  const workAnchors = buildWorkAnchors(activeFacts);

  const startedAt = Date.now();
  const emit = (event: HolisticComposeProgressEvent) => {
    try {
      input.onProgress?.(event);
    } catch {
      // progress listeners should never crash composer
    }
  };

  if (input.signal?.aborted) {
    throw Object.assign(new Error('已手动停止本次 AI 定制生成'), {
      status: 499,
      code: 'ABORTED_BY_USER',
    });
  }

  emit({
    type: 'stage',
    stage: 'selecting',
    message: '正在扫描 A 库底稿与全部项目/行业素材，匹配高相关论据…',
    elapsedMs: Date.now() - startedAt,
  });

  const activeStrategy = resolveSynthesisStrategy(
    input.synthesisScaleId ?? current.overrides.agentSession?.synthesisScaleId,
    input.customSynthesisStrategy ? [input.customSynthesisStrategy] : undefined,
  );
  const isReconstruct = Boolean(activeStrategy.ignoreOriginalBullets || activeStrategy.id === 'reconstruct');
  recordAiTrace({
    category: 'compose',
    event: 'compose.start',
    status: 'start',
    provider: input.modelMeta?.provider,
    model: input.modelMeta?.modelId,
    baseURL: input.modelMeta?.baseURL,
    summary: `通盘定制开始（尺度：${activeStrategy.name}）`,
    detail: {
      draftId: input.draftId,
      scaleId: activeStrategy.id,
      isReconstruct,
      embeddingEnabled: Boolean(input.embeddingConfig?.enabled),
      hasModel: Boolean(input.model),
    },
  });
  const pinnedIds = Array.from(
    new Set(
      (
        input.pinnedMaterialIds ??
        current.overrides.agentSession?.pinnedMaterialIds ??
        []
      )
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  );

  // Stage 1: Select Top 5~10 materials from A-library via Personal Vault RAG + pool ranking
  const { materials, reasonMap, ragHitsCount } = await selectCoreMaterials({
    userId: input.userId,
    jobTitle: job.title,
    jobJd: job.jd ?? '',
    customInstruction: input.customInstruction,
    explicitMaterialIds: input.materialIds,
    pinnedMaterialIds: input.pinnedMaterialIds ?? (input.materialIds ? undefined : pinnedIds),
    embeddingConfig: input.embeddingConfig,
    rerankerConfig: input.rerankerConfig,
    workAnchors,
    maxMaterials: activeStrategy.maxRecallMaterials ?? 8,
    isReconstruct,
  });
  const lockedItems = current.overrides.lockedItems ?? [];

  const initialSelectedMaterials: HolisticSelectedMaterialItem[] = materials.map((m) => ({
    id: m.id,
    title: m.title,
    positioning: m.positioning,
    usageNote: reasonMap.get(m.id) ?? '用于辅助撰写核心项目与业务细节',
  }));

  const existingSummary = activeFacts
    .filter((f) => f.section === '个人简介' && f.kind === 'bullet')
    .map((f) => f.text.trim())
    .join(' ');
  const existingSkills = activeFacts
    .filter((f) => f.section === '专业技能' && f.kind === 'bullet')
    .map((f) => f.text.trim());
  const existingProjects: Array<{ header: string; bullets: string[] }> = [];
  for (const f of activeFacts) {
    if (f.section !== '项目经历') continue;
    if (f.kind === 'header') {
      existingProjects.push({ header: f.text.trim(), bullets: [] });
    } else if (f.kind === 'bullet' && existingProjects.length > 0) {
      existingProjects[existingProjects.length - 1].bullets.push(f.text.trim());
    }
  }

  let composed: ReturnType<typeof composeLocalFallback>;
  let parsedProvenance: SectionProvenanceItem[] = [];
  let parsedFollowUps: string[] = [];
  let usedModel = false;
  let finalTelemetry: HolisticTelemetrySnapshot | undefined;
  let thinkingSummary: string | undefined;

  const requestedPromptPackId =
    input.promptPackId ??
    current.overrides.agentSession?.promptPackId ??
    current.overrides.initialContext?.promptPackId ??
    'auto';
  const resolvedPackRes = await resolvePromptPackForDraftJob(
    input.userId,
    job,
    requestedPromptPackId,
  );
  const pack = resolvedPackRes.pack;

  if (!input.model) {
    if (!input.allowLocalFallback) {
      throw Object.assign(new Error('请先在右上角「设置」中配置 AI 模型密钥，再生成定制简历'), {
        status: 400,
      });
    }
    emit({
      type: 'materials',
      selectedMaterials: initialSelectedMaterials,
      telemetry: buildTelemetrySnapshot({
        durationMs: Date.now() - startedAt,
      }),
    });
    composed = composeLocalFallback({
      jobTitle: job.title,
      jobJd: job.jd ?? '',
      workAnchors,
      existingSummary,
      existingSkills,
      existingProjects,
      materials,
      reasonMap,
      customInstruction: input.customInstruction,
      isReconstruct,
    });
  } else {
    usedModel = true;
    const guardPrompt = buildHolisticWritingStylePrompt(
      pack.writingGuard,
      activeStrategy.id,
      activeStrategy.ignoreOriginalBullets,
    );
    const pmStyleDirective = [
      `【当前岗位 PM 文风：${pack.name}${resolvedPackRes.autoMatched ? `（按JD自动匹配：${resolvedPackRes.matchReason}）` : ''}】`,
      pack.effectiveStages.rewrite,
    ]
      .filter(Boolean)
      .join('\n');
    const materialsContext = materials.map((m, idx) => ({
      index: idx + 1,
      id: m.id,
      title: m.title,
      role: materialRoleTag(m.positioning),
      domains: m.domains.slice(0, 6),
      excerpt: m.contentSnippet.slice(0, 3000),
    }));
    const anchorsPayload = isReconstruct
      ? workAnchors.map((w) => ({
          anchorId: w.headerId,
          company: w.org,
          role: w.role,
          period: w.period,
          businessDomainHint:
            Array.from(conceptsOf(w.oldBullets.join(' '))).slice(0, 6).join('、') ||
            (w.oldBullets[0]?.slice(0, 48) ?? ''),
          instruction: '【深度重构】仅代表该公司所属行业背景，严禁复述底稿原句，请按目标 JD 核心职责彻底重写 3~5 条全新工作要点！',
        }))
      : workAnchors.map((w) => ({
          anchorId: w.headerId,
          company: w.org,
          role: w.role,
          period: w.period,
          originalBullets: w.oldBullets,
        }));

    // Only include previous draft snippet when handling explicit incremental tweak instructions;
    // clean recomposes (especially 深度重构) should reconstruct fresh without previous-draft anchoring bias.
    const currentDraftPreview =
      input.customInstruction?.trim() && current.overrides.holisticPlan
        ? `当前已有草稿核心片段（请结合用户下方的局部返工指令在此基础上调整）：\n${current.previewText.slice(0, 1800)}`
        : '';

    const candidateSkillKeywords = extractNamedSkills(
      `${existingSummary}\n${existingSkills.join(' ')}\n${workAnchors.map((w) => w.oldBullets.join(' ')).join('\n')}`,
    );

    const reconstructChecklist = isReconstruct
      ? [
          '【深度重构（Reconstruct）强制执行清单】',
          '1. 文本重写率必须 >= 85%，严禁复述或仅做同义词替换原工作经历/原项目经历的旧句子；',
          '2. 先在脑中将目标 JD 拆解为 3~4 个核心胜任力维度，再围绕这些维度为每段真实公司硬壳全新配置工作要点；',
          '3. 彻底抛弃底稿弱相关旧项目，从召回的 📘/🧩/📙 多源参考资料中全新合成 2~3 段高匹配旗舰项目经历。',
        ].join('\n')
      : '';

    const legacyBaselineBlock = isReconstruct
      ? `候选人过往具备的基础工具与技术素养词根（仅作技能基线参考，严禁照抄旧段落）：${candidateSkillKeywords.join('、') || '产品规划、数据分析、跨团队协作'}`
      : `原简历简介：${existingSummary || '无'}\n原专业技能：${existingSkills.join('；') || '无'}\n原项目经历：${JSON.stringify(existingProjects.slice(0, 4))}`;

    const lockedItemsHint =
      lockedItems.length > 0
        ? [
            `【用户已锁定保护条款（共 ${lockedItems.length} 处，代码层会原样保留，请保持周边要点与之连贯衔接）】`,
            ...lockedItems.map((l) => `- [${l.groupLabel}] ${l.textSnapshot}`),
          ].join('\n')
        : '';

    const prompt = [
      `你是资深求职简历主笔 Agent，正在为候选人面向「${job.company} · ${job.title}」在拼接尺度【${activeStrategy.name}】下撰写整份高匹配定制简历，并输出选材溯源账本与后续微调建议。`,
      guardPrompt,
      pmStyleDirective,
      reconstructChecklist,
      lockedItemsHint,
      '必须严格遵守以下边界与规则：',
      `1. 【硬锚点锁死】基本信息、教育背景、以及每段工作/实习经历的「公司名称、岗位头衔、在职时间」100% 绝对锁死保留（不要修改或编造新公司名），你只需为每个传入的 anchorId 生成其名下工作要点（每段 3~5 条，使用「小标题：正文」结构）。`,
      `2. ${activeStrategy.workPolicyPrompt}`,
      `3. ${activeStrategy.projectPolicyPrompt}`,
      '4. 【个人简介与专业技能】结合 JD 考察重点重写 2~3 句个人简介，并按 JD 优先级重组 3~4 行专业技能（每行格式为「技能类别：技能1、技能2…」）。',
      '5. 【量化数字策略（不留方括号占位符）】优先使用素材与原履历中的真实数字；若某处缺乏量化结果，请直接给出符合行业业务常识的合理参考数值写入正文（绝对不要输出 `[建议核填...]` 等方括号占位符），同时必须把所有由你补充/推算的参考数字登记在 `metricsToVerify` 数组里提醒用户核对！',
      '6. 【溯源账本与禁止冗余】禁止输出面试圆场话术。请在 `provenance` 中逐段说明每段工作/项目经历结合了哪些素材 ID、借鉴了什么架构或细节，以及为什么这么拼；在 `followUpSuggestions` 给出 2~3 条用户接下来最值得追问或微调的建议指令。',
      '7. 只输出一个合法 JSON 对象，格式如下：',
      JSON.stringify({
        strategySummary: ['2~4条本岗简历排兵布阵与写法策略说明'],
        summary: '重写的2~3句个人简介正文',
        skills: ['技能类别1：技能A、技能B', '技能类别2：技能C、技能D'],
        workExperiences: [
          {
            anchorId: '传入的anchorId',
            bullets: ['小标题：具体场景、动作与结果'],
          },
        ],
        projects: [
          {
            header: '项目名称｜担任角色｜2025.03–2025.09',
            bullets: ['小标题：具体动作、规则边界与结果'],
          },
        ],
        provenance: [
          {
            section: '项目经历',
            heading: '项目名称',
            anchorId: '',
            masterBasis: '结合原履历核心业务域',
            materialIds: ['引用的素材id'],
            borrowedSummary: '具体融合了哪几篇素材的架构设计、规则状态机或落地机制',
            rationale: '围绕目标JD核心考察点这样拼接的原因',
          },
        ],
        followUpSuggestions: [
          '追问：刚才第2段项目用了哪几篇素材？为什么这样拼接？',
          '微调：去素材库检索更多高相关切片强化第一段工作经历',
        ],
        metricsToVerify: [
          {
            section: '项目经历',
            label: '所在项目或公司名',
            metricText: '35%',
            context: '该处数字为参考补全，请结合实际验收情况核对调整',
            sourceType: 'ai_suggested',
          },
        ],
      }),
      '',
      `目标岗位：${job.company} · ${job.title}`,
      `目标岗位 JD：\n${(job.jd ?? '').slice(0, 2600)}`,
      input.customInstruction?.trim()
        ? `【用户本次一句话修改/返工指令（最高优先级执行）】\n${input.customInstruction.trim()}`
        : '',
      currentDraftPreview,
      `锁死的工作/实习经历锚点：\n${JSON.stringify(anchorsPayload)}`,
      legacyBaselineBlock,
      `已选核心 A 库素材（共 ${materialsContext.length} 份，包含亲历底稿📘、业务方案切片🧩与行业参考📙）：\n${JSON.stringify(materialsContext)}`,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 28000);

    const modelId =
      input.modelMeta?.modelId ||
      (typeof input.model === 'object' && input.model && 'modelId' in input.model
        ? String((input.model as { modelId?: unknown }).modelId ?? '')
        : '');
    const provider =
      input.modelMeta?.provider ||
      (typeof input.model === 'object' && input.model && 'provider' in input.model
        ? String((input.model as { provider?: unknown }).provider ?? '')
        : '');
    const baseURL = input.modelMeta?.baseURL;

    emit({
      type: 'materials',
      selectedMaterials: initialSelectedMaterials,
      telemetry: buildTelemetrySnapshot({
        provider,
        modelId,
        baseURL,
        customPricing: input.customPricing,
        promptText: prompt,
        durationMs: Date.now() - startedAt,
      }),
    });

    const streamResult = await streamModelPromptWithTelemetry({
      model: input.model,
      prompt,
      modelMeta: input.modelMeta,
      customPricing: input.customPricing,
      signal: input.signal,
      startedAt,
      reasoningHint: '模型正在深度推理并规划跨素材融合方案…',
      fallbackGeneratingMsg: '正在流式主笔撰写整份定制简历…',
      detectSectionHint: detectLiveSectionHint,
      onStage: (stage, message, elapsedMs) => {
        emit({ type: 'stage', stage, message, elapsedMs });
      },
      onDelta: (delta) => {
        emit({ type: 'delta', ...delta });
      },
    });

    const outputText = streamResult.outputText;
    finalTelemetry = streamResult.telemetry;
    thinkingSummary = streamResult.thinkingSummary;

    const parsed = parseJsonObjectRobust(stripThinkBlocks(outputText));
    const fallback = composeLocalFallback({
      jobTitle: job.title,
      jobJd: job.jd ?? '',
      workAnchors,
      existingSummary,
      existingSkills,
      existingProjects,
      materials,
      reasonMap,
      customInstruction: input.customInstruction,
      isReconstruct,
    });

    if (!parsed) {
      composed = fallback;
    } else {
      const metricsToVerify: HolisticMetricCheckItem[] = [];
      const seenMetric = new Set<string>();
      const registerPlaceholderMetrics = (section: string, label: string, placeholders: string[], lineText: string) => {
        for (const ph of placeholders) {
          const key = `${section}::${label}::${ph}`;
          if (seenMetric.has(key)) continue;
          seenMetric.add(key);
          metricsToVerify.push({
            id: `metric-ph-${metricsToVerify.length + 1}`,
            section,
            label,
            metricText: ph,
            context: lineText.slice(0, 90),
            sourceType: 'ai_suggested',
          });
        }
      };

      if (Array.isArray(parsed.metricsToVerify)) {
        for (const item of parsed.metricsToVerify) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const metricText = typeof obj.metricText === 'string' ? obj.metricText.trim() : '';
          if (!metricText) continue;
          metricsToVerify.push({
            id: `metric-${metricsToVerify.length + 1}`,
            section: typeof obj.section === 'string' && obj.section.trim() ? obj.section.trim() : '项目经历',
            label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : '指标核对',
            metricText: metricText.slice(0, 40),
            context: typeof obj.context === 'string' ? obj.context.trim().slice(0, 140) : '建议核对实际数值',
            sourceType: obj.sourceType === 'from_material' ? 'from_material' : 'ai_suggested',
          });
        }
      }

      const rawSummary = typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : fallback.summary;
      const summaryCleaned = cleanBulletText(rawSummary);
      registerPlaceholderMetrics('个人简介', '个人简介', summaryCleaned.strippedPlaceholders, summaryCleaned.text);

      const rawSkills = Array.isArray(parsed.skills)
        ? parsed.skills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : fallback.skills;
      const skills = rawSkills.map((s) => cleanBulletText(s).text).filter(Boolean);

      const parsedWorkMap = new Map<string, string[]>();
      if (Array.isArray(parsed.workExperiences)) {
        for (const w of parsed.workExperiences) {
          if (!w || typeof w !== 'object') continue;
          const obj = w as Record<string, unknown>;
          const aid = typeof obj.anchorId === 'string' ? obj.anchorId.trim() : '';
          const bullets = Array.isArray(obj.bullets)
            ? obj.bullets
                .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
                .map((b) => {
                  const res = cleanBulletText(b);
                  registerPlaceholderMetrics('工作经历', aid, res.strippedPlaceholders, res.text);
                  return res.text;
                })
                .filter(Boolean)
            : [];
          if (aid && bullets.length > 0) parsedWorkMap.set(aid, bullets);
        }
      }
      const workExperiences = workAnchors.map((anchor) => ({
        anchorId: anchor.headerId,
        bullets:
          parsedWorkMap.get(anchor.headerId) ??
          fallback.workExperiences.find((fw) => fw.anchorId === anchor.headerId)?.bullets ??
          anchor.oldBullets,
      }));

      const projects: Array<{ header: string; bullets: string[] }> = [];
      if (Array.isArray(parsed.projects)) {
        for (const p of parsed.projects) {
          if (!p || typeof p !== 'object') continue;
          const obj = p as Record<string, unknown>;
          const header = typeof obj.header === 'string' ? cleanBulletText(obj.header).text : '';
          const bullets = Array.isArray(obj.bullets)
            ? obj.bullets
                .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
                .map((b) => {
                  const res = cleanBulletText(b);
                  registerPlaceholderMetrics('项目经历', header.split(/[｜|]/)[0] || '项目经历', res.strippedPlaceholders, res.text);
                  return res.text;
                })
                .filter(Boolean)
            : [];
          if (header && bullets.length > 0) {
            projects.push({ header, bullets });
          }
        }
      }

      const strategySummary = Array.isArray(parsed.strategySummary)
        ? parsed.strategySummary.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 6)
        : fallback.strategySummary;

      if (Array.isArray(parsed.provenance)) {
        const matLookup = new Map(materials.map((m) => [m.id, m] as const));
        const matByTitle = new Map(materials.map((m) => [m.title.trim(), m] as const));
        parsedProvenance = parsed.provenance
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .slice(0, 12)
          .map((item, idx) => {
            const secRaw = String(item.section ?? '项目经历').trim();
            const section: SectionProvenanceItem['section'] =
              secRaw === '工作经历' || secRaw === '实习经历' || secRaw === '个人简介' || secRaw === '专业技能'
                ? secRaw
                : '项目经历';
            const matIds = Array.isArray(item.materialIds)
              ? item.materialIds.map(String)
              : [];
            const borrowedSummary = String(item.borrowedSummary ?? item.borrowedPoints ?? '').trim();
            const materialRefs = matIds
              .map((mid) => matLookup.get(mid) ?? matByTitle.get(mid))
              .filter((m): m is ContextMaterialItem => Boolean(m))
              .map((m) => ({
                id: m.id,
                title: m.title,
                positioning: m.positioning,
                borrowedPoints: borrowedSummary || (reasonMap.get(m.id) ?? '跨素材融合核心架构与业务闭环'),
              }));
            return {
              id: `prov-${idx + 1}`,
              section,
              heading: String(item.heading ?? '').trim() || section,
              ...(typeof item.anchorId === 'string' && item.anchorId.trim() ? { anchorId: item.anchorId.trim() } : {}),
              ...(typeof item.masterBasis === 'string' && item.masterBasis.trim()
                ? { masterBasis: item.masterBasis.trim() }
                : {}),
              materialRefs,
              rationale: String(item.rationale ?? '').trim() || '结合目标 JD 核心考察重点综合重构',
            };
          });
      }

      if (Array.isArray(parsed.followUpSuggestions)) {
        parsedFollowUps = parsed.followUpSuggestions
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .slice(0, 4);
      }

      composed = {
        strategySummary: strategySummary.length > 0 ? strategySummary : fallback.strategySummary,
        summary: summaryCleaned.text || fallback.summary,
        skills: skills.length > 0 ? skills : fallback.skills,
        workExperiences,
        projects: projects.length > 0 ? projects : fallback.projects,
        metricsToVerify,
      };
    }
  }

  // Assemble Overrides cleanly (keep identity, education, and work/internship headers locked; exclude doc-meta noise sections)
  const DOC_META_NOISE_SECTION = /^(?:项目说明|使用说明|文档说明|说明文档|验证结论|测试结论|测试记录|验收记录|更新日志|版本记录|备注|附录)$/;
  const pinned: string[] = [];
  const removed: string[] = [];
  const lockedWorkHeaderIds = new Set(workAnchors.map((w) => w.headerId));

  for (const f of current.facts) {
    if (f.section === '基本信息' || f.section === '教育背景') {
      pinned.push(f.id);
      continue;
    }
    if ((f.section === '工作经历' || f.section === '实习经历') && f.kind === 'header' && lockedWorkHeaderIds.has(f.id)) {
      pinned.push(f.id);
      continue;
    }
    if (
      DOC_META_NOISE_SECTION.test(f.section.trim()) ||
      f.section === '个人简介' ||
      f.section === '专业技能' ||
      f.section === '项目经历' ||
      f.section === '科研经历' ||
      ((f.section === '工作经历' || f.section === '实习经历') && f.kind === 'bullet')
    ) {
      removed.push(f.id);
    }
  }

  // Code-level hard protection for user-locked items (immune even to 深度重构 reconstruct!)
  if (lockedItems.length > 0) {
    const lockedSummary = lockedItems.find((l) => l.sectionType === 'summary');
    if (lockedSummary && lockedSummary.textSnapshot.trim()) {
      composed.summary = lockedSummary.textSnapshot.trim();
    }

    workAnchors.forEach((anchor, wIdx) => {
      const locksForWork = lockedItems.filter(
        (l) =>
          l.sectionType === 'work_experience' &&
          (l.anchorId === anchor.headerId ||
            l.groupLabel === anchor.group ||
            (anchor.org && l.groupLabel.includes(anchor.org))),
      );
      if (locksForWork.length === 0) return;

      let workEntry = composed.workExperiences.find((w) => w.anchorId === anchor.headerId);
      if (!workEntry) {
        workEntry = { anchorId: anchor.headerId, bullets: [...anchor.oldBullets] };
        composed.workExperiences.push(workEntry);
      } else {
        workEntry.bullets = [...workEntry.bullets];
      }

      for (const lock of locksForWork) {
        if (lock.bulletIndex !== undefined && lock.bulletIndex >= 0) {
          if (lock.bulletIndex < workEntry.bullets.length) {
            workEntry.bullets[lock.bulletIndex] = lock.textSnapshot;
          } else {
            workEntry.bullets.push(lock.textSnapshot);
          }
        } else if (!workEntry.bullets.includes(lock.textSnapshot)) {
          workEntry.bullets.unshift(lock.textSnapshot);
        }
      }
      void wIdx;
    });

    const projectLocks = lockedItems.filter((l) => l.sectionType === 'projects');
    if (projectLocks.length > 0) {
      const locksByGroup = new Map<string, typeof projectLocks>();
      for (const lock of projectLocks) {
        const list = locksByGroup.get(lock.groupLabel) ?? [];
        list.push(lock);
        locksByGroup.set(lock.groupLabel, list);
      }
      for (const [grpLabel, grpLocks] of locksByGroup.entries()) {
        const projPrefix = grpLabel.split(/[·｜|]/)[0]?.trim() || grpLabel;
        let targetProj = composed.projects.find(
          (p) =>
            p.header === grpLabel ||
            (projPrefix && (p.header.includes(projPrefix) || projPrefix.includes(p.header.split(/[·｜|]/)[0]?.trim() || '\u0000'))),
        );
        if (!targetProj) {
          targetProj = {
            header: grpLabel,
            bullets: [],
          };
          composed.projects.push(targetProj);
        } else {
          targetProj.bullets = [...targetProj.bullets];
        }
        for (const lock of grpLocks) {
          if (lock.bulletIndex !== undefined && lock.bulletIndex >= 0 && lock.bulletIndex < targetProj.bullets.length) {
            targetProj.bullets[lock.bulletIndex] = lock.textSnapshot;
          } else if (!targetProj.bullets.includes(lock.textSnapshot)) {
            targetProj.bullets.push(lock.textSnapshot);
          }
        }
      }
    }
  }

  const added: ManualItem[] = [];
  if (composed.summary.trim()) {
    added.push({
      id: 'holistic-summary-0',
      section: '个人简介',
      group: '个人简介',
      kind: 'bullet',
      text: composed.summary.trim(),
      sourceLabel: 'AI 整体主笔',
    });
  }

  composed.skills.forEach((skillLine, idx) => {
    if (!skillLine.trim()) return;
    added.push({
      id: `holistic-skill-${idx}`,
      section: '专业技能',
      group: '专业技能',
      kind: 'bullet',
      text: skillLine.trim(),
      sourceLabel: 'AI 整体主笔',
    });
  });

  workAnchors.forEach((anchor, wIdx) => {
    const matched = composed.workExperiences.find((w) => w.anchorId === anchor.headerId);
    const bullets = matched?.bullets.length ? matched.bullets : anchor.oldBullets;
    bullets.forEach((line, bIdx) => {
      if (!line.trim()) return;
      added.push({
        id: `holistic-work-${wIdx}-b${bIdx}`,
        section: anchor.section,
        group: anchor.group,
        kind: 'bullet',
        text: line.trim(),
        sourceLabel: 'AI 工作经历定制',
      });
    });
  });

  composed.projects.forEach((proj, pIdx) => {
    const groupName = proj.header.trim();
    if (!groupName || proj.bullets.length === 0) return;
    added.push({
      id: `holistic-proj-${pIdx}-h`,
      section: '项目经历',
      group: groupName,
      kind: 'header',
      text: groupName,
      sourceLabel: 'AI 跨素材重塑项目',
    });
    proj.bullets.forEach((line, bIdx) => {
      if (!line.trim()) return;
      added.push({
        id: `holistic-proj-${pIdx}-b${bIdx}`,
        section: '项目经历',
        group: groupName,
        kind: 'bullet',
        text: line.trim(),
        sourceLabel: 'AI 跨素材重塑项目',
      });
    });
  });

  emit({
    type: 'stage',
    stage: 'applying',
    message: '正在锁定硬锚点并写入定制简历草稿…',
    elapsedMs: Date.now() - startedAt,
  });

  const selectedMaterials = initialSelectedMaterials;

  // Deterministic fallback provenance & follow-up suggestions whenever omitted
  const finalProvenance: SectionProvenanceItem[] =
    parsedProvenance.length > 0
      ? parsedProvenance
      : [
          ...workAnchors.map((anchor, idx) => ({
            id: `prov-work-${idx + 1}`,
            section: anchor.section,
            heading: `${anchor.org}${anchor.role ? ` · ${anchor.role}` : ''}`,
            anchorId: anchor.headerId,
            masterBasis: anchor.oldBullets.length > 0 ? `基于底稿 ${anchor.oldBullets.length} 条原经历要点锁壳优化` : '基于在职硬锚点补充职责',
            materialRefs: materials
              .slice(0, Math.min(2, materials.length))
              .map((m) => ({
                id: m.id,
                title: m.title,
                positioning: m.positioning,
                borrowedPoints: reasonMap.get(m.id) ?? '补充贴合 JD 的业务动作与规则闭环',
              })),
            rationale:
              activeStrategy.id === 'faithful'
                ? '稳健写实模式：保持原工作要点主线精炼表达'
                : `${activeStrategy.name}：锁定雇主时间与头衔，融合高相关素材强化岗位胜任力`,
          })),
          ...composed.projects.map((proj, pIdx) => ({
            id: `prov-proj-${pIdx + 1}`,
            section: '项目经历' as const,
            heading: proj.header.split(/[｜|]/)[0]?.trim() || proj.header,
            masterBasis: existingProjects[pIdx]?.header || '跨库融合项目经历',
            materialRefs: materials
              .slice(pIdx * 2, pIdx * 2 + 3)
              .concat(materials.length > 0 && pIdx * 2 >= materials.length ? [materials[0]] : [])
              .map((m) => ({
                id: m.id,
                title: m.title,
                positioning: m.positioning,
                borrowedPoints: reasonMap.get(m.id) ?? '融合核心产品方案设计与验收闭环',
              })),
            rationale: composed.strategySummary[pIdx % Math.max(1, composed.strategySummary.length)] || `围绕「${job.title}」痛点综合拼接`,
          })),
        ];

  const followUpSuggestions: string[] =
    parsedFollowUps.length > 0
      ? parsedFollowUps
      : [
          composed.projects[0]
            ? `追问：刚才「${composed.projects[0].header.split(/[｜|]/)[0]}」具体用了哪几篇素材？为什么这样拼？`
            : '追问：这一版主要参考了哪些素材，各拼成了什么内容？',
          '追问：对照这份 JD，我现在的简历还有哪些考察点比较薄弱？',
          '微调：去素材库搜更多高相关资料，单独重构第 2 段项目经历',
        ];

  const holisticPlan: HolisticPlanSnapshot = {
    generatedAt: new Date().toISOString(),
    usedModel,
    strategySummary: composed.strategySummary,
    selectedMaterials,
    metricsToVerify: composed.metricsToVerify,
    synthesisScaleId: activeStrategy.id,
    promptPackId: pack.key,
    promptPackName: pack.name,
    provenance: finalProvenance,
    followUpSuggestions,
    ...(input.customInstruction?.trim() ? { customInstruction: input.customInstruction.trim() } : {}),
    ...(finalTelemetry ? { telemetry: finalTelemetry } : {}),
    ...(thinkingSummary ? { thinkingSummary } : {}),
  };

  const prevSession = current.overrides.agentSession;
  const nextOverrides: Overrides = {
    pinned,
    removed,
    added,
    holisticPlan,
    initialContext: current.overrides.initialContext,
    stretchLedger: [],
    ...(lockedItems.length > 0 ? { lockedItems } : {}),
    ...(prevSession ? { agentSession: prevSession } : {}),
  };

  const updatedDraft = await reviseDraft(
    input.userId,
    current.id,
    nextOverrides,
    current.revision,
    { replaceOverrides: true },
  );
  if (!updatedDraft) {
    throw new Error('保存定制简历草稿失败');
  }

  // Record vN snapshot & initial Agent briefing message in persistent agentSession
  const liveResume = await resumeRepository.findById(updatedDraft.resumeId);
  const nowIso = new Date().toISOString();
  const prevSnapshots = prevSession?.snapshots ?? [];
  const snapSeq = prevSnapshots.length + 1;
  const snapshotId = `snap-${crypto.randomUUID().slice(0, 8)}`;
  const msgId = `msg-${crypto.randomUUID().slice(0, 8)}`;

  const newSnapshot: ResumeAgentSnapshot = {
    id: snapshotId,
    label: `S${snapSeq} · ${input.customInstruction?.trim() ? '通盘重构' : '通盘定制初稿'}（${activeStrategy.shortLabel}）`,
    createdAt: nowIso,
    turnMessageId: msgId,
    changedScopes: ['整份简历'],
    sections: (liveResume?.sections ?? []) as unknown[],
    holisticPlan,
  };

  const matListSummary = selectedMaterials
    .slice(0, 5)
    .map((m) => `- ${materialRoleTag(m.positioning)} **${m.title}**：${m.usageNote}`)
    .join('\n');

  const briefingContent = [
    `已按 **【${activeStrategy.name}】** 尺度 · **【${pack.name}】**${resolvedPackRes.autoMatched ? '（按 JD 自动匹配）' : ''} 文风为 **${job.company} · ${job.title}** 生成通盘定制简历（${selectedMaterials.length} 份高相关参考资料参与融合，锁定 ${workAnchors.length} 段真实在职公司与时间硬锚点）。`,
    '',
    '**核心写作策略：**',
    ...composed.strategySummary.map((s) => `- ${s}`),
    ...(selectedMaterials.length > 0 ? ['', '**本版主要参考资料：**', matListSummary] : []),
    ...(composed.metricsToVerify.length > 0
      ? [
          '',
          `> ⚠️ 有 **${composed.metricsToVerify.length} 处** AI 估算参考数值已直接填入正文，建议点击上方「AI估算数据待核」或直接在右侧确认修改。`,
        ]
      : []),
    '',
    '你可以直接在下方提问（例如问我哪段用了哪些资料、为什么这么拼，不会误改简历），或直接告诉我你想调整哪一段。',
  ].join('\n');

  const initialAssistantMessage: ResumeAgentMessage = {
    id: msgId,
    role: 'assistant',
    content: briefingContent,
    createdAt: nowIso,
    chatMode: 'auto',
    mutatedResume: true,
    changedScopes: ['整份简历'],
    snapshotId,
    ...(prevSession?.activeSnapshotId ? { previousSnapshotId: prevSession.activeSnapshotId } : {}),
    detectedIntent: {
      category: 'full_recompose',
      policy: 'direct_mutate',
      label: '通盘生成定制初稿',
      confidence: 'high',
    },
    ...(ragHitsCount > 0 ? { ragHitsCount } : {}),
    provenanceHighlights: finalProvenance.slice(0, 5),
    followUpSuggestions,
    ...(thinkingSummary ? { thinkingSummary } : {}),
    ...(finalTelemetry ? { telemetry: finalTelemetry } : {}),
  };

  const normalizedThreads = normalizeAgentSessionThreads(prevSession);
  const targetThread = normalizedThreads.activeThread;
  const targetThreadId = targetThread?.id || 'thread-main';
  const nextThreadMessages = [...(targetThread?.messages ?? prevSession?.messages ?? []), initialAssistantMessage];
  const baseSession: ResumeAgentSession = {
    synthesisScaleId: activeStrategy.id,
    promptPackId: requestedPromptPackId,
    pinnedMaterialIds: pinnedIds,
    activeSnapshotId: snapshotId,
    ...(normalizedThreads.threads.length > 0 ? { threads: normalizedThreads.threads } : {}),
    activeThreadId: targetThreadId,
    messages: nextThreadMessages,
    snapshots: [...prevSnapshots, newSnapshot].slice(-15),
    updatedAt: nowIso,
  };
  const nextSession = upsertThreadInSession(baseSession, {
    id: targetThreadId,
    title: targetThread?.title || '通盘初稿与主对话',
    createdAt: targetThread?.createdAt ?? nowIso,
    updatedAt: nowIso,
    messages: nextThreadMessages,
    ...(targetThread?.rollingSummary ? { rollingSummary: targetThread.rollingSummary } : {}),
    ...(typeof targetThread?.summarizedMessageCount === 'number'
      ? { summarizedMessageCount: targetThread.summarizedMessageCount }
      : {}),
    ...(targetThread?.workingMemory ? { workingMemory: targetThread.workingMemory } : {}),
  });

  const finalDraft = await saveDraftAgentSessionOnly(input.userId, updatedDraft.id, nextSession);

  recordAiTrace({
    category: 'compose',
    event: 'compose.done',
    status: usedModel ? 'ok' : 'fallback',
    provider: input.modelMeta?.provider,
    model: input.modelMeta?.modelId,
    baseURL: input.modelMeta?.baseURL,
    durationMs: Date.now() - startedAt,
    summary: `通盘定制完成（选用 ${initialSelectedMaterials.length} 份素材，RAG 命中 ${ragHitsCount} 条）`,
    detail: {
      draftId: input.draftId,
      usedModel,
      selectedMaterialsCount: initialSelectedMaterials.length,
      ragHitsCount,
      scaleId: activeStrategy.id,
    },
  });

  return {
    draft: finalDraft,
    holisticPlan,
  };
}
