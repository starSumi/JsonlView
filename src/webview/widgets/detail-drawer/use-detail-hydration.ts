import { useEffect, type RefObject } from 'react';
import type { RecordRef } from '@shared/types';
import { canReadSnapshot, type WorkspaceState } from '@webview/state';
import { sameRecordRef, recordRefKey } from '@webview/record-identity';
import { shouldAutomaticallyHydrateSelectedRecord } from '@webview/full-record-intent';

/** Recovery and hydration keep the reader's exact detail intent; hidden Studio reads stay dormant. */
export function useDetailHydration(state: WorkspaceState, detailActive: boolean,
  invalidationRef: RefObject<WorkspaceState['invalidationReason']>, automaticFullDetailKeyRef: RefObject<string | undefined>,
  selectedDetailKeyRef: RefObject<string | undefined>, requestDetail: (ref: RecordRef, full?: boolean, select?: boolean) => void): void {
  useEffect(() => {
    if (!detailActive || !state.detailOpen || !state.detailStale || state.rebuildDetail === undefined || state.pending.detail
      || !state.summary || !canReadSnapshot(state.invalidationReason)
      || !canReadSnapshot(invalidationRef.current)) return;
    // A recovery page is intentionally bounded and may not contain the pinned
    // record.  A rebased intent proves this is the same physical append-only
    // source, so request the detail directly by byte coordinates. Keep the
    // old payload marked stale until the response arrives; never relabel
    // cached content as the new snapshot.
    const ref = state.rebuildDetail.ref.generation === state.summary.snapshot.generation
      ? state.rebuildDetail.ref
      : undefined;
    if (ref === undefined) return;
    const key = `rebuild:${recordRefKey(ref)}`;
    if (automaticFullDetailKeyRef.current === key) return;
    automaticFullDetailKeyRef.current = key;
    requestDetail(ref, true, false);
  }, [automaticFullDetailKeyRef, invalidationRef, detailActive, requestDetail, state.detailOpen, state.detailStale, state.invalidationReason, state.pending.detail, state.rebuildDetail, state.summary]);

  useEffect(() => {
    const ref = state.selectedRef;
    if (!detailActive || !state.detailOpen || ref === undefined || state.detailStale || state.pending.detail
      || !canReadSnapshot(state.invalidationReason) || !canReadSnapshot(invalidationRef.current)
      || sameRecordRef(state.detail?.ref, ref)) return;
    const key = recordRefKey(ref);
    if (selectedDetailKeyRef.current === key) return;
    requestDetail(ref, false, false);
  }, [invalidationRef, selectedDetailKeyRef, detailActive, requestDetail, state.detail, state.detailOpen, state.detailStale, state.invalidationReason, state.pending.detail, state.selectedRef]);

  useEffect(() => {
    const detail = state.detail;
    if (!detailActive || detail === undefined || !sameRecordRef(state.selectedRef, detail.ref)) {
      return;
    }
    if (state.detailStale) return;
    if (
      !canReadSnapshot(state.invalidationReason)
      || !canReadSnapshot(invalidationRef.current)
      || !shouldAutomaticallyHydrateSelectedRecord(
        detail,
        state.selectedOrdinal,
        state.detailOpen,
        Boolean(state.pending.detail),
      )
    ) {
      return;
    }

    const key = `full:${recordRefKey(detail.ref)}`;
    if (automaticFullDetailKeyRef.current === key) return;
    automaticFullDetailKeyRef.current = key;
    requestDetail(detail.ref, true, false);
  }, [automaticFullDetailKeyRef, invalidationRef, detailActive, state.detailOpen, requestDetail, state.detail, state.detailStale, state.invalidationReason, state.pending.detail, state.selectedOrdinal, state.selectedRef]);
}
