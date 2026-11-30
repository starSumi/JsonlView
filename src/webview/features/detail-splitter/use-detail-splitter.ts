import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { clampDetailWidth } from './split-pane';

type PointerEventName = 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture';
type PointerInteractionEvent = Pick<PointerEvent, 'pointerId' | 'clientX'> & { readonly type?: string; readonly target?: unknown };

export interface DetailSplitterPointerDownEvent {
  button: number;
  pointerId: number;
  clientX: number;
  currentTarget: PointerCaptureTarget;
  preventDefault?(): void;
}

export interface DetailSplitterKeyboardEvent {
  key: string;
  shiftKey: boolean;
  preventDefault(): void;
  stopPropagation?(): void;
}

export interface PointerCaptureTarget {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  focus?(options?: FocusOptions): void;
}

export interface DetailSplitterPointerEventHost {
  addEventListener(
    type: PointerEventName,
    listener: (event: PointerInteractionEvent) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(type: PointerEventName, listener: (event: PointerInteractionEvent) => void): void;
}

export interface DetailSplitterInteractionOptions {
  readContainerWidth(): number;
  readPointerStartWidth(): number;
  readKeyboardStartWidth(): number;
  setWidth(width: number): void;
  pauseFollowing(): void;
  /** Right detail grows to the left by default; a left pane grows to the right. */
  direction?: 1 | -1 | undefined;
  clampWidth?(desired: number, containerWidth: number): number;
  bodyClassName?: string | undefined;
  captureEscape?: boolean | undefined;
}

export interface DetailSplitterInteractionTargets {
  pointerEvents: DetailSplitterPointerEventHost;
  bodyClassList: Pick<DOMTokenList, 'add' | 'remove'>;
  keyboardEvents?: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined;
}

export interface DetailSplitterInteraction {
  onPointerDown(event: DetailSplitterPointerDownEvent): void;
  onKeyDown(event: DetailSplitterKeyboardEvent): void;
  dispose(): void;
}

export interface DetailSplitterHandlers {
  ref(instance: HTMLDivElement | null): void;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void;
}

export function createDetailSplitterInteraction(
  options: DetailSplitterInteractionOptions,
  targets: DetailSplitterInteractionTargets,
): DetailSplitterInteraction {
  let activeDrag: {
    pointerId: number;
    splitter: PointerCaptureTarget;
    captured: boolean;
    onPointerMove(event: PointerInteractionEvent): void;
    finish(event: PointerInteractionEvent): void;
  } | undefined;
  const className = options.bodyClassName ?? 'is-resizing-detail';
  const clamp = (width: number): number => (options.clampWidth ?? clampDetailWidth)(width, options.readContainerWidth());

  const stopDrag = (releaseCapture: boolean): void => {
    const drag = activeDrag;
    if (drag === undefined) return;
    activeDrag = undefined;
    targets.bodyClassList.remove(className);
    targets.pointerEvents.removeEventListener('pointermove', drag.onPointerMove);
    targets.pointerEvents.removeEventListener('pointerup', drag.finish);
    targets.pointerEvents.removeEventListener('pointercancel', drag.finish);
    targets.pointerEvents.removeEventListener('lostpointercapture', drag.finish);
    targets.keyboardEvents?.removeEventListener('keydown', onEscape, true);
    if (releaseCapture && drag.captured) {
      try {
        drag.splitter.releasePointerCapture?.(drag.pointerId);
      } catch {
        // The element may have detached before unmount cleanup runs.
      }
    }
  };

  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault(); event.stopPropagation(); stopDrag(true);
  };

