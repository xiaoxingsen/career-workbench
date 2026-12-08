'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  FileText,
  History,
  Layers,
  Loader2,
  Lock,
  MessageCircleQuestion,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { hasModel } from '@/lib/career/client';
import { MATERIAL_ROLE_BADGE, type ReferenceMaterialView } from '@/lib/career/materials-types';
import {
  listAllSynthesisStrategies,
  resolveSynthesisStrategy,
} from '@/lib/career/optimizer/synthesis-presets';
import {
  formatCostCny,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from '@/lib/career/optimizer/telemetry';
import type {
  Draft,
  HolisticSelectedMaterialItem,
  Job,
  ResumeAgentChatMode,
  ResumeAgentMessage,
  ResumeAgentToolTrace,
  SynthesisScaleId,
} from '@/lib/career/types';
import { useSettingsStore } from '@/stores/settings-store';
import { HolisticTelemetryPanel, type HolisticStreamStage } from './holistic-telemetry-panel';

type ActiveDrawer = 'none' | 'materials' | 'provenance' | 'metrics' | 'snapshots' | 'jd';

interface ResumeAgentPanelProps {
  draft: Draft & {
    latestMasterRevision: number;
    provisional: boolean;
    editedInEditor: boolean;
    previewText: string;
  };
  job: Job | null;
  allMaterials: ReferenceMaterialView[];
  pinnedMaterialIds: string[];
  onChangePinnedMaterialIds: (nextIds: string[]) => void;
  synthesisScaleId: SynthesisScaleId;
  onChangeSynthesisScaleId: (scaleId: SynthesisScaleId) => void;
  composing: boolean;
  agentRunning: boolean;
  rollingBackId: string | null;
  finalizing: boolean;
  streamStage: HolisticStreamStage;
  stageMessage: string;
  liveSectionHint: string;
  elapsedMs: number;
  reasoningStream: string;
  outputStream: string;
  streamMaterials: HolisticSelectedMaterialItem[];
  liveTelemetry: HolisticTelemetrySnapshot | null;
  liveToolTraces: ResumeAgentToolTrace[];
  activeModelId?: string;
  activeBaseURL?: string;
  customRate: CustomModelPricingOverride | null;
  onSaveCustomRate: (rate: CustomModelPricingOverride | null) => void;
  onRunCompose: (opts?: { allowLocalFallback?: boolean }) => void;
  onSendAgentMessage: (message: string, chatMode: ResumeAgentChatMode) => void;
  onStopActiveRun: () => void;
  onRollbackSnapshot: (snapshotId: string) => void;
  onFinalize: () => void;
}

export function ResumeAgentPanel({
  draft,
  job,
  allMaterials,
  pinnedMaterialIds,
  onChangePinnedMaterialIds,
  synthesisScaleId,
  onChangeSynthesisScaleId,
  composing,
  agentRunning,
  rollingBackId,
  finalizing,
  streamStage,
  stageMessage,
  liveSectionHint,
  elapsedMs,
  reasoningStream,
  outputStream,
  streamMaterials,
  liveTelemetry,
  liveToolTraces,
  activeModelId,
  activeBaseURL,
  customRate,
  onSaveCustomRate,
  onRunCompose,
  onSendAgentMessage,
  onStopActiveRun,
  onRollbackSnapshot,
  onFinalize,
}: ResumeAgentPanelProps) {
  const customStrategies = useSettingsStore((s) => s.customSynthesisStrategies);
  const addCustomStrategy = useSettingsStore((s) => s.addCustomSynthesisStrategy);
  const removeCustomStrategy = useSettingsStore((s) => s.removeCustomSynthesisStrategy);
  const setDefaultSynthesisScaleId = useSettingsStore((s) => s.setDefaultSynthesisScaleId);

  const allStrategies = useMemo(
    () => listAllSynthesisStrategies(customStrategies),
    [customStrategies],
  );
  const activeStrategy = useMemo(
    () => resolveSynthesisStrategy(synthesisScaleId, customStrategies),
    [synthesisScaleId, customStrategies],
  );

  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>('none');
  const [matSearch, setMatSearch] = useState('');
  const [chatMode, setChatMode] = useState<ResumeAgentChatMode>('auto');
  const [inputText, setInputText] = useState('');
  const [telemetryExpanded, setTelemetryExpanded] = useState(true);

  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customFormName, setCustomFormName] = useState('');
  const [customFormDesc, setCustomFormDesc] = useState('');
  const [customFormWork, setCustomFormWork] = useState(
    '【工作经历策略】保持公司名、时间与头衔锁死；在真实雇主下允许融合亲历素材与行业方案切片补充职责要点。',
  );
  const [customFormProj, setCustomFormProj] = useState(
    '【项目经历策略】打通底稿、亲历素材与行业参考，综合拼接 2~3 段高匹配项目经历，禁止照搬外部竞品作雇主。',
  );

  const plan = draft.overrides?.holisticPlan;
  const session = draft.overrides?.agentSession;
  const provenance = plan?.provenance ?? [];
  const metricsToVerify = plan?.metricsToVerify ?? [];
  const selectedMaterials = plan?.selectedMaterials ?? [];
  const snapshots = session?.snapshots ?? [];
  const messages = session?.messages ?? [];
  const activeSnapshotId = session?.activeSnapshotId;

  const isBusy = composing || agentRunning;
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, isBusy, liveToolTraces.length, reasoningStream.length]);

  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    if (!q) return allMaterials;
    return allMaterials.filter((m) =>
      `${m.title} ${m.category} ${m.summary} ${m.domains.join(' ')}`.toLowerCase().includes(q),
    );
  }, [allMaterials, matSearch]);

  const toggleDrawer = (key: Exclude<ActiveDrawer, 'none'>) => {
    setActiveDrawer((prev) => (prev === key ? 'none' : key));
  };

  const handleSaveCustomStrategy = () => {
    if (!customFormName.trim()) return;
    const newId = addCustomStrategy({
      name: customFormName.trim(),
      description: customFormDesc.trim(),
      workPolicyPrompt: customFormWork.trim(),
      projectPolicyPrompt: customFormProj.trim(),
    });
    onChangeSynthesisScaleId(newId);
    setDefaultSynthesisScaleId(newId);
    setShowCustomForm(false);
    setCustomFormName('');
    setCustomFormDesc('');
  };

  const handleSubmit = () => {
    const trimmed = inputText.trim();
    if (!trimmed || isBusy) return;
    setInputText('');
    onSendAgentMessage(trimmed, chatMode);
  };

  const sendSuggestion = (suggestion: string) => {
    if (isBusy) return;
    const isQa = suggestion.startsWith('追问') || suggestion.includes('用了哪些') || suggestion.includes('为什么');
    onSendAgentMessage(suggestion, isQa ? 'qa_only' : chatMode);
  };

  return (
    <aside className="flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:col-span-5">
      {/* Top Strategy Bar + 4 Drawer Pills */}
      <div className="space-y-2.5 border-b border-border p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Bot className="h-4 w-4 text-brand" />
            <span className="text-sm font-semibold text-foreground">AI 简历定制 Agent</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
              <Lock className="h-2.5 w-2.5" />
              硬锚点锁死
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              aria-label="选择跨库拼接尺度"
              value={activeStrategy.id}
              onChange={(e) => {
                const nextId = e.target.value;
                onChangeSynthesisScaleId(nextId);
                setDefaultSynthesisScaleId(nextId);
              }}
              className="h-7 max-w-[165px] rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground"
            >
              {allStrategies.map((st) => (
                <option key={st.id} value={st.id}>
                  尺度：{st.name}
                </option>
              ))}
            </select>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setShowCustomForm((v) => !v)}
              title="新增自定义拼接尺度"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <p className="text-[11px] leading-4 text-muted-foreground">{activeStrategy.description}</p>

        {showCustomForm && (
          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">新增自定义拼接尺度策略</span>
              {customStrategies.length > 0 && (
                <span className="text-[11px] text-muted-foreground">
                  已保存 {customStrategies.length} 个自定义策略
                </span>
              )}
            </div>
            <input
              type="text"
              value={customFormName}
              onChange={(e) => setCustomFormName(e.target.value)}
              placeholder="策略名称（如：AI中台项目精讲）"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              value={customFormDesc}
              onChange={(e) => setCustomFormDesc(e.target.value)}
              placeholder="一句话说明适用场景（可选）"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <textarea
              rows={2}
              value={customFormWork}
              onChange={(e) => setCustomFormWork(e.target.value)}
              placeholder="工作经历撰写边界提示词"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-[11px]"
            />
            <textarea
              rows={2}
              value={customFormProj}
              onChange={(e) => setCustomFormProj(e.target.value)}
              placeholder="项目经历拼接边界提示词"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-[11px]"
            />
            {customStrategies.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {customStrategies.map((cs) => (
                  <span
                    key={cs.id}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px]"
                  >
                    {cs.name}
                    <button
                      type="button"
                      onClick={() => removeCustomStrategy(cs.id)}
                      className="text-rose-600 hover:text-rose-700"
                      title="删除策略"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setShowCustomForm(false)}>
                取消
              </Button>
              <Button size="xs" disabled={!customFormName.trim()} onClick={handleSaveCustomStrategy}>
                <Plus className="mr-1 h-3 w-3" />
                保存并启用
              </Button>
            </div>
          </div>
        )}

        {/* Drawer Pills */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => toggleDrawer('materials')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              activeDrawer === 'materials'
                ? 'border-brand bg-brand/10 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <Pin className="h-3 w-3" />
            素材与锁材 ({selectedMaterials.length}
            {pinnedMaterialIds.length > 0 ? ` · 钉${pinnedMaterialIds.length}` : ''})
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer('provenance')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              activeDrawer === 'provenance'
                ? 'border-brand bg-brand/10 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <Layers className="h-3 w-3" />
            用料配方 ({provenance.length})
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer('metrics')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              activeDrawer === 'metrics'
                ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                : metricsToVerify.length > 0
                  ? 'border-amber-300 bg-amber-50/70 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <AlertTriangle className="h-3 w-3" />
            待核数字 ({metricsToVerify.length})
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer('snapshots')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              activeDrawer === 'snapshots'
                ? 'border-brand bg-brand/10 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <History className="h-3 w-3" />
            快照 ({snapshots.length})
          </button>

          {job && (
            <button
              type="button"
              onClick={() => toggleDrawer('jd')}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                activeDrawer === 'jd'
                  ? 'border-brand bg-brand/10 text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              <FileText className="h-3 w-3" />
              原 JD
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Active Drawer Panel */}
      {activeDrawer === 'materials' && (
        <div className="space-y-2.5 border-b border-border bg-muted/20 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              本版选用素材（{selectedMaterials.length}）· 全库共 {allMaterials.length} 份
            </span>
            <div className="flex items-center gap-1.5">
              {pinnedMaterialIds.length > 0 && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onChangePinnedMaterialIds([])}
                >
                  清空锁材（交由 AI 全库召回）
                </Button>
              )}
              <Button
                size="xs"
                disabled={isBusy}
                onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                <Sparkles className="mr-1 h-3 w-3" />
                {pinnedMaterialIds.length > 0 ? '按锁材+全库重跑' : '重新全库检索定制'}
              </Button>
            </div>
          </div>

          {selectedMaterials.length > 0 && (
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {selectedMaterials.map((m) => {
                const badge =
                  MATERIAL_ROLE_BADGE[m.positioning as keyof typeof MATERIAL_ROLE_BADGE] ??
                  MATERIAL_ROLE_BADGE.unassigned;
                return (
                  <div
                    key={m.id}
                    className="rounded-md border border-border/70 bg-background px-2.5 py-1.5"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}>
                        {badge.icon} {badge.shortLabel}
                      </span>
                      <span className="truncate font-medium text-foreground">{m.title}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{m.usageNote}</p>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5 border-t border-border/60 pt-2">
            <div className="flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={matSearch}
                onChange={(e) => setMatSearch(e.target.value)}
                placeholder="搜全库素材并手动钉住必用项（未钉时 AI 自动按 JD 匹配全库）…"
                className="w-full bg-transparent text-xs outline-none"
              />
            </div>
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-border bg-background p-1.5">
              {filteredMaterials.length === 0 ? (
                <div className="py-4 text-center text-[11px] text-muted-foreground">
                  暂无匹配的 A 库素材
                </div>
              ) : (
                filteredMaterials.map((m) => {
                  const pinned = pinnedMaterialIds.includes(m.id);
                  const badge = MATERIAL_ROLE_BADGE[m.positioning] ?? MATERIAL_ROLE_BADGE.unassigned;
                  return (
                    <label
                      key={m.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 hover:bg-muted/50"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={pinned}
                          onChange={(e) => {
                            if (e.target.checked) {
                              onChangePinnedMaterialIds(Array.from(new Set([...pinnedMaterialIds, m.id])).slice(0, 8));
                            } else {
                              onChangePinnedMaterialIds(pinnedMaterialIds.filter((id) => id !== m.id));
                            }
                          }}
                        />
                        <span className="truncate text-foreground">{m.title}</span>
                      </div>
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}>
                        {badge.icon}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {activeDrawer === 'provenance' && (
        <div className="max-h-64 space-y-2 overflow-y-auto border-b border-border bg-muted/20 p-3.5 text-xs">
          <div className="font-semibold text-foreground">段落级素材溯源配方账本</div>
          {provenance.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              生成首版定制简历后，此处会列出每段工作/项目经历的底稿锚点、引用素材及拼接理由。
            </p>
          ) : (
            provenance.map((p) => (
              <div key={p.id} className="space-y-1 rounded-lg border border-border bg-background p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {p.section} · {p.heading}
                  </span>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setActiveDrawer('none');
                      onSendAgentMessage(
                        `追问：「${p.heading}」这段具体使用了哪些素材、分别借鉴了什么机制、为什么这么拼？`,
                        'qa_only',
                      );
                    }}
                    className="text-[11px] font-medium text-brand hover:underline"
                  >
                    追问此段拼法 →
                  </button>
                </div>
                {p.masterBasis && (
                  <div className="text-[11px] text-muted-foreground">底稿依据：{p.masterBasis}</div>
                )}
                {p.materialRefs.length > 0 && (
                  <div className="space-y-0.5 pt-0.5">
                    {p.materialRefs.map((ref) => (
                      <div key={ref.id} className="text-[11px] text-foreground/90">
                        • 《{ref.title}》：{ref.borrowedPoints}
                      </div>
                    ))}
                  </div>
                )}
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  理由：{p.rationale}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeDrawer === 'metrics' && (
        <div className="max-h-64 space-y-2 overflow-y-auto border-b border-border bg-amber-50/60 p-3.5 text-xs dark:bg-amber-950/25">
          <div className="font-semibold text-amber-950 dark:text-amber-200">
            建议核对的量化数值（{metricsToVerify.length} 处）
          </div>
          {metricsToVerify.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">当前版本暂未产生待核对估值指标。</p>
          ) : (
            metricsToVerify.map((m) => (
              <div key={m.id} className="rounded-lg border border-amber-200 bg-background p-2.5">
                <div className="flex items-center justify-between font-medium text-foreground">
                  <span>
                    {m.section} · {m.label}
                  </span>
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                    {m.sourceType === 'from_material' ? '来自素材' : '参考估值'}
                  </span>
                </div>
                <div className="mt-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                  数值：{m.metricText}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{m.context}</div>
              </div>
            ))
          )}
        </div>
      )}

      {activeDrawer === 'snapshots' && (
        <div className="max-h-64 space-y-2 overflow-y-auto border-b border-border bg-muted/20 p-3.5 text-xs">
          <div className="font-semibold text-foreground">历史版本快照（最近 {snapshots.length} 版）</div>
          {snapshots.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">暂无快照，生成或微调后会自动存盘。</p>
          ) : (
            [...snapshots].reverse().map((snap) => {
              const isCurrent = snap.id === activeSnapshotId;
              return (
                <div
                  key={snap.id}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                    isCurrent
                      ? 'border-brand/60 bg-brand/5'
                      : 'border-border bg-background'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      <span className="truncate">{snap.label}</span>
                      {isCurrent && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                          当前生效
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {snap.changedScopes.join(' · ')}
                    </div>
                  </div>
                  {!isCurrent && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={Boolean(rollingBackId) || isBusy}
                      onClick={() => onRollbackSnapshot(snap.id)}
                    >
                      {rollingBackId === snap.id ? (
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCcw className="mr-1 h-3 w-3" />
                      )}
                      回退到此版
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {activeDrawer === 'jd' && job && (
        <div className="max-h-64 overflow-y-auto border-b border-border bg-muted/20 p-3.5 text-xs">
          <div className="mb-1.5 font-semibold text-foreground">
            {job.company} · {job.title}
          </div>
          <pre className="whitespace-pre-wrap font-sans text-xs leading-5 text-foreground/90">
            {job.jd}
          </pre>
        </div>
      )}

      {/* Middle Conversation Stream */}
      <div
        ref={chatScrollRef}
        className="flex-1 space-y-3 overflow-y-auto p-3.5"
        style={{ maxHeight: '640px', minHeight: '360px' }}
      >
        {messages.length === 0 && !isBusy && (
          <div className="space-y-3 rounded-xl border border-dashed border-border bg-muted/20 p-4 text-xs">
            <div className="font-semibold text-foreground">
              从一键通盘定制开始，再用多轮对话追问或微调
            </div>
            <p className="leading-5 text-muted-foreground">
              Agent 会扫描你的 A 库底稿、全部亲历项目（📘）、业务方案切片（🧩）与行业参考（📙），按「{activeStrategy.name}」生成初稿；随后你可以随时追问选材来源与拼接理由（不误改正文），或指定某段局部重拼。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                立即让 AI 通盘定制初稿
              </Button>
            </div>
          </div>
        )}

        {messages.map((msg: ResumeAgentMessage, idx) => {
          const isLatestAssistant =
            msg.role === 'assistant' &&
            idx === messages.length - 1 &&
            !isBusy;

          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[88%] space-y-1 rounded-2xl rounded-tr-sm bg-brand px-3.5 py-2.5 text-xs text-brand-foreground shadow-xs">
                  {msg.chatMode === 'qa_only' && (
                    <div className="inline-flex items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 text-[10px]">
                      <MessageCircleQuestion className="h-2.5 w-2.5" />
                      仅追问不改稿
                    </div>
                  )}
                  <div className="whitespace-pre-wrap leading-5">{msg.content}</div>
                </div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="space-y-2">
              <div className="rounded-2xl rounded-tl-sm border border-border bg-background p-3.5 text-xs shadow-xs">
                {/* Tool Traces & Thinking Strip */}
                {((msg.toolTraces && msg.toolTraces.length > 0) || msg.thinkingSummary || msg.telemetry) && (
                  <details className="mb-2.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11px]">
                    <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                      {msg.toolTraces && msg.toolTraces.length > 0
                        ? `🔍 工具轨迹（${msg.toolTraces.map((t) => t.summary).join(' → ')}）`
                        : '🧠 思考过程与模型花费'}
                      {msg.telemetry
                        ? ` · ${(msg.telemetry.inputTokens + msg.telemetry.outputTokens).toLocaleString('zh-CN')} tok · ${formatCostCny(msg.telemetry.estimatedCostCny)}`
                        : ''}
                    </summary>
                    <div className="mt-2 space-y-1.5 border-t border-border/50 pt-2">
                      {msg.toolTraces?.map((t, tIdx) => (
                        <div key={tIdx} className="text-[11px] text-foreground/85">
                          • <span className="font-medium">{t.summary}</span>
                          {t.detail ? ` — ${t.detail}` : ''}
                        </div>
                      ))}
                      {msg.thinkingSummary && (
                        <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-muted/60 p-2 font-sans text-[11px] leading-4 text-muted-foreground">
                          {msg.thinkingSummary}
                        </pre>
                      )}
                    </div>
                  </details>
                )}

                {/* Markdown Body */}
                <div className="prose prose-xs dark:prose-invert max-w-none leading-6 [&_li]:my-0.5 [&_p]:my-1.5 [&_ul]:my-1.5">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                </div>

                {/* Mutation vs Read-Only Badge + 1-Click Rollback */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px]">
                  {msg.mutatedResume ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                      <Check className="h-3 w-3" />
                      已更新：{(msg.changedScopes ?? ['简历正文']).join('、')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
                      <MessageCircleQuestion className="h-3 w-3" />
                      纯问答溯源 · 未改动右侧简历
                    </span>
                  )}

                  {msg.mutatedResume && msg.previousSnapshotId && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={Boolean(rollingBackId) || isBusy}
                      onClick={() => onRollbackSnapshot(msg.previousSnapshotId!)}
                    >
                      {rollingBackId === msg.previousSnapshotId ? (
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCcw className="mr-1 h-3 w-3" />
                      )}
                      回退到此改稿前
                    </Button>
                  )}
                </div>
              </div>

              {/* Follow-up Suggestion Chips */}
              {isLatestAssistant && msg.followUpSuggestions && msg.followUpSuggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pl-1">
                  {msg.followUpSuggestions.map((s, sIdx) => (
                    <button
                      key={sIdx}
                      type="button"
                      onClick={() => sendSuggestion(s)}
                      className="rounded-full border border-sky-200 bg-sky-50/70 px-2.5 py-1 text-left text-[11px] text-sky-900 transition hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* Live Streaming Assistant / Telemetry Bubble */}
        {isBusy && (
          <div className="space-y-2">
            {liveToolTraces.length > 0 && (
              <div className="space-y-1 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2 text-[11px] text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
                {liveToolTraces.map((t, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                    <span>{t.summary}</span>
                  </div>
                ))}
              </div>
            )}
            <HolisticTelemetryPanel
              composing={isBusy}
              streamStage={streamStage}
              stageMessage={stageMessage}
              liveSectionHint={liveSectionHint}
              elapsedMs={elapsedMs}
              reasoningText={reasoningStream}
              outputText={outputStream}
              selectedMaterials={
                streamMaterials.length > 0 ? streamMaterials : selectedMaterials
              }
              telemetry={liveTelemetry}
              expanded={telemetryExpanded}
              onToggleExpanded={() => setTelemetryExpanded((v) => !v)}
              onStop={onStopActiveRun}
              activeModelId={activeModelId}
              activeBaseURL={activeBaseURL}
              customRate={customRate}
              onSaveCustomRate={onSaveCustomRate}
            />
          </div>
        )}
      </div>

      {/* Bottom Interactive Composer + Final Confirm CTA */}
      <div className="space-y-2.5 border-t border-border bg-muted/15 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setChatMode('auto')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                chatMode === 'auto'
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Wand2 className="h-3 w-3" />
              智能问答/微调
            </button>
            <button
              type="button"
              onClick={() => setChatMode('qa_only')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                chatMode === 'qa_only'
                  ? 'bg-sky-600 text-white'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <MessageCircleQuestion className="h-3 w-3" />
              仅追问不改稿
            </button>
          </div>

          <span className="text-[11px] text-muted-foreground">
            {chatMode === 'qa_only'
              ? '🔒 已锁定右侧简历，只解答溯源/理由/查库'
              : '提问只作答，明确指令才精准更新右侧对应段'}
          </span>
        </div>

        <textarea
          rows={3}
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder={
            chatMode === 'qa_only'
              ? '追问例：第2段项目用了哪几篇素材？为什么这样拼？库里还有哪些相关资料？'
              : '追问例：这版用了哪些素材？ / 微调例：把第2段项目改用 Agent 评测资料重写，不动第1段工作经历'
          }
          className="w-full rounded-lg border border-border bg-background p-2.5 text-xs text-foreground outline-none focus:border-brand"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                onSendAgentMessage(
                  '请详细说明当前这版工作经历和项目经历分别使用了哪些素材、拼接成了什么内容、为什么这样选？',
                  'qa_only',
                )
              }
              className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              追问用料与理由
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                setInputText('去素材库检索与本岗位最相关的项目或行业切片，把第 2 段项目经历重拼得更契合 JD（保留其他段落）')
              }
              className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              搜库强化项目
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {isBusy ? (
              <Button size="xs" variant="destructive" onClick={onStopActiveRun}>
                <Square className="mr-1 h-3 w-3" />
                停止生成
              </Button>
            ) : (
              <Button
                size="xs"
                disabled={!inputText.trim()}
                onClick={handleSubmit}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                <Send className="mr-1 h-3 w-3" />
                发送
              </Button>
            )}
          </div>
        </div>

        <div className="border-t border-border/70 pt-2.5">
          <Button
            size="sm"
            disabled={finalizing || isBusy}
            onClick={onFinalize}
            className="w-full bg-emerald-600 text-white hover:bg-emerald-700"
          >
            {finalizing ? (
              <>
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                正在锁定生成最终方案（Word + PDF）…
              </>
            ) : (
              <>
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                确认满意，生成最终简历方案
              </>
            )}
          </Button>
        </div>
      </div>
    </aside>
  );
}
