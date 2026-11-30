import { useLayoutEffect, useRef } from 'react';
import type React from 'react';
import { hasVisibleRevealTarget, type RevealMessage } from './reveal-controller';

/** React commit starts bounded DOM observation; background rAF is not required. */
export function useRevealDom(
  target: RevealMessage | undefined,
  containerRef: React.RefObject<HTMLDivElement | null>,
  seek: (resized?: boolean) => boolean,
  onRendered: ((requestId: string, ordinal: string) => void) | undefined,
  onTerminated: () => void,
  owner: object,
): void {
  const callbacks = useRef({ seek, onRendered, onTerminated });
  callbacks.current = { seek, onRendered, onTerminated };
  const observation = useRef<{ owner: object; attempts: number; deadline: number; settled: boolean;
    previous?: { top: number; bottom: number; left: number; right: number } | undefined } | undefined>(undefined);
  if (observation.current?.owner !== owner) {
    observation.current = { owner, attempts: 0, deadline: 0, settled: false };
  }
  const enabled = onRendered !== undefined;
  useLayoutEffect(() => {
    const current = observation.current;
    if (target === undefined || !enabled || !current || current.owner !== owner || current.settled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const live = (): boolean => !stopped && observation.current === current;
    const terminate = (): void => {
      if (!live() || current.settled) return;
      current.settled = true;
      callbacks.current.onTerminated();
    };
    current.deadline ||= Date.now() + 120 * 25;
    if (current.attempts >= 120 || Date.now() >= current.deadline || !callbacks.current.seek()) {
      terminate();
      return;
    }
    const verify = (): void => {
      if (!live() || current.settled) return;
      if (Date.now() >= current.deadline || !callbacks.current.seek(true)) { terminate(); return; }
      const container = containerRef.current;
      const row = container?.querySelector<HTMLElement>(
        `[data-row-ordinal="${target.payload.anchorOrdinal}"][data-row-generation="${CSS.escape(target.generation)}"]`,
      );
      if (container && row?.isConnected) {
        const viewport = container.getBoundingClientRect();
        const left = viewport.left + container.clientLeft;
        const clientTop = viewport.top + container.clientTop;
        const bottom = clientTop + container.clientHeight;
        const headerBottom = container.querySelector('.data-grid-header')?.getBoundingClientRect().bottom ?? clientTop;
        const top = Math.max(clientTop, headerBottom);
        const rect = row.getBoundingClientRect();
        const bounds = { top, bottom, left, right: left + container.clientWidth,
          width: container.clientWidth, height: Math.max(0, bottom - top) };
        if (hasVisibleRevealTarget(bounds, rect, document.hidden)) {
          const previous = current.previous;
          if (previous && Math.abs(previous.top - rect.top) < 0.5 && Math.abs(previous.bottom - rect.bottom) < 0.5
            && Math.abs(previous.left - rect.left) < 0.5 && Math.abs(previous.right - rect.right) < 0.5) {
            current.settled = true;
            callbacks.current.onRendered?.(target.requestId, target.payload.anchorOrdinal);
            return;
          }
          current.previous = { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        } else current.previous = undefined;
      } else current.previous = undefined;
      if (++current.attempts < 120) timer = setTimeout(verify, 25);
      else terminate();
    };
    timer = setTimeout(verify, 0);
    return () => { stopped = true; current.previous = undefined; if (timer !== undefined) clearTimeout(timer); };
  }, [target, containerRef, enabled, owner]);
}
