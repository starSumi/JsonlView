import { useCallback, useEffect, useRef, useState } from 'react';
import { WebviewRevealController, type RevealMessage, type WebviewRevealPorts } from './reveal-controller';

/** React commit boundary for the single Host intent and its replaceable page/render owner. */
export function usePhysicalReveal(ports: Omit<WebviewRevealPorts, 'onChange'>, active: boolean, table: boolean) {
  const [revealTarget, setRevealTarget] = useState<RevealMessage>();
  const [queuedReveal, setQueuedReveal] = useState<RevealMessage>();
  const queuedRef = useRef<RevealMessage | undefined>(undefined);
  const queuedProjectionRef = useRef<RevealMessage | undefined>(undefined);
  const loadingRef = useRef(false);
  const [projection, setProjection] = useState(0);
  const controllerRef = useRef<WebviewRevealController | undefined>(undefined);
  if (controllerRef.current === undefined) {
    controllerRef.current = new WebviewRevealController({ ...ports, onChange: setRevealTarget,
      load: ordinal => {
        loadingRef.current = true;
        try { return ports.load(ordinal); }
        finally { loadingRef.current = false; }
      } });
  }
  const revealController = controllerRef.current;
  const clearQueued = useCallback(() => {
    queuedRef.current = undefined;
    queuedProjectionRef.current = undefined;
    setQueuedReveal(undefined);
  }, []);
  const invalidateReveal = useCallback(() => { clearQueued(); revealController.invalidate(); }, [clearQueued, revealController]);
  const cancelReveal = useCallback(() => { clearQueued(); revealController.cancel(); }, [clearQueued, revealController]);
  const queueReveal = useCallback((message: RevealMessage) => {
    revealController.cancel();
    queuedRef.current = message;
    queuedProjectionRef.current = undefined;
    setQueuedReveal(message);
  }, [revealController]);
  const prepareRevealProjection = useCallback(() => {
    const queued = queuedRef.current;
    if (queued) queuedProjectionRef.current = queued;
    const pending = revealController.prepareProjection();
    if (pending) setProjection(revision => revision + 1);
    return queued !== undefined || pending;
  }, [revealController]);
  const onRowsRequestStarted = useCallback(() => { if (!loadingRef.current) invalidateReveal(); }, [invalidateReveal]);
  const onRevealRendered = useCallback((requestId: string, ordinal: string) => {
    revealController.rendered(requestId, ordinal);
  }, [revealController]);
  useEffect(() => { if (!active) cancelReveal(); }, [active, cancelReveal]);
  useEffect(() => {
    if (queuedReveal === undefined || queuedRef.current !== queuedReveal || !table || !active) return;
    const refreshProjection = queuedProjectionRef.current === queuedReveal;
    clearQueued();
    revealController.begin(queuedReveal, refreshProjection);
  }, [active, clearQueued, queuedReveal, revealController, table]);
  useEffect(() => { if (active && projection > 0) revealController.resumeProjection(); }, [active, revealController, projection]);
  useEffect(() => () => cancelReveal(), [cancelReveal]);
  return { revealController, revealTarget, queuedReveal, queueReveal, prepareRevealProjection,
    invalidateReveal, onRowsRequestStarted, onRevealRendered };
}
