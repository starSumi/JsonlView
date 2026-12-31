import { useEffect, type RefObject } from 'react';
import { shouldCloseDetailOnEscape, type WorkspaceState } from '../../state';

/** Register Escape only while this reader owns the visible detail surface. */
export function useDetailEscape(stateRef: RefObject<WorkspaceState>, closeDetail: () => void, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (!event.defaultPrevented && !event.isComposing
        && shouldCloseDetailOnEscape(event.key, stateRef.current)) {
        event.preventDefault();
        closeDetail();
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [active, closeDetail, stateRef]);
}
