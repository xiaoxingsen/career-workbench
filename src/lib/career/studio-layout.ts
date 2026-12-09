export type StudioLayoutPresetId = 'focus_agent' | 'balanced' | 'focus_resume';

export interface StudioLayoutPreset {
  id: StudioLayoutPresetId;
  label: string;
  description: string;
  agentPanePct: number;
}

export const STUDIO_LAYOUT_PRESETS: StudioLayoutPreset[] = [
  {
    id: 'focus_agent',
    label: '专注对话',
    description: '加宽左侧 Agent 对话区，适合看长回复与多轮讨论',
    agentPanePct: 62,
  },
  {
    id: 'balanced',
    label: '均衡',
    description: '左右均衡分配，边聊边对照简历',
    agentPanePct: 44,
  },
  {
    id: 'focus_resume',
    label: '专注简历',
    description: '加宽右侧简历编辑与预览区，适合精修排版',
    agentPanePct: 28,
  },
];

export interface StudioLayoutPrefs {
  agentPanePct: number;
  threadSidebarPx: number;
  drawerHeightPx: number;
  composerTextareaPx: number;
  splitEditorPct: number;
}

export const DEFAULT_STUDIO_LAYOUT: StudioLayoutPrefs = {
  agentPanePct: 44,
  threadSidebarPx: 176,
  drawerHeightPx: 220,
  composerTextareaPx: 72,
  splitEditorPct: 50,
};

const STORAGE_KEY = 'cw_studio_layout_v1';

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num * 10) / 10));
}

export function clampAgentPanePct(raw: unknown): number {
  return clampNumber(raw, 22, 76, DEFAULT_STUDIO_LAYOUT.agentPanePct);
}

export function clampThreadSidebarPx(raw: unknown): number {
  return Math.round(clampNumber(raw, 136, 300, DEFAULT_STUDIO_LAYOUT.threadSidebarPx));
}

export function clampDrawerHeightPx(raw: unknown): number {
  return Math.round(clampNumber(raw, 120, 420, DEFAULT_STUDIO_LAYOUT.drawerHeightPx));
}

export function clampComposerTextareaPx(raw: unknown): number {
  return Math.round(clampNumber(raw, 48, 320, DEFAULT_STUDIO_LAYOUT.composerTextareaPx));
}

export function clampSplitEditorPct(raw: unknown): number {
  return clampNumber(raw, 26, 74, DEFAULT_STUDIO_LAYOUT.splitEditorPct);
}

export function loadStudioLayoutPrefs(): StudioLayoutPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_STUDIO_LAYOUT };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STUDIO_LAYOUT };
    const parsed = JSON.parse(raw) as Partial<StudioLayoutPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_STUDIO_LAYOUT };
    return {
      agentPanePct: clampAgentPanePct(parsed.agentPanePct),
      threadSidebarPx: clampThreadSidebarPx(parsed.threadSidebarPx),
      drawerHeightPx: clampDrawerHeightPx(parsed.drawerHeightPx),
      composerTextareaPx: clampComposerTextareaPx(parsed.composerTextareaPx),
      splitEditorPct: clampSplitEditorPct(parsed.splitEditorPct),
    };
  } catch {
    return { ...DEFAULT_STUDIO_LAYOUT };
  }
}

export function saveStudioLayoutPrefs(patch: Partial<StudioLayoutPrefs>): StudioLayoutPrefs {
  const current = loadStudioLayoutPrefs();
  const next: StudioLayoutPrefs = {
    agentPanePct:
      patch.agentPanePct !== undefined ? clampAgentPanePct(patch.agentPanePct) : current.agentPanePct,
    threadSidebarPx:
      patch.threadSidebarPx !== undefined
        ? clampThreadSidebarPx(patch.threadSidebarPx)
        : current.threadSidebarPx,
    drawerHeightPx:
      patch.drawerHeightPx !== undefined
        ? clampDrawerHeightPx(patch.drawerHeightPx)
        : current.drawerHeightPx,
    composerTextareaPx:
      patch.composerTextareaPx !== undefined
        ? clampComposerTextareaPx(patch.composerTextareaPx)
        : current.composerTextareaPx,
    splitEditorPct:
      patch.splitEditorPct !== undefined
        ? clampSplitEditorPct(patch.splitEditorPct)
        : current.splitEditorPct,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota / private mode errors
    }
  }
  return next;
}
