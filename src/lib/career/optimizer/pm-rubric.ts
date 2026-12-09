import type { RewriteDepth } from '../types';
import type { PromptPackOptions, PromptPackStages, PromptWritingGuard } from './types';

export const PLACEHOLDER_REGEX = /[\[【]建议核填[^\]】\r\n]{1,60}[\]】]/g;

export function findMetricPlaceholders(text: string): string[] {
  if (!text) return [];
  const matches = text.match(PLACEHOLDER_REGEX);
  return matches ? Array.from(new Set(matches.map((m) => m.trim()))) : [];
}

export function stripMetricPlaceholders(text: string): string {
  if (!text) return '';
  return text
    .replace(PLACEHOLDER_REGEX, '')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/[，,、；;]{2,}/g, (m) => m[0])
    .replace(/\s{2,}/g, ' ')
    .replace(/([，,、；;：:])\s*([。；;，,])/g, '$2')
    .replace(/^\s*[，,、；;]+/, '')
    .trim();
}

export interface RewriteDepthPreset {
  depth: RewriteDepth;
  label: string;
  shortLabel: string;
  uiLabel: string;
  uiHint: string;
  hint: string;
  badgeClass: string;
  defaultPrompt: string;
}

export const REWRITE_DEPTH_PRESETS: Record<RewriteDepth, RewriteDepthPreset> = {
  faithful: {
    depth: 'faithful',
    label: '1档 · 原貌精修',
    shortLabel: '原貌',
    uiLabel: '1档 · 润色字句',
    uiHint: '只顺语句、去 AI 套话，角色和数字 100% 保持原样',
    hint: '仅调语序/动词/去AI味，仅用原档校准术语；角色、阶段、数字 100% 锁定原句',
    badgeClass: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200',
    defaultPrompt: [
      '【1档 · 原貌精修】',
      '- 严格忠实于原句：仅优化语序、精炼动词、去除 AI 八股味。',
      '- 若挂载了「📘 项目原档」，仅允许用来校准专有名词和业务术语，不得补充原句未出现的动作或数字。',
      '- 原有角色边界（参与/协助 vs 主导）、交付阶段（原型/试点/上线）与全部数字 100% 锁定。',
    ].join('\n'),
  },
  enrich: {
    depth: 'enrich',
    label: '2档 · 素材扩写',
    shortLabel: '扩写',
    uiLabel: '2档 · 补充细节',
    uiHint: '从「📘我的项目底稿」补齐漏写的业务规则与交付细节，不编数字不拔高角色',
    hint: '从📘项目原档补齐漏写的业务卡点、规则边界、异常处理与验收；可借📙蓝本术语，禁编数字与拔高角色',
    badgeClass: 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200',
    defaultPrompt: [
      '【2档 · 素材扩写】',
      '- 重点从「📘 项目原档（verified_work）」提取原简历里漏写的真实业务卡点、规则校验逻辑、异常兜底处理与验收交付方式，把干瘪句扩展为立体扎实的过程描述。',
      '- 允许从「📙 升维蓝本」借用行业通用标准术语来对齐目标 JD，但蓝本里的他司指标或功能绝不可冒充本人业绩。',
      '- 红线不变：不拔高本人角色（参与≠主导），不篡改交付阶段，不虚构任何未在原句/原档出现的新数字。',
      '- 必须在 JSON 中输出 elaboratedPoints 数组，逐条说明从原档/材料中补全了哪几处细节。',
    ].join('\n'),
  },
  elevate: {
    depth: 'elevate',
    label: '3档 · 升维重构',
    shortLabel: '升维',
    uiLabel: '3档 · 拔高深度',
    uiHint: '参考「📙行业参考案例」重构高阶机制；缺数字用 [建议核填量级] 占位并生成面试备忘',
    hint: '允许嫁接📙升维蓝本高阶机制（规则引擎/评测集/状态机/人工闸门）重塑操盘深度；缺数字必须用[建议核填量级: XX%]占位并输出圆场底牌',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200',
    defaultPrompt: [
      '【3档 · 升维重构】',
      '- 允许以「📘 项目原档」与当前经历为骨架，把「📙 升维蓝本」中的高阶产品机制（如规则引擎抽象、黄金评测集与 Badcase 归因、灰度 A/B 校验、异常状态机与人工兜底闸门）自然嫁接到当前项目场景中，按资深/目标 JD 标杆重塑架构与闭环深度。',
      '- 严禁空洞 AI 八股文（禁用赋能/抓手/闭环等大词），必须写出具体处理对象、规则维度与运行载体。',
      '- 严禁暗中塞入无来源假数字或偷渡蓝本里他司的现成数字！若为支撑闭环需要量化区间，必须使用显式占位符（如 `[建议核填量级: XX%]` 或 `[建议核填: 核查时长变化]`），并在 elaboratedPoints 中高亮列出待核填点。',
      '- 必须输出 elaboratedPoints（列出嫁接/重构了哪几处机制与占位符说明）和 defenseTip（圆场底牌：明确说明对应哪份素材依据、真实底线在哪里，以及面试官深挖规则/异常/口径时的自然应答口径）。',
    ].join('\n'),
  },
};

