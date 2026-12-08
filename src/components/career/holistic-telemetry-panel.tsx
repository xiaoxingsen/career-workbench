'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  ChevronDown,
  ChevronUp,
  Coins,
  Cpu,
  Gauge,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  formatCostCny,
  recalculateTelemetryCost,
  resolveModelPricing,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from '@/lib/career/optimizer/telemetry';
import type { HolisticSelectedMaterialItem } from '@/lib/career/types';

export type HolisticStreamStage =
  | 'idle'
  | 'selecting'
  | 'reasoning'
  | 'generating'
  | 'applying'
  | 'done'
  | 'error';

interface HolisticTelemetryPanelProps {
  composing: boolean;
  streamStage: HolisticStreamStage;
  stageMessage: string;
  liveSectionHint: string;
  elapsedMs: number;
  reasoningText: string;
  outputText: string;
  selectedMaterials: HolisticSelectedMaterialItem[];
  telemetry: HolisticTelemetrySnapshot | null;
  expanded: boolean;
  onToggleExpanded: () => void;
  onStop?: () => void;
  activeModelId?: string;
  activeBaseURL?: string;
  customRate: CustomModelPricingOverride | null;
  onSaveCustomRate: (rate: CustomModelPricingOverride | null) => void;
}

const STAGE_STEPS: Array<{ key: 'selecting' | 'reasoning' | 'generating' | 'applying'; label: string }> = [
  { key: 'selecting', label: '① 甄选素材' },
  { key: 'reasoning', label: '② 深度思考' },
  { key: 'generating', label: '③ 流式主笔' },
  { key: 'applying', label: '④ 锁锚入稿' },
];

const STAGE_ORDER: Record<HolisticStreamStage, number> = {
  idle: -1,
  selecting: 0,
  reasoning: 1,
  generating: 2,
  applying: 3,
  done: 4,
  error: 2,
};

function formatInt(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('zh-CN');
}

function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  return `${(ms / 1000).toFixed(1)}s`;
}

