import { useCallback, useRef, useState } from 'react';
import type { StudioSessionSelection } from '@shared/contracts/studio-sessions';
import { useStudioReaderAttachment } from './use-studio-reader-attachment';

type SessionInfoOwner =
  | { readonly type: 'handoff'; readonly explicitOwner: string | undefined; readonly readerRevision: number }
  | { readonly type: 'selection'; readonly explicitOwner: string | undefined; readonly selected: StudioSessionSelection; readonly confirmedRevision?: number };

export function useStudioReaderBridge(generation: string) {
  const [sessionIntent, setSessionIntent] = useState<StudioSessionSelection>();
  const pendingOpen = useRef<string | undefined>(undefined);
  const sessionInfoOwner = useRef<SessionInfoOwner | undefined>({ type: 'handoff', explicitOwner: undefined, readerRevision: 0 });

  const { reader, readerAddress, readerRevision, readerShown, currentSession, retireReader, clearConfirmation, clearCurrentSession } =
    useStudioReaderAttachment(generation, {
      onShown: value => {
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
      },
    });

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
  }, [readerRevision]);
  const clearIntent = useCallback(() => {
    sessionInfoOwner.current = undefined;
    setSessionIntent(undefined);
  }, []);
  const clearSession = useCallback(() => {
    clearIntent();
    clearConfirmation();
  }, [clearIntent, clearConfirmation]);
  const clearCatalogSelection = useCallback(() => {
    sessionInfoOwner.current = undefined;
    // A disabled catalog can hide the marker while the physically shown reader remains active.
    clearCurrentSession();
  }, [clearCurrentSession]);

  return { reader, readerAddress, readerShown, sessionIntent, currentSession, beginOpen, ownsOpen, beginHandoff,
    clearIntent, retireReader, clearSession, clearCatalogSelection };
}