export const DEFAULT_BANNED_WORDS: string[] = [
  '赋能',
  '抓手',
  '闭环',
  '沉淀',
  '矩阵',
  '生态',
  '维度',
  '深度',
  '全面',
  '显著提升',
  '有效推动',
  '充分展现',
  '旨在',
  '致力',
  '全链路',
  '高屋建瓴',
  '卓越',
  '进一步',
  '夯实',
  '助力',
  '不仅…而且…',
  '通过…实现了…',
];

export const DEFAULT_PREFERRED_VERBS: string[] = [
  '梳理',
  '搭建',
  '重构',
  '跑通',
  '核对',
  '排查',
  '定义',
  '设计',
  '推进',
  '对齐',
  '上线',
  '压降至',
  '拆分',
  '验证',
];

export const DEFAULT_WRITING_GUARD: PromptWritingGuard = {
  bannedWords: DEFAULT_BANNED_WORDS,
  preferredVerbs: DEFAULT_PREFERRED_VERBS,
  strictNoFabricatedMetric: true,
};

/**
 * 6 条证据归因与分母诚实度规则（提炼自 76 份 PM 公开简历拆解与口径审计）。
 */
export const EVIDENCE_ATTRIBUTION_RULES: string[] = [
  '平台盘子与个人改动分离：平台总用户、总资产或总交易额只作背景定语，禁止算作个人产出。',
  '双变量同变禁算伪百分比：频率（每季→每日）与耗时（数天→几分钟）或粒度同变时，并列陈述前后方式，不硬算节省比例。',
  '单点实测禁反推节省率：仅有新流程观测值（如 N 案例耗时）无旧流程基线时，只报实测值与交付物，不捏造提效百分比。',
  '规模 ≠ 表现 ≠ 终局：区分知识/素材规模、命中率/点击量与终端解决率或追回收入（查出口径错误≠追回，测试集需明标“项目测试集”）。',
  '缺转化写「卡点环节 → 机制规则 → 推进阶段」：写清物理/业务节点、设计的校验或兜底规则及真实进度（走访/原型/试点/PoC/上线）。',
  '中性实验与止损项目写决策价值：实验中性或建议终止时，按「原假设 → 验证结果 → 促成的策略转向/止损决定」成文。',
];

export const DEFAULT_PACK_OPTIONS: PromptPackOptions = {
  enableDeepReview: false,
  autoRetryOnSevereRisk: true,
  includeGlobalSkeleton: true,
  maxMaterials: 4,
  layoutStyle: 'cn_project',
};

