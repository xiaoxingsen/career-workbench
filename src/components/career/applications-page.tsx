'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { Link } from '@/i18n/routing';
import { ConfirmActionDialog } from './confirm-action-dialog';
import { MaterialDetailDrawer } from './material-detail-drawer';
import { emitSummaryRefresh, useDirtyForm } from './use-dirty-guard';
import { CardListSkeleton } from './workbench-skeletons';
import { del, downloadFinal, patch, post, request } from '@/lib/career/client';
import { MATERIAL_ROLE_BADGE, type MaterialPositioning } from '@/lib/career/materials-types';
import { REWRITE_DEPTH_PRESETS } from '@/lib/career/optimizer/pm-rubric';
import type {
  ApplicationDebrief,
  ApplicationFunnel,
  ApplicationStatus,
  ApplicationView,
} from '@/lib/career/applications';

interface JobOption {
  jobId: string;
  company: string;
  title: string;
  latestDraftId: string | null;
  latestFinalId: string | null;
  finals: Array<{ id: string; version: number }>;
}

interface ApplicationsResponse {
  items: ApplicationView[];
  funnel: ApplicationFunnel;
  jobs: JobOption[];
}

type FunnelStageGroup = 'all' | 'communicating' | 'resume_sent' | 'interviewing' | 'offer' | 'closed';

const FUNNEL_GROUPS: Array<{
  key: FunnelStageGroup;
  label: string;
  statuses: ApplicationStatus[];
}> = [
  { key: 'all', label: '全部记录', statuses: [] },
  { key: 'communicating', label: '沟通中（待投/招呼）', statuses: ['pending', 'greeted'] },
  {
    key: 'resume_sent',
    label: '已投简历（平台/附件）',
    statuses: ['platform_resume', 'attachment_sent', 'applied'],
  },
  {
    key: 'interviewing',
    label: '面试推进中',
    statuses: ['screening', 'interview_1', 'interview_2', 'hr'],
  },
  { key: 'offer', label: '已获 Offer', statuses: ['offer'] },
  { key: 'closed', label: '已结束', statuses: ['closed'] },
];

