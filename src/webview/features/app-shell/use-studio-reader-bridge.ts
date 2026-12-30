import { useCallback, useEffect, useRef, useState } from 'react';
import { isStudioReaderEnvelope, sameStudioReaderAddress, type StudioReaderAttached, type StudioReaderShown } from '@shared/contracts/studio-reader';
import type { StudioSessionSelection } from '@shared/contracts/studio-sessions';

type SessionInfoOwner =
  | { readonly type: 'handoff'; readonly explicitOwner: string | undefined; readonly readerRevision: number }
  | { readonly type: 'selection'; readonly explicitOwner: string | undefined; readonly selected: StudioSessionSelection; readonly confirmedRevision?: number };

export function useStudioReaderBridge(generation: string) {
  const [reader, setReader] = useState<StudioReaderAttached>();
  const [sessionIntent, setSessionIntent] = useState<StudioSessionSelection>();
  const [currentSession, setCurrentSession] = useState<StudioSessionSelection>();
  const readerAddress = useRef<StudioReaderAttached | undefined>(undefined);
  const confirmedReader = useRef<StudioReaderShown | undefined>(undefined);
  const readerRevision = useRef(0);
  const pendingOpen = useRef<string | undefined>(undefined);
  const sessionInfoOwner = useRef<SessionInfoOwner | undefined>({ type: 'handoff', explicitOwner: undefined, readerRevision: 0 });

  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      const value = event.data;
      if (!isStudioReaderEnvelope(value) || value.generation !== generation) return;
      if (value.type === 'STUDIO_READER_ATTACHED') {
        if (value.navigationRevision <= readerRevision.current) return;
        readerRevision.current = value.navigationRevision;
        readerAddress.current = value;
        setReader(value);
      } else if (value.type === 'STUDIO_READER_SHOWN') {
        const attached = readerAddress.current;
        if (!attached || !sameStudioReaderAddress(value, attached)
          || value.navigationRevision !== readerRevision.current || value.source.documentId !== attached.source.documentId
          || value.source.generation !== attached.source.generation || value.source.epoch !== attached.source.epoch) return;
        confirmedReader.current = value;
        setCurrentSession(value.selected);
        const owner = sessionInfoOwner.current;
        if (owner === undefined || owner.explicitOwner !== pendingOpen.current) return;
        if (owner.type === 'handoff') {
          if (value.navigationRevision <= owner.readerRevision) return;
        } else {
          if (value.selected.sourceId !== owner.selected.sourceId || value.selected.nativeId !== owner.selected.nativeId) return;
          // Only a later reveal of the confirmed session can change the intent's generation.
          if (value.selected.generation !== owner.selected.generation
            && (owner.confirmedRevision === undefined || value.navigationRevision <= owner.confirmedRevision)) return;
        }
        sessionInfoOwner.current = { type: 'selection', explicitOwner: owner.explicitOwner, selected: value.selected, confirmedRevision: value.navigationRevision };
        setSessionIntent(value.selected);
      } else if (value.type === 'STUDIO_READER_RETIRED') {
        readerRevision.current = Math.max(readerRevision.current, value.navigationRevision);
        if (readerAddress.current && sameStudioReaderAddress(readerAddress.current, value)) readerAddress.current = undefined;
        if (value.reason !== 'superseded' && confirmedReader.current && sameStudioReaderAddress(confirmedReader.current, value)) {
          confirmedReader.current = undefined;
          setCurrentSession(undefined);
        }
        setReader(current => current && sameStudioReaderAddress(current, value) ? undefined : current);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [generation]);

  const beginOpen = useCallback((requestId: string, selected: StudioSessionSelection) => {
    // The intent outlives a terminal reply, fencing previously pending handoffs.
    pendingOpen.current = requestId;
    sessionInfoOwner.current = { type: 'selection', explicitOwner: requestId, selected };
    setSessionIntent(selected);
  }, []);
  const ownsOpen = useCallback((requestId: string) => pendingOpen.current === requestId, []);
  const beginHandoff = useCallback(() => {
    sessionInfoOwner.current = { type: 'handoff', explicitOwner: pendingOpen.current, readerRevision: readerRevision.current };
    setSessionIntent(undefined);
  }, []);
  const clearIntent = useCallback(() => {
    sessionInfoOwner.current = undefined;
    setSessionIntent(undefined);
  }, []);
  const retireReader = useCallback(() => {
    readerAddress.current = undefined;
    setReader(undefined);
  }, []);
  const clearSession = useCallback(() => {
    confirmedReader.current = undefined;
    clearIntent();
    setCurrentSession(undefined);
  }, [clearIntent]);
  const clearCatalogSelection = useCallback(() => {
    sessionInfoOwner.current = undefined;
    setCurrentSession(undefined);
  }, []);
  const readerShown = reader !== undefined && confirmedReader.current !== undefined && sameStudioReaderAddress(confirmedReader.current, reader);

  return { reader, readerAddress, readerShown, sessionIntent, currentSession, beginOpen, ownsOpen, beginHandoff,
    clearIntent, retireReader, clearSession, clearCatalogSelection };
}
