import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, dbReady } from '@/lib/db';
import {
  careerDeliveryQueue,
  careerDiscoveredJobs,
} from '@/lib/db/schema-career';
import {
  DEDUP_WINDOW_DAYS,
  MAX_SAFE_DAILY,
  type DeliveryMode,
  type DeliveryPreflightResult,
  type DeliveryQueueResponse,
  type DeliveryQueueSummary,
  type DeliveryQuotaInfo,
  type DeliveryTaskStatus,
  type DeliveryTaskView,
} from './delivery-types';
import { getDiscoverySettings, markDiscoveredJobApplied, type DiscoveredApplyStage } from './discovery';
import { platformDisplayName, type DiscoverySettingsView } from './discovery-types';
import { generateJobGreeting } from './greeting';

export * from './delivery-types';

const ACTIVE_QUEUE_STATUSES = new Set<DeliveryTaskStatus>([
  'queued',
  'running',
  'dry_run_ok',
  'awaiting_confirm',
  'paused_challenge',
]);

const FINISHED_QUEUE_STATUSES = new Set<DeliveryTaskStatus>([
  'sent',
  'skipped',
  'failed',
  'cancelled',
]);

function startOfLocalDay(now: Date): number {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  return d.getTime();
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  const parsed = new Date(value as string | number);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function toMillis(value: unknown): number | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  const parsed = new Date(value as string | number);
  return Number.isFinite(parsed.getTime()) ? parsed.getTime() : null;
}

export function effectivePlatformDailyLimit(configuredLimit: number | undefined): number {
  if (typeof configuredLimit !== 'number' || !Number.isFinite(configuredLimit) || configuredLimit <= 0) {
    return MAX_SAFE_DAILY;
  }
  return Math.min(Math.round(configuredLimit), MAX_SAFE_DAILY);
}

export function buildQuotasFromRows(
  rows: Array<Record<string, unknown>>,
  settings: DiscoverySettingsView,
  now: Date = new Date(),
): Record<string, DeliveryQuotaInfo> {
  const dayStart = startOfLocalDay(now);
  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (row.status !== 'sent') continue;
    const sentMs = toMillis(row.sentAt);
    if (sentMs !== null && sentMs >= dayStart) {
      const plat = String(row.platform ?? 'boss').toLowerCase();
      counts[plat] = (counts[plat] ?? 0) + 1;
    }
  }

  const quotas: Record<string, DeliveryQuotaInfo> = {};
  for (const plat of settings.platforms) {
    const limit = effectivePlatformDailyLimit(plat.dailyLimit);
    const sentToday = counts[plat.id] ?? 0;
    quotas[plat.id] = {
      platform: plat.id,
      platformName: plat.name,
      sentToday,
      dailyLimit: limit,
      remaining: Math.max(0, limit - sentToday),
    };
  }
  return quotas;
}

function rowToTaskView(
  row: Record<string, unknown>,
  settings: DiscoverySettingsView,
): DeliveryTaskView {
  const platform = String(row.platform ?? 'boss').toLowerCase();
  const cfg = settings.platforms.find((p) => p.id.toLowerCase() === platform);
  return {
    id: String(row.id),
    discoveredJobId: String(row.discoveredJobId),
    jobId: typeof row.jobId === 'string' && row.jobId ? row.jobId : null,
    finalId: typeof row.finalId === 'string' && row.finalId ? row.finalId : null,
    platform,
    platformName: platformDisplayName(platform, settings.platforms),
    company: String(row.company ?? ''),
    title: String(row.title ?? ''),
    url: String(row.url ?? ''),
    greeting: String(row.greeting ?? ''),
    greetingPolicy: cfg?.greetingPolicy ?? 'manual_only',
    repeatChat: Boolean(cfg?.repeatChat ?? false),
    mode: (row.mode as DeliveryMode) ?? 'dry_run',
    status: (row.status as DeliveryTaskStatus) ?? 'queued',
    resultMessage: String(row.resultMessage ?? ''),
    faultCode: String(row.faultCode ?? ''),
    attempts: Number(row.attempts ?? 0),
    sentAt: toIso(row.sentAt),
    createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) ?? new Date().toISOString(),
  };
}

