import { useEffect, type RefObject } from 'react';
import { shouldCloseDetailOnEscape, type WorkspaceState } from '../../state';

/** Query owns Escape before reader detail; AppShell observes the same priority. */
export function useDetailEscape(stateRef: RefObject<WorkspaceState>, closeDetail: () => void, queryOpen: boolean): void {
  useEffect(() => {
    if (queryOpen) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (!event.defaultPrevented && !event.isComposing && !queryOpen
        && shouldCloseDetailOnEscape(event.key, stateRef.current)) {
        event.preventDefault();
        closeDetail();
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [closeDetail, queryOpen, stateRef]);
}