export const DEFAULT_STAGE_PROMPTS: Required<PromptPackStages> = {
  select: [
    '先拆解目标岗位要求中的核心条件（主体动作、处理对象、交付产物、约束或指标）。',
    '优先从 <personal_evidence> 的已确认个人事实与本轮回答中检索真实依据；若发现未入选旧经历或同项目细节，优先补选最具体的条目。',
    '<company_reference_materials> 中的外部/专题案例仅用于提炼行业术语、业务视角与提问方向，绝对不能充当个人工作成绩。',
  ].join('\n'),
  clarify: [
    '仅当个人库中已有相关经历、但缺少“会实质改变职责边界或交付阶段”的 1 个决定性事实时，才提出追问。',
    '切勿机械索要 ROI 百分比！优先追问具体作业节点与核对表、口径比较单位（单站/单票/全网）、看板识别过的真实异常与后续决定，或项目真实进度（走访/原型/测试集/试点/上线）。',
    '每次只问 1 个具体、不带预设答案的中性问题；若事实已经足以支撑忠实改写，或完全无个人依据（应判为 gap），则不要追问。',
  ].join('\n'),
  rewrite: [
    '按「结果前置 / 真实动作 → 处理对象与关键规则/取舍 → 可核实交付物或已有量化结果」重写，句子干脆利落、有人味。',
    '三层量化与口径诚实原则：平台规模仅作定语并与个人改动分离；频率与粒度同时变化时直接并列前后方式不硬算百分比；缺数据时写清卡点环节、校验/兜底规则与真实交付阶段；中性实验写清原假设与策略转向。',
    '保留原有职责与交付边界（参与不改为主导，试点/方案/测试集不改为线上已验证），严禁直接照搬 JD 原句措辞。',
  ].join('\n'),
  review: [
    '作为挑剔且实干的招聘官，按以下 6 项清单逐条核查初稿：',
    '1. 流水账检查：是否写成“负责评审/画原型/跟进上线”等通用 JD 话术而缺少具体对象与交付物；',
    '2. 去 AI 味与工具脱节检查：是否残留禁用大词，或技能/工具名词与动作脱节；',
    '3. 数据与职权红线检查：是否出现无来源数字、把参与拔高为主导、把试点/研究拔高为已上线；',
    '4. 职级错位检查：参考全局简历骨架的年限与定位，避免资深岗写出初级执行感（或初级岗空喊战略）；',
    '5. 外部越界与照搬检查：是否把参考素材里的他人指标当成本人成果，或照搬 JD 原句；',
    '6. 口径与分母越界检查：是否把平台总盘子写成个人功劳、跨作业单位硬算百分比、把资料量/命中率冒充业务终局、或漏标测试集条件。',
  ].join('\n'),
  depthFaithful: REWRITE_DEPTH_PRESETS.faithful.defaultPrompt,
  depthEnrich: REWRITE_DEPTH_PRESETS.enrich.defaultPrompt,
  depthElevate: REWRITE_DEPTH_PRESETS.elevate.defaultPrompt,
};

export interface BuiltinPromptPackPreset {
  key: string;
  name: string;
  description: string;
  directionKey: string;
  isDefault: boolean;
  sortOrder: number;
  stages: PromptPackStages;
  writingGuard: PromptWritingGuard;
  options: PromptPackOptions;
}

