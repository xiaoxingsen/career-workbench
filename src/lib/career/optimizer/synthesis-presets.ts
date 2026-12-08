import type { BuiltinSynthesisScaleId, SynthesisStrategyDefinition } from '../types';

export const BUILTIN_SYNTHESIS_STRATEGIES: SynthesisStrategyDefinition[] = [
  {
    id: 'faithful',
    name: '稳健写实',
    shortLabel: '稳健',
    description: '工作经历严格基于底稿原要点精炼；项目经历优先重组亲历项目素材，行业参考仅校准术语。',
    builtin: true,
    workPolicyPrompt:
      '【工作经历策略：稳健写实】每段工作/实习经历的「公司名称、岗位头衔、在职时间」绝对锁死；名下要点须忠实围绕传入的 originalBullets 精炼与结构化（3~5 条），仅可吸收高相关 📘亲历项目底稿 补充同一雇主周期内的真实协同动作，不跨库植入新业务专项。',
    projectPolicyPrompt:
      '【项目经历策略：稳健写实】优先融合 📘亲历项目底稿 与原项目经历提炼 2~3 段匹配目标 JD 的项目（3~4 条递进要点），🧩/📙 行业参考素材主要用于校准专业术语与表达框架，不将未验证外部架构强行嫁接为线上战绩。',
  },
  {
    id: 'graft',
    name: '进取嫁接（推荐）',
    shortLabel: '嫁接',
    description: '真实公司/时间/头衔硬壳锁死防背调；允许将亲历素材与行业方案切片跨库嫁接进真实在职公司要点，并全新拼接高匹配项目经历。',
    builtin: true,
    workPolicyPrompt:
      '【工作经历策略：硬壳锁死 + 跨库嫁接】每段工作/实习经历的「公司名称、岗位头衔、在职时间」100% 绝对锁死保留（严禁修改雇主名称或编造新公司名）；在此真实硬壳内，允许把 📘亲历项目底稿、🧩业务方案素材 与 📙行业参考 中的高匹配产品模块、状态机规则、异常处理与协同闭环，自然嫁接重组为该在职公司名下的核心工作要点（每段 3~5 条「小标题：正文」），不必局限于 originalBullets 的旧措辞。严禁把参考素材中的外部第三方竞品公司名写成候选人自己的就职公司。',
    projectPolicyPrompt:
      '【项目经历策略：跨素材融合拼接】打通履历底稿 + 📘亲历素材 + 🧩业务方案切片 + 📙行业/标杆方案参考，围绕目标 JD 痛点全新综合拼接 2~3 段高匹配项目经历（header 必须为「项目名称｜担任角色｜YYYY.MM–YYYY.MM」或「项目名称｜担任角色｜近期专项」；每段 3~4 条按「场景痛点与需求定义 → 核心架构与规则边界 → 协同落地与量化结果」递进）。鼓励融合多篇参考素材的专业流程与规则细节，绝不能每篇素材机械写 1 条，也绝不能照搬外部竞品公司名作雇主。',
  },
  {
    id: 'reconstruct',
    name: '深度重构',
    shortLabel: '重构',
    description: '硬壳同样锁死，但彻底摆脱底稿旧要点束缚，完全按目标 JD 从全库素材重新排布各段工作重心与全新项目矩阵。',
    builtin: true,
    workPolicyPrompt:
      '【工作经历策略：硬壳锁死 + JD 导向深度重构】教育背景与每段工作/实习经历的「公司名称、岗位头衔、在职时间」100% 锁死不改；名下职责要点彻底摆脱 originalBullets 的原句束缚，围绕目标 JD 的核心胜任力，从 📘亲历素材、🧩业务方案切片与 📙行业参考 中提取最匹配的标准产品职责、数据口径治理、AI/自动化工作流设计与落地机制，重新配置各段在职公司的业务侧重（每段 3~5 条「小标题：正文」）。严禁把参考资料里的外部第三方公司名或虚假头衔写入履历。',
    projectPolicyPrompt:
      '【项目经历策略：目标导向全库新拼】以目标岗位 JD 的核心考察维度为骨架，从已召回的 📘/🧩/📙 多源素材与底稿业务域中跨库提炼 2~3 段结构化重磅项目经历，明确写出角色分工、规则护栏、状态机/算法/评测机制与落地闭环结果，缺失实测数字时用合理行业参考值填入正文并逐一登记到 metricsToVerify 供候选人核对。',
  },
];

export const DEFAULT_SYNTHESIS_SCALE_ID: BuiltinSynthesisScaleId = 'graft';

export function resolveSynthesisStrategy(
  scaleId?: string | null,
  customStrategies: SynthesisStrategyDefinition[] = [],
): SynthesisStrategyDefinition {
  const cleanId = (scaleId ?? '').trim() || DEFAULT_SYNTHESIS_SCALE_ID;
  const customMatch = customStrategies.find((s) => s.id === cleanId);
  if (customMatch) return customMatch;
  const builtinMatch = BUILTIN_SYNTHESIS_STRATEGIES.find((s) => s.id === cleanId);
  if (builtinMatch) return builtinMatch;
  return BUILTIN_SYNTHESIS_STRATEGIES.find((s) => s.id === DEFAULT_SYNTHESIS_SCALE_ID) ?? BUILTIN_SYNTHESIS_STRATEGIES[1];
}

export function listAllSynthesisStrategies(
  customStrategies: SynthesisStrategyDefinition[] = [],
): SynthesisStrategyDefinition[] {
  const map = new Map<string, SynthesisStrategyDefinition>();
  for (const s of BUILTIN_SYNTHESIS_STRATEGIES) {
    map.set(s.id, s);
  }
  for (const c of customStrategies) {
    if (c && c.id && c.name) {
      map.set(c.id, { ...c, builtin: false });
    }
  }
  return Array.from(map.values());
}
