import { ALL_TEMPLATES } from '../templates';
import type {
  AgentDetectedIntent,
  AgentExecutionTier,
  AgentImageAttachment,
  AgentSkillDefinition,
  QuotedResumeTarget,
  SynthesisStrategyDefinition,
} from '../types';
import { recommendPromptPackKeyForJob } from './pm-rubric';
import { findPromptPackByQuery } from './prompts';
import type { PromptPackView } from './types';

export type DeterministicFastAction =
  | {
      kind: 'settings_update';
      templateId?: string;
      templateLabel?: string;
      scaleId?: string;
      scaleName?: string;
      promptPackId?: string; // 'auto' or pack.key
      promptPackLabel?: string;
      clearPinnedMaterials?: boolean;
    }
  | {
      kind: 'help_comparison';
      topic: 'scales' | 'pm_styles' | 'current_settings';
      markdown: string;
    };

export interface AgentRouteDecision {
  tier: AgentExecutionTier;
  maxSteps: number;
  skipVaultRag: boolean;
  streamPlainMarkdown: boolean;
  deterministicAction?: DeterministicFastAction;
  reason: string;
}

const HELP_SCALES_REGEX =
  /(?:稳健写实|进取嫁接|深度重构|三种?尺度|拼接尺度|风格尺度).{0,24}(?:区别|差异|怎么选|不同|什么意思|对比|优缺点|区别在哪)/;
const HELP_PM_STYLES_REGEX =
  /(?:(?:6|六)套|PM|文风|提示词包|写作风格).{0,24}(?:区别|差异|怎么选|适合什么|说明|对比|有哪些)/i;
const HELP_CURRENT_SETTINGS_REGEX =
  /^(?:当前|现在)?(?:工作台)?(?:配置|设置|参数|尺度|文风|模板|锁材)(?:是什么|怎样|如何|情况)[？?。\s]*$/;

const VAULT_LOOKUP_HINT_REGEX =
  /(?:库里|资料库|个人资料|还有什么|有没有其他|搜一下|查一下|找找|检索|其他项目|其他素材|更多案例|更多资料)/;

const SETTINGS_RESELECT_REGEX =
  /(?:重选|重新挑|换一批|换个组|再找.{0,12}素材|加入必用|设为必用|移出)/;

function detectScaleHelpMarkdown(
  strategies: SynthesisStrategyDefinition[],
  activeScaleId: string,
): string {
  const lines = [
    '当前工作台提供以下拼接尺度预设（无需调用大模型，切换后仅在重排或重构时影响改写范围）：',
    '',
    '| 尺度 | 定位 | 对工作经历 & 项目经历的处理方式 |',
    '| --- | --- | --- |',
  ];
  for (const st of strategies) {
    const tag = st.id === activeScaleId ? ' **（当前）**' : '';
    lines.push(
      `| **${st.name.replace('（推荐）', '')}**${tag} | ${st.shortLabel} | ${st.description} |`,
    );
  }
  lines.push(
    '',
    '💡 小技巧：如果只想微调某一句，直接点击右侧要点旁的「✨ 选中即改」，会按 `1 轮` 轻量路径改完并让你逐条采用，不用整份重排。',
  );
  return lines.join('\n');
}

function detectPmStylesHelpMarkdown(
  packs: PromptPackView[],
  activePackId: string,
  jobTitle?: string,
  jd?: string,
): string {
  const rec = recommendPromptPackKeyForJob({ title: jobTitle, jd });
  const lines = [
    `当前可用 **${packs.length} 套 PM 写作风格**（针对当前岗位「${jobTitle || '目标岗位'}」推荐：**${rec.reason}**）：`,
    '',
    '| 文风预设 | 风格侧重 |',
    '| --- | --- |',
  ];
  for (const p of packs) {
    const activeBadge =
      p.key === activePackId || (activePackId === 'auto' && p.key === rec.packKey)
        ? ' **（生效中）**'
        : '';
    lines.push(`| **${p.name.replace(/^PM｜/, '')}**${activeBadge} | ${p.description || '-'} |`);
  }
  lines.push('', '可以直接点左上角 **PM 文风** 下拉框秒切，或发送「把文风换成……」即时切换。');
  return lines.join('\n');
}

