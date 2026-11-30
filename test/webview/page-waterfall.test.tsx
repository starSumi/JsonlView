import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keyPath, type AgentRowProjection, type AgentTimingProjectionV1, type RowProjection } from '../../src/shared/types';
import { PageWaterfall, type PageWaterfallProps } from '../../src/webview/features/record-query/PageWaterfall';
import { WaterfallSvg } from '../../src/webview/features/record-query/page-waterfall-plot';
import { WaterfallCursorControls } from '../../src/webview/features/record-query/page-waterfall-controls';
import { controlledWaterfallActions, type WaterfallViewLease } from '../../src/webview/features/record-query/waterfall-actions';
import { buildPageWaterfall, type PageWaterfallModel } from '../../src/webview/features/record-query/waterfall-model';
import * as layout from '../../src/webview/features/record-query/waterfall-layout';
import {
  endWaterfallPointer, moveWaterfallCursor, moveWaterfallPointer, startWaterfallPointer,
  waterfallDomainValue, waterfallHitCandidates, waterfallPointerRange, type WaterfallPointerSample,
} from '../../src/webview/features/record-query/waterfall-presentation';

const scope = { documentId: 'doc', readerKey: 'reader', generation: 'g', profileId: 'codex-rollout', acceptedRowsRevision: 1 };
const ns = (ms: number): string => String(BigInt(ms) * 1_000_000n);
function timing(start: number, end?: number): AgentTimingProjectionV1 {
  return end === undefined
    ? { version: 1, scope: 'event', measurement: { kind: 'point', clock: 'unix', role: 'event', atUnixNs: ns(start) },
      evidence: [{ metric: 'at', path: keyPath('timestamp'), unit: 'unix-ns' }] }
    : { version: 1, scope: 'operation', measurement: { kind: 'interval', clock: 'unix', startUnixNs: ns(start), endUnixNs: ns(end),
      durationNs: ns(end - start), basis: 'source-start-end' },
      evidence: [{ metric: 'start', path: keyPath('start'), unit: 'unix-ns' }, { metric: 'end', path: keyPath('end'), unit: 'unix-ns' }] };
}
function row(index: number, profile: Partial<AgentRowProjection> = {}): RowProjection {
  return { ref: { generation: 'g', ordinal: String(index), byteStart: String(index * 3), byteEndExclusive: String(index * 3 + 2),
    contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: `row ${index}`,
    profile: { profileId: 'codex-rollout', eventKind: 'message', actor: 'assistant', summary: `event ${index}`,
      confidence: 'source', evidence: [], ...profile } };
}
function viewProps(model: PageWaterfallModel, overrides: Partial<PageWaterfallProps> = {}): PageWaterfallProps {
  return { model, expanded: true, onExpandedChange: vi.fn(), interaction: overrides.interaction ?? {
    modelKey: model.modelKey, committedBrush: null, draftBrush: null, viewport: null,
  }, canInteract: true, visibleSpanIds: new Set(), onModeChange: vi.fn(), onBrush: vi.fn(),
  onCursorChange: vi.fn(), onActivateRecord: vi.fn(), ...overrides };
}
const plot = { widthCssPx: 500, heightCssPx: 144, viewBoxWidth: 1000, minimumHitWidthCssPx: 8 };
const model = (): PageWaterfallModel => buildPageWaterfall({ scope, rows: [row(1, { timing: timing(0, 100) })], requestedMode: 'actual' });
const sample = (patch: Partial<WaterfallPointerSample> = {}): WaterfallPointerSample => ({
  modelKey: 'page-a', pointerId: 4, clientX: 20, clientY: 30, value: 10, ...patch,
});

afterEach(() => vi.restoreAllMocks());

// SSR checks emitted structure only. Capture, CTM, focus return and resize need mounted/host validation.
describe('controlled page overview structure', () => {
  it('keeps collapsed content to its header without reading model fields or calling layout', () => {
    const layoutSpy = vi.spyOn(layout, 'layoutWaterfall');
    const inaccessible = new Proxy({} as PageWaterfallModel, { get: () => { throw new Error('collapsed model access'); } });
    const markup = renderToStaticMarkup(<PageWaterfall {...viewProps(inaccessible, {
      expanded: false, interaction: { modelKey: '', committedBrush: null, draftBrush: null, viewport: null },
      preferenceNotice: 'Could not save preference',
    })} />);
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('Could not save preference');
    expect(markup.match(/<button\b/gu)).toHaveLength(1);
    expect(markup).not.toMatch(/<svg|<fieldset|<select|waterfall-body|waterfall-plot/u);
    expect(layoutSpy).not.toHaveBeenCalled();
  });

  it('does not expose controls from a missing, mismatched or empty accepted page', () => {
    const current = model();
    for (const props of [viewProps(current, { model: null }), viewProps(current, {
      interaction: { modelKey: 'retired', committedBrush: null, draftBrush: null, viewport: null },
    }), viewProps(buildPageWaterfall({ scope, rows: [] }))]) {
      const markup = renderToStaticMarkup(<PageWaterfall {...props} />);
      expect(markup).not.toMatch(/<svg|<fieldset|<select/u);
      expect(props.onModeChange).not.toHaveBeenCalled();
      expect(props.onBrush).not.toHaveBeenCalled();
      expect(props.onActivateRecord).not.toHaveBeenCalled();
    }
  });

  it('discloses the effective fallback and leaves unsupported time modes disabled', () => {
    const untimed = buildPageWaterfall({ scope, rows: [row(1)], requestedMode: 'duration' });
    const markup = renderToStaticMarkup(<PageWaterfall {...viewProps(untimed)} />);
    expect(markup).toContain('Compress gaps unavailable; showing Sequence');
    expect(markup).toMatch(/<input(?=[^>]*value="actual")(?=[^>]*disabled="")[^>]*>/u);
    expect(markup).toMatch(/<input(?=[^>]*value="duration")(?=[^>]*disabled="")[^>]*>/u);
    expect(markup).toContain('Sequence uses the current displayed row order.');
  });

  it('keeps unknown and unanchored-duration records inspectable without manufacturing bars', () => {
    const duration: AgentTimingProjectionV1 = { version: 1, scope: 'turn', measurement: { kind: 'duration-only', durationNs: ns(80) },
      evidence: [{ metric: 'duration', path: keyPath('duration'), unit: 'ns' }] };
    const rows = [row(1, { timing: timing(0, 100) }), row(2), row(3, { timing: duration })];
    const current = buildPageWaterfall({ scope, rows, requestedMode: 'actual' });
    const props = viewProps(current, { selectedRef: rows[2]!.ref });
    const markup = renderToStaticMarkup(<PageWaterfall {...props} />);
    expect(markup).toContain('2 records have no position in this mode');
    expect(markup).toContain('Selected record has no recorded position.');
    expect(markup).toContain('Inspect unlocated record');
    expect(markup).toContain('Show in sequence');
    expect(markup).toContain('#2 · event 2');
    expect(markup).toContain('#3 · event 3');
    expect(current.spans).toHaveLength(1);
    expect(props.onActivateRecord).not.toHaveBeenCalled();
  });

  it('offers both complete records of a verified tool pair through native inspection buttons', () => {
    const tool = (index: number, eventKind: 'tool_call' | 'tool_result') => row(index, {
      eventKind, timing: timing(index * 10), sessionId: 'session', turnId: 'turn', toolCallId: 'call',
      evidence: [{ field: 'toolCallId', path: keyPath('payload', 'call_id') }],
    });
    const current = buildPageWaterfall({ scope, rows: [tool(1, 'tool_call'), tool(2, 'tool_result')] });
    const markup = renderToStaticMarkup(<PageWaterfall {...viewProps(current)} />);
    expect(current.pairs).toHaveLength(1);
    expect(markup).toContain('Inspect call');
    expect(markup).toContain('Inspect result');
    expect(markup).toContain('queueing, transport and recording overhead');
  });

  it('retains all 500 dense members in the native chooser with bounded SVG keyboard stops', () => {
    const current = buildPageWaterfall({ scope, rows: Array.from({ length: 500 }, (_, index) => row(index, { timing: timing(0, 100) })) });
    const geometry = layout.layoutWaterfall(current, current.domain, plot);
    expect(geometry.filter((item) => item.overflowGroupId !== undefined)).toHaveLength(497);
    const props = viewProps(current);
    const markup = renderToStaticMarkup(<PageWaterfall {...props} />);
    expect(markup.match(/<option\b/gu)).toHaveLength(500);
    const svg = renderToStaticMarkup(<WaterfallSvg props={props} model={current} range={current.domain} geometry={geometry} />);
    expect(svg.match(/data-waterfall-span=/gu)).toHaveLength(500);
    expect(svg).not.toMatch(/tabindex|role="button"|<foreignObject/u);
    expect(moveWaterfallCursor(current, current.spans[0]!.id, 'last')).toBe(current.spans[499]!.id);
    expect(moveWaterfallCursor(current, current.spans[499]!.id, 1)).toBe(current.spans[499]!.id);
  });

  it('does not compute or mount chart geometry before a visible width has been measured', () => {
    const layoutSpy = vi.spyOn(layout, 'layoutWaterfall');
    const markup = renderToStaticMarkup(<PageWaterfall {...viewProps(model())} />);
    expect(markup).toContain('Chart waits for a visible drawing area.');
    expect(markup).not.toContain('<svg');
    expect(layoutSpy).not.toHaveBeenCalled();
  });

  it('requires an overlapping candidate choice before inspecting an unrelated previous cursor', () => {
    const current = buildPageWaterfall({ scope, rows: Array.from({ length: 8 }, (_, index) => row(index, { timing: timing(0, 100) })) });
    const candidates = current.spans.slice(4);
    const props = viewProps(current);
    const markup = renderToStaticMarkup(<WaterfallCursorControls props={props} model={current}
      candidates={candidates.map((span) => span.id)} onClearCandidates={vi.fn()} />);
    expect(markup).toContain('Choose a record');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Inspect record<\/button>/u);
    expect(markup.match(/<option\b/gu)).toHaveLength(5);
    expect(moveWaterfallCursor({ spans: candidates }, candidates[0]!.id, 'last')).toBe(candidates.at(-1)!.id);
    expect(props.onActivateRecord).not.toHaveBeenCalled();
  });
});

