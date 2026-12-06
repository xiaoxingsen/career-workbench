'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileCheck2,
  GripVertical,
  MessageSquareText,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Link, useRouter } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InterviewerPicker } from '@/components/interview/interviewer-picker';
import { ResumePreview } from '@/components/preview/resume-preview';
import { getPresetInterviewer } from '@/lib/interview/interviewers';
import type { InterviewerConfig } from '@/types/interview';
import type { Resume } from '@/types/resume';
import { Notice } from './notice';
import { Sources } from './sources';
import { FileCheckPanel } from './file-check-panel';
import { ProposalCard } from './proposal-card';
import { ProvisionalModal, type UnconfirmedItem } from './provisional-modal';
import { ContextPickerDrawer } from './context-picker-drawer';
import { MaterialDetailDrawer } from './material-detail-drawer';
import { QuickApplyModal } from './quick-apply-modal';
import { emitSummaryRefresh, useDirtyForm } from './use-dirty-guard';
import { ALL_TEMPLATES, TEMPLATE_GROUPS, templateLabel } from '@/lib/career/templates';
import { detectCrossSectionDuplicates } from '@/lib/career/duplicate-check';
import { downloadDraftResume, downloadFinal, formatTime, hasModel, modelHeaders, patch, post, put, request } from '@/lib/career/client';
import type { InvestigatePrepareResult, InvestigateRunResult, PromptPackView } from '@/lib/career/optimizer/types';
import type { Draft, Evidence, Fact, Overrides, Pick, ProposalStyle, Requirement, RewriteProposal } from '@/lib/career/types';

export interface DraftView extends Draft {
  editedInEditor: boolean;
  previewText: string;
  requirements: Requirement[];
  unconfirmedItems?: UnconfirmedItem[];
  latestMasterRevision?: number;
}

export interface FinalView {
  id: string;
  draftId: string;
  version: number;
  company: string;
  title: string;
  pageCount: number;
  pdfFileName?: string;
  createdAt: string;
}

