import { legacyRowProjectionPlan, rowProjectionPlanCovers } from '@shared/row-projection';
import type { ExtensionMessage } from '@shared/types';
import { selectedRecordColumns } from '@features/record-query/model';
import { rowProjectionPlanForView } from '@features/record-query/row-projection-policy';
import type { RowQueryController, RowsRequestOptions } from '@features/record-query/row-query-controller';
import { acceptedRowsNeedProfileRefresh, projectionIntentKey } from '@features/workspace/projections';
import type { WorkspaceState } from '@webview/state';

function missingProjectionIntent(state: WorkspaceState, datasetTableLens: boolean): string | undefined {
  if (state.page === undefined || state.summary === undefined) return undefined;
  const profileId = state.summary.profileId;
  const required = rowProjectionPlanForView(state.activeTab, state.displayMode, profileId, datasetTableLens);
  const available = state.page.projection ?? legacyRowProjectionPlan(state.pageProjectionProfileId ?? profileId);
  if (rowProjectionPlanCovers(available, required) && !acceptedRowsNeedProfileRefresh(state)) return undefined;
  return projectionIntentKey(state, required);
}

/** Owns automatic page supplements and the retry retained for one mounted reader. */
export function createReaderPageSupplement(setFailed: (failed: boolean) => void) {
  let attemptedProjection: string | undefined;
  let failedRequest: RowsRequestOptions | undefined;

  return {
    clearFailure(): void {
      failedRequest = undefined;
      setFailed(false);
    },

    retireRetry(): void {
      failedRequest = undefined;
    },

    // Capture the request while it still belongs to the query controller.
    recordFailure(message: Extract<ExtensionMessage, { type: 'ERROR' }>, state: WorkspaceState,
      datasetTableLens: boolean, query: Pick<RowQueryController, 'retryOptionsFor'>): void {
      failedRequest = message.payload.recoverable && message.payload.code !== 'SNAPSHOT_MISMATCH'
        && message.payload.code !== 'SNAPSHOT_RELOAD_FAILED' ? query.retryOptionsFor(message.requestId) : undefined;
      setFailed(true);
      const intent = missingProjectionIntent(state, datasetTableLens);
      if (intent !== undefined) attemptedProjection = intent;
    },

    optionsAfterCommit(state: WorkspaceState, datasetTableLens: boolean, failed: boolean,
      query: Pick<RowQueryController, 'currentViewportOptions'>): RowsRequestOptions | undefined {
      const intent = missingProjectionIntent(state, datasetTableLens);
      const refreshProjection = intent !== undefined && attemptedProjection !== intent;
      attemptedProjection = intent;
      // The viewport request includes the selected columns with the new projection.
      if (refreshProjection) return query.currentViewportOptions();
      if (failed) return undefined;
      const columns = selectedRecordColumns(state.columns, state.schema, state.columnVisibility);
      if (!columns?.some(column => state.columnVisibility[column.id] === true
        && !state.columns.some(current => current.id === column.id))) return undefined;
      return { ...query.currentViewportOptions(), columns };
    },

    retryOptions(state: WorkspaceState, datasetTableLens: boolean,
      query: Pick<RowQueryController, 'currentViewportOptions'>): RowsRequestOptions {
      return {
        ...(failedRequest ?? query.currentViewportOptions()),
        projection: rowProjectionPlanForView(state.activeTab, state.displayMode, state.summary?.profileId, datasetTableLens),
      };
    },

    retryForCurrentFailure(retry: () => void): (() => void) | undefined {
      const request = failedRequest;
      if (request === undefined) return undefined;
      return () => {
        if (failedRequest === request) retry();
      };
    },
  };
}
