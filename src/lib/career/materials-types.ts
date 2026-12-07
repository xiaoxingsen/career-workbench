export type MaterialStatus = 'pool' | 'shortlisted' | 'learning' | 'internalized' | 'archived';

export type MaterialPositioning = 'unassigned' | 'portfolio_case' | 'domain_study' | 'verified_work';

export interface TargetDirectionView {
  id: string;
  key: string;
  name: string;
  builtin: boolean;
  enabled: boolean;
  confirmed: boolean;
  focusKeywords: string[];
  prioritySkills: string[];
  pitchHint: string;
  evidenceGuide?: string;
  sortOrder: number;
  updatedAt: string;
}

export interface DirectionPreset {
  key: string;
  name: string;
  trackTag: string;
  focusKeywords: string[];
  prioritySkills: string[];
  pitchHint: string;
  evidenceGuide: string;
  sortOrder: number;
}

export const BUILTIN_DIRECTION_PRESETS: DirectionPreset[] = [
  {
    key: 'ai_pm',
    name: 'AI产品经理',
    trackTag: 'AI产品',
    focusKeywords: ['AI产品', 'Agent', '大模型', 'LLM', 'RAG', 'ChatBI', '问数', 'Prompt', 'OCR', '工作流', '智能体'],
    prioritySkills: ['RAG评测(Recall/Faithfulness)', 'Agent工作流与工具边界', 'LLM评测集与BadCase归因', 'AI口径护栏与人工闸门'],
    pitchHint: '突出业务口径定义、防幻觉规则护栏、人工复核闸门与真实量化提效',
    evidenceGuide: '写清模型承担的具体任务、典型错误类型（如型号混淆/参数引错/口径歧义）、评测集或人工复核机制，明确区分项目测试集、内部试点与线上生产条件。',
    sortOrder: 1,
  },
  {
    key: 'embodied_pm',
    name: '具身智能产品经理',
    trackTag: '具身智能',
    focusKeywords: ['具身智能', '具身', '机器人', '机械臂', '灵巧手', 'VLA', 'AGV', 'AMR', '仿真', '数字孪生', 'Sim2Real', '运动控制'],
    prioritySkills: ['VLA与感知-规划-控制链路', '遥操作数采与清洗闭环', '数字孪生仿真评估', '机器人本体参数与安全冗余'],
    pitchHint: '突出物流作业场景认知、强化学习与三维仿真科研基础，以及具身系统架构与安全研究作品集',
    evidenceGuide: '从具体现场作业对象、物理环境约束、异常处理和验收任务切入；分别写清现场走访、仿真验证、原型演示、付费 PoC 或试点的真实进度，不把仿真当量产。',
    sortOrder: 2,
  },
  {
    key: 'b2b_pm',
    name: 'B端软件产品经理',
    trackTag: 'B端软件',
    focusKeywords: ['B端', 'OMS', 'WMS', 'TMS', 'ERP', 'SRM', '结算', '对账', '看板', 'BI', '工作流', '权限', '供应链', '规则引擎'],
    prioritySkills: ['RBAC与行级数据权限', '复杂状态机与锁账幂等', '指标口径字典与异常下钻', 'ToB交付验收与ROI闭环'],
    pitchHint: '突出多源台账治理、9步计价/清分规则设计、跨系统对账零差额与跨部门落地闭环',
    evidenceGuide: '交代作业发生在哪个业务节点、涉及哪些角色与系统；用订单状态切换、跨组织结算校验、对账频率与粒度变化（单站/单票/全网）或看板触发的真实异常决策作证据，区分平台总盘子与个人改动。',
    sortOrder: 3,
  },
  {
    key: 'b2c_pm',
    name: 'C端软件产品经理',
    trackTag: 'C端软件',
    focusKeywords: ['C端', '小程序', 'APP', '增长', '营销', '留存', '转化', '用户体验', '交互', '埋点', '推荐', '查单', '客服'],
    prioritySkills: ['AARRR漏斗与留存分析', 'A/B实验与防作弊机制', '高保真交互原型与走查', '游戏化激励与触达设计'],
    pitchHint: '将激励机制与AI客服迭代翻译为用户增长漏斗、交互体验优化与可验证转化指标',
    evidenceGuide: '先写改动发生在哪一端流程（买家/商家/引导），给出对照基期或分流比例；中性实验结果同样可写“原假设 → 验证结果 → 促成的策略转向”。',
    sortOrder: 4,
  },
  {
    key: 'hardware_pm',
    name: '硬件产品经理',
    trackTag: '硬件产品',
    focusKeywords: ['硬件', '设备', '传感器', '分拣机', '安检', 'IoT', '冷链', '底盘', 'IMU', '算力', '产线', '机械', '自动化设备'],
    prioritySkills: ['EVT/DVT/PVT硬件量产流程', 'BOM成本与供应链选型', '软硬件联调与OTA诊断', '安规与可靠性测试标准'],
    pitchHint: '突出物流与制造一线现场痛点、软硬件集成售前经验、仿真控制与硬件安全边界意识',
    evidenceGuide: '说明物理安装、标定、连接或制造约束（如设备直连 MES），把内部配置耗时与客户量产周期分开叙述，写清工程验证、现场演示或部门标准采纳结果。',
    sortOrder: 5,
  },
];

