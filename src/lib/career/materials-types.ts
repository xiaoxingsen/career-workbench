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
    pitchHint: '突出业务口径定义、防幻觉规则护栏、人工复核闸门与可验证的场景提效',
    evidenceGuide: '写清模型承担的具体任务、典型错误类型（如型号混淆/参数引错/口径歧义）、评测集或人工复核机制，明确区分项目测试集、内部试点与线上生产条件。',
    sortOrder: 1,
  },
  {
    key: 'embodied_pm',
    name: '具身智能产品经理',
    trackTag: '具身智能',
    focusKeywords: ['具身智能', '具身', '机器人', '机械臂', '灵巧手', 'VLA', 'AGV', 'AMR', '仿真', '数字孪生', 'Sim2Real', '运动控制'],
    prioritySkills: ['VLA与感知-规划-控制链路', '遥操作数采与清洗闭环', '数字孪生仿真评估', '机器人本体参数与安全冗余'],
    pitchHint: '突出真实作业场景约束、仿真与控制技术底座、系统架构与现场安全边界设计',
    evidenceGuide: '从具体现场作业对象、物理环境约束、异常处理和验收任务切入；分别写清现场走访、仿真验证、原型演示、付费 PoC 或试点的真实进度，不把仿真当量产。',
    sortOrder: 2,
  },
  {
    key: 'b2b_pm',
    name: 'B端软件产品经理',
    trackTag: 'B端软件',
    focusKeywords: ['B端', 'OMS', 'WMS', 'TMS', 'ERP', 'SRM', '结算', '对账', '看板', 'BI', '工作流', '权限', '供应链', '规则引擎'],
    prioritySkills: ['RBAC与行级数据权限', '复杂状态机与锁账幂等', '指标口径字典与异常下钻', 'ToB交付验收与ROI闭环'],
    pitchHint: '突出多源台账治理、复杂计费/清分/审批规则引擎设计、跨系统对账一致性与跨部门落地闭环',
    evidenceGuide: '交代作业发生在哪个业务节点、涉及哪些角色与系统；用订单状态切换、跨组织结算校验、对账频率与粒度变化（单站/单票/全网）或看板触发的真实异常决策作证据，区分平台总盘子与个人改动。',
    sortOrder: 3,
  },
  {
    key: 'b2c_pm',
    name: 'C端软件产品经理',
    trackTag: 'C端软件',
    focusKeywords: ['C端', '小程序', 'APP', '增长', '营销', '留存', '转化', '用户体验', '交互', '埋点', '推荐', '查单', '客服'],
    prioritySkills: ['AARRR漏斗与留存分析', 'A/B实验与防作弊机制', '高保真交互原型与走查', '游戏化激励与触达设计'],
    pitchHint: '突出用户路径分析、增长实验与交互体验优化，以及可验证的转化与留存指标',
    evidenceGuide: '先写改动发生在哪一端流程（买家/商家/引导），给出对照基期或分流比例；中性实验结果同样可写“原假设 → 验证结果 → 促成的策略转向”。',
    sortOrder: 4,
  },
  {
    key: 'hardware_pm',
    name: '硬件产品经理',
    trackTag: '硬件产品',
    focusKeywords: ['硬件', '设备', '传感器', '分拣机', '安检', 'IoT', '冷链', '底盘', 'IMU', '算力', '产线', '机械', '自动化设备'],
    prioritySkills: ['EVT/DVT/PVT硬件量产流程', 'BOM成本与供应链选型', '软硬件联调与OTA诊断', '安规与可靠性测试标准'],
    pitchHint: '突出一线物理场景痛点、软硬件集成与跨端联调经验、工程验证与安全边界意识',
    evidenceGuide: '说明物理安装、标定、连接或制造约束（如设备直连 MES），把内部配置耗时与客户量产周期分开叙述，写清工程验证、现场演示或部门标准采纳结果。',
    sortOrder: 5,
  },
];

export type RolePackKey = 'pm' | 'engineering' | 'data_ai' | 'operations' | 'general';

export interface RolePackPreset {
  key: RolePackKey;
  label: string;
  desc: string;
  directions: DirectionPreset[];
}