export const BUILTIN_PROMPT_PACKS: BuiltinPromptPackPreset[] = [
  {
    key: 'pm_general_real',
    name: '实干去 AI 味（结果前置 STAR）',
    description: '默认推荐：去掉官话套话，先讲明确交付物或真实结果，再交代关键动作与依据，严格守住职责与数据边界。',
    directionKey: '',
    isDefault: true,
    sortOrder: 1,
    stages: {
      rewrite: [
        '采用「结果前置 STAR」写法：1 句话点清实际卡点或目标，重点写本人真实动作、关键判断与交付物，末尾保留经核实的量化对比（无数字则写交付范围与验证方式）。',
        '保留清晰的小标题（如有），去掉“赋能、闭环、抓手”等 AI 套话，像资深从业者自己手写的简历条。',
      ].join('\n'),
    },
    writingGuard: DEFAULT_WRITING_GUARD,
    options: { ...DEFAULT_PACK_OPTIONS, layoutStyle: 'cn_project' },
  },
  {
    key: 'pm_b2b_abstract',
    name: 'B 端 / 供应链（痛点—抽象—复用）',
    description: '源自高分 B 端/TMS/WMS/OMS/BMS 标本范式：突出规则引擎抽象、多方状态机、跨系统对账口径与交付周期压缩。',
    directionKey: 'b2b_pm',
    isDefault: false,
    sortOrder: 2,
    stages: {
      rewrite: [
        '按 B 端「业务痛点 → 规则/模型抽象（状态机、权限、计价/分账规则、异常兜底）→ 复用与提效结果」重组句子。',
        '突出具体系统对象（OMS/WMS/TMS/BMS/ERP/权限/对账）和边界治理逻辑，不写成笼统的“推进平台建设”。',
      ].join('\n'),
    },
    writingGuard: DEFAULT_WRITING_GUARD,
    options: { ...DEFAULT_PACK_OPTIONS, layoutStyle: 'cn_project' },
  },
  {
    key: 'pm_ai_eval',
    name: 'AI / Agent 产品（评测闭环与护栏）',
    description: '源自 AI PM 标本范式：告别“会用 Dify/LangChain”工具党堆砌，突出知识工程、评测集 Badcase 归因与人工闸门。',
    directionKey: 'ai_pm',
    isDefault: false,
    sortOrder: 3,
    stages: {
      rewrite: [
        '按 AI 产品「业务场景痛点 → 数据/切片/工作流设计与防幻觉人工护栏 → 评测集 Badcase 归因与可验证效果」组织表达。',
        '禁止只罗列大模型/框架工具名词，必须说明该工具解决了哪一步检索、准确率、延迟或人机协同卡点。',
      ].join('\n'),
  },
    writingGuard: DEFAULT_WRITING_GUARD,
    options: { ...DEFAULT_PACK_OPTIONS, layoutStyle: 'cn_project' },
  },
  {
    key: 'pm_xyz_concise',
    name: '极简高密度（Google X-Y-Z 一句话）',
    description: '源自大厂快扫与海外 Bullet 范式：2 行内用“实现了 [X]（由 [Y] 衡量），通过 [Z]”极限压缩，适合 1 页 A4 排版。',
    directionKey: 'b2c_pm',
    isDefault: false,
    sortOrder: 4,
    stages: {
      rewrite: [
        '采用高密度「Google X-Y-Z / 结果优先一句流」：用一句话直给「做了什么具体改变 [Z] → 影响什么范围或产出 [X/Y]」，大刀阔斧删掉铺垫与虚词。',
        '控制在 45~90 个汉字内，保留原句全部真实数字与核心专有名词。',
      ].join('\n'),
    },
    writingGuard: DEFAULT_WRITING_GUARD,
    options: { ...DEFAULT_PACK_OPTIONS, layoutStyle: 'global_bullet' },
  },
  {
    key: 'pm_senior_tradeoff',
    name: '资深视角（取舍依据与战略减法）',
    description: '源自资深/专家 PM 范式：突出为什么选 A 不选 B、跨方协同推进与止损减法，避免资深履历写成初级画原型。',
    directionKey: '',
    isDefault: false,
    sortOrder: 5,
    stages: {
      rewrite: [
        '重点交代“面对什么约束与分歧 → 做了哪项方案取舍或规则边界界定 → 如何推动研发/业务/风控落地并验证”。',
        '避免停留在“画了原型、写了 PRD、跟进测试”的初级执行描述；但严禁把参与/配合拔高为主导。',
      ].join('\n'),
    },
    writingGuard: DEFAULT_WRITING_GUARD,
    options: { ...DEFAULT_PACK_OPTIONS, enableDeepReview: true, layoutStyle: 'cn_project' },
  },
  {
    key: 'pm_ops_transition',
    name: '业务/场站转产品与具身（重口径与现场证据）',
    description: '源自一线场站/结算/售后转产品与具身标杆范式：不硬编 ROI 百分比，用结算对账节点、看板异常决策实例、现场作业约束与真实阶段（走访/原型/PoC/试点）立住专业度。',
    directionKey: '',
    isDefault: false,
    sortOrder: 6,
    stages: {
      clarify: [
        '优先按三类一线场景提炼硬证据，勿强问 ROI 百分比：',
        '1. 结算对账类：问清原来在哪个结算节点核对哪些数据、哪条考核口径需人工判断、设计的差异处理规则、最终由谁在什么周期实际使用；',
        '2. 看板稽核类：问清原角色找表痛点、看板识别过什么异常实例、看懂异常后做出了哪项具体决定；',
        '3. 场站转具身/AI：问清作业对象与物理环境约束、异常处理与验收任务、当前推进到走访/原型/实测/PoC/试点哪一步。',
      ].join('\n'),
      rewrite: [
        '忠实保留一线业务、结算核对、异常复盘与场站约束的真实细节，先写卡点与规则/动作，再写谁在用及所处阶段。',
        '核对频率与作业粒度同时变化时直接并列前后差异，不硬算节省百分比；无工时节省数据时用核实差异数、持续使用周期或已触发的业务决定作为证据；清晰区分真实上线与仿真/PoC/方案阶段。',
      ].join('\n'),
      review: [
        '核查业务/场站转产品写法：1) 现场职责与产品动作时间线是否清晰；2) 结算/看板是否给出具体对象与真实处理案例；3) 是否存在跨分母硬算百分比或仿真/测试集冒充生产量产。',
      ].join('\n'),
    },
    writingGuard: DEFAULT_WRITING_GUARD,
    options: { ...DEFAULT_PACK_OPTIONS, enableDeepReview: true, layoutStyle: 'cn_project' },
  },
];

