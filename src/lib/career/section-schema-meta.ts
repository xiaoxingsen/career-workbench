import type { ProposalRiskFlag } from './types';

export type SectionMode = 'field' | 'experience' | 'flat';

export interface SectionManualFieldsConfig {
  orgLabel: string;
  orgPlaceholder: string;
  roleLabel: string;
  rolePlaceholder: string;
  periodLabel: string;
  periodPlaceholder: string;
  bulletsPlaceholder: string;
}

export interface SectionSchema {
  section: string;
  mode: SectionMode;
  formatGuide: string;
  placeholder: string;
  manualFields?: SectionManualFieldsConfig;
  fieldPresets?: string[];
  aiRuleHint: string;
}

export interface FormattedSectionDraftItem {
  section: string;
  group: string;
  kind: 'field' | 'header' | 'bullet';
  text: string;
}

export interface FormatSectionResult {
  section: string;
  mode: SectionMode;
  items: FormattedSectionDraftItem[];
  warnings: string[];
  risks: Array<{ itemIndex: number; flags: ProposalRiskFlag[] }>;
  usedModel: boolean;
}

export const BUILTIN_SECTION_SCHEMAS: Record<string, SectionSchema> = {
  基本信息: {
    section: '基本信息',
    mode: 'field',
    formatGuide: '识别为键值对字段（如「邮箱：demo@example.com」「电话：13800001234」），在导出与预览中自动拼装到简历页眉。',
    placeholder:
      '粘贴个人基本信息草稿，例如：\n林青，期望岗位 AI产品经理，电话 13800001234，邮箱 demo@example.com，现居深圳，5年产品经验',
    fieldPresets: [
      '姓名',
      '求职意向',
      '电话',
      '邮箱',
      '微信',
      '住址',
      '工作年限',
      '学历',
      'GitHub',
      '个人网站',
      'LinkedIn',
      '年龄',
      '政治面貌',
    ],
    aiRuleHint:
      '将用户输入拆成独立的「字段名：字段值」列表。常用字段名优先使用：姓名、求职意向、电话、邮箱、微信、住址、工作年限、学历、GitHub、个人网站、LinkedIn、年龄、政治面貌；不要合并多个字段到同一项。',
  },
  工作经历: {
    section: '工作经历',
    mode: 'experience',
    formatGuide:
      '标准结构：1 行经历标题（职位｜公司　YYYY.MM—YYYY.MM）+ 多条成果要点（推荐「小标题：动作与结果」格式）。',
    placeholder:
      '粘贴一段杂乱的工作内容或笔记，AI 将自动提炼标题并拆分要点（绝不虚构指标）：\n2023年3月到2025年8月在星河数科做AI产品经理，负责智能客服Agent和知识库从0到1落地，建了200条评测集把准确率做到88%。',
    manualFields: {
      orgLabel: '公司/单位名称',
      orgPlaceholder: '例如：星河数科',
      roleLabel: '担任职位',
      rolePlaceholder: '例如：AI产品经理',
      periodLabel: '起止时间',
      periodPlaceholder: '例如：2023.03—2025.08',
      bulletsPlaceholder:
        '每行一条要点，推荐格式：\nAgent 工作台建设：主导需求拆解与工具边界定义，上线后日均处理 320 个会话。',
    },
    aiRuleHint:
      '输出 1 个规范标题（格式「职位｜公司　YYYY.MM—YYYY.MM」，缺时间则省略时间段）和若干条要点（推荐「小标题：动作与量化结果」）。严禁编造原文未提及的公司、时间或数字。',
  },
  实习经历: {
    section: '实习经历',
    mode: 'experience',
    formatGuide: '标准结构：1 行经历标题（实习职位｜单位　YYYY.MM—YYYY.MM）+ 多条具体职责与产出要点。',
    placeholder:
      '粘贴实习描述，例如：\n2024.06-2024.09 在远航软件做产品实习生，协助梳理B端权限需求并输出PRD，跟进2个模块上线。',
    manualFields: {
      orgLabel: '实习公司/部门',
      orgPlaceholder: '例如：远航软件',
      roleLabel: '实习岗位',
      rolePlaceholder: '例如：产品实习生',
      periodLabel: '实习时间',
      periodPlaceholder: '例如：2024.06—2024.09',
      bulletsPlaceholder: '每行一条实习要点（忠实写协助/参与/负责边界，勿夸大主导）',
    },
    aiRuleHint:
      '输出 1 个实习经历标题（格式「岗位（实习）｜公司　YYYY.MM—YYYY.MM」）及若干条要点，忠实保留协助/参与边界，严禁将协助写成独立主导。',
  },
  项目经历: {
    section: '项目经历',
    mode: 'experience',
    formatGuide: '标准结构：1 行项目标题（项目名称｜角色　YYYY.MM—YYYY.MM）+ 多条背景/动作/结果要点。',
    placeholder:
      '粘贴一段项目介绍或周报，例如：\n企业RAG问数工作台（2024.10-2025.02），我作为项目负责人，搭建检索护栏和BadCase回归集，把幻觉率降低了35%。',
    manualFields: {
      orgLabel: '项目名称',
      orgPlaceholder: '例如：企业RAG问数工作台',
      roleLabel: '项目角色（可选）',
      rolePlaceholder: '例如：核心产品负责人',
      periodLabel: '项目周期',
      periodPlaceholder: '例如：2024.10—2025.02',
      bulletsPlaceholder:
        '每行一条项目要点，推荐格式：\n检索口径护栏：设计字段白名单与人工复核闸门，使幻觉率降低 35%。',
    },
    aiRuleHint:
      '输出 1 个项目标题（格式「项目名称｜角色　YYYY.MM—YYYY.MM」，无角色可仅写「项目名称　YYYY.MM—YYYY.MM」）与若干条结构化项目要点，突出场景、动作、交付与真实量化结果。',
  },
  科研经历: {
    section: '科研经历',
    mode: 'experience',
    formatGuide: '标准结构：1 行课题标题（课题/实验室名称｜角色　YYYY.MM—YYYY.MM）+ 研究方法、实验与产出要点。',
    placeholder:
      '粘贴科研或论文经历，例如：\n2022.09-2024.05 参与基于三维数字孪生的机械臂路径规划课题，负责仿真环境搭建，发表1篇核心期刊论文。',
    manualFields: {
      orgLabel: '课题/实验室',
      orgPlaceholder: '例如：智能系统实验室・机械臂仿真课题',
      roleLabel: '身份/角色',
      rolePlaceholder: '例如：核心研究员',
      periodLabel: '研究周期',
      periodPlaceholder: '例如：2022.09—2024.05',
      bulletsPlaceholder: '每行一条科研动作、仿真/实验平台、指标提升或论文/专利产出',
    },
    aiRuleHint:
      '输出 1 个科研课题标题（含时间与角色）与若干条结构化科研要点，准确区分实验阶段与已发表成果。',
  },
  教育背景: {
    section: '教育背景',
    mode: 'experience',
    formatGuide: '标准结构：1 行教育标题（学历·专业｜学校　YYYY.MM—YYYY.MM）+ 主修课程/成绩/研究方向等要点（可选）。',
    placeholder:
      '粘贴学历信息，例如：\n2019.09-2023.06 华南理工大学 计算机科学与技术 本科，GPA 3.7/4.0，主修数据结构、机器学习。',
    manualFields: {
      orgLabel: '学校名称',
      orgPlaceholder: '例如：华南理工大学',
      roleLabel: '学历与专业',
      rolePlaceholder: '例如：硕士·人工智能 / 本科·软件工程',
      periodLabel: '就读时间',
      periodPlaceholder: '例如：2021.09—2024.06',
      bulletsPlaceholder: '每行一条补充说明（如 GPA、荣誉奖学金、核心课程），可留空',
    },
    aiRuleHint:
      '输出 1 个规范教育标题（如「硕士·计算机技术｜华南理工大学　2021.09—2024.06」），若有 GPA、排名、核心课程或奖学金则整理为 1-3 条简洁要点，否则 bullets 可为空数组。',
  },
  荣誉奖项: {
    section: '荣誉奖项',
    mode: 'experience',
    formatGuide: '标准结构：1 行奖项标题（奖项或竞赛名｜颁发机构　YYYY.MM）+ 获奖背景说明（可选）。',
    placeholder:
      '粘贴获奖记录，例如：\n2024.05 全国大学生AI创新大赛一等奖，团队3人中负责方案设计与产品原型。',
    manualFields: {
      orgLabel: '奖项/竞赛名称',
      orgPlaceholder: '例如：全国AI应用创新大赛一等奖',
      roleLabel: '主办/颁发机构（可选）',
      rolePlaceholder: '例如：中国人工智能学会',
      periodLabel: '获奖时间',
      periodPlaceholder: '例如：2024.05',
      bulletsPlaceholder: '可选：补充团队规模、个人贡献或作品简介',
    },
    aiRuleHint:
      '输出 1 个奖项标题（含级别与时间）及可选的简要贡献说明要点（如无补充说明则 bullets 为空数组）。',
  },
  专业技能: {
    section: '专业技能',
    mode: 'flat',
    formatGuide: '扁平列表模式：每条技能分类占一行（推荐「类别：技能1、技能2、技能3」）。',
    placeholder:
      '粘贴杂乱的技能清单，例如：\n熟悉Axure、Figma原型设计，懂Prompt工程、RAG评测、SQL数据分析，考过PMP。',
    aiRuleHint:
      '将用户技能按类别聚合成 2-6 条「类别：具体技能1、技能2」格式的精炼条目，不得添加原文未提及的技术栈。',
  },
  个人简介: {
    section: '个人简介',
    mode: 'flat',
    formatGuide: '扁平列表模式：1-3 句简练客观的个人核心画像，去掉空泛自夸与 AI 套话。',
    placeholder: '写下你的自我评价或经历概括，AI 会帮你去味并压缩为贴合简历页首的 1-2 段精简简介。',
    aiRuleHint:
      '整理为 1-3 条去 AI 味、用事实与定位说话的个人简介句子，严禁堆砌“具备卓越领导力/赋能全链路”等空话。',
  },
  证书: {
    section: '证书',
    mode: 'flat',
    formatGuide: '扁平列表模式：每张证书或资质占一条（建议写明证书名称与获证年份）。',
    placeholder: '例如：\nPMP 项目管理专业人士资格认证（2024）\n大学英语六级 CET-6（560分）',
    aiRuleHint: '每张证书整理为一条干净规范的条目，保留已有分数或时间，不补充未说明的等级。',
  },
  补充说明: {
    section: '补充说明',
    mode: 'flat',
    formatGuide: '扁平列表模式：每条补充信息（如开源贡献、语言能力、作品集链接）独立占一行。',
    placeholder: '粘贴补充说明内容，每行一条。',
    aiRuleHint: '整理为简洁清晰的列表条目，每条一行，忠实原文。',
  },
};

