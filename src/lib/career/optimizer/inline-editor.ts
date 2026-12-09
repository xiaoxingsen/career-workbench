import crypto from 'node:crypto';
import type { LanguageModel } from 'ai';
import { getDraft, getJob, getMaster } from '../service';
import type {
  Fact,
  InlineEditActionDefinition,
  InlineEditSuggestionItem,
  QuotedResumeTarget,
} from '../types';
import { recordAiTrace } from './ai-trace-log';
import { readMaterialsDeepDetail } from './context';
import { buildLockedItemKey, resolveInlineEditAction } from './inline-edit-presets';
import { stripMetricPlaceholders } from './pm-rubric';
import { resolvePromptPackForDraftJob } from './prompts';
import { cleanBulletText, parseJsonObjectRobust, streamModelPromptWithTelemetry } from './stream-runner';
import type { CustomModelPricingOverride, HolisticTelemetrySnapshot } from './telemetry';

export interface RunInlineEditInput {
  userId: string;
  draftId: string;
  target: QuotedResumeTarget;
  actionId: string;
  customAction?: InlineEditActionDefinition;
  customInstruction?: string;
  promptPackId?: string;
  model?: LanguageModel;
  modelMeta?: { provider?: string; modelId?: string; baseURL?: string };
  customPricing?: Partial<CustomModelPricingOverride>;
  allowLocalFallback?: boolean;
  signal?: AbortSignal;
}

export interface RunInlineEditResult {
  items: InlineEditSuggestionItem[];
  actionLabel: string;
  usedEvidenceTitles: string[];
  telemetry?: HolisticTelemetrySnapshot;
}

function deterministicLocalInlinePolish(
  text: string,
  actionId: string,
): { after: string; diffSummary: string; riskFlags: string[] } {
  const clean = text.trim();
  const riskFlags: string[] = [];
  if (actionId === 'de_ai' || actionId === 'concise') {
    const deAied = clean
      .replace(/(?:深度|全面|高度|有效|显著|成功)?(?:赋能|助力|驱动|夯实|助推|协同推进)/g, '推进')
      .replace(/全链路闭环/g, '全流程管理')
      .replace(/形成有效抓手/g, '建立可执行规则')
      .trim();
    return {
      after: deAied || clean,
      diffSummary: '本地快速精简并消除套话，保留原句事实时态与数字',
      riskFlags,
    };
  }
  if (actionId === 'ownership') {
    const owned = clean.replace(/^(?:协助|配合|参与)/, '独立梳理并落地');
    if (owned !== clean) riskFlags.push('动词强化请确认个人职责边界');
    return {
      after: owned,
      diffSummary: '调整句首动作主语为更具体的个人交付动作',
      riskFlags,
    };
  }
  return {
    after: clean,
    diffSummary: '本地模式仅保持原句校验（配置模型后可做语义级精修）',
    riskFlags,
  };
}

/**
 * Lightweight 1-call inline micro-editor for "选中即改 · 逐条采用".
 * Bypasses full-vault RAG and ReAct loops: reads ONLY the selected text/group
 * plus its bound provenance materials and matching master facts.
 */
