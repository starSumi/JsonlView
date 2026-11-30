import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { RecordRef, RowProjection } from '@shared/types';
import { recordRefKey, sameRecordRef } from '@webview/record-identity';
import type { WaterfallFocus, WaterfallScrollGeometry, WaterfallScrollIntent, WaterfallVisibleRows } from './waterfall-focus';
import { GRID_HEADER_HEIGHT, GRID_ROW_HEIGHT } from './viewport-anchor';
import { planWaterfallScroll } from './waterfall-focus';
import type { PageWaterfallModel } from './waterfall-model';

export interface WaterfallTableObservation extends WaterfallVisibleRows { readonly geometry: WaterfallScrollGeometry }
export interface WaterfallTableBinding {
  readonly model: PageWaterfallModel | null;
  readonly scopeKey: string | undefined;
  readonly modelKey: string | undefined;
  readonly focus: WaterfallFocus | null;
  readonly scrollIntent: WaterfallScrollIntent | null;
  readonly onVisibleRowsChange: (observation: WaterfallTableObservation) => void;
  readonly onUserInput: () => void;
}

/** Table-owned geometry; extra virtual rows and pinned active rows never imply visibility. */
export function waterfallTableGeometry(scopeKey: string, rows: readonly RowProjection[], scrollTop: number,
  clientHeight: number, heights?: readonly number[], headerHeight = GRID_HEADER_HEIGHT): WaterfallScrollGeometry | null {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(clientHeight) || !Number.isFinite(headerHeight)
    || scrollTop < 0 || headerHeight < 0 || clientHeight <= headerHeight) return null;
  let start = headerHeight;
  const geometry = rows.map((_, index) => {
    const end = start + (heights?.[index] ?? GRID_ROW_HEIGHT);
    const row = { start, end }; start = end; return row;
  });
  if (geometry.some(row => !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end <= row.start)) return null;
  return { scopeKey, viewport: { start: scrollTop + headerHeight, end: scrollTop + clientHeight }, rows: geometry };
}

interface Options {
  readonly binding: WaterfallTableBinding | undefined;
  readonly rows: readonly RowProjection[];
  readonly heights: readonly number[] | undefined;
  readonly loading: boolean;
  readonly revealPending: boolean;
  readonly viewportRevision: number;
  readonly grid: RefObject<HTMLDivElement | null>;
  readonly header: RefObject<HTMLDivElement | null>;
  /** Delegates to the existing Table virtualizer; this helper has no scroll engine. */
  readonly applyIntent: (intent: WaterfallScrollIntent, index: number, scroll: boolean) => void;
}

function measured(options: Options): { grid: HTMLDivElement; geometry: WaterfallScrollGeometry } | null {
  const grid = options.grid.current;
  const scopeKey = options.binding?.scopeKey;
  if (!grid || !scopeKey || options.loading || grid.ownerDocument.hidden || grid.clientWidth <= 0
    || grid.clientHeight <= 0 || grid.getClientRects().length === 0) return null;
  const headerHeight = options.header.current?.getBoundingClientRect().height ?? GRID_HEADER_HEIGHT;
  const geometry = waterfallTableGeometry(scopeKey, options.rows, grid.scrollTop, grid.clientHeight, options.heights, headerHeight);
  return geometry ? { grid, geometry } : null;
}