export const ROLE_PACK_PRESETS: RolePackPreset[] = [
  {
    key: 'pm',
    label: '产品与项目类',
    desc: '覆盖 AI 产品、B端/SaaS、C端增长、具身智能与软硬件结合方向',
    directions: BUILTIN_DIRECTION_PRESETS,
  },
  {
    key: 'engineering',
    label: '技术研发类',
    desc: '覆盖后端架构、前端全栈、AI 应用研发与测试/客户端方向',
    directions: [
      {
        key: 'pack_engineering_backend',
        name: '后端 / 架构研发工程师',
        trackTag: '后端研发',
        focusKeywords: ['Java', 'Go', 'Python', '微服务', '分布式', '高并发', 'Redis', 'Kafka', 'MySQL', 'Kubernetes'],
        prioritySkills: ['分布式事务与幂等设计', '高并发缓存与分库分表', '服务治理与可观测性', 'SQL慢查询与JVM/GC调优'],
        pitchHint: '突出高并发架构演进、稳定性SLA提升、延迟/成本压降与疑难故障排障',
        evidenceGuide: '写清系统吞吐/QPS量级、瓶颈定位手段、关键技术选型取舍与压测/线上可观测指标变化。',
        sortOrder: 11,
      },
      {
        key: 'pack_engineering_frontend',
        name: '前端 / 全栈研发工程师',
        trackTag: '前端全栈',
        focusKeywords: ['React', 'Next.js', 'TypeScript', 'Vue', 'Node.js', '工程化', '性能优化', '微前端', 'Canvas', 'SSR'],
        prioritySkills: ['首屏LCP与包体积优化', '复杂状态管理与富交互', '前端工程化与CI/CD', '跨端适配与组件库沉淀'],
        pitchHint: '突出复杂交互架构、Core Web Vitals 性能指标优化与工程化提效成果',
        evidenceGuide: '明确优化前后加载耗时、渲染帧率或构建时长变化，说明组件复用边界与异常监控手段。',
        sortOrder: 12,
      },
      {
        key: 'pack_engineering_ai_app',
        name: 'AI 应用 / 大模型研发工程师',
        trackTag: 'AI应用研发',
        focusKeywords: ['Agent', 'RAG', 'LangChain', 'LLM', '向量检索', 'FunctionCalling', 'Python', 'FastAPI', 'vLLM', 'Prompt'],
        prioritySkills: ['RAG混合检索与重排架构', 'Agent工具编排与并发控制', '推理延迟与Token成本优化', '自动化评测集与回归管线'],
        pitchHint: '突出大模型工程化落地、检索准确率与延迟优化、幻觉护栏与线上稳定性',
        evidenceGuide: '区分离线评测集召回率与线上真实响应延迟/采纳率，写清工具失败重试与降级策略。',
        sortOrder: 13,
      },
      {
        key: 'pack_engineering_qa',
        name: '测试开发 / 质量保障工程师',
        trackTag: '测试开发',
        focusKeywords: ['自动化测试', 'Pytest', 'Playwright', 'CI/CD', '性能压测', 'JMeter', '精准测试', 'Mock', '质量门禁'],
        prioritySkills: ['接口与UI自动化框架', '全链路性能压测定位', '发布质量门禁与灰度监控', 'Mock平台与测试数据构造'],
        pitchHint: '突出测试左移与质量门禁体系、回归耗时缩短与线上逃逸缺陷率下降',
        evidenceGuide: '写清自动化覆盖范围、单次回归时间变化以及拦住的关键线上故障类型。',
        sortOrder: 14,
      },
    ],
  },
  {
    key: 'data_ai',
    label: '数据与算法类',
    desc: '覆盖大模型/机器学习算法、数据分析/BI 与数据工程方向',
    directions: [
      {
        key: 'pack_data_ai_algo',
        name: '大模型 / 算法工程师',
        trackTag: '算法研发',
        focusKeywords: ['PyTorch', 'Transformer', 'SFT', 'RLHF', 'LoRA', '多模态', '推荐系统', 'NLP', 'CV', '深度学习'],
        prioritySkills: ['模型微调与对齐(SFT/DPO)', '特征工程与样本构造', '离线/在线AB实验归因', '模型量化与推理加速'],
        pitchHint: '突出问题建模抽象、基线对比增益、消融实验结论与线上效果归因',
        evidenceGuide: '明确数据集规模、Baseline 对比指标与显著性，写清离线收益如何转化为线上核心指标。',
        sortOrder: 21,
      },
      {
        key: 'pack_data_ai_analyst',
        name: '数据分析 / 商业分析师',
        trackTag: '数据分析',
        focusKeywords: ['SQL', 'Python', 'BI', 'A/B测试', '归因分析', '指标体系', '漏斗分析', 'Tableau', '用户画像', '预测'],
        prioritySkills: ['多维指标口径设计与异动归因', 'A/B实验样本量与显著性检验', '经营复盘与增长策略输出', '自动化报表与自助BI看板'],
        pitchHint: '突出业务异动定位、实验科学归因与分析结论促成的真实策略或预算调整',
        evidenceGuide: '说明分析对应的具体业务决策、前后口径定义，以及策略落地后的对照复盘结果。',
        sortOrder: 22,
      },
      {
        key: 'pack_data_ai_engineer',
        name: '数据仓库 / 数据开发工程师',
        trackTag: '数据工程',
        focusKeywords: ['Spark', 'Flink', 'Hive', 'ClickHouse', 'Kafka', 'Airflow', 'ETL', '实时数仓', '数据治理', 'Doris'],
        prioritySkills: ['流批一体实时数仓架构', '数据倾斜治理与成本优化', '数据血缘与质量稽核告警', '维度建模与指标中台'],
        pitchHint: '突出海量数据链路稳定性、任务耗时/存储成本压降与核心报表零差错',
        evidenceGuide: '给出表量级、任务 SLA 提前幅度或集群资源节省比例，说明稽核监控如何兜底数据口径。',
        sortOrder: 23,
      },
    ],
  },
  {
    key: 'operations',
    label: '运营、市场与职能类',
    desc: '覆盖产品运营/增长、商业化解决方案与项目管理 PMO 方向',
    directions: [
      {
        key: 'pack_operations_growth',
        name: '产品运营 / 用户增长',
        trackTag: '用户运营',
        focusKeywords: ['用户增长', '私域运营', '内容运营', '活动策划', 'LTV', '留存', '转化率', '分层触达', 'SOP'],
        prioritySkills: ['用户生命周期分层与召回', '高转化活动玩法与落地SOP', '内容矩阵与渠道ROI复盘', '客诉闭环与口碑拉新'],
        pitchHint: '突出人群分层策略、低成本拉新/召回实验与可直接复用的增长 SOP',
        evidenceGuide: '写清实验对照组与基期，区分单次活动峰值和长期留存变化。',
        sortOrder: 31,
      },
      {
        key: 'pack_operations_solution',
        name: '商业化 / 解决方案顾问',
        trackTag: '解决方案',
        focusKeywords: ['解决方案', '售前', '招投标', '行业洞察', '客单价', '客户成功', '续费', 'POC', '商机转化'],
        prioritySkills: ['大客户痛点诊断与方案宣讲', 'POC 边界把控与验收交付', '跨团队资源协调与招投标', '续费增购与健康度预警'],
        pitchHint: '突出复杂客户需求拆解、标杆案例签单/复购推进与跨部门协同交付效率',
        evidenceGuide: '区分个人推进的关键签单节点与公司整体体量，写清客户诉求与方案取舍。',
        sortOrder: 32,
      },
      {
        key: 'pack_operations_pmo',
        name: '项目管理 / PMO',
        trackTag: '项目管理',
        focusKeywords: ['项目管理', 'PMP', '敏捷', 'Scrum', '里程碑', '风险控制', '跨团队协同', '研发效能', '交付'],
        prioritySkills: ['多线并行排期与关键路径管理', '风险预警与阻塞升级机制', '敏捷迭代与研发效能度量', '跨部门RACI职责对齐'],
        pitchHint: '突出复杂多团队项目的按期交付率、关键阻塞化解与协作流程规范化',
        evidenceGuide: '写清项目团队规模、关键里程碑卡点及具体风险纠偏动作。',
        sortOrder: 33,
      },
    ],
  },
  {
    key: 'general',
    label: '通用求职（不限行业）',
    desc: '适合快速起步或跨行业投递，再结合简历自动识别关键词',
    directions: [
      {
        key: 'pack_general_primary',
        name: '核心目标岗位',
        trackTag: '通用方向',
        focusKeywords: ['核心业务', '流程优化', '跨团队协作', '数据分析', '项目管理', '交付落地', '结果闭环'],
        prioritySkills: ['业务问题拆解与推进', '数据驱动复盘能力', '跨部门沟通与资源对齐', '文档沉淀与标准制定'],
        pitchHint: '突出实际承担的核心职责、解决的具体业务难题、关键协同过程与可核验结果',
        evidenceGuide: '聚焦真实工作场景、处理对象、采取的具体动作以及可观测的阶段成果。',
        sortOrder: 41,
      },
      {
        key: 'pack_general_backup',
        name: '备选发展方向',
        trackTag: '备选方向',
        focusKeywords: ['AI提效', '自动化工具', '复盘总结', '标准SOP', '客户服务', '效率提升'],
        prioritySkills: ['AI 工具辅助提效落地', '流程梳理与规范化建设'],
        pitchHint: '强调可迁移能力（分析、沟通、工具落地与推进力）与新领域的快速上手证明',
        evidenceGuide: '突出可跨行业迁移的方法论与真实交付物。',
        sortOrder: 42,
      },
    ],
  },
];

