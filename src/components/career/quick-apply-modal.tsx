'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Link } from '@/i18n/routing';
import { patch, post, request } from '@/lib/career/client';
import type { ApplicationStatus, ApplicationView } from '@/lib/career/applications';
import { emitSummaryRefresh } from './use-dirty-guard';

interface QuickApplyModalProps {
  open: boolean;
  onClose: () => void;
  jobId: string;
  company: string;
  title: string;
  finals: Array<{ id: string; version: number }>;
  defaultFinalId?: string | null;
  onSaved?: (app: ApplicationView) => void;
}

const QUICK_STATUSES: Array<{ value: ApplicationStatus; label: string }> = [
  { value: 'greeted', label: '已打招呼' },
  { value: 'platform_resume', label: '已发平台简历' },
  { value: 'attachment_sent', label: '已发定稿附件' },
  { value: 'screening', label: '筛选 / 测评' },
  { value: 'interview_1', label: '一面' },
];

export function QuickApplyModal({
  open,
  onClose,
  jobId,
  company,
  title,
  finals,
  defaultFinalId = null,
  onSaved,
}: QuickApplyModalProps) {
  const [existingApp, setExistingApp] = useState<ApplicationView | null>(null);
  const [status, setStatus] = useState<ApplicationStatus>('attachment_sent');
  const [finalId, setFinalId] = useState<string>('');
  const [confirmAttachmentSent, setConfirmAttachmentSent] = useState(false);
  const [nextActionAt, setNextActionAt] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !jobId) return;
    setError(null);
    setLoading(true);
    const hasFinals = finals.length > 0;
    const pickedDefault = defaultFinalId || finals[0]?.id || '';
    setStatus(hasFinals && defaultFinalId ? 'attachment_sent' : 'platform_resume');
    setFinalId(pickedDefault);
    setConfirmAttachmentSent(Boolean(hasFinals && defaultFinalId));
    setNextActionAt('');
    setNotes('');

    request<{ items: ApplicationView[] }>('/api/career/applications')
      .then((res) => {
        const hit = (res.items ?? []).find((item) => item.jobId === jobId) ?? null;
        setExistingApp(hit);
        if (hit) {
          setStatus(hit.status);
          setFinalId(hit.finalId || pickedDefault);
          setConfirmAttachmentSent(Boolean(hit.finalId) || Boolean(defaultFinalId));
          setNextActionAt(hit.debrief?.nextActionAt ?? '');
          setNotes(hit.notes ?? '');
        }
      })
      .catch(() => setExistingApp(null))
      .finally(() => setLoading(false));
  }, [open, jobId, defaultFinalId, finals]);

  if (!open) return null;

  async function handleSave() {
    if (finalId && status !== 'attachment_sent' && !confirmAttachmentSent) {
      setError('绑定定稿附件时，请先确认是否已实际发送该附件（或将附件选择设为不绑定）');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const canAttach = Boolean(finalId) && (status === 'attachment_sent' || confirmAttachmentSent);
      const debriefPayload = nextActionAt ? { nextActionAt } : undefined;
      const saved = existingApp
        ? await patch<ApplicationView>(`/api/career/applications/${existingApp.id}`, {
            status,
            finalId: canAttach ? finalId : null,
            confirmAttachmentSent: canAttach,
            notes,
            ...(debriefPayload ? { debrief: debriefPayload } : {}),
          })
        : await post<ApplicationView>('/api/career/applications', {
            jobId,
            status,
            finalId: canAttach ? finalId : null,
            confirmAttachmentSent: canAttach,
            notes,
            ...(debriefPayload ? { debrief: debriefPayload } : {}),
          });

      emitSummaryRefresh();
      toast.success(`已同步「${company} · ${title}」至投递台账`);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登记投递台账失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-foreground">
              {existingApp ? '更新投递台账记录' : '记入投递台账'}
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {company} · {title}（仅在人工确认后绑定定稿附件，并自动同步发现池状态）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            关闭
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-6 text-center text-xs text-muted-foreground">正在读取该岗位台账状态…</div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-foreground">当前投递阶段</label>
                <select
                  value={status}
                  onChange={(e) => {
                    const next = e.target.value as ApplicationStatus;
                    setStatus(next);
                    if (next === 'attachment_sent') setConfirmAttachmentSent(true);
                  }}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                >
                  {QUICK_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-foreground">关联定稿版本</label>
                <select
                  value={finalId}
                  onChange={(e) => setFinalId(e.target.value)}
                  disabled={finals.length === 0 || status === 'greeted'}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground disabled:opacity-50"
                >
                  <option value="">不绑定定稿附件</option>
                  {finals.map((f) => (
                    <option key={f.id} value={f.id}>
                      定稿 v{f.version}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {finalId && status !== 'greeted' && (
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
                <input
                  type="checkbox"
                  checked={status === 'attachment_sent' || confirmAttachmentSent}
                  disabled={status === 'attachment_sent'}
                  onChange={(e) => setConfirmAttachmentSent(e.target.checked)}
                />
                <span>我确认本次已实际向该岗位发送了此定稿附件</span>
              </label>
            )}

            <div>
              <label className="mb-1 block font-medium text-foreground">下次跟进 / 面试日期（可选）</label>
              <input
                type="date"
                value={nextActionAt}
                onChange={(e) => setNextActionAt(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-foreground">投递渠道 / 沟通备注</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="例如：BOSS 直聘已发 PDF 附件，约周四复聊…"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between pt-1">
          <Link
            href="/career/applications"
            className="text-xs text-muted-foreground underline hover:text-foreground"
          >
            打开完整投递台账 →
          </Link>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border bg-background px-3.5 py-2 text-xs text-foreground hover:bg-accent"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => void handleSave()}
              className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-50"
            >
              {busy ? '保存中…' : existingApp ? '更新记录' : '确认记入台账'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
