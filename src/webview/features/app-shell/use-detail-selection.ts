import { useCallback, useRef, type Dispatch } from 'react';
import type { RecordRef } from '@shared/types';
import { useStudioInspectorActions, type StudioInspectorPresentation } from '@features/studio-reader/presentation';
import { useDetailDrawerInteractions } from '@widgets/detail-drawer';
import { recordRefKey, sameRecordRef } from '@webview/record-identity';
import type { RecordLineageUiController } from '@webview/features/record-lineage/controller';
import type { LineageNavigation } from '@webview/features/record-lineage/use-lineage-navigation';
import type { RowQueryController } from '@webview/features/record-query/row-query-controller';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import { canReadSnapshot, type RequestKind, type WorkspaceAction, type WorkspaceState } from '@webview/state';

interface DetailSelectionOptions {
  readonly state: WorkspaceState;
  readonly stateRef: { current: WorkspaceState };
  readonly client: VsCodeMessageClient;
  readonly inspector: StudioInspectorPresentation | undefined;
  readonly inspectorRef: { current: StudioInspectorPresentation | undefined };
  readonly dispatch: Dispatch<WorkspaceAction>;
  readonly lineageController: Pick<RecordLineageUiController, 'cancel'>;
  readonly lineageNavigationRef: { current: LineageNavigation | undefined };
  readonly queryController: Pick<RowQueryController, 'pauseFollowing'>;
  readonly finishCancelled: (kind: RequestKind, ids: string[]) => void;
  readonly invalidationRef: { current: WorkspaceState['invalidationReason'] };
  readonly detailIntentRef: { current: { ref: RecordRef; full: boolean } | undefined };
  readonly selectedDetailKeyRef: { current: string | undefined };
  readonly automaticFullDetailKeyRef: { current: string | undefined };
  readonly drawerId: string;
  readonly visible: boolean;
}

export function useDetailSelection(options: DetailSelectionOptions) {
  const {
    state, stateRef, client, inspector, inspectorRef, dispatch, lineageController, lineageNavigationRef,
    queryController, finishCancelled, invalidationRef, detailIntentRef, selectedDetailKeyRef,
    automaticFullDetailKeyRef, drawerId, visible,
  } = options;
  const detailToggleOpenRef = useRef(state.detailOpen);

  const requestDetail = useCallback((ref: RecordRef, full = false, select = true): void => {
    if (ref.generation !== client.session.generation) return;
    if (select) inspectorRef.current?.openRecord();
    detailToggleOpenRef.current = true;
    if (select) {
      lineageController.cancel();
      if (!lineageNavigationRef.current?.isNavigating()) lineageNavigationRef.current?.reset();
    }
    if (select) queryController.pauseFollowing();
    selectedDetailKeyRef.current = recordRefKey(ref);
    if (select) automaticFullDetailKeyRef.current = undefined;
    detailIntentRef.current = { ref, full };
    finishCancelled('detail', client.cancel('detail'));
    if (select) dispatch({ type: 'SELECT_ROW', ref, ordinal: ref.ordinal });
    if (!canReadSnapshot(invalidationRef.current)) return;
    const request = client.send('GET_DETAIL', { ref, ...(full ? { full: true } : {}) });
    dispatch({ type: 'REQUEST_SENT', request });
  }, [automaticFullDetailKeyRef, client, detailIntentRef, dispatch, finishCancelled, inspectorRef,
    invalidationRef, lineageController, lineageNavigationRef, queryController, selectedDetailKeyRef]);

  const closeDetail = useCallback((): void => {
    detailToggleOpenRef.current = false;
    lineageController.cancel(); lineageNavigationRef.current?.reset();
    detailIntentRef.current = undefined;
    finishCancelled('detail', client.cancel('detail'));
    dispatch({ type: inspectorRef.current ? 'HIDE_DETAIL' : 'CLOSE_DETAIL' });
  }, [client, detailIntentRef, dispatch, finishCancelled, inspectorRef, lineageController, lineageNavigationRef]);

  useStudioInspectorActions(inspector, () => {
    const current = stateRef.current;
    if (current.detailOpen) return;
    if (!current.selectedRef || current.selectedRef.generation !== client.session.generation) return;
    dispatch({ type: 'SELECT_ROW', ref: current.selectedRef });
    if (!current.pending.detail && !sameRecordRef(current.detail?.ref, current.selectedRef)) {
      requestDetail(current.selectedRef, false, false);
    }
  }, closeDetail);
  const detailRails = useDetailDrawerInteractions(state, detailToggleOpenRef, requestDetail, closeDetail, drawerId, visible);

  return { requestDetail, closeDetail, detailRails };
}