export function getDirectionEvidenceGuide(directionKey: string): string {
  const found =
    BUILTIN_DIRECTION_PRESETS.find((d) => d.key === directionKey) ??
    ROLE_PACK_PRESETS.flatMap((pack) => pack.directions).find((d) => d.key === directionKey);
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
    label: '📘 我的项目底稿',
    shortLabel: '📘项目底稿',
    icon: '📘',
    badgeClass: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200',
    desc: '本人亲历项目的文档/周报/方案/数据表（真实细节，可用于 2 档补充细节）',
  },
  domain_study: {
    label: '📙 行业参考案例',
    shortLabel: '📙参考案例',
    icon: '📙',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
    desc: '行业拆解/公司内训/标杆方案（可借专业术语或在 3 档拔高深度时参考机制）',
  },
  portfolio_case: {
    label: '📙 方案作品集',
    shortLabel: '📙作品集案例',
    icon: '📙',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
    desc: '个人方案作品集或竞品重构稿（可借鉴机制设计或在 3 档拔高深度时嫁接闭环）',
  },
  unassigned: {
    label: '🧩 业务/方案素材',
    shortLabel: '🧩方案素材',
    icon: '🧩',
    badgeClass: 'border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200',
    desc: '批量导入或未单独分类的业务/方案切片，可参与跨素材融合拼接项目与职责要点',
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
  /** Materials bound to resume facts or groups outside the requested page. */
  linkedOutsidePage?: ReferenceMaterialView[];
  items: ReferenceMaterialView[];
  total: number;
  stats: {
    total: number;
    byStatus: Record<string, number>;
    byTrack: Record<string, number>;
    bySource: Record<string, number>;
  };
}

export type MaterialBindingStrictness = 'strict' | 'balanced' | 'broad';

export interface MaterialBindingCandidate {
  material: ReferenceMaterialView;
  matchScore: number;
  matchReasons: string[];
  suggestedPositioning: MaterialPositioning;
  roleReason: string;
  defaultChecked: boolean;
}

export interface GroupMaterialRecommendation {
  section: string;
  group: string;
  headerText: string;
  bulletCount: number;
  existingLinkedCount: number;
  candidates: MaterialBindingCandidate[];
}

export interface RecommendMasterMaterialsResponse {
  strictness: MaterialBindingStrictness;
  groups: GroupMaterialRecommendation[];
  totalRecommendedCount: number;
  unboundMaterialCount: number;
  refinedByAi?: boolean;
}
