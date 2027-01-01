import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { confirmsStudioReader, isStudioReaderEnvelope, sameStudioReaderAddress, type StudioReaderAttached, type StudioReaderShown } from '@shared/contracts/studio-reader';
import type { StudioSessionSelection } from '@shared/contracts/studio-sessions';
import { retiresStudioReader } from './studio-reader-retirement';

interface AttachmentEvents {
  readonly onAttached?: () => void;
  readonly onShown?: (shown: StudioReaderShown) => void;
}

export function useStudioReaderAttachment(generation: string | undefined, events: AttachmentEvents) {
  const [reader, setReader] = useState<StudioReaderAttached>();
  const [shownReader, setShownReader] = useState<StudioReaderShown>();
  const [currentSession, setCurrentSession] = useState<StudioSessionSelection>();
  const readerAddress = useRef<StudioReaderAttached | undefined>(undefined);
  const readerRevision = useRef(0);

  const retireReader = useCallback(() => {
    readerAddress.current = undefined;
    setReader(undefined);
  }, []);
  const clearCurrentSession = useCallback(() => setCurrentSession(undefined), []);
  const clearConfirmation = useCallback(() => {
    setShownReader(undefined);
    clearCurrentSession();
  }, [clearCurrentSession]);
  const onAttached = useEffectEvent(() => events.onAttached?.());
  const onShown = useEffectEvent((shown: StudioReaderShown) => events.onShown?.(shown));

  useEffect(() => {
    if (generation === undefined) return;
    const receive = ({ data }: MessageEvent<unknown>): void => {
      if (!isStudioReaderEnvelope(data) || data.generation !== generation) return;
      if (data.type === 'STUDIO_READER_ATTACHED') {
        if (data.navigationRevision <= readerRevision.current) return;
        readerRevision.current = data.navigationRevision;
        // Captured reader actions must see the replacement before React commits the new view.
        readerAddress.current = data;
        setReader(data);
        onAttached();
      } else if (data.type === 'STUDIO_READER_SHOWN') {
        const attached = readerAddress.current;
        if (attached === undefined || data.navigationRevision !== readerRevision.current || !confirmsStudioReader(data, attached)) return;
        setShownReader(data);
        setCurrentSession(data.selected);
        onShown(data);
      } else if (data.type === 'STUDIO_READER_RETIRED') {
        if (!retiresStudioReader(data, readerAddress.current, readerRevision.current)) return;
        readerRevision.current = data.navigationRevision;
        retireReader();
        if (data.reason !== 'superseded') clearConfirmation();
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [generation, retireReader, clearConfirmation]);

  const readerShown = reader !== undefined && shownReader !== undefined && sameStudioReaderAddress(shownReader, reader);
  return { reader, readerAddress, readerRevision, readerShown, currentSession, retireReader, clearConfirmation, clearCurrentSession };
}
