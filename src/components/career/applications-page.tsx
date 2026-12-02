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

const STATUS_META: Array<{ value: ApplicationStatus; label: string; badge: string; showInFunnel?: boolean }> = [
  { value: 'pending', label: '待投递', badge: 'bg-zinc-100 text-zinc-700', showInFunnel: true },
  { value: 'greeted', label: '已打招呼', badge: 'bg-cyan-50 text-cyan-700', showInFunnel: true },
  { value: 'platform_resume', label: '已发平台简历', badge: 'bg-sky-50 text-sky-700', showInFunnel: true },
  { value: 'attachment_sent', label: '已发附件', badge: 'bg-blue-50 text-blue-800', showInFunnel: true },
  { value: 'applied', label: '已投递（历史）', badge: 'bg-sky-50 text-sky-700', showInFunnel: false },
  { value: 'screening', label: '筛选 / 测评', badge: 'bg-indigo-50 text-indigo-700', showInFunnel: true },
  { value: 'interview_1', label: '一面', badge: 'bg-amber-50 text-amber-800', showInFunnel: true },
  { value: 'interview_2', label: '二面 / 复试', badge: 'bg-orange-50 text-orange-800', showInFunnel: true },
  { value: 'hr', label: 'HR 面', badge: 'bg-purple-50 text-purple-800', showInFunnel: true },
  { value: 'offer', label: '已获 Offer', badge: 'bg-emerald-50 text-emerald-700', showInFunnel: true },
  { value: 'closed', label: '已结束', badge: 'bg-rose-50 text-rose-700', showInFunnel: true },
];

