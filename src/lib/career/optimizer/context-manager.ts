import type { ResumeSection } from '../render';
import type {
  AgentDetectedIntent,
  AgentScopeKey,
  HolisticSelectedMaterialItem,
  RagChunkHit,
  ResumeAgentMessage,
  SectionProvenanceItem,
} from '../types';

/**
 * Deterministically extracts persistent user preferences/constraints from conversation turns
 * (e.g., 1-page constraint, forbidden topics, emphasized experiences) as working memory.
 */
export function extractWorkingMemoryConstraints(
  messages: ResumeAgentMessage[],
  prevMemory: string[] = [],
): string[] {
  const memory = new Set<string>(prevMemory.filter(Boolean));
  const userMsgs = messages.filter((m) => m.role === 'user').slice(-10);

  for (const msg of userMsgs) {
    const text = msg.content.trim();
    if (!text) continue;
    if (/一页|1页|压到一页|精简篇幅|不要超过1页/.test(text)) {
      memory.add('篇幅约束：尽量控制在 1 页以内，突出核心指标与高匹配段落。');
    }
    if (/不要.*人工智能味|去\s*AI\s*味|别太书面|说人话|实干|接地气/.test(text)) {
      memory.add('文风约束：去 AI 味、用具体动作和业务对象替代空泛修饰词。');
    }
    const excludeMatch = /(?:不要写|别写|去掉|删掉|别提|弱化)([^，。！？\n]{2,18})/.exec(text);
    if (excludeMatch?.[1]) {
      memory.add(`排斥项：避免或弱化「${excludeMatch[1].trim()}」。`);
    }
    const focusMatch = /(?:重点突出|多突出|侧重强调|核心放大)([^，。！？\n]{2,20})/.exec(text);
    if (focusMatch?.[1]) {
      memory.add(`重点放大：优先突出「${focusMatch[1].trim()}」。`);
    }
  }

  return Array.from(memory).slice(-8);
}

/**
 * Compacts older turns beyond the latest 6 messages into a concise `rollingSummary`
 * so multi-turn chats never blow up context window budgets or forget earlier edits.
 */
export function compactConversationHistory(
  messages: ResumeAgentMessage[],
  prevSummary = '',
  prevSummarizedCount = 0,
): {
  recentMessagesText: string;
  rollingSummary: string;
  summarizedMessageCount: number;
} {
  const KEEP_RECENT = 6;
  if (messages.length <= KEEP_RECENT) {
    return {
      recentMessagesText: messages
        .map((m) => `${m.role === 'user' ? '用户' : 'Agent'}：${m.content.slice(0, 600)}`)
        .join('\n'),
      rollingSummary: prevSummary,
      summarizedMessageCount: Math.min(prevSummarizedCount, 0),
    };
  }

  const cutoff = messages.length - KEEP_RECENT;
  const newlyAged = messages.slice(Math.max(0, prevSummarizedCount), cutoff);
  const recent = messages.slice(cutoff);

  const summaryLines = prevSummary
    ? prevSummary
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  for (const m of newlyAged) {
    if (m.role === 'user') {
      summaryLines.push(`- 用户曾提出：${m.content.replace(/\s+/g, ' ').slice(0, 80)}`);
    } else if (m.mutatedResume) {
      summaryLines.push(
        `- Agent 已改稿（${(m.changedScopes ?? ['简历']).join('、')}）：${m.content.replace(/\s+/g, ' ').slice(0, 90)}`,
      );
    }
  }

  const compacted = summaryLines.slice(-10).join('\n').slice(0, 950);
  const recentMessagesText = recent
    .map((m) => `${m.role === 'user' ? '用户' : 'Agent'}：${m.content.slice(0, 600)}`)
    .join('\n');

  return {
    recentMessagesText,
    rollingSummary: compacted,
    summarizedMessageCount: cutoff,
  };
}

/**
 * Builds a scoped view of the live right-hand resume sections:
 * - For narrow targeted edits (`projects[1]`), emits full details for the target scope and compact
 *   locked summaries for untouched sections to cut tokens and prevent collateral edits.
 * - For Q&A / broad edits, emits full structured details.
 */
