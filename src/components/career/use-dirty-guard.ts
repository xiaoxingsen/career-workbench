'use client';

import { useEffect } from 'react';
import { create } from 'zustand';

interface DirtyState {
  dirtyKeys: Record<string, boolean>;
  setKeyDirty: (key: string, dirty: boolean) => void;
}

export const useWorkbenchDirtyStore = create<DirtyState>((set) => ({
  dirtyKeys: {},
  setKeyDirty: (key, dirty) =>
    set((state) => {
      const current = Boolean(state.dirtyKeys[key]);
      if (current === dirty) return state;
      const next = { ...state.dirtyKeys };
      if (dirty) next[key] = true;
      else delete next[key];
      return { dirtyKeys: next };
    }),
}));

export function hasAnyDirtyWorkbenchForm(): boolean {
  return Object.keys(useWorkbenchDirtyStore.getState().dirtyKeys).length > 0;
}

/** Registers a workbench form's dirty state so browser/Electron close prompts before data loss. */
export function useDirtyForm(formKey: string, isDirty: boolean): void {
  const setKeyDirty = useWorkbenchDirtyStore((s) => s.setKeyDirty);

  useEffect(() => {
    setKeyDirty(formKey, isDirty);
    return () => {
      setKeyDirty(formKey, false);
    };
  }, [formKey, isDirty, setKeyDirty]);
}

export function emitSummaryRefresh(detail?: { masterReloaded: boolean }): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('cw:summary-refresh', { detail }));
}

export function emitOpenProfileDrawer(tab: 'profile' | 'lenses' = 'profile'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('cw:open-profile', { detail: { tab } }));
}