export async function runInlineResumeEdit(
  input: RunInlineEditInput,
): Promise<RunInlineEditResult> {
  const startedAt = Date.now();
  const draft = await getDraft(input.userId, input.draftId);
  if (!draft) throw Object.assign(new Error('定制草稿不存在'), { status: 404 });

  const [job, master, resolvedPackRes] = await Promise.all([
    getJob(input.userId, draft.jobId),
    getMaster(input.userId),
    resolvePromptPackForDraftJob(
      input.userId,
      { title: draft.jobTitle, company: draft.company },
      input.promptPackId ?? draft.overrides.agentSession?.promptPackId ?? 'auto',
    ),
  ]);
  const masterFacts = (master?.facts as Fact[] | undefined) ?? draft.facts;

  const targetBullets =
    Array.isArray(input.target.bullets) && input.target.bullets.length > 0
      ? input.target.bullets.map((b) => b.trim()).filter(Boolean)
      : input.target.text.trim()
        ? [input.target.text.trim()]
        : [];

  if (targetBullets.length === 0) {
    throw new Error('选中的内容为空，无法执行精修');
  }

  // Gather ONLY bound evidence for this specific target (zero vault-wide RAG search!)
  const plan = draft.overrides.holisticPlan;
  const groupShort = input.target.groupLabel.split(/[·｜|]/)[0]?.trim() || input.target.groupLabel;
  const matchedProvenance = (plan?.provenance ?? []).filter((p) => {
    if (input.target.anchorId && p.anchorId === input.target.anchorId) return true;
    return Boolean(groupShort && (p.heading.includes(groupShort) || groupShort.includes(p.heading)));
  });

  const boundMaterialIds = Array.from(
    new Set(
      matchedProvenance.flatMap((p) => p.materialRefs.map((ref) => ref.id)).filter(Boolean),
    ),
  ).slice(0, 3);

  const evidenceDetails =
    boundMaterialIds.length > 0
      ? await readMaterialsDeepDetail({
          userId: input.userId,
          materialIds: boundMaterialIds,
          queryText: `${targetBullets.join(' ')}\n${job?.title ?? draft.jobTitle}`,
          maxCharsPerItem: 1800,
        })
      : [];

  const relatedMasterFacts = masterFacts
    .filter(
      (f) =>
        (f.confirmed || f.provisional) &&
        !f.archived &&
        (f.group.includes(groupShort) ||
          (input.target.sectionType === 'summary' && f.section === '个人简介')),
    )
    .slice(0, 8)
    .map((f) => f.text);

  const action =
    input.customAction ?? resolveInlineEditAction(input.actionId);
  const actionLabel = action.label;
  const usedEvidenceTitles = [
    ...(relatedMasterFacts.length > 0 ? ['母稿对应事实'] : []),
    ...evidenceDetails.map((d) => d.title),
  ];

  // Offline / no-model deterministic fallback
  if (!input.model) {
    if (!input.allowLocalFallback) {
      throw Object.assign(new Error('请先在右上角「设置」中配置 AI 模型密钥'), { status: 400 });
    }
    const items: InlineEditSuggestionItem[] = targetBullets.map((before, idx) => {
      const local = deterministicLocalInlinePolish(before, action.id);
      const bulletIndex =
        typeof input.target.bulletIndex === 'number'
          ? input.target.bulletIndex + idx
          : input.target.bullets
            ? idx
            : undefined;
      return {
        id: `sug-${crypto.randomUUID().slice(0, 8)}`,
        lockKey:
          bulletIndex === undefined && input.target.lockKey
            ? input.target.lockKey
            : buildLockedItemKey({
                sectionType: input.target.sectionType,
                anchorId: input.target.anchorId,
                groupLabel: input.target.groupLabel,
                bulletIndex,
              }),
        sectionType: input.target.sectionType,
        sectionId: input.target.sectionId,
        groupLabel: input.target.groupLabel,
        ...(input.target.itemIndex !== undefined ? { itemIndex: input.target.itemIndex } : {}),
        ...(bulletIndex !== undefined ? { bulletIndex } : {}),
        before,
        after: local.after,
        diffSummary: local.diffSummary,
        evidenceUsed: usedEvidenceTitles,
        riskFlags: local.riskFlags,
      };
    });
    return { items, actionLabel, usedEvidenceTitles };
  }

  const prompt = [
    `你是一位资深简历精修专家，正在为「${job?.company ?? draft.company} · ${job?.title ?? draft.jobTitle}」候选人微调其指定句段。`,
    `【本次改写指令：${action.icon} ${action.label}】`,
    action.instruction,
    input.customInstruction?.trim() ? `【用户补充要求】${input.customInstruction.trim()}` : '',
    `【当前岗位 PM 文风：${resolvedPackRes.pack.name}】`,
    resolvedPackRes.pack.effectiveStages.rewrite.slice(0, 800),
    `【硬锚点与诚实度底线】`,
    `1. 绝对不要编造任何原句与已有证据中不存在的新数字、虚构百分比或虚假头衔；不输出 \`[建议核填...]\` 占位符。`,
    `2. 保留真实动作逻辑；若涉及工作/项目要点，优先使用清晰的「小标题：正文」格式。`,
    `3. 保持输入 items 数量（共 ${targetBullets.length} 条）与顺序一对一严格对应，不要合并或删减条数。`,
    '',
    `【目标所属模块】${input.target.sectionTitle} · ${input.target.groupLabel}`,
    `【目标岗位 JD 核心片段】${(job?.jd ?? '').slice(0, 450) || '无'}`,
    relatedMasterFacts.length > 0
      ? `【母稿原始对应事实（硬真实底线）】\n${relatedMasterFacts.map((t) => `- ${t}`).join('\n')}`
      : '',
    evidenceDetails.length > 0
      ? `【该段绑定的参考证据原文】\n${evidenceDetails
          .map((d) => `《${d.title}》：\n${d.fullExcerpt.slice(0, 1200)}`)
          .join('\n\n')}`
      : '',
    '',
    `【待精修原文（按 index 一对一改写）】`,
    JSON.stringify(targetBullets.map((text, index) => ({ index, text }))),
    '',
    `请严格只输出一个合法 JSON 对象：`,
    JSON.stringify({
      items: [
        {
          index: 0,
          after: '精修后的单条文本',
          diffSummary: '一句话说明改了什么（15字以内）',
          evidenceUsed: ['引用的证据名称'],
          riskFlags: ['若存在口径需核对可填，没有则留空数组'],
        },
      ],
    }),
  ]
    .filter(Boolean)
    .join('\n\n');

  const streamRes = await streamModelPromptWithTelemetry({
    model: input.model,
    prompt,
    modelMeta: input.modelMeta,
    customPricing: input.customPricing,
    signal: input.signal,
    startedAt,
    reasoningHint: `正在按「${action.label}」单轮精修选中条目…`,
    fallbackGeneratingMsg: '正在生成前后对照精修稿…',
    detectSectionHint: () => `正在生成「${action.label}」对比提案…`,
  });

  const parsed = parseJsonObjectRobust(streamRes.outputText);
  const rawItems = Array.isArray(parsed?.items) ? (parsed.items as Array<Record<string, unknown>>) : [];

  const items: InlineEditSuggestionItem[] = targetBullets.map((before, idx) => {
    const matched =
      rawItems.find((r) => Number(r?.index) === idx) ?? rawItems[idx] ?? null;
    const rawAfter =
      matched && typeof matched.after === 'string' && matched.after.trim()
        ? stripMetricPlaceholders(matched.after.trim())
        : before;
    const cleaned = cleanBulletText(rawAfter);
    const after = cleaned.text || before;
    const bulletIndex =
      typeof input.target.bulletIndex === 'number'
        ? input.target.bulletIndex + idx
        : input.target.bullets
          ? idx
          : undefined;
    const evidenceUsed =
      matched && Array.isArray(matched.evidenceUsed)
        ? matched.evidenceUsed.map(String).filter(Boolean)
        : usedEvidenceTitles;
    const riskFlags =
      matched && Array.isArray(matched.riskFlags)
        ? matched.riskFlags.map(String).filter(Boolean)
        : [];
    if (cleaned.strippedPlaceholders.length > 0) {
      riskFlags.push('已自动清理方括号占位符');
    }

    return {
      id: `sug-${crypto.randomUUID().slice(0, 8)}`,
      lockKey:
        bulletIndex === undefined && input.target.lockKey
          ? input.target.lockKey
          : buildLockedItemKey({
              sectionType: input.target.sectionType,
              anchorId: input.target.anchorId,
              groupLabel: input.target.groupLabel,
              bulletIndex,
            }),
      sectionType: input.target.sectionType,
      sectionId: input.target.sectionId,
      groupLabel: input.target.groupLabel,
      ...(input.target.itemIndex !== undefined ? { itemIndex: input.target.itemIndex } : {}),
      ...(bulletIndex !== undefined ? { bulletIndex } : {}),
      before,
      after,
      diffSummary:
        matched && typeof matched.diffSummary === 'string' && matched.diffSummary.trim()
          ? matched.diffSummary.trim()
          : `已按「${action.label}」精修`,
      evidenceUsed,
      riskFlags,
    };
  });

  recordAiTrace({
    category: 'llm',
    event: 'inline_edit.done',
    status: 'ok',
    provider: input.modelMeta?.provider,
    model: input.modelMeta?.modelId,
    baseURL: input.modelMeta?.baseURL,
    durationMs: Date.now() - startedAt,
    summary: `选中即改「${action.label}」完成（1 轮精修，${items.length} 条对比）`,
    detail: {
      draftId: input.draftId,
      actionId: action.id,
      itemsCount: items.length,
      usedEvidenceTitles,
    },
  });

  return {
    items,
    actionLabel,
    usedEvidenceTitles,
    telemetry: streamRes.telemetry,
  };
}
