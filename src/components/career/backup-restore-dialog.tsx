'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { downloadMasterBackup, post, request } from '@/lib/career/client';
import type { BundleCounts } from '@/lib/career/transfer';
import { ConfirmActionDialog } from './confirm-action-dialog';
import { emitSummaryRefresh } from './use-dirty-guard';

interface BackupRestoreDialogProps {
  open: boolean;
  onClose: () => void;
  hasMaster?: boolean;
  onRestored?: () => void | Promise<void>;
}

export function BackupRestoreDialog({
  open,
  onClose,
  hasMaster,
  onRestored,
}: BackupRestoreDialogProps) {
  const [counts, setCounts] = useState<BundleCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingRestore, setPendingRestore] = useState<{
    fileName: string;
    payload: Record<string, unknown>;
    isBundle: boolean;
    counts: Partial<BundleCounts>;
  } | null>(null);
  const [confirmReplace, setConfirmReplace] = useState<{
    scope: 'master' | 'all';
    message: string;
  } | null>(null);
  const restoreInput = useRef<HTMLInputElement>(null);

  const loadCounts = useCallback(async () => {
    try {
      const summary = await request<BundleCounts>('/api/career/master/export?summary=1');
      setCounts(summary);
    } catch {
      // ignore non-fatal count load errors
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError('');
    void loadCounts();
  }, [open, loadCounts]);

  if (!open) return null;

  const canBackupMaster = hasMaster ?? Boolean((counts?.facts ?? 0) > 0 || (counts?.revisions ?? 0) > 0);

  const exportBackup = async (scope: 'bundle' | 'master' = 'bundle') => {
    setBusy(true);
    setError('');
    try {
      const { fileName, summary } = await downloadMasterBackup(scope);
      const countNote =
        scope === 'bundle' && summary
          ? `（母简历 ${Number(summary.revisions ?? 0)} 次修订 / ${Number(summary.facts ?? 0)} 段、岗位 ${Number(summary.jobs ?? 0)}、发现 ${Number(summary.discoveredJobs ?? 0)}、台账 ${Number(summary.applications ?? 0)}、素材 ${Number(summary.referenceMaterials ?? 0)}）`
          : '';
      toast.success(`已导出 ${fileName}${countNote}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  const inspectBackupFile = async (file: File) => {
    setError('');
    try {
      const payload = JSON.parse(await file.text()) as Record<string, unknown>;
      const isBundle = payload?.format === 'career-workbench/bundle';
      const rawRevisions = Array.isArray(payload.revisions) ? payload.revisions : [];
      const latestRev = rawRevisions[rawRevisions.length - 1] as { facts?: unknown[] } | undefined;
      const rawJobs = Array.isArray(payload.jobs) ? payload.jobs : [];
      const rawDrafts = Array.isArray(payload.drafts) ? payload.drafts : [];
      const rawFinals = Array.isArray(payload.finals) ? payload.finals : [];
      const rawApps = Array.isArray(payload.applications) ? payload.applications : [];
      const rawGrowth = Array.isArray(payload.skillsGrowth) ? payload.skillsGrowth : [];
      const rawDiscovered = Array.isArray(payload.discoveredJobs)
        ? (payload.discoveredJobs as Array<Record<string, unknown>>)
        : [];
      const rawQueue = Array.isArray(payload.deliveryQueue) ? payload.deliveryQueue : [];
      const rawDirs = Array.isArray(payload.targetDirections)
        ? (payload.targetDirections as Array<Record<string, unknown>>)
        : [];
      const rawMaterials = Array.isArray(payload.referenceMaterials) ? payload.referenceMaterials : [];
      setPendingRestore({
        fileName: file.name,
        payload,
        isBundle,
        counts: {
          revisions: rawRevisions.length,
          facts: Array.isArray(latestRev?.facts) ? latestRev.facts.length : 0,
          jobs: rawJobs.length,
          drafts: rawDrafts.length,
          finals: rawFinals.length,
          applications: rawApps.length,
          skillsGrowth: rawGrowth.length,
          discoveredJobs: rawDiscovered.length,
          shortlistedJobs: rawDiscovered.filter((d) => d.status === 'shortlisted').length,
          deliveryQueue: rawQueue.length,
          targetDirections: rawDirs.length,
          customDirections: rawDirs.filter((d) => !d.builtin).length,
          referenceMaterials: rawMaterials.length,
          hasDiscoverySettings: Boolean(payload.discoverySettings),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '读取备份文件失败，请确认是有效的 JSON 备份';
      setError(msg);
      toast.error(msg);
    } finally {
      if (restoreInput.current) restoreInput.current.value = '';
    }
  };

  const runRestoreRequest = async (scope: 'master' | 'all', replace: boolean) => {
    if (!pendingRestore) return;
    setBusy(true);
    setError('');
    try {
      const result = await post<{ message: string }>('/api/career/master/restore', {
        exchange: pendingRestore.payload,
        replace,
        scope,
      });
      toast.success(result.message);
      setPendingRestore(null);
      setConfirmReplace(null);
      emitSummaryRefresh();
      await loadCounts();
      await onRestored?.();
      onClose();
    } catch (err) {
      const typed = err as Error & { status?: number };
      if (!replace && typed.status === 409) {
        const label = scope === 'all' ? '全部工作台数据' : '现有母简历';
        setConfirmReplace({
          scope,
          message: `${typed.message}\n\n恢复会用备份替换${label}，且无法撤销。确定继续吗？`,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : '恢复失败，现有数据没有改动';
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]">
        <div className="w-full max-w-2xl space-y-4 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-foreground">工作台全量备份与恢复</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                全量备份覆盖母简历、职业画像与评分视角、提示词库、目标岗位、草稿、定稿、投递台账、发现岗位与收藏、投递队列、参考素材、求职方向与技能成长，不含模型密钥。
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setPendingRestore(null);
                onClose();
              }}
              className="rounded-lg border border-border bg-background px-3 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              关闭
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          )}

          {counts && (
            <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3">
              <div className="text-xs font-medium text-foreground">当前本机各类数据统计</div>
              <div className="grid grid-cols-2 gap-1.5 text-xs text-muted-foreground sm:grid-cols-3">
                <div>母简历修订：{counts.revisions}（{counts.facts} 段）</div>
                <div>目标岗位：{counts.jobs}</div>
                <div>岗位草稿：{counts.drafts}</div>
                <div>已定稿件：{counts.finals}</div>
                <div>投递台账：{counts.applications}</div>
                <div>发现岗位：{counts.discoveredJobs}（收藏 {counts.shortlistedJobs}）</div>
                <div>投递队列：{counts.deliveryQueue}</div>
                <div>参考素材：{counts.referenceMaterials}</div>
                <div>求职方向：{counts.targetDirections}（自定义 {counts.customDirections}）</div>
                <div>技能成长：{counts.skillsGrowth}</div>
                <div>搜岗规则：{counts.hasDiscoverySettings ? '已配置' : '默认'}</div>
              </div>
              <div className="flex flex-wrap gap-2 pt-2">
                <Button size="sm" disabled={busy} onClick={() => void exportBackup('bundle')}>
                  导出全量备份（含全部求职数据）
                </Button>
                <Button variant="outline" size="sm" disabled={busy || !canBackupMaster} onClick={() => void exportBackup('master')}>
                  仅备份母简历
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => restoreInput.current?.click()}>
                  选择备份文件恢复…
                </Button>
                <input
                  ref={restoreInput}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void inspectBackupFile(file);
                  }}
                />
              </div>
            </div>
          )}

          {pendingRestore && (
            <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/50 p-3 dark:border-sky-900 dark:bg-sky-950/30">
              <div className="text-xs font-semibold text-sky-900 dark:text-sky-200">
                待恢复备份文件：{pendingRestore.fileName}（{pendingRestore.isBundle ? '全量备份' : '母简历备份'}）
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-xs text-zinc-700 sm:grid-cols-3 dark:text-zinc-300">
                <div>母简历修订：{pendingRestore.counts.revisions ?? 0}（{pendingRestore.counts.facts ?? 0} 段）</div>
                {pendingRestore.isBundle && (
                  <>
                    <div>目标岗位：{pendingRestore.counts.jobs ?? 0}</div>
                    <div>岗位草稿：{pendingRestore.counts.drafts ?? 0}</div>
                    <div>已定稿件：{pendingRestore.counts.finals ?? 0}</div>
                    <div>投递台账：{pendingRestore.counts.applications ?? 0}</div>
                    <div>
                      发现岗位：{pendingRestore.counts.discoveredJobs ?? 0}（收藏 {pendingRestore.counts.shortlistedJobs ?? 0}）
                    </div>
                    <div>投递队列：{pendingRestore.counts.deliveryQueue ?? 0}</div>
                    <div>参考素材：{pendingRestore.counts.referenceMaterials ?? 0}</div>
                    <div>
                      求职方向：{pendingRestore.counts.targetDirections ?? 0}（自定义 {pendingRestore.counts.customDirections ?? 0}）
                    </div>
                    <div>技能成长：{pendingRestore.counts.skillsGrowth ?? 0}</div>
                    <div>搜岗规则：{pendingRestore.counts.hasDiscoverySettings ? '含配置' : '无'}</div>
                  </>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {pendingRestore.isBundle && (
                  <Button size="sm" disabled={busy} onClick={() => void runRestoreRequest('all', false)}>
                    确认恢复全部工作台数据
                  </Button>
                )}
                <Button
                  variant={pendingRestore.isBundle ? 'outline' : 'default'}
                  size="sm"
                  disabled={busy}
                  onClick={() => void runRestoreRequest('master', false)}
                >
                  仅恢复母简历历史
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPendingRestore(null)}>
                  取消选择
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmActionDialog
        open={Boolean(confirmReplace)}
        onOpenChange={(v) => {
          if (!v) setConfirmReplace(null);
        }}
        title="覆盖现有数据确认"
        description={confirmReplace?.message ?? ''}
        confirmText="确认覆盖并恢复"
        variant="destructive"
        busy={busy}
        onConfirm={async () => {
          if (!confirmReplace) return;
          await runRestoreRequest(confirmReplace.scope, true);
        }}
      />
    </>
  );
}
