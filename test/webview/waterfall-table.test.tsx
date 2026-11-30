import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLayoutEffect } from 'react';
import type { RowProjection } from '../../src/shared/types';
import { recordRefKey } from '../../src/webview/record-identity';
import { buildPageWaterfall } from '../../src/webview/features/record-query/waterfall-model';
import { resolveWaterfallFocus } from '../../src/webview/features/record-query/waterfall-focus';
import { useWaterfallTable, waterfallTableGeometry, type WaterfallTableBinding } from '../../src/webview/features/record-query/use-waterfall-table';

const hooks = vi.hoisted(() => ({ cursor: 0, refs: [] as Array<{ current: unknown }> }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useLayoutEffect: vi.fn(),
  useRef: <T,>(initial: T): { current: T } => {
    const index = hooks.cursor++; hooks.refs[index] ??= { current: initial }; return hooks.refs[index] as { current: T };
  } }));
const rows: RowProjection[] = Array.from({ length: 20 }, (_, index) => ({ ref: { generation: 'g', ordinal: String(index),
  byteStart: String(index * 3), byteEndExclusive: String(index * 3 + 2), contentByteLength: '2', delimiterByteLength: 1,
  parseState: 'valid' }, cells: [], genericSummary: 'synthetic' }));
const model = buildPageWaterfall({ scope: { documentId: 'doc', readerKey: 'reader', generation: 'g', profileId: 'generic', acceptedRowsRevision: 1 }, rows });
const rect = (top: number, height: number) => ({ top, bottom: top + height, height, width: 400, left: 0, right: 400 });

function fixture() {
  const ownerDocument = Object.assign(new EventTarget(), { hidden: false });
  const grid = Object.assign(new EventTarget(), { ownerDocument, clientWidth: 400, clientHeight: 120, clientTop: 0, scrollTop: 15,
    getClientRects: () => [rect(0, 120)], getBoundingClientRect: () => rect(0, 120),
    querySelectorAll: (): Array<{ dataset: { waterfallRowIndex: string; waterfallRef: string }; getBoundingClientRect: () => ReturnType<typeof rect> }> =>
      [0, 1, 2, 3, 4, 19].map(index => ({
      dataset: { waterfallRowIndex: String(index), waterfallRef: recordRefKey(rows[index]!.ref) },
      getBoundingClientRect: () => rect(30 + index * 30 - grid.scrollTop, 30),
    })) });
  const binding: WaterfallTableBinding = { model, scopeKey: model.scopeKey, modelKey: model.modelKey,
    focus: null, scrollIntent: null, onVisibleRowsChange: vi.fn(), onUserInput: vi.fn() };
  const options = { binding, rows, heights: undefined, loading: false, revealPending: false, viewportRevision: 0,
    grid: { current: grid as unknown as HTMLDivElement }, header: { current: { getBoundingClientRect: () => rect(0, 30) } as unknown as HTMLDivElement },
    applyIntent: vi.fn() };
  const render = () => { hooks.cursor = 0; vi.mocked(useLayoutEffect).mockClear(); useWaterfallTable(options); };
  return { grid, ownerDocument, binding, options, render };
}