export function buildScopedResumeContext(
  sections: ResumeSection[],
  intent: AgentDetectedIntent,
): Record<string, unknown> {
  const scopeSet = new Set<AgentScopeKey>(intent.targetScopes ?? []);
  const narrowScope =
    intent.policy === 'direct_mutate' &&
    scopeSet.size > 0 &&
    intent.category === 'targeted_edit';

  const infoSec = sections.find((s) => s.type === 'personal_info');
  const eduSec = sections.find((s) => s.type === 'education');
  const summarySec = sections.find((s) => s.type === 'summary');
  const skillsSec = sections.find((s) => s.type === 'skills');
  const workSecs = sections.filter((s) => s.type === 'work_experience');
  const projectSec = sections.find((s) => s.type === 'projects');

  const summaryText = String((summarySec?.content as Record<string, unknown> | undefined)?.text ?? '');
  const skillsList = Array.isArray((skillsSec?.content as Record<string, unknown> | undefined)?.categories)
    ? ((skillsSec?.content as Record<string, unknown>).categories as Array<Record<string, unknown>>).map((c) => {
        const list = Array.isArray(c.skills) ? c.skills : Array.isArray(c.items) ? c.items : [];
        return `${String(c.name ?? '核心技能')}：${list.map(String).join('、')}`;
      })
    : [];

  const workItems: Array<Record<string, unknown>> = [];
  for (const wSec of workSecs) {
    const items = Array.isArray((wSec.content as Record<string, unknown>)?.items)
      ? ((wSec.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
      : [];
    for (const item of items) {
      const idx = workItems.length;
      const includeBullets =
        !narrowScope ||
        (scopeSet.has('work') && (intent.targetIndex === undefined || intent.targetIndex === idx));
      workItems.push({
        globalIndex: idx,
        sectionTitle: wSec.title || '工作经历',
        anchorId: String(item.id ?? ''),
        company: String(item.company ?? ''),
        position: String(item.position ?? ''),
        startDate: String(item.startDate ?? ''),
        endDate: item.current ? '至今' : String(item.endDate ?? ''),
        ...(includeBullets
          ? { highlights: Array.isArray(item.highlights) ? item.highlights.map(String) : [] }
          : { status: '本轮无需修改，保持原文锁死', bulletCount: Array.isArray(item.highlights) ? item.highlights.length : 0 }),
      });
    }
  }

  const projectItemsRaw = Array.isArray((projectSec?.content as Record<string, unknown> | undefined)?.items)
    ? ((projectSec?.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];
  const projects = projectItemsRaw.map((item, idx) => {
    const includeBullets =
      !narrowScope ||
      (scopeSet.has('projects') && (intent.targetIndex === undefined || intent.targetIndex === idx));
    return {
      index: idx,
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      role: String(item.description ?? ''),
      startDate: String(item.startDate ?? ''),
      endDate: String(item.endDate ?? ''),
      ...(includeBullets
        ? { highlights: Array.isArray(item.highlights) ? item.highlights.map(String) : [] }
        : { status: '本轮无需修改，保持原文保留', bulletCount: Array.isArray(item.highlights) ? item.highlights.length : 0 }),
    };
  });

  const eduItems = Array.isArray((eduSec?.content as Record<string, unknown> | undefined)?.items)
    ? ((eduSec?.content as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];

  return {
    lockedPersonalInfo: {
      fullName: String((infoSec?.content as Record<string, unknown> | undefined)?.fullName ?? ''),
      jobTitle: String((infoSec?.content as Record<string, unknown> | undefined)?.jobTitle ?? ''),
    },
    lockedEducation: eduItems.map((e) => ({
      institution: String(e.institution ?? ''),
      degree: String(e.degree ?? ''),
      field: String(e.field ?? ''),
      startDate: String(e.startDate ?? ''),
      endDate: String(e.endDate ?? ''),
    })),
    summary: !narrowScope || scopeSet.has('summary') ? summaryText : '（本轮未指定修改个人简介，保持保留）',
    skills: !narrowScope || scopeSet.has('skills') ? skillsList : [`共 ${skillsList.length} 类技能（本轮未指定修改，保持保留）`],
    workExperiences: workItems,
    projects,
  };
}

/**
 * Assembles the 4-layer token-budgeted context block for Resume Agent turns:
 * Layer 1: Working Memory & Hard Constraints
 * Layer 2: Scoped Live Resume & Provenance Ledger
 * Layer 3: Top-K RAG Semantic Chunks from Personal Vault (`career_rag_chunks`)
 * Layer 4: Rolling Summary + Recent Conversation Turns
 */
export function assembleManagedAgentContext(input: {
  sections: ResumeSection[];
  intent: AgentDetectedIntent;
  provenance: SectionProvenanceItem[];
  selectedMaterials: HolisticSelectedMaterialItem[];
  ragHits: RagChunkHit[];
  messages: ResumeAgentMessage[];
  prevRollingSummary?: string;
  prevSummarizedCount?: number;
  prevWorkingMemory?: string[];
  toolObservations?: string[];
}): {
  formattedContext: string;
  updatedRollingSummary: string;
  updatedSummarizedCount: number;
  updatedWorkingMemory: string[];
} {
  const updatedWorkingMemory = extractWorkingMemoryConstraints(input.messages, input.prevWorkingMemory ?? []);
  const { recentMessagesText, rollingSummary, summarizedMessageCount } = compactConversationHistory(
    input.messages,
    input.prevRollingSummary ?? '',
    input.prevSummarizedCount ?? 0,
  );
  const scopedResume = buildScopedResumeContext(input.sections, input.intent);

  const ragContextPayload = input.ragHits.slice(0, 10).map((h) => ({
    sourceType: h.sourceType,
    sourceId: h.sourceId,
    title: h.sourceTitle,
    positioning: h.positioning,
    headingPath: h.headingPath,
    score: h.score,
    content: h.content.slice(0, 560),
  }));

  const parts = [
    updatedWorkingMemory.length > 0
      ? `【第 1 层 · 常驻工作记忆与用户约束】\n${updatedWorkingMemory.map((w) => `- ${w}`).join('\n')}`
      : '',
    rollingSummary ? `【第 4 层（早期对话压缩摘要）】\n${rollingSummary}` : '',
    recentMessagesText ? `【第 4 层（近期对话原文）】\n${recentMessagesText}` : '',
    `【第 2 层 · 右侧当前实时简历（含手工修改内容，作用域已精准聚焦）】\n${JSON.stringify(scopedResume)}`,
    `【当前段落出处与拼接依据】\n${JSON.stringify(input.provenance.slice(0, 8))}`,
    `【本版关联资料清单】\n${JSON.stringify(input.selectedMaterials.slice(0, 8))}`,
    `【第 3 层 · 个人资料库 RAG 召回的高相关语义切片（共 ${ragContextPayload.length} 段）】\n${JSON.stringify(ragContextPayload)}`,
    input.toolObservations && input.toolObservations.length > 0
      ? `【本轮工具补充深读结果】\n${input.toolObservations.join('\n\n')}`
      : '',
  ].filter(Boolean);

  return {
    formattedContext: parts.join('\n\n').slice(0, 26000),
    updatedRollingSummary: rollingSummary,
    updatedSummarizedCount: summarizedMessageCount,
    updatedWorkingMemory,
  };
}
