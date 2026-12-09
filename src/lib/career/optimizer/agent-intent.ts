import type {
  AgentDetectedIntent,
  AgentScopeKey,
  AgentSkillDefinition,
  ResumeAgentChatMode,
  ResumeAgentMessage,
} from '../types';
import { matchSkillForInput } from './agent-skills';

function parseOrdinalIndex(text: string): number | undefined {
  const cnDigits: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
  };
  const match = /第\s*([1-6一二两三四五六])\s*(?:段|个|条|篇)?\s*(?:工作|实习|公司|项目)?/.exec(text);
  if (!match?.[1]) return undefined;
  const token = match[1];
  const n = cnDigits[token] ?? Number(token);
  return Number.isFinite(n) && n >= 1 ? n - 1 : undefined;
}

function extractTargetScopes(text: string): AgentScopeKey[] {
  const withoutKeepClauses = text.replace(
    /(?:保留|不动|别改|别动|不要改|不要动|无需修改|其余保持)[^，。；\n]*/g,
    '',
  );
  const scopes = new Set<AgentScopeKey>();
  if (/个人简介|自我评价|简介|summary/.test(withoutKeepClauses)) scopes.add('summary');
  if (/专业技能|技能栏|技术栈|skills/.test(withoutKeepClauses)) scopes.add('skills');
  if (/工作经历|实习经历|在职|这段公司|某家公司|公司要点/.test(withoutKeepClauses)) scopes.add('work');
  if (/项目经历|项目经验|第[1-6一二两三四五六]?(?:段|个)?项目|新项目|现有项目/.test(withoutKeepClauses)) {
    scopes.add('projects');
  }
  return Array.from(scopes);
}

const CONFIRM_SHORT_REGEX =
  /^(?:改吧|好|好的|可以|行|没问题|按这个改|按这个来|按此方案|就这么改|就这样改|执行|确认修改|确认|应用吧|帮我改了吧)[！!。.~～\s]*$/;

const IMPERATIVE_EDIT_REGEX =
  /(?:把.{0,24}(?:改|换成|替换|调|缩|合并|重写|润色|重拼|重构|删|加)|重构|深度重构|重排|彻底重写|全盘重写|重新排布|推倒重写|重写|重拼|重新润色|重新生成|改写|改一下|改成|换成|替换为|新增一段|加一段|添加一条|删掉|删除|去掉|压缩到|精简一下|去\s*AI\s*味|去ai味|补充到|融入到|嫁接到|帮我改|直接改)/;

const STRICT_QA_REGEX =
  /(?:用了哪些|哪几篇|用了什么|怎么拼|为什么|理由|依据|出处|来源|参考了|基于哪|还有什么资料|库里还有|有没有.{0,12}(?:资料|素材|案例)|还缺什么|缺口|差距|短板|匹配度|胜算|面试怎么回答|怎么圆|被问到|防追问|哪几段)/;

const SETTINGS_ADJUST_REGEX =
  /(?:(?:切换|换成|调成|调整|改为|改用|设为).{0,18}(?:稳健写实|进取嫁接|深度重构|尺度|风格|文风|提示词包|策略|模板|评测闭环|痛点抽象|xyz|资深视角|场站转产品|自动匹配|按jd)|(?:把|将)?(?:拼接|定制|写作)?(?:尺度|风格|文风|提示词包|策略|模板)(?:切换|换成|调成|调整|改为|改用|设为)[^，。；\n]{1,24}|(?:重|重新|再)(?:选|挑|找)[^，。；\n]{0,24}(?:素材|资料)|换(?:一批|个|组)?[^，。；\n]{0,16}(?:素材|资料)|(?:取消|解除|解锁|清空|去掉)[^，。；\n]{0,18}(?:锁定|钉住|必用|锁材)|不要用[^，。；\n]{0,16}(?:素材|资料|锁材)|把.{0,20}(?:加入|设为|取消).{0,8}(?:必用|锁材|素材)|换个.{0,10}模板)/i;

const SETTINGS_ADJUST_STRIP_REGEX =
  /(?:(?:把|将)?(?:拼接|定制|写作)?(?:尺度|风格|文风|提示词包|策略|模板)(?:切换|换成|调成|调整|改为|改用|设为)[^，。；\n]{1,24}|(?:切换|换成|调成|调整|改为|改用|设为).{0,18}(?:稳健写实|进取嫁接|深度重构|尺度|风格|文风|提示词包|策略|模板|评测闭环|痛点抽象|xyz|资深视角|场站转产品|自动匹配|按jd)|(?:重|重新|再)(?:选|挑|找)[^，。；\n]{0,24}(?:素材|资料)|换(?:一批|个|组)?[^，。；\n]{0,16}(?:素材|资料)|(?:取消|解除|解锁|清空|去掉)[^，。；\n]{0,18}(?:锁定|钉住|必用|锁材)(?:的?(?:素材|资料))?|不要用[^，。；\n]{0,16}(?:素材|资料|锁材)了?|换个.{0,10}模板)/gi;

