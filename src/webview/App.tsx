import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import { createPortal } from 'react-dom';
import { StudioReader } from '@features/studio-reader/StudioReader';
import type { StudioInspectorPresentation, StudioReaderToolsPresentation } from '@features/studio-reader/presentation';
import { StudioReaderToolsSurface } from '@features/studio-reader/StudioReaderToolsSurface';
import { currentQueryWorkbenchOwner, useQueryWorkbenchDraft, useReaderOperations } from '@features/app-shell';
import { queryDraftOwnerProps, type QueryDraftOwner, type RecordQueryControlsProps } from '@features/record-query';
import type {
  InsightDimension,
  InsightScope,
  RecordRef,
  TemporaryPreviewStatus,
} from '@shared/types';
import { MAX_DIAGNOSTIC_CODE_LENGTH, MAX_DIAGNOSTIC_MESSAGE_LENGTH } from '@shared/types';
import { createProtocolEnvelope } from '@shared/transport';
import { copyText, DETAIL_DRAWER_ID, type NavigatorBridgeState, useDetailHydration } from '@widgets/detail-drawer';
import { recordRefKey } from './record-identity';
import { deferIdle } from './shared/utils/idle';
import { initialSessionNavigation } from './features/app-shell/session-navigation-bootstrap';
import { persistStudioWorkspaceTabs } from './features/app-shell/studio-workspace-state';
import { shouldIssueInsightRequest } from './insight-request';
import {
  acceptedRowsNeedProfileRefresh,
  projectionIntentKey,
  workspaceDatasetProjectionAvailable,
  workspaceDatasetSummary,
  workspaceBfclSummary,
  workspaceOpenTelemetrySummary,
  workspaceHasPartialContinuation,
  workspacePageRange,
  workspacePartialBannerIdentity,
  workspacePartialScan,
  workspaceProblems,
  workspaceShowsPageControls,
} from '@features/workspace/projections';
import {
  canRequestSortedPage,
  rowTypeSources,
  compileQueryCondition,
  validateQueryDraft,
  SCHEMA_PAGE_SIZE,
  selectedRecordColumns,
  TopQueryStudio,
  TableQueryToolbar,
  useDatasetTableLens,
  useDatasetTablePresentation,
  usePageWaterfall,
} from '@features/record-query';
import { clampQueryStudioSize, QUERY_STUDIO_DEFAULT_SIZE } from '@features/record-query/TopQueryStudio';
import type { QueryStudioSize } from '@features/record-query/TopQueryStudio';
import type { QueryStudioPlacement } from '@features/record-query/query-studio-placement';
import { useQueryStudioShell } from '@features/record-query/use-query-studio-shell';
import { useFilterDraft } from '@features/record-query/use-filter-draft';
import { preferredLeftPaneWidth } from '@features/app-shell/left-pane-width';
import type { GridFocusBridge } from '@features/record-query/RecordTable';
import { usePhysicalReveal } from '@features/record-query/use-physical-reveal';
import type { GridCell } from './use-grid-focus';
import { legacyRowProjectionPlan, rowProjectionPlanCovers } from '@shared/row-projection';
import { rowProjectionPlanForView } from '@features/record-query/row-projection-policy';
import type { AcceptedProfileSession } from '@features/app-shell/profile-transition';
import { VsCodeMessageClient } from './protocol-client';
import { RowQueryController, type RowsRequestMetadata, type RowsRequestOptions } from './row-query-controller';
import { startStartupHandshake, type StartupStage } from './startup-handshake';
import { createAppMessageObservers, nativeAppRuntime, reportAppStartup, type AppRuntime } from './runtime/app-runtime';
import { formatStartupDiagnosticContext, formatStartupDiagnosticPrompt } from './startup-diagnostic';
import { profileOptionList } from './profile-options';
import { JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION } from '@shared/contracts/errors';
import { AppWorkspaceHeader } from '@features/app-shell/AppWorkspaceHeader';
import { AppShell, StudioDrawers, StudioDropFeedback, StudioReaderSourceContext, StudioReaderDiagnostics, StudioReaderSourceFeedback, StudioSessionsOverview, useStudioWorkspace, useDetailEscape, useStudioDrop, useEmbeddedStudio,
  type StudioUiPort } from '@features/app-shell';
import { useEmbeddedStudioReader, useStudioReaderTools } from '@features/app-shell/use-studio-reader-tools';
import { useManualTabs } from './shared/hooks/use-manual-tabs';
import {
  canReadSnapshot,
  createInitialState,
  selectTimelineRows,
  toPersistedState,
  workspaceReducer,
  type PersistedWorkspaceState,
  type RequestKind,
  type WorkspaceState,
} from './state';

import { fallbackColumns } from './views';
import {
  clampDetailWidth,
  DEFAULT_DETAIL_WIDTH,
  detailWidthValueText,
  isOverlayDetailWorkspace,
  maxDetailWidth,
  MIN_DETAIL_WIDTH,
} from '@features/detail-splitter';
import { useDetailSplitter } from '@features/detail-splitter';
import { WorkspaceSurface, workspaceViewTabs } from '@features/workspace/WorkspaceSurface';
import { useWorkspaceColumns } from '@features/workspace/use-workspace-columns';
import { RecordLineageUiController, type LineageLookupState } from '@features/record-lineage/controller';
import { useLineageNavigation, type LineageNavigation } from '@features/record-lineage/use-lineage-navigation';
import { useWorkspaceProtocol } from '@features/app-shell/use-workspace-protocol';
import { useDocumentNavigation } from '@features/app-shell/use-document-navigation';
import { useDetailSelection } from '@features/app-shell/use-detail-selection';

export interface AttachedQueryPresentation {
  readonly canvas: HTMLElement;
  readonly canvasRef: React.RefObject<HTMLElement | null>;
  readonly active: boolean;
  readonly placement: QueryStudioPlacement;
  readonly onPlacementChange: (placement: QueryStudioPlacement) => void;
  readonly onClose: () => void;
}

export interface AppProps { studio?: StudioUiPort; readerRuntime?: AppRuntime; readerActive?: boolean;
  studioInspector?: StudioInspectorPresentation | undefined;
  studioTools?: StudioReaderToolsPresentation | undefined;
  attachedQuery?: AttachedQueryPresentation | undefined;
  detailWidthPreference?: { read(): number | undefined; write(width: number): void } | undefined }