export interface TrackMetricDictionaryEntry {
  trackKey: string;
  label: string;
  keywords: string[];
  metrics: string[];
  deliverables: string[];
  seniorityGuard: string;
  clarifyChain: string;
  attributionBoundary: string;
}

/**
 * 赛道指标、追问链与归因边界词典（提炼自多赛道 PM 样本拆解与口径审计）。
 * 仅用于「选材反查」与「单点追问/审稿提示」，严禁直接用于编造数据。
 */
export const PM_TRACK_METRICS: TrackMetricDictionaryEntry[] = [
  {
    trackKey: 'b2b_pm',
    label: '物流 / 供应链 / B端中台',
    keywords: ['物流', '供应链', '仓配', 'wms', 'tms', 'oms', 'bms', 'erp', '结算', '对账', '计费', '履约', '调度', '权限', 'saas'],
    metrics: ['满载率', '空驶率', '单仓 UPH', '库存周转天数', '跨区拆单率', 'OTD 准时交付率', '计费漏计率', '月结周期', '客户上线周期', '对账差错率'],
    deliverables: ['规则引擎配置表', '异常分类与兜底状态机', '多级分账与锁账幂等模型', '验收用例与试算报表'],
    seniorityGuard: '避免只写“负责系统迭代与画原型”，优先核实是否有非标需求抽象、状态机或计费/权限规则边界定义。',
    clarifyChain: '结算对账问“节点与核对表→判断口径→差异规则→使用角色与周期”；看板稽核问“找表痛点→识别过的真实异常→触发的业务决定”。',
    attributionBoundary: '对账频率（每季→每日）与单次耗时（数天→几分钟）同变时不硬算节省比例；单站/单票/全网分母必须写清；平台总客户数不等于个人业绩。',
  },
  {
    trackKey: 'ai_pm',
    label: 'AI / 大模型 / Agent',
    keywords: ['ai', '大模型', 'llm', 'rag', 'agent', '智能体', 'chatbi', '问数', 'prompt', 'aigc', '评测'],
    metrics: ['检索准确率', '忠实度(Faithfulness)', '幻觉率', '自动应答覆盖率', '人工复核占比', 'p95 响应延迟', 'Token/推理成本', 'Badcase 收敛率'],
    deliverables: ['黄金评测集(Golden Dataset)', '知识切片与混合检索策略', '人工复核闸门(HITL)流程', 'Prompt 与工具边界规范'],
    seniorityGuard: '忌空洞罗列 Dify/LangChain 等工具名，追问具体的切片策略、评测口径、Badcase 归因与人工兜底设计。',
    clarifyChain: '问清模型承担的任务、复盘过的具体错误类型（型号混淆/参数引错/规则歧义）、评测集或人工复核机制，以及离线测试/试点/生产条件。',
    attributionBoundary: '严格区分知识条目规模、检索命中率与最终故障解决率；项目测试集结果须明写“项目测试集”，无旧流程基线不反推节省比例。',
  },
  {
    trackKey: 'b2c_pm',
    label: 'C端增长 / 电商 / 内容',
    keywords: ['c端', '增长', '留存', '转化', '裂变', '电商', '交易', '营销', '推荐', '搜索', '内容', '社区', '策略', 'ecpm'],
    metrics: ['首日激活率', 'D1/D7/D30 留存', 'K-factor 裂变系数', 'CAC 获客成本', '加购-支付转化率', '客单价(AOV)', 'Search CVR', '无结果率'],
    deliverables: ['A/B 实验方案与置信度复盘', '漏斗分层归因诊断', '冷启动与防作弊拦截规则'],
    seniorityGuard: '避免只写“优化体验”，优先确认是否做过漏斗分层对比、A/B 实验或核心转化瓶颈取舍。',
    clarifyChain: '先问改动发生在买家/商家/引导哪个位置，再问对照基期、分流方式与实验结果是否改变了后续策略决定。',
    attributionBoundary: '商品校验、上架失败、转化与客单价分母不同，勿混算；中性实验如实写清“原假设→结果→策略转向依据”，不虚构涨幅。',
  },
  {
    trackKey: 'embodied_pm',
    label: '具身智能 / 机器人 / 仿真',
    keywords: ['具身', '机器人', '机械臂', 'vla', 'agv', 'amr', '仿真', '数字孪生', 'sim2real', '遥操作', '调度'],
    metrics: ['任务成功率', '路径规划耗时', '异常人工接管率', 'Sim2Real 迁移误差', '数采有效率', '单机节拍(Cycle Time)'],
    deliverables: ['作业场景安全边界规范', '遥操作数采与清洗闭环', '仿真评估指标体系'],
    seniorityGuard: '严格区分真实产线试点/量产与仿真/研究原型，绝不把仿真结果写成现场稳定交付。',
    clarifyChain: '追问具体作业对象、现场物理/安全约束、异常处理与验收任务，以及方案当前所处阶段（走访/原型/仿真实测/付费 PoC/试点）。',
    attributionBoundary: '概念验证合同额、销售线索额与客户正式部署量口径不同；自建作品/小车与企业真实项目分开归属，各代保留真实状态。',
  },
  {
    trackKey: 'hardware_pm',
    label: '智能硬件 / 车联 / IoT',
    keywords: ['硬件', 'iot', '车联', '座舱', '传感器', '分拣机', '安检', 'ota', 'bom', 'evt', 'dvt', 'pvt', '量产'],
    metrics: ['首次配网成功率', '语音渗透率', 'OTA 一次成功率', 'BOM 成本降幅', 'DOA 售后率', '操作步数压缩'],
    deliverables: ['软硬件接口/通信矩阵定义', 'EVT/DVT/PVT 量产验证清单', '现场故障诊断与降级预案'],
    seniorityGuard: '明确自己在规划、联调、现场交付中的实际边界，区分售前方案验证与正式量产 SOP。',
    clarifyChain: '问清设备、软件与现场环境间哪个接口卡住（安装/标定/直连系统）、做过几类现场验证或是否形成部门标准。',
    attributionBoundary: '内部配置上线耗时与客户量产周期各有起止点，勿混为一谈；概念验证、现场演示与批量出货状态必须写清。',
  },
  {
    trackKey: 'fintech_data',
    label: '金融支付 / 数据中台',
    keywords: ['支付', '清结算', '风控', '拒付', '数据中台', 'metric', '指标体系', 'bi', '埋点'],
    metrics: ['对账自动化率', '支付成功率', '拒付率(Chargeback)', '误杀率(FPR)', '口径不一致率', '异动定位时效', '自助取数占比'],
    deliverables: ['复式记账/对账平账模型', '原子/派生指标语义字典', '分层风控策略规则'],
    seniorityGuard: '写清风控与转化、自动化与合规之间的权衡依据，不把他人报表误算为全公司指标治理。',
    clarifyChain: '问清是查明数据口径错误、优化操作步数还是接入新通道/机构，以及后续谁使用该规则或标准口径。',
    attributionBoundary: '查明收入口径错误并立规范 ≠ 直接追回收入；平台总交易额不代表个人减损，需严格界定动作与结果边界。',
  },
];