export async function listDeliveryQueue(userId: string): Promise<DeliveryQueueResponse> {
  await dbReady;
  const [rows, settings] = await Promise.all([
    db
      .select()
      .from(careerDeliveryQueue)
      .where(eq(careerDeliveryQueue.userId, userId))
      .orderBy(desc(careerDeliveryQueue.updatedAt)),
    getDiscoverySettings(userId),
  ]);

  const typedRows = rows as Array<Record<string, unknown>>;
  const items = typedRows.map((r) => rowToTaskView(r, settings));
  const quotas = buildQuotasFromRows(typedRows, settings);
  const summary: DeliveryQueueSummary = {
    total: items.length,
    queued: items.filter((i) => i.status === 'queued' || i.status === 'running').length,
    dryRunOk: items.filter((i) => i.status === 'dry_run_ok').length,
    awaitingConfirm: items.filter((i) => i.status === 'awaiting_confirm').length,
    sent: items.filter((i) => i.status === 'sent').length,
    skipped: items.filter((i) => i.status === 'skipped' || i.status === 'cancelled').length,
    pausedOrFailed: items.filter((i) => i.status === 'paused_challenge' || i.status === 'failed').length,
  };

  return { items, quotas, summary };
}

export async function enqueueDeliveryTasks(
  userId: string,
  input: {
    discoveredJobIds: string[];
    mode?: DeliveryMode;
    forceRequeue?: boolean;
  },
): Promise<{
  enqueued: number;
  updated: number;
  skippedDuplicates: number;
  skippedFiltered: number;
  items: DeliveryTaskView[];
}> {
  await dbReady;
  const uniqueIds = Array.from(new Set(input.discoveredJobIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw Object.assign(new Error('请先选择至少一个岗位加入队列'), { status: 400 });
  }

  const mode: DeliveryMode = input.mode ?? 'dry_run';
  const forceRequeue = Boolean(input.forceRequeue);

  const [jobRows, existingQueueRows, settings] = await Promise.all([
    db
      .select()
      .from(careerDiscoveredJobs)
      .where(and(eq(careerDiscoveredJobs.userId, userId), inArray(careerDiscoveredJobs.id, uniqueIds))),
    db.select().from(careerDeliveryQueue).where(eq(careerDeliveryQueue.userId, userId)),
    getDiscoverySettings(userId),
  ]);

  // Ensure BOSS jobs have an editable greeting ready before queuing
  const preparedGreetings = new Map<string, string>();
  for (const row of jobRows as Array<Record<string, unknown>>) {
    const id = String(row.id);
    const existingGreeting = String(row.greetingDraft ?? '').trim();
    if (existingGreeting) {
      preparedGreetings.set(id, existingGreeting);
      continue;
    }
    if (String(row.platform ?? '') === 'boss') {
      try {
        const res = await generateJobGreeting(userId, id);
        preparedGreetings.set(id, res.greeting);
      } catch {
        // leave empty if master resume missing
      }
    }
  }

  const now = new Date();
  const dedupCutoffMs = now.getTime() - DEDUP_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  let enqueued = 0;
  let updated = 0;
  let skippedDuplicates = 0;
  let skippedFiltered = 0;
  const touchedIds: string[] = [];

  const queueByJob = new Map<string, Array<Record<string, unknown>>>();
  for (const q of existingQueueRows as Array<Record<string, unknown>>) {
    const djId = String(q.discoveredJobId);
    const list = queueByJob.get(djId) ?? [];
    list.push(q);
    queueByJob.set(djId, list);
  }

  db.transaction((tx: any) => {
    for (const rawJob of jobRows as Array<Record<string, unknown>>) {
      const discoveredJobId = String(rawJob.id);
      const reasons = Array.isArray(rawJob.filterReasons) ? (rawJob.filterReasons as string[]) : [];
      if (!forceRequeue && reasons.length > 0) {
        skippedFiltered += 1;
        continue;
      }

      const existingForJob = queueByJob.get(discoveredJobId) ?? [];
      const recentlySent = existingForJob.some((q) => {
        if (q.status !== 'sent') return false;
        const sentMs = toMillis(q.sentAt);
        return sentMs !== null && sentMs >= dedupCutoffMs;
      });
      if (!forceRequeue && (rawJob.status === 'applied' || recentlySent)) {
        skippedDuplicates += 1;
        continue;
      }

      const activeRow = existingForJob.find((q) =>
        ACTIVE_QUEUE_STATUSES.has(q.status as DeliveryTaskStatus),
      );
      const linkedJobId = typeof rawJob.linkedJobId === 'string' && rawJob.linkedJobId ? rawJob.linkedJobId : null;
      // Do not auto-bind latestFinal to finalId; only user-confirmed attachments are recorded.
      const finalId = null;
      const greeting = preparedGreetings.get(discoveredJobId) ?? String(rawJob.greetingDraft ?? '');

      if (activeRow) {
        const qId = String(activeRow.id);
        tx.update(careerDeliveryQueue)
          .set({
            mode,
            status: 'queued',
            url: String(rawJob.url ?? ''),
            jobId: linkedJobId,
            finalId,
            greeting: String(activeRow.greeting ?? '').trim() || greeting,
            resultMessage: '',
            faultCode: '',
            updatedAt: now,
          })
          .where(eq(careerDeliveryQueue.id, qId))
          .run();
        updated += 1;
        touchedIds.push(qId);
      } else {
        const qId = crypto.randomUUID();
        tx.insert(careerDeliveryQueue)
          .values({
            id: qId,
            userId,
            discoveredJobId,
            jobId: linkedJobId,
            finalId,
            platform: String(rawJob.platform ?? 'boss').toLowerCase(),
            company: String(rawJob.company ?? ''),
            title: String(rawJob.title ?? ''),
            url: String(rawJob.url ?? ''),
            greeting,
            mode,
            status: 'queued',
            resultMessage: '',
            faultCode: '',
            attempts: 0,
            sentAt: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        enqueued += 1;
        touchedIds.push(qId);
      }
    }
  });

  const queue = await listDeliveryQueue(userId);
  const touchedSet = new Set(touchedIds);
  void settings;
  return {
    enqueued,
    updated,
    skippedDuplicates,
    skippedFiltered,
    items: queue.items.filter((i) => touchedSet.has(i.id)),
  };
}

export async function updateDeliveryTask(
  userId: string,
  id: string,
  patch: Partial<{
    greeting: string;
    mode: DeliveryMode;
    status: DeliveryTaskStatus;
    finalId: string | null;
  }>,
): Promise<DeliveryTaskView> {
  await dbReady;
  const [existing] = await db
    .select()
    .from(careerDeliveryQueue)
    .where(and(eq(careerDeliveryQueue.id, id), eq(careerDeliveryQueue.userId, userId)))
    .limit(1);
  if (!existing) throw Object.assign(new Error('找不到该投递队列任务'), { status: 404 });

  await db
    .update(careerDeliveryQueue)
    .set({
      ...(patch.greeting !== undefined ? { greeting: patch.greeting } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.finalId !== undefined ? { finalId: patch.finalId } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(careerDeliveryQueue.id, id), eq(careerDeliveryQueue.userId, userId)));

  const queue = await listDeliveryQueue(userId);
  const found = queue.items.find((i) => i.id === id);
  if (!found) throw Object.assign(new Error('找不到该投递队列任务'), { status: 404 });
  return found;
}

export async function deleteDeliveryTask(userId: string, id: string): Promise<void> {
  await dbReady;
  await db
    .delete(careerDeliveryQueue)
    .where(and(eq(careerDeliveryQueue.id, id), eq(careerDeliveryQueue.userId, userId)));
}

export async function clearFinishedDeliveryTasks(userId: string): Promise<number> {
  await dbReady;
  const rows = await db
    .select({ id: careerDeliveryQueue.id, status: careerDeliveryQueue.status })
    .from(careerDeliveryQueue)
    .where(eq(careerDeliveryQueue.userId, userId));
  const idsToDelete = (rows as Array<{ id: string; status: string }>)
    .filter((r) => FINISHED_QUEUE_STATUSES.has(r.status as DeliveryTaskStatus))
    .map((r) => r.id);
  if (idsToDelete.length === 0) return 0;
  await db
    .delete(careerDeliveryQueue)
    .where(and(eq(careerDeliveryQueue.userId, userId), inArray(careerDeliveryQueue.id, idsToDelete)));
  return idsToDelete.length;
}

export async function preflightDeliveryTask(
  userId: string,
  id: string,
  options: { modeOverride?: DeliveryMode; now?: Date } = {},
): Promise<DeliveryPreflightResult> {
  await dbReady;
  const [rows, settings] = await Promise.all([
    db.select().from(careerDeliveryQueue).where(eq(careerDeliveryQueue.userId, userId)),
    getDiscoverySettings(userId),
  ]);
  const typedRows = rows as Array<Record<string, unknown>>;
  const row = typedRows.find((r) => String(r.id) === id);
  if (!row) throw Object.assign(new Error('找不到该投递队列任务'), { status: 404 });

  const task = rowToTaskView(row, settings);
  const mode = options.modeOverride ?? task.mode;
  const quotas = buildQuotasFromRows(typedRows, settings, options.now ?? new Date());
  const quota = quotas[task.platform] ?? {
    platform: task.platform,
    platformName: task.platformName,
    sentToday: 0,
    dailyLimit: MAX_SAFE_DAILY,
    remaining: MAX_SAFE_DAILY,
  };

  const platformPolicy = {
    greetingPolicy: task.greetingPolicy,
    repeatChat: task.repeatChat,
    dailyLimit: quota.dailyLimit,
    sentToday: quota.sentToday,
  };

  if (!/^https?:\/\//i.test(task.url)) {
    return {
      allowed: false,
      faultCode: 'missing_url',
      reason: '该岗位缺少原始链接，无法自动打开页面',
      task,
      platformPolicy,
    };
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const dedupCutoffMs = nowMs - DEDUP_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const dupSent = typedRows.some((r) => {
    if (String(r.discoveredJobId) !== task.discoveredJobId) return false;
    if (r.status !== 'sent') return false;
    const sentMs = toMillis(r.sentAt);
    return sentMs !== null && sentMs >= dedupCutoffMs;
  });
  if (dupSent && !task.repeatChat && mode !== 'dry_run') {
    return {
      allowed: false,
      faultCode: 'dedup_30d',
      reason: `近 ${DEDUP_WINDOW_DAYS} 天内已向该岗位发送过投递，已触发防重保护`,
      task,
      platformPolicy,
    };
  }

  if (mode === 'auto' && quota.sentToday >= quota.dailyLimit) {
    return {
      allowed: false,
      faultCode: 'daily_limit',
      reason: `${task.platformName} 今日实投已达上限（${quota.sentToday}/${quota.dailyLimit}），请明日再试`,
      task,
      platformPolicy,
    };
  }

  if (mode === 'auto' && task.platform === 'boss' && !task.greeting.trim()) {
    return {
      allowed: false,
      faultCode: 'greeting_missing',
      reason: 'BOSS直聘受控实投前必须填写打招呼语（或先生成去 AI 味招呼语）',
      task,
      platformPolicy,
    };
  }

  await db
    .update(careerDeliveryQueue)
    .set({ status: 'running', mode, updatedAt: new Date() })
    .where(and(eq(careerDeliveryQueue.id, id), eq(careerDeliveryQueue.userId, userId)));

  return { allowed: true, task: { ...task, mode, status: 'running' }, platformPolicy };
}

export async function recordDeliveryOutcome(
  userId: string,
  id: string,
  outcome: {
    status: DeliveryTaskStatus;
    resultMessage: string;
    faultCode?: string;
    mode?: DeliveryMode;
    deliveryAction?: DiscoveredApplyStage;
    confirmedFinalId?: string | null;
  },
): Promise<{ task: DeliveryTaskView; applicationId?: string }> {
  await dbReady;
  const [existing] = await db
    .select()
    .from(careerDeliveryQueue)
    .where(and(eq(careerDeliveryQueue.id, id), eq(careerDeliveryQueue.userId, userId)))
    .limit(1);
  if (!existing) throw Object.assign(new Error('找不到该投递队列任务'), { status: 404 });

  const now = new Date();
  const nextSentAt = outcome.status === 'sent' ? existing.sentAt ?? now : existing.sentAt;
  const confirmedFinalId =
    outcome.deliveryAction === 'attachment_sent'
      ? (outcome.confirmedFinalId ?? (typeof existing.finalId === 'string' && existing.finalId ? existing.finalId : null))
      : null;

  await db
    .update(careerDeliveryQueue)
    .set({
      status: outcome.status,
      mode: outcome.mode ?? existing.mode,
      finalId: confirmedFinalId ?? existing.finalId,
      resultMessage: outcome.resultMessage.slice(0, 500),
      faultCode: outcome.faultCode ?? '',
      attempts: Number(existing.attempts ?? 0) + 1,
      sentAt: nextSentAt,
      updatedAt: now,
    })
    .where(and(eq(careerDeliveryQueue.id, id), eq(careerDeliveryQueue.userId, userId)));

  let applicationId: string | undefined;
  if (outcome.status === 'sent') {
    const stage: DiscoveredApplyStage = outcome.deliveryAction ?? 'greeted';
    const applied = await markDiscoveredJobApplied(userId, String(existing.discoveredJobId), {
      stage,
      finalId: stage === 'attachment_sent' ? confirmedFinalId : null,
      confirmAttachmentSent: stage === 'attachment_sent' && Boolean(confirmedFinalId),
      notes: `受控投递队列（${outcome.mode ?? existing.mode}）：${outcome.resultMessage || '已记录操作'}`,
    });
    applicationId = applied.applicationId;
  }

  const queue = await listDeliveryQueue(userId);
  const task = queue.items.find((i) => i.id === id)!;
  return { task, applicationId };
}
