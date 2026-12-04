'use client';

import { useRef, useState } from 'react';
import { del, patch, post } from '@/lib/career/client';
import {
  DEFAULT_COOLDOWN_MS,
  DELIVERY_MODE_META,
  DELIVERY_STATUS_META,
  type DeliveryMode,
  type DeliveryPreflightResult,
  type DeliveryQueueResponse,
  type DeliveryTaskStatus,
  type DeliveryTaskView,
} from '@/lib/career/delivery-types';

interface DeliveryQueuePanelProps {
  queue: DeliveryQueueResponse | null;
  hasDesktopDiscovery: boolean;
  onRefreshAll: () => Promise<void>;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function DeliveryQueuePanel({
  queue,
  hasDesktopDiscovery,
  onRefreshAll,
  onNotice,
  onError,
}: DeliveryQueuePanelProps) {
  const [mode, setMode] = useState<DeliveryMode>('dry_run');
  const [autoConfirmed, setAutoConfirmed] = useState(false);
  const [pauseAfterFirst, setPauseAfterFirst] = useState(true);
  const [runningBatch, setRunningBatch] = useState(false);
  const [batchStatus, setBatchStatus] = useState<string | null>(null);
  const [editingGreetings, setEditingGreetings] = useState<Record<string, string>>({});
  const stopRef = useRef(false);

  const items = queue?.items ?? [];
  const quotas = Object.values(queue?.quotas ?? {}).filter(
    (q) => q.platform === 'boss' || q.platform === 'liepin' || q.sentToday > 0,
  );

  function getGreetingValue(task: DeliveryTaskView): string {
    return editingGreetings[task.id] ?? task.greeting;
  }

  async function saveGreeting(task: DeliveryTaskView) {
    const val = getGreetingValue(task);
    try {
      await patch(`/api/career/delivery/${task.id}`, { greeting: val });
      onNotice(`已保存「${task.company}」的队列招呼语`);
      await onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存招呼语失败');
    }
  }

  async function runSingleTask(task: DeliveryTaskView, overrideMode: DeliveryMode): Promise<'continue' | 'stop_queue' | 'paused_first'> {
    if (!hasDesktopDiscovery || !window.jade?.discovery?.executeDelivery) {
      onError('自动化执行仅在桌面客户端中可用；网页模式下可使用下方「人工确认已投递」同步台账。');
      return 'stop_queue';
    }

    const latestGreeting = getGreetingValue(task);
    if (latestGreeting !== task.greeting) {
      await patch(`/api/career/delivery/${task.id}`, { greeting: latestGreeting });
    }

    setBatchStatus(`正在预检：${task.company} · ${task.title}`);
    const preflight = await post<DeliveryPreflightResult>(
      `/api/career/delivery/${task.id}/preflight`,
      { mode: overrideMode },
    );

    if (!preflight.allowed) {
      const failStatus: DeliveryTaskStatus =
        preflight.faultCode === 'daily_limit' ? 'paused_challenge' : 'skipped';
      await post(`/api/career/delivery/${task.id}/outcome`, {
        status: failStatus,
        mode: overrideMode,
        faultCode: preflight.faultCode,
        resultMessage: preflight.reason ?? '预检未通过',
      });
      await onRefreshAll();
      if (preflight.faultCode === 'daily_limit') {
        onError(preflight.reason ?? '今日投递已达上限');
        return 'stop_queue';
      }
      return 'continue';
    }

    setBatchStatus(`正在处理（${DELIVERY_MODE_META[overrideMode].label}）：${task.company} · ${task.title}`);
    const execRes = await window.jade.discovery.executeDelivery({
      platform: preflight.task.platform,
      url: preflight.task.url,
      mode: overrideMode,
      greeting: preflight.task.greeting,
      greetingPolicy: preflight.platformPolicy.greetingPolicy,
      repeatChat: preflight.platformPolicy.repeatChat,
    });

    await post(`/api/career/delivery/${task.id}/outcome`, {
      status: execRes.outcome as DeliveryTaskStatus,
      mode: overrideMode,
      deliveryAction: execRes.deliveryAction,
      faultCode: execRes.faultCode,
      resultMessage: execRes.message,
    });
    await onRefreshAll();

    if (execRes.faultScope === 'queue') {
      onError(execRes.message);
      return 'stop_queue';
    }
    if (overrideMode === 'auto' && execRes.outcome === 'sent' && pauseAfterFirst) {
      onNotice(`首条实投已成功（${task.company} · ${task.title}），已按安全规则自动暂停，请核验后再继续其余岗位。`);
      return 'paused_first';
    }
    return 'continue';
  }

  async function startBatch() {
    if (mode === 'auto' && !autoConfirmed) {
      onError('受控实投模式前，请先勾选下方的发送风险确认框。');
      return;
    }
    const runnable = items.filter((t) => {
      if (t.status === 'queued' || t.status === 'paused_challenge') return true;
      if (mode !== 'dry_run' && t.status === 'dry_run_ok') return true;
      return false;
    });
    if (runnable.length === 0) {
      onError('队列中没有可执行任务（已演练通过的任务可切换至半自动或实投模式继续）。');
      return;
    }

    stopRef.current = false;
    setRunningBatch(true);
    try {
      for (let i = 0; i < runnable.length; i++) {
        if (stopRef.current) {
          setBatchStatus('已手动停止队列');
          break;
        }
        const task = runnable[i];
        const verdict = await runSingleTask(task, mode);
        if (verdict !== 'continue') break;

        if (i < runnable.length - 1 && !stopRef.current) {
          const waitMs =
            mode === 'dry_run'
              ? 1800
              : DEFAULT_COOLDOWN_MS.min +
                Math.floor(Math.random() * (DEFAULT_COOLDOWN_MS.max - DEFAULT_COOLDOWN_MS.min));
          const totalSec = Math.ceil(waitMs / 1000);
          for (let sec = totalSec; sec > 0; sec--) {
            if (stopRef.current) break;
            setBatchStatus(`安全冷却中：${sec} 秒后继续下一条…`);
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }
      if (!stopRef.current) {
        setBatchStatus('本轮队列处理完成');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '执行队列异常');
    } finally {
      setRunningBatch(false);
    }
  }

  function stopBatch() {
    stopRef.current = true;
    void window.jade?.discovery?.abortSearch();
    setBatchStatus('正在停止队列…');
  }

  async function confirmManualSent(task: DeliveryTaskView, deliveryAction: 'greeted' | 'platform_resume') {
    try {
      await post(`/api/career/delivery/${task.id}/outcome`, {
        status: 'sent',
        mode: task.mode,
        deliveryAction,
        resultMessage:
          deliveryAction === 'greeted'
            ? '人工在浏览窗确认已打招呼，同步记入投递台账（未记为已发简历）'
            : '人工在浏览窗确认已发送平台简历，同步记入投递台账（未自动关联定稿附件）',
      });
      onNotice(
        deliveryAction === 'greeted'
          ? `已确认「${task.company} · ${task.title}」为已打招呼`
          : `已确认「${task.company} · ${task.title}」为已发平台简历`,
      );
      await onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : '确认投递失败');
    }
  }

  async function removeTask(id: string) {
    await del(`/api/career/delivery/${id}`);
    await onRefreshAll();
  }

  async function clearFinished() {
    const res = await del<{ removed: number }>('/api/career/delivery');
    onNotice(`已清理 ${res.removed} 条已结束的任务`);
    await onRefreshAll();
  }

  return (
    <div className="space-y-4 rounded-2xl border border-indigo-200 bg-card p-5 text-card-foreground shadow-sm dark:border-indigo-900">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">受控投递队列</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            先演练校验按钮与防重状态，再选半自动预填或限速实投；遇验证立即停下交人工，已投递记录自动写入「投递台账」。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {quotas.map((q) => (
            <span
              key={q.platform}
              className="rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground"
            >
              {q.platformName} 今日：{q.sentToday}/{q.dailyLimit}
            </span>
          ))}
          <button
            type="button"
            onClick={() => void clearFinished()}
            className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            清理已完成
          </button>
        </div>
      </div>