export function matchTrackDictionaries(queryText: string, directionKey?: string): TrackMetricDictionaryEntry[] {
  const lower = queryText.toLowerCase();
  const scored = PM_TRACK_METRICS.map((entry) => {
    let score = directionKey && entry.trackKey === directionKey ? 4 : 0;
    for (const kw of entry.keywords) {
      if (lower.includes(kw)) score += 2;
    }
    return { entry, score };
  }).filter((item) => item.score > 0);

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 2).map((s) => s.entry);
}

const STYLE_JD_RULES: Array<{
  packKey: string;
  label: string;
  keywords: string[];
}> = [
  {
    packKey: 'pm_ai_eval',
    label: 'AI / Agent 评测闭环与护栏',
    keywords: [
      'ai',
      'llm',
      '大模型',
      'agent',
      '智能体',
      'rag',
      '评测',
      'badcase',
      'prompt',
      'fde',
      '多模态',
      'aigc',
      '算法产品',
      '知识库',
      '工作流编排',
      'copilot',
      'langchain',
      'dify',
    ],
  },
  {
    packKey: 'pm_ops_transition',
    label: '业务/场站转产品与具身',
    keywords: [
      '具身',
      '机器人',
      '机械臂',
      'vla',
      '场站',
      '园区',
      '产线',
      '现场交付',
      '现场实施',
      '结算对账',
      '稽核',
      '一线业务',
      '售后转',
      '业务转',
      'poc',
      'sim2real',
      '遥操作',
    ],
  },
  {
    packKey: 'pm_b2b_abstract',
    label: 'B 端 / 供应链痛点抽象与复用',
    keywords: [
      'b端',
      'to b',
      'tob',
      'saas',
      'erp',
      'wms',
      'tms',
      'oms',
      'bms',
      '供应链',
      '物流',
      '中台',
      '清分',
      '结算',
      '财务',
      '权限',
      '状态机',
      '计价',
      '履约',
      '调度',
      '仓储',
      '台账',
      '账单',
      'saas系统',
    ],
  },
  {
    packKey: 'pm_senior_tradeoff',
    label: '资深视角取舍与战略减法',
    keywords: [
      '总监',
      '专家',
      '负责人',
      '首席',
      '高级产品',
      '资深产品',
      'p7',
      'p8',
      '战略',
      '商业化',
      '从0到1',
      '0-1',
      '产品架构',
      '复杂取舍',
    ],
  },
  {
    packKey: 'pm_xyz_concise',
    label: '极简高密度 Google X-Y-Z',
    keywords: [
      '外企',
      'english',
      'global',
      '出海',
      '国际化',
      'c端',
      'toc',
      '增长',
      '用户产品',
      'ab test',
      '留存',
      '转化率',
      '海外',
    ],
  },
];

