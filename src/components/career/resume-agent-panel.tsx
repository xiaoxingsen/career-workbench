'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Database,
  FileText,
  History,
  Layers,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { hasModel } from '@/lib/career/client';
import { MATERIAL_ROLE_BADGE, type ReferenceMaterialView } from '@/lib/career/materials-types';
import {
  listAllAgentSkills,
  resolveEnabledAgentSkills,
} from '@/lib/career/optimizer/agent-skills';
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
  AgentDetectedIntent,
  AgentSkillDefinition,
  Draft,
  HolisticSelectedMaterialItem,
  Job,
  ResumeAgentMessage,
  ResumeAgentToolTrace,
  SynthesisScaleId,
} from '@/lib/career/types';
import { useSettingsStore } from '@/stores/settings-store';
import { HolisticTelemetryPanel, type HolisticStreamStage } from './holistic-telemetry-panel';

type ActiveDrawer = 'none' | 'materials_provenance' | 'metrics' | 'snapshots' | 'jd';

export interface PendingAgentUserMessage {
  content: string;
  skillId?: string;
  confirmProposedAction?: boolean;
  status: 'sending' | 'error';
  error?: string;
}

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
  scaleChangedPendingRecompose?: boolean;
  onDismissScalePrompt?: () => void;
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
  liveIntent?: AgentDetectedIntent | null;
  activeModelId?: string;
  activeBaseURL?: string;
  customRate: CustomModelPricingOverride | null;
  onSaveCustomRate: (rate: CustomModelPricingOverride | null) => void;
  onRunCompose: (opts?: { allowLocalFallback?: boolean }) => void;
  onSendAgentMessage: (
    message: string,
    opts?: { skillId?: string; confirmProposedAction?: boolean },
  ) => Promise<boolean> | void;
  pendingUserMessage?: PendingAgentUserMessage | null;
  onDismissPendingMessage?: () => void;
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
  scaleChangedPendingRecompose = false,
  onDismissScalePrompt,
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
  liveIntent,
  activeModelId,
  activeBaseURL,
  customRate,
  onSaveCustomRate,
  onRunCompose,
  onSendAgentMessage,
  pendingUserMessage = null,
  onDismissPendingMessage,
  onStopActiveRun,
  onRollbackSnapshot,
  onFinalize,
}: ResumeAgentPanelProps) {
  const customStrategies = useSettingsStore((s) => s.customSynthesisStrategies);
  const addCustomStrategy = useSettingsStore((s) => s.addCustomSynthesisStrategy);
  const removeCustomStrategy = useSettingsStore((s) => s.removeCustomSynthesisStrategy);
  const setDefaultSynthesisScaleId = useSettingsStore((s) => s.setDefaultSynthesisScaleId);

  const customAgentSkills = useSettingsStore((s) => s.customAgentSkills);
  const disabledSkillIds = useSettingsStore((s) => s.disabledSkillIds);
  const addCustomAgentSkill = useSettingsStore((s) => s.addCustomAgentSkill);
  const removeCustomAgentSkill = useSettingsStore((s) => s.removeCustomAgentSkill);
  const toggleAgentSkill = useSettingsStore((s) => s.toggleAgentSkill);

  const allStrategies = useMemo(
    () => listAllSynthesisStrategies(customStrategies),
    [customStrategies],
  );
  const activeStrategy = useMemo(
    () => resolveSynthesisStrategy(synthesisScaleId, customStrategies),
    [synthesisScaleId, customStrategies],
  );

  const allSkills = useMemo(
    () => listAllAgentSkills(customAgentSkills, disabledSkillIds),
    [customAgentSkills, disabledSkillIds],
  );
  const enabledSkills = useMemo(
    () => resolveEnabledAgentSkills(customAgentSkills, disabledSkillIds),
    [customAgentSkills, disabledSkillIds],
  );

  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>('none');
  const [matSubTab, setMatSubTab] = useState<'provenance' | 'sources'>('provenance');
  const [matSearch, setMatSearch] = useState('');
  const [inputText, setInputText] = useState('');
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [telemetryExpanded, setTelemetryExpanded] = useState(true);

  const [showCustomScaleForm, setShowCustomScaleForm] = useState(false);
  const [customFormName, setCustomFormName] = useState('');
  const [customFormDesc, setCustomFormDesc] = useState('');
  const [customFormWork, setCustomFormWork] = useState(
    '【工作经历策略】保持公司名、时间与头衔锁死；在真实雇主下允许融合亲历素材与行业方案切片补充职责要点。',
  );
  const [customFormProj, setCustomFormProj] = useState(
    '【项目经历策略】打通底稿、亲历素材与行业参考，综合拼接 2~3 段高匹配项目经历，禁止照搬外部竞品作雇主。',
  );

  const [showSkillManager, setShowSkillManager] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillSlash, setNewSkillSlash] = useState('');
  const [newSkillDesc, setNewSkillDesc] = useState('');
  const [newSkillPolicy, setNewSkillPolicy] = useState<AgentSkillDefinition['executionPolicy']>('mutate_allowed');
  const [newSkillPrompt, setNewSkillPrompt] = useState('');
  const [newSkillKeywords, setNewSkillKeywords] = useState('');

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
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    messages.length,
    isBusy,
    liveToolTraces.length,
    reasoningStream.length,
    pendingUserMessage?.status,
    pendingUserMessage?.content,
  ]);

  const filteredMaterials = useMemo(() => {
    const q = matSearch.trim().toLowerCase();
    if (!q) return allMaterials;
    return allMaterials.filter((m) =>
      `${m.title} ${m.category} ${m.summary} ${m.domains.join(' ')}`.toLowerCase().includes(q),
    );
  }, [allMaterials, matSearch]);

  const slashSuggestions = useMemo(() => {
    const trimmed = inputText.trimStart();
    if (!trimmed.startsWith('/')) return [];
    const token = trimmed.split(/\s/)[0].toLowerCase();
    return enabledSkills.filter(
      (s) => s.slash.toLowerCase().startsWith(token) || s.name.toLowerCase().includes(token.slice(1)),
    );
  }, [enabledSkills, inputText]);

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
    setShowCustomScaleForm(false);
    setCustomFormName('');
    setCustomFormDesc('');
  };

  const handleSaveCustomSkill = () => {
    if (!newSkillName.trim() || !newSkillPrompt.trim()) return;
    addCustomAgentSkill({
      name: newSkillName.trim(),
      shortLabel: newSkillName.trim().slice(0, 8),
      slash: newSkillSlash.trim() || `/${newSkillName.trim().slice(0, 10)}`,
      icon: '⚡',
      description: newSkillDesc.trim() || '自定义简历定制技能',
      executionPolicy: newSkillPolicy,
      targetScopes: ['all'],
      triggerKeywords: newSkillKeywords
        .split(/[、，,\s]+/)
        .map((k) => k.trim())
        .filter(Boolean),
      systemPrompt: newSkillPrompt.trim(),
    });
    setNewSkillName('');
    setNewSkillSlash('');
    setNewSkillDesc('');
    setNewSkillPrompt('');
    setNewSkillKeywords('');
  };

  const handleSubmit = async () => {
    const trimmed = inputText.trim();
    if (!trimmed || isBusy) return;
    const skillId = selectedSkillId || undefined;
    setInputText('');
    setSelectedSkillId(null);
    const ok = await onSendAgentMessage(trimmed, skillId ? { skillId } : undefined);
    if (ok === false) {
      setInputText((curr) => (curr.trim() ? curr : trimmed));
      if (skillId) {
        setSelectedSkillId((curr) => curr ?? skillId);
      }
    }
  };

  const triggerSkillQuick = (skill: AgentSkillDefinition) => {
    if (isBusy) return;
    setSelectedSkillId(skill.id);
    if (skill.executionPolicy === 'read_only' || skill.executionPolicy === 'propose_first') {
      // Read-only / Audit skills can execute immediately if input is empty
      if (!inputText.trim()) {
        onSendAgentMessage(`${skill.slash} 请运行「${skill.name}」`, { skillId: skill.id });
        setSelectedSkillId(null);
        return;
      }
    }
    if (!inputText.trim()) {
      setInputText(`${skill.slash} `);
    }
  };

  const selectedSkillObj = selectedSkillId
    ? enabledSkills.find((s) => s.id === selectedSkillId) ?? null
    : null;

  return (
    <aside className="flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:col-span-5">
      {/* Top Bar: Scale Segmented Controls + 3 Plain-Language Drawers */}
      <div className="space-y-2.5 border-b border-border p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Bot className="h-4 w-4 text-brand" />
            <span className="text-sm font-semibold text-foreground">AI 简历定制 Agent</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
              <Lock className="h-2.5 w-2.5" />
              公司/学历锁死
            </span>
          </div>

          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
            <Database className="h-2.5 w-2.5 text-emerald-600" />
            资料库 RAG 已就绪
          </span>
        </div>

        {/* Intuitive Segmented Scale Buttons */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {allStrategies.map((st) => {
              const isSelected = activeStrategy.id === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    onChangeSynthesisScaleId(st.id);
                    setDefaultSynthesisScaleId(st.id);
                  }}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    isSelected
                      ? 'border-brand bg-brand text-brand-foreground shadow-xs'
                      : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                  }`}
                >
                  {st.name.replace('（推荐）', '')}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShowCustomScaleForm((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-border bg-background px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
              title="新增自定义拼接尺度"
            >
              <SlidersHorizontal className="h-3 w-3" />
              自定义尺度
            </button>
          </div>
          <p className="text-[11px] leading-4 text-muted-foreground">{activeStrategy.description}</p>
        </div>

        {scaleChangedPendingRecompose && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/90 px-2.5 py-2 text-[11px] text-amber-950 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200">
            <span>
              已选中新尺度 <strong>【{activeStrategy.name.replace('（推荐）', '')}】</strong>（右侧当前仍为上一尺度旧稿，点击右侧按钮立即按新尺度彻底重排整份简历）。
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                disabled={isBusy}
                onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                className="h-6 bg-brand px-2 text-[11px] text-brand-foreground hover:bg-brand-hover"
              >
                <Sparkles className="mr-1 h-3 w-3" />
                立即按「{activeStrategy.name.replace('（推荐）', '')}」重写整份
              </Button>
              {onDismissScalePrompt && (
                <button
                  type="button"
                  onClick={onDismissScalePrompt}
                  className="text-muted-foreground hover:text-foreground"
                  title="关闭提示"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {showCustomScaleForm && (
          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">新增自定义拼接尺度</span>
              {customStrategies.length > 0 && (
                <span className="text-[11px] text-muted-foreground">
                  已保存 {customStrategies.length} 个
                </span>
              )}
            </div>
            <input
              type="text"
              value={customFormName}
              onChange={(e) => setCustomFormName(e.target.value)}
              placeholder="尺度名称（如：AI中台项目精讲）"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              value={customFormDesc}
              onChange={(e) => setCustomFormDesc(e.target.value)}
              placeholder="适用场景说明（可选）"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <textarea
              rows={2}
              value={customFormWork}
              onChange={(e) => setCustomFormWork(e.target.value)}
              placeholder="工作经历撰写边界指令"
              className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-[11px]"
            />
            <textarea
              rows={2}
              value={customFormProj}
              onChange={(e) => setCustomFormProj(e.target.value)}
              placeholder="项目经历拼接边界指令"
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
              <Button size="xs" variant="ghost" onClick={() => setShowCustomScaleForm(false)}>
                取消
              </Button>
              <Button size="xs" disabled={!customFormName.trim()} onClick={handleSaveCustomStrategy}>
                <Plus className="mr-1 h-3 w-3" />
                保存并启用
              </Button>
            </div>
          </div>
        )}

        {/* 3 Plain-Language Drawers + Original JD */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => toggleDrawer('materials_provenance')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              activeDrawer === 'materials_provenance'
                ? 'border-brand bg-brand/10 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <Layers className="h-3 w-3" />
            参考资料与出处 ({selectedMaterials.length}篇
            {pinnedMaterialIds.length > 0 ? ` · 必用${pinnedMaterialIds.length}` : ''})
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer('metrics')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              activeDrawer === 'metrics'
                ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                : metricsToVerify.length > 0
                  ? 'border-amber-300 bg-amber-50/70 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <AlertTriangle className="h-3 w-3" />
            AI估算数据待核 ({metricsToVerify.length})
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer('snapshots')}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              activeDrawer === 'snapshots'
                ? 'border-brand bg-brand/10 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <History className="h-3 w-3" />
            历史版本撤回 ({snapshots.length})
          </button>

          {job && (
            <button
              type="button"
              onClick={() => toggleDrawer('jd')}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                activeDrawer === 'jd'
                  ? 'border-brand bg-brand/10 text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              <FileText className="h-3 w-3" />
              岗位JD
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Active Drawer Panel */}
      {activeDrawer === 'materials_provenance' && (
        <div className="space-y-2.5 border-b border-border bg-muted/20 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setMatSubTab('provenance')}
                className={`rounded px-2 py-0.5 font-medium ${
                  matSubTab === 'provenance'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                每段经历出处 ({provenance.length})
              </button>
              <button
                type="button"
                onClick={() => setMatSubTab('sources')}
                className={`rounded px-2 py-0.5 font-medium ${
                  matSubTab === 'sources'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                参考资料与必用勾选 ({allMaterials.length})
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {pinnedMaterialIds.length > 0 && (
                <Button size="xs" variant="ghost" onClick={() => onChangePinnedMaterialIds([])}>
                  清空必用
                </Button>
              )}
              <Button
                size="xs"
                disabled={isBusy}
                onClick={() => onRunCompose({ allowLocalFallback: !hasModel() })}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                <Sparkles className="mr-1 h-3 w-3" />
                {pinnedMaterialIds.length > 0 ? '按必用资料重排' : '重新检索并排稿'}
              </Button>
            </div>
          </div>

          {matSubTab === 'provenance' ? (
            <div className="max-h-56 space-y-2 overflow-y-auto">
              {provenance.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  生成首版简历后，这里会清楚列出每段经历分别参考了哪几篇资料。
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
                            `请详细说明「${p.heading}」这段参考了哪几篇资料、为什么这样写？`,
                          );
                        }}
                        className="text-[11px] font-medium text-brand hover:underline"
                      >
                        追问这段出处 →
                      </button>
                    </div>
                    {p.masterBasis && (
                      <div className="text-[11px] text-muted-foreground">底稿依据：{p.masterBasis}</div>
                    )}
                    {p.materialRefs.map((ref) => (
                      <div key={ref.id} className="text-[11px] text-foreground/90">
                        • 《{ref.title}》：{ref.borrowedPoints}
                      </div>
                    ))}
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                      写作原因：{p.rationale}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {selectedMaterials.length > 0 && (
                <div className="max-h-28 space-y-1 overflow-y-auto">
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
                    placeholder="搜全库资料并勾选「必须用上」（不勾时 AI 通过 RAG 自动匹配）…"
                    className="w-full bg-transparent text-xs outline-none"
                  />
                </div>
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border bg-background p-1.5">
                  {filteredMaterials.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-muted-foreground">
                      暂无匹配的个人资料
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
                                  onChangePinnedMaterialIds(
                                    Array.from(new Set([...pinnedMaterialIds, m.id])).slice(0, 8),
                                  );
                                } else {
                                  onChangePinnedMaterialIds(
                                    pinnedMaterialIds.filter((id) => id !== m.id),
                                  );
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
        </div>
      )}

      {activeDrawer === 'metrics' && (
        <div className="max-h-64 space-y-2 overflow-y-auto border-b border-border bg-amber-50/60 p-3.5 text-xs dark:bg-amber-950/25">
          <div className="font-semibold text-amber-950 dark:text-amber-200">
            AI 帮你估算的量化数据（{metricsToVerify.length} 处）· 请核对是否真实合理
          </div>
          <p className="text-[11px] text-amber-900/80 dark:text-amber-200/80">
            为避免简历正文出现空占位符，AI 已自动填入行业参考值，建议确认口径后直接修改，或在下方点「口径核查」技能帮你审查。
          </p>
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
                    {m.sourceType === 'from_material' ? '源自资料' : 'AI估算参考'}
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
          <div className="font-semibold text-foreground">
            历史修改记录（最近 {snapshots.length} 版，可一键撤回）
          </div>
          {snapshots.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">暂无历史版本，生成或修改简历后会自动存档。</p>
          ) : (
            [...snapshots].reverse().map((snap) => {
              const isCurrent = snap.id === activeSnapshotId;
              return (
                <div
                  key={snap.id}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                    isCurrent ? 'border-brand/60 bg-brand/5' : 'border-border bg-background'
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
                      退回这版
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
        style={{ maxHeight: '620px', minHeight: '350px' }}
      >
        {messages.length === 0 && !isBusy && (
          <div className="space-y-3 rounded-xl border border-dashed border-border bg-muted/20 p-4 text-xs">
            <div className="font-semibold text-foreground">
              先按【{activeStrategy.name}】生成初稿，再像聊天一样追问或微调
            </div>
            <p className="leading-5 text-muted-foreground">
              内置个人资料库 RAG 检索 + 意图自动分流：问“哪段用了什么资料 / 为什么这么写”只解答不改稿；提修改意见自动定向更新对应段落；有疑惑先出方案等你点头再改。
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
                  <div className="whitespace-pre-wrap leading-5">{msg.content}</div>
                </div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="space-y-2">
              <div className="rounded-2xl rounded-tl-sm border border-border bg-background p-3.5 text-xs shadow-xs">
                {/* Transparent Intent + Skill + RAG Header Strip */}
                {(msg.detectedIntent || typeof msg.ragHitsCount === 'number') && (
                  <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                    {msg.detectedIntent && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                          msg.detectedIntent.policy === 'never_mutate'
                            ? 'bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-300'
                            : msg.detectedIntent.policy === 'propose_with_confirm_button'
                              ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                              : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                        }`}
                      >
                        🎯 {msg.detectedIntent.label}
                      </span>
                    )}
                    {msg.detectedIntent?.matchedSkillName && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                        <Zap className="h-2.5 w-2.5" />
                        技能：{msg.detectedIntent.matchedSkillName}
                      </span>
                    )}
                    {typeof msg.ragHitsCount === 'number' && msg.ragHitsCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 font-medium text-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                        🔎 检索切片 ×{msg.ragHitsCount}
                      </span>
                    )}
                    {msg.settingsChanged && msg.settingsChanged.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2 py-0.5 font-medium text-purple-800 dark:bg-purple-950/60 dark:text-purple-200">
                        ⚙️ 已调整设置：{msg.settingsChanged.join(' · ')}
                      </span>
                    )}
                  </div>
                )}

                {/* Tool Traces & Thinking Strip */}
                {((msg.toolTraces && msg.toolTraces.length > 0) || msg.thinkingSummary || msg.telemetry) && (
                  <details className="mb-2.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11px]">
                    <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                      {msg.toolTraces && msg.toolTraces.length > 0
                        ? `🔍 查库与执行过程（${msg.toolTraces.map((t) => t.summary).join(' → ')}）`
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

                {/* Proposed Action Confirm CTA (for Ambiguous Critiques / Audit Skills) */}
                {msg.proposedAction && isLatestAssistant && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/70 px-3 py-2 dark:border-amber-800 dark:bg-amber-950/35">
                    <span className="text-[11px] text-amber-950 dark:text-amber-200">
                      右侧简历尚未改动，确认方向后点此一键应用：
                    </span>
                    <Button
                      size="xs"
                      disabled={isBusy}
                      onClick={() =>
                        onSendAgentMessage(msg.proposedAction!.promptToExecute, {
                          skillId: msg.proposedAction!.skillId,
                          confirmProposedAction: true,
                        })
                      }
                      className="bg-brand text-brand-foreground hover:bg-brand-hover"
                    >
                      <Sparkles className="mr-1 h-3 w-3" />
                      {msg.proposedAction.label}
                    </Button>
                  </div>
                )}

                {/* Footer Status + 1-Click Rollback */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px]">
                  {msg.mutatedResume ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                      <Check className="h-3 w-3" />
                      已更新：{(msg.changedScopes ?? ['简历正文']).join('、')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
                      本次未修改右侧简历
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
                      撤回这次修改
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
                      onClick={() => onSendAgentMessage(s)}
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

        {/* Optimistic Pending / Failed User Message */}
        {pendingUserMessage && (
          <div className="space-y-1.5">
            <div className="flex justify-end">
              <div
                className={`max-w-[88%] space-y-1 rounded-2xl rounded-tr-sm px-3.5 py-2.5 text-xs shadow-xs ${
                  pendingUserMessage.status === 'error'
                    ? 'border border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-100'
                    : 'bg-brand text-brand-foreground opacity-90'
                }`}
              >
                <div className="whitespace-pre-wrap leading-5">{pendingUserMessage.content}</div>
                {pendingUserMessage.status === 'sending' && (
                  <div className="flex items-center justify-end gap-1 text-[10px] opacity-80">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    <span>发送中…</span>
                  </div>
                )}
              </div>
            </div>

            {pendingUserMessage.status === 'error' && (
              <div className="ml-auto max-w-[92%] space-y-2 rounded-xl border border-rose-200 bg-rose-50/80 px-3 py-2 text-[11px] text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                  <span className="break-words">
                    消息发送失败，内容已保留：{pendingUserMessage.error || '请检查模型设置或网络连接'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    disabled={isBusy}
                    onClick={() => {
                      if (inputText.trim() === pendingUserMessage.content.trim()) {
                        setInputText('');
                        setSelectedSkillId(null);
                      }
                      void onSendAgentMessage(pendingUserMessage.content, {
                        ...(pendingUserMessage.skillId ? { skillId: pendingUserMessage.skillId } : {}),
                        ...(pendingUserMessage.confirmProposedAction
                          ? { confirmProposedAction: true }
                          : {}),
                      });
                    }}
                    className="h-6 bg-rose-600 px-2 text-[11px] text-white hover:bg-rose-700"
                  >
                    <RotateCcw className="mr-1 h-2.5 w-2.5" />
                    重新发送
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => {
                      setInputText(pendingUserMessage.content);
                      if (pendingUserMessage.skillId) {
                        setSelectedSkillId(pendingUserMessage.skillId);
                      }
                      setTimeout(() => inputRef.current?.focus(), 20);
                    }}
                    className="h-6 px-2 text-[11px]"
                  >
                    放回输入框修改
                  </Button>
                  {onDismissPendingMessage && (
                    <button
                      type="button"
                      onClick={onDismissPendingMessage}
                      className="px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                    >
                      关闭提示
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Live Streaming Assistant Bubble */}
        {isBusy && (
          <div className="space-y-2">
            {liveIntent && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-foreground">
                🎯 识别为：{liveIntent.label}
                {liveIntent.matchedSkillName ? ` · 技能：${liveIntent.matchedSkillName}` : ''}
              </div>
            )}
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

      {/* Bottom Skill Pills + Slash Menu + Clean Input Composer */}
      <div className="relative space-y-2.5 border-t border-border bg-muted/15 p-3.5">
        {/* Horizontal Agent Skills Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
              <Zap className="h-3 w-3 text-amber-500" />
              Agent 技能（输入 <code className="rounded bg-muted px-1">/</code> 或点击触发，对话中也可自动匹配）
            </span>
            <button
              type="button"
              onClick={() => setShowSkillManager((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-brand hover:underline"
            >
              <Settings2 className="h-3 w-3" />
              管理/新建技能
            </button>
          </div>

          <div className="flex flex-wrap gap-1">
            {enabledSkills.map((sk) => {
              const isPicked = selectedSkillId === sk.id;
              return (
                <button
                  key={sk.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() => triggerSkillQuick(sk)}
                  title={`${sk.slash} · ${sk.description}`}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition cursor-pointer ${
                    isPicked
                      ? 'border-brand bg-brand text-brand-foreground'
                      : 'border-border bg-background text-foreground/85 hover:border-foreground/30'
                  }`}
                >
                  <span>{sk.icon}</span>
                  <span>{sk.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom Skill Manager Modal / Panel */}
        {showSkillManager && (
          <div className="max-h-72 space-y-2.5 overflow-y-auto rounded-lg border border-border bg-background p-3 text-xs shadow-sm">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">Agent 技能配置（内置预设 + 自定义扩展）</span>
              <button type="button" onClick={() => setShowSkillManager(false)}>
                <X className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            </div>
            <div className="space-y-1">
              {allSkills.map((sk) => (
                <div
                  key={sk.id}
                  className="flex items-center justify-between gap-2 rounded border border-border/70 px-2 py-1"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">
                      {sk.icon} {sk.name}{' '}
                      <span className="text-[10px] text-muted-foreground">{sk.slash}</span>
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">{sk.description}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[10px]">
                      <input
                        type="checkbox"
                        checked={sk.enabled !== false}
                        onChange={(e) => toggleAgentSkill(sk.id, e.target.checked)}
                      />
                      启用
                    </label>
                    {!sk.builtin && (
                      <button
                        type="button"
                        onClick={() => removeCustomAgentSkill(sk.id)}
                        className="text-rose-600 hover:text-rose-700"
                        title="删除自定义技能"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 border-t border-border pt-2">
              <div className="font-medium text-foreground">新增自定义技能</div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  placeholder="技能名称（如：AI商业化对齐）"
                  className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
                <input
                  type="text"
                  value={newSkillSlash}
                  onChange={(e) => setNewSkillSlash(e.target.value)}
                  placeholder="快捷口令（如：/biz-align）"
                  className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={newSkillKeywords}
                  onChange={(e) => setNewSkillKeywords(e.target.value)}
                  placeholder="自动触发关键词（逗号分隔）"
                  className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
                <select
                  value={newSkillPolicy}
                  onChange={(e) =>
                    setNewSkillPolicy(e.target.value as AgentSkillDefinition['executionPolicy'])
                  }
                  className="rounded border border-border bg-background px-2 py-1 text-[11px]"
                >
                  <option value="mutate_allowed">可直接修改简历</option>
                  <option value="propose_first">先出建议待确认</option>
                  <option value="read_only">仅分析不改稿</option>
                </select>
              </div>
              <input
                type="text"
                value={newSkillDesc}
                onChange={(e) => setNewSkillDesc(e.target.value)}
                placeholder="一句话用途说明"
                className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
              />
              <textarea
                rows={2}
                value={newSkillPrompt}
                onChange={(e) => setNewSkillPrompt(e.target.value)}
                placeholder="给 Agent 执行该技能时的核心规则提示词"
                className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
              />
              <div className="flex justify-end">
                <Button
                  size="xs"
                  disabled={!newSkillName.trim() || !newSkillPrompt.trim()}
                  onClick={handleSaveCustomSkill}
                >
                  <Plus className="mr-1 h-3 w-3" />
                  添加技能
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Active Selected Skill Chip */}
        {selectedSkillObj && (
          <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
            <span>
              {selectedSkillObj.icon} 已指定技能：{selectedSkillObj.name}
            </span>
            <button type="button" onClick={() => setSelectedSkillId(null)}>
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Floating Slash Skill Picker */}
        {slashSuggestions.length > 0 && !isBusy && (
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border bg-background p-1.5 shadow-md">
            {slashSuggestions.map((sk) => (
              <button
                key={sk.id}
                type="button"
                onClick={() => {
                  setSelectedSkillId(sk.id);
                  setInputText(`${sk.slash} `);
                }}
                className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted"
              >
                <span className="font-medium text-foreground">
                  {sk.icon} {sk.slash} · {sk.name}
                </span>
                <span className="truncate text-[10px] text-muted-foreground">{sk.description}</span>
              </button>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          rows={3}
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="追问出处、修改某段，或让 Agent 调整设置（如「取消之前锁定的素材，重新找几篇 AI/Agent 资料」「调成深度重构并重排」）…"
          className="w-full rounded-lg border border-border bg-background p-2.5 text-xs text-foreground outline-none focus:border-brand"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                onSendAgentMessage('请说明这一版工作与项目经历分别参考了哪些资料、为什么这么拼？')
              }
              className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              问出处与理由
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                onSendAgentMessage('/jd-gap 帮我诊断下当前简历对照这份JD还有哪些短板？', {
                  skillId: 'jd-diagnosis',
                })
              }
              className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              🎯 JD短板诊断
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
                onClick={() => void handleSubmit()}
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
