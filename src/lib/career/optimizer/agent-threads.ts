import type { ResumeAgentMessage, ResumeAgentSession, ResumeAgentThread } from '../types';

const MAX_THREADS_PER_DRAFT = 30;
const DEFAULT_THREAD_ID = 'thread-main';

export function deriveThreadTitle(
  messages: ResumeAgentMessage[],
  fallback = '主对话',
): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim().length > 0);
  if (firstUser) {
    const clean = firstUser.content.replace(/\s+/g, ' ').trim();
    return clean.length > 16 ? `${clean.slice(0, 16)}…` : clean;
  }
  const firstAssistant = messages.find((m) => m.role === 'assistant');
  if (firstAssistant?.detectedIntent?.category === 'full_recompose') {
    return '通盘初稿与主对话';
  }
  return fallback;
}

function mirrorActiveThreadToSession(
  session: ResumeAgentSession,
  threads: ResumeAgentThread[],
  activeThreadId: string,
): ResumeAgentSession {
  const capped = threads.slice(-MAX_THREADS_PER_DRAFT);
  const active =
    capped.find((t) => t.id === activeThreadId) ?? capped[capped.length - 1] ?? null;

  return {
    ...session,
    activeThreadId: active?.id ?? activeThreadId,
    threads: capped,
    messages: active ? active.messages : [],
    rollingSummary: active?.rollingSummary,
    summarizedMessageCount: active?.summarizedMessageCount,
    workingMemory: active?.workingMemory,
    updatedAt: active?.updatedAt ?? session.updatedAt ?? new Date().toISOString(),
  };
}

/**
 * Normalizes a `ResumeAgentSession` into its thread list + active thread.
 * Legacy drafts with only top-level `messages` are seamlessly promoted to `thread-main`.
 */
export function normalizeAgentSessionThreads(session?: ResumeAgentSession): {
  threads: ResumeAgentThread[];
  activeThreadId: string;
  activeThread: ResumeAgentThread | null;
} {
  if (!session) {
    return { threads: [], activeThreadId: '', activeThread: null };
  }

  if (Array.isArray(session.threads) && session.threads.length > 0) {
    const active =
      (session.activeThreadId
        ? session.threads.find((t) => t.id === session.activeThreadId)
        : undefined) ??
      session.threads.reduce<ResumeAgentThread | null>((best, curr) => {
        if (!best) return curr;
        return curr.updatedAt > best.updatedAt ? curr : best;
      }, null) ??
      session.threads[0];
    return {
      threads: session.threads,
      activeThreadId: active.id,
      activeThread: active,
    };
  }

  if (Array.isArray(session.messages) && session.messages.length > 0) {
    const mainThread: ResumeAgentThread = {
      id: session.activeThreadId || DEFAULT_THREAD_ID,
      title: deriveThreadTitle(session.messages),
      createdAt: session.messages[0]?.createdAt ?? session.updatedAt,
      updatedAt: session.updatedAt,
      messages: session.messages,
      ...(session.rollingSummary ? { rollingSummary: session.rollingSummary } : {}),
      ...(typeof session.summarizedMessageCount === 'number'
        ? { summarizedMessageCount: session.summarizedMessageCount }
        : {}),
      ...(session.workingMemory ? { workingMemory: session.workingMemory } : {}),
    };
    return {
      threads: [mainThread],
      activeThreadId: mainThread.id,
      activeThread: mainThread,
    };
  }

  return { threads: [], activeThreadId: '', activeThread: null };
}

export function upsertThreadInSession(
  baseSession: ResumeAgentSession,
  thread: ResumeAgentThread,
): ResumeAgentSession {
  const { threads } = normalizeAgentSessionThreads(baseSession);
  const idx = threads.findIndex((t) => t.id === thread.id);
  const nextThreads =
    idx >= 0
      ? threads.map((t, i) => (i === idx ? thread : t))
      : [...threads, thread];
  return mirrorActiveThreadToSession(baseSession, nextThreads, thread.id);
}

export function createNewThreadInSession(
  baseSession: ResumeAgentSession,
  title?: string,
): { session: ResumeAgentSession; thread: ResumeAgentThread } {
  const { threads } = normalizeAgentSessionThreads(baseSession);
  const nowIso = new Date().toISOString();
  const nextTitle =
    typeof title === 'string' && title.trim()
      ? title.trim().slice(0, 32)
      : `新对话 ${threads.length + 1}`;
  const thread: ResumeAgentThread = {
    id: `thread-${crypto.randomUUID().slice(0, 8)}`,
    title: nextTitle,
    createdAt: nowIso,
    updatedAt: nowIso,
    messages: [],
  };
  const nextThreads = [...threads, thread];
  return {
    session: mirrorActiveThreadToSession(baseSession, nextThreads, thread.id),
    thread,
  };
}

export function switchThreadInSession(
  baseSession: ResumeAgentSession,
  threadId: string,
): ResumeAgentSession {
  const { threads } = normalizeAgentSessionThreads(baseSession);
  const target = threads.find((t) => t.id === threadId);
  if (!target) {
    throw new Error('找不到目标对话线程');
  }
  return mirrorActiveThreadToSession(baseSession, threads, target.id);
}

export function renameThreadInSession(
  baseSession: ResumeAgentSession,
  threadId: string,
  title: string,
): ResumeAgentSession {
  const cleanTitle = title.trim().slice(0, 32);
  if (!cleanTitle) {
    throw new Error('对话名称不能为空');
  }
  const { threads, activeThreadId } = normalizeAgentSessionThreads(baseSession);
  const found = threads.some((t) => t.id === threadId);
  if (!found) {
    throw new Error('找不到目标对话线程');
  }
  const nextThreads = threads.map((t) =>
    t.id === threadId ? { ...t, title: cleanTitle } : t,
  );
  return mirrorActiveThreadToSession(
    baseSession,
    nextThreads,
    activeThreadId || threadId,
  );
}

export function deleteThreadInSession(
  baseSession: ResumeAgentSession,
  threadId: string,
): ResumeAgentSession {
  const { threads, activeThreadId } = normalizeAgentSessionThreads(baseSession);
  const remaining = threads.filter((t) => t.id !== threadId);
  if (remaining.length === 0) {
    const nowIso = new Date().toISOString();
    const fresh: ResumeAgentThread = {
      id: `thread-${crypto.randomUUID().slice(0, 8)}`,
      title: '主对话',
      createdAt: nowIso,
      updatedAt: nowIso,
      messages: [],
    };
    return mirrorActiveThreadToSession(baseSession, [fresh], fresh.id);
  }
  const nextActiveId =
    activeThreadId === threadId
      ? remaining[remaining.length - 1].id
      : activeThreadId;
  return mirrorActiveThreadToSession(baseSession, remaining, nextActiveId);
}