describe('Table-owned waterfall geometry and intent arbitration', () => {
  const frames = new Map<number, FrameRequestCallback>(); let sequence = 0;
  beforeEach(() => {
    hooks.refs = []; hooks.cursor = 0; frames.clear(); sequence = 0;
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++sequence, fn); return sequence; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const flush = () => { const pending = [...frames.values()]; frames.clear(); for (const fn of pending) fn(0); };

  it('uses header-aware fixed and conversation geometry and rejects invalid or zero viewport input', () => {
    expect(waterfallTableGeometry('s', rows.slice(0, 3), 15, 100)?.viewport).toEqual({ start: 45, end: 115 });
    expect(waterfallTableGeometry('s', rows.slice(0, 3), 0, 150, [40, 70, 90])?.rows)
      .toEqual([{ start: 30, end: 70 }, { start: 70, end: 140 }, { start: 140, end: 230 }]);
    for (const [top, height] of [[0, 0], [0, 30], [-1, 100], [Number.NaN, 100]]) {
      expect(waterfallTableGeometry('s', rows, top!, height!)).toBeNull();
    }
    expect(waterfallTableGeometry('s', rows, 0, 120, [Number.NaN])).toBeNull();
    const expanded = waterfallTableGeometry('s', rows.slice(0, 2), 15, 150, undefined, 78)!;
    expect(expanded.rows).toEqual([{ start: 78, end: 108 }, { start: 108, end: 138 }]);
    expect(expanded.viewport).toEqual({ start: 93, end: 165 });
  });

  it('rAF-coalesces actual partial visibility, excluding overscan and the pinned remote row', () => {
    const f = fixture(); f.render(); const cleanup = vi.mocked(useLayoutEffect).mock.calls[0]![0]();
    expect(f.binding.onVisibleRowsChange).not.toHaveBeenCalled();
    f.grid.dispatchEvent(new Event('scroll')); f.grid.dispatchEvent(new Event('scroll'));
    expect(frames.size).toBe(1); flush();
    expect(f.binding.onVisibleRowsChange).toHaveBeenCalledOnce();
    expect(vi.mocked(f.binding.onVisibleRowsChange).mock.calls[0]![0].refs.map(ref => ref.ordinal)).toEqual(['0', '1', '2', '3']);
    f.grid.clientWidth = 0; window.dispatchEvent(new Event('resize')); flush();
    expect(f.binding.onVisibleRowsChange).toHaveBeenCalledOnce();
    expect(f.binding.onUserInput).toHaveBeenCalledOnce();
    if (typeof cleanup === 'function') cleanup();
  });

  it('retires queued callbacks at cleanup and never emits an empty data page when hidden', () => {
    const f = fixture(); f.render(); const cleanup = vi.mocked(useLayoutEffect).mock.calls[0]![0]();
    const stale = [...frames.values()][0]!;
    f.ownerDocument.hidden = true; f.ownerDocument.dispatchEvent(new Event('visibilitychange'));
    flush(); expect(f.binding.onVisibleRowsChange).not.toHaveBeenCalled();
    if (typeof cleanup === 'function') cleanup(); stale(0);
    expect(f.binding.onVisibleRowsChange).not.toHaveBeenCalled();
  });

  it.each(['model', 'rows', 'heights', 'loading'] as const)('retires a queued observation when a render replaces %s before effect cleanup', kind => {
    const f = fixture(); f.render(); const cleanup = vi.mocked(useLayoutEffect).mock.calls[0]![0]();
    const stale = [...frames.values()][0]!;
    const next = { ...f.options,
      binding: kind === 'model' ? { ...f.binding, modelKey: 'replacement' } : f.binding,
      rows: kind === 'rows' ? [...rows] : rows,
      heights: kind === 'heights' ? rows.map(() => 35) : undefined,
      loading: kind === 'loading',
    };
    hooks.cursor = 0; useWaterfallTable(next);
    stale(0);
    expect(f.binding.onVisibleRowsChange).not.toHaveBeenCalled();
    if (typeof cleanup === 'function') cleanup();
  });

  it('accepts an exact activation once, marks fully visible selection without scrolling, and rejects a wrong byte range', () => {
    const f = fixture();
    const intent = { id: 1, scopeKey: model.scopeKey, modelKey: model.modelKey, targetRef: rows[1]!.ref,
      align: 'center' as const, behavior: 'auto' as const, reason: 'chart-record-activation' as const };
    f.options.binding = { ...f.binding, scrollIntent: intent };
    f.render(); vi.mocked(useLayoutEffect).mock.calls[1]![0]();
    expect(f.options.applyIntent).toHaveBeenCalledExactlyOnceWith(intent, 1, false);
    f.render(); vi.mocked(useLayoutEffect).mock.calls[1]![0](); expect(f.options.applyIntent).toHaveBeenCalledOnce();
    f.options.binding = { ...f.binding, scrollIntent: { ...intent, id: 2, targetRef: { ...intent.targetRef, byteStart: '999' } } };
    f.render(); vi.mocked(useLayoutEffect).mock.calls[1]![0](); expect(f.options.applyIntent).toHaveBeenCalledOnce();
  });

  it('gives Host reveal priority and retires its superseded chart intent permanently', () => {
    const f = fixture();
    f.options.binding = { ...f.binding, scrollIntent: { id: 3, scopeKey: model.scopeKey, modelKey: model.modelKey,
      targetRef: rows[15]!.ref, align: 'center', behavior: 'auto', reason: 'chart-record-activation' } };
    f.options.revealPending = true; f.render(); vi.mocked(useLayoutEffect).mock.calls[1]![0]();
    f.options.revealPending = false; f.render(); vi.mocked(useLayoutEffect).mock.calls[1]![0]();
    expect(f.options.applyIntent).not.toHaveBeenCalled();
  });

  it('replans a brush against the resized viewport and respects displayed order', () => {
    const f = fixture();
    f.grid.clientHeight = 90;
    f.options.binding = { ...f.binding, focus: resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 9, end: 14 } }),
      scrollIntent: { id: 4, scopeKey: model.scopeKey, modelKey: model.modelKey, targetRef: rows[11]!.ref,
        align: 'center', behavior: 'auto', reason: 'brush-commit' } };
    f.render(); vi.mocked(useLayoutEffect).mock.calls[1]![0]();
    expect(f.options.applyIntent).toHaveBeenCalledOnce();
    expect(f.options.applyIntent.mock.calls[0]![0]).toMatchObject({ targetRef: rows[8]!.ref, align: 'start' });
  });
});