const STATUS_META: Array<{ value: ApplicationStatus; label: string; badge: string }> = [
  { value: 'pending', label: '待投递', badge: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' },
  { value: 'greeted', label: '已打招呼', badge: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300' },
  { value: 'platform_resume', label: '已发平台简历', badge: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300' },
  { value: 'attachment_sent', label: '已发附件', badge: 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300' },
  { value: 'applied', label: '已投递（历史）', badge: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300' },
  { value: 'screening', label: '筛选 / 测评', badge: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300' },
  { value: 'interview_1', label: '一面', badge: 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' },
  { value: 'interview_2', label: '二面 / 复试', badge: 'bg-orange-50 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300' },
  { value: 'hr', label: 'HR 面', badge: 'bg-purple-50 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300' },
  { value: 'offer', label: '已获 Offer', badge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' },
  { value: 'closed', label: '已结束', badge: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300' },
];

const INTERVIEW_STAGE_SET = new Set<ApplicationStatus>([
  'screening',
  'interview_1',
  'interview_2',
  'hr',
  'offer',
  'closed',
]);

export function ApplicationsPage() {
  const [data, setData] = useState<ApplicationsResponse | null>(null);
  const [stageGroup, setStageGroup] = useState<FunnelStageGroup>('all');
  const [subStatusFilter, setSubStatusFilter] = useState<ApplicationStatus | 'all'>('all');
  const [followupFilter, setFollowupFilter] = useState<'all' | 'scheduled' | 'stale'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    description: string;
    confirmText: string;
    variant?: 'default' | 'destructive';
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [selectedJobId, setSelectedJobId] = useState('');
  const [selectedFinalId, setSelectedFinalId] = useState('');
  const [confirmFinalAttachment, setConfirmFinalAttachment] = useState(false);
  const [newStatus, setNewStatus] = useState<ApplicationStatus>('greeted');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await request<ApplicationsResponse>('/api/career/applications');
      setData(res);
      if (!selectedJobId && res.jobs.length > 0) {
        setSelectedJobId(res.jobs[0].jobId);
        // Never auto-select latestFinalId unless the user explicitly chooses/confirms attachment
        setSelectedFinalId('');
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载投递台账失败');
    }
  }, [selectedJobId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onRefresh = () => {
      void load();
    };
    window.addEventListener('cw:summary-refresh', onRefresh);
    return () => window.removeEventListener('cw:summary-refresh', onRefresh);
  }, [load]);

  const currentJobOption = useMemo(
    () => data?.jobs.find((j) => j.jobId === selectedJobId) ?? null,
    [data?.jobs, selectedJobId],
  );

  const activeGroupDef = useMemo(
    () => FUNNEL_GROUPS.find((g) => g.key === stageGroup) ?? FUNNEL_GROUPS[0],
    [stageGroup],
  );

  const groupCounts = useMemo(() => {
    const f = data?.funnel;
    return {
      all: f?.total ?? 0,
      communicating: (f?.pending ?? 0) + (f?.greeted ?? 0),
      resume_sent: (f?.platform_resume ?? 0) + (f?.attachment_sent ?? 0) + (f?.applied ?? 0),
      interviewing: (f?.screening ?? 0) + (f?.interview_1 ?? 0) + (f?.interview_2 ?? 0) + (f?.hr ?? 0),
      offer: f?.offer ?? 0,
      closed: f?.closed ?? 0,
    };
  }, [data?.funnel]);

  const visibleItems = useMemo(() => {
    const items = data?.items ?? [];
    const needle = searchQuery.trim().toLowerCase();
    const nowMs = Date.now();
    const staleThresholdMs = 5 * 24 * 60 * 60 * 1000;
    return items.filter((item) => {
      if (
        needle &&
        !`${item.company} ${item.title} ${item.notes} ${item.debrief.nextActionNote ?? ''}`
          .toLowerCase()
          .includes(needle)
      ) {
        return false;
      }
      if (followupFilter === 'scheduled' && !item.debrief.nextActionAt) {
        return false;
      }
      if (followupFilter === 'stale') {
        const activeFollow =
          item.status !== 'offer' && item.status !== 'closed' && item.status !== 'pending';
        const age = nowMs - new Date(item.updatedAt).getTime();
        if (!activeFollow || age < staleThresholdMs) return false;
      }
      if (subStatusFilter !== 'all') {
        if (subStatusFilter === 'platform_resume') {
          return item.status === 'platform_resume' || item.status === 'applied';
        }
        return item.status === subStatusFilter;
      }
      if (stageGroup !== 'all') {
        return activeGroupDef.statuses.includes(item.status);
      }
      return true;
    });
  }, [data?.items, searchQuery, followupFilter, subStatusFilter, stageGroup, activeGroupDef]);

  async function addApplication() {
    if (!selectedJobId) return;
    if (selectedFinalId && newStatus !== 'attachment_sent' && !confirmFinalAttachment) {
      setError('若要关联定稿附件，请将状态选为「已发附件」或勾选「确认实际发送了该附件」');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const canAttach = Boolean(selectedFinalId) && (newStatus === 'attachment_sent' || confirmFinalAttachment);
      await post('/api/career/applications', {
        jobId: selectedJobId,
        finalId: canAttach ? selectedFinalId : null,
        confirmAttachmentSent: canAttach,
        status: newStatus,
      });
      setNotice('已加入投递台账');
      toast.success('已加入投递台账');
      emitSummaryRefresh();
      setAddFormOpen(false);
      setSelectedFinalId('');
      setConfirmFinalAttachment(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建投递记录失败');
    } finally {
      setBusy(false);
    }
  }

  async function updateRow(id: string, body: Record<string, unknown>, message?: string) {
    setError(null);
    try {
      await patch(`/api/career/applications/${id}`, body);
      if (message) {
        setNotice(message);
        toast.success(message);
      }
      emitSummaryRefresh();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新投递状态失败');
    }
  }

  function removeRow(item: ApplicationView) {
    setConfirmDialog({
      title: '移除投递记录',
      description: `确定移除「${item.company} · ${item.title}」的投递记录吗？`,
      confirmText: '确认移除',
      variant: 'destructive',
      onConfirm: async () => {
        setError(null);
        try {
          await del(`/api/career/applications/${item.id}`);
          setNotice('已删除该条投递记录');
          toast.success('已删除该条投递记录');
          emitSummaryRefresh();
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : '删除失败');
        }
      },
    });
  }

  async function sendSkillToGrowth(skillName: string, jobId: string) {
    setError(null);
    try {
      await post('/api/career/growth', {
        skillName,
        sourceType: 'interview',
        targetJobIds: [jobId],
      });
      const okMsg = `已将「${skillName}」加入「技能成长」学习清单`;
      setNotice(okMsg);
      toast.success(okMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入学习清单失败');
    }
  }

  function blacklistCompany(company: string) {
    setConfirmDialog({
      title: `拉黑公司「${company}」`,
      description: `确定将「${company}」加入公司黑名单吗？后续岗位发现将自动拦截该公司。`,
      confirmText: '确认拉黑',
      variant: 'destructive',
      onConfirm: async () => {
        setError(null);
        try {
          await post('/api/career/discovery/blacklist', { company });
          const msg = `已将「${company}」加入公司黑名单，后续岗位发现会自动拦截`;
          setNotice(msg);
          toast.success(msg);
          emitSummaryRefresh();
        } catch (err) {
          setError(err instanceof Error ? err.message : '加入黑名单失败');
        }
      },
    });
  }

  if (data === null) {
    return <CardListSkeleton count={4} />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">投递台账</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            记录每个目标岗位的投递状态、使用的定稿版本，以及面试后复盘出的短板与缺口技能。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索公司、岗位或备注…"
            className="w-56 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground"
          />
          {(data?.items.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => setAddFormOpen((v) => !v)}
              className="rounded-lg bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground hover:bg-brand-hover"
            >
              {addFormOpen ? '收起登记表单' : '+ 登记求职进展'}
            </button>
          )}
          <Link
            href="/career/growth"
            className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground hover:bg-accent"
          >
            查看技能成长清单 →
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* 6-Stage Main Funnel */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {FUNNEL_GROUPS.map((group) => {
            const active = stageGroup === group.key;
            const count = groupCounts[group.key];
            return (
              <button
                key={group.key}
                type="button"
                onClick={() => {
                  const next = active && group.key !== 'all' ? 'all' : group.key;
                  setStageGroup(next);
                  setSubStatusFilter('all');
                }}
                className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                  active
                    ? 'border-brand bg-brand text-brand-foreground shadow-xs'
                    : 'border-border bg-card text-card-foreground hover:bg-accent'
                }`}
              >
                <div className="truncate text-xs opacity-85">{group.label}</div>
                <div className="mt-0.5 text-xl font-semibold">{count}</div>
              </button>
            );
          })}
        </div>

        {/* Follow-up Quick Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">跟进视图：</span>
          {(
            [
              ['all', '全部进度'],
              ['scheduled', '已约日程 / 下一步动作'],
              ['stale', '超 5 天未推进待跟进'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFollowupFilter(key)}
              className={`rounded-full border px-2.5 py-0.5 ${
                followupFilter === key
                  ? 'border-brand bg-brand-muted font-medium text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Sub-status Pills when a multi-status stage group is selected */}
        {activeGroupDef.statuses.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">细分状态：</span>
            <button
              type="button"
              onClick={() => setSubStatusFilter('all')}
              className={`rounded-full border px-2.5 py-0.5 ${
                subStatusFilter === 'all'
                  ? 'border-brand bg-brand-muted font-medium text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              本阶段全部
            </button>
            {activeGroupDef.statuses
              .filter((st) => st !== 'applied')
              .map((st) => {
                const meta = STATUS_META.find((m) => m.value === st);
                const count =
                  st === 'platform_resume'
                    ? (data?.funnel.platform_resume ?? 0) + (data?.funnel.applied ?? 0)
                    : (data?.funnel[st] ?? 0);
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setSubStatusFilter(subStatusFilter === st ? 'all' : st)}
                    className={`rounded-full border px-2.5 py-0.5 ${
                      subStatusFilter === st
                        ? 'border-brand bg-brand-muted font-medium text-foreground'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {meta?.label ?? st} ({count})
                  </button>
                );
              })}
          </div>
        )}
      </div>

      {/* Add new application record */}
      {((data?.items.length ?? 0) === 0 || addFormOpen) && (
      <div className="rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="mb-3 text-sm font-medium text-foreground">登记一条求职进展</div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedJobId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedJobId(id);
              setSelectedFinalId('');
              setConfirmFinalAttachment(false);
            }}
            className="min-w-[220px] flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <option value="">选择已有岗位…</option>
            {(data?.jobs ?? []).map((job) => (
              <option key={job.jobId} value={job.jobId}>
                {job.company} · {job.title}
              </option>
            ))}
          </select>

          <select
            value={newStatus}
            onChange={(e) => {
              const next = e.target.value as ApplicationStatus;
              setNewStatus(next);
              if (next === 'attachment_sent') {
                setConfirmFinalAttachment(true);
              }
            }}
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            {STATUS_META.filter((item) => item.value !== 'applied').map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>

          <select
            value={selectedFinalId}
            onChange={(e) => setSelectedFinalId(e.target.value)}
            disabled={!currentJobOption || currentJobOption.finals.length === 0 || (newStatus === 'pending' || newStatus === 'greeted' || newStatus === 'closed')}
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground disabled:bg-muted disabled:text-muted-foreground"
          >
            <option value="">
              {currentJobOption && currentJobOption.finals.length > 0 ? '未关联附件（仅确认已发附件后绑定）' : '暂无定稿版本'}
            </option>
            {(currentJobOption?.finals ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                定稿 v{f.version}
              </option>
            ))}
          </select>

          {selectedFinalId && newStatus !== 'attachment_sent' && (
            <label className="flex items-center gap-1.5 text-xs text-foreground">
              <input
                type="checkbox"
                checked={confirmFinalAttachment}
                onChange={(e) => setConfirmFinalAttachment(e.target.checked)}
              />
              确认实际发送了此附件
            </label>
          )}

          <button
            type="button"
            disabled={busy || !selectedJobId}
            onClick={() => void addApplication()}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
          >
            {busy ? '保存中…' : '加入投递台账'}
          </button>
        </div>
      </div>
      )}

      {/* Application cards */}
      {visibleItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-10 text-center text-sm text-muted-foreground">
          {data?.items.length ? (
            <>
              当前筛选条件下没有投递记录。
              <button
                type="button"
                onClick={() => {
                  setStageGroup('all');
                  setSubStatusFilter('all');
                  setFollowupFilter('all');
                  setSearchQuery('');
                }}
                className="ml-2 font-medium text-foreground underline"
              >
                重置筛选
              </button>
            </>
          ) : (
            '还没有投递记录，可以先在上方选择一个岗位登记投递状态。'
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          {visibleItems.map((item) => (
            <ApplicationCard
              key={item.id}
              item={item}
              onUpdate={updateRow}
              onRemove={async (target) => removeRow(target)}
              onSendSkill={sendSkillToGrowth}
              onBlacklist={async (companyName) => blacklistCompany(companyName)}
            />
          ))}
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(confirmDialog)}
        onOpenChange={(v) => {
          if (!v) setConfirmDialog(null);
        }}
        title={confirmDialog?.title ?? ''}
        description={confirmDialog?.description ?? ''}
        confirmText={confirmDialog?.confirmText ?? '确认'}
        variant={confirmDialog?.variant ?? 'destructive'}
        onConfirm={async () => {
          const action = confirmDialog?.onConfirm;
          setConfirmDialog(null);
          if (action) await action();
        }}
      />
    </div>
  );
}

function ApplicationCard({
  item,
  onUpdate,
  onRemove,
  onSendSkill,
  onBlacklist,
}: {
  item: ApplicationView;
  onUpdate: (id: string, body: Record<string, unknown>, message?: string) => Promise<void>;
  onRemove: (item: ApplicationView) => Promise<void>;
  onSendSkill: (skillName: string, jobId: string) => Promise<void>;
  onBlacklist: (company: string) => Promise<void>;
}) {
  const [notes, setNotes] = useState(item.notes);
  const [weakPointsText, setWeakPointsText] = useState(item.debrief.weakPoints.join('、'));
  const [missingSkillsText, setMissingSkillsText] = useState(item.debrief.missingSkills.join('、'));
  const [reflections, setReflections] = useState(item.debrief.reflections);
  const [nextActionAt, setNextActionAt] = useState(item.debrief.nextActionAt ?? '');
  const [nextActionNote, setNextActionNote] = useState(item.debrief.nextActionNote ?? '');
  const [saving, setSaving] = useState(false);
  const [defenseOpen, setDefenseOpen] = useState(false);
  const [inspectMaterialId, setInspectMaterialId] = useState<string | null>(null);

  const openLinkedMaterialFile = async (mat: { id: string; relPath?: string }) => {
    const openApi = typeof window !== 'undefined' ? window.jade?.openMaterialFile : undefined;
    if (mat.relPath && openApi) {
      const baseDir =
        typeof window !== 'undefined' ? window.localStorage.getItem('career_materials_base_dir') : null;
      const res = await openApi({ relPath: mat.relPath, baseDir, mode: 'open' }).catch(() => null);
      if (res?.ok) return;
    }
    setInspectMaterialId(mat.id);
  };

  const stretchLedger = item.stretchLedger ?? [];
  const enrichCount = stretchLedger.filter((e) => e.depth === 'enrich').length;
  const elevateCount = stretchLedger.filter((e) => e.depth === 'elevate').length;

  const hasExistingDebrief = Boolean(
    item.notes.trim() ||
      item.debrief.weakPoints.length > 0 ||
      item.debrief.missingSkills.length > 0 ||
      item.debrief.reflections.trim() ||
      item.debrief.nextActionAt ||
      item.debrief.nextActionNote?.trim(),
  );
  const shouldAutoExpand = INTERVIEW_STAGE_SET.has(item.status) || hasExistingDebrief;
  const [debriefOpen, setDebriefOpen] = useState(shouldAutoExpand);

  const isDirty =
    notes !== item.notes ||
    weakPointsText !== item.debrief.weakPoints.join('、') ||
    missingSkillsText !== item.debrief.missingSkills.join('、') ||
    reflections !== item.debrief.reflections ||
    nextActionAt !== (item.debrief.nextActionAt ?? '') ||
    nextActionNote !== (item.debrief.nextActionNote ?? '');

  useDirtyForm(`app-card-${item.id}`, isDirty);

  const lastItemIdRef = useRef(item.id);
  useEffect(() => {
    if (lastItemIdRef.current !== item.id || !isDirty) {
      lastItemIdRef.current = item.id;
      setNotes(item.notes);
      setWeakPointsText(item.debrief.weakPoints.join('、'));
      setMissingSkillsText(item.debrief.missingSkills.join('、'));
      setReflections(item.debrief.reflections);
      setNextActionAt(item.debrief.nextActionAt ?? '');
      setNextActionNote(item.debrief.nextActionNote ?? '');
    }
    if (INTERVIEW_STAGE_SET.has(item.status)) {
      setDebriefOpen(true);
    }
  }, [item, isDirty]);

  const statusMeta = STATUS_META.find((s) => s.value === item.status) ?? STATUS_META[0];
  const parsedMissingSkills = missingSkillsText
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  function buildDebriefPayload(): ApplicationDebrief {
    return {
      weakPoints: weakPointsText
        .split(/[,，、;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      missingSkills: parsedMissingSkills,
      reflections: reflections.trim(),
      nextActionAt: nextActionAt.trim() || null,
      nextActionNote: nextActionNote.trim(),
    };
  }

  async function saveDebrief() {
    setSaving(true);
    try {
      await onUpdate(
        item.id,
        { notes, debrief: buildDebriefPayload() },
        `已保存「${item.company}」的跟进备注、日程与复盘`,
      );
    } finally {
      setSaving(false);
    }
  }

  async function updateWithLocalMerge(patchBody: Record<string, unknown>, msg: string) {
    const body = isDirty
      ? { ...patchBody, notes, debrief: buildDebriefPayload() }
      : patchBody;
    await onUpdate(item.id, body, msg);
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const scheduleOverdue = Boolean(nextActionAt && nextActionAt <= todayStr);

  return (
    <div className="rounded-xl border border-border bg-card p-5 text-card-foreground">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">
              {item.company} · {item.title}
            </h2>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusMeta.badge}`}>
              {statusMeta.label}
            </span>
            {item.finalVersion !== null && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                绑定定稿 v{item.finalVersion}
              </span>
            )}
            {nextActionAt && (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  scheduleOverdue
                    ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300'
                    : 'bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                }`}
              >
                {scheduleOverdue ? '待跟进：' : '日程：'}
                {nextActionAt}
                {nextActionNote ? ` · ${nextActionNote}` : ''}
              </span>
            )}
            {isDirty && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                未保存修改
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {item.appliedAt
              ? `投递时间：${new Date(item.appliedAt).toLocaleDateString('zh-CN')}`
              : '尚未发送简历（无投递日期）'}
            {' · '}
            最近更新：{new Date(item.updatedAt).toLocaleString('zh-CN')}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={item.status}
            onChange={(e) => void updateWithLocalMerge({ status: e.target.value }, '已更新投递阶段')}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            {STATUS_META.filter((s) => s.value !== 'applied' || item.status === 'applied').map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>

          {!item.finalId && item.availableFinals.length > 0 && item.status !== 'pending' && item.status !== 'closed' && (
            <select
              value=""
              onChange={(e) => {
                const chosen = e.target.value;
                if (!chosen) return;
                const nextStatus =
                  item.status === 'greeted' || item.status === 'platform_resume' ? 'attachment_sent' : item.status;
                void updateWithLocalMerge(
                  { finalId: chosen, confirmAttachmentSent: true, status: nextStatus },
                  '已确认关联实际发送的附件版本',
                );
              }}
              className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-200"
            >
              <option value="">确认已发定稿附件…</option>
              {item.availableFinals.map((f) => (
                <option key={f.id} value={f.id}>
                  确认已发定稿 v{f.version}
                </option>
              ))}
            </select>
          )}

          {item.jobLink && (
            <a
              href={item.jobLink}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
            >
              打开原岗位
            </a>
          )}
          {item.latestDraftId ? (
            <Link
              href={`/career/jobs/${item.latestDraftId}?returnTo=${encodeURIComponent('/career/applications')}`}
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
            >
              打开岗位工作台
            </Link>
          ) : (
            <Link
              href={`/career/new?jobId=${item.jobId}`}
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
            >
              编辑岗位 / 生成简历
            </Link>
          )}
          {item.finalId && (
            <>
              <button
                type="button"
                onClick={() => void downloadFinal(item.finalId!, 'pdf')}
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
              >
                下载定稿 PDF
              </button>
              <button
                type="button"
                onClick={() => void downloadFinal(item.finalId!, 'png')}
                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
              >
                图片简历
              </button>
            </>
          )}
          {item.status === 'closed' && (
            <button
              type="button"
              onClick={() => void onBlacklist(item.company)}
              className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
            >
              拉黑该公司
            </button>
          )}
          <button
            type="button"
            onClick={() => void onRemove(item)}
            className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            移除
          </button>
        </div>
      </div>

      {stretchLedger.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber-200/80 bg-amber-50/40 p-3 text-xs dark:border-amber-900/60 dark:bg-amber-950/20">
          <button
            type="button"
            onClick={() => setDefenseOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left font-semibold text-amber-950 dark:text-amber-100"
          >
            <span className="flex items-center gap-1.5">
              {defenseOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              <BookOpen className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
              <span>
                面试追问备忘（圆场底牌 · 共 {stretchLedger.length} 处：
                {enrichCount > 0 ? ` 2档补充 ${enrichCount} 处` : ''}
                {elevateCount > 0 ? ` 3档拔高 ${elevateCount} 处` : ''}）
              </span>
            </span>
            <span className="text-[11px] font-normal text-amber-800 dark:text-amber-300">
              {defenseOpen ? '收起面试前 3 分钟速览' : '展开面试前 3 分钟应答速览'}
            </span>
          </button>

          {defenseOpen && (
            <div className="mt-2.5 space-y-2.5 border-t border-amber-200/70 pt-2.5 dark:border-amber-900/50">
              {stretchLedger.map((entry, idx) => (
                <div
                  key={`${entry.factId}-${idx}`}
                  className="space-y-1.5 rounded-md border border-border bg-background p-2.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        entry.depth === 'elevate'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
                      }`}
                    >
                      {REWRITE_DEPTH_PRESETS[entry.depth].label}
                    </span>
                    <span className="font-medium text-foreground">{entry.group}</span>
                  </div>
                  <div className="rounded bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground/80">真实底线原句：</span>
                    {entry.original}
                  </div>
                  <div className="rounded bg-emerald-50/70 px-2 py-1 text-[11px] text-foreground dark:bg-emerald-950/30">
                    <span className="font-medium text-emerald-700 dark:text-emerald-300">投递终稿句：</span>
                    {entry.finalText}
                  </div>
                  {entry.elaboratedPoints && entry.elaboratedPoints.length > 0 && (
                    <div className="text-[11px] text-sky-900 dark:text-sky-200">
                      <span className="font-semibold">补全 / 嫁接点：</span>
                      {entry.elaboratedPoints.join('；')}
                    </div>
                  )}
                  {entry.defenseTip && (
                    <div className="rounded border border-amber-200 bg-amber-50/70 px-2 py-1 text-[11px] text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      <span className="font-semibold">圆场应答口径：</span>
                      {entry.defenseTip}
                    </div>
                  )}
                  {entry.usedMaterials && entry.usedMaterials.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {entry.usedMaterials.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => void openLinkedMaterialFile(m)}
                          className="inline-flex items-center gap-1 rounded border border-border bg-muted/40 px-2 py-0.5 text-[10px] text-foreground hover:bg-accent"
                          title={m.relPath ? `一键打开原文件：${m.relPath}` : '查看素材详情'}
                        >
                          <span>{(MATERIAL_ROLE_BADGE[m.positioning as MaterialPositioning] ?? MATERIAL_ROLE_BADGE.unassigned).shortLabel}</span>
                          <span>{m.title}</span>
                          <ExternalLink className="h-2.5 w-2.5 opacity-60" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <MaterialDetailDrawer
        open={Boolean(inspectMaterialId)}
        materialId={inspectMaterialId}
        onClose={() => setInspectMaterialId(null)}
      />

      {!debriefOpen ? (
        <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2.5">
          <span className="text-xs text-muted-foreground">当前处于投递/沟通早期阶段，备注与复盘区已折叠</span>
          <button
            type="button"
            onClick={() => setDebriefOpen(true)}
            className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
          >
            + 填写跟进备注与复盘
          </button>
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-4 border-t border-border/60 pt-4 md:grid-cols-2">
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">投递渠道 / HR 跟进备注</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="例如：BOSS 直聘内推投递，周三约了一面…"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">下次跟进 / 面试日期</label>
                  <input
                    type="date"
                    value={nextActionAt}
                    onChange={(e) => setNextActionAt(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-foreground">日程事项</label>
                  <input
                    type="text"
                    value={nextActionNote}
                    onChange={(e) => setNextActionNote(e.target.value)}
                    placeholder="例如：约二面 / 催 HR 反馈"
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">
                  面试被问住的点（逗号/顿号分隔）
                </label>
                <input
                  type="text"
                  value={weakPointsText}
                  onChange={(e) => setWeakPointsText(e.target.value)}
                  placeholder="例如：客服满意度归因口径、RAG 召回率评估方式"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">
                  暴露出的缺口技能（保存或填入后可一键送到「技能成长」）
                </label>
                <input
                  type="text"
                  value={missingSkillsText}
                  onChange={(e) => setMissingSkillsText(e.target.value)}
                  placeholder="例如：LangGraph、ROS2、SQL 窗口函数"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
                {parsedMissingSkills.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parsedMissingSkills.map((skill) => (
                      <button
                        key={skill}
                        type="button"
                        onClick={() => void onSendSkill(skill, item.jobId)}
                        className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs text-amber-900 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200"
                        title="点击加入技能成长学习清单"
                      >
                        <span>+ 学 {skill}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-foreground">复盘总结与后续改进</label>
                <textarea
                  rows={2}
                  value={reflections}
                  onChange={(e) => setReflections(e.target.value)}
                  placeholder="记录面试官真正关心什么、哪段经历要补强或调整讲法…"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {!INTERVIEW_STAGE_SET.has(item.status) && !hasExistingDebrief && (
              <button
                type="button"
                onClick={() => setDebriefOpen(false)}
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent"
              >
                收起
              </button>
            )}
            <Link
              href="/career/master"
              className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground hover:bg-accent"
            >
              去母简历补充经历
            </Link>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveDebrief()}
              className="rounded-lg bg-brand px-3.5 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
            >
              {saving ? '保存中…' : '保存备注与复盘'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
