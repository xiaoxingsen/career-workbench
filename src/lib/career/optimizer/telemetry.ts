import type { LanguageModelUsage } from 'ai';

export interface ModelPricingRate {
  /** 输入（未命中缓存）单价：元 / 1M tokens */
  inputPer1MCny: number;
  /** 输入（命中缓存）单价：元 / 1M tokens */
  cacheHitInputPer1MCny: number;
  /** 输出（含思考推理 tokens）单价：元 / 1M tokens */
  outputPer1MCny: number;
  /** 规则显示名称 */
  label: string;
  /** 是否为未精确匹配模型时的通用参考价 */
  isFallback?: boolean;
}

export interface CustomModelPricingOverride {
  inputPer1MCny: number;
  cacheHitInputPer1MCny: number;
  outputPer1MCny: number;
}

export type CustomPricingMap = Record<string, CustomModelPricingOverride>;

export interface HolisticTelemetrySnapshot {
  provider?: string;
  modelId?: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheHitTokens: number;
  /** 0..1 */
  cacheHitRate: number;
  tokensPerSecond: number;
  durationMs: number;
  ttftMs?: number;
  estimatedCostCny: number;
  pricingLabel: string;
  isExactUsage: boolean;
}

export interface ModelPricingPresetEntry {
  id: string;
  match: (normalizedModelId: string) => boolean;
  rate: ModelPricingRate;
}

/**
 * 内置主流模型参考定价（人民币 元 / 百万 tokens）。
 * 海外按 1 USD ≈ 7.25 CNY 折算；用户也可在界面中通过“自定义单价”覆盖任意模型或中转站价格。
 */