const SECTION_LOOKUP = new Map<string, string>([
  ['个人信息', '基本信息'],
  ['联系方式', '基本信息'],
  ['自我评价', '个人简介'],
  ['个人总结', '个人简介'],
  ['核心技能', '专业技能'],
  ['技能特长', '专业技能'],
  ['工作经验', '工作经历'],
  ['项目经验', '项目经历'],
  ['学术经历', '科研经历'],
  ['获奖经历', '荣誉奖项'],
  ['教育经历', '教育背景'],
  ['资格证书', '证书'],
]);

export function getSectionSchema(section: string): SectionSchema {
  const trimmed = section.trim();
  const key = BUILTIN_SECTION_SCHEMAS[trimmed]
    ? trimmed
    : SECTION_LOOKUP.get(trimmed) ?? trimmed;
  if (BUILTIN_SECTION_SCHEMAS[key]) {
    return BUILTIN_SECTION_SCHEMAS[key];
  }
  return {
    section: key || trimmed,
    mode: 'flat',
    formatGuide: '扁平列表模式：每条内容独立成段，支持 AI 梳理与去味。',
    placeholder: `输入要加入「${key || trimmed}」的内容，每行一条…`,
    aiRuleHint: '将输入梳理为简洁、去 AI 味、每条一行的列表条目，严禁编造事实。',
  };
}

function squashInline(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function composeExperienceHeader(
  section: string,
  parts: { org?: string; role?: string; period?: string },
): string {
  const key = getSectionSchema(section).section;
  const org = squashInline(parts.org ?? '');
  const role = squashInline(parts.role ?? '');
  const period = squashInline(parts.period ?? '');
  let head = '';
  if (key === '项目经历' || key === '科研经历' || key === '荣誉奖项') {
    head = [org, role].filter(Boolean).join('｜');
  } else {
    head = [role, org].filter(Boolean).join('｜');
  }
  if (!head) return period;
  return period ? `${head}　${period}` : head;
}