const EVIDENCE: Record<Evidence['type'], { label: string; className: string }> = {
  direct: { label: '直接经验', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' },
  transferable: { label: '部分对应／可迁移', className: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' },
  gap: { label: '缺证据 · 待补经历', className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' },
};

const SECTION_BADGE_TONE: Record<string, string> = {
  工作经历: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
  实习经历: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300',
  项目经历: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300',
  教育背景: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  专业技能: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  个人简介: 'bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200',
};

const REWRITE_STYLES: Array<{ style: Exclude<ProposalStyle, 'batch' | 'skill_fusion' | 'investigate'>; label: string; hint: string }> = [
  { style: 'clear', label: '更精炼', hint: '压缩冗余，保留关键数字与动词' },
  { style: 'quantify', label: '补量化', hint: '突出已有规模、频次与效果（不编造）' },
  { style: 'star', label: 'STAR 法则', hint: '按情境-行动-结果梳理逻辑' },
  { style: 'jd', label: '贴合本岗位 JD', hint: '贴合目标岗位用词与考察点' },
];

export function DraftEditor({ draftId, onRegenerate }: { draftId: string; onRegenerate?: () => void }) {
  const params = useParams<{ locale?: string }>();
  const locale = typeof params?.locale === 'string' && params.locale ? params.locale : 'zh';
  const router = useRouter();

  const [draft, setDraft] = useState<DraftView | null>(null);
  const [resume, setResume] = useState<Resume | null>(null);
  const [finals, setFinals] = useState<FinalView[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [creatingVersion, setCreatingVersion] = useState(false);
  const [syncingMaster, setSyncingMaster] = useState(false);
  const [showContextDrawer, setShowContextDrawer] = useState(false);
  const [pendingFactIds, setPendingFactIds] = useState<Record<string, boolean>>({});
  const reviseQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestRevisionRef = useRef<number>(0);

  // Left column state
  const [search, setSearch] = useState('');
  const [leftFilter, setLeftFilter] = useState<'all' | 'picked' | 'unpicked'>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [openSources, setOpenSources] = useState<string | null>(null);

  useDirtyForm(`draft-inline-edit-${draftId}`, Boolean(editing));

  // Middle column state
  const [midTab, setMidTab] = useState<'requirements' | 'proposals'>('requirements');
  const [expandedReq, setExpandedReq] = useState<string | null>(null);
  const [showAllProposals, setShowAllProposals] = useState(false);
  const [deepReviewSingle, setDeepReviewSingle] = useState(false);

  // Prompt pack & context mounting state
  const [promptPacks, setPromptPacks] = useState<PromptPackView[]>([]);
  const [promptPackId, setPromptPackId] = useState<string>('');
  const [contextFactIds, setContextFactIds] = useState<string[]>([]);
  const [materialIds, setMaterialIds] = useState<string[]>([]);
  const [includeGlobalSkeleton, setIncludeGlobalSkeleton] = useState(true);
  const appliedInitialCtxRef = useRef<string | null>(null);

  // Path B: Investigate requirement state
  const [investigateReqId, setInvestigateReqId] = useState<string | null>(null);
  const [investigatePrep, setInvestigatePrep] = useState<InvestigatePrepareResult | null>(null);
  const [investigateFactIds, setInvestigateFactIds] = useState<string[]>([]);
  const [investigateMatIds, setInvestigateMatIds] = useState<string[]>([]);
  const [investigateResult, setInvestigateResult] = useState<InvestigateRunResult | null>(null);
  const [clarifyAnswer, setClarifyAnswer] = useState('');
  const [clarifyScope, setClarifyScope] = useState<'draft_only' | 'saved_to_master'>('draft_only');
  const [investigating, setInvestigating] = useState(false);
  const [inspectMaterialId, setInspectMaterialId] = useState<string | null>(null);

  // Right column state
  const [selectiveOpen, setSelectiveOpen] = useState(false);
  const [selectedExportSections, setSelectedExportSections] = useState<string[]>([]);
  const [provisionalModalOpen, setProvisionalModalOpen] = useState(false);
  const [provisionalItems, setProvisionalItems] = useState<UnconfirmedItem[]>([]);
  const [dismissedDupNotice, setDismissedDupNotice] = useState(false);
  const [applyDefaultFinalId, setApplyDefaultFinalId] = useState<string | null>(null);

  // Resizable 3-column widths (%)
  const [leftPct, setLeftPct] = useState(28);
  const [midPct, setMidPct] = useState(36);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('cw_3col_widths');
      if (saved) {
        const parsed = JSON.parse(saved) as { left?: number; mid?: number };
        if (typeof parsed.left === 'number' && typeof parsed.mid === 'number') {
          setLeftPct(Math.min(40, Math.max(20, parsed.left)));
          setMidPct(Math.min(48, Math.max(24, parsed.mid)));
        }
      }
    } catch {
      // ignore
    }
    request<{ items: PromptPackView[] }>('/api/career/prompts')
      .then((res) => {
        if (Array.isArray(res.items)) setPromptPacks(res.items);
      })
      .catch(() => {
        // ignore
      });
  }, []);

  const startDrag = (which: 'left' | 'mid') => (e: React.MouseEvent) => {
    e.preventDefault();
    const box = containerRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const pct = ((ev.clientX - rect.left) / Math.max(rect.width, 1)) * 100;
      if (which === 'left') {
        const nextLeft = Math.min(40, Math.max(20, pct));
        setLeftPct(nextLeft);
        try {
          localStorage.setItem('cw_3col_widths', JSON.stringify({ left: nextLeft, mid: midPct }));
        } catch {
          // ignore
        }
      } else {
        const nextMid = Math.min(50, Math.max(22, pct - leftPct));
        setMidPct(nextMid);
        try {
          localStorage.setItem('cw_3col_widths', JSON.stringify({ left: leftPct, mid: nextMid }));
        } catch {
          // ignore
        }
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const load = useCallback(async () => {
    try {
      const loadedDraft = await request<DraftView>(`/api/career/drafts/${draftId}`);
      setDraft(loadedDraft);
      latestRevisionRef.current = loadedDraft.revision;
      const initCtx = loadedDraft.overrides?.initialContext;
      if (initCtx && appliedInitialCtxRef.current !== draftId) {
        appliedInitialCtxRef.current = draftId;
        if (initCtx.promptPackId) setPromptPackId(initCtx.promptPackId);
        if (Array.isArray(initCtx.materialIds) && initCtx.materialIds.length > 0) {
          setMaterialIds(initCtx.materialIds);
        }
        setNotice(
          `已自动挂载发现岗位推荐的提示词方案${initCtx.materialIds?.length ? `与 ${initCtx.materialIds.length} 份关联参考素材` : ''}（素材仅作思路参考，不直接写为实绩）。`,
        );
      }
      const [loadedResume, allFinals] = await Promise.all([
        request<Resume>(`/api/resume/${loadedDraft.resumeId}`).catch(() => null),
        request<FinalView[]>('/api/career/finals'),
      ]);
      setResume(loadedResume);
      if (loadedResume) {
        setSelectedExportSections((prev) =>
          prev.length === 0
            ? loadedResume.sections.filter((s) => s.visible !== false).map((s) => s.id)
            : prev,
        );
      }
      setFinals(allFinals.filter((item) => item.draftId === draftId));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取稿件失败');
    }
  }, [draftId]);

  useEffect(() => {
    setDismissedDupNotice(false);
    void load();
  }, [load]);

  const duplicateWarnings = useMemo(
    () => (draft ? detectCrossSectionDuplicates(draft.picks, draft.facts) : []),
    [draft],
  );

  const revise = async (patchBody: Overrides, done?: string) => {
    if (!draft) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await put<DraftView>(`/api/career/drafts/${draftId}`, {
        ...patchBody,
        expectedRevision: latestRevisionRef.current || draft.revision,
      });
      setDraft(updated);
      latestRevisionRef.current = updated.revision;
      const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(() => null);
      if (updatedResume) setResume(updatedResume);
      setEditing(null);
      if (done) {
        setNotice(done);
        toast.success(done);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleFactOptimistic = (fact: Fact, currentlyChecked: boolean) => {
    if (!draft) return;
    setError('');
    setDraft((prev) => {
      if (!prev) return prev;
      if (currentlyChecked) {
        return {
          ...prev,
          picks: prev.picks.filter((p) => p.factId !== fact.id),
        };
      }
      if (prev.picks.some((p) => p.factId === fact.id)) return prev;
      const nextPick: Pick = {
        factId: fact.id,
        text: fact.text,
        original: fact.text,
        requirementIds: [],
        reason: '手动勾选',
        pinned: true,
      };
      return {
        ...prev,
        picks: [...prev.picks, nextPick],
      };
    });
    setPendingFactIds((prev) => ({ ...prev, [fact.id]: true }));

    reviseQueueRef.current = reviseQueueRef.current
      .then(async () => {
        const patchBody: Overrides = currentlyChecked
          ? { removed: [fact.id] }
          : { unremoved: [fact.id], pinned: [fact.id] };
        const updated = await put<DraftView>(`/api/career/drafts/${draftId}`, {
          ...patchBody,
          expectedRevision: latestRevisionRef.current || draft.revision,
        });
        setDraft(updated);
        latestRevisionRef.current = updated.revision;
        const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(() => null);
        if (updatedResume) setResume(updatedResume);
      })
      .catch(async (err) => {
        const msg = err instanceof Error ? err.message : '切换选材失败，已回滚';
        setError(msg);
        toast.error(msg);
        await load();
      })
      .finally(() => {
        setPendingFactIds((prev) => {
          const next = { ...prev };
          delete next[fact.id];
          return next;
        });
      });
  };

  const syncWithLatestMaster = async () => {
    if (!draft) return;
    setSyncingMaster(true);
    setError('');
    try {
      const updated = await put<DraftView>(`/api/career/drafts/${draftId}`, {
        syncLatestMaster: true,
        expectedRevision: latestRevisionRef.current || draft.revision,
      });
      setDraft(updated);
      latestRevisionRef.current = updated.revision;
      const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(() => null);
      if (updatedResume) setResume(updatedResume);
      const msg = `已同步最新母稿（v${updated.masterRevision}）确认经历，原有定制改写保持不变`;
      setNotice(msg);
      toast.success(msg);
      emitSummaryRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步最新母稿失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setSyncingMaster(false);
    }
  };

  const createNewDraftVersion = async () => {
    if (!draft) return;
    if (onRegenerate) {
      onRegenerate();
      return;
    }
    setCreatingVersion(true);
    setError('');
    try {
      const useAi = hasModel();
      const created = await post<{ draft: { id: string } }>(
        `/api/career/jobs/${draft.jobId}/drafts`,
        {
          pages: draft.pageCount === 1 || draft.pageCount === 2 ? draft.pageCount : 0,
          allowModel: useAi,
          allowProvisional: draft.provisional,
        },
        useAi ? modelHeaders() : undefined,
      );
      toast.success('已生成新版本草稿');
      emitSummaryRefresh();
      router.push(`/career/jobs/${created.draft.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '创建新草稿版本失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setCreatingVersion(false);
    }
  };

  const switchTemplate = async (template: string) => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const updated = await put<DraftView>(`/api/career/drafts/${draftId}`, {
        template,
        expectedRevision: latestRevisionRef.current || draft.revision,
      });
      setDraft(updated);
      latestRevisionRef.current = updated.revision;
      const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(() => null);
      if (updatedResume) setResume(updatedResume);
      setNotice(`已切换模板为「${templateLabel(template)}」`);
      toast.success(`已切换模板为「${templateLabel(template)}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换模板失败');
    } finally {
      setBusy(false);
    }
  };

  const runFinalize = async (confirmProvisional = false) => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/career/drafts/${draftId}/final`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(typeof window !== 'undefined' && localStorage.getItem('jade_fingerprint')
            ? { 'x-fingerprint': localStorage.getItem('jade_fingerprint')! }
            : {}),
        },
        body: JSON.stringify({ confirmProvisional }),
      });
      const body = await res.json();
      if (!res.ok) {
        if (body?.code === 'PROVISIONAL_CONFIRM_REQUIRED' && Array.isArray(body?.unconfirmedItems)) {
          setProvisionalItems(body.unconfirmedItems);
          setProvisionalModalOpen(true);
          return;
        }
        throw new Error(body?.error || '定稿失败');
      }
      setProvisionalModalOpen(false);
      const okMsg = `已定稿为第 ${body.version} 版，PDF 共 ${body.pageCount} 页。`;
      setNotice(okMsg);
      toast.success(okMsg);
      emitSummaryRefresh();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '定稿失败');
    } finally {
      setBusy(false);
    }
  };

  const generateProposals = async (mode: 'batch' | 'single', factId?: string, style?: Exclude<ProposalStyle, 'batch' | 'skill_fusion' | 'investigate'>) => {
    if (!draft) return;
    if (!hasModel()) {
      setError('请先点击右上角设置图标配置 AI 模型密钥，再生成改写提案。');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await post<{ draft: DraftView; note: string }>(
        `/api/career/drafts/${draftId}/proposals`,
        {
          mode,
          factId,
          style,
          ...(mode === 'single' && deepReviewSingle ? { deepReview: true } : {}),
          ...(promptPackId ? { promptPackId } : {}),
          contextFactIds,
          materialIds,
          includeGlobalSkeleton,
        },
        modelHeaders(),
      );
      if (res.draft) {
        setDraft(res.draft);
        latestRevisionRef.current = res.draft.revision;
        setMidTab('proposals');
      }
      const noteMsg = res.note || '已生成改写提案，请逐条审阅';
      setNotice(noteMsg);
      toast.success(noteMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成改写提案失败');
    } finally {
      setBusy(false);
    }
  };

  const previewDraftPrompt = async () => {
    if (!draft) return null;
    const firstPickedBullet = draft.picks
      .map((p) => factOf(p.factId))
      .find((f): f is Fact => Boolean(f && f.kind === 'bullet'));
    if (!firstPickedBullet) {
      setError('草稿里暂无可预览的经历要点');
      return null;
    }
    try {
      return await post<{ previewPrompt?: string; estimatedChars?: number; promptPackName?: string }>(
        `/api/career/drafts/${draftId}/proposals`,
        {
          mode: 'single',
          factId: firstPickedBullet.id,
          style: 'jd',
          ...(promptPackId ? { promptPackId } : {}),
          contextFactIds,
          materialIds,
          includeGlobalSkeleton,
          previewPromptOnly: true,
        },
        modelHeaders(),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Prompt 预览失败');
      return null;
    }
  };

  const prepareInvestigateReq = async (reqId: string) => {
    if (investigateReqId === reqId) {
      setInvestigateReqId(null);
      return;
    }
    setInvestigating(true);
    setError('');
    setInvestigateResult(null);
    setClarifyAnswer('');
    try {
      const res = await post<{ phase: 'prepare'; prep: InvestigatePrepareResult }>(
        `/api/career/drafts/${draftId}/investigate`,
        {
          phase: 'prepare',
          requirementId: reqId,
          ...(promptPackId ? { promptPackId } : {}),
        },
      );
      setInvestigateReqId(reqId);
      setInvestigatePrep(res.prep);
      setInvestigateFactIds(res.prep.personalCandidates.slice(0, 4).map((c) => c.factId));
      setInvestigateMatIds(res.prep.materialCandidates.map((m) => m.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : '查证准备失败');
    } finally {
      setInvestigating(false);
    }
  };

  const runInvestigateReq = async () => {
    if (!investigateReqId) return;
    if (!hasModel()) {
      setError('请先点击右上角设置图标配置 AI 模型密钥，再发起按岗查证。');
      return;
    }
    setInvestigating(true);
    setError('');
    setNotice('');
    try {
      const res = await post<{ outcome: InvestigateRunResult; draft?: DraftView }>(
        `/api/career/drafts/${draftId}/investigate`,
        {
          phase: 'run',
          requirementId: investigateReqId,
          ...(promptPackId ? { promptPackId } : {}),
          manualFactIds: investigateFactIds,
          manualMaterialIds: investigateMatIds,
          deepReview: deepReviewSingle,
        },
        modelHeaders(),
      );
      setInvestigateResult(res.outcome);
      if (res.draft) {
        setDraft(res.draft);
        latestRevisionRef.current = res.draft.revision;
      }
      if (res.outcome.status === 'proposal') {
        setMidTab('proposals');
        setNotice(res.outcome.note);
        toast.success(res.outcome.note);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '按岗查证失败');
    } finally {
      setInvestigating(false);
    }
  };

  const submitInvestigateAnswer = async () => {
    if (!investigateReqId || investigateResult?.status !== 'needs_clarify' || !clarifyAnswer.trim()) return;
    setInvestigating(true);
    setError('');
    try {
      const c = investigateResult.clarification;
      const res = await post<{ outcome: InvestigateRunResult; draft?: DraftView; nextMasterRevision?: number }>(
        `/api/career/drafts/${draftId}/investigate`,
        {
          phase: 'answer',
          requirementId: investigateReqId,
          ...(promptPackId ? { promptPackId } : {}),
          manualFactIds: investigateFactIds,
          manualMaterialIds: investigateMatIds,
          deepReview: deepReviewSingle,
          targetFactId: c.targetFactId,
          clarificationGroup: c.group,
          clarificationQuestion: c.question,
          clarificationAnswer: clarifyAnswer.trim(),
          clarificationScope: clarifyScope,
        },
        modelHeaders(),
      );
      setInvestigateResult(res.outcome);
      if (res.draft) {
        setDraft(res.draft);
        latestRevisionRef.current = res.draft.revision;
        setMidTab('proposals');
      }
      setClarifyAnswer('');
      const msg = res.nextMasterRevision
        ? `已存入母简历第 ${res.nextMasterRevision} 版并生成主张级提案`
        : res.outcome.note;
      setNotice(msg);
      toast.success(msg);
      if (res.nextMasterRevision) emitSummaryRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交追问回答失败');
    } finally {
      setInvestigating(false);
    }
  };

  const decideProposal = async (params: {
    proposalId: string;
    action: 'accept' | 'edit' | 'reject';
    editedText?: string;
    confirmRisk?: boolean;
  }) => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const updated = await patch<DraftView>(`/api/career/drafts/${draftId}/proposals`, {
        ...params,
        expectedRevision: draft.revision,
      });
      setDraft(updated);
      latestRevisionRef.current = updated.revision;
      const updatedResume = await request<Resume>(`/api/resume/${updated.resumeId}`).catch(() => null);
      if (updatedResume) setResume(updatedResume);
      const msg = params.action === 'reject' ? '已拒绝该改写建议，原文保持不变' : '已采纳并同步更新预览';
      setNotice(msg);
      toast.success(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理提案失败');
    } finally {
      setBusy(false);
    }
  };

  const practiceSentence = async (text: string, group: string, section: string) => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const preset = getPresetInterviewer('project_deep_dive', locale === 'en' ? 'en' : 'zh') ?? getPresetInterviewer('hr', 'zh');
      const { sessionId } = await post<{ sessionId: string }>(`/api/career/drafts/${draft.id}/interview`, {
        interviewers: preset ? [preset] : [],
        focusBullet: { section, group, text },
        locale,
      });
      router.push(`/interview/${sessionId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发起单句模拟面试失败');
      setBusy(false);
    }
  };

  const pickedMap = useMemo(() => {
    const m = new Map<string, Pick>();
    for (const p of draft?.picks ?? []) m.set(p.factId, p);
    return m;
  }, [draft?.picks]);

  const factSections = useMemo(() => {
    if (!draft) return [];
    const q = search.trim().toLowerCase();
    const bullets = draft.facts.filter((f) => {
      if (f.kind !== 'bullet' || f.section === '求职意向') return false;
      if (q && !f.text.toLowerCase().includes(q) && !f.group.toLowerCase().includes(q)) return false;
      const picked = pickedMap.has(f.id);
      if (leftFilter === 'picked' && !picked) return false;
      if (leftFilter === 'unpicked' && picked) return false;
      return true;
    });
    const bySection = new Map<string, Map<string, Fact[]>>();
    for (const f of bullets) {
      const grpMap = bySection.get(f.section) ?? new Map<string, Fact[]>();
      const grpName = f.group || '常规条目';
      grpMap.set(grpName, [...(grpMap.get(grpName) ?? []), f]);
      bySection.set(f.section, grpMap);
    }
    return [...bySection.entries()].map(
      ([sectionName, grpMap]) => [sectionName, [...grpMap.entries()]] as const,
    );
  }, [draft, search, leftFilter, pickedMap]);

  if (error && !draft) return <Notice tone="error">{error}</Notice>;
  if (!draft) return <p className="py-6 text-sm text-zinc-500">正在读取工作台…</p>;

  const factOf = (id: string) => draft.facts.find((fact) => fact.id === id);
  const proposals: RewriteProposal[] = draft.overrides?.proposals ?? [];
  const pendingProposals = proposals.filter((p) => p.status === 'pending');
  const shownProposals = showAllProposals ? proposals : pendingProposals;
  const orderIndex = { direct: 0, transferable: 1, gap: 2 };
  const sortedEvidence = [...draft.evidence].sort((a, b) => orderIndex[a.type] - orderIndex[b.type]);
  const hardReqs = draft.requirements.filter((r) => r.kind === '硬性要求');
  const hardDirectCount = hardReqs.filter((r) =>
    draft.evidence.some((e) => e.requirementId === r.id && e.type === 'direct'),
  ).length;
  const masterOutdated =
    typeof draft.latestMasterRevision === 'number' &&
    draft.latestMasterRevision > draft.masterRevision;
  const rightPct = Math.max(24, 100 - leftPct - midPct);

  return (
    <div className="space-y-4">
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {/* Top sub-header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            {draft.company} · {draft.jobTitle}
            <span className="ml-2 text-sm font-normal text-zinc-500">第 {draft.version} 版 · {formatTime(draft.updatedAt)}</span>
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            模板：{templateLabel(draft.template)} · {draft.mode === 'model' ? '含 AI 建议审阅' : '本地选材，句子保持原文'} · 基于母稿第 {draft.masterRevision} 次修订
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {promptPacks.length > 0 && (
            <select
              value={promptPackId}
              onChange={(e) => setPromptPackId(e.target.value)}
              disabled={busy}
              className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              title="选择优化提示词方案（在右上角设置 → AI 提示词库管理）"
            >
              <option value="">提示词：跟随默认</option>
              {promptPacks.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.isDefault ? '（默认）' : ''}
                </option>
              ))}
            </select>
          )}
          <Button
            variant={showContextDrawer ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setShowContextDrawer((v) => !v)}
          >
            本次用料 ({contextFactIds.length + materialIds.length})
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/career/new?jobId=${draft.jobId}`}>编辑岗位 JD</Link>
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || creatingVersion}
            onClick={() => void createNewDraftVersion()}
          >
            {creatingVersion ? '生成中…' : onRegenerate ? '重新生成' : '新建草稿版本'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void generateProposals('batch')} disabled={busy}>
            <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            批量生成改写提案
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.open(`/${locale}/editor/${draft.resumeId}`, '_blank')}>
            在完整编辑器中排版
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void runFinalize(false)}>
            定稿
          </Button>
        </div>
      </div>

      {masterOutdated && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <span>
            母简历已有更新（本草稿基于母稿 v{draft.masterRevision}，最新母稿为 v{draft.latestMasterRevision}）。可保留当前定制改写，仅补充新增确认经历。
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={syncingMaster || busy}
            onClick={() => void syncWithLatestMaster()}
            className="border-amber-300 bg-background text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:text-amber-200"
          >
            {syncingMaster ? '同步中…' : '一键增量同步最新母稿'}
          </Button>
        </div>
      )}

      {showContextDrawer && (
        <ContextPickerDrawer
          compact
          availableFacts={draft.facts
            .filter((f) => f.kind === 'bullet' && (f.confirmed || f.provisional) && !f.archived)
            .map((f) => ({ id: f.id, section: f.section, group: f.group, text: f.text }))}
          selectedFactIds={contextFactIds}
          onChangeFactIds={setContextFactIds}
          selectedMaterialIds={materialIds}
          onChangeMaterialIds={setMaterialIds}
          includeGlobalSkeleton={includeGlobalSkeleton}
          onChangeIncludeGlobalSkeleton={setIncludeGlobalSkeleton}
          onPreviewPrompt={previewDraftPrompt}
        />
      )}

      {draft.provisional && (
        <Notice tone="info">
          这份稿里包含{(draft.unconfirmedItems?.length ?? 0) > 0 ? ` ${draft.unconfirmedItems?.length} 条` : ''}暂用或未确认的内容。点击「定稿」时会弹出清单供你逐条确认或放行。
        </Notice>
      )}
      {draft.editedInEditor && (
        <Notice tone="info">
          你在完整编辑器中的修改已同步保存，可随时直接导出或定稿。
        </Notice>
      )}
      {duplicateWarnings.length > 0 && !dismissedDupNotice && (
        <div
          role="status"
          className="space-y-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              检测到「工作/实习经历」与「项目/科研经历」存在 {duplicateWarnings.length} 处高度重合内容（建议在同一任职时间线下按子系统拆段，避免双栏重复占满一页纸）：
            </span>
            <button
              type="button"
              onClick={() => setDismissedDupNotice(true)}
              className="text-amber-700 underline hover:text-amber-950 dark:text-amber-300"
            >
              忽略提醒
            </button>
          </div>
          <div className="space-y-1.5">
            {duplicateWarnings.slice(0, 3).map((dup) => (
              <div
                key={`${dup.workFactId}::${dup.projectFactId}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200/80 bg-white/80 px-2.5 py-1.5 dark:border-amber-900/60 dark:bg-zinc-900/70"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="truncate">
                    <span className="font-medium">[{dup.workSection} · {dup.workGroup}]</span>{' '}
                    {dup.workText}
                  </div>
                  <div className="truncate text-amber-800 dark:text-amber-300">
                    <span className="font-medium">[{dup.projectSection} · {dup.projectGroup}]</span>{' '}
                    {dup.projectText}
                    {dup.sharedSignals.length > 0 ? `（重合信号：${dup.sharedSignals.join('、')}）` : ''}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void revise({ removed: [dup.projectFactId] }, '已从本稿移出重复项目条目')
                  }
                >
                  从本稿移出该项目条
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3-Column Flat Workbench (Layout B) */}
      <div
        ref={containerRef}
        className="flex flex-col gap-3 lg:flex-row lg:items-stretch lg:gap-0"
      >
        {/* LEFT COLUMN: 母简历素材库抽屉 */}
        <section
          style={{ flexBasis: `${leftPct}%` }}
          className="flex min-w-0 flex-col rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950 lg:max-h-[78vh]"
        >
          <div className="border-b border-zinc-200 p-3 dark:border-zinc-800">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">母简历素材库</h3>
              <span className="text-xs text-zinc-500">
                已选 {draft.picks.filter((p) => factOf(p.factId)?.kind === 'bullet').length} 句
              </span>
            </div>
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索经历或关键词…"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div className="mt-2 flex gap-1">
              {(
                [
                  ['all', '全部'],
                  ['picked', '已选'],
                  ['unpicked', '未选'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLeftFilter(key)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                    leftFilter === key
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                      : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
            {factSections.map(([sectionName, sectionGroups]) => {
              const allSectionFacts = sectionGroups.flatMap(([, list]) => list);
              const selectedCount = allSectionFacts.filter((f) => pickedMap.has(f.id)).length;
              const collapsed = collapsedGroups[sectionName] === true;
              const badgeTone = SECTION_BADGE_TONE[sectionName] ?? 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
              return (
                <div key={sectionName} className="rounded-lg border border-zinc-200/80 dark:border-zinc-800">
                  <button
                    type="button"
                    className="flex w-full items-center justify-between px-2.5 py-2 text-left text-xs font-medium hover:bg-zinc-50 dark:hover:bg-zinc-900"
                    onClick={() => setCollapsedGroups((prev) => ({ ...prev, [sectionName]: !collapsed }))}
                  >
                    <div className="flex items-center gap-2">
                      {collapsed ? <ChevronRight className="h-3.5 w-3.5 text-zinc-400" /> : <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />}
                      <span className={`rounded px-1.5 py-0.5 text-[11px] ${badgeTone}`}>{sectionName}</span>
                    </div>
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {selectedCount}/{allSectionFacts.length}
                    </span>
                  </button>
                  {!collapsed && (
                    <div className="space-y-2 border-t border-zinc-100 p-2 dark:border-zinc-800">
                      {sectionGroups.map(([groupName, sectionFacts]) => (
                        <div key={groupName} className="rounded-md border border-zinc-100 bg-zinc-50/40 dark:border-zinc-800/80 dark:bg-zinc-900/30">
                          <div className="border-b border-zinc-100 px-2 py-1 text-[11px] font-medium text-zinc-700 dark:border-zinc-800 dark:text-zinc-300">
                            {groupName}
                          </div>
                          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                            {sectionFacts.map((fact) => {
                              const pick = pickedMap.get(fact.id);
                              const checked = Boolean(pick);
                              const displayText = pick?.text ?? fact.text;
                              const isEdited = Boolean(pick && pick.text !== pick.original);
                              const isSavingToggle = Boolean(pendingFactIds[fact.id]);
                              return (
                                <div key={fact.id} className="space-y-1 p-2 text-xs hover:bg-zinc-50/70 dark:hover:bg-zinc-900/50">
                                  <div className="flex items-start gap-2">
                                    <input
                                      type="checkbox"
                                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-sky-600"
                                      checked={checked}
                                      disabled={busy}
                                      onChange={() => toggleFactOptimistic(fact, checked)}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-1 text-[11px] text-zinc-400">
                                        {isSavingToggle && (
                                          <span className="text-[10px] text-sky-600">同步中…</span>
                                        )}
                                        {(!fact.confirmed || fact.provisional) && (
                                          <span className="rounded bg-red-100 px-1 text-[10px] text-red-700 dark:bg-red-950 dark:text-red-300">
                                            待核准
                                          </span>
                                        )}
                                        {isEdited && (
                                          <span className="rounded bg-sky-100 px-1 text-[10px] text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                                            已改写
                                          </span>
                                        )}
                                      </div>
                                {editing === fact.id ? (
                                  <div className="mt-1 space-y-1.5">
                                    <Textarea rows={3} value={editText} onChange={(e) => setEditText(e.target.value)} className="text-xs" />
                                    <div className="flex gap-1.5">
                                      <Button
                                        size="xs"
                                        disabled={busy || !editText.trim()}
                                        onClick={() => void revise({ pinned: [fact.id], unremoved: [fact.id], edits: { [fact.id]: editText } }, '已保存修改')}
                                      >
                                        保存
                                      </Button>
                                      <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
                                        取消
                                      </Button>
                                    </div>
                                  </div>
                                ) : (
                                  <p className={`mt-0.5 leading-5 ${checked ? 'text-zinc-900 dark:text-zinc-100' : 'text-zinc-500'}`}>
                                    {displayText}
                                  </p>
                                )}
                              </div>
                            </div>
                            {editing !== fact.id && (
                              <div className="flex flex-wrap items-center gap-1 pl-5">
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px] text-zinc-500"
                                  onClick={() => {
                                    setEditText(displayText);
                                    setEditing(fact.id);
                                  }}
                                >
                                  <Pencil className="mr-1 h-3 w-3" />
                                  手改
                                </Button>
                                {isEdited && (
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    className="h-6 px-1.5 text-[11px] text-zinc-500"
                                    onClick={() => void revise({ restore: [fact.id] }, '已恢复母稿原句')}
                                  >
                                    <RotateCcw className="mr-1 h-3 w-3" />
                                    还原
                                  </Button>
                                )}
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button size="xs" variant="ghost" className="h-6 px-1.5 text-[11px] text-sky-700 dark:text-sky-300" disabled={busy}>
                                      <Wand2 className="mr-1 h-3 w-3" />
                                      AI改写
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="start" className="w-56">
                                    <DropdownMenuLabel className="text-[11px]">生成改写提案卡（先审后用）</DropdownMenuLabel>
                                    <div
                                      className="flex cursor-pointer items-center gap-1.5 border-b border-zinc-100 px-2 py-1.5 text-[11px] text-amber-800 dark:border-zinc-800 dark:text-amber-300"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setDeepReviewSingle((v) => !v);
                                      }}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={deepReviewSingle}
                                        onChange={(e) => setDeepReviewSingle(e.target.checked)}
                                      />
                                      <span>开启招聘官双轮审稿</span>
                                    </div>
                                    {REWRITE_STYLES.map((item) => (
                                      <DropdownMenuItem
                                        key={item.style}
                                        className="cursor-pointer"
                                        onClick={() => void generateProposals('single', fact.id, item.style)}
                                      >
                                        <div>
                                          <div className="text-xs font-medium">{item.label}</div>
                                          <div className="text-[10px] text-zinc-500">{item.hint}</div>
                                        </div>
                                      </DropdownMenuItem>
                                    ))}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px] text-zinc-500"
                                  onClick={() => void practiceSentence(displayText, fact.group, fact.section)}
                                >
                                  <MessageSquareText className="mr-1 h-3 w-3" />
                                  练面试
                                </Button>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px] text-zinc-400"
                                  onClick={() => setOpenSources(openSources === fact.id ? null : fact.id)}
                                >
                                  出处
                                </Button>
                              </div>
                            )}
                            {openSources === fact.id && (
                              <div className="pl-5 text-[11px] text-zinc-500">
                                <Sources sources={fact.sources} delivery={fact.delivery} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Splitter 1 */}
        <div
          onMouseDown={startDrag('left')}
          title="拖拽调整栏宽"
          className="hidden w-2.5 shrink-0 cursor-col-resize items-center justify-center lg:flex"
        >
          <GripVertical className="h-4 w-4 text-zinc-300 hover:text-zinc-500" />
        </div>

        {/* MIDDLE COLUMN: JD 要求选材 + AI 改写提案 */}
        <section
          style={{ flexBasis: `${midPct}%` }}
          className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950 lg:max-h-[78vh]"
        >
          <Tabs
            value={midTab}
            onValueChange={(v) => setMidTab(v as 'requirements' | 'proposals')}
            className="flex h-full flex-col overflow-hidden gap-0"
          >
            <div className="flex items-center justify-between border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
              <TabsList className="h-8">
                <TabsTrigger value="requirements" className="text-xs">
                  JD 对照与补经历 ({sortedEvidence.length})
                </TabsTrigger>
                <TabsTrigger value="proposals" className="text-xs">
                  AI 改写提案 ({pendingProposals.length})
                </TabsTrigger>
              </TabsList>
              {midTab === 'proposals' && proposals.length > pendingProposals.length && (
                <button
                  type="button"
                  className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                  onClick={() => setShowAllProposals((v) => !v)}
                >
                  {showAllProposals ? '只看未审' : `查看全部 (${proposals.length})`}
                </button>
              )}
            </div>

            <TabsContent value="requirements" className="m-0 flex-1 overflow-y-auto p-2.5">
              <p className="mb-2 text-[11px] text-zinc-500">
                {draft.snapshot?.backgroundStatus === 'official'
                  ? '已结合公司官网背景对匹配度加权（蓝色标记表示受背景影响）'
                  : '按岗位原文逐条对照候选经历与缺口'}
              </p>
              <div className="space-y-2">
              {sortedEvidence.map((item) => {
                const req = draft.requirements.find((r) => r.id === item.requirementId);
                if (!req) return null;
                const badge = EVIDENCE[item.type];
                const candidates = item.candidates ?? [];
                const isExpanded = expandedReq === req.id;
                const activePick = candidates.find((c) => pickedMap.has(c.factId)) ?? candidates[0];
                const activeFact = activePick ? factOf(activePick.factId) : undefined;
                return (
                  <div key={req.id} className="rounded-lg border border-zinc-200 p-2.5 text-xs dark:border-zinc-800">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                          {req.kind}
                        </span>
                        {item.backgroundInfluenced && (
                          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[11px] text-sky-800 dark:bg-sky-950 dark:text-sky-300">
                            公司背景加权
                          </span>
                        )}
                      </div>
                      <Button
                        size="xs"
                        variant={investigateReqId === req.id ? 'secondary' : 'outline'}
                        className="h-6 px-2 text-[11px]"
                        disabled={busy || investigating}
                        onClick={() => void prepareInvestigateReq(req.id)}
                      >
                        <Search className="mr-1 h-3 w-3" />
                        {investigateReqId === req.id ? '收起查证' : '按岗补经历'}
                      </Button>
                    </div>
                    <p className="mt-1.5 font-medium text-zinc-900 dark:text-zinc-100">{req.text}</p>
                    {investigateReqId === req.id && investigatePrep && (
                      <div className="mt-2 space-y-2 rounded-lg border border-sky-200 bg-sky-50/40 p-2.5 text-[11px] dark:border-sky-900 dark:bg-sky-950/20">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="font-semibold text-sky-900 dark:text-sky-200">
                            本次用料（双库分开召回{investigatePrep.expandedTerms.length > 0 ? ` · 反查术语：${investigatePrep.expandedTerms.slice(0, 4).join('、')}` : ''}）
                          </span>
                          <Button size="xs" disabled={investigating} onClick={() => void runInvestigateReq()}>
                            <Sparkles className="mr-1 h-3 w-3" />
                            {investigating ? '查证中…' : '开始查证并出提案'}
                          </Button>
                        </div>

                        <div className="grid grid-cols-1 gap-2">
                          <div>
                            <div className="mb-1 font-medium text-zinc-700 dark:text-zinc-300">
                              1) 个人库候选（含未入选母简历，已勾 {investigateFactIds.length} 条）
                            </div>
                            {investigatePrep.personalCandidates.length === 0 ? (
                              <p className="rounded bg-white/80 px-2 py-1 text-zinc-500 dark:bg-zinc-950">未命中相关个人经历</p>
                            ) : (
                              <div className="max-h-28 space-y-1 overflow-y-auto rounded bg-white/80 p-1.5 dark:bg-zinc-950">
                                {investigatePrep.personalCandidates.slice(0, 8).map((c) => {
                                  const checked = investigateFactIds.includes(c.factId);
                                  return (
                                    <label key={c.factId} className="flex cursor-pointer items-start gap-1.5">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setInvestigateFactIds((prev) =>
                                            checked ? prev.filter((x) => x !== c.factId) : [...prev, c.factId],
                                          )
                                        }
                                        className="mt-0.5"
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1">
                                          {!c.inDraft && (
                                            <span className="rounded bg-amber-100 px-1 text-[9px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                              漏选补查
                                            </span>
                                          )}
                                          <span className="text-[10px] text-zinc-400">[{c.group.slice(0, 14)}] {c.matchReasons[0]}</span>
                                        </div>
                                        <p className="line-clamp-2 text-zinc-800 dark:text-zinc-200">{c.text}</p>
                                      </div>
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </div>

                          {investigatePrep.materialCandidates.length > 0 && (
                            <div>
                              <div className="mb-1 font-medium text-zinc-700 dark:text-zinc-300">
                                2) 公司/行业参考素材（仅术语借鉴，不冒充本人业绩）
                              </div>
                              <div className="max-h-24 space-y-1 overflow-y-auto rounded bg-white/80 p-1.5 dark:bg-zinc-950">
                                {investigatePrep.materialCandidates.map((m) => {
                                  const checked = investigateMatIds.includes(m.id);
                                  return (
                                    <label key={m.id} className="flex cursor-pointer items-start gap-1.5">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setInvestigateMatIds((prev) =>
                                            checked ? prev.filter((x) => x !== m.id) : [...prev, m.id],
                                          )
                                        }
                                        className="mt-0.5"
                                      />
                                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                                        <div className="min-w-0 truncate">
                                          <span className="rounded bg-zinc-100 px-1 text-[9px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                                            {m.positioning}
                                          </span>
                                          <span className="ml-1 font-medium text-zinc-800 dark:text-zinc-200">{m.title}</span>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setInspectMaterialId(m.id);
                                          }}
                                          className="shrink-0 rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[9px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                                        >
                                          查看
                                        </button>
                                      </div>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>

                        {investigateResult?.status === 'needs_clarify' && (
                          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50/80 p-2.5 dark:border-amber-800 dark:bg-amber-950/30">
                            <div className="font-semibold text-amber-900 dark:text-amber-200">
                              补充确认 1 个事实：{investigateResult.clarification.question}
                            </div>
                            <p className="text-[10px] text-amber-800 dark:text-amber-300">
                              原因：{investigateResult.clarification.reason}
                              {investigateResult.clarification.suggestedMetrics?.length
                                ? ` · 可回忆指标：${investigateResult.clarification.suggestedMetrics.join('、')}`
                                : ''}
                            </p>
                            <Textarea
                              rows={2}
                              value={clarifyAnswer}
                              onChange={(e) => setClarifyAnswer(e.target.value)}
                              placeholder="如实回答本人做过的动作、交付物或边界（如果没参与也可以直接说明）"
                              className="bg-white text-xs dark:bg-zinc-950"
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-3 text-[10px] text-zinc-700 dark:text-zinc-300">
                                <label className="inline-flex cursor-pointer items-center gap-1">
                                  <input
                                    type="radio"
                                    name={`scope-${req.id}`}
                                    checked={clarifyScope === 'draft_only'}
                                    onChange={() => setClarifyScope('draft_only')}
                                  />
                                  仅本稿有效
                                </label>
                                <label className="inline-flex cursor-pointer items-center gap-1">
                                  <input
                                    type="radio"
                                    name={`scope-${req.id}`}
                                    checked={clarifyScope === 'saved_to_master'}
                                    onChange={() => setClarifyScope('saved_to_master')}
                                  />
                                  同步记入我的母简历
                                </label>
                              </div>
                              <Button
                                size="xs"
                                disabled={investigating || !clarifyAnswer.trim()}
                                onClick={() => void submitInvestigateAnswer()}
                              >
                                {investigating ? '生成中…' : '提交回答并出提案'}
                              </Button>
                            </div>
                          </div>
                        )}

                        {investigateResult?.status === 'gap' && (
                          <div className="space-y-1.5 rounded-md border border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-950">
                            <p className="font-medium text-amber-800 dark:text-amber-300">{investigateResult.note}</p>
                            <div className="flex flex-wrap gap-2">
                              <Button size="xs" variant="outline" onClick={() => router.push('/career/growth')}>
                                去技能成长补学
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => router.push(`/career/materials?jobId=${encodeURIComponent(draft.jobId)}`)}
                              >
                                去参考素材库内化为专题/作品集
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    {item.type === 'gap' ? (
                      <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                        {item.note}
                      </p>
                    ) : activeFact ? (
                      <div className="mt-1.5 rounded bg-zinc-50 p-2 dark:bg-zinc-900">
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <p className="text-zinc-800 dark:text-zinc-200">{pickedMap.get(activeFact.id)?.text ?? activeFact.text}</p>
                            <p className="text-[11px] text-zinc-500">
                              {activePick?.reason} · 来源：{activeFact.sources.map((s) => `${s.file} ${s.location}`).join('；')}
                            </p>
                          </div>
                          {candidates.length > 1 && (
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => setExpandedReq(isExpanded ? null : req.id)}
                            >
                              {isExpanded ? '收起' : `换一条(${candidates.length})`}
                            </Button>
                          )}
                        </div>
                        {isExpanded && (
                          <div className="mt-2 space-y-1 border-t border-zinc-200 pt-2 dark:border-zinc-800">
                            {candidates.map((cand) => {
                              const candFact = factOf(cand.factId);
                              if (!candFact) return null;
                              const isPicked = pickedMap.has(cand.factId);
                              return (
                                <div key={cand.factId} className="flex items-start justify-between gap-2 rounded bg-white p-1.5 dark:bg-zinc-950">
                                  <div className="text-[11px]">
                                    <p className="text-zinc-800 dark:text-zinc-200">{candFact.text}</p>
                                    <p className="text-zinc-400">
                                      {cand.reason} · {candFact.sources[0]?.file} {candFact.sources[0]?.location}
                                    </p>
                                  </div>
                                  <Button
                                    size="xs"
                                    variant={isPicked ? 'secondary' : 'outline'}
                                    disabled={busy || isPicked}
                                    onClick={() =>
                                      void revise(
                                        {
                                          pinned: [cand.factId],
                                          unremoved: [cand.factId],
                                          ...(activePick && activePick.factId !== cand.factId ? { removed: [activePick.factId] } : {}),
                                        },
                                        '已按岗位要求替换经历',
                                      )
                                    }
                                  >
                                    {isPicked ? '当前已选' : '换用这条'}
                                  </Button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1 text-zinc-500">{item.note}</p>
                    )}
                  </div>
                );
              })}
              </div>
            </TabsContent>

            <TabsContent value="proposals" className="m-0 flex-1 space-y-2 overflow-y-auto p-2.5">
              {shownProposals.length === 0 ? (
                <p className="py-8 text-center text-xs text-zinc-400">
                  暂无待审改写提案。可在上方点「批量生成改写提案」，或在左侧任意句子旁点「AI改写」生成。
                </p>
              ) : (
                shownProposals.map((proposal) => (
                  <ProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    busy={busy}
                    onDecide={decideProposal}
                    onPracticeSentence={(text, group, section) => void practiceSentence(text, group, section)}
                  />
                ))
              )}
            </TabsContent>
          </Tabs>
        </section>

        {/* Splitter 2 */}
        <div
          onMouseDown={startDrag('mid')}
          title="拖拽调整栏宽"
          className="hidden w-2.5 shrink-0 cursor-col-resize items-center justify-center lg:flex"
        >
          <GripVertical className="h-4 w-4 text-zinc-300 hover:text-zinc-500" />
        </div>

        {/* RIGHT COLUMN: 实时简历预览 + 50 模板切换 + 定稿导出 */}
        <section
          style={{ flexBasis: `${rightPct}%` }}
          className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950 lg:max-h-[78vh]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">实时简历预览</h3>
              {hardReqs.length > 0 && (
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  硬性覆盖 {hardDirectCount}/{hardReqs.length}
                </span>
              )}
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  (draft.pageCount ?? 0) > 2
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                    : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                }`}
              >
                预计 {draft.pageCount || '?'} 页{(draft.pageCount ?? 0) > 2 ? '（篇幅偏长）' : ''}
              </span>
            </div>
            <select
              aria-label="选择简历模板"
              disabled={busy}
              value={draft.template}
              onChange={(e) => void switchTemplate(e.target.value)}
              className="h-7 max-w-[200px] rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            >
              {TEMPLATE_GROUPS.map((group) => (
                <optgroup key={group} label={group}>
                  {ALL_TEMPLATES.filter((t) => t.group === group).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}（{t.id}）
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div className="flex-1 overflow-auto bg-zinc-100/80 p-3 dark:bg-zinc-900/60">
            {resume ? (
              <div className="mx-auto w-full max-w-[794px] origin-top rounded bg-white shadow-sm">
                <ResumePreview resume={resume} />
              </div>
            ) : (
              <pre className="whitespace-pre-wrap rounded bg-white p-4 font-sans text-xs leading-6 text-zinc-900">{draft.previewText}</pre>
            )}
          </div>

          {/* 导出、检查与整稿面试 */}
          <div className="space-y-2 border-t border-zinc-200 p-3 text-xs dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">
                导出与定稿{finals.length > 0 ? `（${finals.length} 个定稿）` : ''}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void downloadDraftResume(
                      draft.resumeId,
                      'pdf',
                      selectiveOpen ? selectedExportSections : undefined,
                    ).catch((err) => setError(err.message))
                  }
                >
                  <Download className="mr-1 h-3 w-3" />
                  导出 PDF
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void downloadDraftResume(
                      draft.resumeId,
                      'docx',
                      selectiveOpen ? selectedExportSections : undefined,
                    ).catch((err) => setError(err.message))
                  }
                >
                  <Download className="mr-1 h-3 w-3" />
                  导出 Word
                </Button>
                {resume && (
                  <button
                    type="button"
                    className="ml-1 text-sky-700 underline-offset-2 hover:underline dark:text-sky-300"
                    onClick={() => setSelectiveOpen((v) => !v)}
                  >
                    {selectiveOpen ? '收起分段勾选' : '多选分段导出'}
                  </button>
                )}
              </div>
            </div>

            {selectiveOpen && resume && (
              <div className="flex flex-wrap gap-2 rounded-md bg-zinc-50 p-2 dark:bg-zinc-900">
                {resume.sections
                  .filter((s) => s.visible !== false)
                  .map((section) => {
                    const checked = selectedExportSections.includes(section.id);
                    return (
                      <label key={section.id} className="flex items-center gap-1 text-[11px]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedExportSections((prev) =>
                              e.target.checked ? [...prev, section.id] : prev.filter((id) => id !== section.id),
                            );
                          }}
                        />
                        {section.title}
                      </label>
                    );
                  })}
              </div>
            )}

            {finals.length === 0 ? (
              <div className="flex items-center justify-between rounded-md bg-zinc-50 px-2.5 py-2 text-zinc-500 dark:bg-zinc-900">
                <span>还未定稿。点击右上角「定稿」生成可投递 Word / PDF。</span>
                <Button size="xs" variant="outline" onClick={() => void runFinalize(false)} disabled={busy}>
                  立即定稿
                </Button>
              </div>
            ) : (
              <div className="max-h-36 space-y-1.5 overflow-y-auto">
                {finals.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center gap-1.5 rounded-md bg-zinc-50 px-2.5 py-1.5 dark:bg-zinc-900">
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">v{item.version}</span>
                    <span className="text-zinc-500">{formatTime(item.createdAt)}</span>
                    <span className="flex-1" />
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        void downloadFinal(
                          item.id,
                          'docx',
                          selectiveOpen ? selectedExportSections : undefined,
                        ).catch((err) => setError(err.message))
                      }
                    >
                      <Download className="mr-1 h-3 w-3" />
                      Word
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        void downloadFinal(
                          item.id,
                          'pdf',
                          selectiveOpen ? selectedExportSections : undefined,
                        ).catch((err) => setError(err.message))
                      }
                    >
                      <Download className="mr-1 h-3 w-3" />
                      PDF
                    </Button>
                    <FileCheckPanel finalId={item.id} resumeId={draft.resumeId} />
                    {typeof window !== 'undefined' && window.jade?.revealExport && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void window.jade?.revealExport?.(item.pdfFileName)}
                      >
                        定位文件
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="xs"
                      className="border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200"
                      onClick={() => setApplyDefaultFinalId(item.id)}
                    >
                      记入投递台账
                    </Button>
                    <InterviewStarter finalId={item.id} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <ProvisionalModal
        open={provisionalModalOpen}
        items={provisionalItems}
        busy={busy}
        onClose={() => setProvisionalModalOpen(false)}
        onRemoveItem={async (factId) => {
          await revise({ removed: [factId] }, '已移出该未核准段落');
          setProvisionalItems((prev) => prev.filter((i) => i.factId !== factId));
        }}
        onConfirmAllAndFinalize={() => runFinalize(true)}
      />

      <MaterialDetailDrawer
        open={Boolean(inspectMaterialId)}
        materialId={inspectMaterialId}
        onClose={() => setInspectMaterialId(null)}
      />

      {applyDefaultFinalId && (
        <QuickApplyModal
          open={Boolean(applyDefaultFinalId)}
          onClose={() => setApplyDefaultFinalId(null)}
          jobId={draft.jobId}
          company={draft.company}
          title={draft.jobTitle}
          finals={finals.map((f) => ({ id: f.id, version: f.version }))}
          defaultFinalId={applyDefaultFinalId}
        />
      )}
    </div>
  );
}

/** Practice from a final: the interviewer reads the résumé exactly as it was sent. */
export function InterviewStarter({ finalId }: { finalId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<InterviewerConfig[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const interviewers: InterviewerConfig[] = selected;
      const { sessionId } = await post<{ sessionId: string }>(`/api/career/finals/${finalId}/interview`, { interviewers });
      router.push(`/interview/${sessionId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法开始面试');
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button variant="outline" size="xs" onClick={() => setOpen(true)}>
        <FileCheck2 className="mr-1 h-3 w-3" />
        模拟面试
      </Button>
    );
  }
  return (
    <div className="w-full rounded-md border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
      <p className="mb-2 text-xs text-zinc-500">面试官读到的简历和岗位描述，就是这一版定稿时的内容。</p>
      <InterviewerPicker selected={selected} onChange={setSelected} />
      {error && (
        <div className="mt-2">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <Button size="sm" disabled={busy || selected.length === 0} onClick={() => void start()}>
          开始练习
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          取消
        </Button>
      </div>
    </div>
  );
}