/**
 * Pure deterministic matcher recommending one of the 6 built-in PM prompt packs
 * for a target job based on title (+3 per hit) and JD (+1 per hit). Safe for both server and browser bundles.
 */
export function recommendPromptPackKeyForJob(job: {
  title?: string;
  company?: string;
  jd?: string;
}): { packKey: string; reason: string } {
  const titleLower = `${job.title ?? ''} ${job.company ?? ''}`.toLowerCase();
  const jdLower = (job.jd ?? '').toLowerCase();

  let bestPackKey = 'pm_general_real';
  let bestScore = 0;
  let bestHits: string[] = [];

  for (const rule of STYLE_JD_RULES) {
    let score = 0;
    const matchedKeywords: string[] = [];
    for (const kw of rule.keywords) {
      let hit = false;
      if (titleLower.includes(kw)) {
        score += 3;
        hit = true;
      }
      if (jdLower.includes(kw)) {
        score += 1;
        hit = true;
      }
      if (hit) matchedKeywords.push(kw);
    }
    if (score > bestScore) {
      bestScore = score;
      bestPackKey = rule.packKey;
      bestHits = matchedKeywords;
    }
  }

  if (bestScore < 2) {
    return {
      packKey: 'pm_general_real',
      reason: '通用岗位默认采用「实干去 AI 味（结果前置 STAR）」',
    };
  }

  const matchedLabel =
    STYLE_JD_RULES.find((r) => r.packKey === bestPackKey)?.label ?? bestPackKey;
  return {
    packKey: bestPackKey,
    reason: `命中「${bestHits.slice(0, 3).join(' / ')}」→ ${matchedLabel}`,
  };
}