  const onPointerDown = (event: DetailSplitterPointerDownEvent): void => {
    if (event.button !== 0) return;
    stopDrag(true);
    event.preventDefault?.();
    event.currentTarget.focus?.({ preventScroll: true });
    options.pauseFollowing();
    const initialPointerX = event.clientX;
    const initialWidth = options.readPointerStartWidth();
    const splitter = event.currentTarget;
    let captured = false;
    try {
      splitter.setPointerCapture(event.pointerId);
      captured = true;
    } catch {
      // Window listeners still handle the drag if pointer capture is unavailable.
    }
    targets.bodyClassList.add(className);

    const onPointerMove = (moveEvent: PointerInteractionEvent): void => {
      if (moveEvent.pointerId !== event.pointerId) return;
      if (activeDrag?.onPointerMove !== onPointerMove) return;
      options.setWidth(clamp(initialWidth + (moveEvent.clientX - initialPointerX) * (options.direction ?? -1)));
    };
    const finish = (finishEvent: PointerInteractionEvent): void => {
      if (finishEvent.pointerId !== event.pointerId) return;
      if (finishEvent.type === 'lostpointercapture' && finishEvent.target !== splitter) return;
      if (activeDrag?.finish === finish) stopDrag(true);
    };
    activeDrag = {
      pointerId: event.pointerId,
      splitter,
      captured,
      onPointerMove,
      finish,
    };
    try {
      targets.pointerEvents.addEventListener('pointermove', onPointerMove);
      targets.pointerEvents.addEventListener('pointerup', finish);
      targets.pointerEvents.addEventListener('pointercancel', finish);
      targets.pointerEvents.addEventListener('lostpointercapture', finish);
      if (options.captureEscape) targets.keyboardEvents?.addEventListener('keydown', onEscape, true);
    } catch (error) {
      stopDrag(true);
      throw error;
    }
  };

  const onKeyDown = (event: DetailSplitterKeyboardEvent): void => {
    if (event.key === 'Escape' && options.captureEscape) {
      stopDrag(true); event.preventDefault(); event.stopPropagation?.(); return;
    }
    const containerWidth = options.readContainerWidth();
    const step = event.shiftKey ? 64 : 16;
    let desired: number | undefined;
    if (event.key === 'ArrowLeft') desired = options.readKeyboardStartWidth() - step * (options.direction ?? -1);
    if (event.key === 'ArrowRight') desired = options.readKeyboardStartWidth() + step * (options.direction ?? -1);
    if (event.key === 'Home') desired = 0;
    if (event.key === 'End') desired = containerWidth;
    if (desired === undefined) return;
    options.pauseFollowing();
    event.preventDefault();
    event.stopPropagation?.();
    options.setWidth(clamp(desired));
  };

  return {
    onPointerDown,
    onKeyDown,
    dispose: () => stopDrag(true),
  };
}

function browserTargets(): DetailSplitterInteractionTargets {
  return {
    pointerEvents: {
      addEventListener: (type, listener, options) => {
        window.addEventListener(type, listener as unknown as EventListener, options);
      },
      removeEventListener: (type, listener) => {
        window.removeEventListener(type, listener as unknown as EventListener);
      },
    },
    bodyClassList: { add: (...names) => document.body.classList.add(...names), remove: (...names) => document.body.classList.remove(...names) },
    keyboardEvents: typeof window === 'undefined' ? undefined : window,
  };
}

export function useDetailSplitter(options: DetailSplitterInteractionOptions): DetailSplitterHandlers & Pick<DetailSplitterInteraction, 'dispose'> {
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  }, [options]);
  const interactionRef = useRef<DetailSplitterInteraction | undefined>(undefined);
  if (interactionRef.current === undefined) {
    interactionRef.current = createDetailSplitterInteraction({
      direction: options.direction, bodyClassName: options.bodyClassName, captureEscape: options.captureEscape,
      clampWidth: (width, containerWidth) => (optionsRef.current.clampWidth ?? clampDetailWidth)(width, containerWidth),
      readContainerWidth: () => optionsRef.current.readContainerWidth(),
      readPointerStartWidth: () => optionsRef.current.readPointerStartWidth(),
      readKeyboardStartWidth: () => optionsRef.current.readKeyboardStartWidth(),
      setWidth: (width) => optionsRef.current.setWidth(width),
      pauseFollowing: () => optionsRef.current.pauseFollowing(),
    }, browserTargets());
  }
  const interaction = interactionRef.current;
  useEffect(() => () => interaction.dispose(), [interaction]);
  const ref = useCallback((instance: HTMLDivElement | null): void => {
    if (instance === null) interaction.dispose();
  }, [interaction]);
  return { ...interaction, ref };
}