const AMBIGUOUS_CRITIQUE_REGEX =
  /(?:是不是太|好像不太|不太贴合|不太够|不太行|有点水|有点虚|会不会更好|能不能加|要不要改|要不要换|感觉.{0,16}(?:弱|空|偏|不够|一般|长)|怎么改比较好|有什么改进|合适吗|好不好|可以加.*吗|能不能把.*加上吗)/;

/**
 * Classifies user message into a 3-way mutation policy + target scopes + matched Skill:
 * 1. `never_mutate`: Explicit Q&A / provenance / library search / JD gap / interview defense.
 * 2. `propose_with_confirm_button`: Ambiguous critique or exploratory suggestion — Agent analyzes & offers 1-click apply button without touching right-hand resume yet.
 * 3. `direct_mutate`: Direct imperative edit (or explicit confirmation of the previous proposed action).
 */
export function classifyUserIntent(input: {
  userMessage: string;
  chatMode?: ResumeAgentChatMode;
  explicitSkillId?: string;
  confirmProposedAction?: boolean;
  lastAssistantMessage?: ResumeAgentMessage;
  activeSkills: AgentSkillDefinition[];
}): AgentDetectedIntent {
  const clean = input.userMessage.trim();
  const matchedSkill = matchSkillForInput(clean, input.activeSkills, input.explicitSkillId);
  const detectedScopes = extractTargetScopes(clean);
  const targetIndex = parseOrdinalIndex(clean);

  // Explicit program-level lock (used by legacy qa_only calls/tests)
  if (input.chatMode === 'qa_only') {
    return {
      category: matchedSkill?.id === 'ats-audit' ? 'jd_diagnosis' : 'qa_provenance',
      policy: 'never_mutate',
      label: '追问溯源 · 不改简历',
      ...(detectedScopes.length > 0 ? { targetScopes: detectedScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
      confidence: 'high',
    };
  }

  // 1. User clicked confirm button OR replied "改吧/按这个来" to a prior proposedAction
  const prevProposed = input.lastAssistantMessage?.proposedAction;
  if (input.confirmProposedAction || (prevProposed && CONFIRM_SHORT_REGEX.test(clean))) {
    const inheritedScopes =
      prevProposed?.targetScopes?.length ? prevProposed.targetScopes : detectedScopes;
    const inheritedIndex = prevProposed?.targetIndex ?? targetIndex;
    const inheritedSkill = prevProposed?.skillId
      ? input.activeSkills.find((s) => s.id === prevProposed.skillId) ?? matchedSkill
      : matchedSkill;
    return {
      category: 'targeted_edit',
      policy: 'direct_mutate',
      label:
        inheritedScopes.length > 0
          ? `确认执行改稿 → ${formatScopeSummary(inheritedScopes, inheritedIndex)}`
          : '确认执行改稿',
      ...(inheritedScopes.length > 0 ? { targetScopes: inheritedScopes } : {}),
      ...(inheritedIndex !== undefined ? { targetIndex: inheritedIndex } : {}),
      ...(inheritedSkill
        ? { matchedSkillId: inheritedSkill.id, matchedSkillName: inheritedSkill.name }
        : {}),
      confidence: 'high',
    };
  }

  // 2. Explicit Skill triggered via button click or leading `/slash`
  const hasExplicitSlash = /^\/[a-zA-Z0-9_-]+/.test(clean);
  if ((input.explicitSkillId || hasExplicitSlash) && matchedSkill) {
    const policy =
      matchedSkill.executionPolicy === 'read_only'
        ? 'never_mutate'
        : matchedSkill.executionPolicy === 'propose_first'
          ? 'propose_with_confirm_button'
          : 'direct_mutate';
    const isFull =
      matchedSkill.targetScopes?.includes('all') || /整份|全文|通盘/.test(clean);
    const effectiveScopes =
      detectedScopes.length > 0
        ? detectedScopes
        : (matchedSkill.targetScopes?.filter((s): s is AgentScopeKey => s !== 'all') ?? []);
    return {
      category:
        policy === 'never_mutate'
          ? matchedSkill.id === 'ats-audit'
            ? 'jd_diagnosis'
            : 'qa_provenance'
          : policy === 'propose_with_confirm_button'
            ? 'ambiguous_critique'
            : isFull
              ? 'full_recompose'
              : 'targeted_edit',
      policy,
      label:
        policy === 'never_mutate'
          ? `${matchedSkill.name} · 仅分析不改稿`
          : policy === 'propose_with_confirm_button'
            ? `${matchedSkill.name} · 先出方案待确认`
            : `${matchedSkill.name} · 自动执行`,
      ...(effectiveScopes.length > 0 ? { targetScopes: effectiveScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      matchedSkillId: matchedSkill.id,
      matchedSkillName: matchedSkill.name,
      confidence: 'high',
    };
  }

  const hasSettingsAdjust = SETTINGS_ADJUST_REGEX.test(clean);
  const cleanAfterSettings = hasSettingsAdjust
    ? clean.replace(SETTINGS_ADJUST_STRIP_REGEX, '').trim()
    : clean;
  const isConceptualHelpQuestion =
    /(?:区别|差异|优缺点|对比|分别适合|什么意思|怎么选|有什么不同)[？?。\s]*$/.test(clean) &&
    !/(?:把.{0,24}(?:改|换|调|重写)|改成|换成|重写|重排|帮我改|直接改)/.test(clean);
  const hasImperativeEdit = !isConceptualHelpQuestion && IMPERATIVE_EDIT_REGEX.test(cleanAfterSettings);
  const hasStrictQa = STRICT_QA_REGEX.test(clean) || isConceptualHelpQuestion;
  const hasAmbiguous = AMBIGUOUS_CRITIQUE_REGEX.test(clean);

  // 2.5 Settings / material pool adjustment only ("取消锁材并调成深度重构", "重新选几篇清分素材")
  if (hasSettingsAdjust && !hasImperativeEdit) {
    return {
      category: 'settings_adjust',
      policy: 'never_mutate',
      label: '调整工作台设置/重选素材 · 不误改正文',
      ...(detectedScopes.length > 0 ? { targetScopes: detectedScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
      confidence: 'high',
    };
  }

  // 3. Explicit Q&A / Provenance / Search / Defense without direct imperative edit command
  if (hasStrictQa && !hasImperativeEdit) {
    const isSearch = /还有什么资料|库里还有|有没有.{0,12}(?:资料|素材|案例)/.test(clean);
    const isDiag = /还缺什么|缺口|差距|短板|匹配度|胜算/.test(clean);
    return {
      category: isSearch ? 'library_search' : isDiag ? 'jd_diagnosis' : 'qa_provenance',
      policy: 'never_mutate',
      label: isSearch
        ? '资料库检索 · 不改简历'
        : isDiag
          ? '差距诊断 · 不改简历'
          : '追问溯源 · 不改简历',
      ...(detectedScopes.length > 0 ? { targetScopes: detectedScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
      confidence: 'high',
    };
  }

  // 4. Ambiguous critique or exploratory question ("第二段是不是不太贴合？", "加清分会更好吗？")
  if (hasAmbiguous && !hasImperativeEdit) {
    return {
      category: 'ambiguous_critique',
      policy: 'propose_with_confirm_button',
      label: '诊断建议 · 待你一键确认修改',
      ...(detectedScopes.length > 0 ? { targetScopes: detectedScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
      confidence: 'high',
    };
  }

  // 5. Direct imperative edit ("把第2段项目改成...", "通盘按新尺度重写", "深度重构", "压缩成1页")
  if (hasImperativeEdit) {
    const isFull = /整份|全文|通盘|全改|按新尺度|深度重构|推倒重写|全部重写|重新排布/.test(clean);
    const effectiveScopes =
      detectedScopes.length > 0
        ? detectedScopes
        : (matchedSkill?.targetScopes?.filter((s): s is AgentScopeKey => s !== 'all') ?? []);
    return {
      category: isFull ? 'full_recompose' : 'targeted_edit',
      policy: 'direct_mutate',
      label: isFull
        ? '全盘重构简历'
        : effectiveScopes.length > 0
          ? `局部改稿 → ${formatScopeSummary(effectiveScopes, targetIndex)}`
          : '定向微调简历',
      ...(effectiveScopes.length > 0 ? { targetScopes: effectiveScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
      confidence: 'high',
    };
  }

  // 6. Question mark or interrogative particle fallback -> never mutate unexpectedly
  if (/[？?]$|^(?:什么|哪|为什么|怎么|如何|多少|几)/.test(clean) || /(?:吗|呢)[？?。]*$/.test(clean)) {
    const looksSuggestive = detectedScopes.length > 0 && /合适|好|行|够|缺|改/.test(clean);
    return {
      category: looksSuggestive ? 'ambiguous_critique' : 'qa_provenance',
      policy: looksSuggestive ? 'propose_with_confirm_button' : 'never_mutate',
      label: looksSuggestive ? '诊断建议 · 待你一键确认修改' : '追问解答 · 不改简历',
      ...(detectedScopes.length > 0 ? { targetScopes: detectedScopes } : {}),
      ...(targetIndex !== undefined ? { targetIndex } : {}),
      ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
      confidence: 'medium',
    };
  }

  // Default gentle fallback: propose first so ambiguous plain notes never silently overwrite user edits
  return {
    category: 'ambiguous_critique',
    policy: 'propose_with_confirm_button',
    label: '分析与建议 · 可一键执行修改',
    ...(detectedScopes.length > 0 ? { targetScopes: detectedScopes } : {}),
    ...(targetIndex !== undefined ? { targetIndex } : {}),
    ...(matchedSkill ? { matchedSkillId: matchedSkill.id, matchedSkillName: matchedSkill.name } : {}),
    confidence: 'medium',
  };
}

function formatScopeSummary(scopes: AgentScopeKey[], targetIndex?: number): string {
  const names: Record<AgentScopeKey, string> = {
    summary: '个人简介',
    skills: '专业技能',
    work: '工作经历',
    projects: '项目经历',
  };
  const label = scopes.map((s) => names[s]).join('、');
  return targetIndex !== undefined && (scopes.includes('projects') || scopes.includes('work'))
    ? `${label} #${targetIndex + 1}`
    : label;
}