      {/* Mode & Safety Controls */}
      <div className="space-y-2.5 rounded-xl border border-border bg-muted/40 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {(['dry_run', 'semi_auto', 'auto'] as DeliveryMode[]).map((m) => (
            <button
              key={m}
              type="button"
              disabled={runningBatch}
              onClick={() => setMode(m)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === m
                  ? 'bg-brand text-brand-foreground'
                  : 'border border-border bg-background text-foreground hover:bg-accent'
              }`}
            >
              {DELIVERY_MODE_META[m].label}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-2">
            {runningBatch ? (
              <button
                type="button"
                onClick={stopBatch}
                className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
              >
                停止队列
              </button>
            ) : (
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() => void startBatch()}
                className="rounded-lg bg-indigo-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-800 disabled:opacity-40"
              >
                按当前模式执行队列
              </button>
            )}
          </div>
        </div>

        <div className="text-xs text-muted-foreground">{DELIVERY_MODE_META[mode].desc}</div>

        {mode === 'auto' && (
          <div className="flex flex-wrap items-center gap-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
            <label className="flex cursor-pointer items-center gap-1.5 font-medium">
              <input
                type="checkbox"
                checked={autoConfirmed}
                onChange={(e) => setAutoConfirmed(e.target.checked)}
              />
              我已确认队列内岗位与招呼语内容，知晓实投发出后不可撤回
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={pauseAfterFirst}
                onChange={(e) => setPauseAfterFirst(e.target.checked)}
              />
              首条实投成功后自动暂停验收（推荐）
            </label>
          </div>
        )}

        {batchStatus && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs text-sky-800 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200">
            {batchStatus}
          </div>
        )}
      </div>

      {/* Queue Rows */}
      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
          队列为空。你可以在下方发现列表多选后点击「入投递队列」，或在岗位详情中点「加入投递队列」。
        </div>
      ) : (
        <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
          {items.map((task) => {
            const st = DELIVERY_STATUS_META[task.status];
            return (
              <div
                key={task.id}
                className="space-y-2 rounded-xl border border-border bg-background p-3.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-foreground px-1.5 py-0.5 text-[11px] text-background">
                      {task.platformName}
                    </span>
                    <span className="font-semibold text-foreground">
                      {task.company} · {task.title}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${st.badge}`}>
                      {st.label}
                    </span>
                    {task.greetingPolicy === 'app_preset' && (
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        使用 App 预设招呼语
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {task.status !== 'sent' && (
                      <>
                        <button
                          type="button"
                          disabled={runningBatch}
                          onClick={() => void runSingleTask(task, mode)}
                          className="rounded border border-border px-2 py-1 text-foreground hover:bg-accent disabled:opacity-40"
                        >
                          单条执行
                        </button>
                        <button
                          type="button"
                          onClick={() => void confirmManualSent(task, 'greeted')}
                          className="rounded border border-cyan-200 bg-cyan-50 px-2 py-1 font-medium text-cyan-800 hover:bg-cyan-100 dark:border-cyan-900 dark:bg-cyan-950/60 dark:text-cyan-200"
                        >
                          确认已打招呼
                        </button>
                        <button
                          type="button"
                          onClick={() => void confirmManualSent(task, 'platform_resume')}
                          className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200"
                        >
                          确认已发平台简历
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void removeTask(task.id)}
                      className="rounded border border-border px-2 py-1 text-muted-foreground hover:text-rose-600"
                    >
                      移出
                    </button>
                  </div>
                </div>

                {task.greetingPolicy !== 'app_preset' && task.status !== 'sent' && (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={getGreetingValue(task)}
                      onChange={(e) =>
                        setEditingGreetings((prev) => ({ ...prev, [task.id]: e.target.value }))
                      }
                      placeholder="输入或编辑该岗位打招呼语…"
                      className="flex-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
                    />
                    <button
                      type="button"
                      onClick={() => void saveGreeting(task)}
                      className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-accent"
                    >
                      保存文案
                    </button>
                  </div>
                )}

                {task.resultMessage && (
                  <div className="text-[11px] text-muted-foreground">最近结果：{task.resultMessage}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