describe('current DOM action lease', () => {
  it('emits only controlled semantic actions and validates the current key, range, cursor and full physical identity', () => {
    const current = model();
    const props = viewProps(current);
    const port = controlledWaterfallActions(props, { current: props }, current.modelKey);
    expect(props.onModeChange).not.toHaveBeenCalled();
    port.onModeChange('sequence');
    port.onBrush({ modelKey: current.modelKey, range: { start: 200, end: -50 } }, 'draft');
    port.onBrush(null, 'commit');
    port.onCursorChange(current.modelKey, current.spans[0]!.id);
    port.onActivateRecord(current.modelKey, current.nodes[0]!.ref);
    expect(props.onModeChange).toHaveBeenCalledExactlyOnceWith('sequence');
    expect(props.onBrush).toHaveBeenNthCalledWith(1, { modelKey: current.modelKey, range: current.domain }, 'draft');
    expect(props.onBrush).toHaveBeenNthCalledWith(2, null, 'commit');
    expect(props.onCursorChange).toHaveBeenCalledExactlyOnceWith(current.modelKey, current.spans[0]!.id);
    expect(props.onActivateRecord).toHaveBeenCalledExactlyOnceWith(current.modelKey, current.nodes[0]!.ref);
    port.onBrush({ modelKey: 'retired', range: current.domain }, 'commit');
    port.onBrush({ modelKey: current.modelKey, range: { start: NaN, end: 1 } }, 'draft');
    port.onCursorChange(current.modelKey, 'missing');
    port.onCursorChange('retired', current.spans[0]!.id);
    port.onActivateRecord(current.modelKey, { ...current.nodes[0]!.ref, byteStart: '900', byteEndExclusive: '902' });
    expect(props.onBrush).toHaveBeenCalledTimes(2);
    expect(props.onCursorChange).toHaveBeenCalledTimes(1);
    expect(props.onActivateRecord).toHaveBeenCalledTimes(1);
  });

  it('fences obsolete unkeyed mode/null-brush callbacks as well as keyed cursor and record actions', () => {
    const current = model();
    const props = viewProps(current);
    const lease: WaterfallViewLease = { current: props };
    const port = controlledWaterfallActions(props, lease, current.modelKey);
    const replacement = buildPageWaterfall({ scope: { ...scope, acceptedRowsRevision: 2 }, rows: [row(1)] });
    for (const next of [null, { ...props, expanded: false }, { ...props, canInteract: false }, { ...props, model: null },
      { ...props, interaction: { ...props.interaction, modelKey: 'other' } }, viewProps(replacement)]) {
      lease.current = next;
      port.onModeChange('sequence');
      port.onBrush(null, 'commit');
      port.onBrush({ modelKey: current.modelKey, range: current.domain }, 'cancel');
      port.onCursorChange(current.modelKey, current.spans[0]!.id);
      port.onActivateRecord(current.modelKey, current.nodes[0]!.ref);
      if (next !== null) expect(next.onBrush).not.toHaveBeenCalled();
    }
    expect(props.onModeChange).not.toHaveBeenCalled();
    expect(props.onBrush).not.toHaveBeenCalled();
    expect(props.onCursorChange).not.toHaveBeenCalled();
    expect(props.onActivateRecord).not.toHaveBeenCalled();
  });

  it('uses latest callbacks for a live scope and refuses unsupported mode changes', () => {
    const current = buildPageWaterfall({ scope, rows: [row(1)] });
    const first = viewProps(current);
    const lease = { current: first };
    const port = controlledWaterfallActions(first, lease, current.modelKey);
    const latest = viewProps(current);
    lease.current = latest;
    port.onModeChange('actual');
    port.onModeChange('duration');
    port.onModeChange('sequence');
    expect(first.onModeChange).not.toHaveBeenCalled();
    expect(latest.onModeChange).toHaveBeenCalledExactlyOnceWith('sequence');
  });
});

