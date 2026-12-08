import { generateText, streamText, type LanguageModel, type LanguageModelUsage } from 'ai';
import { extractNamedSkills } from '../growth';
import { conceptsOf } from '../lexicon';
import { listReferenceMaterials, type ReferenceMaterialView } from '../materials';
import { normalize } from '../text';
import {
  getDraft,
  getJob,
  getMaster,
  reviseDraft,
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
} from '../types';
import { loadSelectedMaterials } from './context';
import { findMetricPlaceholders, stripMetricPlaceholders } from './pm-rubric';
import { buildWritingGuardPrompt, resolveEffectivePromptPack } from './prompts';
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

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function cleanBulletText(raw: string): { text: string; strippedPlaceholders: string[] } {
  const trimmed = raw.trim();
  const placeholders = findMetricPlaceholders(trimmed);
  const cleaned = placeholders.length > 0 ? stripMetricPlaceholders(trimmed) : trimmed;
  return { text: cleaned, strippedPlaceholders: placeholders };
}

function scoreMaterialForJob(
  m: ReferenceMaterialView,
  jobText: string,
  jobConcepts: Set<string>,
  jobSkills: Set<string>,
): number {
  const hay = `${m.title} ${m.summary} ${m.category} ${m.domains.join(' ')} ${m.contentSnippet.slice(0, 600)}`;
  const hayNorm = normalize(hay);
  let score = Math.round(m.valueScore * 0.2);
  if (m.positioning === 'verified_work') score += 12;
  else if (m.positioning === 'portfolio_case') score += 6;

  const matConcepts = new Set(conceptsOf(hay));
  let conceptHits = 0;
  for (const c of jobConcepts) {
    if (matConcepts.has(c)) conceptHits += 1;
  }
  score += Math.min(28, conceptHits * 7);

  let skillHits = 0;
  for (const sk of jobSkills) {
    if (sk.length >= 2 && hayNorm.includes(sk)) skillHits += 1;
  }
  score += Math.min(20, skillHits * 5);

  const titleNorm = normalize(m.title);
  if (titleNorm && normalize(jobText).includes(titleNorm)) score += 10;
  if (m.status === 'shortlisted' || m.status === 'learning') score += 4;
  return Math.min(100, score);
}

async function selectCoreMaterials(input: {
  userId: string;
  jobTitle: string;
  jobJd: string;
  customInstruction?: string;
  explicitMaterialIds?: string[];
  workAnchors: WorkAnchor[];
  model?: LanguageModel;
}): Promise<{ materials: ContextMaterialItem[]; reasonMap: Map<string, string> }> {
  const reasonMap = new Map<string, string>();
  const queryText = [input.jobTitle, input.jobJd, input.customInstruction].filter(Boolean).join('\n');

  if (Array.isArray(input.explicitMaterialIds) && input.explicitMaterialIds.length > 0) {
    const cleanIds = Array.from(new Set(input.explicitMaterialIds.map((x) => x.trim()).filter(Boolean))).slice(0, 8);
    const loaded = await loadSelectedMaterials(input.userId, cleanIds, 8, { queryText });
    for (const m of loaded) {
      reasonMap.set(m.id, m.positioning === 'verified_work' ? '手动指定 · 亲历项目素材' : '手动指定 · 参考素材');
    }
    return { materials: loaded, reasonMap };
  }

  const poolRes = await listReferenceMaterials(input.userId, { limit: 200 });
  const activePool = poolRes.items.filter((m) => m.status !== 'archived');
  if (activePool.length === 0) {
    return { materials: [], reasonMap };
  }

  const jobConcepts = new Set(conceptsOf(queryText));
  const jobSkills = new Set(extractNamedSkills(queryText).map((s) => normalize(s)));
  const ranked = activePool
    .map((m) => ({
      material: m,
      score: scoreMaterialForJob(m, queryText, jobConcepts, jobSkills),
    }))
    .sort((a, b) => b.score - a.score || b.material.valueScore - a.material.valueScore);

  const shortlist = ranked.slice(0, 20).map((r) => r.material);
  // 极速确定性预选（<15ms）：优先亲历素材（verified_work）并搭配高相关行业/方案参考（domain_study），消除旧 Stage-1 LLM 20s 阻塞与超时风险
  const verifiedTop = shortlist.filter((m) => m.positioning === 'verified_work').slice(0, 5);
  const complementTop = shortlist
    .filter((m) => !verifiedTop.some((v) => v.id === m.id))
    .slice(0, Math.max(2, 7 - verifiedTop.length));
  const chosenIds = [...verifiedTop, ...complementTop]
    .slice(0, 8)
    .map((m) => m.id);

  const loaded = await loadSelectedMaterials(input.userId, chosenIds, 8, { queryText });
  for (const m of loaded) {
    if (!reasonMap.has(m.id)) {
      reasonMap.set(
        m.id,
        m.positioning === 'verified_work'
          ? '高相关亲历项目素材，用于深化工作与项目实绩'
          : '高相关专题/参考素材，用于校准行业术语与方案逻辑',
      );
    }
  }
  return { materials: loaded, reasonMap };
}

