'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '@/lib/utils';

interface ResizableSplitHandleProps {
  orientation: 'vertical' | 'horizontal';
  onDragDelta: (deltaPx: number) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onReset?: () => void;
  onStep?: (direction: -1 | 1) => void;
  ariaLabel: string;
  title?: string;
  className?: string;
}

/**
 * Interactive drag splitter for horizontal or vertical workspace dividers.
 * Supports smooth pointer dragging, double-click reset, and arrow-key adjustments.
 */
export function ResizableSplitHandle({
  orientation,
  onDragDelta,
  onDragStart,
  onDragEnd,
  onReset,
  onStep,
  ariaLabel,
  title,
  className,
}: ResizableSplitHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef(0);
  const cleanupRef = useRef<(() => void) | null>(null);

  const onDragDeltaRef = useRef(onDragDelta);
  const onDragStartRef = useRef(onDragStart);
  const onDragEndRef = useRef(onDragEnd);
  onDragDeltaRef.current = onDragDelta;
  onDragStartRef.current = onDragStart;
  onDragEndRef.current = onDragEnd;

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    cleanupRef.current?.();

    const isVertical = orientation === 'vertical';
    lastPosRef.current = isVertical ? e.clientX : e.clientY;
    setDragging(true);
    onDragStartRef.current?.();

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = isVertical ? 'col-resize' : 'row-resize';

    const handleMove = (ev: PointerEvent) => {
      const nextPos = isVertical ? ev.clientX : ev.clientY;
      const delta = nextPos - lastPosRef.current;
      if (delta !== 0) {
        lastPosRef.current = nextPos;
        onDragDeltaRef.current(delta);
      }
    };

    const finishDrag = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      setDragging(false);
      cleanupRef.current = null;
      onDragEndRef.current?.();
    };

    cleanupRef.current = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      cleanupRef.current = null;
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  };

  const isVertical = orientation === 'vertical';

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={ariaLabel}
      title={title ?? (isVertical ? '左右拖拽调节宽度 · 双击重置' : '上下拖拽调节高度 · 双击重置')}
      onPointerDown={handlePointerDown}
      onDoubleClick={() => onReset?.()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onReset?.();
          return;
        }
        if (isVertical && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault();
          onStep?.(e.key === 'ArrowLeft' ? -1 : 1);
        } else if (!isVertical && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          onStep?.(e.key === 'ArrowUp' ? -1 : 1);
        }
      }}
      className={cn(
        'group relative z-10 flex shrink-0 touch-none select-none items-center justify-center transition-colors focus:outline-none',
        isVertical
          ? 'w-2.5 cursor-col-resize hover:bg-brand/10'
          : 'h-2.5 w-full cursor-row-resize hover:bg-brand/10',
        dragging && 'bg-brand/15',
        className,
      )}
    >
      <span
        className={cn(
          'rounded-full transition-colors',
          isVertical ? 'h-9 w-1' : 'h-1 w-10',
          dragging
            ? 'bg-brand'
            : 'bg-border group-hover:bg-brand/75 group-focus-visible:bg-brand',
        )}
      />
    </div>
  );
}
