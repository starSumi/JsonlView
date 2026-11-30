import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { PageWaterfallProps } from './PageWaterfall';
import type { WaterfallDomainRange } from './waterfall-model';
import {
  endWaterfallPointer, moveWaterfallPointer, startWaterfallPointer, waterfallDomainValue, waterfallPointerRange,
  type WaterfallPointerLease, type WaterfallPointerSample,
} from './waterfall-presentation';

interface PointerOptions {
  readonly props: PageWaterfallProps;
  readonly svgRef: RefObject<SVGSVGElement | null>;
  readonly modelKey: string;
  readonly range: WaterfallDomainRange;
  readonly enabled: boolean;
  readonly sizeKey: string;
  readonly onPick: (x: number, y: number) => void;
}

/** A capture lease only. Draft/committed brushes remain with the parent hook. */
export function useWaterfallPointer(options: PointerOptions) {
  const latest = useRef(options);
  latest.current = options;
  const lease = useRef<WaterfallPointerLease | null>(null);
  const frame = useRef<number | null>(null);

  const stopFrame = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  const release = useCallback((pointerId: number) => {
    const svg = latest.current.svgRef.current;
    try { if (svg?.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId); } catch { /* retired DOM */ }
  }, []);
  const finish = useCallback((sample: WaterfallPointerSample | null) => {
    const previous = lease.current;
    const result = endWaterfallPointer(previous, sample);
    if (result.kind === 'ignore' || previous === null) return false;
    lease.current = result.lease;
    stopFrame();
    release(previous.start.pointerId);
    if (result.kind === 'commit' || result.kind === 'cancel') latest.current.props.onBrush(result.brush, result.kind);
    return result.kind === 'pick';
  }, [release, stopFrame]);
  const cancel = useCallback(() => { finish(null); }, [finish]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || lease.current === null) return;
      if (latest.current.modelKey !== options.modelKey || latest.current.sizeKey !== options.sizeKey) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    if (options.enabled) document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); cancel(); };
  }, [options.modelKey, options.enabled, options.sizeKey, cancel]);

  const point = (event: ReactPointerEvent<SVGSVGElement>) => {
    const current = latest.current;
    if (document.hidden || !current.enabled || !current.props.canInteract || current.props.model?.modelKey !== current.modelKey) return null;
    try {
      const svg = current.svgRef.current;
      const matrix = svg?.getScreenCTM();
      if (svg === null || svg === undefined || matrix === null || matrix === undefined) return null;
      const source = svg.createSVGPoint();
      source.x = event.clientX;
      source.y = event.clientY;
      const local = source.matrixTransform(matrix.inverse());
      const value = waterfallDomainValue(local.x, current.range);
      return value === null || !Number.isFinite(local.y) ? null : {
        x: local.x, y: local.y,
        sample: { modelKey: current.modelKey, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, value },
      };
    } catch { return null; /* missing/noninvertible CTM cannot create an intent */ }
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (lease.current !== null || event.button !== 0 || !event.isPrimary) return;
    const position = point(event);
    if (position === null) return;
    const started = startWaterfallPointer(position.sample);
    if (started === null) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { return; }
    lease.current = started;
  };
  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const previous = lease.current;
    if (previous === null || previous.start.pointerId !== event.pointerId) return;
    const position = point(event);
    const next = position === null ? null : moveWaterfallPointer(previous, position.sample);
    if (next === null) { cancel(); return; }
    lease.current = next;
    if (!next.dragging || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const active = lease.current;
      const current = latest.current;
      if (document.hidden || active === null || !current.enabled || !current.props.canInteract || active.start.modelKey !== current.modelKey) return;
      current.props.onBrush({ modelKey: active.start.modelKey, range: waterfallPointerRange(active) }, 'draft');
    });
  };
  const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const previous = lease.current;
    if (previous === null || previous.start.pointerId !== event.pointerId) return;
    const position = point(event);
    if (finish(position?.sample ?? null) && position !== null) latest.current.onPick(position.x, position.y);
  };
  const onPointerCancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (lease.current?.start.pointerId === event.pointerId) cancel();
  };
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture: onPointerCancel };
}
