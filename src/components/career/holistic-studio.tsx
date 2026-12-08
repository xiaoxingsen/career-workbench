'use client';

import type { DraftPageProps } from './draft-page';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileCheck2,
  FolderPlus,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Link, useRouter } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { ResumePreview } from '@/components/preview/resume-preview';
import { InterviewStarter } from './draft-editor';
import { Notice } from './notice';
import { QuickApplyModal } from './quick-apply-modal';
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
import {
  MATERIAL_ROLE_BADGE,
  type MaterialsListResponse,
  type ReferenceMaterialView,
} from '@/lib/career/materials-types';
import { HolisticTelemetryPanel, type HolisticStreamStage } from './holistic-telemetry-panel';
import {
  loadCustomModelPricing,
  normalizePricingKey,
  saveCustomModelPricing,
  type CustomModelPricingOverride,
  type HolisticTelemetrySnapshot,
} from '@/lib/career/optimizer/telemetry';
import type {
  Draft,
  FinalRecord,
  HolisticComposeProgressEvent,
  HolisticPlanSnapshot,
  HolisticSelectedMaterialItem,
  Job,
} from '@/lib/career/types';
import type {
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

  const [loading, setLoading] = useState(true);
  const [composing, setComposing] = useState(false);
  const [savingSections, setSavingSections] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Left strategy & material control
  const [selectedMatIds, setSelectedMatIds] = useState<string[]>([]);
  const [showMatPicker, setShowMatPicker] = useState(false);
  const [customInstruction, setCustomInstruction] = useState('');

  // Right editor / preview control
  const [rightView, setRightView] = useState<'edit' | 'preview'>('edit');
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyFinalId, setApplyFinalId] = useState<string | null>(null);
  const [promotedKeys, setPromotedKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    // A successful composition is persisted. Keep a background error until its owner sees it.
    if (composing || active || !error) onRetain(draftId, composing);
  }, [active, composing, draftId, error, onRetain]);

  const autoComposeTriggeredRef = useRef(false);
  const latestRevisionRef = useRef<number>(0);
  const composeAbortRef = useRef<AbortController | null>(null);
  const userToggledExpandRef = useRef(false);

  // Streaming progress & 5-metric telemetry state
  const [streamStage, setStreamStage] = useState<HolisticStreamStage>('idle');
  const [stageMessage, setStageMessage] = useState('');
  const [liveSectionHint, setLiveSectionHint] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [reasoningStream, setReasoningStream] = useState('');
  const [outputStream, setOutputStream] = useState('');
  const [streamMaterials, setStreamMaterials] = useState<HolisticSelectedMaterialItem[]>([]);
  const [liveTelemetry, setLiveTelemetry] = useState<HolisticTelemetrySnapshot | null>(null);
  const [progressExpanded, setProgressExpanded] = useState(false);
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
  }, [composing, draft?.id]);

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
    if (!composing) return;
    const start = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 250);
    return () => window.clearInterval(timer);
  }, [composing]);

  const stopCompose = useCallback(() => {
    composeAbortRef.current?.abort();
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const loadedDraft = await request<DraftDetail>(`/api/career/drafts/${draftId}`);
      setDraft(loadedDraft);
      latestRevisionRef.current = loadedDraft.revision;

      const [loadedJob, loadedResume, loadedFinals, matRes] = await Promise.all([
        request<Job>(`/api/career/jobs/${loadedDraft.jobId}`).catch(() => null),
        request<Resume>(`/api/resume/${loadedDraft.resumeId}`).catch(() => null),
        request<FinalRecord[]>('/api/career/finals').catch(() => []),
        request<MaterialsListResponse>('/api/career/materials?limit=100').catch(() => null),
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

      const plan = loadedDraft.overrides?.holisticPlan;
      if (plan?.selectedMaterials?.length) {
        setSelectedMatIds(plan.selectedMaterials.map((m) => m.id));
      } else if (matRes?.items?.length) {
        setSelectedMatIds(matRes.items.slice(0, 6).map((m) => m.id));
      }
      setError(null);
      return loadedDraft;
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载定制工作台失败');
      return null;
    } finally {
      setLoading(false);
    }
  }, [draftId]);

  const runCompose = useCallback(
    async (opts?: {
      materialIds?: string[];
      instruction?: string;
      allowLocalFallback?: boolean;
      silentAuto?: boolean;
    }) => {
      composeAbortRef.current?.abort();
      const controller = new AbortController();
      composeAbortRef.current = controller;
      userToggledExpandRef.current = false;

      setComposing(true);
      setStreamStage('selecting');
      setStageMessage('正在连接 AI 并扫描 A 库素材…');
      setLiveSectionHint('');
      setReasoningStream('');
      setOutputStream('');
      setStreamMaterials([]);
      setLiveTelemetry(null);
      setProgressExpanded(true);
      if (!opts?.silentAuto) setError(null);

      try {
        const aiHdrs = modelHeaders();
        const fp = typeof window !== 'undefined' ? window.localStorage.getItem('jade_fingerprint') : null;
        const pricingMap = loadCustomModelPricing();
        const activePricing =
          pricingMap[normalizePricingKey(aiHdrs['x-model'])] ?? pricingMap['*'] ?? undefined;

        const res = await fetch(`/api/career/drafts/${draftId}/compose`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(fp ? { 'x-fingerprint': fp } : {}),
            ...aiHdrs,
          },
          body: JSON.stringify({
            ...(opts?.materialIds && opts.materialIds.length > 0
              ? { materialIds: opts.materialIds }
              : {}),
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
              if (evt.selectedMaterials.length > 0) {
                setSelectedMatIds(evt.selectedMaterials.map((m) => m.id));
              }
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
        latestRevisionRef.current = completed.draft.revision;
        if (completed.holisticPlan?.selectedMaterials?.length) {
          setSelectedMatIds(completed.holisticPlan.selectedMaterials.map((m) => m.id));
        }
        const refreshedResume = await request<Resume>(
          `/api/resume/${completed.draft.resumeId}`,
        ).catch(() => null);
        if (refreshedResume) setResume(refreshedResume);

        setStreamStage('done');
        setStageMessage('已完成整份简历重构与锚点锁定');
        setLiveSectionHint('');

        const msg = completed.holisticPlan.usedModel
          ? `✨ AI 已完成整份简历重构（甄选 ${completed.holisticPlan.selectedMaterials.length} 份核心素材）`
          : '已完成本地初排草稿（如需深度重写表达，请在右上角设置 AI 模型后点击「重新定制」）';
        setNotice(msg);
        if (!opts?.silentAuto) toast.success(msg);
        emitSummaryRefresh();

        window.setTimeout(() => {
          if (!userToggledExpandRef.current) {
            setProgressExpanded(false);
          }
        }, 1200);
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

  useEffect(() => {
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
  }, [loadAll, runCompose]);

  const saveResumeSections = async (nextSections: ResumeSection[], successMsg?: string) => {
    if (!resume || !draft) return;
    setSavingSections(true);
    setError(null);
    try {
      const updated = await put<Resume>(`/api/resume/${resume.id}`, {
        sections: nextSections,
        expectedRevision: resume.revision ?? latestRevisionRef.current,
      });
      setResume(updated);
      if (typeof updated.revision === 'number') {
        latestRevisionRef.current = updated.revision;
      }
      const refreshedDraft = await request<DraftDetail>(`/api/career/drafts/${draft.id}`).catch(
        () => null,
      );
      if (refreshedDraft) {
        setDraft(refreshedDraft);
        latestRevisionRef.current = refreshedDraft.revision;
      }
      if (successMsg) toast.success(successMsg);
      emitSummaryRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存修改失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setSavingSections(false);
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
      latestRevisionRef.current = updated.revision;
      const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(
        () => null,
      );
      if (updatedResume) setResume(updatedResume);
      toast.success('模板样式已切换');
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换模板失败');
    } finally {
      setBusyKey(null);
    }
  };

  const runFinalize = async () => {
    if (!draft) return;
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

  const plan = draft?.overrides?.holisticPlan;
  const latestFinal = finals[0] ?? null;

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
    <div className="space-y-4">
      {/* Top Studio Header */}
      <section className="rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-bold text-foreground">
                {draft.company} · {draft.jobTitle}
              </h1>
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                第 {draft.version} 版 · 预计 {draft.pageCount || '?'} 页
              </span>
              {plan && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    plan.usedModel
                      ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                      : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                  }`}
                >
                  {plan.usedModel ? '✨ AI 整份定制完成' : '本地初排'}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              当前稿件与 A 库底稿隔离修改；满意后可直接导出 PDF/Word，或单独把新合成的项目收入 A 库。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={composing}
              onClick={() =>
                void runCompose({
                  materialIds: selectedMatIds,
                  instruction: customInstruction,
                  allowLocalFallback: !hasModel(),
                })
              }
              className="bg-brand text-brand-foreground hover:bg-brand-hover"
            >
              {composing ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  AI 通盘重写中…
                </>
              ) : (
                <>
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                  {plan ? '重新让 AI 通盘定制' : '立即让 AI 通盘定制'}
                </>
              )}
            </Button>
          </div>
        </div>

        {!plan && !composing && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3.5 py-2.5 text-xs text-sky-950 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
            <span>
              {hasModel()
                ? '尚未运行整份定制重构，点击「立即让 AI 通盘定制」让模型读取您的 A 库与全部项目素材重写本份简历。'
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

      {(composing ||
        liveTelemetry ||
        plan?.telemetry ||
        reasoningStream ||
        plan?.thinkingSummary ||
        streamStage === 'error') && (
        <HolisticTelemetryPanel
          composing={composing}
          streamStage={composing ? streamStage : streamStage === 'idle' ? 'done' : streamStage}
          stageMessage={stageMessage}
          liveSectionHint={liveSectionHint}
          elapsedMs={elapsedMs}
          reasoningText={reasoningStream || plan?.thinkingSummary || ''}
          outputText={outputStream}
          selectedMaterials={
            streamMaterials.length > 0 ? streamMaterials : plan?.selectedMaterials ?? []
          }
          telemetry={liveTelemetry ?? plan?.telemetry ?? null}
          expanded={progressExpanded}
          onToggleExpanded={() => {
            userToggledExpandRef.current = true;
            setProgressExpanded((v) => !v);
          }}
          onStop={stopCompose}
          activeModelId={activeModelId}
          activeBaseURL={activeBaseURL}
          customRate={customRate}
          onSaveCustomRate={handleSaveCustomRate}
        />
      )}

      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {/* Two-Column Workbench */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Column: AI Strategy, Metrics To Verify, Material Picker, One-sentence Rework, JD */}
        <aside className="space-y-4 lg:col-span-5">
          {/* Strategy Diagnosis Card */}
          <div className="rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">AI 写作思路与取舍建议</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                <Lock className="h-3 w-3" />
                硬锚点 100% 锁死
              </span>
            </div>
            <div className="mt-2 space-y-1.5 text-xs leading-6 text-foreground/90">
              {composing ? (
                <p>正在扫描您的 A 库结构化履历与全部亲历/行业参考素材，筛选核心论据并重构整份简历…</p>
              ) : plan && plan.strategySummary.length > 0 ? (
                plan.strategySummary.map((line, i) => (
                  <p key={i} className="flex items-start gap-1.5">
                    <span className="mt-1 text-muted-foreground">•</span>
                    <span>{line}</span>
                  </p>
                ))
              ) : (
                <p>点击右上角「立即让 AI 通盘定制」，此处将生成针对该岗位的重点取舍诊断。</p>
              )}
            </div>
          </div>

          {/* Metrics To Verify */}
          {plan && plan.metricsToVerify.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-4 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/35 dark:text-amber-100">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                建议在右侧核对的量化数值（{plan.metricsToVerify.length} 处）
              </div>
              <p className="mt-1 text-[11px] opacity-85">
                为保持导出简历干净可读，AI 已填入参考估值，请结合实际情况在右侧直接微调：
              </p>
              <div className="mt-2.5 space-y-2">
                {plan.metricsToVerify.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-lg border border-amber-200/80 bg-white/80 p-2.5 dark:border-amber-800/70 dark:bg-zinc-900/60"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1 font-medium text-foreground">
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
                ))}
              </div>
            </div>
          )}

          {/* Selected Core Materials & Override Picker */}
          <div className="rounded-xl border border-border bg-card p-4 text-xs text-card-foreground shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                本次挑中的核心素材（{plan?.selectedMaterials.length ?? selectedMatIds.length} 份）
              </h2>
              <button
                type="button"
                onClick={() => setShowMatPicker((v) => !v)}
                className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline dark:text-sky-300"
              >
                {showMatPicker ? (
                  <>
                    收起全库勾选 <ChevronUp className="h-3.5 w-3.5" />
                  </>
                ) : (
                  <>
                    自选调整素材 ({allMaterials.length}) <ChevronDown className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            </div>

            {plan && plan.selectedMaterials.length > 0 && !showMatPicker && (
              <div className="mt-2.5 space-y-1.5">
                {plan.selectedMaterials.map((m) => {
                  const posKey =
                    m.positioning === 'domain_study' ? 'domain_study' : 'verified_work';
                  const badge = MATERIAL_ROLE_BADGE[posKey];
                  return (
                    <div
                      key={m.id}
                      className="rounded-lg border border-border/70 bg-background px-3 py-2"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${badge.badgeClass}`}
                        >
                          {badge.icon} {badge.shortLabel}
                        </span>
                        <span className="truncate font-medium text-foreground">{m.title}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground">{m.usageNote}</p>
                    </div>
                  );
                })}
              </div>
            )}

            {showMatPicker && (
              <div className="mt-3 space-y-2">
                <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-border bg-background p-2">
                  {allMaterials.length === 0 ? (
                    <div className="py-4 text-center text-muted-foreground">
                      A 库暂未导入参考素材，可在「A · 个人资料库」拖入项目复盘或行业资料。
                    </div>
                  ) : (
                    allMaterials.map((m) => {
                      const checked = selectedMatIds.includes(m.id);
                      const badge =
                        MATERIAL_ROLE_BADGE[m.positioning] ?? MATERIAL_ROLE_BADGE.verified_work;
                      return (
                        <label
                          key={m.id}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 hover:bg-muted/50"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedMatIds((prev) =>
                                  e.target.checked
                                    ? Array.from(new Set([...prev, m.id]))
                                    : prev.filter((id) => id !== m.id),
                                );
                              }}
                            />
                            <span className="truncate text-foreground">{m.title}</span>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${badge.badgeClass}`}
                          >
                            {badge.icon}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
                <div className="flex justify-end">
                  <Button
                    size="xs"
                    disabled={composing}
                    onClick={() =>
                      void runCompose({
                        materialIds: selectedMatIds,
                        instruction: customInstruction,
                        allowLocalFallback: !hasModel(),
                      })
                    }
                    className="bg-brand text-brand-foreground hover:bg-brand-hover"
                  >
                    按勾选题材重新定制
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* One-sentence AI Rework Instruction */}
          <div className="rounded-xl border border-border bg-card p-4 text-xs text-card-foreground shadow-xs">
            <h2 className="text-sm font-semibold text-foreground">一句话让 AI 调整这版简历</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              无需逐条点改，直接告诉 AI 整体微调要求（硬锚点依然保持锁死）：
            </p>
            <textarea
              rows={3}
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
              placeholder="例如：重点突出第 1 个项目的调度算法协同，砍掉较弱的早期经历，尽量压到 1 页内"
              className="mt-2 w-full rounded-md border border-border bg-background p-2.5 text-xs text-foreground"
            />
            <div className="mt-2 flex justify-end">
              <Button
                size="xs"
                disabled={composing || !customInstruction.trim()}
                onClick={() =>
                  void runCompose({
                    materialIds: selectedMatIds,
                    instruction: customInstruction,
                    allowLocalFallback: !hasModel(),
                  })
                }
              >
                <RefreshCw className="mr-1 h-3 w-3" />
                按指令重新生成
              </Button>
            </div>
          </div>

          {/* Collapsible Original JD */}
          {job && (
            <details className="rounded-xl border border-border bg-card p-4 text-xs text-card-foreground shadow-xs">
              <summary className="cursor-pointer font-semibold text-foreground">
                查看目标岗位原 JD（{job.company} · {job.title}）
              </summary>
              <pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 font-sans text-xs leading-5 text-foreground/90">
                {job.jd}
              </pre>
            </details>
          )}
        </aside>

        {/* Right Column: Direct Inline Editor + Live ResumePreview + Export & Apply */}
        <section className="flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xs lg:col-span-7">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3.5">
            <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setRightView('edit')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  rightView === 'edit'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Pencil className="h-3 w-3" />
                在线直编 + 预览
              </button>
              <button
                type="button"
                onClick={() => setRightView('preview')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  rightView === 'preview'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Eye className="h-3 w-3" />
                纯预览模式
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label="选择简历模板"
                disabled={busyKey === 'template'}
                value={draft.template}
                onChange={(e) => void switchTemplate(e.target.value)}
                className="h-8 max-w-[170px] rounded-md border border-border bg-background px-2 text-xs text-foreground"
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
                onClick={() =>
                  void downloadDraftResume(draft.resumeId, 'pdf').catch((e) =>
                    setError(e instanceof Error ? e.message : '导出 PDF 失败'),
                  )
                }
              >
                <Download className="mr-1 h-3 w-3" />
                PDF
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void downloadDraftResume(draft.resumeId, 'docx').catch((e) =>
                    setError(e instanceof Error ? e.message : '导出 Word 失败'),
                  )
                }
              >
                <Download className="mr-1 h-3 w-3" />
                Word
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busyKey === 'finalize'}
                onClick={() => void runFinalize()}
              >
                <FileCheck2 className="mr-1 h-3 w-3" />
                {busyKey === 'finalize' ? '定稿中…' : '定稿存档'}
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  setApplyFinalId(latestFinal?.id ?? null);
                  setApplyOpen(true);
                }}
                className="bg-emerald-600 text-white hover:bg-emerald-700"
              >
                <Send className="mr-1 h-3 w-3" />
                记录投递
              </Button>
            </div>
          </div>

          {/* Right Body */}
          <div className="space-y-5 p-4">
            {/* Inline Section Editor */}
            {rightView === 'edit' && resume && (
              <InlineResumeSectionEditor
                sections={resume.sections}
                saving={savingSections}
                promotedKeys={promotedKeys}
                busyKey={busyKey}
                onSave={(nextSections) =>
                  void saveResumeSections(nextSections, '已保存修改并同步实时预览')
                }
                onPromoteProject={(key, title, period, bullets) =>
                  void promoteProjectToMaster(key, title, period, bullets)
                }
              />
            )}

            {/* Live Visual Preview */}
            <div className="rounded-xl border border-border bg-zinc-100/80 p-3 dark:bg-zinc-900/60">
              {resume ? (
                <div className="mx-auto w-full max-w-[794px] rounded bg-white shadow-sm">
                  <ResumePreview resume={resume} />
                </div>
              ) : (
                <pre className="whitespace-pre-wrap rounded bg-white p-4 font-sans text-xs leading-6 text-zinc-900">
                  {draft.previewText}
                </pre>
              )}
            </div>

            {/* Finalized Snapshots & Mock Interview */}
            {finals.length > 0 && (
              <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                    已定稿版本（{finals.length} 版）
                  </span>
                  {latestFinal && <InterviewStarter finalId={latestFinal.id} />}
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
          </div>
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
  promotedKeys,
  busyKey,
  onSave,
  onPromoteProject,
}: {
  sections: ResumeSection[];
  saving: boolean;
  promotedKeys: Record<string, boolean>;
  busyKey: string | null;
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

  useEffect(() => {
    setLocalSections(sections);
    setDirty(false);
  }, [sections]);

  const mutateSection = (sectionId: string, updater: (sec: ResumeSection) => ResumeSection) => {
    setLocalSections((prev) => prev.map((s) => (s.id === sectionId ? updater(s) : s)));
    setDirty(true);
  };

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-semibold text-foreground">在线直接精修内容</span>
          <span className="ml-2 text-[11px] text-muted-foreground">
            硬锚点（公司/时间/职位/教育）锁定，要点与项目经历可直接修改
          </span>
        </div>
        <Button
          size="xs"
          disabled={!dirty || saving}
          onClick={() => onSave(localSections)}
          className="bg-brand text-brand-foreground hover:bg-brand-hover"
        >
          {saving ? (
            <>
              <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              保存中…
            </>
          ) : dirty ? (
            <>
              <Check className="mr-1 h-3 w-3" />
              保存并刷新预览
            </>
          ) : (
            '已同步最新预览'
          )}
        </Button>
      </div>

      <div className="space-y-3">
        {localSections
          .filter((s) => s.visible !== false && s.type !== 'personal_info' && s.type !== 'education')
          .map((sec) => {
            if (sec.type === 'summary') {
              const content = sec.content as SummaryContent;
              return (
                <div key={sec.id} className="space-y-1.5 rounded-lg border border-border/80 p-3">
                  <div className="font-semibold text-foreground">{sec.title}</div>
                  <textarea
                    rows={3}
                    value={content.text ?? ''}
                    onChange={(e) =>
                      mutateSection(sec.id, (s) => ({
                        ...s,
                        content: { text: e.target.value },
                      }))
                    }
                    className="w-full rounded-md border border-border bg-card p-2 text-xs leading-5 text-foreground"
                  />
                </div>
              );
            }

            if (sec.type === 'skills') {
              const content = sec.content as SkillsContent;
              return (
                <div key={sec.id} className="space-y-2 rounded-lg border border-border/80 p-3">
                  <div className="font-semibold text-foreground">{sec.title}</div>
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
                    </div>
                  ))}
                </div>
              );
            }

            if (sec.type === 'work_experience') {
              const content = sec.content as WorkExperienceContent;
              return (
                <div key={sec.id} className="space-y-2.5 rounded-lg border border-border/80 p-3">
                  <div className="font-semibold text-foreground">{sec.title}</div>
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
                      {(item.highlights ?? []).map((bullet, bIdx) => (
                        <div key={bIdx} className="flex items-start gap-1.5">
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
                            className="flex-1 rounded border border-border bg-card p-1.5 text-xs leading-5 text-foreground"
                          />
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

            if (sec.type === 'projects') {
              const content = sec.content as ProjectsContent;
              return (
                <div key={sec.id} className="space-y-2.5 rounded-lg border border-border/80 p-3">
                  <div className="font-semibold text-foreground">{sec.title}</div>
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
                          <div className="flex items-center gap-1.5">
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
                          </div>
                        </div>

                        {(proj.highlights ?? []).map((bullet, bIdx) => (
                          <div key={bIdx} className="flex items-start gap-1.5">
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
                              className="flex-1 rounded border border-border bg-card p-1.5 text-xs leading-5 text-foreground"
                            />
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
                              className="mt-1 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              );
            }

            return null;
          })}
      </div>
    </div>
  );
}