function matchTemplateDeterministic(text: string): (typeof ALL_TEMPLATES)[number] | undefined {
  if (!/(?:模板|版式|样式|排版)/.test(text)) return undefined;
  const sorted = ALL_TEMPLATES.slice().sort((a, b) => b.label.length - a.label.length);
  const byLabel = sorted.find((t) => text.includes(t.label));
  if (byLabel) return byLabel;
  const lower = text.toLowerCase();
  const sortedById = ALL_TEMPLATES.slice().sort((a, b) => b.id.length - a.id.length);
  const byId = sortedById.find((t) => new RegExp(`\\b${t.id}\\b`, 'i').test(lower));
  if (byId) return byId;
  if (/极简/.test(text)) return ALL_TEMPLATES.find((t) => t.id === 'minimal');
  if (/紧凑/.test(text)) return ALL_TEMPLATES.find((t) => t.id === 'compact');
  if (/双栏/.test(text)) return ALL_TEMPLATES.find((t) => t.id === 'two-column');
  if (/现代/.test(text)) return ALL_TEMPLATES.find((t) => t.id === 'modern');
  if (/经典/.test(text)) return ALL_TEMPLATES.find((t) => t.id === 'classic');
  if (/ats/i.test(text)) return ALL_TEMPLATES.find((t) => t.id === 'ats');
  return undefined;
}

function matchScaleDeterministic(
  text: string,
  strategies: SynthesisStrategyDefinition[],
): SynthesisStrategyDefinition | undefined {
  for (const st of strategies) {
    const cleanName = st.name.replace('（推荐）', '').trim();
    if (
      text.includes(cleanName) ||
      (st.shortLabel && text.includes(st.shortLabel)) ||
      text.toLowerCase().includes(st.id.toLowerCase())
    ) {
      return st;
    }
  }
  return undefined;
}

/**
 * Classifies each Agent turn into 4 adaptive execution tiers so trivial tweaks & Q&A
 * never pay a 4-step serial ReAct latency tax.
 */
