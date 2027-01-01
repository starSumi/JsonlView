import { useEffect, useEffectEvent, useState, type Dispatch } from 'react';
import type { ExtensionMessage } from '@shared/types';
import { acceptedProfileSession, profileTransition, type AcceptedProfileSession } from './profile-transition';
import { legacyRowProjectionPlan, rowProjectionPlanCovers } from '@shared/row-projection';
import { nextInvalidationReason, canReadSnapshot, type PersistedWorkspaceState, type RequestKind, type WorkspaceAction, type WorkspaceState } from '@webview/state';
import { acceptedRowsNeedProfileRefresh, projectionIntentKey, navigatorUiState } from '@features/workspace/projections';
import { rowProjectionPlanForView } from '@features/record-query/row-projection-policy';
import type { AppRuntime } from '@webview/runtime/app-runtime';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import type { RowQueryController, RowsRequestOptions } from '@webview/features/record-query/row-query-controller';
import type { LineageNavigation } from '@webview/features/record-lineage/use-lineage-navigation';
import type { RecordLineageUiController } from '@webview/features/record-lineage/controller';
import type { useDatasetTableLens } from '@webview/features/record-query';
import type { usePhysicalReveal } from '@webview/features/record-query/use-physical-reveal';
import type { EmbeddedStudioController } from './use-embedded-studio';
import type { StudioWorkspaceController } from './use-studio-workspace';
import type { NavigatorBridgeState } from '@widgets/detail-drawer';
import type { StudioNavigationBootstrap } from '@shared/contracts/studio-sessions';
import { createReaderStartup } from './reader-startup';

interface RefBox<Value> { current: Value }

export interface WorkspaceProtocolOptions {
  readonly runtime: AppRuntime;
  readonly forward: (receive: (message: ExtensionMessage) => void) => (event: MessageEvent<unknown>) => void;
  readonly readerIsEmbedded: boolean;
  readonly navigation: StudioNavigationBootstrap | undefined;
  readonly consumedNavigationId: string | undefined;
  readonly initialNavigationPending: RefBox<boolean>;
  readonly acceptedNavigationId: (intentId: string) => void;
  readonly onNativeActivation?: () => void;
  readonly state: RefBox<WorkspaceState>;
  readonly dispatch: Dispatch<WorkspaceAction>;
  readonly client: VsCodeMessageClient;
  readonly operations: { receive(message: ExtensionMessage): boolean };
  readonly studioWorkspace: StudioWorkspaceController;
  readonly embeddedStudio: Pick<EmbeddedStudioController, 'receive'>;
  readonly lineageNavigation: Pick<LineageNavigation, 'receive'>;
  readonly lineageController: Pick<RecordLineageUiController, 'receive'>;
  readonly queryController: Pick<RowQueryController, 'retryOptionsFor' | 'handleAcceptedMessage' | 'pauseFollowing'>;
  readonly datasetTable: Pick<ReturnType<typeof useDatasetTableLens>, 'retireForMessage'>;
  readonly reveal: Pick<ReturnType<typeof usePhysicalReveal>, 'queueReveal' | 'prepareRevealProjection' | 'invalidateReveal' | 'revealController'>;
  readonly acceptedSession: RefBox<AcceptedProfileSession | undefined>;
  readonly invalidation: RefBox<WorkspaceState['invalidationReason']>;
  readonly readerActive: RefBox<boolean>;
  readonly followMode: RefBox<boolean>;
  readonly pageActionOwner: RefBox<object>;
  readonly queryResultRequest: RefBox<string | undefined>;
  readonly queryDraftScope: RefBox<string | undefined>;
  readonly queryWorkbench: { retire(): void };
  readonly detailIntent: RefBox<{ ref: import('@shared/types').RecordRef; full: boolean } | undefined>;
  readonly selectedDetailKey: RefBox<string | undefined>;
  readonly automaticFullDetailKey: RefBox<string | undefined>;
  readonly indexingComplete: RefBox<boolean>;
  readonly queryOwnerActive: RefBox<boolean>;
  readonly schemaRequestId: RefBox<string>;
  readonly projectionRefreshAttempt: RefBox<string>;
  readonly failedRowsRequestOptions: RefBox<RowsRequestOptions | undefined>;
  readonly datasetTableLens: RefBox<boolean>;
  readonly readerPageError: (value: boolean) => void;
  readonly insightsError: (value: string | undefined) => void;
  readonly schemaError: (value: boolean) => void;
  readonly previewStatus: (value: import('@shared/types').TemporaryPreviewStatus) => void;
  readonly navigatorState: (value: NavigatorBridgeState) => void;
  readonly cancelReadRequests: () => void;
  readonly finishCancelled: (kind: RequestKind, ids: string[]) => void;
}

interface ReaderStartupView extends Pick<WorkspaceState, 'page' | 'summary' | 'rows'> {
  readonly active: boolean;
  readonly restored: PersistedWorkspaceState;
}