const STREAM_IDLE_TIMEOUT_MS = 90_000;
const STREAM_MAX_TOTAL_TIMEOUT_MS = 360_000;
const DELTA_THROTTLE_MS = 85;

function stripThinkBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function detectLiveSectionHint(outputText: string): string {
  const keys: Array<[string, string]> = [
    ['"metricsToVerify"', '正在整理待核对量化指标清单…'],
    ['"projects"', '正在跨素材融合高匹配项目经历…'],
    ['"workExperiences"', '正在锁定锚点并重写工作经历要点…'],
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

function asObj(val: unknown): Record<string, unknown> | null {
  if (!val) return null;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function extractRawReasoningDelta(rawObj: Record<string, unknown> | null): string {
  if (!rawObj) return '';
  const choices = Array.isArray(rawObj.choices) ? rawObj.choices : [];
  const first = asObj(choices[0]);
  const delta = asObj(first?.delta);
  if (!delta) return '';
  if (typeof delta.reasoning_content === 'string') return delta.reasoning_content;
  if (typeof delta.reasoning === 'string') return delta.reasoning;
  return '';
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
    input.existingSummary ||
    `围绕「${input.jobTitle}」核心职责，具备${jobConcepts.slice(0, 3).join('、') || '复杂业务拆解与产品落地'}实战经验，擅长从真实场景痛点出发推进方案设计、跨团队交付与可验证验收闭环。`;

  const skills =
    input.existingSkills.length > 0
      ? input.existingSkills
      : [
          `核心产品能力：${jobConcepts.slice(0, 4).join('、') || '需求拆解、PRD设计、状态机与规则边界、跨团队推进'}`,
          `工具与技术栈：${jobSkills.join('、') || '数据分析、原型设计、验收测试与评测集管理'}`,
        ];

  const workExperiences = input.workAnchors.map((anchor) => ({
    anchorId: anchor.headerId,
    bullets:
      anchor.oldBullets.length > 0
        ? anchor.oldBullets.slice(0, 5)
        : [
            `核心业务推进：负责${anchor.org}核心产品需求拆解、方案评审与跨团队交付上线，保障阶段里程碑稳定达成。`,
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
  if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
    throw Object.assign(new Error('稿件已被其他操作更新，请刷新后重试'), { status: 409 });
  }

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

  // Stage 1: Select Top 5~8 materials from A-library (fast deterministic selection)
  const { materials, reasonMap } = await selectCoreMaterials({
    userId: input.userId,
    jobTitle: job.title,
    jobJd: job.jd ?? '',
    customInstruction: input.customInstruction,
    explicitMaterialIds: input.materialIds,
    workAnchors,
  });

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
  let usedModel = false;
  let finalTelemetry: HolisticTelemetrySnapshot | undefined;
  let thinkingSummary: string | undefined;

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
    });
  } else {
    usedModel = true;
    const pack = await resolveEffectivePromptPack(input.userId);
    const guardPrompt = buildWritingGuardPrompt(pack.writingGuard, 'elevate');
    const materialsContext = materials.map((m, idx) => ({
      index: idx + 1,
      id: m.id,
      title: m.title,
      role: m.positioning === 'verified_work' ? '📘亲历项目素材' : '📙行业/方案参考',
      excerpt: m.contentSnippet.slice(0, 1200),
    }));
    const anchorsPayload = workAnchors.map((w) => ({
      anchorId: w.headerId,
      company: w.org,
      role: w.role,
      period: w.period,
      originalBullets: w.oldBullets,
    }));

    const currentDraftPreview = current.overrides.holisticPlan
      ? `当前已有草稿核心片段（如用户在下方给出了返工指令，请在此基础上修改）：\n${current.previewText.slice(0, 1800)}`
      : '';

    const prompt = [
      `你是一位资深求职简历主笔，正在为候选人面向「${job.company} · ${job.title}」一步撰写整份高匹配定制简历，并附带选材与写法诊断单。`,
      guardPrompt,
      '必须严格遵守以下边界与规则：',
      '1. 【硬锚点锁死】基本信息、教育背景、以及每段工作/实习经历的「公司名称、岗位头衔、在职时间」绝对锁死保留（不要修改或编造新公司名），你只需为每个传入的 anchorId 重写其名下工作要点（每段 3~5 条，使用「小标题：正文」结构）。',
      '2. 【项目经历跨素材大刀阔斧重塑】把下方选出的多份个人项目素材与原履历经历打通融合，围绕目标岗位 JD 综合提炼编排出 2~3 段最匹配的项目经历（header 必须为「项目名称｜担任角色｜YYYY.MM–YYYY.MM」或「项目名称｜担任角色｜近期专项」；每段 3~4 条按「场景痛点与需求定义 → 方案架构与规则边界 → 落地验证与量化结果」递进的要点）。严禁每份素材机械写 1 条要点！参考类素材（📙）只能借鉴架构思路与专业术语，不能把竞品公司当成候选人自己的工作单位。',
      '3. 【个人简介与专业技能】结合 JD 考察重点重写 2~3 句个人简介，并按 JD 优先级重组 3~4 行专业技能（每行格式为「技能类别：技能1、技能2…」）。',
      '4. 【量化数字策略（不留方括号占位符）】优先使用素材与原履历中的真实数字；若某处缺乏量化结果，请直接给出符合行业业务常识的合理参考数值写入正文（绝对不要输出 `[建议核填...]` 等方括号占位符），同时必须把所有由你补充/推算的参考数字登记在 `metricsToVerify` 数组里提醒用户核对！',
      '5. 【禁止冗余输出】绝对不要输出任何面试圆场话术、防追问提示或模拟面试问题。',
      '6. 只输出一个合法 JSON 对象，格式如下：',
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
      `目标岗位 JD：\n${(job.jd ?? '').slice(0, 2200)}`,
      input.customInstruction?.trim()
        ? `【用户本次一句话修改/返工指令（最高优先级执行）】\n${input.customInstruction.trim()}`
        : '',
      currentDraftPreview,
      `锁死的工作/实习经历锚点：\n${JSON.stringify(anchorsPayload)}`,
      `原简历简介：${existingSummary || '无'}\n原专业技能：${existingSkills.join('；') || '无'}\n原项目经历：${JSON.stringify(existingProjects.slice(0, 4))}`,
      `已选核心 A 库素材（共 ${materialsContext.length} 份）：\n${JSON.stringify(materialsContext)}`,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 18000);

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

    // Idle-watchdog abort controller: resets on every streamed token so slow-thinking reasoning models don't timeout at 75s
    const streamAbort = new AbortController();
    let abortReason: 'USER_ABORTED' | 'IDLE_TIMEOUT' | 'MAX_TIMEOUT' | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        abortReason = 'IDLE_TIMEOUT';
        streamAbort.abort(new Error('IDLE_TIMEOUT'));
      }, STREAM_IDLE_TIMEOUT_MS);
    };

    const onExternalAbort = () => {
      abortReason = 'USER_ABORTED';
      streamAbort.abort(new Error('USER_ABORTED'));
    };

    if (input.signal) {
      if (input.signal.aborted) {
        onExternalAbort();
      } else {
        input.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    resetIdleTimer();
    maxTimer = setTimeout(() => {
      abortReason = 'MAX_TIMEOUT';
      streamAbort.abort(new Error('MAX_TIMEOUT'));
    }, STREAM_MAX_TOTAL_TIMEOUT_MS);

    let reasoningText = '';
    let outputText = '';
    let finalUsage: Partial<LanguageModelUsage> | null = null;
    let latestRawUsage: unknown = undefined;
    let ttftMs: number | undefined = undefined;
    const llmStartedAt = Date.now();

    try {
      const streamRes =
        typeof streamText === 'function'
          ? streamText({
              model: input.model,
              prompt,
              includeRawChunks: true,
              abortSignal: streamAbort.signal,
            })
          : undefined;

      if (streamRes && streamRes.fullStream) {
        let sawNativeReasoning = false;
        let sawGeneratingStage = false;
        let sawReasoningStage = false;
        let inInlineThinkTag = false;
        let pendingReasoningDelta = '';
        let pendingTextDelta = '';
        let pendingPhase: 'reasoning' | 'generating' = 'generating';
        let lastDeltaEmitAt = 0;

        const flushDelta = (force = false) => {
          if (!pendingReasoningDelta && !pendingTextDelta) return;
          const now = Date.now();
          if (!force && now - lastDeltaEmitAt < DELTA_THROTTLE_MS) return;
          lastDeltaEmitAt = now;
          const liveTelemetry = buildTelemetrySnapshot({
            provider,
            modelId,
            baseURL,
            customPricing: input.customPricing,
            promptText: prompt,
            reasoningText,
            outputText,
            usage: finalUsage,
            rawUsage: latestRawUsage,
            durationMs: now - llmStartedAt,
            ttftMs,
          });
          emit({
            type: 'delta',
            phase: pendingReasoningDelta && !pendingTextDelta ? 'reasoning' : pendingPhase,
            ...(pendingReasoningDelta ? { reasoningDelta: pendingReasoningDelta } : {}),
            ...(pendingTextDelta ? { textDelta: pendingTextDelta } : {}),
            liveSectionHint:
              pendingReasoningDelta && !pendingTextDelta
                ? '正在深度思考岗位匹配策略与经历重组结构…'
                : detectLiveSectionHint(outputText),
            telemetry: liveTelemetry,
          });
          pendingReasoningDelta = '';
          pendingTextDelta = '';
        };

        const appendReasoning = (chunk: string) => {
          if (!chunk) return;
          if (ttftMs === undefined) ttftMs = Date.now() - llmStartedAt;
          if (!sawReasoningStage) {
            sawReasoningStage = true;
            emit({
              type: 'stage',
              stage: 'reasoning',
              message: '模型正在深度推理与构思定制简历策略…',
              elapsedMs: Date.now() - startedAt,
            });
          }
          reasoningText += chunk;
          pendingReasoningDelta += chunk;
          pendingPhase = 'reasoning';
          flushDelta(false);
        };

        const appendText = (chunk: string) => {
          if (!chunk) return;
          if (ttftMs === undefined) ttftMs = Date.now() - llmStartedAt;
          if (!sawGeneratingStage) {
            sawGeneratingStage = true;
            emit({
              type: 'stage',
              stage: 'generating',
              message: '正在流式主笔撰写整份定制简历…',
              elapsedMs: Date.now() - startedAt,
            });
          }
          outputText += chunk;
          pendingTextDelta += chunk;
          pendingPhase = 'generating';
          flushDelta(false);
        };

        for await (const part of streamRes.fullStream) {
          resetIdleTimer();
          if (part.type === 'reasoning-delta') {
            sawNativeReasoning = true;
            appendReasoning(part.text);
          } else if (part.type === 'raw') {
            const rawObj = asObj(part.rawValue);
            if (rawObj?.usage) {
              latestRawUsage = rawObj.usage;
            }
            if (!sawNativeReasoning) {
              const rawReasoning = extractRawReasoningDelta(rawObj);
              if (rawReasoning) {
                appendReasoning(rawReasoning);
              }
            }
          } else if (part.type === 'text-delta') {
            let chunk = part.text;
            // Handle models/relays that emit inline <think>...</think> tags inside text content
            if (!inInlineThinkTag && outputText.length === 0 && chunk.trimStart().startsWith('<think>')) {
              inInlineThinkTag = true;
              chunk = chunk.replace(/^\s*<think>/i, '');
            }
            if (inInlineThinkTag) {
              const closeIdx = chunk.indexOf('</think>');
              if (closeIdx >= 0) {
                const thinkPart = chunk.slice(0, closeIdx);
                const restPart = chunk.slice(closeIdx + '</think>'.length);
                appendReasoning(thinkPart);
                inInlineThinkTag = false;
                if (restPart) appendText(restPart);
              } else {
                appendReasoning(chunk);
              }
            } else {
              appendText(chunk);
            }
          } else if (part.type === 'finish-step') {
            if (part.usage) finalUsage = part.usage;
          } else if (part.type === 'finish') {
            if (part.totalUsage) finalUsage = part.totalUsage;
          } else if (part.type === 'error') {
            throw part.error instanceof Error ? part.error : new Error(String(part.error));
          }
        }

        flushDelta(true);
      } else {
        // Fallback for unit-test mocks that only stub generateText
        emit({
          type: 'stage',
          stage: 'generating',
          message: '正在调用 AI 主笔撰写整份定制简历…',
          elapsedMs: Date.now() - startedAt,
        });
        const aiRes = await generateText({
          model: input.model,
          prompt,
          abortSignal: streamAbort.signal,
        });
        outputText = aiRes.text;
        finalUsage = aiRes.usage;
      }
    } catch (err) {
      if (abortReason === 'USER_ABORTED' || input.signal?.aborted) {
        throw Object.assign(new Error('已手动停止本次 AI 定制生成'), {
          status: 499,
          code: 'ABORTED_BY_USER',
        });
      }
      if (
        abortReason === 'IDLE_TIMEOUT' ||
        abortReason === 'MAX_TIMEOUT' ||
        (err instanceof Error &&
          (err.name === 'TimeoutError' || /aborted due to timeout|timed out/i.test(err.message)))
      ) {
        throw Object.assign(
          new Error(
            'AI 流式响应长时间无新输出，已自动保护中止。建议检查网络、切换更稳定的 API 中转站，或缩短自定义指令后重试。',
          ),
          { status: 504 },
        );
      }
      throw err;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      if (maxTimer) clearTimeout(maxTimer);
      input.signal?.removeEventListener('abort', onExternalAbort);
    }

    finalTelemetry = buildTelemetrySnapshot({
      provider,
      modelId,
      baseURL,
      customPricing: input.customPricing,
      promptText: prompt,
      reasoningText,
      outputText,
      usage: finalUsage,
      rawUsage: latestRawUsage,
      durationMs: Date.now() - llmStartedAt,
      ttftMs,
    });
    thinkingSummary = reasoningText.trim() ? reasoningText.trim().slice(0, 4000) : undefined;

    const parsed = parseJsonObject(stripThinkBlocks(outputText));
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

  // Assemble Overrides cleanly (keep identity, education, and work/internship headers locked)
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
      f.section === '个人简介' ||
      f.section === '专业技能' ||
      f.section === '项目经历' ||
      f.section === '科研经历' ||
      ((f.section === '工作经历' || f.section === '实习经历') && f.kind === 'bullet')
    ) {
      removed.push(f.id);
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

  const holisticPlan: HolisticPlanSnapshot = {
    generatedAt: new Date().toISOString(),
    usedModel,
    strategySummary: composed.strategySummary,
    selectedMaterials,
    metricsToVerify: composed.metricsToVerify,
    ...(input.customInstruction?.trim() ? { customInstruction: input.customInstruction.trim() } : {}),
    ...(finalTelemetry ? { telemetry: finalTelemetry } : {}),
    ...(thinkingSummary ? { thinkingSummary } : {}),
  };

  const nextOverrides: Overrides = {
    pinned,
    removed,
    added,
    holisticPlan,
    initialContext: current.overrides.initialContext,
    stretchLedger: [],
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

  return {
    draft: updatedDraft,
    holisticPlan,
  };
}
