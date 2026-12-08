import type { AgentSkillDefinition } from '../types';

export const BUILTIN_AGENT_SKILLS: AgentSkillDefinition[] = [
  {
    id: 'jd-diagnosis',
    slash: '/jd-gap',
    name: 'JD 短板诊断',
    shortLabel: '短板诊断',
    icon: '🎯',
    description: '逐条对比目标岗位 JD 与当前简历、个人资料库，找出缺失证据与可直接补齐的素材切片（只分析不改稿）。',
    builtin: true,
    enabled: true,
    executionPolicy: 'read_only',
    targetScopes: ['all'],
    triggerKeywords: ['差距', '短板', '还缺什么', '匹配度', '胜算', '诊断', '哪里不够'],
    ragQueryBoost: '核心职责 硬性要求 业务场景 关键技术栈',
    systemPrompt: [
      '【已激活技能：🎯 JD 短板诊断（只读分析）】',
      '请按「1. 高匹配强项 → 2. 明显短板/硬伤 → 3. 个人资料库（RAG）中可救场的具体素材标题与切片 → 4. 下一步建议改法」输出结构化诊断。',
      '严禁直接修改右侧简历正文，若发现高匹配可补充素材，给出明确改写方向建议即可。',
    ].join('\n'),
  },
  {
    id: 'project-synthesizer',
    slash: '/splice-project',
    name: '跨资料拼新项目',
    shortLabel: '拼新项目',
    icon: '🧩',
    description: '基于 RAG 召回的亲历素材 + 业务切片 + 行业方案，围绕目标 JD 痛点全新综合拼接高匹配项目经历。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['projects'],
    triggerKeywords: ['拼个项目', '拼新项目', '合成项目', '新项目', '重拼项目', '重构项目', '加一段项目'],
    ragQueryBoost: '方案架构 状态机 异常兜底 评测闭环 协同落地',
    systemPrompt: [
      '【已激活技能：🧩 跨资料拼新项目】',
      '请综合多篇 RAG 召回素材（不要按篇流水账罗列！）提炼 1~3 段高匹配项目经历：',
      '- header 格式：「项目名称｜担任角色｜YYYY.MM–YYYY.MM」或「项目名称｜担任角色｜近期专项」；',
      '- 每段 3~4 条按「场景痛点与需求定义 → 核心方案与规则边界 → 协同落地与量化结果」递进；',
      '- 严禁把外部竞品公司名写成候选人真实雇主；合理补全参考数值须同步写入 metricsToVerify。',
    ].join('\n'),
  },
  {
    id: 'work-grafting',
    slash: '/graft-work',
    name: '在职经历嫁接',
    shortLabel: '在职嫁接',
    icon: '🏢',
    description: '100% 锁死真实公司名/头衔/在职时间，将高匹配项目或行业方案能力自然嫁接进工作经历要点中。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['work'],
    triggerKeywords: ['嫁接', '工作经历', '这段工作', '这段公司', '在职要点', '公司经历'],
    ragQueryBoost: '产品职责 需求拆解 规则引擎 跨团队推进 业务落地',
    systemPrompt: [
      '【已激活技能：🏢 在职经历嫁接（硬壳绝对锁死）】',
      '1. 绝对禁止修改任何工作经历的 company、position、startDate、endDate。',
      '2. 在真实在职雇主硬壳内，把 RAG 检索到的高匹配能力模块、产品流程设计与闭环结果自然融合进该段工作要点（3~5 条「小标题：正文」）。',
    ].join('\n'),
  },
  {
    id: 'de-ai-polish',
    slash: '/de-ai',
    name: '去 AI 味实干精修',
    shortLabel: '去AI味',
    icon: '✂️',
    description: '去除「赋能/抓手/闭环/矩阵/显著提升」等大模型套话，改用具体业务对象、动作边界与硬核细节。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['all'],
    triggerKeywords: ['去AI味', '去ai味', '套话', '说人话', '太假', '太书面', '实干', '润色'],
    systemPrompt: [
      '【已激活技能：✂️ 去 AI 味实干精修】',
      '重点排查并消灭空洞八股词（如“全链路赋能、多维抓手、生态闭环、沉淀方法论、显著提升”）：',
      '- 用具体单据/规则/状态/异常场景/验收动作替代抽象口号；',
      '- 句式短促有力度，像一线干出来的业务产品经理自己写的工作复盘。',
    ].join('\n'),
  },
  {
    id: 'metric-auditor',
    slash: '/audit-metrics',
    name: '量化口径核查',
    shortLabel: '口径核查',
    icon: '📊',
    description: '逐条审计简历里的数字、百分比与参考估值，标出分母不清/易被反问的数据并建议可信替代口径。',
    builtin: true,
    enabled: true,
    executionPolicy: 'propose_first',
    targetScopes: ['all'],
    triggerKeywords: ['量化', '数字', '数据', '百分比', '口径', '指标', '估值', '核对', '分母'],
    systemPrompt: [
      '【已激活技能：📊 量化口径核查】',
      '逐条扫描当前简历正文中的所有数字与 metricsToVerify 清单：',
      '1. 指出哪些数字缺乏分母说明或跨维度对比易被面试官挑战；',
      '2. 给出更稳妥可信、可自圆其说的替代口径或具体改动建议，并附带可点击一键执行的 proposedAction。',
    ].join('\n'),
  },
  {
    id: 'one-page-compact',
    slash: '/one-page',
    name: '一页纸高密度压缩',
    shortLabel: '一页压缩',
    icon: '📄',
    description: '在不丢硬锚点与核心成果的前提下精简冗余句式，将整份简历紧凑控制在 A4 一页以内。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['all'],
    triggerKeywords: ['一页', '1页', '压缩', '太长', '两页了', '精简篇幅', '删减'],
    systemPrompt: [
      '【已激活技能：📄 一页纸高密度压缩】',
      '- 个人简介压缩至 2 句精炼摘要（<= 95 字）；',
      '- 每段工作经历保留 3~4 条高信息密度要点，砍掉与 JD 无关的早期铺垫；',
      '- 项目经历保留最匹配的 2 段（每段 3 条），确保导出 A4 PDF 轻松落入 1 页。',
    ].join('\n'),
  },
  {
    id: 'interview-defense',
    slash: '/interview-prep',
    name: '拼接经历防追问',
    shortLabel: '防追问准备',
    icon: '🛡️',
    description: '针对本版跨库拼接/嫁接后的工作与项目经历，模拟面试官深挖角度并给出实在可信的回答思路（不改稿）。',
    builtin: true,
    enabled: true,
    executionPolicy: 'read_only',
    targetScopes: ['all'],
    triggerKeywords: ['防追问', '面试怎么答', '怎么圆', '被问到', '深挖', '背调', '讲清楚'],
    ragQueryBoost: '异常边界 技术细节 决策原因 权限 兜底',
    systemPrompt: [
      '【已激活技能：🛡️ 拼接经历面试防追问（只读辅导）】',
      '结合当前简历与段落拼接出处（provenance），挑出 3~4 个面试官最可能深挖追问的关键点（如跨素材嫁接的架构决策、异常边界、估值数字的统计口径），给出「面试官原问 → 背后考察点 → 实在不露怯的回答提纲」。',
      '严禁修改右侧简历正文。',
    ].join('\n'),
  },
];

