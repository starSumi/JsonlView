import React from 'react';
import { useDetailSplitter } from '@features/detail-splitter';
import { effectiveLeftPaneWidth, leftPaneBounds, preferredLeftPaneWidth } from './left-pane-width';

export interface LeftPaneResizeOptions {
  readonly open: boolean;
  readonly initialWidth?: number | undefined;
  readonly widthRevision?: number | undefined;
  readonly onWidthChange?: ((width: number) => void) | undefined;
  readonly rightSelector: string;
  /** Reserve visible overlaid metadata when the owner keeps both panes usable. */
  readonly reserveOverlayRight?: boolean;
  readonly overlayBreakpoint?: number;
  readonly lifetimeKey?: string | undefined;
}

/** One presentation owner shared by the embedded shell and standalone layout. */
export function useLeftPaneResize(options: LeftPaneResizeOptions) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [preferred, setPreferred] = React.useState(() => preferredLeftPaneWidth(options.initialWidth));
  const [size, setSize] = React.useState({ container: 1280, right: 0 });
  const lifetimeRef = React.useRef({ open: options.open, key: options.lifetimeKey });
  const appliedWidthRevision = React.useRef(options.widthRevision);
  const readSize = React.useCallback(() => {
    const container = containerRef.current;
    const right = container?.querySelector<HTMLElement>(options.rightSelector);
    // Embedded Inspector overlays do not occupy the grid. Standalone metadata
    // still needs a visible center gap when both side panes remain open.
    const position = right && !right.hidden ? getComputedStyle(right).position : 'absolute';
    return { container: container?.clientWidth || 1280,
      right: right && !right.hidden && (options.reserveOverlayRight || (position !== 'absolute' && position !== 'fixed'))
        ? Math.ceil(right.getBoundingClientRect().width) : 0 };
  }, [options.rightSelector, options.reserveOverlayRight]);
  const bounds = leftPaneBounds(size.container, size.right, options.overlayBreakpoint);
  const width = effectiveLeftPaneWidth(preferred, bounds);
  const resize = useDetailSplitter({
    direction: 1, captureEscape: true, bodyClassName: 'is-resizing-left-pane', pauseFollowing: () => {},
    readContainerWidth: () => readSize().container,
    readPointerStartWidth: () => width, readKeyboardStartWidth: () => width,
    clampWidth: desired => { const current = readSize(); return effectiveLeftPaneWidth(desired,
      leftPaneBounds(current.container, current.right, options.overlayBreakpoint)); },
    setWidth: next => { setPreferred(next); options.onWidthChange?.(next); },
  });
  React.useLayoutEffect(() => {
    if (appliedWidthRevision.current === options.widthRevision) return;
    appliedWidthRevision.current = options.widthRevision;
    // A one-shot navigation can target an already mounted editor. Apply its
    // preference without remounting the reader or persisting clamped geometry.
    resize.dispose();
    setPreferred(preferredLeftPaneWidth(options.initialWidth));
  }, [options.widthRevision, options.initialWidth, resize.dispose]);
  React.useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let observedRight: Element | null = null;
    const measure = (): void => {
      const right = container.querySelector(options.rightSelector);
      if (right !== observedRight) {
        if (observedRight) observer?.unobserve(observedRight);
        if (right) observer?.observe(right);
        observedRight = right;
      }
      const next = readSize();
      setSize(current => current.container === next.container && current.right === next.right ? current : next);
    };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(container);
    const mutations = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(measure);
    // A layout/visibility change can replace the measured surface without
    // changing either bounding box; reconnect its observer on that signal.
    mutations?.observe(container, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-detail-layout', 'hidden'] });
    measure();
    return () => { observer?.disconnect(); mutations?.disconnect(); };
  }, [options.rightSelector, readSize]);
  React.useLayoutEffect(() => {
    const previous = lifetimeRef.current;
    if (previous.open !== options.open || previous.key !== options.lifetimeKey) resize.dispose();
    lifetimeRef.current = { open: options.open, key: options.lifetimeKey };
  }, [options.open, options.lifetimeKey, resize.dispose]);
  return { containerRef, preferred, width, bounds, resize,
    style: { '--studio-left-pane-width': `${width}px` } as React.CSSProperties };
}

export function LeftPaneSeparator({ layout, controls }: { readonly layout: ReturnType<typeof useLeftPaneResize>; readonly controls: string }): React.JSX.Element {
  // biome-ignore lint/a11y/useSemanticElements: this separator is an interactive resize control, not a document rule
  return <div className="studio-left-splitter" role="separator" tabIndex={0} aria-label="Resize left pane" aria-orientation="vertical"
    aria-controls={controls} aria-valuemin={layout.bounds.min} aria-valuemax={layout.bounds.max} aria-valuenow={layout.width}
    aria-valuetext={`${layout.width} pixels wide`} title="Drag to resize left pane; use Left and Right arrows (Shift for larger steps)"
    ref={layout.resize.ref} onPointerDown={layout.resize.onPointerDown} onKeyDown={layout.resize.onKeyDown} />;
}