export function ApplicationsPage() {
  const [data, setData] = useState<ApplicationsResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<ApplicationStatus | 'all'>('all');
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

  const visibleItems = useMemo(() => {
    const items = data?.items ?? [];
    if (statusFilter === 'all') return items;
    if (statusFilter === 'platform_resume') {
      return items.filter((item) => item.status === 'platform_resume' || item.status === 'applied');
    }
    return items.filter((item) => item.status === statusFilter);
  }, [data?.items, statusFilter]);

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

  async function removeRow(id: string) {
    setError(null);
    try {
      await del(`/api/career/applications/${id}`);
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
    setError(null);
    try {
      await post('/api/career/discovery/blacklist', { company });
      setNotice(`已将「${company}」加入公司黑名单，后续岗位发现会自动拦截`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入黑名单失败');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900">投递台账</h1>
          <p className="mt-1 text-sm text-zinc-500">
            记录每个目标岗位的投递状态、使用的定稿版本，以及面试后复盘出的短板与缺口技能。
          </p>
        </div>
        <Link
          href="/career/growth"
          className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50"
        >
          查看技能成长清单 →
        </Link>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Funnel cards */}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-11">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`rounded-xl border px-3 py-2.5 text-left transition ${
            statusFilter === 'all' ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white hover:bg-zinc-50'
          }`}
        >
          <div className="text-[11px] opacity-75">全部</div>
          <div className="mt-0.5 text-lg font-semibold">{data?.funnel.total ?? 0}</div>
        </button>
        {STATUS_META.filter((item) => item.showInFunnel !== false).map((item) => {
          const active = statusFilter === item.value;
          const count =
            item.value === 'platform_resume'
              ? (data?.funnel.platform_resume ?? 0) + (data?.funnel.applied ?? 0)
              : (data?.funnel[item.value] ?? 0);
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => setStatusFilter(active ? 'all' : item.value)}
              className={`rounded-xl border px-3 py-2.5 text-left transition ${
                active ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white hover:bg-zinc-50'
              }`}
            >
              <div className="truncate text-[11px] opacity-75">{item.label}</div>
              <div className="mt-0.5 text-lg font-semibold">{count}</div>
            </button>
          );
        })}
      </div>

      {/* Add new application record */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4">
        <div className="mb-3 text-sm font-medium text-zinc-900">登记一条求职进展</div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedJobId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedJobId(id);
              setSelectedFinalId('');
              setConfirmFinalAttachment(false);
            }}
            className="min-w-[220px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900"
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
            className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900"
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
            className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 disabled:bg-zinc-50 disabled:text-zinc-400"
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
            <label className="flex items-center gap-1.5 text-xs text-zinc-700">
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
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {busy ? '保存中…' : '加入投递台账'}
          </button>
        </div>
      </div>

      {/* Application cards */}
      {visibleItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500">
          {data?.items.length ? '当前筛选状态下没有投递记录。' : '还没有投递记录，可以先在上方选择一个岗位登记投递状态。'}
        </div>
      ) : (
        <div className="space-y-4">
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
  onRemove: (id: string) => Promise<void>;
  onSendSkill: (skillName: string, jobId: string) => Promise<void>;
  onBlacklist: (company: string) => Promise<void>;
}) {
  const [notes, setNotes] = useState(item.notes);
  const [weakPointsText, setWeakPointsText] = useState(item.debrief.weakPoints.join('、'));
  const [missingSkillsText, setMissingSkillsText] = useState(item.debrief.missingSkills.join('、'));
  const [reflections, setReflections] = useState(item.debrief.reflections);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setNotes(item.notes);
    setWeakPointsText(item.debrief.weakPoints.join('、'));
    setMissingSkillsText(item.debrief.missingSkills.join('、'));
    setReflections(item.debrief.reflections);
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
    <div className="rounded-xl border border-zinc-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-zinc-900">
              {item.company} · {item.title}
            </h2>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusMeta.badge}`}>
              {statusMeta.label}
            </span>
            {item.finalVersion !== null && (
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                绑定定稿 v{item.finalVersion}
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-zinc-500">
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
            className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800"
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
              className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs text-blue-800"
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
              className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
            >
              打开原岗位
            </a>
          )}
          {item.latestDraftId ? (
            <Link
              href={`/career/jobs/${item.latestDraftId}`}
              className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
            >
              打开岗位工作台
            </Link>
          ) : (
            <Link
              href={`/career/new?jobId=${item.jobId}`}
              className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
            >
              编辑岗位 / 生成简历
            </Link>
          )}
          {item.finalId && (
            <>
              <button
                type="button"
                onClick={() => void downloadFinal(item.finalId!, 'pdf')}
                className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
              >
                下载定稿 PDF
              </button>
              <button
                type="button"
                onClick={() => void downloadFinal(item.finalId!, 'png')}
                className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
              >
                图片简历
              </button>
            </>
          )}
          {item.status === 'closed' && (
            <button
              type="button"
              onClick={() => void onBlacklist(item.company)}
              className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 hover:bg-amber-100"
            >
              拉黑该公司
            </button>
          )}
          <button
            type="button"
            onClick={() => void onRemove(item.id)}
            className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50"
          >
            移除
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">投递渠道 / HR 跟进备注</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例如：BOSS 直聘内推投递，周三约了一面…"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">
              面试被问住的点（逗号/顿号分隔）
            </label>
            <input
              type="text"
              value={weakPointsText}
              onChange={(e) => setWeakPointsText(e.target.value)}
              placeholder="例如：客服满意度归因口径、RAG 召回率评估方式"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-800"
            />
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">
              暴露出的缺口技能（保存或填入后可一键送到「技能成长」）
            </label>
            <input
              type="text"
              value={missingSkillsText}
              onChange={(e) => setMissingSkillsText(e.target.value)}
              placeholder="例如：LangGraph、ROS2、SQL 窗口函数"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-800"
            />
            {parsedMissingSkills.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {parsedMissingSkills.map((skill) => (
                  <button
                    key={skill}
                    type="button"
                    onClick={() => void onSendSkill(skill, item.jobId)}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs text-amber-900 hover:bg-amber-100"
                    title="点击加入技能成长学习清单"
                  >
                    <span>+ 学 {skill}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">复盘总结与后续改进</label>
            <textarea
              rows={2}
              value={reflections}
              onChange={(e) => setReflections(e.target.value)}
              placeholder="记录面试官真正关心什么、哪段经历要补强或调整讲法…"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-800"
            />
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Link
          href="/career/master"
          className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50"
        >
          去母简历补充经历
        </Link>
        <button
          type="button"
          disabled={saving}
          onClick={() => void saveDebrief()}
          className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
        >
          {saving ? '保存中…' : '保存备注与复盘'}
        </button>
      </div>
    </div>
  );
}