export function listAllAgentSkills(
  customSkills: AgentSkillDefinition[] = [],
  disabledIds: string[] = [],
): AgentSkillDefinition[] {
  const disabledSet = new Set(disabledIds);
  const map = new Map<string, AgentSkillDefinition>();
  for (const s of BUILTIN_AGENT_SKILLS) {
    map.set(s.id, { ...s, enabled: !disabledSet.has(s.id) });
  }
  for (const c of customSkills) {
    if (c && c.id && c.name) {
      map.set(c.id, {
        ...c,
        builtin: false,
        enabled: c.enabled !== false && !disabledSet.has(c.id),
      });
    }
  }
  return Array.from(map.values());
}

export function resolveEnabledAgentSkills(
  customSkills: AgentSkillDefinition[] = [],
  disabledIds: string[] = [],
): AgentSkillDefinition[] {
  return listAllAgentSkills(customSkills, disabledIds).filter((s) => s.enabled !== false);
}

export function matchSkillForInput(
  userMessage: string,
  enabledSkills: AgentSkillDefinition[],
  explicitSkillId?: string,
): AgentSkillDefinition | undefined {
  if (explicitSkillId) {
    const found = enabledSkills.find((s) => s.id === explicitSkillId.trim());
    if (found) return found;
  }

  const trimmed = userMessage.trim();
  const slashMatch = /^(\/[a-zA-Z0-9_-]+)/.exec(trimmed);
  if (slashMatch?.[1]) {
    const slashKey = slashMatch[1].toLowerCase();
    const slashSkill = enabledSkills.find((s) => s.slash.toLowerCase() === slashKey);
    if (slashSkill) return slashSkill;
  }

  const lower = trimmed.toLowerCase();
  let bestSkill: AgentSkillDefinition | undefined;
  let bestHits = 0;

  for (const skill of enabledSkills) {
    let hits = 0;
    for (const kw of skill.triggerKeywords) {
      const k = kw.trim().toLowerCase();
      if (k && lower.includes(k)) {
        hits += k.length >= 4 ? 2 : 1;
      }
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestSkill = skill;
    }
  }

  return bestSkill;
}
