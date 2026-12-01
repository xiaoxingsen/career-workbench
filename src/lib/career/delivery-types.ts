import type { DiscoveryGreetingPolicy } from './discovery-types';

export const MAX_SAFE_DAILY = 150;
export const DEFAULT_COOLDOWN_MS = { min: 8000, max: 18000 } as const;
export const DEDUP_WINDOW_DAYS = 30;

export type DeliveryMode = 'dry_run' | 'semi_auto' | 'auto';

export type DeliveryTaskStatus =
  | 'queued'
  | 'running'
  | 'dry_run_ok'
  | 'awaiting_confirm'
  | 'sent'
  | 'skipped'
  | 'paused_challenge'
  | 'failed'
  | 'cancelled';

export interface DeliveryTaskView {
  id: string;
  discoveredJobId: string;
  jobId: string | null;
  finalId: string | null;
  platform: string;
  platformName: string;
  company: string;
  title: string;
  url: string;
  greeting: string;
  greetingPolicy: DiscoveryGreetingPolicy;
  repeatChat: boolean;
  mode: DeliveryMode;
  status: DeliveryTaskStatus;
  resultMessage: string;
  faultCode: string;
  attempts: number;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryQuotaInfo {
  platform: string;
  platformName: string;
  sentToday: number;
  dailyLimit: number;
  remaining: number;
}

export interface DeliveryQueueSummary {
  total: number;
  queued: number;
  dryRunOk: number;
  awaitingConfirm: number;
  sent: number;
  skipped: number;
  pausedOrFailed: number;
}

export interface DeliveryQueueResponse {
  items: DeliveryTaskView[];
  quotas: Record<string, DeliveryQuotaInfo>;
  summary: DeliveryQueueSummary;
}

export interface DeliveryPreflightResult {
  allowed: boolean;
  reason?: string;
  faultCode?: string;
  task: DeliveryTaskView;
  platformPolicy: {
    greetingPolicy: DiscoveryGreetingPolicy;
    repeatChat: boolean;
    dailyLimit: number;
    sentToday: number;
  };
}

export const DELIVERY_MODE_META: Record<DeliveryMode, { label: string; desc: string }> = {
  dry_run: {
    label: '演练模式（安全预览）',
    desc: '只打开岗位并校验投递按钮与防重状态，绝不点击发送或提交按钮。',
  },
  semi_auto: {
    label: '半自动预填（人工发送）',
    desc: '打开岗位沟通窗并预填招呼语，由你在浏览窗核对后手动点击发送。',
  },
  auto: {
    label: '受控实投（限速直发）',
    desc: '按平台限额与随机冷却自动发起沟通或投递，首条成功后暂停验收，遇验证立即停止。',
  },
};

export const DELIVERY_STATUS_META: Record<DeliveryTaskStatus, { label: string; badge: string }> = {
  queued: { label: '待执行', badge: 'bg-zinc-100 text-zinc-700' },
  running: { label: '执行中', badge: 'bg-sky-100 text-sky-800' },
  dry_run_ok: { label: '演练通过', badge: 'bg-indigo-50 text-indigo-700' },
  awaiting_confirm: { label: '待人工发送/确认', badge: 'bg-amber-50 text-amber-800' },
  sent: { label: '已投递', badge: 'bg-emerald-50 text-emerald-700' },
  skipped: { label: '已跳过', badge: 'bg-zinc-100 text-zinc-500' },
  paused_challenge: { label: '验证暂停', badge: 'bg-rose-50 text-rose-700' },
  failed: { label: '失败', badge: 'bg-rose-50 text-rose-700' },
  cancelled: { label: '已取消', badge: 'bg-zinc-100 text-zinc-400' },
};