export const BUILTIN_MODEL_PRICING_PRESETS: ModelPricingPresetEntry[] = [
  {
    id: 'deepseek-reasoner',
    match: (m) => m.includes('deepseek-reasoner') || m.includes('deepseek-r1'),
    rate: {
      inputPer1MCny: 4.0,
      cacheHitInputPer1MCny: 1.0,
      outputPer1MCny: 16.0,
      label: 'DeepSeek-R1 标准价',
    },
  },
  {
    id: 'deepseek-chat',
    match: (m) => m.includes('deepseek-chat') || m.includes('deepseek-v3') || m.startsWith('deepseek'),
    rate: {
      inputPer1MCny: 2.0,
      cacheHitInputPer1MCny: 0.5,
      outputPer1MCny: 8.0,
      label: 'DeepSeek-V3 标准价',
    },
  },
  {
    id: 'gpt-4o-mini',
    match: (m) => m.includes('gpt-4o-mini'),
    rate: {
      inputPer1MCny: 1.09,
      cacheHitInputPer1MCny: 0.54,
      outputPer1MCny: 4.35,
      label: 'GPT-4o mini 折算价',
    },
  },
  {
    id: 'gpt-4o',
    match: (m) => m.includes('gpt-4o'),
    rate: {
      inputPer1MCny: 18.13,
      cacheHitInputPer1MCny: 9.06,
      outputPer1MCny: 72.5,
      label: 'GPT-4o 折算价',
    },
  },
  {
    id: 'gpt-4.1-nano',
    match: (m) => m.includes('gpt-4.1-nano'),
    rate: {
      inputPer1MCny: 0.73,
      cacheHitInputPer1MCny: 0.18,
      outputPer1MCny: 2.9,
      label: 'GPT-4.1 nano 折算价',
    },
  },
  {
    id: 'gpt-4.1-mini',
    match: (m) => m.includes('gpt-4.1-mini'),
    rate: {
      inputPer1MCny: 2.9,
      cacheHitInputPer1MCny: 0.73,
      outputPer1MCny: 11.6,
      label: 'GPT-4.1 mini 折算价',
    },
  },
  {
    id: 'gpt-4.1',
    match: (m) => m.includes('gpt-4.1'),
    rate: {
      inputPer1MCny: 14.5,
      cacheHitInputPer1MCny: 3.63,
      outputPer1MCny: 58.0,
      label: 'GPT-4.1 折算价',
    },
  },
  {
    id: 'openai-o-mini',
    match: (m) => m.includes('o3-mini') || m.includes('o4-mini') || m.includes('o1-mini'),
    rate: {
      inputPer1MCny: 7.98,
      cacheHitInputPer1MCny: 3.99,
      outputPer1MCny: 31.9,
      label: 'OpenAI o-mini 折算价',
    },
  },
  {
    id: 'claude-haiku',
    match: (m) => m.includes('claude') && m.includes('haiku'),
    rate: {
      inputPer1MCny: 5.8,
      cacheHitInputPer1MCny: 0.58,
      outputPer1MCny: 29.0,
      label: 'Claude Haiku 折算价',
    },
  },
  {
    id: 'claude-sonnet',
    match: (m) => m.includes('claude') && m.includes('sonnet'),
    rate: {
      inputPer1MCny: 21.75,
      cacheHitInputPer1MCny: 2.18,
      outputPer1MCny: 108.75,
      label: 'Claude Sonnet 折算价',
    },
  },
  {
    id: 'gemini-2.5-pro',
    match: (m) => m.includes('gemini-2.5-pro') || m.includes('gemini-pro'),
    rate: {
      inputPer1MCny: 9.06,
      cacheHitInputPer1MCny: 2.27,
      outputPer1MCny: 72.5,
      label: 'Gemini 2.5 Pro 折算价',
    },
  },
  {
    id: 'gemini-flash',
    match: (m) => m.includes('gemini') && m.includes('flash'),
    rate: {
      inputPer1MCny: 1.09,
      cacheHitInputPer1MCny: 0.27,
      outputPer1MCny: 4.35,
      label: 'Gemini Flash 折算价',
    },
  },
  {
    id: 'qwen-max',
    match: (m) => m.includes('qwen') && m.includes('max'),
    rate: {
      inputPer1MCny: 2.4,
      cacheHitInputPer1MCny: 0.96,
      outputPer1MCny: 9.6,
      label: '通义千问 Max 标准价',
    },
  },
  {
    id: 'qwen-plus',
    match: (m) => m.includes('qwen'),
    rate: {
      inputPer1MCny: 0.8,
      cacheHitInputPer1MCny: 0.32,
      outputPer1MCny: 2.0,
      label: '通义千问 Plus 标准价',
    },
  },
  {
    id: 'glm-4',
    match: (m) => m.includes('glm-4') || m.includes('glm-z'),
    rate: {
      inputPer1MCny: 5.0,
      cacheHitInputPer1MCny: 1.25,
      outputPer1MCny: 5.0,
      label: '智谱 GLM-4 标准价',
    },
  },
  {
    id: 'moonshot',
    match: (m) => m.includes('moonshot') || m.includes('kimi'),
    rate: {
      inputPer1MCny: 12.0,
      cacheHitInputPer1MCny: 1.0,
      outputPer1MCny: 12.0,
      label: 'Kimi / Moonshot 标准价',
    },
  },
];

const FALLBACK_PRICING_RATE: ModelPricingRate = {
  inputPer1MCny: 2.0,
  cacheHitInputPer1MCny: 0.5,
  outputPer1MCny: 8.0,
  label: '默认参考价（支持自定义）',
  isFallback: true,
};

const CUSTOM_MODEL_PRICING_KEY = 'jade_custom_model_pricing';

export function isLocalEndpoint(baseURL?: string): boolean {
  if (!baseURL) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(baseURL.trim());
}

export function normalizePricingKey(modelId?: string): string {
  return (modelId ?? '').trim().toLowerCase() || '*';
}

