import React from 'react';
import { clampDetailWidth, isOverlayDetailWorkspace, maxDetailWidth, MIN_DETAIL_WIDTH, useDetailSplitter } from '@features/detail-splitter';

export function useInspectorLayout(container: React.RefObject<HTMLDivElement | null>, leftWidth: number,
  preferred: number, setWidth: (width: number) => void, visible: boolean) {
  const [available, setAvailable] = React.useState(1280 - 40 - leftWidth);
  React.useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = (): void => {
      if (element.clientWidth > 0) setAvailable(Math.max(1, element.clientWidth - 40 - leftWidth));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [container, leftWidth]);
  const overlay = isOverlayDetailWorkspace(available);
  const width = overlay ? Math.min(clampDetailWidth(preferred, available), Math.max(1, available - 12)) : clampDetailWidth(preferred, available);
  const splitter = useDetailSplitter({ readContainerWidth: () => available, readPointerStartWidth: () => width,
    readKeyboardStartWidth: () => width, setWidth, pauseFollowing: () => {}, captureEscape: true });
  React.useLayoutEffect(() => { if (!visible || overlay) splitter.dispose(); }, [visible, overlay, splitter.dispose]);
  return { available, overlay, width, min: MIN_DETAIL_WIDTH, max: maxDetailWidth(available), splitter };
}

export function useInspectorDismiss(container: React.RefObject<HTMLDivElement | null>, visible: boolean, close: () => void) {
  const latest = React.useRef(close); latest.current = close;
  const closeAndFocus = React.useCallback(() => {
    latest.current();
    container.current?.querySelector<HTMLElement>('[data-studio-inspector-toggle]')?.focus({ preventScroll: true });
  }, [container]);
  React.useEffect(() => {
    if (!visible) return;
    const onPointer = (event: PointerEvent): void => {
      if (!(event.target instanceof Element) || !container.current?.contains(event.target)) return;
      // Record clicks own selection and Inspector opening. Closing on their
      // pointerdown reflows the grid before pointerup and can retarget the click.
      if (event.target.closest('.studio-attached-reader [role="row"][data-row-ordinal]')) return;
      if (event.target.closest('.sessions-workbench-detail, .detail-splitter, .studio-left-splitter, .sessions-workbench-sessions, '
        + '.sessions-workbench-rail, .studio-workspace-tabs, .workspace-header, .table-query-toolbar, [data-query-studio]')) return;
      latest.current();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !(event.target instanceof Element)
        || !event.target.closest('.sessions-workbench-detail')) return;
      event.preventDefault(); closeAndFocus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer, true); window.removeEventListener('keydown', onKey); };
  }, [container, visible, closeAndFocus]);
  React.useLayoutEffect(() => {
    if (!visible && container.current?.querySelector('.sessions-workbench-detail')?.contains(document.activeElement)) {
      container.current.querySelector<HTMLElement>('[data-studio-inspector-toggle]')?.focus({ preventScroll: true });
    }
  }, [container, visible]);
  return closeAndFocus;
}
