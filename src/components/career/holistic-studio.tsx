'use client';

import type { CSSProperties } from 'react';
import type { DraftPageProps } from './draft-page';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  FolderPlus,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Link, useRouter } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { ResumePreview } from '@/components/preview/resume-preview';
import { InterviewStarter } from './draft-editor';
import { InlineDiffPopover } from './inline-diff-popover';
import { Notice } from './notice';
import { QuickApplyModal } from './quick-apply-modal';
import { ResizableSplitHandle } from './resizable-split-handle';
import { ResumeAgentPanel, type PendingAgentUserMessage } from './resume-agent-panel';
import { emitSummaryRefresh } from './use-dirty-guard';
import {
  downloadDraftResume,
  downloadFinal,
  formatTime,
  hasModel,
  modelHeaders,
  post,
  put,
  request,
} from '@/lib/career/client';
import { ALL_TEMPLATES, TEMPLATE_GROUPS } from '@/lib/career/templates';
import type {
  MaterialsListResponse,
  ReferenceMaterialView,
} from '@/lib/career/materials-types';
import { type HolisticStreamStage } from './holistic-telemetry-panel';
import { resolveSynthesisStrategy } from '@/lib/career/optimizer/synthesis-presets';
import {
  buildLockedItemKey,
  listAllInlineEditActions,
} from '@/lib/career/optimizer/inline-edit-presets';
import { recommendPromptPackKeyForJob } from '@/lib/career/optimizer/pm-rubric';
import type { PromptPackView } from '@/lib/career/optimizer/types';
import {
  clampAgentPanePct,
  clampSplitEditorPct,
  DEFAULT_STUDIO_LAYOUT,
  loadStudioLayoutPrefs,
  saveStudioLayoutPrefs,
  STUDIO_LAYOUT_PRESETS,
} from '@/lib/career/studio-layout';
import {
  loadCustomModelPricing,
  normalizePricingKey,
  saveCustomModelPricing,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from '@/lib/career/optimizer/telemetry';
import { useSettingsStore } from '@/stores/settings-store';
import type {
  AgentDetectedIntent,
  AgentExecutionTier,
  AgentImageAttachment,
  Draft,
  FinalRecord,
  HolisticComposeProgressEvent,
  HolisticPlanSnapshot,
  HolisticSelectedMaterialItem,
  InlineEditActionDefinition,
  InlineEditSuggestionItem,
  Job,
  LockedResumeItem,
  QuotedResumeTarget,
  ResumeAgentMessage,
  ResumeAgentStreamEvent,
  ResumeAgentToolTrace,
  SynthesisScaleId,
} from '@/lib/career/types';
import type {
  CertificationsContent,
  CustomContent,
  EducationContent,
  LanguagesContent,
  PersonalInfoContent,
  ProjectsContent,
  Resume,
  ResumeSection,
  SkillsContent,
  SummaryContent,
  WorkExperienceContent,
} from '@/types/resume';

type DraftDetail = Draft & {
  latestMasterRevision: number;
  provisional: boolean;
  editedInEditor: boolean;
  previewText: string;
};

interface JobSummaryRow {
  job: Job;
  drafts: Draft[];
  finals: FinalRecord[];
}

export function HolisticJobsHub() {
  const router = useRouter();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [finals, setFinals] = useState<FinalRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [showQuickCreate, setShowQuickCreate] = useState(false);
  const [form, setForm] = useState({ company: '', title: '', jd: '', link: '' });
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [j, d, f] = await Promise.all([
        request<Job[]>('/api/career/jobs'),
        request<Draft[]>('/api/career/drafts'),
        request<FinalRecord[]>('/api/career/finals'),
      ]);
      setJobs(Array.isArray(j) ? j : []);
      setDrafts(Array.isArray(d) ? d : []);
      setFinals(Array.isArray(f) ? f : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载定制工作台列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const byJob = useMemo(() => {
    const byId = new Map<string, JobSummaryRow>(jobs.map((job) => [job.id, { job, drafts: [], finals: [] }]));
    for (const draft of drafts) byId.get(draft.jobId)?.drafts.push(draft);
    for (const final of finals) byId.get(final.jobId)?.finals.push(final);
    return Array.from(byId.values());
  }, [jobs, drafts, finals]);
  const search = useDeferredValue(query);
  const rows = useMemo<JobSummaryRow[]>(() => {
    const q = search.trim().toLowerCase();
    if (!q) return byJob;
    return byJob.filter(({ job }) => `${job.company} ${job.title} ${job.jd}`.toLowerCase().includes(q));
  }, [byJob, search]);

  const createQuickTailor = async () => {
    if (!form.title.trim() || !form.jd.trim()) {
      setError('请至少填写岗位名称与岗位 JD 内容');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await post<{ job: Job; draftId: string }>('/api/career/jobs/quick-tailor', {
        company: form.company.trim() || '目标公司',
        title: form.title.trim(),
        jd: form.jd.trim(),
        link: form.link.trim(),
      });
      toast.success('已建立定制岗位，正在进入 AI 定制工作台');
      emitSummaryRefresh();
      router.push(`/career/jobs/${res.draftId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建定制稿失败');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              C · AI 简历定制
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              AI 通读你的 A 库个人履历与全部项目/行业素材，自动甄选核心素材并为每个岗位整份重构简历；所有改写默认按岗隔离，不污染底稿。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href="/career/discover">← 去 B 区挑新岗位</Link>
            </Button>
            <Button
              size="sm"
              onClick={() => setShowQuickCreate((v) => !v)}
              className="bg-brand text-brand-foreground hover:bg-brand-hover"
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              粘贴新 JD 立即定制
            </Button>
          </div>
        </div>

        {showQuickCreate && (
          <div className="mt-4 space-y-3 rounded-lg border border-border bg-muted/30 p-4 text-xs">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <input
                type="text"
                value={form.company}
                onChange={(e) => setForm((p) => ({ ...p, company: e.target.value }))}
                placeholder="目标公司（如：某科技公司）"
                className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
              />
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                placeholder="岗位名称（如：AI 产品经理）"
                className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
              />
              <input
                type="text"
                value={form.link}
                onChange={(e) => setForm((p) => ({ ...p, link: e.target.value }))}
                placeholder="岗位链接（选填）"
                className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground"
              />
            </div>
            <textarea
              rows={6}
              value={form.jd}
              onChange={(e) => setForm((p) => ({ ...p, jd: e.target.value }))}
              placeholder="粘贴岗位 JD 原文…"
              className="w-full rounded-md border border-border bg-background p-3 text-xs text-foreground"
            />
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="ghost" onClick={() => setShowQuickCreate(false)}>
                取消
              </Button>
              <Button
                size="xs"
                disabled={creating}
                onClick={() => void createQuickTailor()}
                className="bg-brand text-brand-foreground hover:bg-brand-hover"
              >
                {creating ? '创建中…' : '✨ 进入工作台并让 AI 整份定制'}
              </Button>
            </div>
          </div>
        )}

        <div className="mt-4">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索已定制的公司或岗位名称…"
            className="h-9 w-full max-w-md rounded-md border border-border bg-background px-3 text-xs text-foreground"
          />
        </div>
      </section>

      {error && <Notice tone="error">{error}</Notice>}

      {loading ? (
        <div className="py-12 text-center text-xs text-muted-foreground">
          <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
          正在加载岗位定制记录…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          还没有正在定制的目标岗位。你可以{' '}
          <Link href="/career/discover" className="font-medium text-sky-700 underline dark:text-sky-300">
            前往 B · 意向采岗挑岗
          </Link>{' '}
          或点击右上角「粘贴新 JD 立即定制」。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {rows.map(({ job, drafts: jobDrafts, finals: jobFinals }) => {
            const latest = jobDrafts[0];
            const plan = latest?.overrides?.holisticPlan;
            return (
              <div
                key={job.id}
                className="flex flex-col justify-between rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs"
              >
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-foreground">
                        {job.company} · {job.title}
                      </h2>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {latest
                          ? `第 ${latest.version} 版草稿 · 预计 ${latest.pageCount || '?'} 页`
                          : '尚未生成草稿'}
                        {jobFinals.length > 0 ? ` · 已定稿 ${jobFinals.length} 版` : ''}
                        {' · '}
                        {formatTime(job.updatedAt)}
                      </p>
                    </div>
                    {plan ? (
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                        {plan.usedModel ? '✨ AI 已通盘重构' : '本地初排'}
                      </span>
                    ) : null}
                  </div>

                  {plan && plan.strategySummary.length > 0 && (
                    <p className="mt-2.5 line-clamp-2 rounded-md bg-muted/40 p-2.5 text-xs leading-5 text-muted-foreground">
                      {plan.strategySummary.join('；')}
                    </p>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {jobFinals[0] && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void downloadFinal(jobFinals[0].id, 'pdf')}
                      >
                        <Download className="mr-1 h-3 w-3" />
                        定稿 PDF
                      </Button>
                    )}
                  </div>
                  {latest ? (
                    <Button
                      size="sm"
                      asChild
                      className="bg-brand text-brand-foreground hover:bg-brand-hover"
                    >
                      <Link href={`/career/jobs/${latest.id}`}>进入定制与导出 →</Link>
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" asChild>
                      <Link href={`/career/new?jobId=${job.id}`}>生成首版草稿 →</Link>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function HolisticStudio({ draftId, active, onRetain }: DraftPageProps) {
  const [draft, setDraft] = useState<DraftDetail | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [resume, setResume] = useState<Resume | null>(null);
  const [finals, setFinals] = useState<FinalRecord[]>([]);
  const [allMaterials, setAllMaterials] = useState<ReferenceMaterialView[]>([]);
  const [promptPacks, setPromptPacks] = useState<PromptPackView[]>([]);

  const [loading, setLoading] = useState(true);
  const [composing, setComposing] = useState(false);
  const [savingSections, setSavingSections] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Left interactive Agent & strategy control
  const defaultSynthesisScaleId = useSettingsStore((s) => s.defaultSynthesisScaleId);
  const customSynthesisStrategies = useSettingsStore((s) => s.customSynthesisStrategies);
  const [pinnedMaterialIds, setPinnedMaterialIds] = useState<string[]>([]);
  const [synthesisScaleId, setSynthesisScaleId] = useState<SynthesisScaleId>(
    defaultSynthesisScaleId || 'graft',
  );
  const [promptPackId, setPromptPackId] = useState<string>('auto');
  const [scaleChangedPendingRecompose, setScaleChangedPendingRecompose] = useState(false);
  const [agentRunning, setAgentRunning] = useState(false);
  const [threadBusy, setThreadBusy] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [pendingAgentMsg, setPendingAgentMsg] = useState<PendingAgentUserMessage | null>(null);
  const [liveToolTraces, setLiveToolTraces] = useState<ResumeAgentToolTrace[]>([]);
  const [liveIntent, setLiveIntent] = useState<AgentDetectedIntent | null>(null);
  const [liveExecutionTier, setLiveExecutionTier] = useState<AgentExecutionTier | null>(null);
  const [liveReplyMarkdown, setLiveReplyMarkdown] = useState('');
  const [lockedItems, setLockedItems] = useState<LockedResumeItem[]>([]);
  const [quotedTarget, setQuotedTarget] = useState<QuotedResumeTarget | null>(null);
  const [inlineTarget, setInlineTarget] = useState<QuotedResumeTarget | null>(null);
  const [inlineLoading, setInlineLoading] = useState(false);
  const [inlineActiveActionId, setInlineActiveActionId] = useState<string | undefined>(undefined);
  const [inlineSuggestions, setInlineSuggestions] = useState<InlineEditSuggestionItem[]>([]);
  const [previewMatchedTarget, setPreviewMatchedTarget] = useState<QuotedResumeTarget | null>(null);

  const pinnedMaterialIdsRef = useRef<string[]>(pinnedMaterialIds);
  const synthesisScaleIdRef = useRef<SynthesisScaleId>(synthesisScaleId);
  const promptPackIdRef = useRef<string>(promptPackId);
  const lockedItemsRef = useRef<LockedResumeItem[]>(lockedItems);
  pinnedMaterialIdsRef.current = pinnedMaterialIds;
  synthesisScaleIdRef.current = synthesisScaleId;
  promptPackIdRef.current = promptPackId;
  lockedItemsRef.current = lockedItems;

  // Right editor / preview control (3 modes: preview | edit | split)
  const [rightView, setRightView] = useState<'preview' | 'edit' | 'split'>(() => {
    if (typeof window === 'undefined') return 'preview';
    const saved = window.localStorage.getItem('cw_studio_right_view');
    if (saved === 'edit' || saved === 'split' || saved === 'preview') return saved;
    return 'preview';
  });
  const [finalsDrawerOpen, setFinalsDrawerOpen] = useState(false);

  // Draggable split layout proportions + focus presets (hydrated on client mount)
  const [agentPanePct, setAgentPanePct] = useState(DEFAULT_STUDIO_LAYOUT.agentPanePct);
  const [splitEditorPct, setSplitEditorPct] = useState(DEFAULT_STUDIO_LAYOUT.splitEditorPct);
  const agentPanePctRef = useRef(agentPanePct);
  const splitEditorPctRef = useRef(splitEditorPct);
  agentPanePctRef.current = agentPanePct;
  splitEditorPctRef.current = splitEditorPct;
  const workbenchContainerRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const prefs = loadStudioLayoutPrefs();
    setAgentPanePct(prefs.agentPanePct);
    setSplitEditorPct(prefs.splitEditorPct);
  }, []);

  const applyFocusPreset = useCallback((pct: number) => {
    const next = clampAgentPanePct(pct);
    setAgentPanePct(next);
    agentPanePctRef.current = next;
    saveStudioLayoutPrefs({ agentPanePct: next });
  }, []);
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyFinalId, setApplyFinalId] = useState<string | null>(null);
  const [promotedKeys, setPromotedKeys] = useState<Record<string, boolean>>({});
  const [conflictSections, setConflictSections] = useState<ResumeSection[] | null>(null);
  const [livePreviewSections, setLivePreviewSections] = useState<ResumeSection[] | null>(null);
  const [refreshingSync, setRefreshingSync] = useState(false);
  const inlineDirtyRef = useRef(false);
  const livePreviewSectionsRef = useRef<ResumeSection[] | null>(null);
  const prevActiveRef = useRef(active);

  useEffect(() => {
    setLivePreviewSections(null);
    livePreviewSectionsRef.current = null;
  }, [resume]);

  useEffect(() => {
    // Only keep a draft mounted in the background while a stream/AI run is actively executing.
    onRetain(draftId, composing || agentRunning);
  }, [agentRunning, composing, draftId, onRetain]);

  const autoComposeTriggeredRef = useRef(false);
  const loadedDraftIdRef = useRef<string | null>(null);
  const latestRevisionRef = useRef<number>(0);
  const composeAbortRef = useRef<AbortController | null>(null);

  // Streaming progress & 5-metric telemetry state
  const [streamStage, setStreamStage] = useState<HolisticStreamStage>('idle');
  const [stageMessage, setStageMessage] = useState('');
  const [liveSectionHint, setLiveSectionHint] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [reasoningStream, setReasoningStream] = useState('');
  const [outputStream, setOutputStream] = useState('');
  const [streamMaterials, setStreamMaterials] = useState<HolisticSelectedMaterialItem[]>([]);
  const [liveTelemetry, setLiveTelemetry] = useState<HolisticTelemetrySnapshot | null>(null);
  const [customRate, setCustomRate] = useState<CustomModelPricingOverride | null>(null);

  const [aiModelMeta, setAiModelMeta] = useState<{ modelId: string; baseURL: string }>({
    modelId: '',
    baseURL: '',
  });
  useEffect(() => {
    const hdrs = modelHeaders();
    setAiModelMeta({
      modelId: hdrs['x-model'] ?? '',
      baseURL: hdrs['x-base-url'] ?? '',
    });
  }, [composing, agentRunning, draft?.id]);

  const activeModelId =
    liveTelemetry?.modelId || draft?.overrides?.holisticPlan?.telemetry?.modelId || aiModelMeta.modelId;
  const activeBaseURL = aiModelMeta.baseURL;

  useEffect(() => {
    const map = loadCustomModelPricing();
    const key = normalizePricingKey(activeModelId);
    setCustomRate(map[key] ?? map['*'] ?? null);
  }, [activeModelId]);

  const handleSaveCustomRate = useCallback(
    (nextRate: CustomModelPricingOverride | null) => {
      const map = loadCustomModelPricing();
      const key = normalizePricingKey(activeModelId);
      if (nextRate) {
        map[key] = nextRate;
      } else {
        delete map[key];
      }
      saveCustomModelPricing(map);
      setCustomRate(nextRate);
    },
    [activeModelId],
  );

  useEffect(() => {
    if (!composing && !agentRunning) return;
    const start = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 250);
    return () => window.clearInterval(timer);
  }, [composing, agentRunning]);

  const stopActiveRun = useCallback(() => {
    composeAbortRef.current?.abort();
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const loadedDraft = await request<DraftDetail>(`/api/career/drafts/${draftId}`);
      setDraft(loadedDraft);
      latestRevisionRef.current = loadedDraft.revision;

      const [loadedJob, loadedResume, loadedFinals, matRes, promptsRes] = await Promise.all([
        request<Job>(`/api/career/jobs/${loadedDraft.jobId}`).catch(() => null),
        request<Resume>(`/api/resume/${loadedDraft.resumeId}`).catch(() => null),
        request<FinalRecord[]>('/api/career/finals').catch(() => []),
        request<MaterialsListResponse>('/api/career/materials?limit=200').catch(() => null),
        request<{ items?: PromptPackView[] }>('/api/career/prompts').catch(() => null),
      ]);

      setJob(loadedJob);
      setResume(loadedResume);
      setFinals(
        (Array.isArray(loadedFinals) ? loadedFinals : []).filter(
          (f) => f.jobId === loadedDraft.jobId || f.draftId === loadedDraft.id,
        ),
      );
      if (matRes?.items) {
        setAllMaterials(matRes.items);
      }
      if (Array.isArray(promptsRes?.items)) {
        setPromptPacks(promptsRes.items);
      }

      // Never pre-fill static pool items: empty pinnedMaterialIds enables full-pool JD recall!
      const savedSession = loadedDraft.overrides?.agentSession;
      if (savedSession?.pinnedMaterialIds) {
        setPinnedMaterialIds(savedSession.pinnedMaterialIds);
      } else {
        setPinnedMaterialIds([]);
      }
      const savedScale =
        savedSession?.synthesisScaleId ??
        loadedDraft.overrides?.holisticPlan?.synthesisScaleId;
      if (savedScale) {
        setSynthesisScaleId(savedScale);
      }
      const savedPackId =
        savedSession?.promptPackId ??
        loadedDraft.overrides?.initialContext?.promptPackId ??
        'auto';
      setPromptPackId(savedPackId || 'auto');
      setLockedItems(loadedDraft.overrides?.lockedItems ?? []);
      setConflictSections(null);
      setPendingAgentMsg(null);
      setError(null);
      return loadedDraft;
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载定制工作台失败');
      return null;
    } finally {
      setLoading(false);
    }
  }, [draftId]);

  const syncRevision = useCallback((nextRev?: number) => {
    if (typeof nextRev !== 'number' || !Number.isFinite(nextRev)) return;
    latestRevisionRef.current = nextRev;
    setDraft((prev) => (prev && prev.revision !== nextRev ? { ...prev, revision: nextRev } : prev));
    setResume((prev) => (prev && prev.revision !== nextRev ? { ...prev, revision: nextRev } : prev));
  }, []);

  const manualSyncRefresh = useCallback(async () => {
    setRefreshingSync(true);
    setConflictSections(null);
    await loadAll();
    setRefreshingSync(false);
    toast.success('已同步最新稿件状态');
  }, [loadAll]);

  const persistAgentPrefs = useCallback(
    async (patch: {
      synthesisScaleId?: SynthesisScaleId;
      pinnedMaterialIds?: string[];
      promptPackId?: string;
      lockedItems?: LockedResumeItem[];
    }) => {
      try {
        const res = await post<{ draft: DraftDetail; lockedItems?: LockedResumeItem[] }>(
          `/api/career/drafts/${draftId}/agent-prefs`,
          patch,
        );
        const latestSession = res?.draft?.overrides?.agentSession;
        const latestLocks = res?.draft?.overrides?.lockedItems ?? res?.lockedItems;
        if (latestSession || latestLocks !== undefined) {
          setDraft((prev) =>
            prev
              ? {
                  ...prev,
                  overrides: {
                    ...prev.overrides,
                    ...(latestSession ? { agentSession: latestSession } : {}),
                    ...(latestLocks !== undefined ? { lockedItems: latestLocks } : {}),
                  },
                }
              : res.draft,
          );
        }
      } catch {
        // non-blocking preference sync
      }
    },
    [draftId],
  );

  const handleChangeSynthesisScaleId = useCallback(
    (nextScaleId: SynthesisScaleId) => {
      synthesisScaleIdRef.current = nextScaleId;
      setSynthesisScaleId(nextScaleId);
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              overrides: {
                ...prev.overrides,
                agentSession: {
                  ...(prev.overrides.agentSession ?? {
                    pinnedMaterialIds: pinnedMaterialIdsRef.current,
                    messages: [],
                    snapshots: [],
                    updatedAt: new Date().toISOString(),
                  }),
                  synthesisScaleId: nextScaleId,
                },
              },
            }
          : prev,
      );
      if (draft?.overrides?.holisticPlan) {
        setScaleChangedPendingRecompose(true);
      }
      void persistAgentPrefs({ synthesisScaleId: nextScaleId });
    },
    [draft?.overrides?.holisticPlan, persistAgentPrefs],
  );

  const handleChangePinnedMaterialIds = useCallback(
    (nextIds: string[]) => {
      pinnedMaterialIdsRef.current = nextIds;
      setPinnedMaterialIds(nextIds);
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              overrides: {
                ...prev.overrides,
                agentSession: {
                  ...(prev.overrides.agentSession ?? {
                    synthesisScaleId: synthesisScaleIdRef.current,
                    messages: [],
                    snapshots: [],
                    updatedAt: new Date().toISOString(),
                  }),
                  pinnedMaterialIds: nextIds,
                },
              },
            }
          : prev,
      );
      void persistAgentPrefs({ pinnedMaterialIds: nextIds });
    },
    [persistAgentPrefs],
  );

  const handleChangePromptPackId = useCallback(
    (nextPackId: string) => {
      const normalized = nextPackId.trim() || 'auto';
      promptPackIdRef.current = normalized;
      setPromptPackId(normalized);
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              overrides: {
                ...prev.overrides,
                agentSession: {
                  ...(prev.overrides.agentSession ?? {
                    synthesisScaleId: synthesisScaleIdRef.current,
                    pinnedMaterialIds: pinnedMaterialIdsRef.current,
                    messages: [],
                    snapshots: [],
                    updatedAt: new Date().toISOString(),
                  }),
                  promptPackId: normalized,
                },
              },
            }
          : prev,
      );
      void persistAgentPrefs({ promptPackId: normalized });
    },
    [persistAgentPrefs],
  );

  const runCompose = useCallback(
    async (opts?: {
      instruction?: string;
      allowLocalFallback?: boolean;
      silentAuto?: boolean;
    }) => {
      composeAbortRef.current?.abort();
      const controller = new AbortController();
      composeAbortRef.current = controller;

      const activePinned = pinnedMaterialIdsRef.current;
      const activeScale = synthesisScaleIdRef.current;

      setComposing(true);
      setScaleChangedPendingRecompose(false);
      setStreamStage('selecting');
      setStageMessage('正在连接 AI 并构建个人资料库 RAG 索引…');
      setLiveSectionHint('');
      setReasoningStream('');
      setOutputStream('');
      setStreamMaterials([]);
      setLiveToolTraces([]);
      setLiveIntent(null);
      setLiveTelemetry(null);
      if (!opts?.silentAuto) setError(null);

      try {
        const aiHdrs = modelHeaders();
        const fp = typeof window !== 'undefined' ? window.localStorage.getItem('jade_fingerprint') : null;
        const pricingMap = loadCustomModelPricing();
        const activePricing =
          pricingMap[normalizePricingKey(aiHdrs['x-model'])] ?? pricingMap['*'] ?? undefined;
        const customStrategyObj = useSettingsStore
          .getState()
          .customSynthesisStrategies.find((s) => s.id === activeScale);

        const res = await fetch(`/api/career/drafts/${draftId}/compose`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(fp ? { 'x-fingerprint': fp } : {}),
            ...aiHdrs,
          },
          body: JSON.stringify({
            pinnedMaterialIds: activePinned,
            synthesisScaleId: activeScale,
            promptPackId: promptPackIdRef.current,
            ...(customStrategyObj ? { customSynthesisStrategy: customStrategyObj } : {}),
            ...(opts?.instruction?.trim()
              ? { customInstruction: opts.instruction.trim() }
              : {}),
            expectedRevision: latestRevisionRef.current || undefined,
            allowLocalFallback: opts?.allowLocalFallback === true,
            stream: true,
            ...(activePricing ? { customPricing: activePricing } : {}),
          }),
        });

        if (!res.ok) {
          const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errPayload.error || `请求失败（${res.status}）`);
        }

        let finalResult: { draft: DraftDetail; holisticPlan: HolisticPlanSnapshot } | null = null;
        const contentType = res.headers.get('content-type') || '';

        if (contentType.includes('application/x-ndjson') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const handleLine = (rawLine: string) => {
            const line = rawLine.trim();
            if (!line) return;
            const evt = JSON.parse(line) as
              | HolisticComposeProgressEvent
              | { type: 'done'; draft: DraftDetail; holisticPlan: HolisticPlanSnapshot }
              | { type: 'error'; error: string };

            if (evt.type === 'stage') {
              setStreamStage(evt.stage);
              setStageMessage(evt.message);
            } else if (evt.type === 'materials') {
              setStreamMaterials(evt.selectedMaterials);
              setLiveTelemetry(evt.telemetry);
            } else if (evt.type === 'delta') {
              setStreamStage(evt.phase);
              if (evt.reasoningDelta) {
                setReasoningStream((prev) => prev + evt.reasoningDelta);
              }
              if (evt.textDelta) {
                setOutputStream((prev) => prev + evt.textDelta);
              }
              if (evt.liveSectionHint) {
                setLiveSectionHint(evt.liveSectionHint);
              }
              setLiveTelemetry(evt.telemetry);
            } else if (evt.type === 'done') {
              finalResult = { draft: evt.draft, holisticPlan: evt.holisticPlan };
              if (evt.holisticPlan.telemetry) {
                setLiveTelemetry(evt.holisticPlan.telemetry);
              }
            } else if (evt.type === 'error') {
              throw new Error(evt.error || 'AI 定制生成失败');
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              handleLine(line);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) {
            handleLine(buffer);
          }
        } else {
          finalResult = (await res.json()) as {
            draft: DraftDetail;
            holisticPlan: HolisticPlanSnapshot;
          };
        }

        if (!finalResult) {
          throw new Error('未收到完整的定制生成结果，请重试');
        }

        const completed = finalResult as { draft: DraftDetail; holisticPlan: HolisticPlanSnapshot };
        setDraft(completed.draft);
        syncRevision(completed.draft.revision);
        setConflictSections(null);
        const refreshedResume = await request<Resume>(
          `/api/resume/${completed.draft.resumeId}`,
        ).catch(() => null);
        if (refreshedResume) {
          setResume({ ...refreshedResume, revision: completed.draft.revision });
        }

        setStreamStage('done');
        setStageMessage('已完成整份简历重构与锚点锁定');
        setLiveSectionHint('');

        const msg = completed.holisticPlan.usedModel
          ? `✨ AI 已完成整份简历重构（甄选 ${completed.holisticPlan.selectedMaterials.length} 份核心素材）`
          : '已完成本地初排草稿（如需深度重写表达，请在右上角设置 AI 模型后点击「重新定制」）';
        setNotice(msg);
        if (!opts?.silentAuto) toast.success(msg);
        emitSummaryRefresh();
      } catch (err) {
        const isAbort =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          setStreamStage('error');
          setStageMessage('已手动停止生成');
          toast.info('已手动停止本次 AI 定制生成');
        } else {
          const msg = err instanceof Error ? err.message : 'AI 定制生成失败';
          setStreamStage('error');
          setStageMessage(msg);
          setError(msg);
          toast.error(msg);
        }
      } finally {
        if (composeAbortRef.current === controller) {
          composeAbortRef.current = null;
        }
        setComposing(false);
      }
    },
    [draftId],
  );

  const handleChangeRightView = useCallback((nextView: 'preview' | 'edit' | 'split') => {
    setRightView(nextView);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('cw_studio_right_view', nextView);
      } catch {
        // ignore storage quota errors
      }
    }
  }, []);

  const runAgentChat = useCallback(
    async (
      userMessage: string,
      opts?: {
        skillId?: string;
        confirmProposedAction?: boolean;
        attachments?: AgentImageAttachment[];
        quotedTarget?: QuotedResumeTarget;
        threadId?: string;
      },
    ): Promise<boolean> => {
      const cleanAttachments = Array.isArray(opts?.attachments) ? opts.attachments : [];
      const cleanMsg =
        userMessage.trim() ||
        (cleanAttachments.length > 0 ? '请结合我发送的图片内容帮我分析并给出建议' : '');
      if (!cleanMsg) return false;
      composeAbortRef.current?.abort();
      const controller = new AbortController();
      composeAbortRef.current = controller;

      const activePinned = pinnedMaterialIdsRef.current;
      const activeScale = synthesisScaleIdRef.current;
      const storeState = useSettingsStore.getState();

      setPendingAgentMsg({
        content: cleanMsg,
        ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
        ...(opts?.skillId ? { skillId: opts.skillId } : {}),
        ...(opts?.confirmProposedAction ? { confirmProposedAction: true } : {}),
        status: 'sending',
      });
      setAgentRunning(true);
      setStreamStage('selecting');
      setStageMessage('正在识别你的意图与执行路径…');
      setLiveSectionHint('');
      setReasoningStream('');
      setOutputStream('');
      setLiveReplyMarkdown('');
      setLiveExecutionTier(null);
      setLiveToolTraces([]);
      setLiveIntent(null);
      setLiveTelemetry(null);
      setError(null);

      try {
        const aiHdrs = modelHeaders();
        const fp = typeof window !== 'undefined' ? window.localStorage.getItem('jade_fingerprint') : null;
        const pricingMap = loadCustomModelPricing();
        const activePricing =
          pricingMap[normalizePricingKey(aiHdrs['x-model'])] ?? pricingMap['*'] ?? undefined;
        const customStrategyObj = storeState.customSynthesisStrategies.find(
          (s) => s.id === activeScale,
        );

        const res = await fetch(`/api/career/drafts/${draftId}/agent-chat`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(fp ? { 'x-fingerprint': fp } : {}),
            ...aiHdrs,
          },
          body: JSON.stringify({
            message: cleanMsg,
            ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
            ...(opts?.quotedTarget ? { quotedTarget: opts.quotedTarget } : {}),
            ...(opts?.threadId ? { threadId: opts.threadId } : {}),
            chatMode: 'auto',
            ...(opts?.skillId ? { skillId: opts.skillId } : {}),
            ...(opts?.confirmProposedAction ? { confirmProposedAction: true } : {}),
            customSkills: storeState.customAgentSkills,
            disabledSkillIds: storeState.disabledSkillIds,
            pinnedMaterialIds: activePinned,
            synthesisScaleId: activeScale,
            promptPackId: promptPackIdRef.current,
            customSynthesisStrategies: storeState.customSynthesisStrategies,
            ...(customStrategyObj ? { customSynthesisStrategy: customStrategyObj } : {}),
            expectedRevision: latestRevisionRef.current || undefined,
            allowLocalFallback: !hasModel(),
            stream: true,
            ...(activePricing ? { customPricing: activePricing } : {}),
          }),
        });

        if (!res.ok) {
          const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errPayload.error || `Agent 请求失败（${res.status}）`);
        }

        let donePayload: {
          draft: DraftDetail;
          resume?: Resume;
          message: ResumeAgentMessage;
          mutatedResume: boolean;
        } | null = null;
        const contentType = res.headers.get('content-type') || '';

        if (contentType.includes('application/x-ndjson') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const handleLine = (rawLine: string) => {
            const line = rawLine.trim();
            if (!line) return;
            const evt = JSON.parse(line) as
              | ResumeAgentStreamEvent
              | {
                  type: 'done';
                  draft: DraftDetail;
                  resume?: Resume;
                  message: ResumeAgentMessage;
                  mutatedResume: boolean;
                }
              | { type: 'error'; error: string };

            if (evt.type === 'stage') {
              setStreamStage(evt.stage);
              setStageMessage(evt.message);
            } else if (evt.type === 'intent') {
              setLiveIntent(evt.intent);
              if (evt.executionTier) setLiveExecutionTier(evt.executionTier);
            } else if (evt.type === 'tool') {
              setLiveToolTraces((prev) => [...prev, evt.trace]);
            } else if (evt.type === 'delta') {
              setStreamStage(evt.phase);
              if (evt.reasoningDelta) {
                setReasoningStream((prev) => prev + evt.reasoningDelta);
              }
              if (evt.textDelta) {
                setOutputStream((prev) => prev + evt.textDelta);
              }
              if (evt.liveReplyMarkdown !== undefined && evt.liveReplyMarkdown) {
                setLiveReplyMarkdown(evt.liveReplyMarkdown);
              }
              if (evt.liveSectionHint) {
                setLiveSectionHint(evt.liveSectionHint);
              }
              setLiveTelemetry(evt.telemetry);
            } else if (evt.type === 'done') {
              donePayload = {
                draft: evt.draft,
                resume: evt.resume,
                message: evt.message,
                mutatedResume: evt.mutatedResume,
              };
            } else if (evt.type === 'error') {
              throw new Error(evt.error || 'Agent 响应失败');
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              handleLine(line);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) handleLine(buffer);
        } else {
          donePayload = (await res.json()) as {
            draft: DraftDetail;
            resume?: Resume;
            message: ResumeAgentMessage;
            mutatedResume: boolean;
          };
        }

        if (!donePayload) {
          throw new Error('未收到完整的 Agent 回复');
        }

        const completed = donePayload;
        const prevScaleBeforeTurn = synthesisScaleIdRef.current;
        const prevPackBeforeTurn = promptPackIdRef.current;
        const prevTemplateBeforeTurn = draft?.template;
        const nextAgentSession = completed.draft.overrides?.agentSession;

        if (nextAgentSession?.synthesisScaleId && nextAgentSession.synthesisScaleId !== prevScaleBeforeTurn) {
          synthesisScaleIdRef.current = nextAgentSession.synthesisScaleId;
          setSynthesisScaleId(nextAgentSession.synthesisScaleId);
          if (!completed.mutatedResume && completed.draft.overrides?.holisticPlan) {
            setScaleChangedPendingRecompose(true);
          }
        }
        if (nextAgentSession?.promptPackId && nextAgentSession.promptPackId !== prevPackBeforeTurn) {
          promptPackIdRef.current = nextAgentSession.promptPackId;
          setPromptPackId(nextAgentSession.promptPackId);
        }
        if (Array.isArray(nextAgentSession?.pinnedMaterialIds)) {
          pinnedMaterialIdsRef.current = nextAgentSession.pinnedMaterialIds;
          setPinnedMaterialIds(nextAgentSession.pinnedMaterialIds);
        }

        setDraft(completed.draft);
        syncRevision(completed.draft.revision);

        const templateChanged = Boolean(prevTemplateBeforeTurn && completed.draft.template !== prevTemplateBeforeTurn);
        if (completed.mutatedResume || templateChanged) {
          setConflictSections(null);
          if (completed.resume) {
            setResume({ ...completed.resume, revision: completed.draft.revision });
          } else {
            const refreshedResume = await request<Resume>(
              `/api/resume/${completed.draft.resumeId}`,
            ).catch(() => null);
            if (refreshedResume) {
              setResume({ ...refreshedResume, revision: completed.draft.revision });
            }
          }
        }
        if (completed.mutatedResume) {
          toast.success(
            `✍️ 已按指令更新：${(completed.message.changedScopes ?? ['简历内容']).join('、')}`,
          );
          emitSummaryRefresh();
        } else if (completed.message.settingsChanged?.length) {
          toast.success(
            `⚙️ Agent 已调整设置：${completed.message.settingsChanged.join(' · ')}`,
          );
          emitSummaryRefresh();
        }
        setStreamStage('done');
        setStageMessage('Agent 回复完成');
        setLiveSectionHint('');
        setPendingAgentMsg(null);
        return true;
      } catch (err) {
        const isAbort =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          setStreamStage('error');
          setStageMessage('已手动停止 Agent 响应');
          setPendingAgentMsg({
            content: cleanMsg,
            ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
            ...(opts?.skillId ? { skillId: opts.skillId } : {}),
            ...(opts?.confirmProposedAction ? { confirmProposedAction: true } : {}),
            status: 'error',
            error: '已手动停止 Agent 响应，可点击重试或放回输入框修改。',
          });
          toast.info('已停止本轮对话响应，原消息已保留');
        } else {
          const msg = err instanceof Error ? err.message : 'Agent 对话失败';
          setStreamStage('error');
          setStageMessage(msg);
          setError(msg);
          setPendingAgentMsg({
            content: cleanMsg,
            ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
            ...(opts?.skillId ? { skillId: opts.skillId } : {}),
            ...(opts?.confirmProposedAction ? { confirmProposedAction: true } : {}),
            status: 'error',
            error: msg,
          });
          toast.error(msg);
        }
        return false;
      } finally {
        if (composeAbortRef.current === controller) {
          composeAbortRef.current = null;
        }
        setAgentRunning(false);
        setLiveIntent(null);
        setLiveExecutionTier(null);
        setLiveReplyMarkdown('');
      }
    },
    [draftId],
  );

  const runThreadAction = useCallback(
    async (
      payload:
        | { action: 'create'; title?: string }
        | { action: 'switch'; threadId: string }
        | { action: 'rename'; threadId: string; title: string }
        | { action: 'delete'; threadId: string },
    ) => {
      setThreadBusy(true);
      setError(null);
      try {
        const res = await post<{ draft: DraftDetail }>(`/api/career/drafts/${draftId}/agent-threads`, payload);
        if (res?.draft) {
          setDraft(res.draft);
          syncRevision(res.draft.revision);
        }
        if (payload.action === 'create' || payload.action === 'switch' || payload.action === 'delete') {
          setPendingAgentMsg(null);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '对话操作失败';
        toast.error(msg);
      } finally {
        setThreadBusy(false);
      }
    },
    [draftId, syncRevision],
  );

  const runRollbackSnapshot = useCallback(
    async (snapshotId: string) => {
      if (!snapshotId) return;
      setRollingBackId(snapshotId);
      setError(null);
      try {
        const res = await post<{
          draft: DraftDetail;
          resume?: Resume;
          restoredSnapshot: { id: string; label: string };
        }>(`/api/career/drafts/${draftId}/agent-rollback`, {
          snapshotId,
          expectedRevision: latestRevisionRef.current || undefined,
        });
        setDraft(res.draft);
        syncRevision(res.draft.revision);
        setConflictSections(null);
        if (res.resume) {
          setResume({ ...res.resume, revision: res.draft.revision });
        } else {
          const refreshedResume = await request<Resume>(
            `/api/resume/${res.draft.resumeId}`,
          ).catch(() => null);
          if (refreshedResume) {
            setResume({ ...refreshedResume, revision: res.draft.revision });
          }
        }
        toast.success(`已回退到版本「${res.restoredSnapshot.label}」`);
        emitSummaryRefresh();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '回退版本失败';
        setError(msg);
        toast.error(msg);
      } finally {
        setRollingBackId(null);
      }
    },
    [draftId],
  );

  useEffect(() => {
    if (loadedDraftIdRef.current === draftId) return;
    loadedDraftIdRef.current = draftId;
    let current = true;
    void loadAll().then((loaded) => {
      if (
        current && loaded &&
        !loaded.overrides?.holisticPlan &&
        !autoComposeTriggeredRef.current &&
        hasModel()
      ) {
        autoComposeTriggeredRef.current = true;
        void runCompose({ silentAuto: true });
      }
    });
    return () => { current = false; };
    // Only run initial load once per draftId so scale/pin adjustments never get overwritten
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId]);

  const handleInlineDirtyChange = useCallback((dirty: boolean) => {
    inlineDirtyRef.current = dirty;
  }, []);

  const handleLiveSectionsChange = useCallback((nextSections: ResumeSection[]) => {
    livePreviewSectionsRef.current = nextSections;
    setLivePreviewSections(nextSections);
  }, []);

  // Silently re-sync revision & remote state when switching back to this tab in keep-alive workspace
  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (!active || wasActive || composing || agentRunning || loadedDraftIdRef.current !== draftId) {
      return;
    }
    let cancelled = false;
    void request<DraftDetail>(`/api/career/drafts/${draftId}`)
      .then(async (remoteDraft) => {
        if (cancelled) return;
        if (remoteDraft.revision !== latestRevisionRef.current) {
          setDraft(remoteDraft);
          syncRevision(remoteDraft.revision);
          setError(null);
          if (!inlineDirtyRef.current) {
            const remoteResume = await request<Resume>(`/api/resume/${remoteDraft.resumeId}`).catch(
              () => null,
            );
            if (!cancelled && remoteResume) {
              setResume({ ...remoteResume, revision: remoteDraft.revision });
            }
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active, agentRunning, composing, draftId, syncRevision]);

  const normalizeSectionsForCompare = (sectionsList: ResumeSection[] | undefined): string => {
    if (!Array.isArray(sectionsList)) return '[]';
    return JSON.stringify(
      sectionsList.map((s) => ({
        type: s.type,
        title: s.title,
        visible: s.visible !== false,
        content: s.content ?? {},
      })),
    );
  };

  const saveResumeSections = async (
    nextSections: ResumeSection[],
    successMsg?: string,
    opts?: { forceLatest?: boolean },
  ): Promise<boolean> => {
    if (!resume || !draft) return false;
    setSavingSections(true);
    setError(null);
    const applySavedState = async (savedResume: Resume) => {
      const nextRev =
        typeof savedResume.revision === 'number' ? savedResume.revision : latestRevisionRef.current;
      setResume({ ...savedResume, revision: nextRev });
      syncRevision(nextRev);
      setConflictSections(null);
      setLivePreviewSections(null);
      livePreviewSectionsRef.current = null;
      const refreshedDraft = await request<DraftDetail>(`/api/career/drafts/${draft.id}`).catch(
        () => null,
      );
      if (refreshedDraft) {
        setDraft(refreshedDraft);
        syncRevision(refreshedDraft.revision);
      }
      if (successMsg) toast.success(successMsg);
      emitSummaryRefresh();
    };

    try {
      const revToSend = latestRevisionRef.current || draft.revision || resume.revision;
      const updated = await put<Resume>(`/api/resume/${resume.id}`, {
        sections: nextSections,
        expectedRevision: revToSend,
      });
      await applySavedState(updated);
      return true;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      const rawMsg = err instanceof Error ? err.message : '保存修改失败';
      const isConflict =
        status === 409 || rawMsg.includes('另一个窗口') || rawMsg.includes('已被其他操作');

      if (isConflict) {
        try {
          const [serverDraft, serverResume] = await Promise.all([
            request<DraftDetail>(`/api/career/drafts/${draft.id}`),
            request<Resume>(`/api/resume/${resume.id}`).catch(() => null),
          ]);
          const loadedDigest = normalizeSectionsForCompare(resume.sections);
          const serverDigest = normalizeSectionsForCompare(serverResume?.sections);

          if (opts?.forceLatest || !serverResume || loadedDigest === serverDigest) {
            const retried = await put<Resume>(`/api/resume/${resume.id}`, {
              sections: nextSections,
              expectedRevision: serverDraft.revision,
            });
            await applySavedState(retried);
            return true;
          }

          // Real concurrent content change on server: sync latest revision token & offer 1-click resolution
          setDraft(serverDraft);
          syncRevision(serverDraft.revision);
          setConflictSections(nextSections);
          const conflictMsg =
            '检测到后台刚更新过简历正文（如 AI 改写或其它操作）。你当前输入的文字仍保留在编辑框中，请选择「以我当前修改为准直接保存」或「加载最新稿件」。';
          setError(conflictMsg);
          toast.warning('检测到版本变动，请点击上方按钮确认保存方式');
          return false;
        } catch {
          // Fall through to showing error + reload action
        }
      }

      setError(rawMsg);
      toast.error(rawMsg);
      return false;
    } finally {
      setSavingSections(false);
    }
  };

  const ensureInlineEditsSaved = async (): Promise<boolean> => {
    if (inlineDirtyRef.current && livePreviewSectionsRef.current) {
      return await saveResumeSections(livePreviewSectionsRef.current, '已自动保存当前修改');
    }
    return true;
  };

  const handleExportDraft = async (format: 'pdf' | 'docx') => {
    if (!draft) return;
    if (!(await ensureInlineEditsSaved())) return;
    try {
      await downloadDraftResume(draft.resumeId, format);
    } catch (e) {
      setError(e instanceof Error ? e.message : `导出 ${format.toUpperCase()} 失败`);
    }
  };

  const switchTemplate = async (template: string) => {
    if (!draft) return;
    setBusyKey('template');
    try {
      const updated = await put<DraftDetail>(`/api/career/drafts/${draft.id}`, {
        template,
        expectedRevision: latestRevisionRef.current || draft.revision,
      });
      setDraft(updated);
      syncRevision(updated.revision);
      const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(
        () => null,
      );
      if (updatedResume) setResume({ ...updatedResume, revision: updated.revision });
      toast.success('模板样式已切换');
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换模板失败');
    } finally {
      setBusyKey(null);
    }
  };

  const runFinalize = async () => {
    if (!draft) return;
    if (!(await ensureInlineEditsSaved())) return;
    setBusyKey('finalize');
    setError(null);
    try {
      const created = await post<FinalRecord>(`/api/career/drafts/${draft.id}/final`, {
        confirmProvisional: true,
      });
      setFinals((prev) => [created, ...prev]);
      toast.success(`已生成定稿 v${created.version}（Word + PDF）`);
      setNotice(`已生成定稿 v${created.version}，可直接下载投递或记录投递状态。`);
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '定稿失败');
    } finally {
      setBusyKey(null);
    }
  };

  const promoteProjectToMaster = async (
    key: string,
    title: string,
    period: string,
    bullets: string[],
  ) => {
    if (!draft || bullets.length === 0) return;
    setBusyKey(`promote:${key}`);
    try {
      const header = period ? `${title} | ${period}` : title;
      const res = await post<{ masterRevision: number; addedCount: number }>(
        `/api/career/drafts/${draft.id}/promote-to-master`,
        {
          section: '项目经历',
          header,
          targetGroup: title,
          bullets,
        },
      );
      setPromotedKeys((prev) => ({ ...prev, [key]: true }));
      toast.success(`已收入 A 库底稿（新增 ${res.addedCount} 条，母稿 v${res.masterRevision}）`);
      emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '收入 A 库底稿失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleLockItem = useCallback(
    (target: QuotedResumeTarget, overrideText?: string) => {
      const current = lockedItemsRef.current;
      const exists = current.some((l) => l.key === target.lockKey);
      const nextLocks = exists
        ? current.filter((l) => l.key !== target.lockKey)
        : [
            ...current,
            {
              key: target.lockKey,
              sectionType: target.sectionType,
              groupLabel: target.groupLabel,
              ...(target.anchorId ? { anchorId: target.anchorId } : {}),
              ...(target.bulletIndex !== undefined ? { bulletIndex: target.bulletIndex } : {}),
              textSnapshot: (overrideText ?? target.text).trim(),
              lockedAt: new Date().toISOString(),
            },
          ];
      lockedItemsRef.current = nextLocks;
      setLockedItems(nextLocks);
      void persistAgentPrefs({ lockedItems: nextLocks });
      toast.success(
        exists
          ? `🔓 已解锁「${target.groupLabel}」`
          : `🔒 已锁定「${target.groupLabel}」— 整稿重写与深度重构将保留原句`,
      );
    },
    [persistAgentPrefs],
  );

  const handleQuoteToChat = useCallback((target: QuotedResumeTarget) => {
    setQuotedTarget(target);
    toast.info(`已引用「${target.groupLabel}${target.bulletIndex !== undefined ? ` #${target.bulletIndex + 1}` : ''}」到左侧对话栏`);
  }, []);

  const applySuggestionToSections = (
    baseSections: ResumeSection[],
    sug: InlineEditSuggestionItem,
  ): ResumeSection[] => {
    return baseSections.map((sec) => {
      if (sec.type !== sug.sectionType && sec.id !== sug.sectionId) return sec;
      if (sec.type === 'summary' && sug.sectionType === 'summary') {
        return {
          ...sec,
          content: { ...(sec.content as SummaryContent), text: sug.after },
        };
      }
      if (sec.type === 'work_experience' && sug.sectionType === 'work_experience') {
        const items = [...((sec.content as WorkExperienceContent).items ?? [])];
        const targetIdx =
          sug.itemIndex !== undefined
            ? sug.itemIndex
            : items.findIndex((it) => it.company === sug.groupLabel || sug.groupLabel.includes(it.company));
        if (targetIdx >= 0 && targetIdx < items.length) {
          const item = { ...items[targetIdx] };
          const bullets = [...(item.highlights ?? [])];
          const bIdx =
            sug.bulletIndex !== undefined
              ? sug.bulletIndex
              : bullets.findIndex((b) => b.trim() === sug.before.trim());
          if (bIdx >= 0 && bIdx < bullets.length) {
            bullets[bIdx] = sug.after;
          } else if (bIdx >= 0) {
            bullets.push(sug.after);
          }
          item.highlights = bullets;
          items[targetIdx] = item;
          return { ...sec, content: { items } };
        }
      }
      if (sec.type === 'projects' && sug.sectionType === 'projects') {
        const items = [...((sec.content as ProjectsContent).items ?? [])];
        const targetIdx =
          sug.itemIndex !== undefined
            ? sug.itemIndex
            : items.findIndex((it) => it.name === sug.groupLabel || sug.groupLabel.includes(it.name));
        if (targetIdx >= 0 && targetIdx < items.length) {
          const item = { ...items[targetIdx] };
          const bullets = [...(item.highlights ?? [])];
          const bIdx =
            sug.bulletIndex !== undefined
              ? sug.bulletIndex
              : bullets.findIndex((b) => b.trim() === sug.before.trim());
          if (bIdx >= 0 && bIdx < bullets.length) {
            bullets[bIdx] = sug.after;
          } else if (bIdx >= 0) {
            bullets.push(sug.after);
          }
          item.highlights = bullets;
          items[targetIdx] = item;
          return { ...sec, content: { items } };
        }
      }
      return sec;
    });
  };

  const handleRunInlineAction = async (
    target: QuotedResumeTarget,
    action: InlineEditActionDefinition,
    customInstruction?: string,
  ) => {
    if (!draft) return;
    setInlineTarget(target);
    setInlineLoading(true);
    setInlineActiveActionId(action.id);
    setInlineSuggestions([]);
    try {
      const res = await post<{ items: InlineEditSuggestionItem[]; actionLabel: string }>(
        `/api/career/drafts/${draft.id}/inline-edit`,
        {
          target,
          actionId: action.id,
          ...(!action.builtin || action.id === 'custom_inline_prompt'
            ? { customAction: action }
            : {}),
          ...(customInstruction ? { customInstruction } : {}),
          promptPackId: promptPackIdRef.current,
          allowLocalFallback: !hasModel(),
        },
        modelHeaders(),
      );
      setInlineSuggestions(res.items ?? []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '单句精修失败';
      toast.error(msg);
    } finally {
      setInlineLoading(false);
    }
  };

  const handleAdoptInlineSuggestion = async (
    sug: InlineEditSuggestionItem,
    lockAfterAdopt: boolean,
  ) => {
    const baseSections = livePreviewSectionsRef.current ?? resume?.sections;
    if (!baseSections) return;
    const nextSections = applySuggestionToSections(baseSections, sug);
    const saved = await saveResumeSections(
      nextSections,
      lockAfterAdopt ? '已采用修改并锁定防重写 🔒' : '已采用本条精修',
    );
    if (!saved) return;

    if (lockAfterAdopt && !lockedItemsRef.current.some((l) => l.key === sug.lockKey)) {
      handleToggleLockItem(
        {
          lockKey: sug.lockKey,
          sectionType: sug.sectionType,
          sectionId: sug.sectionId,
          sectionTitle: sug.sectionType,
          groupLabel: sug.groupLabel,
          itemIndex: sug.itemIndex,
          bulletIndex: sug.bulletIndex,
          text: sug.after,
        },
        sug.after,
      );
    }

    setInlineSuggestions((prev) => {
      const rest = prev.filter((item) => item.id !== sug.id);
      if (rest.length === 0) setInlineTarget(null);
      return rest;
    });
    if (previewMatchedTarget?.lockKey === sug.lockKey) {
      setPreviewMatchedTarget((prev) => (prev ? { ...prev, text: sug.after } : null));
    }
  };

  const handleAdoptAllInlineSuggestions = async (items: InlineEditSuggestionItem[]) => {
    const baseSections = livePreviewSectionsRef.current ?? resume?.sections;
    if (!baseSections || items.length === 0) return;
    let accSections = baseSections;
    for (const sug of items) {
      accSections = applySuggestionToSections(accSections, sug);
    }
    const saved = await saveResumeSections(accSections, `已批量采用 ${items.length} 条精修建议`);
    if (saved) {
      setInlineSuggestions([]);
      setInlineTarget(null);
    }
  };

  const handleDismissInlineSuggestion = (sugIdOrMsgId: string, maybeSugId?: string) => {
    if (maybeSugId) {
      setDraft((prev) => {
        if (!prev?.overrides?.agentSession) return prev;
        const sess = prev.overrides.agentSession;
        const patchMsgs = (list: ResumeAgentMessage[]) =>
          list.map((m) =>
            m.id === sugIdOrMsgId
              ? {
                  ...m,
                  inlineSuggestions: (m.inlineSuggestions ?? []).filter(
                    (s) => s.id !== maybeSugId,
                  ),
                }
              : m,
          );
        return {
          ...prev,
          overrides: {
            ...prev.overrides,
            agentSession: {
              ...sess,
              messages: patchMsgs(sess.messages ?? []),
              ...(sess.threads
                ? {
                    threads: sess.threads.map((th) => ({
                      ...th,
                      messages: patchMsgs(th.messages),
                    })),
                  }
                : {}),
            },
          },
        };
      });
      return;
    }
    setInlineSuggestions((prev) => {
      const rest = prev.filter((item) => item.id !== sugIdOrMsgId);
      if (rest.length === 0) setInlineTarget(null);
      return rest;
    });
  };

  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const currentSections = livePreviewSections ?? resume?.sections;
    if (!currentSections) return;

    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() : '';
    const clickedEl = (e.target as HTMLElement | null)?.closest('li, p, span, div');
    const rawText = (sel && sel.length >= 6 ? sel : clickedEl?.textContent?.trim()) ?? '';
    if (!rawText || rawText.length < 6) return;

    const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
    const probe = norm(rawText.slice(0, 80));

    let found: QuotedResumeTarget | null = null;
    for (const sec of currentSections) {
      if (sec.visible === false) continue;
      if (sec.type === 'summary') {
        const txt = String((sec.content as SummaryContent)?.text ?? '').trim();
        if (txt && (norm(txt).includes(probe) || probe.includes(norm(txt).slice(0, 20)))) {
          found = {
            lockKey: 'summary',
            sectionType: 'summary',
            sectionId: sec.id,
            sectionTitle: sec.title || '个人简介',
            groupLabel: sec.title || '个人简介',
            text: txt,
          };
          break;
        }
      } else if (sec.type === 'work_experience') {
        const items = (sec.content as WorkExperienceContent)?.items ?? [];
        for (let iIdx = 0; iIdx < items.length; iIdx += 1) {
          const item = items[iIdx];
          const bullets = item.highlights ?? [];
          for (let bIdx = 0; bIdx < bullets.length; bIdx += 1) {
            const b = bullets[bIdx].trim();
            if (!b) continue;
            if (norm(b).includes(probe) || probe.includes(norm(b).slice(0, 18))) {
              found = {
                lockKey: buildLockedItemKey({
                  sectionType: 'work_experience',
                  anchorId: item.id,
                  groupLabel: item.company,
                  bulletIndex: bIdx,
                }),
                sectionType: 'work_experience',
                sectionId: sec.id,
                sectionTitle: sec.title || '工作经历',
                groupLabel: item.company || '工作经历',
                anchorId: item.id,
                itemIndex: iIdx,
                bulletIndex: bIdx,
                text: b,
              };
              break;
            }
          }
          if (found) break;
        }
      } else if (sec.type === 'projects') {
        const items = (sec.content as ProjectsContent)?.items ?? [];
        for (let pIdx = 0; pIdx < items.length; pIdx += 1) {
          const proj = items[pIdx];
          const bullets = proj.highlights ?? [];
          for (let bIdx = 0; bIdx < bullets.length; bIdx += 1) {
            const b = bullets[bIdx].trim();
            if (!b) continue;
            if (norm(b).includes(probe) || probe.includes(norm(b).slice(0, 18))) {
              found = {
                lockKey: buildLockedItemKey({
                  sectionType: 'projects',
                  anchorId: proj.id,
                  groupLabel: proj.name,
                  bulletIndex: bIdx,
                }),
                sectionType: 'projects',
                sectionId: sec.id,
                sectionTitle: sec.title || '项目经历',
                groupLabel: proj.name || '项目经历',
                anchorId: proj.id,
                itemIndex: pIdx,
                bulletIndex: bIdx,
                text: b,
              };
              break;
            }
          }
          if (found) break;
        }
      }
      if (found) break;
    }

    if (found) {
      setPreviewMatchedTarget(found);
      if (inlineTarget?.lockKey !== found.lockKey) {
        setInlineSuggestions([]);
      }
    }
  };

  const renderInteractivePreviewBar = () => {
    if (!previewMatchedTarget) return null;
    const isLocked = lockedItems.some((l) => l.key === previewMatchedTarget.lockKey);
    const quickPresets = listAllInlineEditActions([]).slice(0, 3);
    const showPopoverHere = inlineTarget?.lockKey === previewMatchedTarget.lockKey;

    return (
      <div className="mb-2.5 space-y-2 rounded-lg border border-brand/40 bg-background/95 p-2 text-xs shadow-sm backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="shrink-0 rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold text-brand">
              已选：{previewMatchedTarget.groupLabel}
              {previewMatchedTarget.bulletIndex !== undefined
                ? ` #${previewMatchedTarget.bulletIndex + 1}`
                : ''}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {previewMatchedTarget.text}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {quickPresets.map((act) => (
              <button
                key={act.id}
                type="button"
                disabled={inlineLoading}
                onClick={() => void handleRunInlineAction(previewMatchedTarget, act)}
                className="inline-flex items-center gap-0.5 rounded border border-border bg-card px-1.5 py-0.5 text-[10px] font-medium hover:border-brand/50"
              >
                <span>{act.icon}</span>
                <span>{act.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                if (showPopoverHere) {
                  setInlineTarget(null);
                  setInlineSuggestions([]);
                } else {
                  setInlineTarget(previewMatchedTarget);
                  setInlineSuggestions([]);
                }
              }}
              className="inline-flex items-center gap-0.5 rounded border border-brand/40 bg-brand/5 px-1.5 py-0.5 text-[10px] font-medium text-brand"
            >
              <Sparkles className="h-2.5 w-2.5" />
              更多
            </button>
            <button
              type="button"
              onClick={() => handleToggleLockItem(previewMatchedTarget)}
              className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                isLocked
                  ? 'border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200'
                  : 'border-border bg-card text-muted-foreground hover:text-foreground'
              }`}
              title={isLocked ? '点击解锁，允许整稿重写' : '锁定本条，整稿重写或深度重构时不覆盖'}
            >
              {isLocked ? <Lock className="h-2.5 w-2.5" /> : <Unlock className="h-2.5 w-2.5" />}
              {isLocked ? '已锁' : '锁定'}
            </button>
            <button
              type="button"
              onClick={() => handleQuoteToChat(previewMatchedTarget)}
              className="inline-flex items-center gap-0.5 rounded border border-sky-300 bg-sky-50/70 px-1.5 py-0.5 text-[10px] font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200"
            >
              <MessageSquare className="h-2.5 w-2.5" />
              引用到对话
            </button>
            <button
              type="button"
              onClick={() => setPreviewMatchedTarget(null)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              title="取消点选"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>

        {showPopoverHere && (
          <InlineDiffPopover
            target={previewMatchedTarget}
            loading={inlineLoading}
            suggestions={inlineSuggestions}
            activeActionId={inlineActiveActionId}
            onRunAction={(act, custom) => void handleRunInlineAction(previewMatchedTarget, act, custom)}
            onAdoptItem={(sug, lock) => void handleAdoptInlineSuggestion(sug, lock)}
            onAdoptAll={(items) => void handleAdoptAllInlineSuggestions(items)}
            onDismissItem={(id) => handleDismissInlineSuggestion(id)}
            onClose={() => {
              setInlineTarget(null);
              setInlineSuggestions([]);
            }}
          />
        )}
      </div>
    );
  };

  const plan = draft?.overrides?.holisticPlan;
  const latestFinal = finals[0] ?? null;
  const appliedScaleId = plan?.synthesisScaleId ?? synthesisScaleId;
  const appliedScaleName = resolveSynthesisStrategy(
    appliedScaleId,
    customSynthesisStrategies,
  ).name.replace('（推荐）', '');
  const selectedScaleName = resolveSynthesisStrategy(
    synthesisScaleId,
    customSynthesisStrategies,
  ).name.replace('（推荐）', '');
  const hasPendingScaleSwitch = Boolean(plan && appliedScaleId !== synthesisScaleId);
  const recommendedStyle = recommendPromptPackKeyForJob({
    title: job?.title || draft?.jobTitle,
    company: job?.company || draft?.company,
    jd: job?.jd,
  });
  const recommendedStyleKey = recommendedStyle.packKey;
  const activeStyleLabel = (() => {
    const resolvedKey = !promptPackId || promptPackId === 'auto' ? recommendedStyleKey : promptPackId;
    const matched = promptPacks.find(
      (p) => p.key === resolvedKey || p.id === resolvedKey,
    );
    const shortName = (matched?.name || plan?.promptPackName || resolvedKey)
      .replace(/^PM｜/, '')
      .trim();
    return promptPackId === 'auto' || !promptPackId ? `自动·${shortName}` : shortName;
  })();
  const previewResume = useMemo(
    () => (resume ? { ...resume, sections: livePreviewSections ?? resume.sections } : null),
    [resume, livePreviewSections],
  );

  if (loading && !draft) {
    return (
      <div className="py-16 text-center text-sm text-muted-foreground">
        <Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin" />
        正在准备 AI 简历定制工作台…
      </div>
    );
  }

  if (!draft) {
    return (
      <Notice tone="error">
        {error || '找不到该定制草稿，请返回 B · 意向采岗或 C · AI 简历定制首页重新进入。'}
      </Notice>
    );
  }

  return (
    <div className="flex flex-col gap-2.5 lg:h-[calc(100vh-146px)] lg:min-h-[580px] lg:overflow-hidden">
      {/* Compact Top Studio Header */}
      <section className="shrink-0 rounded-xl border border-border bg-card px-3.5 py-2.5 text-card-foreground shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h1 className="truncate text-base font-bold text-foreground">
              {draft.company} · {draft.jobTitle}
            </h1>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              第 {draft.version} 版 · 预计 {draft.pageCount || '?'} 页
            </span>
            {plan && (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  plan.usedModel
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                    : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                }`}
              >
                {plan.usedModel ? '✨ AI 定制完成' : '本地初排'}
              </span>
            )}
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
              {plan ? `尺度：${appliedScaleName}` : `预设：${selectedScaleName}`}
            </span>
            <span
              className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-800 dark:bg-violet-950/60 dark:text-violet-200"
              title="当前岗位采用的 PM 简历文风（可在左侧工作台切换或由 Agent 对话自动切换）"
            >
              文风：{activeStyleLabel}
            </span>
            {hasPendingScaleSwitch && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200">
                待切「{selectedScaleName}」
                <button
                  type="button"
                  disabled={composing || agentRunning}
                  onClick={() => void runCompose({ allowLocalFallback: !hasModel() })}
                  className="font-semibold underline hover:text-amber-700 dark:hover:text-amber-100"
                >
                  立即重写
                </button>
              </span>
            )}
            {latestFinal && (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200">
                已定版 v{latestFinal.version}
              </span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {/* 1-Click Co-Screen Proportion Presets */}
            <div
              className="hidden items-center rounded-lg border border-border bg-background p-0.5 text-[11px] lg:inline-flex"
              title="快速调整左右分栏比例（也可拖拽中间分割条自由调整）"
            >
              {STUDIO_LAYOUT_PRESETS.map((preset) => {
                const isMatched = Math.abs(agentPanePct - preset.agentPanePct) <= 2;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyFocusPreset(preset.agentPanePct)}
                    title={preset.description}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      isMatched
                        ? 'bg-foreground text-background'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <Button
              size="xs"
              variant="outline"
              disabled={refreshingSync || composing || agentRunning}
              onClick={() => void manualSyncRefresh()}
              title="从本地数据库重新同步最新草稿与预览"
            >
              <RefreshCw className={`mr-1 h-3 w-3 ${refreshingSync ? 'animate-spin' : ''}`} />
              {refreshingSync ? '同步中…' : '同步刷新'}
            </Button>
            <Button
              size="xs"
              disabled={composing || agentRunning}
              onClick={() =>
                void runCompose({
                  allowLocalFallback: !hasModel(),
                })
              }
              className="bg-brand text-brand-foreground hover:bg-brand-hover"
            >
              {composing ? (
                <>
                  <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                  AI 通盘重写中…
                </>
              ) : (
                <>
                  <Sparkles className="mr-1 h-3 w-3" />
                  {plan ? '重新通盘定制' : '立即通盘定制'}
                </>
              )}
            </Button>
          </div>
        </div>

        {!plan && !composing && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-1.5 text-xs text-sky-950 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
            <span>
              {hasModel()
                ? '尚未运行整份定制重构，点击「立即通盘定制」让 Agent 读取你的 A 库与全部项目/行业素材生成初稿。'
                : '尚未配置 AI 模型密钥。点击右上角「设置」配好 API 后即可一键定制，或点击右侧先生成本地规则初排版。'}
            </span>
            {!hasModel() && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void runCompose({ allowLocalFallback: true })}
              >
                用本地规则先排一版
              </Button>
            )}
          </div>
        )}
      </section>

      {error && (
        <Notice tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            <div className="flex flex-wrap items-center gap-2">
              {conflictSections && (
                <Button
                  size="xs"
                  disabled={savingSections}
                  onClick={() =>
                    void saveResumeSections(
                      conflictSections,
                      '已按当前手改内容直接保存并刷新预览',
                      { forceLatest: true },
                    )
                  }
                  className="bg-brand text-brand-foreground hover:bg-brand-hover"
                >
                  {savingSections ? '保存中…' : '以我当前修改为准直接保存'}
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={refreshingSync || savingSections}
                onClick={() => void manualSyncRefresh()}
              >
                <RefreshCw className={`mr-1 h-3 w-3 ${refreshingSync ? 'animate-spin' : ''}`} />
                {conflictSections ? '加载最新稿件（放弃本次手改）' : '同步刷新稿件'}
              </Button>
            </div>
          </div>
        </Notice>
      )}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {/* Two-Column Resizable Viewport-Locked Workbench */}
      <div
        ref={workbenchContainerRef}
        style={{ '--cw-agent-pct': `${agentPanePct}%` } as CSSProperties}
        className="flex flex-1 min-h-0 flex-col gap-3 lg:flex-row lg:gap-0 lg:overflow-hidden"
      >
        {/* Left Column: Persistent Interactive Resume Agent Workbench */}
        <div className="w-full min-w-0 shrink-0 lg:h-full lg:w-[var(--cw-agent-pct)]">
          <ResumeAgentPanel
            draft={draft}
            job={job}
            allMaterials={allMaterials}
            pinnedMaterialIds={pinnedMaterialIds}
            onChangePinnedMaterialIds={handleChangePinnedMaterialIds}
            synthesisScaleId={synthesisScaleId}
            onChangeSynthesisScaleId={handleChangeSynthesisScaleId}
            promptPacks={promptPacks}
            promptPackId={promptPackId}
            onChangePromptPackId={handleChangePromptPackId}
            scaleChangedPendingRecompose={scaleChangedPendingRecompose}
            onDismissScalePrompt={() => setScaleChangedPendingRecompose(false)}
            composing={composing}
            agentRunning={agentRunning}
            threadBusy={threadBusy}
            rollingBackId={rollingBackId}
            streamStage={composing || agentRunning ? streamStage : streamStage === 'idle' ? 'done' : streamStage}
            stageMessage={stageMessage}
            liveSectionHint={liveSectionHint}
            elapsedMs={elapsedMs}
            reasoningStream={reasoningStream}
            outputStream={outputStream}
            streamMaterials={streamMaterials}
            liveTelemetry={liveTelemetry}
            liveToolTraces={liveToolTraces}
            liveIntent={liveIntent}
            liveExecutionTier={liveExecutionTier}
            liveReplyMarkdown={liveReplyMarkdown}
            quotedTarget={quotedTarget}
            onClearQuotedTarget={() => setQuotedTarget(null)}
            lockedItems={lockedItems}
            onAdoptInlineSuggestion={(sug, lock) => void handleAdoptInlineSuggestion(sug, lock)}
            onDismissInlineSuggestion={(msgId, sugId) =>
              handleDismissInlineSuggestion(msgId, sugId)
            }
            activeModelId={activeModelId}
            activeBaseURL={activeBaseURL}
            customRate={customRate}
            onSaveCustomRate={handleSaveCustomRate}
            onRunCompose={(opts) => void runCompose(opts)}
            onSendAgentMessage={(msg, opts) => runAgentChat(msg, opts)}
            pendingUserMessage={pendingAgentMsg}
            onDismissPendingMessage={() => setPendingAgentMsg(null)}
            onStopActiveRun={stopActiveRun}
            onRollbackSnapshot={(sid) => void runRollbackSnapshot(sid)}
            onCreateThread={() => runThreadAction({ action: 'create' })}
            onSwitchThread={(tid) => runThreadAction({ action: 'switch', threadId: tid })}
            onRenameThread={(tid, title) => runThreadAction({ action: 'rename', threadId: tid, title })}
            onDeleteThread={(tid) => runThreadAction({ action: 'delete', threadId: tid })}
          />
        </div>

        {/* Main Left <-> Right Draggable Splitter */}
        <ResizableSplitHandle
          orientation="vertical"
          ariaLabel="调节 Agent 对话区与简历区宽度"
          title="左右拖拽自由调整 Agent 对话与右侧简历比例 · 双击恢复均衡"
          className="hidden lg:flex"
          onDragDelta={(deltaPx) => {
            const width = workbenchContainerRef.current?.getBoundingClientRect().width || 1200;
            const deltaPct = (deltaPx / Math.max(320, width)) * 100;
            setAgentPanePct((prev) => {
              const next = clampAgentPanePct(prev + deltaPct);
              agentPanePctRef.current = next;
              return next;
            });
          }}
          onDragEnd={() => saveStudioLayoutPrefs({ agentPanePct: agentPanePctRef.current })}
          onReset={() => applyFocusPreset(DEFAULT_STUDIO_LAYOUT.agentPanePct)}
          onStep={(dir) => applyFocusPreset(agentPanePctRef.current + dir * 3)}
        />

        {/* Right Column: Independent Scroll Modes (实时预览 / 在线直编 / 分屏对照) + Export & Apply */}
        <section className="flex h-[680px] min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:h-full">
          {/* Fixed Toolbar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-xs">
              <button
                type="button"
                onClick={() => handleChangeRightView('preview')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  rightView === 'preview'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Eye className="h-3 w-3" />
                实时预览
              </button>
              <button
                type="button"
                onClick={() => handleChangeRightView('edit')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  rightView === 'edit'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Pencil className="h-3 w-3" />
                在线直编
              </button>
              <button
                type="button"
                onClick={() => handleChangeRightView('split')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  rightView === 'split'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Columns2 className="h-3 w-3" />
                分屏对照
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label="选择简历模板"
                disabled={busyKey === 'template'}
                value={draft.template}
                onChange={(e) => void switchTemplate(e.target.value)}
                className="h-7 max-w-[150px] rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                {TEMPLATE_GROUPS.map((group) => (
                  <optgroup key={group} label={group}>
                    {ALL_TEMPLATES.filter((t) => t.group === group).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              <Button
                size="xs"
                variant="outline"
                disabled={savingSections}
                onClick={() => void handleExportDraft('pdf')}
              >
                <Download className="mr-1 h-3 w-3" />
                PDF
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={savingSections}
                onClick={() => void handleExportDraft('docx')}
              >
                <Download className="mr-1 h-3 w-3" />
                Word
              </Button>
              <Button
                size="xs"
                disabled={busyKey === 'finalize' || composing || agentRunning}
                onClick={() => void runFinalize()}
                className="bg-emerald-600 text-white hover:bg-emerald-700"
              >
                <FileCheck2 className="mr-1 h-3 w-3" />
                {busyKey === 'finalize' ? '生成中…' : '确认生成最终方案'}
              </Button>
              {finals.length > 0 && (
                <Button
                  size="xs"
                  variant={finalsDrawerOpen ? 'secondary' : 'outline'}
                  onClick={() => setFinalsDrawerOpen((v) => !v)}
                  className="border-emerald-300 text-emerald-800 dark:border-emerald-800 dark:text-emerald-200"
                >
                  已定稿 ({finals.length})
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setApplyFinalId(latestFinal?.id ?? null);
                  setApplyOpen(true);
                }}
              >
                <Send className="mr-1 h-3 w-3" />
                记录投递
              </Button>
            </div>
          </div>

          {/* Collapsible Finalized Versions & Mock Interview Drawer */}
          {finalsDrawerOpen && finals.length > 0 && (
            <div className="cw-scroll max-h-44 shrink-0 space-y-2 overflow-y-auto border-b border-border bg-emerald-50/40 p-3 text-xs dark:bg-emerald-950/20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                  已定稿版本（{finals.length} 版）
                </span>
                <div className="flex items-center gap-2">
                  {latestFinal && <InterviewStarter finalId={latestFinal.id} />}
                  <button
                    type="button"
                    onClick={() => setFinalsDrawerOpen(false)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                {finals.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-1.5"
                  >
                    <span>
                      <strong>定稿 v{item.version}</strong> · {item.pageCount} 页 ·{' '}
                      {formatTime(item.createdAt)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void downloadFinal(item.id, 'pdf')}
                      >
                        下载 PDF
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void downloadFinal(item.id, 'docx')}
                      >
                        下载 Word
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Independent Scroll Body */}
          {rightView === 'split' ? (
            <div
              ref={splitContainerRef}
              style={{ '--cw-split-pct': `${splitEditorPct}%` } as CSSProperties}
              className="flex flex-1 min-h-0 flex-col overflow-hidden xl:flex-row"
            >
              <div className="cw-scroll h-[var(--cw-split-pct)] min-h-0 min-w-0 shrink-0 overflow-y-auto p-3 xl:h-full xl:w-[var(--cw-split-pct)]">
                {resume && (
                  <InlineResumeSectionEditor
                    sections={resume.sections}
                    saving={savingSections}
                    aiBusy={composing || agentRunning}
                    promotedKeys={promotedKeys}
                    busyKey={busyKey}
                    lockedItems={lockedItems}
                    inlineTarget={inlineTarget}
                    inlineSuggestions={inlineSuggestions}
                    inlineLoading={inlineLoading}
                    inlineActiveActionId={inlineActiveActionId}
                    onToggleLockItem={handleToggleLockItem}
                    onOpenInlineEdit={(target) => {
                      setInlineTarget(target);
                      setInlineSuggestions([]);
                    }}
                    onRunInlineAction={(t, a, c) => void handleRunInlineAction(t, a, c)}
                    onAdoptInlineSuggestion={(sug, lock) =>
                      void handleAdoptInlineSuggestion(sug, lock)
                    }
                    onAdoptAllInlineSuggestions={(items) =>
                      void handleAdoptAllInlineSuggestions(items)
                    }
                    onDismissInlineSuggestion={(id) => handleDismissInlineSuggestion(id)}
                    onCloseInlineEdit={() => {
                      setInlineTarget(null);
                      setInlineSuggestions([]);
                    }}
                    onQuoteToChat={handleQuoteToChat}
                    onDirtyChange={handleInlineDirtyChange}
                    onSectionsChange={handleLiveSectionsChange}
                    onSave={(nextSections) =>
                      void saveResumeSections(nextSections, '已保存修改并同步实时预览')
                    }
                    onPromoteProject={(key, title, period, bullets) =>
                      void promoteProjectToMaster(key, title, period, bullets)
                    }
                  />
                )}
              </div>

              {/* Split Editor <-> Preview Handle (vertical on xl, horizontal below xl) */}
              <ResizableSplitHandle
                orientation="vertical"
                ariaLabel="调节在线直编与实时预览宽度"
                title="左右拖拽调整直编区与预览区宽度 · 双击恢复对半"
                className="hidden border-x border-border bg-muted/20 xl:flex"
                onDragDelta={(deltaPx) => {
                  const width = splitContainerRef.current?.getBoundingClientRect().width || 800;
                  const deltaPct = (deltaPx / Math.max(240, width)) * 100;
                  setSplitEditorPct((prev) => {
                    const next = clampSplitEditorPct(prev + deltaPct);
                    splitEditorPctRef.current = next;
                    return next;
                  });
                }}
                onDragEnd={() => saveStudioLayoutPrefs({ splitEditorPct: splitEditorPctRef.current })}
                onReset={() => {
                  const def = DEFAULT_STUDIO_LAYOUT.splitEditorPct;
                  setSplitEditorPct(def);
                  splitEditorPctRef.current = def;
                  saveStudioLayoutPrefs({ splitEditorPct: def });
                }}
                onStep={(dir) => {
                  const next = clampSplitEditorPct(splitEditorPctRef.current + dir * 4);
                  setSplitEditorPct(next);
                  splitEditorPctRef.current = next;
                  saveStudioLayoutPrefs({ splitEditorPct: next });
                }}
              />
              <ResizableSplitHandle
                orientation="horizontal"
                ariaLabel="调节在线直编与实时预览高度"
                title="上下拖拽调整直编区与预览区高度 · 双击恢复对半"
                className="flex border-y border-border bg-muted/20 xl:hidden"
                onDragDelta={(deltaPx) => {
                  const height = splitContainerRef.current?.getBoundingClientRect().height || 600;
                  const deltaPct = (deltaPx / Math.max(240, height)) * 100;
                  setSplitEditorPct((prev) => {
                    const next = clampSplitEditorPct(prev + deltaPct);
                    splitEditorPctRef.current = next;
                    return next;
                  });
                }}
                onDragEnd={() => saveStudioLayoutPrefs({ splitEditorPct: splitEditorPctRef.current })}
                onReset={() => {
                  const def = DEFAULT_STUDIO_LAYOUT.splitEditorPct;
                  setSplitEditorPct(def);
                  splitEditorPctRef.current = def;
                  saveStudioLayoutPrefs({ splitEditorPct: def });
                }}
                onStep={(dir) => {
                  const next = clampSplitEditorPct(splitEditorPctRef.current + dir * 4);
                  setSplitEditorPct(next);
                  splitEditorPctRef.current = next;
                  saveStudioLayoutPrefs({ splitEditorPct: next });
                }}
              />

              <div
                onClick={handlePreviewClick}
                className="cw-scroll min-h-0 min-w-0 flex-1 overflow-y-auto bg-zinc-100/80 p-3 dark:bg-zinc-900/60"
              >
                {renderInteractivePreviewBar()}
                {previewResume ? (
                  <div
                    className="mx-auto w-full max-w-[794px] cursor-pointer rounded bg-white shadow-sm"
                    title="点击任意经历要点即可选中精修、锁定或引用到左侧对话"
                  >
                    <ResumePreview resume={previewResume} />
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap rounded bg-white p-4 font-sans text-xs leading-6 text-zinc-900">
                    {draft.previewText}
                  </pre>
                )}
              </div>
            </div>
          ) : rightView === 'edit' ? (
            <div className="cw-scroll flex-1 min-h-0 overflow-y-auto p-3">
              {resume && (
                <InlineResumeSectionEditor
                  sections={resume.sections}
                  saving={savingSections}
                  aiBusy={composing || agentRunning}
                  promotedKeys={promotedKeys}
                  busyKey={busyKey}
                  lockedItems={lockedItems}
                  inlineTarget={inlineTarget}
                  inlineSuggestions={inlineSuggestions}
                  inlineLoading={inlineLoading}
                  inlineActiveActionId={inlineActiveActionId}
                  onToggleLockItem={handleToggleLockItem}
                  onOpenInlineEdit={(target) => {
                    setInlineTarget(target);
                    setInlineSuggestions([]);
                  }}
                  onRunInlineAction={(t, a, c) => void handleRunInlineAction(t, a, c)}
                  onAdoptInlineSuggestion={(sug, lock) =>
                    void handleAdoptInlineSuggestion(sug, lock)
                  }
                  onAdoptAllInlineSuggestions={(items) =>
                    void handleAdoptAllInlineSuggestions(items)
                  }
                  onDismissInlineSuggestion={(id) => handleDismissInlineSuggestion(id)}
                  onCloseInlineEdit={() => {
                    setInlineTarget(null);
                    setInlineSuggestions([]);
                  }}
                  onQuoteToChat={handleQuoteToChat}
                  onDirtyChange={handleInlineDirtyChange}
                  onSectionsChange={handleLiveSectionsChange}
                  onSave={(nextSections) =>
                    void saveResumeSections(nextSections, '已保存修改并同步实时预览')
                  }
                  onPromoteProject={(key, title, period, bullets) =>
                    void promoteProjectToMaster(key, title, period, bullets)
                  }
                />
              )}
            </div>
          ) : (
            <div
              onClick={handlePreviewClick}
              className="cw-scroll flex-1 min-h-0 overflow-y-auto bg-zinc-100/80 p-3 dark:bg-zinc-900/60"
            >
              {renderInteractivePreviewBar()}
              {previewResume ? (
                <div
                  className="mx-auto w-full max-w-[794px] cursor-pointer rounded bg-white shadow-sm"
                  title="点击任意经历要点即可选中精修、锁定或引用到左侧对话"
                >
                  <ResumePreview resume={previewResume} />
                </div>
              ) : (
                <pre className="whitespace-pre-wrap rounded bg-white p-4 font-sans text-xs leading-6 text-zinc-900">
                  {draft.previewText}
                </pre>
              )}
            </div>
          )}
        </section>
      </div>

      <QuickApplyModal
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        jobId={draft.jobId}
        company={draft.company}
        title={draft.jobTitle}
        finals={finals}
        defaultFinalId={applyFinalId}
        onSaved={() => {
          toast.success('投递记录已更新（可在右上角「投递记录」随时查看）');
          emitSummaryRefresh();
        }}
      />
    </div>
  );
}

function InlineResumeSectionEditor({
  sections,
  saving,
  aiBusy,
  promotedKeys,
  busyKey,
  lockedItems,
  inlineTarget,
  inlineSuggestions,
  inlineLoading,
  inlineActiveActionId,
  onToggleLockItem,
  onOpenInlineEdit,
  onRunInlineAction,
  onAdoptInlineSuggestion,
  onAdoptAllInlineSuggestions,
  onDismissInlineSuggestion,
  onCloseInlineEdit,
  onQuoteToChat,
  onDirtyChange,
  onSectionsChange,
  onSave,
  onPromoteProject,
}: {
  sections: ResumeSection[];
  saving: boolean;
  aiBusy?: boolean;
  promotedKeys: Record<string, boolean>;
  busyKey: string | null;
  lockedItems: LockedResumeItem[];
  inlineTarget: QuotedResumeTarget | null;
  inlineSuggestions: InlineEditSuggestionItem[];
  inlineLoading: boolean;
  inlineActiveActionId?: string;
  onToggleLockItem: (target: QuotedResumeTarget, overrideText?: string) => void;
  onOpenInlineEdit: (target: QuotedResumeTarget) => void;
  onRunInlineAction: (
    target: QuotedResumeTarget,
    action: InlineEditActionDefinition,
    custom?: string,
  ) => void;
  onAdoptInlineSuggestion: (sug: InlineEditSuggestionItem, lockAfterAdopt: boolean) => void;
  onAdoptAllInlineSuggestions: (items: InlineEditSuggestionItem[]) => void;
  onDismissInlineSuggestion: (id: string) => void;
  onCloseInlineEdit: () => void;
  onQuoteToChat: (target: QuotedResumeTarget) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSectionsChange?: (nextSections: ResumeSection[]) => void;
  onSave: (nextSections: ResumeSection[]) => void;
  onPromoteProject: (
    key: string,
    title: string,
    period: string,
    bullets: string[],
  ) => void;
}) {
  const [localSections, setLocalSections] = useState<ResumeSection[]>(sections);
  const [dirty, setDirty] = useState(false);
  const [morePersonalFieldsExpanded, setMorePersonalFieldsExpanded] = useState(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const onSectionsChangeRef = useRef(onSectionsChange);
  onSectionsChangeRef.current = onSectionsChange;

  useEffect(() => {
    setLocalSections(sections);
    setDirty(false);
    onDirtyChangeRef.current?.(false);
  }, [sections]);

  const commitLocalSections = (next: ResumeSection[]) => {
    setLocalSections(next);
    setDirty(true);
    onDirtyChangeRef.current?.(true);
    onSectionsChangeRef.current?.(next);
  };

  const mutateSection = (sectionId: string, updater: (sec: ResumeSection) => ResumeSection) => {
    commitLocalSections(localSections.map((s) => (s.id === sectionId ? updater(s) : s)));
  };

  const toggleSectionVisibility = (sectionId: string, visible: boolean) => {
    mutateSection(sectionId, (s) => ({ ...s, visible }));
  };

  const removeWholeSection = (sectionId: string) => {
    commitLocalSections(localSections.filter((s) => s.id !== sectionId));
  };

  const hiddenSections = localSections.filter((s) => s.visible === false);

  const renderSectionVisibilityActions = (sec: ResumeSection, allowDelete = false) => (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => toggleSectionVisibility(sec.id, false)}
        className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
        title="从右侧预览和导出中隐藏此板块（可随时恢复）"
      >
        <EyeOff className="h-3 w-3" />
        隐藏
      </button>
      {allowDelete && (
        <button
          type="button"
          onClick={() => removeWholeSection(sec.id)}
          className="inline-flex items-center gap-0.5 text-[11px] text-rose-600 hover:text-rose-700 dark:text-rose-400"
          title="从当前简历稿件中彻底删除该板块"
        >
          <Trash2 className="h-3 w-3" />
          删除板块
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-3 text-xs">
      <div className="sticky top-0 z-10 -mx-3 -mt-3 space-y-2 border-b border-border bg-background/95 px-3 py-2.5 backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-foreground">在线直接精修内容</span>
            <span className="ml-2 text-[11px] text-muted-foreground">
              支持全部板块与个人信息直编并 1:1 实时同步预览
            </span>
          </div>
          <Button
            size="xs"
            disabled={!dirty || saving || aiBusy}
            onClick={() => onSave(localSections)}
            className="bg-brand text-brand-foreground hover:bg-brand-hover"
          >
            {saving ? (
              <>
                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                保存中…
              </>
            ) : aiBusy ? (
              'AI 正在更新草稿…'
            ) : dirty ? (
              <>
                <Check className="mr-1 h-3 w-3" />
                保存修改到草稿
              </>
            ) : (
              '已保存最新修改'
            )}
          </Button>
        </div>

        {/* Sticky Section Quick-Jump Pills */}
        <div className="cw-scroll flex items-center gap-1 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[10px] text-muted-foreground">快速跳转：</span>
          {localSections
            .filter((s) => s.visible !== false)
            .map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() =>
                  document
                    .getElementById(`editor-sec-${sec.id}`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="shrink-0 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-foreground/85 hover:border-brand/50 hover:bg-background"
              >
                {sec.title || (sec.type === 'personal_info' ? '个人信息' : sec.type)}
              </button>
            ))}
        </div>
      </div>

      <div className="space-y-3 pt-1">
        {localSections
          .filter((s) => s.visible !== false)
          .map((sec) => {
            if (sec.type === 'personal_info') {
              const info = (sec.content ?? {}) as PersonalInfoContent;
              const hasExtraFilled = Boolean(
                info.age ||
                  info.gender ||
                  info.yearsOfExperience ||
                  info.educationLevel ||
                  info.hometown ||
                  info.website ||
                  info.politicalStatus,
              );
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">{sec.title || '个人信息'}</span>
                      <span className="text-[11px] text-muted-foreground">可直接修改并在下方实时预览</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMorePersonalFieldsExpanded((v) => !v)}
                      className="inline-flex items-center gap-0.5 text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                    >
                      {morePersonalFieldsExpanded ? (
                        <>
                          收起更多字段 <ChevronUp className="h-3 w-3" />
                        </>
                      ) : (
                        <>
                          + 更多个人字段{hasExtraFilled ? '（已填部分）' : ''} <ChevronDown className="h-3 w-3" />
                        </>
                      )}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">姓名</span>
                      <input
                        type="text"
                        value={info.fullName ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => ({
                            ...s,
                            content: { ...(s.content as PersonalInfoContent), fullName: e.target.value },
                          }))
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">求职岗位抬头</span>
                      <input
                        type="text"
                        value={info.jobTitle ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => ({
                            ...s,
                            content: { ...(s.content as PersonalInfoContent), jobTitle: e.target.value },
                          }))
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">手机 / 电话</span>
                      <input
                        type="text"
                        value={info.phone ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => ({
                            ...s,
                            content: { ...(s.content as PersonalInfoContent), phone: e.target.value },
                          }))
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">邮箱</span>
                      <input
                        type="text"
                        value={info.email ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => ({
                            ...s,
                            content: { ...(s.content as PersonalInfoContent), email: e.target.value },
                          }))
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">所在城市/住址</span>
                      <input
                        type="text"
                        value={info.location ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => ({
                            ...s,
                            content: { ...(s.content as PersonalInfoContent), location: e.target.value },
                          }))
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] text-muted-foreground">微信</span>
                      <input
                        type="text"
                        value={info.wechat ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => ({
                            ...s,
                            content: { ...(s.content as PersonalInfoContent), wechat: e.target.value },
                          }))
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                      />
                    </label>
                  </div>

                  {morePersonalFieldsExpanded && (
                    <div className="grid grid-cols-1 gap-2 border-t border-border/50 pt-2 sm:grid-cols-3">
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-muted-foreground">年龄</span>
                        <input
                          type="text"
                          value={info.age ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: { ...(s.content as PersonalInfoContent), age: e.target.value },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-muted-foreground">性别</span>
                        <input
                          type="text"
                          value={info.gender ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: { ...(s.content as PersonalInfoContent), gender: e.target.value },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-muted-foreground">工作年限</span>
                        <input
                          type="text"
                          value={info.yearsOfExperience ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: {
                                ...(s.content as PersonalInfoContent),
                                yearsOfExperience: e.target.value,
                              },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-muted-foreground">学历</span>
                        <input
                          type="text"
                          value={info.educationLevel ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: {
                                ...(s.content as PersonalInfoContent),
                                educationLevel: e.target.value,
                              },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-muted-foreground">籍贯</span>
                        <input
                          type="text"
                          value={info.hometown ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: { ...(s.content as PersonalInfoContent), hometown: e.target.value },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-muted-foreground">政治面貌</span>
                        <input
                          type="text"
                          value={info.politicalStatus ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: {
                                ...(s.content as PersonalInfoContent),
                                politicalStatus: e.target.value,
                              },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                      <label className="space-y-0.5 sm:col-span-3">
                        <span className="text-[10px] text-muted-foreground">个人网站 / 作品集链接</span>
                        <input
                          type="text"
                          value={info.website ?? ''}
                          onChange={(e) =>
                            mutateSection(sec.id, (s) => ({
                              ...s,
                              content: { ...(s.content as PersonalInfoContent), website: e.target.value },
                            }))
                          }
                          className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            }

            if (sec.type === 'summary') {
              const content = sec.content as SummaryContent;
              const sumText = content.text ?? '';
              const sumTarget: QuotedResumeTarget = {
                lockKey: 'summary',
                sectionType: 'summary',
                sectionId: sec.id,
                sectionTitle: sec.title || '个人简介',
                groupLabel: sec.title || '个人简介',
                text: sumText,
              };
              const sumLocked = lockedItems.some((l) => l.key === 'summary');
              return (
                <div
                  key={sec.id}
                  id={`editor-sec-${sec.id}`}
                  className={`scroll-mt-24 space-y-1.5 rounded-lg border p-3 ${
                    sumLocked
                      ? 'border-amber-300 bg-amber-50/30 dark:border-amber-800 dark:bg-amber-950/20'
                      : 'border-border/80'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-foreground">
                      <span>{sec.title}</span>
                      {sumLocked && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                          🔒 已锁防重写
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!sumText.trim()}
                        onClick={() => onOpenInlineEdit(sumTarget)}
                        className="inline-flex items-center gap-0.5 rounded border border-brand/40 bg-brand/5 px-1.5 py-0.5 text-[10px] font-medium text-brand hover:bg-brand/10"
                      >
                        <Sparkles className="h-2.5 w-2.5" />
                        选中即改
                      </button>
                      <button
                        type="button"
                        disabled={!sumText.trim()}
                        onClick={() => onToggleLockItem(sumTarget)}
                        className="inline-flex items-center gap-0.5 rounded border border-border bg-card px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                      >
                        {sumLocked ? <Lock className="h-2.5 w-2.5 text-amber-600" /> : <Unlock className="h-2.5 w-2.5" />}
                        {sumLocked ? '解锁' : '锁定'}
                      </button>
                      <button
                        type="button"
                        disabled={!sumText.trim()}
                        onClick={() => onQuoteToChat(sumTarget)}
                        className="inline-flex items-center gap-0.5 rounded border border-sky-300 bg-sky-50/70 px-1.5 py-0.5 text-[10px] text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                      >
                        <MessageSquare className="h-2.5 w-2.5" />
                        引用修改
                      </button>
                      {renderSectionVisibilityActions(sec)}
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={sumText}
                    onChange={(e) =>
                      mutateSection(sec.id, (s) => ({
                        ...s,
                        content: { text: e.target.value },
                      }))
                    }
                    className="w-full rounded-md border border-border bg-card p-2 text-xs leading-5 text-foreground"
                  />
                  {inlineTarget?.lockKey === 'summary' && (
                    <InlineDiffPopover
                      target={sumTarget}
                      loading={inlineLoading}
                      suggestions={inlineSuggestions}
                      activeActionId={inlineActiveActionId}
                      onRunAction={(act, custom) => onRunInlineAction(sumTarget, act, custom)}
                      onAdoptItem={onAdoptInlineSuggestion}
                      onAdoptAll={onAdoptAllInlineSuggestions}
                      onDismissItem={onDismissInlineSuggestion}
                      onClose={onCloseInlineEdit}
                    />
                  )}
                </div>
              );
            }

            if (sec.type === 'skills') {
              const content = sec.content as SkillsContent;
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2 rounded-lg border border-border/80 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-foreground">{sec.title}</div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          mutateSection(sec.id, (s) => {
                            const prev = (s.content as SkillsContent).categories ?? [];
                            return {
                              ...s,
                              content: {
                                categories: [
                                  ...prev,
                                  { id: `skill-cat-${Date.now()}`, name: '新增技能组', skills: [] },
                                ],
                              },
                            };
                          })
                        }
                        className="text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                      >
                        + 新增类别
                      </button>
                      {renderSectionVisibilityActions(sec)}
                    </div>
                  </div>
                  {(content.categories ?? []).map((cat, cIdx) => (
                    <div key={cat.id || cIdx} className="flex flex-col gap-1 sm:flex-row sm:items-center">
                      <input
                        type="text"
                        value={cat.name}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const prev = (s.content as SkillsContent).categories ?? [];
                            const next = prev.map((item, idx) =>
                              idx === cIdx ? { ...item, name: e.target.value } : item,
                            );
                            return { ...s, content: { categories: next } };
                          })
                        }
                        className="w-full rounded border border-border bg-card px-2 py-1 font-medium text-foreground sm:w-36"
                      />
                      <input
                        type="text"
                        value={(cat.skills ?? []).join('、')}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const prev = (s.content as SkillsContent).categories ?? [];
                            const next = prev.map((item, idx) =>
                              idx === cIdx
                                ? {
                                    ...item,
                                    skills: e.target.value
                                      .split(/[、,，]/)
                                      .map((v) => v.trim())
                                      .filter(Boolean),
                                  }
                                : item,
                            );
                            return { ...s, content: { categories: next } };
                          })
                        }
                        placeholder="用顿号分隔技能"
                        className="flex-1 rounded border border-border bg-card px-2 py-1 text-foreground"
                      />
                      <button
                        type="button"
                        aria-label="删除技能类别"
                        onClick={() =>
                          mutateSection(sec.id, (s) => {
                            const prev = (s.content as SkillsContent).categories ?? [];
                            return { ...s, content: { categories: prev.filter((_, idx) => idx !== cIdx) } };
                          })
                        }
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            }

            if (sec.type === 'work_experience') {
              const content = sec.content as WorkExperienceContent;
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2.5 rounded-lg border border-border/80 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-foreground">{sec.title}</div>
                    {renderSectionVisibilityActions(sec)}
                  </div>
                  {(content.items ?? []).map((item, idx) => (
                    <div
                      key={item.id || idx}
                      className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                          <Lock className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                          {item.company}
                          {item.position ? ` · ${item.position}` : ''}
                          {item.startDate
                            ? ` (${item.startDate} – ${item.endDate || '至今'})`
                            : ''}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(item.highlights ?? []).length > 0 && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenInlineEdit({
                                    lockKey: buildLockedItemKey({
                                      sectionType: 'work_experience',
                                      anchorId: item.id,
                                      groupLabel: item.company,
                                    }),
                                    sectionType: 'work_experience',
                                    sectionId: sec.id,
                                    sectionTitle: sec.title || '工作经历',
                                    groupLabel: item.company || '工作经历',
                                    anchorId: item.id,
                                    itemIndex: idx,
                                    text: (item.highlights ?? []).join('\n'),
                                    bullets: item.highlights ?? [],
                                  })
                                }
                                className="inline-flex items-center gap-0.5 rounded border border-brand/40 bg-brand/5 px-1.5 py-0.5 text-[10px] font-medium text-brand hover:bg-brand/10"
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                                整段微调
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onQuoteToChat({
                                    lockKey: buildLockedItemKey({
                                      sectionType: 'work_experience',
                                      anchorId: item.id,
                                      groupLabel: item.company,
                                    }),
                                    sectionType: 'work_experience',
                                    sectionId: sec.id,
                                    sectionTitle: sec.title || '工作经历',
                                    groupLabel: item.company || '工作经历',
                                    anchorId: item.id,
                                    itemIndex: idx,
                                    text: (item.highlights ?? []).join('\n'),
                                    bullets: item.highlights ?? [],
                                  })
                                }
                                className="inline-flex items-center gap-0.5 rounded border border-sky-300 bg-sky-50/70 px-1.5 py-0.5 text-[10px] text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                              >
                                <MessageSquare className="h-2.5 w-2.5" />
                                引用整段
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              mutateSection(sec.id, (s) => {
                                const items = (s.content as WorkExperienceContent).items ?? [];
                                return {
                                  ...s,
                                  content: {
                                    items: items.map((w, wIdx) =>
                                      wIdx === idx
                                        ? { ...w, highlights: [...(w.highlights ?? []), ''] }
                                        : w,
                                    ),
                                  },
                                };
                              })
                            }
                            className="text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                          >
                            + 新增要点
                          </button>
                        </div>
                      </div>
                      {inlineTarget?.lockKey ===
                        buildLockedItemKey({
                          sectionType: 'work_experience',
                          anchorId: item.id,
                          groupLabel: item.company,
                        }) && (
                        <InlineDiffPopover
                          target={inlineTarget}
                          loading={inlineLoading}
                          suggestions={inlineSuggestions}
                          activeActionId={inlineActiveActionId}
                          onRunAction={(act, custom) =>
                            onRunInlineAction(inlineTarget, act, custom)
                          }
                          onAdoptItem={onAdoptInlineSuggestion}
                          onAdoptAll={onAdoptAllInlineSuggestions}
                          onDismissItem={onDismissInlineSuggestion}
                          onClose={onCloseInlineEdit}
                        />
                      )}
                      {(item.highlights ?? []).map((bullet, bIdx) => {
                        const bLockKey = buildLockedItemKey({
                          sectionType: 'work_experience',
                          anchorId: item.id,
                          groupLabel: item.company,
                          bulletIndex: bIdx,
                        });
                        const isBulletLocked = lockedItems.some((l) => l.key === bLockKey);
                        const bTarget: QuotedResumeTarget = {
                          lockKey: bLockKey,
                          sectionType: 'work_experience',
                          sectionId: sec.id,
                          sectionTitle: sec.title || '工作经历',
                          groupLabel: item.company || '工作经历',
                          anchorId: item.id,
                          itemIndex: idx,
                          bulletIndex: bIdx,
                          text: bullet,
                        };
                        return (
                          <div key={bIdx} className="space-y-1">
                            <div className="flex items-start gap-1.5">
                              <textarea
                                rows={2}
                                value={bullet}
                                onChange={(e) =>
                                  mutateSection(sec.id, (s) => {
                                    const items = (s.content as WorkExperienceContent).items ?? [];
                                    return {
                                      ...s,
                                      content: {
                                        items: items.map((w, wIdx) =>
                                          wIdx === idx
                                            ? {
                                                ...w,
                                                highlights: (w.highlights ?? []).map((b, i) =>
                                                  i === bIdx ? e.target.value : b,
                                                ),
                                              }
                                            : w,
                                        ),
                                      },
                                    };
                                  })
                                }
                                className={`flex-1 rounded border p-1.5 text-xs leading-5 text-foreground ${
                                  isBulletLocked
                                    ? 'border-amber-400 bg-amber-50/40 dark:border-amber-700 dark:bg-amber-950/20'
                                    : 'border-border bg-card'
                                }`}
                              />
                              <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  disabled={!bullet.trim()}
                                  onClick={() => onOpenInlineEdit(bTarget)}
                                  title="选中即改（精简 / 突出个人贡献 / 结果前置）"
                                  className="rounded border border-brand/30 bg-brand/5 p-1 text-brand hover:bg-brand/15"
                                >
                                  <Sparkles className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={!bullet.trim()}
                                  onClick={() => onToggleLockItem(bTarget)}
                                  title={
                                    isBulletLocked
                                      ? '点击解锁本条'
                                      : '锁定本条（整稿重写与深度重构不可覆盖）'
                                  }
                                  className={`rounded border p-1 ${
                                    isBulletLocked
                                      ? 'border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200'
                                      : 'border-border bg-card text-muted-foreground hover:text-foreground'
                                  }`}
                                >
                                  {isBulletLocked ? (
                                    <Lock className="h-3 w-3" />
                                  ) : (
                                    <Unlock className="h-3 w-3" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  disabled={!bullet.trim()}
                                  onClick={() => onQuoteToChat(bTarget)}
                                  title="引用本条到左侧对话修改"
                                  className="rounded border border-sky-300 bg-sky-50/70 p-1 text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                                >
                                  <MessageSquare className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="删除要点"
                                  onClick={() =>
                                    mutateSection(sec.id, (s) => {
                                      const items = (s.content as WorkExperienceContent).items ?? [];
                                      return {
                                        ...s,
                                        content: {
                                          items: items.map((w, wIdx) =>
                                            wIdx === idx
                                              ? {
                                                  ...w,
                                                  highlights: (w.highlights ?? []).filter(
                                                    (_, i) => i !== bIdx,
                                                  ),
                                                }
                                              : w,
                                          ),
                                        },
                                      };
                                    })
                                  }
                                  className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            {inlineTarget?.lockKey === bLockKey && (
                              <InlineDiffPopover
                                target={bTarget}
                                loading={inlineLoading}
                                suggestions={inlineSuggestions}
                                activeActionId={inlineActiveActionId}
                                onRunAction={(act, custom) => onRunInlineAction(bTarget, act, custom)}
                                onAdoptItem={onAdoptInlineSuggestion}
                                onAdoptAll={onAdoptAllInlineSuggestions}
                                onDismissItem={onDismissInlineSuggestion}
                                onClose={onCloseInlineEdit}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              );
            }

            if (sec.type === 'projects') {
              const content = sec.content as ProjectsContent;
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2.5 rounded-lg border border-border/80 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-foreground">{sec.title}</div>
                    {renderSectionVisibilityActions(sec)}
                  </div>
                  {(content.items ?? []).map((proj, pIdx) => {
                    const pKey = proj.id || `proj-${pIdx}`;
                    const period =
                      proj.startDate || proj.endDate
                        ? `${proj.startDate ?? ''}${proj.endDate ? ` - ${proj.endDate}` : ''}`
                        : '';
                    const isPromoted = Boolean(promotedKeys[pKey]);
                    return (
                      <div
                        key={pKey}
                        className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <input
                            type="text"
                            value={proj.name}
                            onChange={(e) =>
                              mutateSection(sec.id, (s) => {
                                const items = (s.content as ProjectsContent).items ?? [];
                                return {
                                  ...s,
                                  content: {
                                    items: items.map((p, i) =>
                                      i === pIdx ? { ...p, name: e.target.value } : p,
                                    ),
                                  },
                                };
                              })
                            }
                            className="min-w-[200px] flex-1 rounded border border-border bg-card px-2 py-1 font-semibold text-foreground"
                          />
                        <div className="flex flex-wrap items-center gap-1.5">
                            {(proj.highlights ?? []).length > 0 && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenInlineEdit({
                                      lockKey: buildLockedItemKey({
                                        sectionType: 'projects',
                                        anchorId: proj.id,
                                        groupLabel: proj.name,
                                      }),
                                      sectionType: 'projects',
                                      sectionId: sec.id,
                                      sectionTitle: sec.title || '项目经历',
                                      groupLabel: proj.name || '项目经历',
                                      anchorId: proj.id,
                                      itemIndex: pIdx,
                                      text: (proj.highlights ?? []).join('\n'),
                                      bullets: proj.highlights ?? [],
                                    })
                                  }
                                  className="inline-flex items-center gap-0.5 rounded border border-brand/40 bg-brand/5 px-1.5 py-0.5 text-[10px] font-medium text-brand hover:bg-brand/10"
                                >
                                  <Sparkles className="h-2.5 w-2.5" />
                                  整段微调
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onQuoteToChat({
                                      lockKey: buildLockedItemKey({
                                        sectionType: 'projects',
                                        anchorId: proj.id,
                                        groupLabel: proj.name,
                                      }),
                                      sectionType: 'projects',
                                      sectionId: sec.id,
                                      sectionTitle: sec.title || '项目经历',
                                      groupLabel: proj.name || '项目经历',
                                      anchorId: proj.id,
                                      itemIndex: pIdx,
                                      text: (proj.highlights ?? []).join('\n'),
                                      bullets: proj.highlights ?? [],
                                    })
                                  }
                                  className="inline-flex items-center gap-0.5 rounded border border-sky-300 bg-sky-50/70 px-1.5 py-0.5 text-[10px] text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                                >
                                  <MessageSquare className="h-2.5 w-2.5" />
                                  引用整段
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              disabled={isPromoted || busyKey === `promote:${pKey}`}
                              onClick={() =>
                                onPromoteProject(
                                  pKey,
                                  proj.name,
                                  period,
                                  (proj.highlights ?? []).filter((b) => b.trim().length > 0),
                                )
                              }
                              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium ${
                                isPromoted
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'border-border bg-card text-foreground hover:bg-accent'
                              }`}
                            >
                              {isPromoted ? (
                                <>
                                  <BookmarkCheck className="h-3 w-3" />
                                  已收入 A 库
                                </>
                              ) : (
                                <>
                                  <FolderPlus className="h-3 w-3" />
                                  收入 A 库底稿
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                mutateSection(sec.id, (s) => {
                                  const items = (s.content as ProjectsContent).items ?? [];
                                  return {
                                    ...s,
                                    content: {
                                      items: items.map((p, i) =>
                                        i === pIdx
                                          ? { ...p, highlights: [...(p.highlights ?? []), ''] }
                                          : p,
                                      ),
                                    },
                                  };
                                })
                              }
                              className="text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                            >
                              + 要点
                            </button>
                            <button
                              type="button"
                              aria-label="删除该项目经历"
                              onClick={() =>
                                mutateSection(sec.id, (s) => {
                                  const items = (s.content as ProjectsContent).items ?? [];
                                  return {
                                    ...s,
                                    content: { items: items.filter((_, i) => i !== pIdx) },
                                  };
                                })
                              }
                              className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              title="删除该项目卡片"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {inlineTarget?.lockKey ===
                          buildLockedItemKey({
                            sectionType: 'projects',
                            anchorId: proj.id,
                            groupLabel: proj.name,
                          }) && (
                          <InlineDiffPopover
                            target={inlineTarget}
                            loading={inlineLoading}
                            suggestions={inlineSuggestions}
                            activeActionId={inlineActiveActionId}
                            onRunAction={(act, custom) =>
                              onRunInlineAction(inlineTarget, act, custom)
                            }
                            onAdoptItem={onAdoptInlineSuggestion}
                            onAdoptAll={onAdoptAllInlineSuggestions}
                            onDismissItem={onDismissInlineSuggestion}
                            onClose={onCloseInlineEdit}
                          />
                        )}

                        {(proj.highlights ?? []).map((bullet, bIdx) => {
                          const pLockKey = buildLockedItemKey({
                            sectionType: 'projects',
                            anchorId: proj.id,
                            groupLabel: proj.name,
                            bulletIndex: bIdx,
                          });
                          const isBulletLocked = lockedItems.some((l) => l.key === pLockKey);
                          const pTarget: QuotedResumeTarget = {
                            lockKey: pLockKey,
                            sectionType: 'projects',
                            sectionId: sec.id,
                            sectionTitle: sec.title || '项目经历',
                            groupLabel: proj.name || '项目经历',
                            anchorId: proj.id,
                            itemIndex: pIdx,
                            bulletIndex: bIdx,
                            text: bullet,
                          };
                          return (
                            <div key={bIdx} className="space-y-1">
                              <div className="flex items-start gap-1.5">
                                <textarea
                                  rows={2}
                                  value={bullet}
                                  onChange={(e) =>
                                    mutateSection(sec.id, (s) => {
                                      const items = (s.content as ProjectsContent).items ?? [];
                                      return {
                                        ...s,
                                        content: {
                                          items: items.map((p, i) =>
                                            i === pIdx
                                              ? {
                                                  ...p,
                                                  highlights: (p.highlights ?? []).map((b, bi) =>
                                                    bi === bIdx ? e.target.value : b,
                                                  ),
                                                }
                                              : p,
                                          ),
                                        },
                                      };
                                    })
                                  }
                                  className={`flex-1 rounded border p-1.5 text-xs leading-5 text-foreground ${
                                    isBulletLocked
                                      ? 'border-amber-400 bg-amber-50/40 dark:border-amber-700 dark:bg-amber-950/20'
                                      : 'border-border bg-card'
                                  }`}
                                />
                                <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
                                  <button
                                    type="button"
                                    disabled={!bullet.trim()}
                                    onClick={() => onOpenInlineEdit(pTarget)}
                                    title="选中即改（精简 / 突出个人贡献 / 结果前置）"
                                    className="rounded border border-brand/30 bg-brand/5 p-1 text-brand hover:bg-brand/15"
                                  >
                                    <Sparkles className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!bullet.trim()}
                                    onClick={() => onToggleLockItem(pTarget)}
                                    title={
                                      isBulletLocked
                                        ? '点击解锁本条'
                                        : '锁定本条（整稿重写与深度重构不可覆盖）'
                                    }
                                    className={`rounded border p-1 ${
                                      isBulletLocked
                                        ? 'border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200'
                                        : 'border-border bg-card text-muted-foreground hover:text-foreground'
                                    }`}
                                  >
                                    {isBulletLocked ? (
                                      <Lock className="h-3 w-3" />
                                    ) : (
                                      <Unlock className="h-3 w-3" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!bullet.trim()}
                                    onClick={() => onQuoteToChat(pTarget)}
                                    title="引用本条到左侧对话修改"
                                    className="rounded border border-sky-300 bg-sky-50/70 p-1 text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                                  >
                                    <MessageSquare className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="删除项目要点"
                                    onClick={() =>
                                      mutateSection(sec.id, (s) => {
                                        const items = (s.content as ProjectsContent).items ?? [];
                                        return {
                                          ...s,
                                          content: {
                                            items: items.map((p, i) =>
                                              i === pIdx
                                                ? {
                                                    ...p,
                                                    highlights: (p.highlights ?? []).filter(
                                                      (_, bi) => bi !== bIdx,
                                                    ),
                                                  }
                                                : p,
                                            ),
                                          },
                                        };
                                      })
                                    }
                                    className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                              {inlineTarget?.lockKey === pLockKey && (
                                <InlineDiffPopover
                                  target={pTarget}
                                  loading={inlineLoading}
                                  suggestions={inlineSuggestions}
                                  activeActionId={inlineActiveActionId}
                                  onRunAction={(act, custom) => onRunInlineAction(pTarget, act, custom)}
                                  onAdoptItem={onAdoptInlineSuggestion}
                                  onAdoptAll={onAdoptAllInlineSuggestions}
                                  onDismissItem={onDismissInlineSuggestion}
                                  onClose={onCloseInlineEdit}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            }

            if (sec.type === 'education') {
              const content = sec.content as EducationContent;
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2.5 rounded-lg border border-border/80 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-foreground">{sec.title || '教育背景'}</div>
                    {renderSectionVisibilityActions(sec)}
                  </div>
                  {(content.items ?? []).map((edu, idx) => (
                    <div
                      key={edu.id || idx}
                      className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                          <Lock className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                          {[edu.degree, edu.field, edu.institution].filter(Boolean).join(' · ')}
                          {edu.startDate
                            ? ` (${edu.startDate} – ${edu.endDate || '至今'})`
                            : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            mutateSection(sec.id, (s) => {
                              const items = (s.content as EducationContent).items ?? [];
                              return {
                                ...s,
                                content: {
                                  items: items.map((ed, eIdx) =>
                                    eIdx === idx
                                      ? { ...ed, highlights: [...(ed.highlights ?? []), ''] }
                                      : ed,
                                  ),
                                },
                              };
                            })
                          }
                          className="text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                        >
                          + 新增补充说明
                        </button>
                      </div>
                      {(edu.highlights ?? []).map((bullet, bIdx) => (
                        <div key={bIdx} className="flex items-start gap-1.5">
                          <textarea
                            rows={2}
                            value={bullet}
                            onChange={(e) =>
                              mutateSection(sec.id, (s) => {
                                const items = (s.content as EducationContent).items ?? [];
                                return {
                                  ...s,
                                  content: {
                                    items: items.map((ed, eIdx) =>
                                      eIdx === idx
                                        ? {
                                            ...ed,
                                            highlights: (ed.highlights ?? []).map((b, i) =>
                                              i === bIdx ? e.target.value : b,
                                            ),
                                          }
                                        : ed,
                                    ),
                                  },
                                };
                              })
                            }
                            className="flex-1 rounded border border-border bg-card p-1.5 text-xs leading-5 text-foreground"
                          />
                          <button
                            type="button"
                            aria-label="删除教育说明"
                            onClick={() =>
                              mutateSection(sec.id, (s) => {
                                const items = (s.content as EducationContent).items ?? [];
                                return {
                                  ...s,
                                  content: {
                                    items: items.map((ed, eIdx) =>
                                      eIdx === idx
                                        ? {
                                            ...ed,
                                            highlights: (ed.highlights ?? []).filter(
                                              (_, i) => i !== bIdx,
                                            ),
                                          }
                                        : ed,
                                    ),
                                  },
                                };
                              })
                            }
                            className="mt-1 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              );
            }

            if (sec.type === 'certifications') {
              const content = sec.content as CertificationsContent;
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2 rounded-lg border border-border/80 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-foreground">{sec.title}</div>
                    {renderSectionVisibilityActions(sec, true)}
                  </div>
                  {(content.items ?? []).map((cert, idx) => (
                    <div key={cert.id || idx} className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={cert.name}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const items = (s.content as CertificationsContent).items ?? [];
                            return {
                              ...s,
                              content: {
                                items: items.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c)),
                              },
                            };
                          })
                        }
                        placeholder="证书名称"
                        className="min-w-[140px] flex-1 rounded border border-border bg-card px-2 py-1 text-foreground"
                      />
                      <input
                        type="text"
                        value={cert.issuer ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const items = (s.content as CertificationsContent).items ?? [];
                            return {
                              ...s,
                              content: {
                                items: items.map((c, i) => (i === idx ? { ...c, issuer: e.target.value } : c)),
                              },
                            };
                          })
                        }
                        placeholder="颁发机构"
                        className="w-36 rounded border border-border bg-card px-2 py-1 text-foreground"
                      />
                      <button
                        type="button"
                        aria-label="删除证书"
                        onClick={() =>
                          mutateSection(sec.id, (s) => {
                            const items = (s.content as CertificationsContent).items ?? [];
                            return { ...s, content: { items: items.filter((_, i) => i !== idx) } };
                          })
                        }
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            }

            if (sec.type === 'languages') {
              const content = sec.content as LanguagesContent;
              return (
                <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2 rounded-lg border border-border/80 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-foreground">{sec.title}</div>
                    {renderSectionVisibilityActions(sec, true)}
                  </div>
                  {(content.items ?? []).map((lang, idx) => (
                    <div key={lang.id || idx} className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={lang.language}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const items = (s.content as LanguagesContent).items ?? [];
                            return {
                              ...s,
                              content: {
                                items: items.map((l, i) =>
                                  i === idx ? { ...l, language: e.target.value } : l,
                                ),
                              },
                            };
                          })
                        }
                        placeholder="语种"
                        className="w-32 rounded border border-border bg-card px-2 py-1 text-foreground"
                      />
                      <input
                        type="text"
                        value={lang.proficiency ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const items = (s.content as LanguagesContent).items ?? [];
                            return {
                              ...s,
                              content: {
                                items: items.map((l, i) =>
                                  i === idx ? { ...l, proficiency: e.target.value } : l,
                                ),
                              },
                            };
                          })
                        }
                        placeholder="熟练程度"
                        className="flex-1 rounded border border-border bg-card px-2 py-1 text-foreground"
                      />
                      <button
                        type="button"
                        aria-label="删除语言"
                        onClick={() =>
                          mutateSection(sec.id, (s) => {
                            const items = (s.content as LanguagesContent).items ?? [];
                            return { ...s, content: { items: items.filter((_, i) => i !== idx) } };
                          })
                        }
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            }

            // Custom sections (e.g., 荣誉奖项, 获奖经历, 科研经历, 项目说明, 等) + safe fallback
            const customContent = (sec.content ?? {}) as CustomContent;
            const customItems = Array.isArray(customContent.items) ? customContent.items : [];
            return (
              <div key={sec.id} id={`editor-sec-${sec.id}`} className="scroll-mt-24 space-y-2 rounded-lg border border-border/80 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-foreground">{sec.title}</div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        mutateSection(sec.id, (s) => {
                          const prevItems = (s.content as CustomContent).items ?? [];
                          return {
                            ...s,
                            content: {
                              items: [
                                ...prevItems,
                                { id: `custom-item-${Date.now()}`, title: '新增条目', description: '' },
                              ],
                            },
                          };
                        })
                      }
                      className="text-[11px] text-sky-700 hover:underline dark:text-sky-300"
                    >
                      + 新增条目
                    </button>
                    {renderSectionVisibilityActions(sec, true)}
                  </div>
                </div>
                {customItems.map((item, idx) => (
                  <div
                    key={item.id || idx}
                    className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={item.title ?? ''}
                        onChange={(e) =>
                          mutateSection(sec.id, (s) => {
                            const prevItems = (s.content as CustomContent).items ?? [];
                            return {
                              ...s,
                              content: {
                                items: prevItems.map((it, i) =>
                                  i === idx ? { ...it, title: e.target.value } : it,
                                ),
                              },
                            };
                          })
                        }
                        placeholder="条目标题"
                        className="flex-1 rounded border border-border bg-card px-2 py-1 font-medium text-foreground"
                      />
                      <button
                        type="button"
                        aria-label="删除条目"
                        onClick={() =>
                          mutateSection(sec.id, (s) => {
                            const prevItems = (s.content as CustomContent).items ?? [];
                            return {
                              ...s,
                              content: { items: prevItems.filter((_, i) => i !== idx) },
                            };
                          })
                        }
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        title="删除此条"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    <textarea
                      rows={3}
                      value={item.description ?? ''}
                      onChange={(e) =>
                        mutateSection(sec.id, (s) => {
                          const prevItems = (s.content as CustomContent).items ?? [];
                          return {
                            ...s,
                            content: {
                              items: prevItems.map((it, i) =>
                                i === idx ? { ...it, description: e.target.value } : it,
                              ),
                            },
                          };
                        })
                      }
                      placeholder="条目详细描述（换行代表多条内容）"
                      className="w-full rounded border border-border bg-card p-1.5 text-xs leading-5 text-foreground"
                    />
                  </div>
                ))}
              </div>
            );
          })}

        {hiddenSections.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
            <span>已隐藏板块（{hiddenSections.length} 个）：</span>
            {hiddenSections.map((hs) => (
              <span
                key={hs.id}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-foreground"
              >
                <button
                  type="button"
                  onClick={() => toggleSectionVisibility(hs.id, true)}
                  className="hover:text-brand hover:underline"
                  title="点击恢复显示"
                >
                  + 恢复「{hs.title}」
                </button>
                {hs.type !== 'personal_info' && hs.type !== 'education' && hs.type !== 'work_experience' && (
                  <button
                    type="button"
                    onClick={() => removeWholeSection(hs.id)}
                    className="ml-0.5 text-rose-600 hover:text-rose-700"
                    title="彻底删除"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
