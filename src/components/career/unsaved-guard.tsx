'use client';

import { useEffect, useState } from 'react';
import { useResumeStore } from '@/stores/resume-store';
import { hasAnyDirtyWorkbenchForm } from './use-dirty-guard';

/**
 * Prevents accidental data loss when the user closes or switches away from a
 * career workbench or resume editor window with unsaved edits:
 * - flushes pending saves on `visibilitychange` (tab/window switch or minimize)
 * - triggers browser/Electron `beforeunload` warning when resume or workbench forms are dirty
 * - surfaces an inline banner if the last background save failed
 */
export function UnsavedGuard() {
  const lastSaveError = useResumeStore((s) => s.lastSaveError);
  const [dismissedError, setDismissedError] = useState(false);

  useEffect(() => {
    setDismissedError(false);
  }, [lastSaveError]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        const state = useResumeStore.getState();
        if (state.isDirty || state.isSaving) {
          void state.flushSave();
        }
      }
    };

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const state = useResumeStore.getState();
      if (state.isDirty || state.isSaving || hasAnyDirtyWorkbenchForm()) {
        if (state.isDirty || state.isSaving) {
          void state.flushSave();
        }
        event.preventDefault();
        event.returnValue = '';
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  if (!lastSaveError || dismissedError) return null;

  return (
    <div className="mx-auto mb-3 flex max-w-6xl items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200">
      <span>
        自动保存未能成功（{lastSaveError}），简历内容仍保留在当前页面中，请点击右侧重试保存后再关闭窗口。
      </span>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => void useResumeStore.getState().flushSave()}
          className="rounded border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:bg-zinc-900 dark:text-rose-200"
        >
          立即重试保存
        </button>
        <button
          type="button"
          onClick={() => setDismissedError(true)}
          className="text-rose-500 hover:text-rose-800 dark:text-rose-300"
        >
          忽略
        </button>
      </div>
    </div>
  );
}
