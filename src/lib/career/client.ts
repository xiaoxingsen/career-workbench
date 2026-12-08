import { getAIHeaders } from '@/stores/settings-store';

/**
 * Calls to the career workbench's own routes. Same local-user header every
 * other page sends; the model settings are attached only where the user agreed
 * to use the model.
 */

function localHeaders(): Record<string, string> {
  const fingerprint = typeof window !== 'undefined' ? localStorage.getItem('jade_fingerprint') : null;
  return fingerprint ? { 'x-fingerprint': fingerprint } : {};
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(path, {
    cache: 'no-store',
    ...init,
    headers: {
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
      ...localHeaders(),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; serverRevision?: number };
  const error = new Error(data.error || `请求失败（${res.status}）`) as Error & { status?: number; serverRevision?: number };
  error.status = res.status;
  error.serverRevision = data.serverRevision;
  throw error;
}

export const post = <T,>(path: string, body?: unknown, headers?: Record<string, string>) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers });

export const put = <T,>(path: string, body: unknown, headers?: Record<string, string>) =>
  request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body), headers });

export const patch = <T,>(path: string, body: unknown, headers?: Record<string, string>) =>
  request<T>(path, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body), headers });

export const del = <T,>(path: string, headers?: Record<string, string>) =>
  request<T>(path, { method: 'DELETE', headers });

/** The model's settings, when the user has configured a key or a localhost model endpoint; empty otherwise. */
export function modelHeaders(): Record<string, string> {
  const headers = getAIHeaders();
  const base = headers['x-base-url'] ?? '';
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(base.trim());
  return headers['x-api-key'] || isLocal ? headers : {};
}

export function hasModel(): boolean {
  const headers = getAIHeaders();
  const base = headers['x-base-url'] ?? '';
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(base.trim());
  return Boolean(headers['x-api-key'] || isLocal);
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Saves a final's Word, PDF, or image file under the name the app gives it. */
export async function downloadFinal(finalId: string, format: 'docx' | 'pdf' | 'png' | 'jpg', sectionIds?: string[]): Promise<string> {
  const query = new URLSearchParams({ format });
  if (sectionIds && sectionIds.length > 0) query.set('sections', sectionIds.join(','));
  const res = await fetch(`/api/career/finals/${finalId}/download?${query.toString()}`, { headers: localHeaders() });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || '下载失败');
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : `简历.${format}`;
  triggerBlobDownload(await res.blob(), name);
  return name;
}

/** Saves either the unified portable bundle (v3) or master-only backup (v1) as one JSON file. */
export async function downloadMasterBackup(scope: 'bundle' | 'master' = 'bundle'): Promise<{ fileName: string; summary: Record<string, unknown> | null }> {
  const res = await fetch(`/api/career/master/export?scope=${scope}`, { headers: localHeaders() });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || '导出失败');
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : scope === 'bundle' ? '工作台全量备份.json' : '母简历备份.json';
  let summary: Record<string, unknown> | null = null;
  const rawSummary = res.headers.get('x-backup-summary');
  if (rawSummary) {
    try {
      summary = JSON.parse(decodeURIComponent(rawSummary)) as Record<string, unknown>;
    } catch {
      summary = null;
    }
  }
  triggerBlobDownload(await res.blob(), name);
  return { fileName: name, summary };
}

/**
 * Exports whole or section/item-selected master résumé as PDF, Word, or Markdown.
 * In Electron desktop, opens/reveals the saved file in Explorer automatically; in web browsers, triggers blob download.
 */
export async function downloadMasterResume(options: {
  format: 'pdf' | 'docx' | 'md';
  sections?: string[];
  factIds?: string[];
  template?: string;
}): Promise<{ fileName: string; openedFolder: boolean }> {
  const res = await fetch('/api/career/master/export-resume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...localHeaders() },
    body: JSON.stringify(options),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || '导出简历失败');
  }
  const headerName = res.headers.get('x-export-file-name');
  const disposition = res.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/.exec(disposition)?.[1];
  const fallback = `母简历.${options.format}`;
  const name = headerName ? decodeURIComponent(headerName) : encoded ? decodeURIComponent(encoded) : fallback;

  if (typeof window !== 'undefined' && typeof window.jade?.revealExport === 'function') {
    await res.arrayBuffer();
    await window.jade.revealExport(name);
    return { fileName: name, openedFolder: true };
  }

  triggerBlobDownload(await res.blob(), name);
  return { fileName: name, openedFolder: false };
}

/** Downloads a live draft directly (whole or section-filtered) before/without finalizing. */
export async function downloadDraftResume(
  resumeId: string,
  format: 'pdf' | 'docx',
  sectionIds?: string[],
): Promise<string> {
  const query = new URLSearchParams({ format });
  if (sectionIds && sectionIds.length > 0) query.set('sections', sectionIds.join(','));
  const res = await fetch(`/api/resume/${resumeId}/export?${query.toString()}`, { headers: localHeaders() });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || '导出草稿失败');
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : `岗位简历草稿.${format}`;
  triggerBlobDownload(await res.blob(), name);
  return name;
}

export const formatTime = (value: string | Date) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false });
};
