import type { PageWaterfallModel, WaterfallCompressionSegment, WaterfallDomainRange, WaterfallLane,
  WaterfallMode, WaterfallSpan } from './waterfall-model';
import { recordRefKey } from '@webview/record-identity';

interface UnionSegment { start: bigint; end: bigint; prefix: bigint }
export interface WaterfallDomainProjection {
  readonly spans: readonly WaterfallSpan[];
  readonly domain: WaterfallDomainRange;
  readonly observedDomain: WaterfallDomainRange;
  readonly originUnixNs?: string;
  readonly compression: readonly WaterfallCompressionSegment[];
}

/** Exact differences first; only relative positions enter the finite SVG number domain. */
export function projectWaterfallDomain(spans: readonly WaterfallSpan[], mode: WaterfallMode, rowCount: number): WaterfallDomainProjection {
  if (mode === 'sequence') return { spans, domain: { start: 0, end: Math.max(1, rowCount) },
    observedDomain: { start: 0, end: rowCount }, compression: [] };
  const positioned = spans.filter((span) => span.sourceRange !== undefined);
  let origin: bigint | undefined;
  for (const span of positioned) {
    const at = BigInt(span.sourceRange!.startUnixNs);
    if (origin === undefined || at < origin) origin = at;
  }
  if (origin === undefined) return { spans: [], domain: { start: 0, end: 1 }, observedDomain: { start: 0, end: 0 }, compression: [] };
  const segments = mode === 'duration' ? intervalUnion(positioned) : [];
  const relativeOrigin = origin;
  const coordinate = (value: string): number => Number(mode === 'duration'
    ? compressedPosition(BigInt(value), segments) : BigInt(value) - relativeOrigin) / 1_000_000;
  const projected = positioned.map((span) => ({ ...span, domain: {
    start: coordinate(span.sourceRange!.startUnixNs), end: coordinate(span.sourceRange!.endUnixNs),
  } }));
  const end = projected.reduce((max, span) => Math.max(max, span.domain.end), 0);
  return { spans: projected, domain: { start: 0, end: end === 0 ? 1 : end }, observedDomain: { start: 0, end },
    originUnixNs: String(origin), compression: segments.map((segment) => ({ startUnixNs: String(segment.start), endUnixNs: String(segment.end),
      start: Number(segment.prefix) / 1_000_000, end: Number(segment.prefix + segment.end - segment.start) / 1_000_000 })) };
}

function intervalUnion(spans: readonly WaterfallSpan[]): UnionSegment[] {
  const ranges = spans.flatMap((span) => {
    const start = BigInt(span.sourceRange!.startUnixNs);
    const end = BigInt(span.sourceRange!.endUnixNs);
    return end > start ? [{ start, end }] : [];
  }).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0);
  const union: UnionSegment[] = [];
  for (const range of ranges) {
    const last = union.at(-1);
    if (last !== undefined && range.start <= last.end) { if (range.end > last.end) last.end = range.end; }
    else union.push({ ...range, prefix: 0n });
  }
  let prefix = 0n;
  for (const range of union) { range.prefix = prefix; prefix += range.end - range.start; }
  return union;
}

function compressedPosition(at: bigint, segments: readonly UnionSegment[]): bigint {
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (segments[middle]!.start <= at) low = middle + 1;
    else high = middle;
  }
  const segment = segments[low - 1];
  return segment === undefined ? 0n : segment.prefix + (at < segment.end ? at : segment.end) - segment.start;
}

/** Closed intervals: padding and hit rectangles never change these semantic coordinates. */
export function normalizeWaterfallRange(range: WaterfallDomainRange, domain: WaterfallDomainRange): WaterfallDomainRange | null {
  if (![range.start, range.end, domain.start, domain.end].every(Number.isFinite) || domain.end < domain.start) return null;
  const clamp = (value: number): number => Math.max(domain.start, Math.min(domain.end, value));
  return { start: clamp(Math.min(range.start, range.end)), end: clamp(Math.max(range.start, range.end)) };
}

export interface WaterfallPlotGeometry {
  readonly widthCssPx: number;
  readonly heightCssPx: number;
  readonly viewBoxWidth: number;
  readonly minimumHitWidthCssPx: number;
  readonly minimumDrawWidthCssPx?: number;
  readonly selectedSpanId?: string;
}
export interface WaterfallSpanGeometry {
  readonly spanId: string;
  readonly lane: WaterfallLane;
  /** 0..2 are individual tracks; 3 is the density band, with every member retained. */
  readonly track: number;
  readonly glyph: 'point' | 'interval';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hitX: number;
  readonly hitWidth: number;
  readonly semanticStartX: number;
  readonly semanticEndX: number;
  readonly ttftX?: number;
  readonly ttftWidth?: number;
  readonly decodingX?: number;
  readonly decodingWidth?: number;
  readonly overflowGroupId?: string;
}

const LANES: readonly WaterfallLane[] = ['input', 'model', 'tools'];
const MAX_GEOMETRY = 1_000_000;

