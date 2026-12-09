import type { AgentSkillDefinition } from '../types';

export const BUILTIN_AGENT_SKILLS: AgentSkillDefinition[] = [
  {
    id: 'tailor-resume',
    slash: '/tailor-resume',
    name: '九步深度定岗重构',
    shortLabel: '深度定制',
    icon: '🎯',
    sourceRepo: 'vignzpie/resume-agent-skills',
    description:
      '源自 GitHub resume-tailor 9 阶段工作流：逐项对齐 JD 硬性要求与个人库证据，生成真实无幻觉定制简历。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['all'],
    triggerKeywords: ['定岗重构', '深度定制', '重新定制', '对齐jd', '对标岗位', '按jd重写'],
    ragQueryBoost: '核心职责 硬性要求 交付产物 业务场景 关键技术栈',
    systemPrompt: [
      '【已激活 GitHub 开源技能：🎯 tailor-resume（vignzpie/resume-agent-skills）】',
      '严格按开源 9-Phase Resume Tailor 流程执行：',
      '1. 先拆解目标 JD 的 Must-Have / Nice-to-Have 关键条件；',
      '2. 仅基于 RAG 召回的真实个人底稿、亲历项目切片与行业方案做证据映射（绝对禁止编造雇主、时间或虚假数字）；',
      '3. 在锁死公司名/头衔/在职日期的前提下，围绕高权重 JD 痛点重写 summary、skills、工作与项目经历，缺口项单独说明不硬凑。',
    ].join('\n'),
  },
  {
    id: 'ats-audit',
    slash: '/ats-audit',
    name: 'ATS 关键词体检',
    shortLabel: 'ATS体检',
    icon: '🔍',
    sourceRepo: 'Paramchoudhary/ResumeSkills',
    description:
      '源自 GitHub resume-ats-optimizer：对照 JD 计算命中率，列出 Must-Have 缺失词与 RAG 库中可补救的真实素材（只分析不改稿）。',
    builtin: true,
    enabled: true,
    executionPolicy: 'read_only',
    targetScopes: ['all'],
    triggerKeywords: ['ats', '短板', '差距', '还缺什么', '匹配度', '胜算', '关键词', '诊断'],
    ragQueryBoost: '核心技能 关键词 硬性门槛 业务架构 指标',
    systemPrompt: [
      '【已激活 GitHub 开源技能：🔍 ats-audit（Paramchoudhary/ResumeSkills）】',
      '请按开源 ATS Optimizer 清单输出诊断报告（只分析，绝对禁止调用 patch_resume 修改右侧简历）：',
      '1. Must-Have 关键词命中盘点（已命中 vs 缺失）；',
      '2. 表达同义但 ATS 易漏检的术语替换建议；',
      '3. 从个人资料库 RAG 中指明可补足缺口的具体素材标题与切片，给出可执行下一步建议。',
    ].join('\n'),
  },
  {
    id: 'xyz-bullets',
    slash: '/xyz-bullets',
    name: 'Google X-Y-Z 句式重写',
    shortLabel: 'XYZ重写',
    icon: '⚡',
    sourceRepo: 'StephanieKoehl/resume-best-practices',
    description:
      '源自 GitHub /optimize-resume：严格按 Google「实现了 X（由 Y 衡量），通过做 Z」公式重构工作与项目要点。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['work', 'projects'],
    triggerKeywords: ['xyz', 'google', '要点重写', '改写要点', '优化要点', '精炼要点'],
    ragQueryBoost: '结果 衡量指标 核心动作 交付物',
    systemPrompt: [
      '【已激活 GitHub 开源技能：⚡ xyz-bullets（StephanieKoehl/resume-best-practices）】',
      '采用 Google X-Y-Z 公式重构目标经历要点（保留「小标题：正文」格式，锁死公司/头衔/时间）：',
      '- 每条遵循「完成了什么具体成果 [X] + 用什么真实指标/验证口径衡量 [Y] + 通过什么动作/机制实现 [Z]」；',
      '- 严禁编造具体百分比，无确切数字时用范围、频次、周期或上线阶段作 [Y] 并写入 metricsToVerify 提示核对。',
    ].join('\n'),
  },
  {
    id: 'humanizer',
    slash: '/humanizer',
    name: '中英双语去 AI 味',
    shortLabel: '去AI味',
    icon: '✍️',
    sourceRepo: 'blader/humanizer + humanizer-zh',
    description:
      '源自 GitHub 热门 humanizer / humanizer-zh（基于维基 AI 写作特征清单）：清理排比空话、伪对比与“赋能/闭环/显著提升”等 AI 腔。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['all'],
    triggerKeywords: ['去ai味', '去 ai 味', 'humanizer', '说人话', '太假', '套话', '机器味', '润色'],
    systemPrompt: [
      '【已激活 GitHub 开源技能：✍️ humanizer（blader/humanizer + humanizer-zh）】',
      '参照 Wikipedia《Signs of AI writing》与中文去 AI 化规范通篇重写目标文本，保留真实事实与尺度：',
      '1. 彻底清除大模型套话与拔高词（赋能、抓手、闭环、生态矩阵、沉淀方法论、显著提升、有效促进）；',
      '2. 消灭伪对比模板（如“不仅……更……”）、机械三段式排比和冗余“进行/使用/开展”动词堆叠；',
      '3. 用具体业务对象、规则条件、异常动作与一线复盘口吻写成有血有肉的自然中文。',
    ].join('\n'),
  },
  {
    id: 'tech-resume',
    slash: '/tech-resume',
    name: '单页紧凑抗解析排版',
    shortLabel: '单页排版',
    icon: '📄',
    sourceRepo: 'tech-resume (Claude Code/Copilot)',
    description:
      '源自开源跨平台 tech-resume 技能：强制 A4 单页紧凑密度，删除空洞套话与均质化冗余行，保证 ATS 与 HR 快扫可读性。',
    builtin: true,
    enabled: true,
    executionPolicy: 'mutate_allowed',
    targetScopes: ['all'],
    triggerKeywords: ['一页', '1页', '单页', '压缩', '太长', '两页', '排版', '精简篇幅'],
    systemPrompt: [
      '【已激活 GitHub 开源技能：📄 tech-resume（开源跨代理简历技能）】',
      '执行高密度单页压缩与句式去同质化审查：',
      '- 个人简介压缩为 2 句硬核定位（<= 95 字）；',
      '- 每段工作经历保留 3~4 条核心动作要点，删除与 JD 无关的低价值铺垫；',
      '- 项目经历精炼为最匹配目标岗的 2 段（每段 <= 3 条，单条不超 2 行），确保导出 A4 PDF 轻松控制在一页内。',
    ].join('\n'),
  },
  {
    id: 'bullet-metrics',
    slash: '/bullet-metrics',
    name: 'STAR 量化与口径审计',
    shortLabel: '口径审计',
    icon: '📊',
    sourceRepo: 'Paramchoudhary/ResumeSkills',
    description:
      '源自 GitHub resume-bullet-writer：逐条审计 STAR 指标与分母归因（平台总盘子 vs 个人改动），先给修改方案待你确认再改。',
    builtin: true,
    enabled: true,
    executionPolicy: 'propose_first',
    targetScopes: ['all'],
    triggerKeywords: ['量化', '数字', '数据', '百分比', '口径', '指标', '估值', '分母', 'star'],
    systemPrompt: [
      '【已激活 GitHub 开源技能：📊 bullet-metrics（Paramchoudhary/ResumeSkills）】',
      '先审计不直接改稿（必须返回 action="respond_only" 并附带可一键确认执行的 proposedAction）：',
      '1. 逐条检查当前简历正文数字与 metricsToVerify 待核清单；',
      '2. 识别“分母混淆（把平台总规模当个人改动）”“频次粒度跨维度硬算百分比”“测试集/仿真未明标”等问题；',
      '3. 给出诚实、面试可自圆其说的替代口径或补问清单。',
    ].join('\n'),
  },
  {
    id: 'interview-prep',
    slash: '/interview-prep',
    name: 'STAR 面试防深挖指南',
    shortLabel: '面试防挖',
    icon: '🛡️',
    sourceRepo: 'imdoinggreat/interview-prep-skill',
    description:
      '源自 GitHub interview-prep-skill：分析岗位适配弱点，提取可经受追问的 STAR 故事库与高频深挖应对提纲（只读不改稿）。',
    builtin: true,
    enabled: true,
    executionPolicy: 'read_only',
    targetScopes: ['all'],
    triggerKeywords: ['面试', '防追问', '怎么答', '怎么圆', '被问到', '深挖', '背调', 'star故事'],
    ragQueryBoost: '异常边界 技术细节 决策依据 权限 兜底 回滚',
    systemPrompt: [
      '【已激活 GitHub 开源技能：🛡️ interview-prep（imdoinggreat/interview-prep-skill）】',
      '以只读面试教练身份（严禁修改右侧简历正文），结合当前简历与出处 provenance 账本输出备战手册：',
      '1. 挑出 3~4 个面试官最可能深挖追问的硬核技术/业务细节（尤其是跨素材嫁接与估值口径处）；',
      '2. 按「高频追问原话 → 考察真实意图 → STAR 可信作答提纲 + 边界承认话术」给出实战答案。',
    ].join('\n'),
  },
  {
    id: 'cover-pitch',
    slash: '/cover-pitch',
    name: 'BOSS 直聘破冰与推荐信',
    shortLabel: '打招呼/Pitch',
    icon: '💌',
    sourceRepo: 'proficientlyjobs/proficiently-claude-skills',
    description:
      '源自 GitHub proficiently-claude-skills：结合本版定稿亮点生成不油腻的 BOSS 直聘首句打招呼、猎聘附言及简短求职信（只读不改稿）。',
    builtin: true,
    enabled: true,
    executionPolicy: 'read_only',
    targetScopes: ['all'],
    triggerKeywords: ['打招呼', '破冰', '开场白', '推荐信', '求职信', 'cover letter', 'pitch', '附言'],
    systemPrompt: [
      '【已激活 GitHub 开源技能：💌 cover-pitch（proficientlyjobs/proficiently-claude-skills）】',
      '只输出话术不修改右侧简历正文，基于本版定制简历真实亮点输出 2 个版本：',
      '1. 【BOSS直聘/猎聘 一句话破冰】（80~120 字，直给最匹配 JD 的 2 项真实经历/成果，无“贵司/久仰”客套）；',
      '2. 【正式投递简短附言 / Cover Note】（200 字内，写清岗位契合点、能立刻上手的原因与期待沟通）。',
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
