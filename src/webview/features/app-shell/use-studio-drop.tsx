import { useEffect, useRef, useState } from 'react';
import type { SourceDropMessage } from '@shared/contracts/intake';
import { isStudioSourceDrag, resolveStudioDrop } from './studio-drop';

type StudioDropIntake = ((payload: SourceDropMessage) => void) & {
  /** Capture the intake owner's lifetime before asynchronous byte reads. */
  captureIntake?: () => () => boolean;
};

export function useStudioDrop(onDropIntake: StudioDropIntake | undefined,
  onOpenImport: () => void): { dragging: boolean; notice: string; clearNotice: () => void } {
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef<{ isCurrent: () => boolean } | undefined>(undefined);
  const callbacks = useRef({ onDropIntake, onOpenImport });
  callbacks.current = { onDropIntake, onOpenImport };
  useEffect(() => {
    let depth = 0;
    let disposed = false;
    const reset = (): void => { depth = 0; setDragging(false); };
    const enter = (event: DragEvent): void => {
      if (!isStudioSourceDrag(event.dataTransfer)) return;
      event.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const over = (event: DragEvent): void => {
      if (!isStudioSourceDrag(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const leave = (event: DragEvent): void => {
      if (!isStudioSourceDrag(event.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0 || event.relatedTarget === null) reset();
    };
    const drop = (event: DragEvent): void => {
      if (!isStudioSourceDrag(event.dataTransfer) || !event.dataTransfer) return;
      event.preventDefault();
      event.stopPropagation();
      reset();
      if (pending.current?.isCurrent()) return;
      const { onDropIntake, onOpenImport } = callbacks.current;
      onOpenImport();
      if (!onDropIntake) {
        setNotice('File drop is not connected in this view yet. Open Import and use Choose files.');
        return;
      }
      const intakeIsCurrent = onDropIntake.captureIntake?.() ?? (() => true);
      const operation = { isCurrent: () => !disposed && intakeIsCurrent() };
      pending.current = operation;
      setNotice('');
      void resolveStudioDrop(event.dataTransfer).then((payload) => {
        if (!operation.isCurrent()) return;
        onDropIntake(payload);
        if (payload.type === 'import-jsonl') setNotice('Local path unavailable: imported a bounded temporary copy. Use Save As to keep a separate file.');
      }).catch((error: unknown) => {
        if (operation.isCurrent()) setNotice(error instanceof Error ? error.message : 'Unable to import this source. Use Choose files.');
      }).finally(() => { if (pending.current === operation) pending.current = undefined; });
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', reset);
    window.addEventListener('blur', reset);
    return () => {
      disposed = true;
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('blur', reset);
    };
  }, []);
  return { dragging, notice, clearNotice: () => setNotice('') };
}

export function StudioDropFeedback({ dragging, notice, onDismiss }: {
  dragging: boolean; notice: string; onDismiss: () => void;
}): React.JSX.Element | null {
  if (dragging) return <div className="studio-drop-overlay" role="status">Drop one JSONL / NDJSON source to preview</div>;
  if (!notice) return null;
  return <div className="studio-drop-notice" role="alert"><span>{notice}</span>
    <button type="button" className="studio-drawer-button" onClick={onDismiss}>Dismiss</button></div>;
}