export function HolisticTelemetryPanel({
  composing,
  streamStage,
  stageMessage,
  liveSectionHint,
  elapsedMs,
  reasoningText,
  outputText,
  selectedMaterials,
  telemetry,
  expanded,
  onToggleExpanded,
  onStop,
  activeModelId,
  activeBaseURL,
  customRate,
  onSaveCustomRate,
}: HolisticTelemetryPanelProps) {
  const [activeTab, setActiveTab] = useState<'thinking' | 'output'>('thinking');
  const [editingPrice, setEditingPrice] = useState(false);

  const effectiveTelemetry = useMemo(() => {
    if (!telemetry) return null;
    if (!customRate) return telemetry;
    return recalculateTelemetryCost(telemetry, customRate);
  }, [telemetry, customRate]);

  const fallbackPreset = useMemo(
    () =>
      resolveModelPricing({
        modelId: effectiveTelemetry?.modelId || activeModelId,
        baseURL: activeBaseURL,
      }),
    [effectiveTelemetry?.modelId, activeModelId, activeBaseURL],
  );

  const [inRateInput, setInRateInput] = useState('');
  const [hitRateInput, setHitRateInput] = useState('');
  const [outRateInput, setOutRateInput] = useState('');

  const openPriceEditor = () => {
    const base = customRate ?? {
      inputPer1MCny: fallbackPreset.inputPer1MCny,
      cacheHitInputPer1MCny: fallbackPreset.cacheHitInputPer1MCny,
      outputPer1MCny: fallbackPreset.outputPer1MCny,
    };
    setInRateInput(String(base.inputPer1MCny));
    setHitRateInput(String(base.cacheHitInputPer1MCny));
    setOutRateInput(String(base.outputPer1MCny));
    setEditingPrice((v) => !v);
  };

  const applyCustomPrice = () => {
    const inp = Number(inRateInput);
    const hit = Number(hitRateInput);
    const out = Number(outRateInput);
    if (!Number.isFinite(inp) || inp < 0 || !Number.isFinite(hit) || hit < 0 || !Number.isFinite(out) || out < 0) {
      return;
    }
    onSaveCustomRate({
      inputPer1MCny: inp,
      cacheHitInputPer1MCny: hit,
      outputPer1MCny: out,
    });
    setEditingPrice(false);
  };

  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!expanded || !composing) return;
    const el = scrollBoxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [reasoningText, outputText, expanded, composing, activeTab]);

  // Auto switch tab if output starts streaming and model produces no reasoning stream
  useEffect(() => {
    if (composing && streamStage === 'generating' && !reasoningText && outputText.length > 0) {
      // Keep on thinking tab if user picked it, because thinking tab shows structured milestone progress too
    }
  }, [composing, streamStage, reasoningText, outputText]);

  const activeOrder = STAGE_ORDER[streamStage];
  const displayDurationMs =
    composing && elapsedMs > 0
      ? elapsedMs
      : effectiveTelemetry?.durationMs ?? elapsedMs;

  const liveTokPerSec = useMemo(() => {
    if (!effectiveTelemetry) return 0;
    if (!composing) return effectiveTelemetry.tokensPerSecond;
    const sec = Math.max(0.2, elapsedMs / 1000);
    return effectiveTelemetry.outputTokens > 0
      ? Number((effectiveTelemetry.outputTokens / sec).toFixed(1))
      : 0;
  }, [effectiveTelemetry, composing, elapsedMs]);

  const hitPct = effectiveTelemetry
    ? Math.round((effectiveTelemetry.cacheHitRate || 0) * 100)
    : 0;

  // Lightweight progressive milestones extracted from live output stream for non-reasoning models
  const liveMilestones = useMemo(() => {
    const hints: string[] = [];
    if (selectedMaterials.length > 0) {
      hints.push(
        `已锁定 ${selectedMaterials.length} 份高相关素材：${selectedMaterials
          .slice(0, 4)
          .map((m) => `《${m.title}》`)
          .join('、')}`,
      );
    }
    if (outputText.includes('"strategySummary"')) hints.push('✓ 已开始生成排兵布阵与写法取舍策略');
    if (outputText.includes('"summary"')) hints.push('✓ 已开始重写个人简介核心定位');
    if (outputText.includes('"skills"')) hints.push('✓ 已开始按 JD 优先级重组专业技能矩阵');
    if (outputText.includes('"workExperiences"')) hints.push('✓ 已开始锁定公司/时间锚点并重写工作要点');
    if (outputText.includes('"projects"')) hints.push('✓ 已开始跨素材融合生成项目经历');
    if (outputText.includes('"metricsToVerify"')) hints.push('✓ 已开始汇总待核对量化指标清单');
    return hints;
  }, [selectedMaterials, outputText]);

  return (
    <section
      className={`rounded-xl border text-xs shadow-xs transition-colors ${
        streamStage === 'error'
          ? 'border-rose-300 bg-rose-50/60 dark:border-rose-900 dark:bg-rose-950/30'
          : composing
            ? 'border-sky-300 bg-sky-50/55 dark:border-sky-800 dark:bg-sky-950/30'
            : 'border-border bg-card'
      }`}
    >
      {/* Top Status & Stage Pills */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {composing ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-600 dark:text-sky-400" />
          ) : streamStage === 'error' ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
          ) : (
            <Brain className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-foreground">
                {composing
                  ? streamStage === 'reasoning'
                    ? 'AI 正在深度思考规划…'
                    : streamStage === 'applying'
                      ? '正在写入简历并校验锚点…'
                      : 'AI 实时思考与流式生成中…'
                  : streamStage === 'error'
                    ? 'AI 流式定制已中断'
                    : 'AI 定制执行洞察与思考记录'}
              </span>
              <span className="truncate text-[11px] text-muted-foreground">
                {composing
                  ? liveSectionHint || stageMessage
                  : effectiveTelemetry?.modelId
                    ? `模型：${effectiveTelemetry.modelId}`
                    : stageMessage}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* 4-Step Progress Pills */}
          <div className="hidden items-center gap-1 sm:flex">
            {STAGE_STEPS.map((step, idx) => {
              const done = activeOrder > idx;
              const current = activeOrder === idx && composing;
              return (
                <span
                  key={step.key}
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    current
                      ? 'bg-sky-600 text-white shadow-2xs dark:bg-sky-500'
                      : done
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-200'
                        : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {step.label}
                </span>
              );
            })}
          </div>

          {composing && onStop && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onStop}
              className="border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/50"
            >
              <Square className="mr-1 h-2.5 w-2.5 fill-current" />
              停止生成
            </Button>
          )}

          <button
            type="button"
            onClick={onToggleExpanded}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted/60"
          >
            {expanded ? (
              <>
                收起思考窗口 <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                展开思考窗口 <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* 5-Metric Telemetry Mini-Widget */}
      <div className="border-t border-border/70 bg-background/70 px-4 py-2.5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {/* 1. 输入 */}
          <div className="rounded-lg border border-border/70 bg-card px-2.5 py-1.5">
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span>输入 (Input)</span>
              {effectiveTelemetry && !effectiveTelemetry.isExactUsage && (
                <span className="rounded bg-muted px-1 text-[9px]">估</span>
              )}
            </div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-foreground">
              {effectiveTelemetry ? `${formatInt(effectiveTelemetry.inputTokens)} tok` : '—'}
            </div>
          </div>

          {/* 2. 输出 */}
          <div className="rounded-lg border border-border/70 bg-card px-2.5 py-1.5">
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span>输出 (Output)</span>
              {effectiveTelemetry && effectiveTelemetry.reasoningTokens > 0 && (
                <span className="text-[9px] text-indigo-600 dark:text-indigo-400">
                  含思考 {formatInt(effectiveTelemetry.reasoningTokens)}
                </span>
              )}
            </div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-foreground">
              {effectiveTelemetry ? `${formatInt(effectiveTelemetry.outputTokens)} tok` : '—'}
            </div>
          </div>

          {/* 3. 命中 */}
          <div className="rounded-lg border border-border/70 bg-card px-2.5 py-1.5">
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-0.5">
                <Zap className="h-2.5 w-2.5 text-emerald-600 dark:text-emerald-400" />
                命中 (Cache)
              </span>
              {effectiveTelemetry && effectiveTelemetry.cacheHitTokens > 0 && (
                <span className="rounded bg-emerald-100 px-1 text-[9px] font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  {hitPct}%
                </span>
              )}
            </div>
            <div
              className={`mt-0.5 font-mono text-xs font-semibold ${
                effectiveTelemetry && effectiveTelemetry.cacheHitTokens > 0
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-foreground'
              }`}
            >
              {effectiveTelemetry ? `${formatInt(effectiveTelemetry.cacheHitTokens)} tok` : '—'}
            </div>
          </div>

          {/* 4. 速率 */}
          <div className="rounded-lg border border-border/70 bg-card px-2.5 py-1.5">
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-0.5">
                <Gauge className="h-2.5 w-2.5 text-sky-600 dark:text-sky-400" />
                速率 (Speed)
              </span>
              <span className="text-[9px]">
                {formatSeconds(displayDurationMs)}
                {effectiveTelemetry?.ttftMs ? ` · 首字 ${(effectiveTelemetry.ttftMs / 1000).toFixed(1)}s` : ''}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-foreground">
              {liveTokPerSec > 0 ? `${liveTokPerSec.toFixed(1)} tok/s` : composing ? '计算中…' : '—'}
            </div>
          </div>

          {/* 5. 花费 */}
          <div className="col-span-2 rounded-lg border border-border/70 bg-card px-2.5 py-1.5 sm:col-span-1">
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-0.5">
                <Coins className="h-2.5 w-2.5 text-amber-600 dark:text-amber-400" />
                花费 (Cost)
              </span>
              <button
                type="button"
                onClick={openPriceEditor}
                title="自定义每百万 tokens 单价（适用于第三方中转或私有定价）"
                className="inline-flex items-center gap-0.5 rounded px-1 text-[9px] text-sky-700 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-sky-950/60"
              >
                <SlidersHorizontal className="h-2.5 w-2.5" />
                单价
              </button>
            </div>
            <div className="mt-0.5 flex items-baseline justify-between gap-1">
              <span className="font-mono text-xs font-semibold text-foreground">
                {effectiveTelemetry ? formatCostCny(effectiveTelemetry.estimatedCostCny) : '—'}
              </span>
              <span className="truncate text-[9px] text-muted-foreground">
                {effectiveTelemetry?.pricingLabel ?? fallbackPreset.label}
              </span>
            </div>
          </div>
        </div>

        {/* Custom Pricing Override Inline Drawer */}
        {editingPrice && (
          <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-border bg-muted/40 p-2.5 text-[11px]">
            <div>
              <label className="block text-[10px] text-muted-foreground">输入未命中 (¥/1M)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={inRateInput}
                onChange={(e) => setInRateInput(e.target.value)}
                className="mt-0.5 h-7 w-24 rounded border border-border bg-background px-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[10px] text-muted-foreground">缓存命中 (¥/1M)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={hitRateInput}
                onChange={(e) => setHitRateInput(e.target.value)}
                className="mt-0.5 h-7 w-24 rounded border border-border bg-background px-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[10px] text-muted-foreground">输出单价 (¥/1M)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={outRateInput}
                onChange={(e) => setOutRateInput(e.target.value)}
                className="mt-0.5 h-7 w-24 rounded border border-border bg-background px-2 font-mono text-xs"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" onClick={applyCustomPrice}>
                应用单价
              </Button>
              {customRate && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    onSaveCustomRate(null);
                    setEditingPrice(false);
                  }}
                >
                  恢复默认预设
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Live Thinking & Output Stream Window */}
      {expanded && (
        <div className="border-t border-border/70 px-4 py-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-md border border-border bg-muted/40 p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('thinking')}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  activeTab === 'thinking'
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Brain className="mr-1 inline h-3 w-3" />
                思考过程与进度
                {reasoningText ? ` (${formatInt(reasoningText.length)} 字)` : ''}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('output')}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  activeTab === 'output'
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Cpu className="mr-1 inline h-3 w-3" />
                实时输出流
                {outputText ? ` (${formatInt(outputText.length)} 字)` : ''}
              </button>
            </div>
            <span className="text-[11px] text-muted-foreground">
              {composing ? '流式接收中（每收到新 token 自动重置超时计时）' : '可随时展开或收起查看本次推演细节'}
            </span>
          </div>

          <div
            ref={scrollBoxRef}
            className="max-h-56 overflow-y-auto rounded-lg border border-border/80 bg-zinc-950/95 p-3 font-mono text-[11px] leading-5 text-zinc-100 dark:bg-zinc-950"
          >
            {activeTab === 'thinking' ? (
              <div className="space-y-2">
                {liveMilestones.length > 0 && (
                  <div className="space-y-1 border-b border-zinc-800 pb-2 text-emerald-300">
                    {liveMilestones.map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                )}
                {reasoningText ? (
                  <div className="whitespace-pre-wrap text-zinc-200">
                    {reasoningText}
                    {composing && streamStage === 'reasoning' && (
                      <span className="ml-1 inline-block h-3 w-1.5 animate-pulse bg-sky-400 align-middle" />
                    )}
                  </div>
                ) : (
                  <div className="text-zinc-400">
                    {composing
                      ? streamStage === 'selecting'
                        ? '正在扫描 A 库底稿与素材关联度，准备构建模型上下文…'
                        : '当前模型未单独输出思考链（CoT），正在直接流式生成结构化简历，可切换右侧「实时输出流」查看逐字输出。'
                      : '当前记录来自非推理模型或本地规则，暂无额外思考链文本；可点击「重新让 AI 通盘定制」实时观察流式推演过程。'}
                  </div>
                )}
              </div>
            ) : (
              <div className="whitespace-pre-wrap text-sky-100">
                {outputText ? (
                  <>
                    {outputText}
                    {composing && streamStage === 'generating' && (
                      <span className="ml-1 inline-block h-3 w-1.5 animate-pulse bg-emerald-400 align-middle" />
                    )}
                  </>
                ) : (
                  <span className="text-zinc-400">
                    {composing ? '等待模型吐出首段简历 JSON 内容…' : '本次生成已完成写入，流式原始输出未缓存或当前来自本地规则初排。'}
                  </span>
                )}
              </div>
            )}
          </div>

          {composing && (
            <div className="mt-2 flex items-center gap-1.5 text-[11px] text-sky-700 dark:text-sky-300">
              <Sparkles className="h-3 w-3 shrink-0" />
              <span>生成完毕后会自动同步刷新左侧策略单与右侧可编辑简历。</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
