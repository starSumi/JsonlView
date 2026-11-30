import { describe, expect, it } from 'vitest';
import { keyPath } from '../../src/shared/types';
import type { AgentTimingProjectionV1, RowProjection } from '../../src/shared/types';
import { buildPageWaterfall } from '../../src/webview/features/record-query/waterfall-model';
import { layoutWaterfall, normalizeWaterfallRange } from '../../src/webview/features/record-query/waterfall-layout';

const scope = { documentId: 'doc', readerKey: 'reader', generation: 'g', profileId: 'generic', acceptedRowsRevision: 1 };
const ns = (ms: number): string => String(BigInt(ms) * 1_000_000n);
function timing(start: string, end?: string): AgentTimingProjectionV1 {
  return end === undefined ? { version: 1, scope: 'event', measurement: { kind: 'point', clock: 'unix', role: 'event', atUnixNs: start },
    evidence: [{ metric: 'at', path: keyPath('at'), unit: 'unix-ns' }] }
    : { version: 1, scope: 'operation', measurement: { kind: 'interval', clock: 'unix', startUnixNs: start, endUnixNs: end,
      durationNs: String(BigInt(end) - BigInt(start)), basis: 'source-start-end' },
    evidence: [{ metric: 'start', path: keyPath('start'), unit: 'unix-ns' }, { metric: 'end', path: keyPath('end'), unit: 'unix-ns' }] };
}
function row(index: number, metadata: AgentTimingProjectionV1): RowProjection {
  return { ref: { generation: 'g', ordinal: String(index), byteStart: String(index * 2), byteEndExclusive: String(index * 2 + 1),
    contentByteLength: '1', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: `row ${index}`,
    profile: { profileId: 'generic', eventKind: 'message', actor: 'assistant', summary: `event ${index}`, confidence: 'source', evidence: [], timing: metadata } };
}
const plot = { widthCssPx: 200, heightCssPx: 120, viewBoxWidth: 1000, minimumHitWidthCssPx: 8 };

describe('waterfall domain projection and bounded SVG geometry', () => {
  it('compresses the union once across all lanes, preserving the documented overlaps and gap point', () => {
    const rows = [row(0, timing(ns(1000), ns(1100))), row(1, timing(ns(1050), ns(1200))),
      row(2, timing(ns(2000), ns(2050))), row(3, timing(ns(1500)))];
    rows[0]!.profile!.actor = 'user';
    rows[2]!.profile!.actor = 'tool';
    const actual = buildPageWaterfall({ scope, rows, requestedMode: 'actual' });
    expect(actual.spans.map((span) => span.domain)).toEqual([
      { start: 0, end: 100 }, { start: 50, end: 200 }, { start: 1000, end: 1050 }, { start: 500, end: 500 },
    ]);
    const compressed = buildPageWaterfall({ scope, rows, requestedMode: 'duration' });
    expect(compressed.spans.map((span) => span.domain)).toEqual([
      { start: 0, end: 100 }, { start: 50, end: 200 }, { start: 200, end: 250 }, { start: 200, end: 200 },
    ]);
    expect(compressed.observedDomain.end).toBe(250);
    expect(compressed.spans.reduce((sum, span) => sum + Number(span.durationNs ?? '0') / 1_000_000, 0)).toBe(300);
    expect(actual.observedDomain.end).toBe(1050);
    expect(compressed.spans[3]!.sourceRange).toEqual({ startUnixNs: ns(1500), endUnixNs: ns(1500) });
    expect(compressed.spans[3]!.durationNs).toBeUndefined();
  });

  it('subtracts integer nanoseconds before number conversion, including negative and large origins', () => {
    for (const origin of [1795230000000000001n, -1795230000000000001n, 999999999999999999999000n]) {
      const model = buildPageWaterfall({ scope, rows: [row(0, timing(String(origin), String(origin + 123n)))], requestedMode: 'actual' });
      expect(model.originUnixNs).toBe(String(origin));
      expect(model.spans[0]!.domain).toEqual({ start: 0, end: 0.000123 });
      expect(model.spans[0]!.durationNs).toBe('123');
    }
  });

  it('matches an independent per-tick occupancy oracle on overlapping, adjacent, nested and disconnected intervals', () => {
    // Small integer-ms worlds let the oracle enumerate every tick. It neither sorts nor merges intervals.
    let seed = 0x45ab;
    const next = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let sample = 0; sample < 80; sample += 1) {
      const ranges = [{ start: 0, end: 1 }, ...Array.from({ length: 20 }, () => {
        const start = next() % 80 - 20;
        return { start, end: start + next() % 25 };
      })];
      const lower = Math.min(...ranges.map((range) => range.start));
      const occupiedBefore = (at: number): number => {
        let count = 0;
        for (let tick = lower; tick < at; tick += 1) if (ranges.some((range) => range.start <= tick && tick < range.end)) count += 1;
        return count;
      };
      const points = [-30, -1, 0, 12, 39, 70, 120];
      const rows = [...ranges.map((range, index) => row(index, timing(ns(range.start), ns(range.end)))),
        ...points.map((at, index) => row(ranges.length + index, timing(ns(at))))];
      const model = buildPageWaterfall({ scope, rows, requestedMode: 'duration' });
      expect(model.effectiveMode).toBe('duration');
      for (let index = 0; index < ranges.length; index += 1) {
        const source = ranges[index]!;
        expect(model.spans[index]!.domain).toEqual({ start: occupiedBefore(source.start), end: occupiedBefore(source.end) });
        expect(model.spans[index]!.domain.end - model.spans[index]!.domain.start).toBe(source.end - source.start);
      }
      points.forEach((at, index) => {
        expect(model.spans[ranges.length + index]!.domain).toEqual({ start: occupiedBefore(at), end: occupiedBefore(at) });
      });
      expect(model.observedDomain.end).toBe(occupiedBefore(120));
    }
  });

  it('keeps every one of 500 dense spans accessible with at most three individual tracks and a density band', () => {
    const rows = Array.from({ length: 500 }, (_, index) => row(index, timing(ns(0), ns(100))));
    const model = buildPageWaterfall({ scope, rows });
    const geometry = layoutWaterfall(model, model.domain, plot);
    expect(geometry).toHaveLength(500);
    expect(new Set(geometry.map((item) => item.spanId)).size).toBe(500);
    expect(geometry.slice(0, 4).map((item) => item.track)).toEqual([0, 1, 2, 3]);
    expect(geometry.filter((item) => item.overflowGroupId !== undefined)).toHaveLength(497);
    expect(geometry.every((item) => item.track >= 0 && item.track <= 3)).toBe(true);
    const selected = layoutWaterfall(model, model.domain, { ...plot, selectedSpanId: model.spans[100]!.id });
    expect(selected.at(-1)!.spanId).toBe(model.spans[100]!.id);
    expect(selected.at(-1)!.track).toBe(3);
    expect(model.spans).toHaveLength(500);
  });

  it('reuses tracks at adjacent ends and gives coincident zero-width events a reachable density band', () => {
    const adjacent = buildPageWaterfall({ scope, rows: [row(1, timing(ns(0), ns(1))), row(2, timing(ns(1), ns(2)))] });
    expect(layoutWaterfall(adjacent, adjacent.domain, plot).map((item) => item.track)).toEqual([0, 0]);
    const points = buildPageWaterfall({ scope, rows: Array.from({ length: 10 }, (_, index) => row(index, timing(ns(1)))) });
    expect(layoutWaterfall(points, points.domain, plot).map((item) => item.track)).toEqual([0, 1, 2, 3, 3, 3, 3, 3, 3, 3]);
  });

  it('keeps right-edge points and tiny intervals within the SVG and converts CSS hit widths using the actual container', () => {
    const model = buildPageWaterfall({ scope, rows: [row(1, timing('0', ns(100))), row(2, timing(ns(100))),
      row(3, timing('50000000', '50000001'))], requestedMode: 'actual' });
    const geometry = layoutWaterfall(model, model.domain, plot);
    for (const item of geometry) {
      for (const value of [item.x, item.y, item.width, item.height, item.hitX, item.hitWidth, item.semanticStartX, item.semanticEndX]) expect(Number.isFinite(value)).toBe(true);
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.width).toBeGreaterThan(0);
      expect(item.x + item.width).toBeLessThanOrEqual(plot.viewBoxWidth);
      expect(item.hitX + item.hitWidth).toBeLessThanOrEqual(plot.viewBoxWidth);
      expect(item.y + item.height).toBeLessThanOrEqual(plot.heightCssPx);
    }
    expect(geometry[1]).toMatchObject({ glyph: 'point', semanticStartX: 1000, semanticEndX: 1000, hitWidth: 40 });
    const wider = layoutWaterfall(model, model.domain, { ...plot, widthCssPx: 400 });
    expect(wider[1]!.hitWidth).toBe(20);
    expect(model.spans[2]!.domain.end - model.spans[2]!.domain.start).toBeCloseTo(0.000001, 10);
  });

  it('clips zoomed geometry and phase segments without losing the original operation duration', () => {
    const metadata = timing(ns(0), ns(100));
    const phased: AgentTimingProjectionV1 = { ...metadata, phases: { origin: 'request-start', ttftNs: ns(40), decodingNs: ns(60) },
      evidence: [...metadata.evidence, { metric: 'ttft', path: keyPath('ttft'), unit: 'ns' }, { metric: 'decoding', path: keyPath('decoding'), unit: 'ns' }] };
    const model = buildPageWaterfall({ scope, rows: [row(1, phased), row(2, timing(ns(90)))], requestedMode: 'actual' });
    const geometry = layoutWaterfall(model, { start: 20, end: 70 }, plot);
    expect(geometry).toHaveLength(1);
    expect(geometry[0]).toMatchObject({ x: 0, width: 1000, ttftX: 0, ttftWidth: 400, decodingX: 400, decodingWidth: 600 });
    expect(model.spans[0]!.durationNs).toBe(ns(100));
  });

  it('rejects hidden, zero, nonfinite or excessive plot dimensions and invalid viewports', () => {
    const model = buildPageWaterfall({ scope, rows: [row(1, timing('0', ns(100)))] });
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
      expect(layoutWaterfall(model, model.domain, { ...plot, widthCssPx: value })).toEqual([]);
      expect(layoutWaterfall(model, model.domain, { ...plot, heightCssPx: value })).toEqual([]);
      expect(layoutWaterfall(model, model.domain, { ...plot, viewBoxWidth: value })).toEqual([]);
    }
    expect(layoutWaterfall(model, { start: 0, end: 0 }, plot)).toEqual([]);
    expect(layoutWaterfall(model, { start: Number.NaN, end: 100 }, plot)).toEqual([]);
    expect(normalizeWaterfallRange({ start: 200, end: -100 }, model.domain)).toEqual(model.domain);
  });
});