export function App({ studio, readerRuntime, readerActive: readerDataEnabled = true, detailWidthPreference, studioInspector, studioTools, attachedQuery }: AppProps = {}): React.JSX.Element {
  const inspectorRef = useRef(studioInspector);
  inspectorRef.current = studioInspector;
  const toolsRef = useRef(studioTools);
  toolsRef.current = studioTools;
  const readerActiveRef = useRef(readerDataEnabled);
  const runtime = useMemo(() => readerRuntime ?? nativeAppRuntime(), [readerRuntime]);
  const vscode = runtime.api;
  const PAGE_SIZE = runtime.pageSize;
  const bodySession = useCallback(() => runtime.session, [runtime]);
  const reportStartupStage = useCallback((stage: StartupStage, session: AppRuntime['session'], rows?: number) => reportAppStartup(runtime, stage, session, rows), [runtime]);
  const { restored, navigation } = useMemo(() => {
    const saved = vscode.getState();
    const direction = document.body.dataset.rowOrder === 'desc' ? 'desc' : 'asc';
    return { restored: { ...saved, sortDirection: direction } satisfies PersistedWorkspaceState,
      navigation: readerRuntime ? undefined : initialSessionNavigation(saved, document.body.dataset) };
  }, [readerRuntime, vscode]);
  const initialNavigationPending = useRef(navigation !== undefined);
  const [acceptedNavigationId, setAcceptedNavigationId] = React.useState<string>();
  const consumedNavigationId = acceptedNavigationId ?? restored.studioConsumedNavigationId;
  const [state, dispatch] = useReducer(
    workspaceReducer,
    restored,
    (persisted) => createInitialState({ ...persisted, detailWidth: detailWidthPreference?.read() ?? persisted.detailWidth ?? DEFAULT_DETAIL_WIDTH }, PAGE_SIZE),
  );
  const [pageInput, setPageInputState] = React.useState('1');
  const [previewStatus, setPreviewStatus] = React.useState<TemporaryPreviewStatus>();
  const { workspace: studioWorkspace, activeAppDrawer, preferredAppDrawer, operationsDrawerOpen, setActiveAppDrawer } = useStudioWorkspace(restored, navigation, readerRuntime ? undefined : document.body.dataset, readerRuntime === undefined);
  const attachmentGeneration = readerRuntime === undefined ? document.body.dataset.studioReaderGeneration : undefined;
  const { attachedSession, attachedAddress, currentSession, clearAttachedSession } = useEmbeddedStudioReader(
    attachmentGeneration,
    () => {
      if (studioWorkspace.active !== 'document' && activeAppDrawer === 'sessions') studioWorkspace.showDocument();
    },
  );
  const attachedTools = useStudioReaderTools(attachedSession, attachedAddress, true, studioWorkspace.active, studioWorkspace.activate);
  const readerActive = readerDataEnabled && (readerRuntime !== undefined || studioWorkspace.active !== 'operations');
  readerActiveRef.current = readerActive;
  const detailActive = readerActive && (studioInspector?.recordVisible ?? true);
  const [studioLeftPaneWidth, setStudioLeftPaneWidth] = React.useState(() => preferredLeftPaneWidth(navigation?.presentation.leftPaneWidth ?? restored.studioLeftPaneWidth));
  const [leftPaneWidthRevision, setLeftPaneWidthRevision] = React.useState(0);
  const openImportDrawer = useCallback(() => setActiveAppDrawer('import'), [setActiveAppDrawer]);
  const [queryStudioOpen, setQueryStudioOpen] = React.useState(studioWorkspace.active === 'query');
  const [queryStudioPlacement, setQueryStudioPlacement] = React.useState<QueryStudioPlacement>('docked');
  const queryWorkspaceCanvasRef = useRef<HTMLElement | null>(null);
  const [queryWorkspaceCanvas, setQueryWorkspaceCanvas] = React.useState<HTMLElement | null>(null);
  const setQueryCanvas = useCallback((canvas: HTMLElement | null) => {
    queryWorkspaceCanvasRef.current = canvas;
    setQueryWorkspaceCanvas(canvas);
  }, []);
  const [attachedQueryPlacement, setAttachedQueryPlacement] = React.useState<QueryStudioPlacement>('docked');
  // The outer workspace owns visibility and placement. The attached App keeps
  // its editor, draft, and query client mounted across workspace transitions.
  const queryActive = attachedQuery?.active ?? (attachedSession === undefined && studioWorkspace.active === 'query');
  const queryOpen = attachedQuery?.active ?? (readerRuntime ? queryStudioOpen : studioWorkspace.routes.includes('query'));
  const [queryStudioPinned, setQueryStudioPinned] = React.useState(false);
  const [queryStudioSize, setQueryStudioSize] = React.useState<QueryStudioSize>(QUERY_STUDIO_DEFAULT_SIZE);
  const [queryStudioMaximized, setQueryStudioMaximized] = React.useState(false);
  // Restored UI cannot prove current Host authorization.
  const [navigatorBridgeState, setNavigatorBridgeState] = React.useState<NavigatorBridgeState>('disabled');
  const [rowsProjectionFailed, setRowsProjectionFailed] = React.useState(false);
  const [diagnosticActionStatus, setDiagnosticActionStatus] = React.useState<string>();
  const stateRef = useRef(state);
  const queryDraftScope = state.summary ? JSON.stringify([runtime.startupId, state.summary.snapshot.documentId, state.summary.snapshot.generation,
    state.summary.snapshot.epoch, state.summary.profileId, state.summary.profileEpoch, state.invalidationReason]) : undefined;
  const queryDraftScopeRef = useRef(queryDraftScope);
  if (queryDraftScopeRef.current !== queryDraftScope) {
    queryDraftScopeRef.current = queryDraftScope;
  }
  const gridFocusBridgeRef = useRef<GridFocusBridge | undefined>(undefined);
  const studioFocusRef = useRef<GridCell | undefined>(undefined);
  const studioTriggerRef = useRef<HTMLElement | null>(null);
  const studioFocusGenerationRef = useRef<string | undefined>(undefined);
  const studioRestoreFocusRef = useRef(true);
  const priorStudioOpenRef = useRef(false);
  const analysisIntentRevisionRef = useRef(state.analysisIntentRevision);
  const persistedStateRef = useRef<PersistedWorkspaceState>(toPersistedState(state));
  const clientRef = useRef(new VsCodeMessageClient(vscode, bodySession()));
  const datasetTableLensRef = useRef(false);
  const datasetTable = useDatasetTableLens(state, runtime.startupId, dispatch, datasetTableLensRef);
  datasetTableLensRef.current = datasetTable.enabled;
  const queryDraftOwner = currentQueryWorkbenchOwner({ startupId: runtime.startupId, summary: state.summary,
    session: clientRef.current.session, readable: canReadSnapshot(state.invalidationReason), current: !readerRuntime || studioTools?.isCurrent() === true });
  const queryOwnerActive = readerDataEnabled && queryActive && queryOpen;
  const readQueryDraftOwnerRef = useRef<() => QueryDraftOwner | undefined>(() => undefined);
  const queryOwnerActiveRef = useRef(queryOwnerActive);
  queryOwnerActiveRef.current = queryOwnerActive;
  const preferenceMessages = useRef(createAppMessageObservers(clientRef.current)).current;
  useLayoutEffect(() => runtime.registerCancellationOwner?.(requestId => clientRef.current.ownsCancellation(requestId)), [runtime]);
  const embeddedStudio = useEmbeddedStudio(clientRef.current, activeAppDrawer, state.summary?.snapshot, setActiveAppDrawer,
    { disabled: readerRuntime !== undefined, readerTools: studioTools,
      attachedMcp: attachmentGeneration === undefined ? undefined : {
        isCurrent: () => attachedAddress.current !== undefined,
        refresh: attachedTools.refreshMcp,
      },
      attachedReaderSelection: attachmentGeneration === undefined ? undefined : { current: currentSession, invalidate: clearAttachedSession },
      leftPaneWidth: studioLeftPaneWidth, initialNavigation: navigation, consumedNavigationId, workspaceRoute: studioWorkspace.active,
      resourceLocations: { initial: restored.studioResourceLocations,
        persist: locations => vscode.setState({ ...vscode.getState(), studioResourceLocations: locations }) }, onNavigate: presentation => {
      setStudioLeftPaneWidth(presentation.leftPaneWidth); setLeftPaneWidthRevision(value => value + 1);
      studioWorkspace.showDocument(presentation.section === 'sessions');
    } });
  const effectiveStudio = studio ?? { ...embeddedStudio.port,
    importDraft: { initial: restored.studioImportDraft,
      persist: (text: string) => vscode.setState({ ...vscode.getState(), studioImportDraft: text }) } };
  const studioDrop = useStudioDrop(effectiveStudio.onDropIntake, openImportDrawer);
  const studioGenerationRef = useRef(clientRef.current.session.generation);
  const startupErrorRef = useRef(false);
  const startupReadyIdsRef = useRef(new Set<string>());
  const startupStopRef = useRef<(() => void) | undefined>(undefined);
  const startupStagesRef = useRef({ opened: false, page: false, error: false });
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [workspaceWidth, setWorkspaceWidth] = React.useState(window.innerWidth);
  const readerIdSuffix = attachedQuery && readerRuntime ? `-${readerRuntime.startupId}` : '';
  const drawerId = `${DETAIL_DRAWER_ID}${readerIdSuffix}`;
  const workspaceTabs = useManualTabs({
    ids: workspaceViewTabs.map((tab) => tab.id),
    activeId: state.activeTab,
    onActivate: (tab) => {
      if (tab !== 'table') queryController.pauseFollowing();
      dispatch({ type: 'SET_ACTIVE_TAB', tab });
    },
    idPrefix: `workspace-views${readerIdSuffix}`,
  });
  const indexingCompleteRef = useRef(false);
  const followModeRef = useRef(restored?.followMode ?? false);
  const invalidationRef = useRef<WorkspaceState['invalidationReason']>(undefined);
  // Keep the last accepted snapshot identity synchronously. React's state
  // effect can lag behind a burst of OPENED/SOURCE_INVALIDATED messages, so a
  // same-generation OPENED must not accidentally clear the stale barrier.
  const acceptedSessionRef = useRef<AcceptedProfileSession | undefined>(undefined);
  const automaticFullDetailKeyRef = useRef<string | undefined>(undefined);
  const selectedDetailKeyRef = useRef<string | undefined>(undefined);
  const detailIntentRef = useRef<{ ref: RecordRef; full: boolean } | undefined>(undefined);
  const sourceUpdateRetryRef = useRef<{ generation: string; attempts: number }>({ generation: '', attempts: 0 });
  const schemaRequestKeyRef = useRef('');
  const schemaRequestIdRef = useRef('');
  const projectionRefreshAttemptRef = useRef('');
  const failedRowsRequestOptionsRef = useRef<RowsRequestOptions | undefined>(undefined);
  const [schemaLoadFailed, setSchemaLoadFailed] = React.useState(false);
  // Keep aggregate failures separate from row projection failures. The
  // latter are local dataset hydration issues and must not replace the main
  // Insights loading/empty state.
  const [insightsRequestError, setInsightsRequestError] = React.useState<string | undefined>(undefined);
  const [lineageLookup, setLineageLookup] = React.useState<LineageLookupState>({ status: 'idle', extraRows: [] });
  const lineageNavigationRef = useRef<LineageNavigation | undefined>(undefined);
  const lineageControllerRef = useRef<RecordLineageUiController | undefined>(undefined);
  if (lineageControllerRef.current === undefined) lineageControllerRef.current = new RecordLineageUiController({
    client: clientRef.current,
    getContext: () => ({ summary: stateRef.current.summary, rows: stateRef.current.rows,
      available: stateRef.current.detailOpen && stateRef.current.detailTab === 'lineage' && stateRef.current.phase === 'ready'
        && !stateRef.current.pending.rows && !stateRef.current.pending.profile && canReadSnapshot(invalidationRef.current) }),
    onChange: setLineageLookup,
  });
  const lineageController = lineageControllerRef.current;
  const lineageRows = useMemo(() => [...state.rows, ...lineageLookup.extraRows], [state.rows, lineageLookup.extraRows]);
  useEffect(() => {
    if (!state.detailOpen || state.detailTab !== 'lineage') lineageController.cancel();
    return () => lineageController.cancel();
  }, [lineageController, state.detailOpen, state.detailTab]);
  const openNavigator = useCallback((): void => {
    // Route through the correlated client so NAVIGATOR_STATUS is accepted by
    // the same request-response gate as every other Host action. A raw
    // postMessage has no pending entry and would be discarded as stale.
    const request = clientRef.current.send('OPEN_SESSION_NAVIGATOR', {});
    dispatch({ type: 'REQUEST_SENT', request });
  }, []);

  const savePreviewAs = useCallback((): void => {
    const session = clientRef.current.session;
    vscode.postMessage(createProtocolEnvelope({
      type: 'SAVE_PREVIEW_AS', documentId: session.documentId, generation: session.generation,
      ...(session.epoch === undefined ? {} : { epoch: session.epoch }),
      delivery: 'request', requestId: crypto.randomUUID(), payload: {},
    }));
  }, [vscode]);

  const diagnoseError = useCallback(async (error: NonNullable<WorkspaceState['error']>, action: 'explain' | 'copy'): Promise<void> => {
    const tools = toolsRef.current;
    const canDiagnose = () => !tools || tools.isCurrent()
      && (tools.canUse('diagnostics') || readerActiveRef.current && queryOwnerActiveRef.current);
    if (!canDiagnose()) return;
    const localText = action === 'explain'
      ? formatStartupDiagnosticPrompt(error)
      : formatStartupDiagnosticContext(error);
    let copied = false;
    try {
      copied = await copyText(localText);
    } catch {
      copied = false;
    }
    if (!canDiagnose()) return;
    setDiagnosticActionStatus(action === 'explain'
      ? copied
        ? 'Diagnostic prompt copied. If Chat does not open, paste it manually.'
        : 'Chat handoff attempted. Clipboard unavailable; open diagnostic context and copy it manually.'
      : copied
        ? 'Diagnostic context copied.'
        : 'Clipboard unavailable; open diagnostic context and copy it manually.');
    const session = clientRef.current.session;
    const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `diagnostic-${Date.now().toString(36)}`;
    try {
      vscode.postMessage(createProtocolEnvelope({
        type: 'DIAGNOSE_ERROR',
        documentId: session.documentId,
        generation: session.generation,
        ...(session.epoch === undefined ? {} : { epoch: session.epoch }),
        delivery: 'request',
        requestId,
        payload: {
          code: error.code.slice(0, MAX_DIAGNOSTIC_CODE_LENGTH),
          message: error.message.slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH),
          action,
        },
      }));
    } catch {
      setDiagnosticActionStatus((current) => current === undefined
        ? 'The host is unavailable. Open diagnostic context and copy it manually.'
        : current);
    }
  }, [vscode]);

  const persistDocumentState = useCallback(() => {
    const saved = vscode.getState();
    vscode.setState({ ...persistedStateRef.current, navigatorBridgeState, studioLeftPaneWidth: saved?.studioLeftPaneWidth,
      studioActiveDrawer: saved?.studioActiveDrawer, studioConsumedNavigationId: saved?.studioConsumedNavigationId, studioWorkspaceRoute: saved?.studioWorkspaceRoute, studioWorkspaceTabs: saved?.studioWorkspaceTabs, studioWorkspaceTabState: saved?.studioWorkspaceTabState,
      studioNativeDocumentActivation: saved?.studioNativeDocumentActivation, studioResourceLocations: saved?.studioResourceLocations, studioImportDraft: saved?.studioImportDraft,
      studioOperationsDrawerOpen: saved?.studioOperationsDrawerOpen });
  }, [navigatorBridgeState, vscode]);
  useEffect(() => {
    stateRef.current = state;
    analysisIntentRevisionRef.current = Math.max(analysisIntentRevisionRef.current, state.analysisIntentRevision);
    persistedStateRef.current = toPersistedState(state);
    // State persistence is non-critical for first paint. Coalesce bursts of
    // indexing/progress updates and flush the latest snapshot during idle time.
    return deferIdle(persistDocumentState);
  }, [persistDocumentState, state]);

  useEffect(() => {
    window.addEventListener('pagehide', persistDocumentState);
    return () => window.removeEventListener('pagehide', persistDocumentState);
  }, [persistDocumentState]);

  useLayoutEffect(() => {
    // An activating iframe may still contain a seed whose Host ticket was retired.
    if (navigation !== undefined && acceptedNavigationId === undefined) return;
    vscode.setState({ ...vscode.getState(), studioActiveDrawer: preferredAppDrawer, studioOperationsDrawerOpen: operationsDrawerOpen, studioLeftPaneWidth,
      studioConsumedNavigationId: consumedNavigationId, studioWorkspaceRoute: studioWorkspace.active ?? undefined, studioWorkspaceTabs: studioWorkspace.routes,
      studioWorkspaceTabState: persistStudioWorkspaceTabs(studioWorkspace.tabState), studioNativeDocumentActivation: studioWorkspace.nativeActivation });
  }, [preferredAppDrawer, operationsDrawerOpen, studioLeftPaneWidth, consumedNavigationId, navigation, acceptedNavigationId, studioWorkspace.active, studioWorkspace.routes, studioWorkspace.tabState, studioWorkspace.nativeActivation, vscode]);

  const finishCancelled = useCallback((kind: RequestKind, ids: string[]): void => {
    for (const requestId of ids) dispatch({ type: 'REQUEST_FINISHED', kind, requestId });
  }, []);

  const cancelReadRequests = useCallback((): void => {
    lineageController.cancel();
    for (const kind of ['rows', 'problems', 'detail', 'schema', 'insights'] as const) {
      finishCancelled(kind, clientRef.current.cancel(kind));
    }
  }, [finishCancelled, lineageController]);

  const queryControllerRef = useRef<RowQueryController | undefined>(undefined);
  const queryResultRequestRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!queryOwnerActive) queryResultRequestRef.current = undefined;
  }, [queryOwnerActive]);
  const pageActionOwnerRef = useRef<object>({});
  const { revealController, revealTarget, queuedReveal, queueReveal, prepareRevealProjection,
    invalidateReveal, onRowsRequestStarted, onRevealRendered } = usePhysicalReveal({
    getSession: () => clientRef.current.session,
    isLocal: message => !stateRef.current.pending.rows && stateRef.current.rows.some(row =>
      row.ref.generation === message.generation && row.ref.ordinal === message.payload.anchorOrdinal),
    load: ordinal => queryControllerRef.current?.revealOrdinal(ordinal)?.id,
    acknowledge: (message, payload) => clientRef.current.acknowledgeReveal(message, payload),
  }, readerActive, state.activeTab === 'table');
  if (queryControllerRef.current === undefined) {
    queryControllerRef.current = new RowQueryController({
      client: clientRef.current,
      getContext: () => ({
        workspace: stateRef.current,
        session: clientRef.current.session,
        ...queryDraftOwnerProps(readQueryDraftOwnerRef.current()),
        draftOwnerActive: queryOwnerActiveRef.current && readerActiveRef.current,
        invalidationReason: invalidationRef.current,
        indexingComplete: indexingCompleteRef.current,
        followMode: readerActiveRef.current && followModeRef.current,
        datasetTableLens: datasetTableLensRef.current,
      }),
      dispatch,
      cancelReadRequests,
      onPageInputChange: setPageInputState,
      onRowsRequestStarted: () => {
        queryResultRequestRef.current = undefined;
        pageActionOwnerRef.current = {};
        onRowsRequestStarted();
        failedRowsRequestOptionsRef.current = undefined;
        setRowsProjectionFailed(false);
      },
      fallbackColumns,
    }, state, PAGE_SIZE);
  }
  const queryController = queryControllerRef.current;
  useEffect(() => {
    if (readerActive) return;
    queryController.pauseFollowing(undefined, { replacePage: false });
    cancelReadRequests();
  }, [readerActive, queryController, cancelReadRequests]);
  const requestRows = useCallback((options?: RowsRequestOptions, metadata: RowsRequestMetadata = {}): void => {
    queryController.requestRows(options, metadata);
  }, [queryController]);
  const { baseColumns, selectedRecordIds, availableColumns, recordColumnLimit, filterableColumns, tableColumns } = useWorkspaceColumns(state);
  const filterDraft = useFilterDraft(restored.filter, filterableColumns);
  const operations = useReaderOperations({ workspace: state, currentState: stateRef, client: clientRef.current,
    embedded: readerRuntime !== undefined, dataEnabled: readerDataEnabled, route: studioWorkspace.active, tools: studioTools,
    readable: () => canReadSnapshot(invalidationRef.current), openDrawer: setActiveAppDrawer });
  const queryWorkbench = useQueryWorkbenchDraft({ owner: queryDraftOwner, active: queryOwnerActive, controller: queryController,
    currentOwner: () => readQueryDraftOwnerRef.current(), showTable: () => dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' }), requestRows: query => {
      const request = queryController.requestRows({ query });
      if (readerRuntime && !attachedQuery) queryResultRequestRef.current = request?.id;
      else if (request) dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
    } });
  useLayoutEffect(() => {
    const measureWorkspace = (): void => {
      const width = workspaceRef.current?.clientWidth;
      if (width === undefined || width <= 0) return;
      setWorkspaceWidth(width);
    };
    measureWorkspace();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measureWorkspace);
    if (workspaceRef.current !== null) observer?.observe(workspaceRef.current);
    if (observer === undefined) window.addEventListener('resize', measureWorkspace);
    return () => {
      observer?.disconnect();
      if (observer === undefined) window.removeEventListener('resize', measureWorkspace);
    };
  }, []);

  const requestSchema = useCallback((): void => {
    if (!canReadSnapshot(invalidationRef.current)) return;
    const client = clientRef.current;
    finishCancelled('schema', client.cancel('schema'));
    const request = client.send('GET_SCHEMA', { offset: 0, limit: SCHEMA_PAGE_SIZE });
    schemaRequestIdRef.current = request.id;
    setSchemaLoadFailed(false);
    dispatch({ type: 'REQUEST_SENT', request });
  }, [finishCancelled]);


  const requestInsights = useCallback((options?: {
    dimension?: InsightDimension;
    scope?: InsightScope;
    minimumRevision?: number;
    automatic?: boolean;
  }): void => {
    if (!canReadSnapshot(invalidationRef.current)) return;
    const client = clientRef.current;
    if (client.hasPending('profile')) return;
    const workspace = stateRef.current;
    const summary = workspace.summary;
    if (summary?.profileVersion === undefined) return;
    const dimension = options?.dimension ?? workspace.insightDimension;
    const scope = options?.scope ?? workspace.insightScope;
    if (scope === 'current-view' && !validateQueryDraft(queryController.query, queryController.queryMode).ok) return;
    const predicate = scope === 'current-view' ? compileQueryCondition({
      query: queryController.query,
      queryMode: queryController.queryMode,
      filters: queryController.filters,
      ...(queryController.rowTypes === undefined ? {} : { rowTypes: queryController.rowTypes }),
      filterColumns: workspace.columns.length > 0 ? workspace.columns : fallbackColumns(workspace.rows),
    }) : undefined;
    const intentRevision = Math.max(analysisIntentRevisionRef.current, workspace.analysisIntentRevision,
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
    analysisIntentRevisionRef.current = intentRevision;
    setInsightsRequestError(undefined);
    dispatch({ type: 'SET_ANALYSIS_INTENT', intent });
    const request = client.send('GET_INSIGHTS', {
      intent,
    });
    dispatch({ type: 'REQUEST_SENT', request });
  }, [finishCancelled, queryController]);

  const { requestDetail, closeDetail, detailRails } = useDetailSelection({
    state,
    stateRef,
    client: clientRef.current,
    inspector: studioInspector,
    inspectorRef,
    dispatch,
    lineageController,
    lineageNavigationRef,
    queryController,
    finishCancelled,
    invalidationRef,
    detailIntentRef,
    selectedDetailKeyRef,
    automaticFullDetailKeyRef,
    drawerId,
    visible: attachedSession === undefined && studioWorkspace.documentVisible && detailActive,
  });
  const {
    requestProblems, setProfile, setFollow, returnToLatest, reportTailVisible, pauseFollowing, reportViewport,
    resumeFollowingAtTail, selectProblem, continueProblems, nextPage, previousPage, jumpToPage,
    setSortDirection, rebuild,
  } = useDocumentNavigation({
    client: clientRef.current,
    pageSize: runtime.pageSize,
    query: queryController,
    state: stateRef,
    dispatch,
    invalidation: invalidationRef,
    followMode: followModeRef,
    finishCancelled,
    invalidateReveal,
    setFilterValue: filterDraft.controls.onFilterValueChange,
    requestDetail,
  });
  const waterfall = usePageWaterfall({ state, runtime, client: clientRef.current, observeMessage: preferenceMessages.observe,
    active: readerActive && studioWorkspace.documentVisible,
    datasetTableLens: datasetTable.enabled, getActionOwner: () => pageActionOwnerRef.current,
    revealPending: revealController.pending || queuedReveal !== undefined || revealTarget !== undefined,
    onEnterReading: () => queryController.pauseFollowing(undefined, { replacePage: false }), onInspect: requestDetail });
  const lineageNavigation = useLineageNavigation({ state, getState: () => stateRef.current, getDocumentId: () => clientRef.current.session.documentId,
    requestDetail, revealOrdinal: (ordinal) => queryController.revealOrdinal(ordinal)?.id, gridFocusBridgeRef,
    showTable: () => dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' }), showTree: () => dispatch({ type: 'SET_DETAIL_TAB', tab: 'tree' }) });
  lineageNavigationRef.current = lineageNavigation;

  const setColumnWidth = useCallback((columnId: string, width: number | undefined): void => {
    dispatch({ type: 'SET_COLUMN_WIDTH', columnId, width });
  }, []);

  const setColumnOrder = useCallback((order: string[]): void => {
    dispatch({ type: 'SET_COLUMN_ORDER', order });
  }, []);

  useEffect(() => {
    const error = state.error;
    if (!readerActive) return;
    if (error?.code !== 'SOURCE_UPDATING' || state.summary === undefined) {
      if (error === undefined) sourceUpdateRetryRef.current = { generation: '', attempts: 0 };
      return;
    }
    const generation = state.summary.snapshot.generation;
    if (sourceUpdateRetryRef.current.generation !== generation) {
      sourceUpdateRetryRef.current = { generation, attempts: 0 };
    }
    if (sourceUpdateRetryRef.current.attempts >= 8) return;
    if (detailIntentRef.current && state.detailOpen && !detailActive) return;
    sourceUpdateRetryRef.current.attempts += 1;
    const timer = window.setTimeout(() => {
      const intent = detailIntentRef.current;
      if (intent !== undefined && stateRef.current.detailOpen) {
        if (inspectorRef.current?.recordVisible !== false) requestDetail(intent.ref, intent.full, false);
      }
      else requestRows();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [readerActive, detailActive, requestDetail, requestRows, state.detailOpen, state.error, state.summary]);

  useEffect(() => {
    if (
      readerActive && canReadSnapshot(state.invalidationReason)
      && state.activeTab === 'problems'
      && state.summary
      && !state.problems
      && !state.pending.problems
    ) {
      requestProblems();
    }
  }, [readerActive, requestProblems, state.activeTab, state.invalidationReason, state.pending.problems, state.problems, state.summary]);

  useWorkspaceProtocol({
    runtime,
    forward: preferenceMessages.forward,
    readerIsEmbedded: readerRuntime !== undefined,
    navigation,
    consumedNavigationId,
    initialNavigationPending,
    acceptedNavigationId: setAcceptedNavigationId,
    onNativeActivation: () => {
      if (!readerRuntime) clearAttachedSession();
    },
    state: stateRef,
    dispatch,
    client: clientRef.current,
    operations,
    studioWorkspace,
    embeddedStudio,
    lineageNavigation,
    lineageController,
    queryController,
    datasetTable,
    reveal: { revealController, queueReveal, prepareRevealProjection, invalidateReveal },
    acceptedSession: acceptedSessionRef,
    invalidation: invalidationRef,
    readerActive: readerActiveRef,
    followMode: followModeRef,
    pageActionOwner: pageActionOwnerRef,
    queryResultRequest: queryResultRequestRef,
    queryDraftScope: queryDraftScopeRef,
    queryWorkbench,
    detailIntent: detailIntentRef,
    selectedDetailKey: selectedDetailKeyRef,
    automaticFullDetailKey: automaticFullDetailKeyRef,
    indexingComplete: indexingCompleteRef,
    startupReadyIds: startupReadyIdsRef,
    startupError: startupErrorRef,
    startupStop: startupStopRef,
    startupStages: startupStagesRef,
    queryOwnerActive: queryOwnerActiveRef,
    schemaRequestId: schemaRequestIdRef,
    projectionRefreshAttempt: projectionRefreshAttemptRef,
    failedRowsRequestOptions: failedRowsRequestOptionsRef,
    datasetTableLens: datasetTableLensRef,
    readerPageError: setRowsProjectionFailed,
    insightsError: setInsightsRequestError,
    schemaError: setSchemaLoadFailed,
    previewStatus: setPreviewStatus,
    navigatorState: setNavigatorBridgeState,
    cancelReadRequests,
    finishCancelled,
    bodySession,
    reportStartupStage,
  });

  const resumedReaderRef = useRef<AppRuntime | undefined>(undefined);
  useEffect(() => {
    if (!readerActive) {
      resumedReaderRef.current = undefined;
      return;
    }
    const payload = restored === undefined ? {} : { restoredState: restored };
    // A retained reader already completed startup; its visibility resume still
    // needs a fresh READY after the Host has reopened source admission.
    if (readerRuntime !== undefined && acceptedSessionRef.current !== undefined) {
      if (resumedReaderRef.current === readerRuntime) return;
      resumedReaderRef.current = readerRuntime;
      const request = clientRef.current.send('READY', payload);
      dispatch({ type: 'REQUEST_SENT', request });
      return;
    }
    const stop = startStartupHandshake(
      () => {
        const request = clientRef.current.send('READY', payload);
        startupReadyIdsRef.current.add(request.id);
        dispatch({ type: 'REQUEST_SENT', request });
      },
      () => acceptedSessionRef.current !== undefined || startupErrorRef.current,
      () => {
        dispatch({ type: 'STARTUP_TIMEOUT' });
        if (!startupStagesRef.current.error) {
          startupStagesRef.current.error = true;
          reportStartupStage('startup-error', bodySession());
        }
        vscode.postMessage({ type: 'JSONLVIEW_DIAGNOSTIC', diagnosticProtocolVersion: JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION,
          name: 'StartupTimeout', message: 'OPENED was not received after three READY attempts' });
      },
    );
    startupStopRef.current = stop;
    return () => {
      stop();
      if (startupStopRef.current === stop) startupStopRef.current = undefined;
    };
  }, [restored, readerActive, readerRuntime, bodySession, reportStartupStage, vscode]);

  useEffect(() => {
    if (startupStagesRef.current.page || state.page === undefined || state.summary === undefined) return;
    const session = acceptedSessionRef.current;
    if (session?.documentId !== state.summary.snapshot.documentId
      || session.generation !== state.summary.snapshot.generation) return;
    startupStagesRef.current.page = true;
    reportStartupStage('page-committed', session, state.rows.length);
  }, [state.page, state.rows, state.summary, reportStartupStage]);

  useEffect(() => {
    const summary = state.summary;
    if (!readerActive || !summary || !canReadSnapshot(state.invalidationReason) || state.pending.schema) return;
    const stage = summary.indexingComplete ? 'complete' : state.columns.length > 0 ? 'rows' : 'open';
    const key = `${summary.snapshot.generation}:${stage}`;
    if (schemaRequestKeyRef.current === key) return;
    schemaRequestKeyRef.current = key;
    requestSchema();
  }, [readerActive, requestSchema, state.columns.length, state.invalidationReason, state.pending.schema, state.summary]);

  useEffect(() => {
    if (!readerActive || !state.page || state.pending.rows || revealController.pending || queuedReveal !== undefined || !state.summary
      || !canReadSnapshot(state.invalidationReason)
      || state.summary.snapshot.generation !== clientRef.current.session.generation) return;
    const required = rowProjectionPlanForView(state.activeTab, state.displayMode, state.summary.profileId, datasetTable.enabled);
    const available = state.page.projection ?? legacyRowProjectionPlan(
      state.pageProjectionProfileId ?? state.summary.profileId,
    );
    const intent = rowProjectionPlanCovers(available, required) && !acceptedRowsNeedProfileRefresh(state)
      ? '' : projectionIntentKey(state, required);
    const refreshProjection = intent !== '' && projectionRefreshAttemptRef.current !== intent;
    projectionRefreshAttemptRef.current = intent;
    if (refreshProjection) {
      // The viewport query already requests the selected columns with the new projection.
      requestRows(queryController.currentViewportOptions(), { preserveOnRebuild: true });
      return;
    }
    if (rowsProjectionFailed) return;
    const selected = selectedRecordColumns(state.columns, state.schema, state.columnVisibility);
    if (!selected?.some((column) => state.columnVisibility[column.id] === true
      && !state.columns.some((current) => current.id === column.id))) return;
    requestRows({ ...queryController.currentViewportOptions(), columns: selected }, { preserveOnRebuild: true });
  }, [datasetTable.enabled, readerActive, requestRows, queuedReveal, revealController.pending, queryController, rowsProjectionFailed, state]);

  useEffect(() => {
    if (!readerActive) return;
    if (state.pending.insights && state.analysisIntent === undefined) {
      finishCancelled('insights', clientRef.current.cancel('insights'));
      return;
    }
    if (
      canReadSnapshot(state.invalidationReason)
      && state.activeTab === 'insights'
      && state.summary
      && !state.insights
      && !state.pending.insights
      && !state.pending.profile
    ) {
      requestInsights({ automatic: true, minimumRevision: state.analysisIntentRevision });
    }
    if (state.activeTab !== 'insights' && state.pending.insights) {
      finishCancelled('insights', clientRef.current.cancel('insights'));
    }
  }, [readerActive, finishCancelled, requestInsights, state.activeTab, state.analysisIntent, state.invalidationReason,
    state.analysisIntentRevision, state.insights, state.pending.insights, state.pending.profile,
    state.summary]);

  useDetailEscape(stateRef, closeDetail, detailActive && studioWorkspace.documentVisible
    && studioInspector === undefined && attachedSession === undefined);

  const summary = state.summary;
  const profileOptions = profileOptionList(summary?.profileId, summary?.profileSuggestions ?? []);
  const timelineRows = selectTimelineRows(state);
  const problemPage = workspaceProblems(state, canReadSnapshot(state.invalidationReason));
  const drawerOpen = state.detailOpen;
  useDetailHydration(state, detailActive, invalidationRef, automaticFullDetailKeyRef, selectedDetailKeyRef, requestDetail);

  const overlayDetail = isOverlayDetailWorkspace(workspaceWidth);
  const displayedDetailWidth = clampDetailWidth(state.detailWidth, workspaceWidth);
  const setDetailWidth = (width: number): void => {
    detailWidthPreference?.write(width);
    dispatch({ type: 'SET_DETAIL_WIDTH', width });
  };
  const detailSplitter = useDetailSplitter({
    readContainerWidth: () => workspaceRef.current?.clientWidth ?? window.innerWidth,
    readPointerStartWidth: () => displayedDetailWidth,
    readKeyboardStartWidth: () => displayedDetailWidth,
    setWidth: setDetailWidth,
    pauseFollowing: () => queryController.pauseFollowing(),
  });
  const submitStructuredFilter = (): void => {
    const filter = filterDraft.buildFilter();
    if (filter === undefined) return;
    queryController.applyFilters([...queryController.filters, filter]);
  };


  const pageRange = workspacePageRange(state.rows, state.page?.sort);
  const partialScan = workspacePartialScan(state.page);
  const datasetSummary = useMemo(
    () => workspaceDatasetSummary(state.rows, partialScan),
    [state.rows, partialScan],
  );
  const bfclSummary = useMemo(
    () => workspaceBfclSummary(state.rows, partialScan),
    [state.rows, partialScan],
  );
  const opentelemetrySummary = useMemo(
    () => workspaceOpenTelemetrySummary(state.rows, partialScan),
    [state.rows, partialScan],
  );
  const datasetProjectionAvailable = workspaceDatasetProjectionAvailable(state);
  const datasetPresentation = useDatasetTablePresentation({ state, readerKey: runtime.startupId, lens: datasetTable,
    columns: tableColumns, filterColumns: filterableColumns, client: clientRef.current, query: queryController, dispatch,
    visible: readerActive && studioWorkspace.documentVisible && state.activeTab === 'table' && !rowsProjectionFailed,
    lensIntent: datasetTableLensRef, getActionOwner: () => pageActionOwnerRef.current, isActive: () => readerActiveRef.current, invalidation: () => invalidationRef.current,
    revealPending: () => revealController.pending || queuedReveal !== undefined || revealTarget !== undefined,
    preference: waterfall.view, onProfileChange: setProfile,
  });
  const showRowsProjectionFailure = rowsProjectionFailed && !state.pending.rows;
  const showDatasetProjectionPending = state.pending.rows !== undefined
    && state.page !== undefined
    && (bfclSummary !== undefined || opentelemetrySummary !== undefined || !datasetProjectionAvailable)
    && !showRowsProjectionFailure;
  const showInsightsTransitionStatus = showRowsProjectionFailure || showDatasetProjectionPending;
  const showBfclInsights = bfclSummary !== undefined && datasetProjectionAvailable
    && !state.pending.rows && !showRowsProjectionFailure;
  const showOpenTelemetryInsights = opentelemetrySummary !== undefined
    && state.summary?.profileId === 'opentelemetry'
    && !state.pending.rows && !showRowsProjectionFailure;
  const showPrimaryInsights = !showBfclInsights && !showOpenTelemetryInsights;
  const hasPartialContinuation = workspaceHasPartialContinuation(partialScan, state.sort, state.page);
  const partialBannerIdentity = workspacePartialBannerIdentity(state.page);
  const showPageControls = workspaceShowsPageControls(state.activeTab, state.rows, state.page, hasPartialContinuation);
  const canAdvancePage = state.page?.hasAfter === true && (
    state.sort === undefined
      ? true
      : (() => {
        try {
          const offset = BigInt(state.sortOffset);
          const nextOffset = state.page?.sortNextOffset === undefined
            ? offset + BigInt(PAGE_SIZE)
            : BigInt(state.page.sortNextOffset);
           return canRequestSortedPage(queryController.sort, nextOffset, PAGE_SIZE);
        } catch {
          return false;
        }
      })()
  );

  const queryControlProps: RecordQueryControlsProps = {
    controlNamePrefix: `record${readerIdSuffix}`,
    query: state.query,
    searchDisabled: !summary || !canReadSnapshot(state.invalidationReason),
    sortDirection: state.sort?.columnId === '__ordinal' && state.sort.direction === 'desc' ? 'desc' : 'asc',
    descendingDisabled: summary?.indexingComplete !== true
      || state.invalidationReason !== undefined
      || Boolean(state.pending.rebuild)
      || Boolean(state.pending.order),
    descendingDisabledReason: state.invalidationReason !== undefined
      ? 'Rebuild the changed source before reversing row order'
      : state.pending.rebuild
        ? 'Rebuilding the index'
        : state.pending.order
          ? 'Saving the row order preference'
          : 'Indexing the file before reverse order is available',
    onSortDirectionChange: setSortDirection,
    onSearchSubmit: () => {
      const query = queryController.query;
      requestRows({ query });
    },
    onSearchChange: (query) => {
      queryController.pauseFollowing();
      queryController.editQuery(query);
    },
    onSearchClear: () => {
      queryController.releasePageInputFocus();
      queryController.editQuery('');
      requestRows({ query: '' });
    },
    filterActive: state.filters.length > 0,
    filters: state.filters,
    filterableColumns,
    ...filterDraft.controls,
    onFilterSubmit: submitStructuredFilter,
    onFilterClear: () => queryController.applyFilters([]),
    onFilterRemove: (index) => queryController.applyFilters(queryController.filters.filter((_, current) => current !== index)),
  };

  const tableQueryControls = state.activeTab === 'table' ? TableQueryToolbar({
    previewStatus: undefined,
    onSaveAs: savePreviewAs,
    queryControls: queryControlProps,
    rowTypes: {
      sources: rowTypeSources(baseColumns, state.schema, state.rows, state.rowTypes),
      selection: state.rowTypes,
      disabled: !summary || !canReadSnapshot(state.invalidationReason),
      onChange: (selection) => queryController.applyRowTypes(selection),
    },
    showColumns: state.displayMode === 'table',
    columns: {
      columns: availableColumns,
      schema: state.schema,
      selectedRecordIds,
      visibility: state.columnVisibility,
      recordColumnLimit,
      schemaComplete: state.schemaComplete,
      schemaLoadFailed,
      onRetrySchema: requestSchema,
      onVisibilityChange: (column, visible) => {
        dispatch({ type: 'SET_COLUMN_VISIBILITY', columnId: column.id, visible });
        if (column.source !== 'record') return;
        const nextVisibility = { ...state.columnVisibility, [column.id]: visible };
        const columns = selectedRecordColumns(baseColumns, state.schema, nextVisibility) ?? [];
        // Retain the current page's bounded projection for display-only
        // changes. Missing fields (including promoted overflow) still
        // require hydration through the existing viewport query.
        if (columns.every((selected) => state.columns.some((current) => current.id === selected.id))) return;
        requestRows({ ...queryController.currentViewportOptions(), columns }, { preserveOnRebuild: true });
      },
    },
  }) : null;

  const openQueryStudio = useCallback((): void => {
    studioWorkspace.activate('query');
    if (attachedSession !== undefined) return;
    if (queryStudioOpen) return;
    studioRestoreFocusRef.current = true;
    const invokingElement = document.activeElement;
    studioTriggerRef.current = invokingElement instanceof HTMLElement ? invokingElement : null;
    const bridge = state.activeTab === 'table' ? gridFocusBridgeRef.current : undefined;
    studioFocusRef.current = bridge?.capture();
    studioFocusGenerationRef.current = bridge?.generation
      ?? (studioFocusRef.current?.kind === 'data' ? studioFocusRef.current.generation : undefined);
    setQueryStudioSize(QUERY_STUDIO_DEFAULT_SIZE);
    setQueryStudioMaximized(false);
    setQueryStudioPinned(false);
    setQueryStudioOpen(true);
  }, [attachedSession, queryStudioOpen, state.activeTab, studioWorkspace.activate]);
  useEffect(() => runtime.navigation?.registerQuery?.(openQueryStudio), [runtime, openQueryStudio]);
  const closeQueryStudio = useCallback((restoreFocus = true): void => {
    studioRestoreFocusRef.current = restoreFocus;
    setQueryStudioSize(QUERY_STUDIO_DEFAULT_SIZE);
    setQueryStudioMaximized(false);
    setQueryStudioPinned(false);
    setQueryStudioOpen(false);
  }, []);
  const closeQueryTab = useCallback(() => studioWorkspace.dispatchTab({ type: 'close', route: 'query', mode: 'current' }), [studioWorkspace.dispatchTab]);
  const closeQueryWorkspace = attachedQuery?.onClose ?? (() => {
    if (readerRuntime !== undefined) { closeQueryStudio(); studioWorkspace.activate('document'); }
    else closeQueryTab();
  });
  const toggleQueryWorkspace = (): void => {
    if (studioWorkspace.active === 'query') closeQueryWorkspace();
    else openQueryStudio();
  };
  const resizeQueryStudio = (size: QueryStudioSize): void => {
    const next = clampQueryStudioSize(size);
    setQueryStudioSize((current) => current.width === next.width && current.height === next.height ? current : next);
  };
  readQueryDraftOwnerRef.current = () => currentQueryWorkbenchOwner({ startupId: runtime.startupId, summary: stateRef.current.summary,
    session: clientRef.current.session, readable: queryDraftScopeRef.current === queryDraftScope && canReadSnapshot(invalidationRef.current),
    current: !readerRuntime || toolsRef.current?.isCurrent() === true });
  const cancelQueryStudio = (): void => {
    if (!clientRef.current.hasPending('rows')) return;
    queryController.cancelRows();
  };
  const studioQueryControlProps: RecordQueryControlsProps = {
    ...queryControlProps,
    filters: queryWorkbench.filters,
    filterActive: queryWorkbench.filters.length > 0,
    onSearchSubmit: () => queryWorkbench.run(undefined, queryController.queryMode, queryDraftOwner),
    onSearchClear: queryWorkbench.draftChanged,
    onFilterSubmit: () => {
      const filter = filterDraft.buildFilter();
      if (filter !== undefined) queryWorkbench.stageFilters([...queryWorkbench.filters, filter]);
    },
    onFilterClear: () => queryWorkbench.stageFilters([]),
    onFilterRemove: index => queryWorkbench.stageFilters(queryWorkbench.filters.filter((_, position) => position !== index)),
  };

  const observedStudioGeneration = state.summary?.snapshot.generation;

  useLayoutEffect(() => {
    const wasOpen = priorStudioOpenRef.current;
    if (!queryStudioOpen && wasOpen) {
      const capturedCell = studioFocusRef.current;
      const capturedGeneration = studioFocusGenerationRef.current;
      const bridge = gridFocusBridgeRef.current;
      const canRestoreGrid = capturedCell !== undefined
        && bridge !== undefined
        && capturedGeneration !== undefined
        && (capturedCell.kind !== 'data' || capturedCell.generation === capturedGeneration)
        && bridge.generation === capturedGeneration
        && (observedStudioGeneration === undefined || observedStudioGeneration === capturedGeneration);
      // The tab strip restores focus after closing an outer Query workspace.
      if (readerRuntime && !attachedQuery && studioRestoreFocusRef.current) {
        if (canRestoreGrid) {
          if (!bridge.restore(capturedCell)) {
            const trigger = studioTriggerRef.current?.isConnected ? studioTriggerRef.current
              : document.querySelector<HTMLElement>('[data-studio-query-trigger]');
            if (trigger?.isConnected === true) trigger.focus({ preventScroll: true });
          }
        } else {
          const trigger = studioTriggerRef.current?.isConnected ? studioTriggerRef.current
            : document.querySelector<HTMLElement>('[data-studio-query-trigger]');
          if (trigger?.isConnected === true) trigger.focus({ preventScroll: true });
        }
      }
      studioFocusRef.current = undefined;
      studioTriggerRef.current = null;
      studioFocusGenerationRef.current = undefined;
    }
    priorStudioOpenRef.current = queryStudioOpen;
  }, [attachedQuery, observedStudioGeneration, queryStudioOpen, readerRuntime]);

  useEffect(() => {
    const generation = observedStudioGeneration ?? clientRef.current.session.generation;
    if (generation === studioGenerationRef.current) return;
    studioGenerationRef.current = generation;
    studioRestoreFocusRef.current = false;
    setQueryStudioSize(QUERY_STUDIO_DEFAULT_SIZE);
    setQueryStudioMaximized(false);
    queryWorkbench.clearHistory();
    setQueryStudioPinned(false);
    setQueryStudioOpen(studioWorkspace.active === 'query');
  }, [observedStudioGeneration, queryWorkbench.clearHistory, studioWorkspace.active]);

  const queryShell = useQueryStudioShell({ activeAppDrawer, closeQueryStudio, displayedDetailWidth, drawerOpen, overlayDetail,
    queryStudioOpen, queryStudioPlacement, setActiveAppDrawer, setQueryStudioMaximized, setQueryStudioPlacement, workspaceMode: true,
    pauseFollowing });
  const sessionsContent = effectiveStudio.drawers?.sessions;
  const shellQueryOpen = studioWorkspace.active === 'query';
  const shellQueryPlacement = attachedSession ? attachedQueryPlacement : queryStudioPlacement;
  const dockedWorkspaceQuery = !readerRuntime && shellQueryOpen && shellQueryPlacement === 'docked';
  const navigatorProps = dockedWorkspaceQuery ? {
    ...queryShell.sessionsHeaderProps, sessionsVisible: false, onToggleSessions: () => studioWorkspace.showDocument(true),
  } : queryShell.sessionsHeaderProps;
  const retryRows = (): void => {
    const client = clientRef.current;
    if (!readerActiveRef.current || !canReadSnapshot(invalidationRef.current)
      || client.hasPending('rows') || client.hasPending('rebuild') || client.hasPending('profile')) return;
    const retryOptions = failedRowsRequestOptionsRef.current ?? queryController.currentViewportOptions();
    requestRows({ ...retryOptions,
      projection: rowProjectionPlanForView(state.activeTab, state.displayMode, state.summary?.profileId, datasetTableLensRef.current) }, { preserveOnRebuild: true });
  };
  const failedRowsRequest = failedRowsRequestOptionsRef.current;
  const sourceFeedback = <StudioReaderSourceFeedback invalidationReason={state.invalidationReason} error={state.error}
    summaryAvailable={summary !== undefined} status={diagnosticActionStatus} onDiagnose={diagnoseError}
    onReload={rebuild} reloadBusy={Boolean(state.pending.rebuild)}
    onDismiss={() => dispatch({ type: 'DISMISS_ERROR' })} />;
  const queryContent = <TopQueryStudio
    key={queryDraftScope} queryMode={queryController.queryMode} {...queryDraftOwnerProps(queryDraftOwner)} draftOwnerActive={queryOwnerActive}
    idSuffix={readerIdSuffix} open={queryOpen} keepMounted placement={attachedQuery?.placement ?? queryStudioPlacement}
    onPlacementChange={attachedQuery?.onPlacementChange ?? queryShell.onPlacementChange}
    canvasRef={attachedQuery?.canvasRef ?? queryWorkspaceCanvasRef}
    suspended={!queryActive}
    pinned={queryStudioPinned} size={queryStudioSize} maximized={queryStudioMaximized}
    queryControls={studioQueryControlProps} history={queryWorkbench.history} pending={Boolean(state.pending.rows)}
    sourceFeedback={sourceFeedback}
    disabled={!summary || !canReadSnapshot(state.invalidationReason) || !queryOwnerActive || Boolean(state.pending.rebuild)}
    resetRevision={queryWorkbench.resetRevision} onClearQuery={queryWorkbench.clear}
    onRefresh={rebuild} refreshDisabled={!summary || !readerActive || Boolean(state.pending.rebuild)}
    onToggle={toggleQueryWorkspace}
    onTogglePin={() => setQueryStudioPinned((current) => !current)} onSizeChange={resizeQueryStudio}
    onToggleMaximize={() => setQueryStudioMaximized((current) => !current)} onClose={closeQueryWorkspace}
    onRun={queryWorkbench.run} onCancel={cancelQueryStudio} onHistorySelect={queryWorkbench.selectHistory}
    onHistoryDraftSelect={queryWorkbench.selectHistory} onDraftChanged={queryWorkbench.draftChanged} />;

  return (
    <>
    {attachedQuery ? createPortal(queryContent, attachedQuery.canvas) : null}
    <StudioReaderToolsSurface tools={studioTools} mcp={state.summary?.snapshot.epoch === undefined
      ? <p role="status">Reader context is not ready. Open a session in Agent Sessions to use MCP Operations.</p>
      : effectiveStudio.mcpDiagnostics} mcpContext={effectiveStudio.contexts?.mcp}
      diagnostics={<StudioReaderDiagnostics phase={state.phase} error={state.error} status={diagnosticActionStatus} onDiagnose={diagnoseError} />}
      operations={operations.content} />
    <AppShell readerOnly={readerRuntime !== undefined} activeDrawer={activeAppDrawer} initialLeftPaneWidth={studioLeftPaneWidth} leftPaneWidthRevision={leftPaneWidthRevision} onLeftPaneWidthChange={setStudioLeftPaneWidth}
      workspace={studioWorkspace} workspaceContexts={{ ...effectiveStudio.contexts,
        mcp: attachedSession ? attachedTools.mcpContext : effectiveStudio.contexts?.mcp,
        operations: attachedSession ? attachedTools.operationsNavigation : operations.navigation }} workspacePages={{ ...effectiveStudio.pages, history: effectiveStudio.drawers?.history,
        import: <StudioDrawers drawer="import" studio={effectiveStudio} onOpenNativeNavigator={openNavigator} />,
        mcp: attachedSession ? attachedTools.mcp : effectiveStudio.mcpDiagnostics,
        diagnostics: attachedSession ? attachedTools.diagnostics : <StudioReaderDiagnostics phase={state.phase} error={state.error} status={diagnosticActionStatus} onDiagnose={diagnoseError} />,
        operations: attachedSession ? attachedTools.operations : operations.content }}
      onOpenOperationsConfiguration={attachedSession ? attachedTools.openOperationsConfiguration : operations.openConfiguration}
      sessionsOverview={<StudioSessionsOverview sessions={effectiveStudio.sessions} onShowSessions={studioWorkspace.showSessions} />}
      onToggleDrawer={queryShell.toggleStudioDrawer}
      onCloseDrawer={() => setActiveAppDrawer('none')}
      onOpenQuery={openQueryStudio} onToggleQuery={toggleQueryWorkspace} queryOpen={shellQueryOpen}
      queryDocked={shellQueryPlacement === 'docked'}
      queryCanvasRef={queryWorkspaceCanvasRef}
      onQueryCanvas={readerRuntime === undefined ? setQueryCanvas : undefined}
      onFocusCapture={queryShell.onFocusCapture}
      queryContent={attachedQuery ? null : queryContent}
      higherOverlayOpen={attachedSession === undefined && studioWorkspace.documentVisible && state.detailOpen}
      dropFeedback={<StudioDropFeedback dragging={studioDrop.dragging} notice={studioDrop.notice} onDismiss={studioDrop.clearNotice} />}
      sessionsContent={sessionsContent} sessionsNavigationRevision={navigation !== undefined || leftPaneWidthRevision > 0 ? leftPaneWidthRevision : undefined}
      drawerContent={activeAppDrawer === 'none' ? null : activeAppDrawer === 'operations' ? operations.navigation : <StudioDrawers drawer={activeAppDrawer} studio={effectiveStudio}
        onOpenNativeNavigator={openNavigator}
        diagnostics={<StudioReaderDiagnostics phase={state.phase} error={state.error} status={diagnosticActionStatus} onDiagnose={diagnoseError} />} />}>
    {attachedSession && <StudioReader key={attachedSession.attachmentId} attached={attachedSession}
      postMessage={message => vscode.postMessage(message)} onToggleSessions={navigatorProps.onToggleSessions}
      sessionsVisible={activeAppDrawer === 'sessions'} leftPaneControls="studio-drawer"
      active dataActive={studioWorkspace.documentVisible} tools={attachedTools.presentation}
      attachedQuery={queryWorkspaceCanvas ? { canvas: queryWorkspaceCanvas, canvasRef: queryWorkspaceCanvasRef,
        active: shellQueryOpen, placement: attachedQueryPlacement,
        onPlacementChange: setAttachedQueryPlacement, onClose: closeQueryTab } : undefined} />}
    <div className="app-shell" hidden={attachedSession !== undefined} inert={attachedSession !== undefined}>
      <AppWorkspaceHeader
        summary={summary}
        phase={state.invalidationReason === 'append' ? 'snapshot' : state.phase}
        appendPending={state.invalidationReason === 'append'}
        rebuildAvailable={summary !== undefined && readerActive}
        rebuildBusy={Boolean(state.pending.rebuild)}
        headerStatus={{ ...navigatorProps, ...detailRails.headerProps, ...readerRuntime?.navigation, shellLayoutControls: !studioInspector }}
        tabs={
          <nav {...workspaceTabs.tabListProps} className="workspace-tabs jv-scroll-hover" aria-label="Workspace views">
            {workspaceViewTabs.map(({ id, label, icon: Icon }) => {
              const count = id === 'timeline' ? timelineRows.length : id === 'problems' ? problemPage.count : undefined;
              const problemPageScope = problemPage.scope === 'scan-page' ? 'scan page' : 'row page';
              const countLabel = count === undefined ? '' : id === 'problems'
                ? `, ${count} ${count === 1 ? 'entry' : 'entries'} on the current ${problemPageScope}` : `, ${count}`;
              return (
                <button type="button" className={state.activeTab === id ? 'is-active' : ''}
                  aria-label={label + countLabel}
                  title={label} {...workspaceTabs.getTabProps(id)} key={id}>
                  <Icon size={14} aria-hidden /><span className="workspace-tab-label">{label}</span>
                  {count !== undefined ? <span className="tab-count" aria-hidden="true"
                    title={id === 'problems' ? `Problem entries on the current ${problemPageScope}. The status strip counts problem records observed during hydration.` : undefined}>
                    {count}{id === 'problems' ? <span className="tab-count-unit">{problemPageScope}</span> : null}
                  </span> : null}
                </button>
              );
            })}
          </nav>
        }
        secondary={tableQueryControls}
        onRebuild={rebuild}
        profileOptions={profileOptions}
        profileDisabled={!summary || state.invalidationReason !== undefined || Boolean(state.pending.profile)}
        onProfileChange={setProfile}
        followMode={state.followMode}
        followDisabled={!summary || state.invalidationReason !== undefined || Boolean(state.pending.follow)}
        onFollowChange={setFollow}
      />

      <StudioReaderSourceContext studio={effectiveStudio} temporary={previewStatus} onSaveTemporary={savePreviewAs}
        onOpenHistory={() => setActiveAppDrawer('history')} />

      {sourceFeedback}

      <WorkspaceSurface
        datasetTable={datasetPresentation.controls}
        datasetOverview={datasetPresentation.overview}
        waterfall={waterfall}
        studioInspector={studioInspector}
        lineageRows={lineageRows}
        lineageNotice={lineageNavigation.notice}
        onSelectLineageRecord={(ref) => lineageNavigation.select(ref)}
        lineageControls={{ lookup: lineageLookup, onLookup: (ref, relation) => lineageController.lookup(ref, relation),
          onCancelLookup: () => lineageController.cancel(), onRevealRecord: (ref) => lineageNavigation.select(ref, true),
          returnRef: lineageNavigation.history.at(-1), onBack: lineageNavigation.back, pageRows: state.rows.length }}
        revealTarget={revealTarget}
        onRevealRendered={onRevealRendered}
        state={state}
        workspaceRef={workspaceRef}
        queryCanvasRef={queryShell.canvasRef}
        workspaceStyle={queryShell.workspaceStyle}
        getPanelProps={workspaceTabs.getPanelProps}
        clientDocumentId={clientRef.current.session.documentId}
        tableColumns={tableColumns}
        partialBannerIdentity={partialBannerIdentity}
        timelineRows={timelineRows}
        problemPage={problemPage}
        gridFocusBridgeRef={gridFocusBridgeRef}
        showPrimaryInsights={showPrimaryInsights}
        showInsightsTransitionStatus={showInsightsTransitionStatus}
        showRowsProjectionFailure={showRowsProjectionFailure}
        showBfclInsights={showBfclInsights}
        showOpenTelemetryInsights={showOpenTelemetryInsights}
        snapshotReadable={canReadSnapshot(state.invalidationReason)}
        datasetSummary={datasetSummary}
        datasetProjectionAvailable={datasetProjectionAvailable}
        bfclSummary={bfclSummary}
        opentelemetrySummary={opentelemetrySummary}
        insightsRequestError={insightsRequestError}
        showPageControls={showPageControls}
        canAdvancePage={canAdvancePage}
        pageInput={pageInput}
        pageRange={pageRange}
        drawerOpen={drawerOpen}
        overlayDetail={overlayDetail}
        drawerId={drawerId}
        displayedDetailWidth={displayedDetailWidth}
        detailWidthMin={MIN_DETAIL_WIDTH}
        detailWidthMax={maxDetailWidth(workspaceWidth)}
        detailWidthText={detailWidthValueText(displayedDetailWidth)}
        detailSplitter={detailSplitter}
        onRequestDetail={requestDetail}
        onColumnWidthChange={setColumnWidth}
        onColumnOrderChange={setColumnOrder}
        onReadingAnchor={pauseFollowing}
        onViewportAnchor={reportViewport}
        onTailVisible={reportTailVisible}
        onManualTailVisible={resumeFollowingAtTail}
        onReturnToLatest={returnToLatest}
        onSelectProblem={selectProblem}
        onContinueProblems={continueProblems}
        onRetryRows={retryRows}
        onRetryPage={showRowsProjectionFailure && canReadSnapshot(state.invalidationReason)
          && failedRowsRequest !== undefined ? () => {
            if (failedRowsRequestOptionsRef.current === failedRowsRequest) retryRows();
          } : undefined}
        onInsightDimensionChange={(dimension) => {
          dispatch({ type: 'SET_INSIGHT_DIMENSION', dimension });
          requestInsights({ dimension, minimumRevision: state.analysisIntentRevision + 1 });
        }}
        onInsightScopeChange={(scope) => {
          dispatch({ type: 'SET_INSIGHT_SCOPE', scope });
          requestInsights({ scope, minimumRevision: state.analysisIntentRevision + 1 });
        }}
        onInsightRefresh={() => requestInsights()}
        onPreviousPage={previousPage}
        onNextPage={nextPage}
        onJumpToPage={jumpToPage}
        onPageInputFocus={() => queryController.focusPageInput(true)}
        onPageInputChange={(value) => queryController.editPageInput(value)}
        onPageInputKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            jumpToPage();
          }
        }}
        onPageInputBlur={() => {
          queryController.focusPageInput(false);
          jumpToPage();
        }}
        onDetailTabChange={(tab) => dispatch({ type: 'SET_DETAIL_TAB', tab })}
        {...detailRails.navigationProps}
        onDetailInteraction={pauseFollowing}
        onOpenRecordText={() => {
          const current = stateRef.current;
          const ref = current.detail?.ref;
          if (ref !== undefined && !current.detailStale && current.invalidationReason === undefined && !current.pending.detail) {
            clientRef.current.send('OPEN_RECORD_TEXT', { ref });
          }
        }}
        onRequestFull={() => {
          const ref = stateRef.current.detail?.ref;
          if (ref !== undefined) {
            automaticFullDetailKeyRef.current = `full:${recordRefKey(ref)}`;
            requestDetail(ref, true, false);
          }
        }}
        onCloseDetail={closeDetail}
        onDetailDoubleClick={() => {
          queryController.pauseFollowing();
          const containerWidth = workspaceRef.current?.clientWidth ?? window.innerWidth;
          setDetailWidth(clampDetailWidth(DEFAULT_DETAIL_WIDTH, containerWidth));
        }}
      />
    </div>
    </AppShell>
    </>
  );
}