export function loadCustomModelPricing(): CustomPricingMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CUSTOM_MODEL_PRICING_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: CustomPricingMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue;
      const obj = v as Record<string, unknown>;
      const inputPer1MCny = Number(obj.inputPer1MCny);
      const cacheHitInputPer1MCny = Number(obj.cacheHitInputPer1MCny);
      const outputPer1MCny = Number(obj.outputPer1MCny);
      if (
        Number.isFinite(inputPer1MCny) &&
        inputPer1MCny >= 0 &&
        Number.isFinite(cacheHitInputPer1MCny) &&
        cacheHitInputPer1MCny >= 0 &&
        Number.isFinite(outputPer1MCny) &&
        outputPer1MCny >= 0
      ) {
        out[k.toLowerCase()] = { inputPer1MCny, cacheHitInputPer1MCny, outputPer1MCny };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveCustomModelPricing(map: CustomPricingMap): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOM_MODEL_PRICING_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function resolveModelPricing(opts: {
  modelId?: string;
  baseURL?: string;
  customOverride?: Partial<CustomModelPricingOverride> | null;
  customMap?: CustomPricingMap;
}): ModelPricingRate {
  if (
    opts.customOverride &&
    typeof opts.customOverride.inputPer1MCny === 'number' &&
    typeof opts.customOverride.outputPer1MCny === 'number'
  ) {
    const inputRate = Math.max(0, opts.customOverride.inputPer1MCny);
    const cacheHitRate =
      typeof opts.customOverride.cacheHitInputPer1MCny === 'number'
        ? Math.max(0, opts.customOverride.cacheHitInputPer1MCny)
        : Number((inputRate * 0.25).toFixed(4));
    return {
      inputPer1MCny: inputRate,
      cacheHitInputPer1MCny: cacheHitRate,
      outputPer1MCny: Math.max(0, opts.customOverride.outputPer1MCny),
      label: '自定义单价',
    };
  }

  const key = normalizePricingKey(opts.modelId);
  const customMap = opts.customMap;
  if (customMap) {
    const matchedCustom = customMap[key] ?? customMap['*'];
    if (matchedCustom) {
      return {
        inputPer1MCny: matchedCustom.inputPer1MCny,
        cacheHitInputPer1MCny: matchedCustom.cacheHitInputPer1MCny,
        outputPer1MCny: matchedCustom.outputPer1MCny,
        label: '自定义单价',
      };
    }
  }

  if (isLocalEndpoint(opts.baseURL)) {
    return {
      inputPer1MCny: 0,
      cacheHitInputPer1MCny: 0,
      outputPer1MCny: 0,
      label: '本地模型（免计费）',
    };
  }

  const normalized = (opts.modelId ?? '').trim().toLowerCase();
  if (normalized) {
    for (const preset of BUILTIN_MODEL_PRICING_PRESETS) {
      if (preset.match(normalized)) {
        return preset.rate;
      }
    }
  }
  return FALLBACK_PRICING_RATE;
}

/**
 * 中英混合文本 token 粗略估算（流式阶段无官方 usage 时的实时估算；完成时自动对齐官方 exact usage）。
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount += 1;
    }
  }
  const otherCount = text.length - cjkCount;
  return Math.max(1, Math.round(cjkCount * 0.65 + otherCount * 0.28));
}

function pickNumber(...values: unknown[]): number | undefined {
  for (const val of values) {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return undefined;
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

export interface ExtractedUsageMetrics {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheHitTokens?: number;
}

export function extractUsageMetrics(
  usage?: Partial<LanguageModelUsage> | null,
  rawUsage?: unknown,
): ExtractedUsageMetrics {
  const sdkRaw = asRecord(usage?.raw);
  const chunkRaw = asRecord(rawUsage);
  const raw = chunkRaw ?? sdkRaw;
  const altRaw = sdkRaw && chunkRaw ? sdkRaw : undefined;

  const rawPromptDetails = asRecord(raw?.prompt_tokens_details);
  const altPromptDetails = asRecord(altRaw?.prompt_tokens_details);
  const rawCompletionDetails = asRecord(raw?.completion_tokens_details);
  const altCompletionDetails = asRecord(altRaw?.completion_tokens_details);

  const inputTokens = pickNumber(
    usage?.inputTokens,
    raw?.prompt_tokens,
    raw?.input_tokens,
    raw?.promptTokenCount,
    altRaw?.prompt_tokens,
  );
  const outputTokens = pickNumber(
    usage?.outputTokens,
    raw?.completion_tokens,
    raw?.output_tokens,
    raw?.candidatesTokenCount,
    altRaw?.completion_tokens,
  );
  const rawCacheHit = pickNumber(
    usage?.inputTokenDetails?.cacheReadTokens,
    usage?.cachedInputTokens,
    raw?.prompt_cache_hit_tokens,
    rawPromptDetails?.cached_tokens,
    raw?.cache_read_input_tokens,
    raw?.cachedContentTokenCount,
    altRaw?.prompt_cache_hit_tokens,
    altPromptDetails?.cached_tokens,
    altRaw?.cache_read_input_tokens,
  );
  const cacheHitTokens =
    rawCacheHit !== undefined
      ? inputTokens !== undefined
        ? Math.min(rawCacheHit, inputTokens)
        : rawCacheHit
      : undefined;

  const reasoningTokens = pickNumber(
    usage?.outputTokenDetails?.reasoningTokens,
    usage?.reasoningTokens,
    rawCompletionDetails?.reasoning_tokens,
    raw?.thoughtsTokenCount,
    altCompletionDetails?.reasoning_tokens,
  );

  return { inputTokens, outputTokens, reasoningTokens, cacheHitTokens };
}

export function computeCostCny(input: {
  inputTokens: number;
  cacheHitTokens: number;
  outputTokens: number;
  rate: ModelPricingRate;
}): number {
  const safeInput = Math.max(0, input.inputTokens);
  const safeHit = Math.min(safeInput, Math.max(0, input.cacheHitTokens));
  const missTokens = Math.max(0, safeInput - safeHit);
  const safeOutput = Math.max(0, input.outputTokens);

  const cost =
    (missTokens * input.rate.inputPer1MCny +
      safeHit * input.rate.cacheHitInputPer1MCny +
      safeOutput * input.rate.outputPer1MCny) /
    1_000_000;
  return Number(cost.toFixed(6));
}

export function buildTelemetrySnapshot(input: {
  provider?: string;
  modelId?: string;
  baseURL?: string;
  customPricing?: Partial<CustomModelPricingOverride> | null;
  customMap?: CustomPricingMap;
  promptText?: string;
  reasoningText?: string;
  outputText?: string;
  usage?: Partial<LanguageModelUsage> | null;
  rawUsage?: unknown;
  durationMs: number;
  ttftMs?: number;
}): HolisticTelemetrySnapshot {
  const extracted = extractUsageMetrics(input.usage, input.rawUsage);
  const estInput = input.promptText ? estimateTokenCount(input.promptText) : 0;
  const estReasoning = input.reasoningText ? estimateTokenCount(input.reasoningText) : 0;
  const estTextOut = input.outputText ? estimateTokenCount(input.outputText) : 0;

  const isExactUsage = extracted.inputTokens !== undefined || extracted.outputTokens !== undefined;
  const inputTokens = extracted.inputTokens ?? estInput;
  const reasoningTokens = extracted.reasoningTokens ?? estReasoning;
  const outputTokens =
    extracted.outputTokens ?? Math.max(estTextOut + reasoningTokens, estTextOut);
  const cacheHitTokens = extracted.cacheHitTokens ?? 0;
  const cacheHitRate = inputTokens > 0 ? Number((cacheHitTokens / inputTokens).toFixed(4)) : 0;

  const safeDuration = Math.max(1, input.durationMs);
  const tokensPerSecond =
    outputTokens > 0 ? Number((outputTokens / (safeDuration / 1000)).toFixed(1)) : 0;

  const rate = resolveModelPricing({
    modelId: input.modelId,
    baseURL: input.baseURL,
    customOverride: input.customPricing,
    customMap: input.customMap,
  });

  const estimatedCostCny = computeCostCny({
    inputTokens,
    cacheHitTokens,
    outputTokens,
    rate,
  });

  return {
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheHitTokens,
    cacheHitRate,
    tokensPerSecond,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    ...(input.ttftMs !== undefined ? { ttftMs: Math.max(0, Math.round(input.ttftMs)) } : {}),
    estimatedCostCny,
    pricingLabel: rate.label,
    isExactUsage,
  };
}

export function recalculateTelemetryCost(
  snapshot: HolisticTelemetrySnapshot,
  rateOverride?: Partial<CustomModelPricingOverride> | null,
  customMap?: CustomPricingMap,
): HolisticTelemetrySnapshot {
  const rate = resolveModelPricing({
    modelId: snapshot.modelId,
    customOverride: rateOverride,
    customMap,
  });
  return {
    ...snapshot,
    estimatedCostCny: computeCostCny({
      inputTokens: snapshot.inputTokens,
      cacheHitTokens: snapshot.cacheHitTokens,
      outputTokens: snapshot.outputTokens,
      rate,
    }),
    pricingLabel: rate.label,
  };
}

export function formatCostCny(cost: number): string {
  if (cost <= 0) return '¥0.0000';
  if (cost < 0.01) return `¥${cost.toFixed(4)}`;
  if (cost < 1) return `¥${cost.toFixed(3)}`;
  return `¥${cost.toFixed(2)}`;
}
