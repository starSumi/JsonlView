import { useLayoutEffect, useRef } from 'react';
import type React from 'react';
import { queryStudioGeometry, type QueryStudioPoint } from './query-studio-placement';

interface QueryStudioPlacementOptions {
  readonly enabled: boolean;
  readonly maximized: boolean;
  readonly size: { readonly width: number; readonly height: number };
  readonly studioRef: React.RefObject<HTMLElement | null>;
  readonly canvasRef: React.RefObject<HTMLElement | null> | undefined;
}

/** Presentation only: no query, cancellation, source or persistence effects. */
export function useQueryStudioPlacement({ enabled, maximized, size, studioRef, canvasRef }: QueryStudioPlacementOptions) {
  const pointRef = useRef<QueryStudioPoint>({ x: 8, y: 8 });
  const dragRef = useRef<{ pointerId: number; target: HTMLElement; x: number; y: number; point: QueryStudioPoint } | undefined>(undefined);
  const updateRef = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    if (!enabled) return;
    const panel = studioRef.current;
    const canvas = canvasRef?.current;
    if (panel === null || canvas === null || canvas === undefined) return;
    const update = (): void => {
      const rect = canvas.getBoundingClientRect();
      const geometry = queryStudioGeometry(rect, size, pointRef.current, maximized);
      const inset = Math.min(8, Math.max(0, Math.min(rect.width, rect.height) / 2));
      if (!maximized) pointRef.current = { x: geometry.x, y: geometry.y };
      panel.style.setProperty('--query-studio-anchor-left', `${geometry.left}px`);
      panel.style.setProperty('--query-studio-anchor-top', `${geometry.top}px`);
      panel.style.setProperty('--query-studio-available-width', `${Math.max(0, rect.width - geometry.x - inset)}px`);
      panel.style.setProperty('--query-studio-available-height', `${Math.max(0, rect.height - geometry.y - inset)}px`);
    };
    updateRef.current = update;
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(canvas);
    window.addEventListener('resize', update, { passive: true });
    window.addEventListener('scroll', update, { capture: true, passive: true });
    return () => {
      updateRef.current = () => {};
      observer?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, { capture: true });
      const drag = dragRef.current;
      dragRef.current = undefined;
      if (drag?.target.hasPointerCapture?.(drag.pointerId)) drag.target.releasePointerCapture(drag.pointerId);
    };
  }, [canvasRef, enabled, maximized, size, studioRef]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!enabled || maximized || !event.isPrimary || event.button !== 0 || dragRef.current !== undefined) return;
    const control = event.target instanceof Element
      ? event.target.closest('button, input, select, textarea, a, [contenteditable]') : null;
    if (control !== null && !control.classList.contains('query-studio-drag-handle')) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, target: event.currentTarget,
      x: event.clientX, y: event.clientY, point: pointRef.current };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === undefined || drag.pointerId !== event.pointerId) return;
    pointRef.current = { x: drag.point.x + event.clientX - drag.x, y: drag.point.y + event.clientY - drag.y };
    updateRef.current();
  };
  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = undefined;
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!enabled || maximized || event.nativeEvent.isComposing) return;
    const step = event.shiftKey ? 64 : 16;
    const delta = event.key === 'ArrowLeft' ? { x: -step, y: 0 } : event.key === 'ArrowRight' ? { x: step, y: 0 }
      : event.key === 'ArrowUp' ? { x: 0, y: -step } : event.key === 'ArrowDown' ? { x: 0, y: step } : undefined;
    if (delta === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    pointRef.current = { x: pointRef.current.x + delta.x, y: pointRef.current.y + delta.y };
    updateRef.current();
  };
  return { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd,
    onLostPointerCapture: onPointerEnd, onKeyDown };
}
