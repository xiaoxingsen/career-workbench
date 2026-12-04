'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from '@/i18n/routing';
import { del, downloadFinal, patch, post, request } from '@/lib/career/client';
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
  const [searchQuery, setSearchQuery] = useState('');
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
    return items.filter((item) => {
      if (needle && !`${item.company} ${item.title} ${item.notes}`.toLowerCase().includes(needle)) {
        return false;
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
  }, [data?.items, searchQuery, subStatusFilter, stageGroup, activeGroupDef]);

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
      if (message) setNotice(message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新投递状态失败');
    }
  }

  async function removeRow(item: ApplicationView) {
    if (!window.confirm(`确定移除「${item.company} · ${item.title}」的投递记录吗？`)) {
      return;
    }
    setError(null);
    try {
      await del(`/api/career/applications/${item.id}`);
      setNotice('已删除该条投递记录');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    }
  }

  async function sendSkillToGrowth(skillName: string, jobId: string) {
    setError(null);
    try {
      await post('/api/career/growth', {
        skillName,
        sourceType: 'interview',
        targetJobIds: [jobId],
      });
      setNotice(`已将「${skillName}」加入「技能成长」学习清单`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入学习清单失败');
    }
  }

  async function blacklistCompany(company: string) {
    if (!window.confirm(`确定将「${company}」加入公司黑名单吗？后续岗位发现将自动拦截该公司。`)) {
      return;
    }
    setError(null);
    try {
      await post('/api/career/discovery/blacklist', { company });
      setNotice(`已将「${company}」加入公司黑名单，后续岗位发现会自动拦截`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入黑名单失败');
    }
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
              onRemove={removeRow}
              onSendSkill={sendSkillToGrowth}
              onBlacklist={blacklistCompany}
            />
          ))}
        </div>
      )}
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
  const [saving, setSaving] = useState(false);

  const hasExistingDebrief = Boolean(
    item.notes.trim() ||
      item.debrief.weakPoints.length > 0 ||
      item.debrief.missingSkills.length > 0 ||
      item.debrief.reflections.trim(),
  );
  const shouldAutoExpand = INTERVIEW_STAGE_SET.has(item.status) || hasExistingDebrief;
  const [debriefOpen, setDebriefOpen] = useState(shouldAutoExpand);

  useEffect(() => {
    setNotes(item.notes);
    setWeakPointsText(item.debrief.weakPoints.join('、'));
    setMissingSkillsText(item.debrief.missingSkills.join('、'));
    setReflections(item.debrief.reflections);
    if (INTERVIEW_STAGE_SET.has(item.status)) {
      setDebriefOpen(true);
    }
  }, [item]);

  const statusMeta = STATUS_META.find((s) => s.value === item.status) ?? STATUS_META[0];
  const parsedMissingSkills = missingSkillsText
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  async function saveDebrief() {
    setSaving(true);
    try {
      const debrief: ApplicationDebrief = {
        weakPoints: weakPointsText
          .split(/[,，、;\n]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        missingSkills: parsedMissingSkills,
        reflections: reflections.trim(),
      };
      await onUpdate(item.id, { notes, debrief }, `已保存「${item.company}」的跟进备注与复盘`);
    } finally {
      setSaving(false);
    }
  }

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
            onChange={(e) => void onUpdate(item.id, { status: e.target.value }, '已更新投递阶段')}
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
                void onUpdate(
                  item.id,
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
