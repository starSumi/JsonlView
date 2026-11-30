import type { RecordRef } from '@shared/types';
import { recordRefKey } from '@webview/record-identity';
import type { PageWaterfallModel, WaterfallDomainRange, WaterfallMode, WaterfallSpan } from './waterfall-model';
import type { WaterfallSpanGeometry } from './waterfall-layout';
import type { WaterfallBrush } from './waterfall-focus';

export const WATERFALL_PLOT_WIDTH = 1000;
export const WATERFALL_PLOT_HEIGHT = 144;
export const WATERFALL_MODE_LABELS: Readonly<Record<WaterfallMode, string>> = {
  sequence: 'Sequence', actual: 'Recorded time', duration: 'Compress gaps',
};

export function sameWaterfallRef(a: RecordRef, b: RecordRef | undefined): boolean {
  return b !== undefined && recordRefKey(a) === recordRefKey(b);
}

export function waterfallSpanLabel(span: WaterfallSpan): string {
  return `#${span.primaryRef.ordinal}${span.partnerRef === undefined ? '' : ` / #${span.partnerRef.ordinal}`} · ${span.label.slice(0, 120)}`;
}

export function waterfallSpanDescription(span: WaterfallSpan): string {
  const timing = span.sourceRange === undefined ? '' : ` · Unix ns ${span.sourceRange.startUnixNs} to ${span.sourceRange.endUnixNs}`;
  return `${waterfallSpanLabel(span)} · ${span.basis} · ${span.timingScope}${span.durationNs === undefined ? '' : ` · ${span.durationNs} ns`}${timing}`;
}

export function waterfallCursor(model: PageWaterfallModel, id: string | undefined, selectedRef?: RecordRef): WaterfallSpan | undefined {
  return model.spans.find((span) => span.id === id)
    ?? model.spans.find((span) => sameWaterfallRef(span.primaryRef, selectedRef)
      || (span.partnerRef !== undefined && sameWaterfallRef(span.partnerRef, selectedRef)))
    ?? model.spans[0];
}

export function moveWaterfallCursor(model: Pick<PageWaterfallModel, 'spans'>, id: string | undefined, direction: number | 'first' | 'last'): string | undefined {
  if (model.spans.length === 0) return undefined;
  const index = Math.max(0, model.spans.findIndex((span) => span.id === id));
  const next = direction === 'first' ? 0 : direction === 'last' ? model.spans.length - 1
    : Math.max(0, Math.min(model.spans.length - 1, index + direction));
  return model.spans[next]?.id;
}

/** Visual hit padding chooses candidates; it never widens a semantic brush. */
export function waterfallHitCandidates(geometry: readonly WaterfallSpanGeometry[], x: number, y: number): string[] {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
  return geometry.filter((item) => x >= item.hitX && x <= item.hitX + item.hitWidth
    && y >= item.y - 2 && y <= item.y + item.height + 2).map((item) => item.spanId);
}

export function waterfallDomainValue(x: number, range: WaterfallDomainRange): number | null {
  if (![x, range.start, range.end].every(Number.isFinite) || range.end <= range.start) return null;
  return range.start + Math.max(0, Math.min(1, x / WATERFALL_PLOT_WIDTH)) * (range.end - range.start);
}

export function waterfallAxisLabel(value: number, mode: WaterfallMode): string {
  const number = Number.isFinite(value) ? String(Number(value.toPrecision(7))) : 'unavailable';
  return mode === 'sequence' ? `slot ${number}` : `${number} ms ${mode === 'duration' ? 'compressed' : 'relative'}`;
}

export interface WaterfallPointerSample {
  readonly modelKey: string;
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly value: number;
}
export interface WaterfallPointerLease {
  readonly start: WaterfallPointerSample;
  readonly current: WaterfallPointerSample;
  readonly dragging: boolean;
}

export function startWaterfallPointer(sample: WaterfallPointerSample): WaterfallPointerLease | null {
  return [sample.clientX, sample.clientY, sample.value].every(Number.isFinite)
    ? { start: sample, current: sample, dragging: false } : null;
}

export function moveWaterfallPointer(lease: WaterfallPointerLease, sample: WaterfallPointerSample): WaterfallPointerLease | null {
  if (lease.start.modelKey !== sample.modelKey || lease.start.pointerId !== sample.pointerId
    || ![sample.clientX, sample.clientY, sample.value].every(Number.isFinite)) return null;
  return { ...lease, current: sample, dragging: lease.dragging
    || Math.hypot(sample.clientX - lease.start.clientX, sample.clientY - lease.start.clientY) >= 3 };
}

export function waterfallPointerRange(lease: WaterfallPointerLease): WaterfallDomainRange {
  return { start: Math.min(lease.start.value, lease.current.value), end: Math.max(lease.start.value, lease.current.value) };
}

export type WaterfallPointerEnd =
  | { readonly lease: WaterfallPointerLease | null; readonly kind: 'ignore' }
  | { readonly lease: null; readonly kind: 'pick' | 'release' }
  | { readonly lease: null; readonly kind: 'commit' | 'cancel'; readonly brush: WaterfallBrush };

/** Consume before releasing capture: duplicate up/lost-capture cannot commit twice. */
export function endWaterfallPointer(lease: WaterfallPointerLease | null, sample: WaterfallPointerSample | null): WaterfallPointerEnd {
  if (lease === null || (sample !== null && sample.pointerId !== lease.start.pointerId)) return { lease, kind: 'ignore' };
  const final = sample === null ? null : moveWaterfallPointer(lease, sample);
  const previous = final ?? lease;
  if (!previous.dragging) return { lease: null, kind: final === null ? 'release' : 'pick' };
  return { lease: null, kind: final === null ? 'cancel' : 'commit',
    brush: { modelKey: lease.start.modelKey, range: waterfallPointerRange(previous) } };
}
