import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import type { PageWaterfallProps } from './PageWaterfall';
import { layoutWaterfall, normalizeWaterfallRange, type WaterfallSpanGeometry } from './waterfall-layout';
import type { PageWaterfallModel, WaterfallDomainRange } from './waterfall-model';
import {
  sameWaterfallRef, waterfallAxisLabel, waterfallHitCandidates, waterfallSpanDescription,
  WATERFALL_PLOT_HEIGHT, WATERFALL_PLOT_WIDTH,
} from './waterfall-presentation';
import { useWaterfallPointer } from './use-waterfall-pointer';

interface PlotProps {
  readonly props: PageWaterfallProps;
  readonly model: PageWaterfallModel;
  readonly onCandidates: (ids: readonly string[]) => void;
}

export function WaterfallPlot({ props, model, onCandidates }: PlotProps) {
  const container = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(0);
  const currentModelKey = useRef(model.modelKey); currentModelKey.current = model.modelKey;
  useEffect(() => {
    const node = container.current;
    if (node === null) return;
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      if (currentModelKey.current !== model.modelKey) return;
      const rect = node.getBoundingClientRect();
      const next = document.hidden || node.getClientRects().length === 0 ? 0 : rect.width;
      setWidth(Number.isFinite(next) && next > 0 && rect.height > 0 ? next : 0);
    };
    const schedule = () => { if (!document.hidden && frame === null) frame = requestAnimationFrame(measure); };
    const visibility = () => {
      if (!document.hidden) { schedule(); return; }
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      setWidth(0);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(node);
    window.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', visibility);
    schedule();
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', visibility);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [model.modelKey]);

  const range = normalizeWaterfallRange(props.interaction.viewport ?? model.domain, model.domain) ?? model.domain;
  const geometry = useMemo(() => width > 0 ? layoutWaterfall(model, { start: range.start, end: range.end }, {
    widthCssPx: width, heightCssPx: WATERFALL_PLOT_HEIGHT, viewBoxWidth: WATERFALL_PLOT_WIDTH,
    minimumHitWidthCssPx: 8,
    ...(props.interaction.chartCursorSpanId === undefined ? {} : { selectedSpanId: props.interaction.chartCursorSpanId }),
  }) : [], [model, width, range.start, range.end, props.interaction.chartCursorSpanId]);
  const pick = (x: number, y: number) => {
    const ids = waterfallHitCandidates(geometry, x, y);
    if (ids.length !== 1) { onCandidates(ids); return; }
    const span = model.spans.find((item) => item.id === ids[0]);
    if (span !== undefined) props.onActivateRecord(model.modelKey, span.primaryRef);
  };
  const handlers = useWaterfallPointer({ props, svgRef: svg, modelKey: model.modelKey, range,
    enabled: width > 0 && props.canInteract && props.interaction.modelKey === model.modelKey,
    sizeKey: `${width}:${range.start}:${range.end}`, onPick: pick });

  return <div className="waterfall-plot-layout">
    <div className="waterfall-lanes" aria-hidden="true">
      <span data-lane="input">Input / context</span><span data-lane="model">Model</span><span data-lane="tools">Tools / subtasks</span>
    </div>
    <div>
      <div className="waterfall-plot" ref={container}>
        {width > 0 ? <WaterfallSvg props={props} model={model} range={range} geometry={geometry} svgRef={svg} handlers={handlers} />
          : <p className="waterfall-size-status">Chart waits for a visible drawing area. Records remain available below.</p>}
      </div>
      <div className="waterfall-axis" aria-hidden="true"><span>{waterfallAxisLabel(range.start, model.effectiveMode)}</span>
        <span>{waterfallAxisLabel(range.end, model.effectiveMode)}</span></div>
    </div>
  </div>;
}

interface SvgProps {
  readonly props: PageWaterfallProps;
  readonly model: PageWaterfallModel;
  readonly range: WaterfallDomainRange;
  readonly geometry: readonly WaterfallSpanGeometry[];
  readonly svgRef?: RefObject<SVGSVGElement | null>;
  readonly handlers?: ReturnType<typeof useWaterfallPointer>;
}

/** Geometry-only SVG; every keyboard action has a sibling native HTML control. */
export function WaterfallSvg({ props, model, range, geometry, svgRef, handlers }: SvgProps) {
  const titleId = useId();
  const descriptionId = useId();
  if (![range.start, range.end].every(Number.isFinite) || range.end <= range.start) return null;
  const rawBrush = props.interaction.draftBrush ?? props.interaction.committedBrush;
  const brush = rawBrush?.modelKey === model.modelKey ? normalizeWaterfallRange(rawBrush.range, model.domain) : null;
  const visibleBrush = brush === null || brush.end < range.start || brush.start > range.end ? null
    : { start: Math.max(range.start, brush.start), end: Math.min(range.end, brush.end) };
  const x = (value: number) => (value - range.start) / (range.end - range.start) * WATERFALL_PLOT_WIDTH;
  const spans = new Map(model.spans.map((span) => [span.id, span]));
  return <svg ref={svgRef} className="waterfall-svg" viewBox={`0 0 ${WATERFALL_PLOT_WIDTH} ${WATERFALL_PLOT_HEIGHT}`}
    preserveAspectRatio="none" role="img" aria-labelledby={`${titleId} ${descriptionId}`} {...handlers}>
    <title id={titleId}>Current page overview: input, model, tools</title>
    <desc id={descriptionId}>Recorded facts for the current page. Use Chart record and Select range for keyboard actions. Dragging focuses rows without changing the query.</desc>
    <path className="waterfall-grid" d="M0 48H1000M0 96H1000" />
    {visibleBrush === null ? null : <rect className="waterfall-brush" x={x(visibleBrush.start)} y={0}
      width={Math.max(0, x(visibleBrush.end) - x(visibleBrush.start))} height={WATERFALL_PLOT_HEIGHT} />}
    {geometry.map((item, index) => {
      const span = spans.get(item.spanId);
      if (span === undefined) return null;
      const selected = sameWaterfallRef(span.primaryRef, props.selectedRef)
        || (span.partnerRef !== undefined && sameWaterfallRef(span.partnerRef, props.selectedRef));
      const focused = brush === null ? 'none' : span.domain.start <= brush.end && span.domain.end >= brush.start ? 'inside' : 'outside';
      return <g key={span.id} className="waterfall-span" data-waterfall-span={index} data-lane={span.lane}
        data-selected={selected} data-visible={props.visibleSpanIds.has(span.id)} data-error={span.isError}
        data-cursor={props.interaction.chartCursorSpanId === span.id} data-focus={focused} data-glyph={item.glyph}
        data-overflow={item.overflowGroupId !== undefined}>
        <title>{waterfallSpanDescription(span)}</title>
        <rect className="waterfall-glyph" x={item.x} y={item.y} width={item.width} height={item.height} rx={1} />
        {item.ttftX === undefined || item.ttftWidth === undefined ? null : <rect className="waterfall-phase-ttft"
          x={item.ttftX} y={item.y} width={item.ttftWidth} height={item.height} />}
        {item.decodingX === undefined || item.decodingWidth === undefined ? null : <rect className="waterfall-phase-decoding"
          x={item.decodingX} y={item.y} width={item.decodingWidth} height={item.height} />}
        {span.isError ? <path className="waterfall-error-mark" d={`M${item.x} ${item.y + item.height}h${Math.max(1, item.width)}`} /> : null}
      </g>;
    })}
  </svg>;
}