describe('pointer lease termination policy used by the capture hook', () => {
  it('distinguishes a click from a drag using CSS pixels, not the SVG/domain scale', () => {
    const start = startWaterfallPointer(sample())!;
    const click = endWaterfallPointer(start, sample({ clientX: 22.9, value: 999 }));
    expect(click.kind).toBe('pick');
    const dragged = moveWaterfallPointer(start, sample({ clientX: 23, value: 8 }))!;
    expect(dragged.dragging).toBe(true);
    expect(waterfallPointerRange(dragged)).toEqual({ start: 8, end: 10 });
    const committed = endWaterfallPointer(dragged, sample({ clientX: 20, value: 10 }));
    expect(committed.kind).toBe('commit');
    expect(committed.lease).toBeNull();
    expect(endWaterfallPointer(committed.lease, sample()).kind).toBe('ignore');
  });

  it('ignores another pointer and cancels a lost/nonfinite/late-scope gesture without committing or picking', () => {
    const start = startWaterfallPointer(sample())!;
    const dragged = moveWaterfallPointer(start, sample({ clientX: 30, value: 15 }))!;
    expect(endWaterfallPointer(dragged, sample({ pointerId: 5 }))).toEqual({ lease: dragged, kind: 'ignore' });
    for (const terminal of [null, sample({ modelKey: 'page-b' }), sample({ value: Infinity })]) {
      const result = endWaterfallPointer(dragged, terminal);
      expect(result).toEqual({ lease: null, kind: 'cancel', brush: { modelKey: 'page-a', range: { start: 10, end: 15 } } });
      expect(endWaterfallPointer(result.lease, sample()).kind).toBe('ignore');
    }
    expect(endWaterfallPointer(start, null).kind).toBe('release');
    expect(startWaterfallPointer(sample({ clientX: NaN }))).toBeNull();
  });

  it('rejects unavailable geometry and clamps valid CTM-local horizontal positions to the semantic viewport', () => {
    expect(waterfallDomainValue(NaN, { start: 10, end: 20 })).toBeNull();
    expect(waterfallDomainValue(50, { start: 10, end: 10 })).toBeNull();
    expect(waterfallDomainValue(500, { start: 10, end: 20 })).toBe(15);
    expect(waterfallDomainValue(-1, { start: 10, end: 20 })).toBe(10);
    expect(waterfallDomainValue(1001, { start: 10, end: 20 })).toBe(20);
  });
});