/** Presentation only. Overflow entries retain their own geometry and exact span ID for choosers. */
export function layoutWaterfall(model: PageWaterfallModel, viewport: WaterfallDomainRange, geometry: WaterfallPlotGeometry): readonly WaterfallSpanGeometry[] {
  const { widthCssPx, heightCssPx, viewBoxWidth, minimumHitWidthCssPx, minimumDrawWidthCssPx = 1 } = geometry;
  if (![widthCssPx, heightCssPx, viewBoxWidth].every((value) => Number.isFinite(value) && value > 0 && value <= MAX_GEOMETRY)
    || ![minimumHitWidthCssPx, minimumDrawWidthCssPx].every((value) => Number.isFinite(value) && value >= 0 && value <= MAX_GEOMETRY)) return [];
  const range = normalizeWaterfallRange(viewport, model.domain);
  if (range === null || range.end <= range.start) return [];
  const tracks = assignTracks(model.spans);
  const laneHeight = heightCssPx / LANES.length;
  const trackHeight = laneHeight / 4;
  const unitsPerCssPx = viewBoxWidth / widthCssPx;
  const drawMinimum = Math.min(viewBoxWidth, Math.max(1, minimumDrawWidthCssPx) * unitsPerCssPx);
  const hitMinimum = Math.min(viewBoxWidth, minimumHitWidthCssPx * unitsPerCssPx);
  const coordinate = (at: number): number => Math.max(0, Math.min(viewBoxWidth, (at - range.start) / (range.end - range.start) * viewBoxWidth));
  const result: WaterfallSpanGeometry[] = [];
  for (const span of model.spans) {
    if (span.domain.end < range.start || span.domain.start > range.end) continue;
    const semanticStartX = coordinate(span.domain.start);
    const semanticEndX = coordinate(span.domain.end);
    const drawn = widen(semanticStartX, semanticEndX, drawMinimum, viewBoxWidth);
    const hit = widen(semanticStartX, semanticEndX, Math.max(hitMinimum, drawMinimum), viewBoxWidth);
    const track = tracks.get(span.id)!;
    const laneIndex = LANES.indexOf(span.lane);
    result.push({ spanId: span.id, lane: span.lane, track, glyph: span.domain.start === span.domain.end ? 'point' : 'interval',
      x: drawn.start, width: drawn.end - drawn.start, y: laneIndex * laneHeight + track * trackHeight + trackHeight * 0.15,
      height: trackHeight * 0.7, hitX: hit.start, hitWidth: hit.end - hit.start, semanticStartX, semanticEndX,
      ...(track === 3 ? { overflowGroupId: `overflow:${span.lane}` } : {}),
      ...phaseGeometry(span, range, coordinate) });
  }
  // Only drawing order changes. Selecting a dense member must not mutate timing or track ownership.
  const selectedIndex = result.findIndex((item) => item.spanId === geometry.selectedSpanId);
  if (selectedIndex >= 0) result.push(...result.splice(selectedIndex, 1));
  return result;
}

function widen(start: number, end: number, minimum: number, limit: number): WaterfallDomainRange {
  const width = Math.min(limit, Math.max(minimum, end - start));
  const x = Math.max(0, Math.min(limit - width, start - (width - (end - start)) / 2));
  return { start: x, end: x + width };
}

function assignTracks(spans: readonly WaterfallSpan[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const lane of LANES) {
    const ends: Array<{ end: number; point: boolean }> = [];
    const ordered = spans.filter((span) => span.lane === lane).sort(compareSpans);
    for (const span of ordered) {
      const point = span.domain.start === span.domain.end;
      let track = ends.findIndex((previous) => previous.end <= span.domain.start
        && !(point && previous.point && previous.end === span.domain.start));
      if (track < 0) track = ends.length;
      if (track < 3) ends[track] = { end: span.domain.end, point };
      result.set(span.id, Math.min(track, 3));
    }
  }
  return result;
}

function compareSpans(a: WaterfallSpan, b: WaterfallSpan): number {
  if (a.domain.start !== b.domain.start) return a.domain.start - b.domain.start;
  if (a.domain.end !== b.domain.end) return a.domain.end - b.domain.end;
  const ordinalA = BigInt(a.primaryRef.ordinal);
  const ordinalB = BigInt(b.primaryRef.ordinal);
  if (ordinalA !== ordinalB) return ordinalA < ordinalB ? -1 : 1;
  const keyA = recordRefKey(a.primaryRef);
  const keyB = recordRefKey(b.primaryRef);
  return keyA < keyB ? -1 : keyA > keyB ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function phaseGeometry(span: WaterfallSpan, range: WaterfallDomainRange, coordinate: (at: number) => number):
  Pick<WaterfallSpanGeometry, 'ttftX' | 'ttftWidth' | 'decodingX' | 'decodingWidth'> {
  if (span.basis === 'sequence' || span.phases === undefined || span.durationNs === undefined || BigInt(span.durationNs) <= 0n) return {};
  const boundary = span.domain.start + Number(BigInt(span.phases.ttftNs)) / 1_000_000;
  const start = Math.max(range.start, span.domain.start);
  const end = Math.min(range.end, span.domain.end);
  const split = Math.max(start, Math.min(end, boundary));
  return { ttftX: coordinate(start), ttftWidth: coordinate(split) - coordinate(start),
    decodingX: coordinate(split), decodingWidth: coordinate(end) - coordinate(split) };
}
