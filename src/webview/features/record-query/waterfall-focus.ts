import type { RecordRef, RowProjection } from '@shared/types';
import { recordRefKey } from '@webview/record-identity';
import type { PageWaterfallModel, WaterfallDomainRange, WaterfallModelKey, WaterfallRefKey, WaterfallScopeKey } from './waterfall-model';
import { waterfallRefKey } from './waterfall-model';
import { normalizeWaterfallRange } from './waterfall-layout';

export interface WaterfallBrush { readonly modelKey: WaterfallModelKey; readonly range: WaterfallDomainRange }
export interface WaterfallFocus {
  readonly modelKey: WaterfallModelKey;
  readonly inside: ReadonlySet<WaterfallRefKey>;
  readonly knownOutside: ReadonlySet<WaterfallRefKey>;
  readonly unknown: ReadonlySet<WaterfallRefKey>;
}
export interface WaterfallVisibleRows { readonly scopeKey: WaterfallScopeKey; readonly refs: readonly RecordRef[] }
export interface WaterfallScrollIntent {
  readonly id: number;
  readonly scopeKey: WaterfallScopeKey;
  readonly modelKey: WaterfallModelKey;
  readonly targetRef: RecordRef;
  readonly align: 'start' | 'center';
  readonly behavior: 'auto';
  readonly reason: 'brush-commit' | 'chart-record-activation';
}
export interface WaterfallRowGeometry { readonly start: number; readonly end: number }
export interface WaterfallScrollGeometry {
  readonly scopeKey: WaterfallScopeKey;
  /** Current content viewport, with table header already removed by its existing owner. */
  readonly viewport: WaterfallDomainRange;
  /** Actual fixed or conversation row geometry in current displayed order. */
  readonly rows: readonly WaterfallRowGeometry[];
}
export interface WaterfallScrollPlan { readonly targetRef: RecordRef; readonly index: number; readonly align: 'start' | 'center'; readonly behavior: 'auto' }

/** Null cancels focus. A valid brush with no hits is an active focus with an empty inside set. */
export function resolveWaterfallFocus(model: PageWaterfallModel, brush: WaterfallBrush | null): WaterfallFocus | null {
  if (brush === null || brush.modelKey !== model.modelKey) return null;
  const range = normalizeWaterfallRange(brush.range, model.domain);
  if (range === null) return null;
  const inside = new Set<WaterfallRefKey>();
  const located = new Set<WaterfallRefKey>();
  for (const span of model.spans) {
    const hit = span.domain.start <= range.end && span.domain.end >= range.start;
    for (const ref of span.partnerRef === undefined ? [span.primaryRef] : [span.primaryRef, span.partnerRef]) {
      const key = waterfallRefKey(model.scopeKey, ref);
      located.add(key);
      if (hit) inside.add(key);
    }
  }
  return { modelKey: model.modelKey, inside,
    knownOutside: new Set([...located].filter((key) => !inside.has(key))),
    unknown: new Set(model.unplacedRefs.map((ref) => waterfallRefKey(model.scopeKey, ref)).filter((key) => !located.has(key))) };
}

/** This observation never creates a scroll intent or treats overscan as visible. */
export function resolveVisibleWaterfallSpans(model: PageWaterfallModel, visible: WaterfallVisibleRows): ReadonlySet<string> {
  if (visible.scopeKey !== model.scopeKey) return new Set();
  const refs = new Set(visible.refs.map(recordRefKey));
  return new Set(model.spans.filter((span) => refs.has(recordRefKey(span.primaryRef))
    || (span.partnerRef !== undefined && refs.has(recordRefKey(span.partnerRef)))).map((span) => span.id));
}

/** The caller commits at most one plan through RecordTable's existing scroll owner. No effects here. */
export function planWaterfallScroll(model: PageWaterfallModel, rows: readonly Pick<RowProjection, 'ref'>[],
  focus: WaterfallFocus | null, geometry: WaterfallScrollGeometry): WaterfallScrollPlan | null {
  if (focus === null || focus.modelKey !== model.modelKey || geometry.scopeKey !== model.scopeKey
    || rows.length !== model.nodes.length || rows.length !== geometry.rows.length) return null;
  if (rows.some((row, index) => recordRefKey(row.ref) !== recordRefKey(model.nodes[index]!.ref))) return null;
  const { viewport } = geometry;
  if (!Number.isFinite(viewport.start) || !Number.isFinite(viewport.end) || viewport.end <= viewport.start) return null;
  if (geometry.rows.some((row, index) => !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end <= row.start
    || (index > 0 && row.start < geometry.rows[index - 1]!.end))) return null;
  const matches = rows.flatMap((row, index) => focus.inside.has(waterfallRefKey(model.scopeKey, row.ref)) ? [index] : []);
  if (matches.length === 0) return null;
  const first = matches[0]!;
  const last = matches.at(-1)!;
  const fits = geometry.rows[last]!.end - geometry.rows[first]!.start <= viewport.end - viewport.start;
  const index = fits ? matches[Math.floor(matches.length / 2)]! : first;
  const target = geometry.rows[index]!;
  if (target.start >= viewport.start && target.end <= viewport.end) return null;
  return { targetRef: rows[index]!.ref, index, align: fits ? 'center' : 'start', behavior: 'auto' };
}
