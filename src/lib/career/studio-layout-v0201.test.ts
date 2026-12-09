import { afterEach, describe, expect, it } from 'vitest';
import {
  clampAgentPanePct,
  clampComposerTextareaPx,
  clampDrawerHeightPx,
  clampSplitEditorPct,
  clampThreadSidebarPx,
  DEFAULT_STUDIO_LAYOUT,
  loadStudioLayoutPrefs,
  saveStudioLayoutPrefs,
  STUDIO_LAYOUT_PRESETS,
} from './studio-layout';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
  };
}

describe('v0.20.1: Studio Resizable Split Layout & Focus Presets', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('clamps all panel dimensions and proportions safely across invalid, low, and high inputs', () => {
    expect(clampAgentPanePct(5)).toBe(22);
    expect(clampAgentPanePct(95)).toBe(76);
    expect(clampAgentPanePct(58.44)).toBe(58.4);
    expect(clampAgentPanePct(Number.NaN)).toBe(DEFAULT_STUDIO_LAYOUT.agentPanePct);

    expect(clampThreadSidebarPx(40)).toBe(136);
    expect(clampThreadSidebarPx(500)).toBe(300);
    expect(clampThreadSidebarPx(215.6)).toBe(216);
    expect(clampThreadSidebarPx('bad')).toBe(DEFAULT_STUDIO_LAYOUT.threadSidebarPx);

    expect(clampDrawerHeightPx(10)).toBe(120);
    expect(clampDrawerHeightPx(999)).toBe(420);
    expect(clampDrawerHeightPx(260)).toBe(260);

    expect(clampComposerTextareaPx(12)).toBe(48);
    expect(clampComposerTextareaPx(800)).toBe(320);
    expect(clampComposerTextareaPx(140)).toBe(140);

    expect(clampSplitEditorPct(10)).toBe(26);
    expect(clampSplitEditorPct(90)).toBe(74);
    expect(clampSplitEditorPct(45)).toBe(45);
  });

  it('defines valid focus presets covering agent-focus, balanced, and resume-focus layouts', () => {
    expect(STUDIO_LAYOUT_PRESETS.map((p) => p.id)).toEqual([
      'focus_agent',
      'balanced',
      'focus_resume',
    ]);
    for (const preset of STUDIO_LAYOUT_PRESETS) {
      expect(clampAgentPanePct(preset.agentPanePct)).toBe(preset.agentPanePct);
    }
  });

  it('loads defaults when storage is absent/corrupt and persists partial layout updates cleanly', () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { localStorage: storage };

    expect(loadStudioLayoutPrefs()).toEqual(DEFAULT_STUDIO_LAYOUT);

    storage.setItem('cw_studio_layout_v1', '{invalid-json');
    expect(loadStudioLayoutPrefs()).toEqual(DEFAULT_STUDIO_LAYOUT);

    const saved = saveStudioLayoutPrefs({
      agentPanePct: 62,
      composerTextareaPx: 148,
    });
    expect(saved.agentPanePct).toBe(62);
    expect(saved.composerTextareaPx).toBe(148);
    expect(saved.threadSidebarPx).toBe(DEFAULT_STUDIO_LAYOUT.threadSidebarPx);

    const updated = saveStudioLayoutPrefs({
      splitEditorPct: 99,
      drawerHeightPx: 90,
    });
    expect(updated.agentPanePct).toBe(62);
    expect(updated.composerTextareaPx).toBe(148);
    expect(updated.splitEditorPct).toBe(74);
    expect(updated.drawerHeightPx).toBe(120);
    expect(loadStudioLayoutPrefs()).toEqual(updated);
  });
});
