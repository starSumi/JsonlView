import { type Dispatch, useCallback, useEffect, useRef } from 'react';
import { compileQueryCondition, validateQueryDraft } from '@features/record-query';
import type { InsightDimension, InsightScope } from '@shared/types';
import type { RowQueryController } from '@webview/features/record-query/row-query-controller';
import { shouldIssueInsightRequest } from '@webview/insight-request';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import { canReadSnapshot, type RequestKind, type WorkspaceAction, type WorkspaceState } from '@webview/state';
import { fallbackColumns } from '@webview/views';

interface InsightRequestsOptions {
  readonly active: boolean;
  readonly client: VsCodeMessageClient;
  readonly query: RowQueryController;
  readonly state: WorkspaceState;
  readonly stateRef: { current: WorkspaceState };
  readonly invalidation: { current: WorkspaceState['invalidationReason'] };
  readonly dispatch: Dispatch<WorkspaceAction>;
  readonly setRequestError: (error: string | undefined) => void;
  readonly finishCancelled: (kind: RequestKind, ids: string[]) => void;
}

interface InsightRequestOptions {
  readonly dimension?: InsightDimension;
  readonly scope?: InsightScope;
  readonly minimumRevision?: number;
  readonly automatic?: boolean;
}

export function useInsightRequests({ active, client, query, state, stateRef, invalidation, dispatch,
  setRequestError, finishCancelled }: InsightRequestsOptions) {
  const revision = useRef(state.analysisIntentRevision);

  const requestInsights = useCallback((options?: InsightRequestOptions): void => {
    if (!canReadSnapshot(invalidation.current) || client.hasPending('profile')) return;
    const workspace = stateRef.current;
    const summary = workspace.summary;
    if (summary?.profileVersion === undefined) return;
    const dimension = options?.dimension ?? workspace.insightDimension;
    const scope = options?.scope ?? workspace.insightScope;
    if (scope === 'current-view' && !validateQueryDraft(query.query, query.queryMode).ok) return;
    const predicate = scope === 'current-view' ? compileQueryCondition({
      query: query.query,
      queryMode: query.queryMode,
      filters: query.filters,
      ...(query.rowTypes === undefined ? {} : { rowTypes: query.rowTypes }),
      filterColumns: workspace.columns.length > 0 ? workspace.columns : fallbackColumns(workspace.rows),
    }) : undefined;
    const intentRevision = Math.max(revision.current, workspace.analysisIntentRevision,
      options?.minimumRevision ?? 0) + 1;
    const intent = {
      version: 1 as const,
      intentRevision,
      dimension,
      scope,
      document: {
        documentId: summary.snapshot.documentId,
        generation: summary.snapshot.generation,
        ...(summary.snapshot.epoch === undefined ? {} : { sourceEpoch: summary.snapshot.epoch }),
      },
      profile: { id: summary.profileId, version: summary.profileVersion },
      ...(predicate === undefined ? {} : { predicate }),
    };
    if (!shouldIssueInsightRequest(intent, workspace.failedAnalysisIntent, options?.automatic === true)) return;
    finishCancelled('insights', client.cancel('insights'));
    revision.current = intentRevision;
    setRequestError(undefined);
    dispatch({ type: 'SET_ANALYSIS_INTENT', intent });
    const request = client.send('GET_INSIGHTS', { intent });
    dispatch({ type: 'REQUEST_SENT', request });
  }, [client, dispatch, finishCancelled, invalidation, query, setRequestError, stateRef]);

  const { activeTab, analysisIntent, analysisIntentRevision, insights, invalidationReason, pending, summary } = state;
  useEffect(() => {
    revision.current = Math.max(revision.current, analysisIntentRevision);
    if (!active) return;
    if (pending.insights && (analysisIntent === undefined || activeTab !== 'insights')) {
      finishCancelled('insights', client.cancel('insights'));
      return;
    }
    if (canReadSnapshot(invalidationReason) && activeTab === 'insights' && summary
      && !insights && !pending.insights && !pending.profile) {
      requestInsights({ automatic: true, minimumRevision: analysisIntentRevision });
    }
  }, [active, activeTab, analysisIntent, analysisIntentRevision, client, finishCancelled,
    insights, invalidationReason, pending.insights, pending.profile, requestInsights, summary]);

  const changeDimension = (dimension: InsightDimension): void => {
    dispatch({ type: 'SET_INSIGHT_DIMENSION', dimension });
    requestInsights({ dimension, minimumRevision: analysisIntentRevision + 1 });
  };
  const changeScope = (scope: InsightScope): void => {
    dispatch({ type: 'SET_INSIGHT_SCOPE', scope });
    requestInsights({ scope, minimumRevision: analysisIntentRevision + 1 });
  };
  const refresh = (): void => requestInsights();

  return { changeDimension, changeScope, refresh };
}
