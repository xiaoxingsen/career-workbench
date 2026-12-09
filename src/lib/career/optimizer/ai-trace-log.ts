export type AiTraceCategory = 'llm' | 'embedding' | 'rag' | 'agent' | 'compose';

export type AiTraceStatus = 'start' | 'ok' | 'fallback' | 'error';

export interface AiTraceLogEntry {
  id: string;
  ts: string;
  category: AiTraceCategory;
  event: string;
  status: AiTraceStatus;
  provider?: string;
  model?: string;
  baseURL?: string;
  durationMs?: number;
  summary: string;
  detail?: Record<string, unknown>;
}

interface GlobalAiTraceStore {
  seq: number;
  entries: AiTraceLogEntry[];
}

const MAX_TRACE_ENTRIES = 300;
const GLOBAL_STORE_KEY = '__careerAiTraceStore';

function getTraceStore(): GlobalAiTraceStore {
  const g = globalThis as unknown as Record<string, GlobalAiTraceStore | undefined>;
  if (!g[GLOBAL_STORE_KEY]) {
    g[GLOBAL_STORE_KEY] = { seq: 0, entries: [] };
  }
  return g[GLOBAL_STORE_KEY]!;
}

/** Trims a URL and redacts sensitive query string credentials (`key`, `api_key`, `token`). */
export function sanitizeTraceUrl(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/([?&](?:api[_-]?key|key|token)=)([^&#\s]+)/gi, '$1***');
}

function sanitizeTraceDetail(raw?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (/api[_-]?key|token|secret|authorization|password/i.test(k)) {
      cleaned[k] = v ? '***' : '';
      continue;
    }
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
      cleaned[k] = sanitizeTraceUrl(v) ?? v;
      continue;
    }
    cleaned[k] = v;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/** Appends a sanitized trace entry into the process-wide in-memory ring buffer. */
export function recordAiTrace(input: Omit<AiTraceLogEntry, 'id' | 'ts'>): AiTraceLogEntry {
  try {
    const store = getTraceStore();
    store.seq += 1;
    const entry: AiTraceLogEntry = {
      id: `trace-${store.seq}`,
      ts: new Date().toISOString(),
      category: input.category,
      event: input.event,
      status: input.status,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.baseURL ? { baseURL: sanitizeTraceUrl(input.baseURL) } : {}),
      ...(typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
        ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
        : {}),
      summary: input.summary,
      ...(input.detail ? { detail: sanitizeTraceDetail(input.detail) } : {}),
    };
    store.entries.push(entry);
    if (store.entries.length > MAX_TRACE_ENTRIES) {
      store.entries.splice(0, store.entries.length - MAX_TRACE_ENTRIES);
    }
    return entry;
  } catch {
    return {
      id: 'trace-err',
      ts: new Date().toISOString(),
      category: input.category,
      event: input.event,
      status: input.status,
      summary: input.summary,
    };
  }
}

export function listAiTraceLogs(options?: {
  limit?: number;
  categories?: AiTraceCategory[];
  status?: AiTraceStatus;
  order?: 'desc' | 'asc';
}): { entries: AiTraceLogEntry[]; totalBuffered: number } {
  const store = getTraceStore();
  const totalBuffered = store.entries.length;
  const limit = Math.max(1, Math.min(MAX_TRACE_ENTRIES, Math.floor(options?.limit ?? 80)));
  const categorySet =
    options?.categories && options.categories.length > 0 ? new Set(options.categories) : null;

  let filtered = store.entries.filter((entry) => {
    if (categorySet && !categorySet.has(entry.category)) return false;
    if (options?.status && entry.status !== options.status) return false;
    return true;
  });

  if (options?.order !== 'asc') {
    filtered = [...filtered].reverse();
  }

  return {
    entries: filtered.slice(0, limit),
    totalBuffered,
  };
}

export function clearAiTraceLogs(): void {
  const store = getTraceStore();
  store.entries.length = 0;
}

export function formatAiTraceLogsAsText(
  entries: AiTraceLogEntry[],
  ragStats?: { totalSources: number; totalChunks: number; embeddedChunks: number } | null,
): string {
  const lines: string[] = [];
  if (ragStats) {
    lines.push(
      `[Vault RAG Index] sources=${ragStats.totalSources}, chunks=${ragStats.totalChunks}, embeddedChunks=${ragStats.embeddedChunks}`,
    );
  }
  lines.push(`[AI Trace Logs] count=${entries.length}`);
  if (entries.length === 0) {
    lines.push('(暂无日志记录；请先在 AI 简历定制工作台触发一次对话、通盘定制或资料库 RAG 检索)');
    return lines.join('\n');
  }
  for (const e of entries) {
    const endpointParts = [e.provider, e.model, e.baseURL].filter(Boolean).join(' | ');
    const dur = typeof e.durationMs === 'number' ? ` ${e.durationMs}ms` : '';
    const detailStr = e.detail ? ` | ${JSON.stringify(e.detail)}` : '';
    lines.push(
      `${e.ts} [${e.category.toUpperCase()}:${e.status.toUpperCase()}] ${e.event}${dur}${endpointParts ? ` (${endpointParts})` : ''} -> ${e.summary}${detailStr}`,
    );
  }
  return lines.join('\n');
}
