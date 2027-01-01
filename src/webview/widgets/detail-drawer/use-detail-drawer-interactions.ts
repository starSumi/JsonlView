import { useCallback, useEffect, type MutableRefObject } from 'react';
import type { RecordRef } from '@shared/types';
import { canReadSnapshot, type WorkspaceState } from '@webview/state';
import { sameRecordRef } from '@webview/record-identity';

export const DETAIL_DRAWER_ID = 'record-detail';

export function useDetailDrawerInteractions(
  state: WorkspaceState,
  openIntentRef: MutableRefObject<boolean>,
  onRequestDetail: (ref: RecordRef, full?: boolean, select?: boolean) => void,
  onClose: () => void,
  drawerId: string,
  visible = true,
) {
  const { detailOpen, rows, selectedRef } = state;
  openIntentRef.current = detailOpen;
  const selectedRowIndex = selectedRef === undefined
    ? -1
    : rows.findIndex((row) => sameRecordRef(row.ref, selectedRef));
  const canNavigate = detailOpen && selectedRowIndex >= 0 && state.detailStale !== true
    && state.pending.rows === undefined && canReadSnapshot(state.invalidationReason);

  const navigate = useCallback((offset: -1 | 1): boolean => {
    if (!canNavigate) return false;
    const next = rows[selectedRowIndex + offset];
    if (next === undefined) return false;
    onRequestDetail(next.ref, false, true);
    return true;
  }, [canNavigate, onRequestDetail, rows, selectedRowIndex]);

  const onNavigatePrevious = useCallback((): void => { navigate(-1); }, [navigate]);
  const onNavigateNext = useCallback((): void => { navigate(1); }, [navigate]);
  const toggle = useCallback((): void => {
    if (openIntentRef.current) {
      onClose();
      return;
    }
    if (selectedRef !== undefined) onRequestDetail(selectedRef, false, false);
  }, [onClose, onRequestDetail, openIntentRef, selectedRef]);

  useEffect(() => {
    if (!detailOpen || !visible) return;
    const navigateFromDetailHeader = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      const detail = document.getElementById(drawerId);
      const target = event.target;
      if (!(target instanceof Node) || !detail?.contains(target)) return;
      if (target instanceof HTMLElement
        && target.closest('input, textarea, select, [contenteditable="true"], [role="tab"], .detail-content')) return;
      if (navigate(event.key === 'ArrowLeft' ? -1 : 1)) event.preventDefault();
    };
    document.addEventListener('keydown', navigateFromDetailHeader);
    return () => document.removeEventListener('keydown', navigateFromDetailHeader);
  }, [detailOpen, drawerId, navigate, visible]);

  const navigationProps = {
    canNavigatePrevious: canNavigate && selectedRowIndex > 0,
    canNavigateNext: canNavigate && selectedRowIndex < rows.length - 1,
    onNavigatePrevious,
    onNavigateNext,
  };
  const headerProps = {
    detailControls: drawerId,
    detailVisible: detailOpen,
    detailDisabled: !detailOpen && (selectedRef === undefined
      || selectedRef.generation !== state.summary?.snapshot.generation
      || !canReadSnapshot(state.invalidationReason)),
    onToggleDetail: toggle,
  };
  return {
    toggle,
    headerProps,
    navigationProps,
  };
}