export function useWorkspaceProtocol(options: WorkspaceProtocolOptions, reader: ReaderStartupView): void {
  const { acceptedSession, client, dispatch, readerIsEmbedded, runtime } = options;
  const { active, page, restored, rows, summary } = reader;
  const [startup] = useState(createReaderStartup);
  const onMessage = useEffectEvent(options.forward(message => handleWorkspaceMessage(options, startup, message)));
  // Start listening before the first READY can receive a reply.
  useEffect(() => runtime.subscribe(onMessage), [runtime]);
  useEffect(() => startup.start({ runtime, client, dispatch, restored, active, embedded: readerIsEmbedded,
    acceptedSession: () => acceptedSession.current }), [startup, runtime, client, dispatch, restored, active, readerIsEmbedded, acceptedSession]);
  useEffect(() => {
    if (page === undefined || summary === undefined) return;
    startup.onPageCommitted(runtime, acceptedSession.current, summary.snapshot, rows.length);
  }, [startup, runtime, acceptedSession, page, rows, summary]);
}

function handleWorkspaceMessage(options: WorkspaceProtocolOptions, startup: ReturnType<typeof createReaderStartup>, message: ExtensionMessage): void {
  const {
    acceptedNavigationId, acceptedSession, automaticFullDetailKey, cancelReadRequests, client,
    consumedNavigationId, datasetTable, datasetTableLens, detailIntent, dispatch, embeddedStudio, failedRowsRequestOptions, finishCancelled,
    followMode, indexingComplete, initialNavigationPending, insightsError, invalidation, lineageController, lineageNavigation,
    navigatorState, navigation, operations, pageActionOwner, previewStatus, projectionRefreshAttempt, queryController,
    queryDraftScope, queryOwnerActive, queryResultRequest, queryWorkbench, readerActive, readerIsEmbedded, readerPageError,
    reveal, runtime, schemaError, schemaRequestId, selectedDetailKey, state, studioWorkspace,
  } = options;

  if (operations.receive(message)) return;
  if (message.type === 'OPEN_NATIVE_DOCUMENT') {
    if (!readerIsEmbedded && studioWorkspace.receiveNativeActivation?.(message.payload)) options.onNativeActivation?.();
    return;
  }
  if (message.type === 'OPEN_EMBEDDED_SESSIONS' && (message.payload.presentation?.section === 'document'
    || (message.payload.presentation?.section === 'sessions' && message.payload.presentation.tree !== undefined))) {
    const opened = acceptedSession.current;
    if (message.payload.intentId === undefined || opened?.documentId !== message.documentId
      || opened.generation !== message.generation || opened.epoch !== message.epoch) return;
  }
  if (message.type === 'OPEN_EMBEDDED_SESSIONS' && message.payload.intentId !== undefined
    && (navigation !== undefined || message.payload.presentation?.section === 'document')) {
    const { intentId } = message.payload;
    const opened = acceptedSession.current;
    if (intentId === consumedNavigationId || opened?.documentId !== message.documentId
      || opened.generation !== message.generation || opened.epoch !== message.epoch) return;

    const confirmsSeed = navigation !== undefined && intentId === navigation.intentId;
    if (confirmsSeed && (!initialNavigationPending.current || Date.now() >= navigation.expiresAt
      || opened.documentId !== navigation.documentId || opened.generation !== navigation.generation
      || opened.epoch !== navigation.epoch)) return;

    initialNavigationPending.current = false;
    // The matching ticket confirms the existing shell. A replacement applies its own layout.
    embeddedStudio.receive(message, confirmsSeed);
    acceptedNavigationId(intentId);
    return;
  }
  if (embeddedStudio.receive(message)) return;
  lineageNavigation.receive(message);
  if (lineageController.receive(message)) return;
  if (message.type === 'ERROR' && state.current.pending.insights?.id === message.requestId) {
    insightsError(message.payload.message);
  } else if (message.type === 'INSIGHTS' && state.current.pending.insights?.id === message.requestId) {
    insightsError(undefined);
  }
  if (message.type === 'PREVIEW_STATUS') { previewStatus(message.payload); return; }
  if (message.type === 'NAVIGATOR_STATUS') navigatorState(navigatorUiState(message.payload));
  if (message.type === 'ERROR' && state.current.pending.rows?.id === message.requestId) {
    failedRowsRequestOptions.current = message.payload.recoverable
      && message.payload.code !== 'SNAPSHOT_MISMATCH' && message.payload.code !== 'SNAPSHOT_RELOAD_FAILED'
      ? queryController.retryOptionsFor(message.requestId) : undefined;
    readerPageError(true);
    const failedState = state.current;
    if (failedState.page !== undefined && failedState.summary !== undefined) {
      const required = rowProjectionPlanForView(
        failedState.activeTab,
        failedState.displayMode,
        failedState.summary.profileId,
        datasetTableLens.current,
      );
      const available = failedState.page.projection ?? legacyRowProjectionPlan(
        failedState.pageProjectionProfileId ?? failedState.summary.profileId,
      );
      if (!rowProjectionPlanCovers(available, required) || acceptedRowsNeedProfileRefresh(failedState)) {
        projectionRefreshAttempt.current = projectionIntentKey(failedState, required);
      }
    }
  } else if (message.type === 'ROWS' && state.current.pending.rows?.id === message.requestId) {
    failedRowsRequestOptions.current = undefined;
    readerPageError(false);
  }
  if (message.type === 'ERROR' && acceptedSession.current === undefined) {
    startup.onReadyError(runtime, message.requestId);
  }
  const currentFollowMode = followMode.current;
  const transition = profileTransition(message, acceptedSession.current, state.current.summary);
  if (transition === undefined) return;
  const { firstOpenedSession, openedGenerationChanged, openedProjectionChanged } = transition;
  let projectionHandoff = false;
  if (message.type === 'SOURCE_INVALIDATED') {
    invalidation.current = nextInvalidationReason(invalidation.current, message.payload.reason);
  } else if (openedGenerationChanged) invalidation.current = undefined;
  if (openedGenerationChanged || openedProjectionChanged || message.type === 'SOURCE_INVALIDATED' || message.type === 'PROFILE_CHANGED') {
    if (message.type !== 'SOURCE_INVALIDATED' || !canReadSnapshot(invalidation.current)) {
      failedRowsRequestOptions.current = undefined;
      queryResultRequest.current = undefined;
    }
    pageActionOwner.current = {};
    queryDraftScope.current = undefined;
    queryWorkbench.retire();
  }
  if (openedGenerationChanged || message.type === 'DETAIL') detailIntent.current = undefined;
  if (openedGenerationChanged || openedProjectionChanged || message.type === 'PROFILE_CHANGED') {
    selectedDetailKey.current = undefined;
    automaticFullDetailKey.current = undefined;
    if (openedProjectionChanged || message.type === 'PROFILE_CHANGED') detailIntent.current = undefined;
  }
  if (message.type === 'REVEAL') {
    dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
    queryController.pauseFollowing();
    dispatch({ type: 'SELECT_ROW', ordinal: message.payload.anchorOrdinal });
    reveal.queueReveal(message);
    dispatch({ type: 'CLOSE_DETAIL' });
  } else if (((message.type === 'PROFILE_CHANGED' && message.delivery === 'broadcast') || openedProjectionChanged) && readerActive.current
    && invalidation.current === undefined && message.documentId === client.session.documentId
    && message.generation === client.session.generation && message.epoch === client.session.epoch) {
    projectionHandoff = reveal.prepareRevealProjection();
  } else if (message.type === 'SOURCE_INVALIDATED' || openedGenerationChanged || message.type === 'PROFILE_CHANGED') {
    reveal.invalidateReveal();
  } else if (message.type === 'ROWS') reveal.revealController.rowsAccepted(message.requestId, message.payload);
  else if (message.type === 'ERROR') reveal.revealController.requestFailed(message.requestId, message.payload.code);

  if (message.type === 'OPENED') {
    if (openedGenerationChanged) schemaError(false);
    indexingComplete.current = message.payload.indexingComplete;
    acceptedSession.current = acceptedProfileSession(message.payload);
    if (firstOpenedSession) startup.onFirstOpened(runtime, message.payload.snapshot);
  } else if (message.type === 'PROFILE_CHANGED' && acceptedSession.current !== undefined) {
    acceptedSession.current = { ...acceptedSession.current,
      profileId: message.payload.profileId, profileVersion: message.payload.profileVersion, profileEpoch: message.payload.profileEpoch };
  } else if (message.type === 'INDEX_PROGRESS'
    && acceptedSession.current?.generation === message.generation) {
    indexingComplete.current = message.payload.indexingComplete;
  }
  const followUp = queryController.handleAcceptedMessage(message, {
    firstOpenedSession, openedGenerationChanged, openedProjectionChanged,
    retiredDatasetOwner: datasetTable.retireForMessage(message),
  });
  if (message.type === 'SCHEMA' && message.requestId === schemaRequestId.current) schemaError(false);
  else if (message.type === 'ERROR' && message.requestId === schemaRequestId.current) schemaError(true);
  dispatch({ type: 'MESSAGE_RECEIVED', message });
  if ((message.type === 'ROWS' || message.type === 'ERROR') && queryResultRequest.current !== undefined
    && message.requestId === queryResultRequest.current) {
    queryResultRequest.current = undefined;
    if (message.type === 'ROWS' && queryOwnerActive.current && canReadSnapshot(invalidation.current)
      && state.current.pending.rows?.id === message.requestId) studioWorkspace.activate('document');
  }
  if (message.type === 'SOURCE_INVALIDATED') {
    if (invalidation.current === 'append') {
      for (const kind of ['profile', 'follow'] as const) finishCancelled(kind, client.cancel(kind));
    } else {
      cancelReadRequests();
      for (const kind of ['profile', 'follow'] as const) finishCancelled(kind, client.cancel(kind));
    }
  }
  // A pending physical reveal owns the replacement page after React commits the new projection.
  if (readerActive.current && !projectionHandoff) followUp();
  if (readerActive.current && message.type === 'OPENED' && currentFollowMode && openedGenerationChanged) {
    const request = client.send('SET_FOLLOW_MODE', { enabled: true });
    dispatch({ type: 'REQUEST_SENT', request });
  }
}
