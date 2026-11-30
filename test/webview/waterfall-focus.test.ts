import { describe, expect, it } from 'vitest';
import { keyPath } from '../../src/shared/types';
import type { AgentTimingProjectionV1, RowProjection } from '../../src/shared/types';
import { buildPageWaterfall, waterfallRefKey } from '../../src/webview/features/record-query/waterfall-model';
import { planWaterfallScroll, resolveVisibleWaterfallSpans, resolveWaterfallFocus } from '../../src/webview/features/record-query/waterfall-focus';

const scope = { documentId: 'doc', readerKey: 'reader', generation: 'g', profileId: 'generic', acceptedRowsRevision: 1 };
function row(ordinal: number, start?: number, end?: number): RowProjection {
  const absolute = (value: number): string => String(BigInt(value) * 1_000_000n);
  const timing: AgentTimingProjectionV1 | undefined = start === undefined ? undefined : end === undefined
    ? { version: 1, scope: 'event', measurement: { kind: 'point', clock: 'unix', atUnixNs: absolute(start), role: 'event' },
      evidence: [{ metric: 'at', path: keyPath('at'), unit: 'unix-ns' }] }
    : { version: 1, scope: 'operation', measurement: { kind: 'interval', clock: 'unix', startUnixNs: absolute(start), endUnixNs: absolute(end),
      durationNs: absolute(end - start), basis: 'source-start-end' },
      evidence: [{ metric: 'start', path: keyPath('start'), unit: 'unix-ns' }, { metric: 'end', path: keyPath('end'), unit: 'unix-ns' }] };
  return { ref: { generation: 'g', ordinal: String(ordinal), byteStart: String(ordinal * 2), byteEndExclusive: String(ordinal * 2 + 1),
    contentByteLength: '1', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: `row ${ordinal}`,
    profile: { profileId: 'generic', eventKind: 'message', summary: 'event', confidence: 'source', evidence: [], ...(timing === undefined ? {} : { timing }) } };
}

describe('waterfall focus, visible refs and local scroll planning', () => {
  it('distinguishes no brush from zero hits, keeping unknown refs separate from known outside', () => {
    const rows = [row(0, 0, 10), row(1, 40, 50), row(2, 60), row(3)];
    const model = buildPageWaterfall({ scope, rows, requestedMode: 'actual' });
    expect(resolveWaterfallFocus(model, null)).toBeNull();
    const focus = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 20, end: 30 } })!;
    expect(focus.inside.size).toBe(0);
    expect(focus.knownOutside).toEqual(new Set(rows.slice(0, 3).map((item) => waterfallRefKey(model.scopeKey, item.ref))));
    expect(focus.unknown).toEqual(new Set([waterfallRefKey(model.scopeKey, rows[3]!.ref)]));
    const sequence = buildPageWaterfall({ scope, rows, requestedMode: 'sequence' });
    expect(resolveWaterfallFocus(sequence, { modelKey: sequence.modelKey, range: { start: 3.1, end: 3.9 } })!.unknown.size).toBe(0);
  });

  it('uses closed semantic intersections at a compressed boundary, including points, without pixel widening', () => {
    const rows = [row(0, 1000, 1100), row(1, 1050, 1200), row(2, 2000, 2050), row(3, 1500)];
    const model = buildPageWaterfall({ scope, rows });
    const focus = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 200, end: 200 } })!;
    expect(focus.inside).toEqual(new Set(rows.slice(1).map((item) => waterfallRefKey(model.scopeKey, item.ref))));
    const narrow = buildPageWaterfall({ scope, rows: [row(0, 0, 100), row(1, 50)], requestedMode: 'actual' });
    expect(resolveWaterfallFocus(narrow, { modelKey: narrow.modelKey, range: { start: 49.999, end: 49.999 } })!.inside)
      .not.toContain(waterfallRefKey(narrow.scopeKey, narrow.nodes[1]!.ref));
  });

  it('matches a direct row-by-row closed-interval oracle for forward and reverse brushes', () => {
    const ranges = [{ start: 0, end: 1 }, { start: 1, end: 1 }, { start: 1, end: 9 }, { start: 20, end: 50 },
      { start: 21, end: 22 }, { start: 40, end: 60 }];
    const rows = ranges.map((range, index) => row(index, range.start, range.end));
    const model = buildPageWaterfall({ scope, rows, requestedMode: 'actual' });
    for (let a = -4; a <= 64; a += 3) for (let b = -2; b <= 64; b += 5) {
      const left = Math.max(0, Math.min(60, Math.min(a, b)));
      const right = Math.max(0, Math.min(60, Math.max(a, b)));
      // This oracle reads only the frozen input intervals, never projected production spans.
      const expected = rows.filter((_item, index) => ranges[index]!.start <= right && ranges[index]!.end >= left)
        .map((item) => waterfallRefKey(model.scopeKey, item.ref));
      const focus = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: a, end: b } })!;
      expect(focus.inside).toEqual(new Set(expected));
      expect(focus.inside.size + focus.knownOutside.size).toBe(rows.length);
    }
  });

  it('focuses both complete tool refs and highlights a pair when either member is truly visible', () => {
    const call = row(1, 10);
    const result = row(2, 20);
    [call, result].forEach((item, index) => {
      item.profile!.profileId = 'codex-rollout';
      item.profile!.eventKind = index === 0 ? 'tool_call' : 'tool_result';
      item.profile!.sessionId = 'session';
      item.profile!.turnId = 'turn';
      item.profile!.toolCallId = 'call';
      item.profile!.evidence = [{ field: 'toolCallId', path: keyPath('payload', 'call_id') }];
    });
    const model = buildPageWaterfall({ scope, rows: [result, call] });
    const focus = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 5, end: 5 } })!;
    expect(focus.inside).toEqual(new Set([call, result].map((item) => waterfallRefKey(model.scopeKey, item.ref))));
    for (const item of [call, result]) expect(resolveVisibleWaterfallSpans(model, { scopeKey: model.scopeKey, refs: [item.ref] }))
      .toEqual(new Set([model.spans[0]!.id]));
    expect(resolveVisibleWaterfallSpans(model, { scopeKey: 'old', refs: [call.ref] }).size).toBe(0);
    const relocated = { ...call.ref, byteStart: '999', byteEndExclusive: '1000' };
    expect(resolveVisibleWaterfallSpans(model, { scopeKey: model.scopeKey, refs: [relocated] }).size).toBe(0);
  });

  it('drops stale model callbacks after same-generation page acceptance or mode changes', () => {
    const rows = [row(1, 0, 100)];
    const old = buildPageWaterfall({ scope, rows });
    const current = buildPageWaterfall({ scope: { ...scope, acceptedRowsRevision: 2 }, rows });
    expect(resolveWaterfallFocus(current, { modelKey: old.modelKey, range: old.domain })).toBeNull();
    const sequence = buildPageWaterfall({ scope, rows, requestedMode: 'sequence' });
    expect(resolveWaterfallFocus(sequence, { modelKey: old.modelKey, range: old.domain })).toBeNull();
    expect(resolveWaterfallFocus(old, { modelKey: old.modelKey, range: { start: Number.NaN, end: 10 } })).toBeNull();
  });

  it('selects scroll targets in current display order using actual conversation geometry', () => {
    const rows = [row(5), row(2), row(100), row(1)];
    const model = buildPageWaterfall({ scope, rows });
    const focus = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 1.1, end: 2.9 } });
    const geometry = { scopeKey: model.scopeKey, viewport: { start: 0, end: 40 },
      rows: [{ start: 0, end: 12 }, { start: 12, end: 42 }, { start: 42, end: 52 }, { start: 52, end: 72 }] };
    expect(planWaterfallScroll(model, rows, focus, geometry)).toEqual({ targetRef: rows[2]!.ref, index: 2, align: 'center', behavior: 'auto' });
    expect(planWaterfallScroll(model, rows, focus, { ...geometry, viewport: { start: 0, end: 15 } }))
      .toEqual({ targetRef: rows[1]!.ref, index: 1, align: 'start', behavior: 'auto' });
    const single = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 2.1, end: 2.9 } });
    expect(planWaterfallScroll(model, rows, single, { ...geometry, viewport: { start: 40, end: 60 } })).toBeNull();
  });

  it('does not plan a scroll for empty, stale, hidden, reordered, relocated or invalid row geometry', () => {
    const rows = [row(1), row(2)];
    const model = buildPageWaterfall({ scope, rows });
    const focus = resolveWaterfallFocus(model, { modelKey: model.modelKey, range: { start: 0, end: 1 } });
    const geometry = { scopeKey: model.scopeKey, viewport: { start: 30, end: 40 }, rows: [{ start: 0, end: 10 }, { start: 10, end: 20 }] };
    expect(planWaterfallScroll(model, rows, null, geometry)).toBeNull();
    expect(planWaterfallScroll(model, rows, { ...focus!, inside: new Set() }, geometry)).toBeNull();
    expect(planWaterfallScroll(model, rows, focus, { ...geometry, scopeKey: 'old' })).toBeNull();
    expect(planWaterfallScroll(model, rows, focus, { ...geometry, viewport: { start: 0, end: 0 } })).toBeNull();
    expect(planWaterfallScroll(model, rows, focus, { ...geometry, rows: [{ start: 0, end: 10 }, { start: 9, end: 20 }] })).toBeNull();
    expect(planWaterfallScroll(model, [...rows].reverse(), focus, geometry)).toBeNull();
    expect(planWaterfallScroll(model, [{ ref: { ...rows[0]!.ref, byteStart: '9', byteEndExclusive: '10' } }, rows[1]!], focus, geometry)).toBeNull();
    expect(planWaterfallScroll(model, rows, { ...focus!, modelKey: 'old' }, geometry)).toBeNull();
  });
});