describe('SVG truthfulness and CSP-compatible output', () => {
  it('escapes source text and emits only finite geometry attributes without inline styles or embedded HTML', () => {
    const current = buildPageWaterfall({ scope, rows: [row(1, { timing: timing(0, 100), summary: '<script>unsafe()</script>' })] });
    const props = viewProps(current, { selectedRef: current.nodes[0]!.ref, visibleSpanIds: new Set([current.spans[0]!.id]) });
    const geometry = layout.layoutWaterfall(current, current.domain, plot);
    const markup = renderToStaticMarkup(<WaterfallSvg props={props} model={current} range={current.domain} geometry={geometry} />);
    expect(markup).toContain('&lt;script&gt;unsafe()&lt;/script&gt;');
    expect(markup).toContain('data-selected="true"');
    expect(markup).toContain('data-visible="true"');
    expect(markup).not.toMatch(/\sstyle=|<script|<foreignObject|NaN|Infinity/u);
    for (const match of markup.matchAll(/\b(?:x|y|width|height|rx)="([^"]+)"/gu)) expect(Number.isFinite(Number(match[1]))).toBe(true);
  });

  it('keeps an offscreen semantic brush offscreen instead of clamping it onto a visible endpoint', () => {
    const current = buildPageWaterfall({ scope, rows: [row(1, { timing: timing(0, 100) }), row(2, { timing: timing(150, 200) })], requestedMode: 'actual' });
    const range = { start: 50, end: 100 };
    const props = viewProps(current, { interaction: { modelKey: current.modelKey, viewport: range, draftBrush: null,
      committedBrush: { modelKey: current.modelKey, range: { start: 150, end: 160 } } } });
    const markup = renderToStaticMarkup(<WaterfallSvg props={props} model={current} range={range} geometry={layout.layoutWaterfall(current, range, plot)} />);
    expect(markup).toContain('data-focus="outside"');
    expect(markup).not.toContain('class="waterfall-brush"');
    const degenerate = renderToStaticMarkup(<WaterfallSvg props={props} model={current} range={{ start: 1, end: 1 }} geometry={[]} />);
    expect(degenerate).toBe('');
  });

  it('keeps every overlapping hit candidate reachable without widening its semantic interval', () => {
    const current = buildPageWaterfall({ scope, rows: Array.from({ length: 8 }, (_, index) => row(index, { timing: timing(0, 100) })) });
    const geometry = layout.layoutWaterfall(current, current.domain, plot);
    const dense = geometry.filter((item) => item.track === 3);
    const hit = dense[0]!;
    expect(waterfallHitCandidates(geometry, hit.x + hit.width / 2, hit.y + hit.height / 2)).toEqual(dense.map((item) => item.spanId));
    expect(waterfallHitCandidates(geometry, NaN, 0)).toEqual([]);
    expect(current.spans.every((span) => span.domain.start === 0 && span.domain.end === 100)).toBe(true);
  });
});
