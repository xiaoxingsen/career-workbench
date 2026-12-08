'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('button, a, textarea, select, [contenteditable="true"]')) return true;
  const input = target.closest('input');
  if (input && !input.hasAttribute('data-drag-select')) return true;
  return false;
}

export function useDragMultiSelect(orderedIds: string[], enabled = true) {
  const [rawSelected, setRawSelected] = useState<Set<string>>(() => new Set());
  const [isDragging, setIsDragging] = useState(false);

  const orderedRef = useRef<string[]>(orderedIds);
  useEffect(() => {
    orderedRef.current = orderedIds;
  }, [orderedIds]);

  const anchorIdRef = useRef<string | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    pendingRowDrag: boolean;
    startId: string;
    mode: 'add' | 'remove';
    baseSelection: Set<string>;
  } | null>(null);

  const orderedSet = useMemo(() => new Set(orderedIds), [orderedIds]);
  const selectedIds = useMemo(
    () => orderedIds.filter((id) => rawSelected.has(id)),
    [orderedIds, rawSelected],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const applyRange = useCallback((startId: string, endId: string, mode: 'add' | 'remove', base: Set<string>) => {
    const list = orderedRef.current;
    const i1 = list.indexOf(startId);
    const i2 = list.indexOf(endId);
    if (i1 < 0 || i2 < 0) return;
    const from = Math.min(i1, i2);
    const to = Math.max(i1, i2);
    const next = new Set(base);
    for (let i = from; i <= to; i += 1) {
      if (mode === 'add') next.add(list[i]);
      else next.delete(list[i]);
    }
    setRawSelected(next);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onPointerUp = () => {
      if (dragStateRef.current?.active) {
        setIsDragging(false);
      }
      dragStateRef.current = null;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRawSelected(new Set());
        anchorIdRef.current = null;
      }
    };
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      onPointerUp();
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [enabled]);

  const toggleOne = useCallback(
    (id: string, shiftKey = false) => {
      const list = orderedRef.current;
      if (shiftKey && anchorIdRef.current && orderedSet.has(anchorIdRef.current)) {
        const a = list.indexOf(anchorIdRef.current);
        const b = list.indexOf(id);
        if (a >= 0 && b >= 0) {
          const from = Math.min(a, b);
          const to = Math.max(a, b);
          setRawSelected((prev) => {
            const next = new Set(prev);
            for (let i = from; i <= to; i += 1) next.add(list[i]);
            return next;
          });
          return;
        }
      }
      anchorIdRef.current = id;
      setRawSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [orderedSet],
  );

  const toggleGroup = useCallback((groupIds: string[]) => {
    const clean = groupIds.filter((id) => orderedSet.has(id));
    if (clean.length === 0) return;
    setRawSelected((prev) => {
      const allIn = clean.every((id) => prev.has(id));
      const next = new Set(prev);
      for (const id of clean) {
        if (allIn) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, [orderedSet]);

  const selectAll = useCallback(() => {
    setRawSelected(new Set(orderedRef.current));
  }, []);

  const invertSelection = useCallback(() => {
    setRawSelected((prev) => {
      const next = new Set<string>();
      for (const id of orderedRef.current) {
        if (!prev.has(id)) next.add(id);
      }
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    setRawSelected(new Set());
    anchorIdRef.current = null;
  }, []);

  const getRowProps = useCallback(
    (id: string) => ({
      onPointerDown: (e: React.PointerEvent) => {
        if (e.button !== 0 || isInteractiveControl(e.target)) return;
        const onGutter =
          e.target instanceof Element && Boolean(e.target.closest('[data-drag-select="true"]'));
        const currentlySelected = selectedSet.has(id);
        dragStateRef.current = {
          active: onGutter,
          pendingRowDrag: !onGutter,
          startId: id,
          mode: onGutter && currentlySelected ? 'remove' : 'add',
          baseSelection: new Set(selectedSet),
        };
        if (onGutter) {
          setIsDragging(true);
          anchorIdRef.current = id;
        }
      },
      onPointerEnter: () => {
        const st = dragStateRef.current;
        if (!st) return;
        if (st.pendingRowDrag && id !== st.startId) {
          st.active = true;
          st.pendingRowDrag = false;
          setIsDragging(true);
          anchorIdRef.current = st.startId;
        }
        if (st.active) {
          applyRange(st.startId, id, st.mode, st.baseSelection);
        }
      },
    }),
    [applyRange, selectedSet],
  );

  return {
    selectedIds,
    selectedSet,
    isDragging,
    toggleOne,
    toggleGroup,
    selectAll,
    invertSelection,
    clear,
    getRowProps,
  };
}