export function getDirectionEvidenceGuide(directionKey: string): string {
  const found = BUILTIN_DIRECTION_PRESETS.find((d) => d.key === directionKey);
  return found?.evidenceGuide ?? '';
}

export const MATERIAL_STATUS_META: Record<MaterialStatus, { label: string; badgeClass: string }> = {
  pool: { label: '素材池待选', badgeClass: 'bg-zinc-100 text-zinc-700 border-zinc-200' },
  shortlisted: { label: '已纳入备选', badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  learning: { label: '学习内化中', badgeClass: 'bg-sky-50 text-sky-700 border-sky-200' },
  internalized: { label: '已掌握转化', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  archived: { label: '已归档跳过', badgeClass: 'bg-zinc-100 text-zinc-400 border-zinc-200' },
};

export const MATERIAL_POSITIONING_META: Record<
  Exclude<MaterialPositioning, 'unassigned'>,
  { label: string; hint: string; defaultSection: '项目经历' | '工作经历' | '专业技能'; defaultDelivery: 'prototype' | 'pilot' | 'live' }
> = {
  domain_study: {
    label: '行业/业务专题拆解',
    hint: '学透业务架构与指标逻辑，作为专题研究或行业认知沉淀入库（不冒充本人上线项目）',
    defaultSection: '项目经历',
    defaultDelivery: 'prototype',
  },
  portfolio_case: {
    label: '个人产品方案/作品集',
    hint: '结合公开方法论与自身规划重新撰写PRD/原型或竞品方案，标注为方案/作品集',
    defaultSection: '项目经历',
    defaultDelivery: 'prototype',
  },
  verified_work: {
    label: '本人真实参与经历补充',
    hint: '仅当你在公司确实深度参与过该项目/系统时选用，确认本人真实行动与边界口径',
    defaultSection: '工作经历',
    defaultDelivery: 'live',
  },
};

export const MATERIAL_ROLE_BADGE: Record<
  MaterialPositioning,
  { label: string; shortLabel: string; icon: string; badgeClass: string; desc: string }
> = {
  verified_work: {
    label: '📘 项目原档',
    shortLabel: '📘原档',
    icon: '📘',
    badgeClass: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200',
    desc: '本人亲历项目的底稿/周报/PRD/数据表（水下真实细节，可用于 2 档扩写）',
  },
  domain_study: {
    label: '📙 升维蓝本',
    shortLabel: '📙蓝本',
    icon: '📙',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
    desc: '公司内训/标杆方案/行业拆解（可借术语或在 3 档升维重构嫁接机制）',
  },
  portfolio_case: {
    label: '📙 升维蓝本',
    shortLabel: '📙蓝本',
    icon: '📙',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
    desc: '方案作品集蓝本（可借机制设计或在 3 档升维重构嫁接闭环）',
  },
  unassigned: {
    label: '📄 未定性素材',
    shortLabel: '📄待定',
    icon: '📄',
    badgeClass: 'border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
    desc: '尚未指定为原档或蓝本，仅作背景参考词典',
  },
};

export interface ReferenceMaterialView {
  id: string;
  externalId: string;
  sourceGroup: string;
  category: string;
  title: string;
  summary: string;
  org: string;
  materialDate: string;
  pmTracks: string[];
  domains: string[];
  valueScore: number;
  relPath: string;
  contentSnippet: string;
  status: MaterialStatus;
  learningNotes: string;
  positioning: MaterialPositioning;
  linkedSkillId: string | null;
  linkedFactId: string;
  linkedGroups: string[];
  linkedFactIds: string[];
  updatedAt: string;
}

export interface MaterialRecommendation {
  material: ReferenceMaterialView;
  matchScore: number;
  matchReasons: string[];
  suggestedFocus: string;
}

export interface MaterialsListResponse {
  items: ReferenceMaterialView[];
  total: number;
  stats: {
    total: number;
    byStatus: Record<string, number>;
    byTrack: Record<string, number>;
    bySource: Record<string, number>;
  };
}
