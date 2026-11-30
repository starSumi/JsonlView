import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { DEFAULT_WATERFALL_PREFERENCE } from '@shared/contracts/waterfall-preference';
import { isExtensionMessage, type VsCodeMessageClient } from '@webview/protocol-client';
import type { ExtensionMessage } from '@shared/types';
import type { AppRuntime } from '@webview/runtime/app-runtime';

const FAILED_NOTICE = 'View choice was not saved. Toggle again to retry.';
export type WaterfallPreferenceObserver = (message: ExtensionMessage) => void;

/** One global Host preference; this hook owns only an optimistic panel projection. */
export function useWaterfallPreference(runtime: AppRuntime, client: VsCodeMessageClient, active: boolean,
  observeMessage: (observer: WaterfallPreferenceObserver) => () => void): {
  expanded: boolean; preferenceNotice: string | undefined; onExpandedChange: (expanded: boolean) => void;
} {
  const [view, setView] = useState(() => ({ expanded: (runtime.waterfallPreference ?? DEFAULT_WATERFALL_PREFERENCE).preference.expanded,
    notice: undefined as string | undefined }));
  const saved = useRef(runtime.waterfallPreference ?? DEFAULT_WATERFALL_PREFERENCE);
  const failedRevision = useRef(-1);
  const pending = useRef<{ id: string; expanded: boolean } | undefined>(undefined);
  const current = useRef({ active, expanded: view.expanded });
  current.current = { active, expanded: view.expanded };
  const identity = JSON.stringify([client.session.documentId, client.session.generation, client.session.epoch]);
  const owner = useRef(identity); owner.current = identity;
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = active && owner.current === identity;
    if (!active) {
      if (pending.current) client.cancelRequest(pending.current.id);
      pending.current = undefined;
      setView(value => ({ ...value, notice: undefined }));
    }
    return () => { mounted.current = false; };
  }, [client, active, identity]);

  // Saved preference observation survives Query placement and document visibility changes.
  useLayoutEffect(() => {
    let live = true;
    const unsubscribe = observeMessage(message => {
      if (!live || owner.current !== identity || !isExtensionMessage(message)) return;
      const session = client.session;
      if (message.documentId !== session.documentId || message.generation !== session.generation || message.epoch !== session.epoch) return;
      if (message.type === 'ERROR' && pending.current?.id === message.requestId) {
        failedRevision.current = Math.max(failedRevision.current, saved.current.revision);
        pending.current = undefined; setView(value => ({ ...value, notice: FAILED_NOTICE })); return;
      }
      if (message.type !== 'WATERFALL_PREFERENCE') return;
      const snapshot = message.payload;
      if (message.delivery === 'broadcast') {
        if (snapshot.persistence === 'failed' || snapshot.revision < saved.current.revision) return;
        saved.current = snapshot;
        if (!pending.current && snapshot.revision > failedRevision.current) setView({ expanded: snapshot.preference.expanded, notice: undefined });
      } else if (message.delivery === 'reply' && message.requestId === pending.current?.id) {
        pending.current = undefined;
        if (snapshot.persistence === 'failed') {
          failedRevision.current = Math.max(failedRevision.current, snapshot.revision);
          setView(value => ({ ...value, notice: FAILED_NOTICE }));
        } else {
          failedRevision.current = -1;
          if (snapshot.revision >= saved.current.revision) saved.current = snapshot;
          setView({ expanded: saved.current.preference.expanded, notice: undefined });
        }
      }
    });
    return () => { live = false; unsubscribe(); if (pending.current) client.cancelRequest(pending.current.id); pending.current = undefined; };
  }, [client, identity, observeMessage]);

  useLayoutEffect(() => {
    if (!pending.current) return;
    const request = pending.current;
    const timer = setTimeout(() => {
      if (pending.current !== request || current.current.expanded !== view.expanded) return;
      pending.current = undefined; client.cancelRequest(request.id);
      failedRevision.current = Math.max(failedRevision.current, saved.current.revision);
      setView(value => ({ ...value, notice: FAILED_NOTICE }));
    }, 5000);
    return () => clearTimeout(timer);
  }, [client, view]);

  const onExpandedChange = useCallback((expanded: boolean): void => {
    if (!mounted.current || owner.current !== identity
      || identity !== JSON.stringify([client.session.documentId, client.session.generation, client.session.epoch])
      || !current.current.active || typeof expanded !== 'boolean' || expanded === current.current.expanded) return;
    if (pending.current) client.cancelRequest(pending.current.id);
    current.current.expanded = expanded;
    failedRevision.current = -1;
    setView({ expanded, notice: 'Saving view choice…' });
    try { pending.current = { id: client.send('SET_WATERFALL_PREFERENCE', { version: 1, expanded }).id, expanded }; }
    catch { failedRevision.current = Math.max(failedRevision.current, saved.current.revision);
      pending.current = undefined; setView({ expanded, notice: FAILED_NOTICE }); }
  }, [client, identity]);
  return { expanded: view.expanded, preferenceNotice: view.notice, onExpandedChange };
}