export function routeAgentExecution(input: {
  userMessage: string;
  detectedIntent: AgentDetectedIntent;
  activeSkill?: AgentSkillDefinition;
  attachments?: AgentImageAttachment[];
  quotedTarget?: QuotedResumeTarget;
  allStrategies: SynthesisStrategyDefinition[];
  allPromptPacks: PromptPackView[];
  activeScaleId: string;
  activePromptPackId: string;
  pinnedMaterialIds: string[];
  currentTemplateId: string;
  jobTitle?: string;
  jobJd?: string;
}): AgentRouteDecision {
  const clean = input.userMessage.trim();
  const hasImages = (input.attachments?.length ?? 0) > 0;

  // Multimodal image turns need reasoning + possibly patch/lookup
  if (hasImages) {
    return {
      tier: 'tier3_full_react',
      maxSteps: 3,
      skipVaultRag: false,
      streamPlainMarkdown: false,
      reason: '包含图片多模态输入，进入完整分析链路',
    };
  }

  // Quoted side-pane micro-edit: always fast Tier-1, 0 full-vault RAG overhead
  if (input.quotedTarget) {
    return {
      tier: 'tier1_direct_stream',
      maxSteps: 1,
      skipVaultRag: true,
      streamPlainMarkdown: false,
      reason: '侧栏引用单条微调：直读引用目标与绑定证据，1 轮完成',
    };
  }

  // Tier 0A: Instant comparison / help Q&A (0 LLM calls)
  if (input.detectedIntent.policy === 'never_mutate' && !input.activeSkill) {
    if (HELP_SCALES_REGEX.test(clean)) {
      return {
        tier: 'tier0_deterministic',
        maxSteps: 0,
        skipVaultRag: true,
        streamPlainMarkdown: false,
        deterministicAction: {
          kind: 'help_comparison',
          topic: 'scales',
          markdown: detectScaleHelpMarkdown(input.allStrategies, input.activeScaleId),
        },
        reason: '尺度对比说明：本地预设直接秒答（0 次模型调用）',
      };
    }
    if (HELP_PM_STYLES_REGEX.test(clean)) {
      return {
        tier: 'tier0_deterministic',
        maxSteps: 0,
        skipVaultRag: true,
        streamPlainMarkdown: false,
        deterministicAction: {
          kind: 'help_comparison',
          topic: 'pm_styles',
          markdown: detectPmStylesHelpMarkdown(
            input.allPromptPacks,
            input.activePromptPackId,
            input.jobTitle,
            input.jobJd,
          ),
        },
        reason: 'PM 文风对比说明：本地预设直接秒答（0 次模型调用）',
      };
    }
    if (HELP_CURRENT_SETTINGS_REGEX.test(clean)) {
      const tpl = ALL_TEMPLATES.find((t) => t.id === input.currentTemplateId);
      const scale = input.allStrategies.find((s) => s.id === input.activeScaleId);
      const pack = input.allPromptPacks.find((p) => p.key === input.activePromptPackId);
      const rec = recommendPromptPackKeyForJob({ title: input.jobTitle, jd: input.jobJd });
      return {
        tier: 'tier0_deterministic',
        maxSteps: 0,
        skipVaultRag: true,
        streamPlainMarkdown: false,
        deterministicAction: {
          kind: 'help_comparison',
          topic: 'current_settings',
          markdown: [
            '当前岗位工作台生效设置：',
            `- **拼接尺度**：${scale?.name ?? input.activeScaleId}`,
            `- **PM 文风**：${input.activePromptPackId === 'auto' ? `自动按JD（${rec.reason}）` : (pack?.name ?? input.activePromptPackId)}`,
            `- **简历模板**：${tpl ? `${tpl.label}（${tpl.id}）` : input.currentTemplateId}`,
            `- **必用锁材**：${input.pinnedMaterialIds.length > 0 ? `${input.pinnedMaterialIds.length} 篇已锁定` : '0 篇（全库自由匹配）'}`,
          ].join('\n'),
        },
        reason: '工作台当前参数查询：本地直接秒答（0 次模型调用）',
      };
    }
  }

  // Tier 0B: Pure deterministic setting change (template / scale / PM style / clear pins)
  if (
    input.detectedIntent.category === 'settings_adjust' &&
    !input.activeSkill &&
    !SETTINGS_RESELECT_REGEX.test(clean)
  ) {
    const matchedTpl = matchTemplateDeterministic(clean);
    const matchedScale = /(?:尺度|风格|策略|写实|嫁接|重构)/.test(clean)
      ? matchScaleDeterministic(clean, input.allStrategies)
      : undefined;

    let matchedPackId: string | undefined;
    let matchedPackLabel: string | undefined;
    if (/(?:文风|提示词包|风格)/.test(clean) || /评测闭环|痛点|xyz|资深|场站转产品|自动按jd|自动匹配/i.test(clean)) {
      if (/(?:自动按jd|自动匹配|默认自动)/i.test(clean)) {
        matchedPackId = 'auto';
        const rec = recommendPromptPackKeyForJob({ title: input.jobTitle, jd: input.jobJd });
        const recPack = input.allPromptPacks.find((p) => p.key === rec.packKey);
        matchedPackLabel = `自动按JD(${recPack?.name ?? rec.packKey})`;
      } else {
        const foundPack = findPromptPackByQuery(input.allPromptPacks, clean);
        if (foundPack) {
          matchedPackId = foundPack.key;
          matchedPackLabel = foundPack.name;
        }
      }
    }

    const clearPinned = /(?:取消|解除|解锁|清空|去掉)[^，。；\n]{0,12}(?:锁定|钉住|必用|锁材)/.test(clean);

    if (matchedTpl || matchedScale || matchedPackId || clearPinned) {
      return {
        tier: 'tier0_deterministic',
        maxSteps: 0,
        skipVaultRag: true,
        streamPlainMarkdown: false,
        deterministicAction: {
          kind: 'settings_update',
          ...(matchedTpl ? { templateId: matchedTpl.id, templateLabel: matchedTpl.label } : {}),
          ...(matchedScale ? { scaleId: matchedScale.id, scaleName: matchedScale.name.replace('（推荐）', '') } : {}),
          ...(matchedPackId ? { promptPackId: matchedPackId, promptPackLabel: matchedPackLabel } : {}),
          ...(clearPinned ? { clearPinnedMaterials: true } : {}),
        },
        reason: '纯设置切换指令：本地原子更新并秒回（0 次模型调用）',
      };
    }
  }

  // Tier 1: Direct plain-Markdown stream Q&A (skip vault RAG unless user explicitly asks to search vault)
  if (
    input.detectedIntent.category === 'qa_provenance' &&
    input.detectedIntent.policy === 'never_mutate' &&
    !input.activeSkill &&
    !VAULT_LOOKUP_HINT_REGEX.test(clean)
  ) {
    return {
      tier: 'tier1_direct_stream',
      maxSteps: 1,
      skipVaultRag: true,
      streamPlainMarkdown: true,
      reason: '纯溯源/防追问解答：直连 1 轮流式纯 Markdown 输出（首字即正文）',
    };
  }

  // Tier 3: Heavy cross-vault synthesis / full recompose / reselect
  if (
    input.detectedIntent.category === 'full_recompose' ||
    input.activeSkill?.id === 'tailor-resume' ||
    SETTINGS_RESELECT_REGEX.test(clean)
  ) {
    return {
      tier: 'tier3_full_react',
      maxSteps: 4,
      skipVaultRag: false,
      streamPlainMarkdown: false,
      reason: '深度重构/全库重选：启用完整多轮 ReAct + RAG v2 精排',
    };
  }

  // Tier 2: Bounded 2-step Agent (targeted section edit, ATS audit, humanizer, library search, etc.)
  return {
    tier: 'tier2_bounded_agent',
    maxSteps: 2,
    skipVaultRag: false,
    streamPlainMarkdown: false,
    reason: '局部精准修改 / 专项技能 / 资料检阅：上限 2 轮快速收敛',
  };
}