/** Shares the Table's lifetime and yields callbacks only after layout, at most once per frame. */
export function useWaterfallTable(options: Options): void {
  const current = useRef(options); current.current = options;
  const consumed = useRef<{ binding: string; id: number } | undefined>(undefined);
  const scopeKey = options.binding?.scopeKey;
  const modelKey = options.binding?.modelKey;
  const intent = options.binding?.scrollIntent;
  useLayoutEffect(() => {
    const grid = options.grid.current;
    if (!grid || !scopeKey) return;
    let frame: number | undefined;
    let live = true;
    const report = () => {
      frame = undefined;
      const latest = current.current;
      // A retired geometry subscription cannot publish through the latest binding.
      if (!live || latest.binding?.scopeKey !== scopeKey || latest.binding.modelKey !== modelKey
        || latest.rows !== options.rows || latest.heights !== options.heights || latest.loading !== options.loading) return;
      const value = measured(latest);
      if (!value) return;
      const bounds = grid.getBoundingClientRect();
      const top = bounds.top + grid.clientTop + (latest.header.current?.getBoundingClientRect().height ?? GRID_HEADER_HEIGHT);
      const bottom = bounds.top + grid.clientTop + grid.clientHeight;
      const refs: RecordRef[] = [];
      for (const element of grid.querySelectorAll<HTMLElement>('[data-waterfall-row-index]')) {
        const index = Number(element.dataset.waterfallRowIndex);
        const row = latest.rows[index];
        if (!Number.isSafeInteger(index) || !row || element.dataset.waterfallRef !== recordRefKey(row.ref)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > top && rect.top < bottom) refs.push(row.ref);
      }
      latest.binding?.onVisibleRowsChange({ scopeKey, refs, geometry: value.geometry });
    };
    const schedule = () => { if (live && frame === undefined && !grid.ownerDocument.hidden) frame = requestAnimationFrame(report); };
    const userInput = () => { current.current.binding?.onUserInput(); };
    const visibility = () => {
      if (grid.ownerDocument.hidden) {
        userInput(); if (frame !== undefined) cancelAnimationFrame(frame); frame = undefined;
      } else schedule();
    };
    const resize = () => { if (!measured(current.current)) userInput(); schedule(); };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize);
    observer?.observe(grid);
    if (options.header.current) observer?.observe(options.header.current);
    grid.addEventListener('scroll', schedule, { passive: true });
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) grid.addEventListener(type, userInput, { capture: true, passive: true });
    grid.ownerDocument.addEventListener('visibilitychange', visibility);
    window.addEventListener('resize', resize);
    schedule();
    return () => {
      live = false; observer?.disconnect(); if (frame !== undefined) cancelAnimationFrame(frame);
      grid.removeEventListener('scroll', schedule);
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) grid.removeEventListener(type, userInput, true);
      grid.ownerDocument.removeEventListener('visibilitychange', visibility); window.removeEventListener('resize', resize);
    };
  }, [scopeKey, modelKey, options.rows, options.heights, options.loading, options.grid, options.header]);

  useLayoutEffect(() => {
    if (!intent || !scopeKey || !modelKey || (consumed.current?.binding === modelKey && consumed.current.id === intent.id)) return;
    consumed.current = { binding: modelKey, id: intent.id };
    const latest = current.current;
    if (latest.loading !== options.loading || latest.revealPending !== options.revealPending
      || latest.viewportRevision !== options.viewportRevision) return;
    if (latest.revealPending || latest.loading || intent.scopeKey !== scopeKey || intent.modelKey !== modelKey) return;
    const value = measured(latest);
    if (!value) return;
    // Recheck the brush plan against current measured geometry, including a resize before this commit.
    const plan = intent.reason === 'brush-commit' && latest.binding?.model
      ? planWaterfallScroll(latest.binding.model, latest.rows, latest.binding.focus, value.geometry) : undefined;
    if (plan === null) return;
    const acceptedIntent = plan === undefined ? intent : { ...intent, targetRef: plan.targetRef, align: plan.align };
    const index = latest.rows.findIndex(row => sameRecordRef(row.ref, acceptedIntent.targetRef));
    const row = value.geometry.rows[index];
    if (!row) return;
    const visible = row.start >= value.geometry.viewport.start && row.end <= value.geometry.viewport.end;
    latest.applyIntent(acceptedIntent, index, !visible);
  }, [intent, scopeKey, modelKey, options.loading, options.revealPending, options.viewportRevision]);
}
