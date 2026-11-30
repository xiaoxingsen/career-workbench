'use client';

import { useEffect, useState } from 'react';
import { useResumeStore } from '@/stores/resume-store';

/**
 * Prevents accidental data loss when the user closes or switches away from a
 * career workbench or resume editor window with unsaved edits:
 * - flushes pending saves on `visibilitychange` (tab/window switch or minimize)
 * - triggers browser/Electron `beforeunload` warning when dirty or actively saving
 * - surfaces an inline banner if the last background save failed
 */
export function UnsavedGuard() {
  const isDirty = useResumeStore((s) => s.isDirty);
  const isSaving = useResumeStore((s) => s.isSaving);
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
      if (state.isDirty || state.isSaving) {
        void state.flushSave();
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
    <div className="mx-auto mb-3 flex max-w-6xl items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
      <span>
        自动保存未能成功（{lastSaveError}），简历内容仍保留在当前页面中，请点击右侧重试保存后再关闭窗口。
      </span>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => void useResumeStore.getState().flushSave()}
          className="rounded border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-800 hover:bg-rose-100"
        >
          立即重试保存
        </button>
        <button
          type="button"
          onClick={() => setDismissedError(true)}
          className="text-rose-500 hover:text-rose-800"
        >
          忽略
        </button>
      </div>
    </div>
  );
}
