import { StudioReader } from './features/studio-reader/StudioReader';
import { useEmbeddedStudioReader, useStudioReaderTools } from './features/app-shell/use-studio-reader-tools';
import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import { useStudioInspectorActions, type StudioInspectorPresentation, type StudioReaderToolsPresentation } from '@features/studio-reader/presentation';
import { StudioReaderToolsSurface } from '@features/studio-reader/StudioReaderToolsSurface';
import { currentQueryWorkbenchOwner, useQueryWorkbenchDraft, useReaderOperations } from '@features/app-shell';
import { queryDraftOwnerProps, type QueryDraftOwner, type RecordQueryControlsProps } from '@features/record-query';
import type {
  InsightDimension,
  InsightScope,
  RecordRef,
  RowFilterOperator,
  SortDirection,
  TemporaryPreviewStatus,
} from '@shared/types';
import { MAX_DIAGNOSTIC_CODE_LENGTH, MAX_DIAGNOSTIC_MESSAGE_LENGTH } from '@shared/types';
import { createProtocolEnvelope } from '@shared/transport';
import { copyText, DETAIL_DRAWER_ID, type NavigatorBridgeState, useDetailDrawerInteractions, useDetailHydration } from '@widgets/detail-drawer';
import { recordRefKey, sameRecordRef } from './record-identity';
import { deferIdle } from './shared/utils/idle';
import { initialSessionNavigation } from './features/app-shell/session-navigation-bootstrap';
import { persistStudioWorkspaceTabs } from './features/app-shell/studio-workspace-state';
import { shouldIssueInsightRequest } from './insight-request';
import {
  navigatorUiState,
  projectionIntentKey,
  acceptedRowsNeedProfileRefresh,
  workspaceDatasetProjectionAvailable,
  workspaceDatasetSummary,
  workspaceBfclSummary,
  workspaceOpenTelemetrySummary,
  workspaceHasPartialContinuation,
  workspacePageRange,
  workspacePartialBannerIdentity,
  workspacePartialScan,
  workspaceShowsPageControls,
} from '@features/workspace/projections';
import {
  buildStructuredFilter,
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
import { preferredLeftPaneWidth } from '@features/app-shell/left-pane-width';
import type { GridFocusBridge } from '@features/record-query/RecordTable';
import { usePhysicalReveal } from '@features/record-query/use-physical-reveal';
import type { GridCell } from './use-grid-focus';
import { legacyRowProjectionPlan, rowProjectionPlanCovers } from '@shared/row-projection';
import { rowProjectionPlanForView } from '@features/record-query/row-projection-policy';
import { acceptedProfileSession, profileTransition, type AcceptedProfileSession } from '@features/app-shell/profile-transition';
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
import { useManualTabs } from './shared/hooks/use-manual-tabs';
import {
  canReadSnapshot,
  createInitialState,
  nextInvalidationReason,
  selectProblems,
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

const filterOperators: Array<{ value: RowFilterOperator; label: string; needsValue: boolean }> = [
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'starts_with', label: 'starts with', needsValue: true },
  { value: 'ends_with', label: 'ends with', needsValue: true },
  { value: 'eq', label: 'equals', needsValue: true },
  { value: 'ne', label: 'not equal', needsValue: true },
  { value: 'lt', label: 'less than', needsValue: true },
  { value: 'lte', label: 'at most', needsValue: true },
  { value: 'gt', label: 'greater than', needsValue: true },
  { value: 'gte', label: 'at least', needsValue: true },
  { value: 'exists', label: 'exists', needsValue: false },
  { value: 'is_null', label: 'is null', needsValue: false },
  { value: 'kind_is', label: 'kind is', needsValue: true },
];

export interface AppProps { studio?: StudioUiPort; readerRuntime?: AppRuntime; readerActive?: boolean;
  studioInspector?: StudioInspectorPresentation | undefined;
  studioTools?: StudioReaderToolsPresentation | undefined;
  detailWidthPreference?: { read(): number | undefined; write(width: number): void } | undefined }

export function App({ studio, readerRuntime, readerActive: readerDataEnabled = true, detailWidthPreference, studioInspector, studioTools }: AppProps = {}): React.JSX.Element {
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
  const { attachedSession, attachedAddress, clearAttachedSession, openAttachedQuery, registerAttachedQuery } = useEmbeddedStudioReader(
    readerRuntime === undefined ? document.body.dataset.studioReaderGeneration : undefined,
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
  const detailToggleOpenRef = useRef(state.detailOpen);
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
  const queryOwnerActive = readerDataEnabled && studioWorkspace.active === 'query' && queryStudioOpen;
  const readQueryDraftOwnerRef = useRef<() => QueryDraftOwner | undefined>(() => undefined);
  const queryOwnerActiveRef = useRef(queryOwnerActive);
  queryOwnerActiveRef.current = queryOwnerActive;
  const preferenceMessages = useRef(createAppMessageObservers(clientRef.current)).current;
  useLayoutEffect(() => runtime.registerCancellationOwner?.(requestId => clientRef.current.ownsCancellation(requestId)), [runtime]);
  const embeddedStudio = useEmbeddedStudio(clientRef.current, activeAppDrawer, state.summary?.snapshot, setActiveAppDrawer,
    { disabled: readerRuntime !== undefined, readerTools: studioTools, leftPaneWidth: studioLeftPaneWidth, initialNavigation: navigation, consumedNavigationId, workspaceRoute: studioWorkspace.active,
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
  const drawerId = DETAIL_DRAWER_ID;
  const workspaceTabs = useManualTabs({
    ids: workspaceViewTabs.map((tab) => tab.id),
    activeId: state.activeTab,
    onActivate: (tab) => {
      if (tab !== 'table') queryController.pauseFollowing();
      dispatch({ type: 'SET_ACTIVE_TAB', tab });
    },
    idPrefix: 'workspace-views',
  });
  const indexingCompleteRef = useRef(false);
  const [filterColumnId, setFilterColumnId] = React.useState(restored?.filter?.columnId ?? '');
  const [filterOperator, setFilterOperator] = React.useState<RowFilterOperator>(restored?.filter?.operator ?? 'contains');
  const [filterValue, setFilterValue] = React.useState(
    restored?.filter?.value === undefined ? '' : String(restored.filter.value),
  );
  const [filterCaseSensitive, setFilterCaseSensitive] = React.useState(restored?.filter?.caseSensitive ?? false);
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
  const operations = useReaderOperations({ workspace: state, currentState: stateRef, client: clientRef.current,
    embedded: readerRuntime !== undefined, dataEnabled: readerDataEnabled, route: studioWorkspace.active, tools: studioTools,
    readable: () => canReadSnapshot(invalidationRef.current), openDrawer: setActiveAppDrawer });
  const queryWorkbench = useQueryWorkbenchDraft({ owner: queryDraftOwner, active: queryOwnerActive, controller: queryController,
    currentOwner: () => readQueryDraftOwnerRef.current(), showTable: () => dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' }), requestRows: query => {
      const request = queryController.requestRows({ query });
      if (readerRuntime) queryResultRequestRef.current = request?.id;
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

  const requestProblems = useCallback((options?: {
    anchorOrdinal?: string;
    direction?: 'forward' | 'backward';
  }): void => {
    if (!canReadSnapshot(invalidationRef.current)) return;
    const client = clientRef.current;
    finishCancelled('problems', client.cancel('problems'));
    const request = client.send('GET_PROBLEMS', {
      limit: PAGE_SIZE,
      ...(options?.anchorOrdinal === undefined ? {} : { anchorOrdinal: options.anchorOrdinal }),
      ...(options?.direction === undefined ? {} : { direction: options.direction }),
    });
    dispatch({ type: 'REQUEST_SENT', request });
  }, [finishCancelled, PAGE_SIZE]);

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

  const requestDetail = useCallback((ref: RecordRef, full = false, select = true): void => {
    const client = clientRef.current;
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
  }, [finishCancelled, lineageController, queryController]);
  const waterfall = usePageWaterfall({ state, runtime, client: clientRef.current, observeMessage: preferenceMessages.observe,
    active: readerActive && studioWorkspace.documentVisible,
    datasetTableLens: datasetTable.enabled, getActionOwner: () => pageActionOwnerRef.current,
    revealPending: revealController.pending || queuedReveal !== undefined || revealTarget !== undefined,
    onEnterReading: () => queryController.pauseFollowing(undefined, { replacePage: false }), onInspect: requestDetail });
  const lineageNavigation = useLineageNavigation({ state, getState: () => stateRef.current, getDocumentId: () => clientRef.current.session.documentId,
    requestDetail, revealOrdinal: (ordinal) => queryController.revealOrdinal(ordinal)?.id, gridFocusBridgeRef,
    showTable: () => dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' }), showTree: () => dispatch({ type: 'SET_DETAIL_TAB', tab: 'tree' }) });
  lineageNavigationRef.current = lineageNavigation;

  const closeDetail = useCallback((): void => {
    detailToggleOpenRef.current = false;
    lineageController.cancel(); lineageNavigationRef.current?.reset();
    detailIntentRef.current = undefined;
    finishCancelled('detail', clientRef.current.cancel('detail'));
    dispatch({ type: inspectorRef.current ? 'HIDE_DETAIL' : 'CLOSE_DETAIL' });
  }, [finishCancelled, lineageController]);

  useStudioInspectorActions(studioInspector, () => {
    const current = stateRef.current;
    if (current.detailOpen) return;
    if (!current.selectedRef || current.selectedRef.generation !== clientRef.current.session.generation) return;
    dispatch({ type: 'SELECT_ROW', ref: current.selectedRef });
    if (!current.pending.detail && !sameRecordRef(current.detail?.ref, current.selectedRef)) requestDetail(current.selectedRef, false, false);
  }, closeDetail);
  const detailRails = useDetailDrawerInteractions(state, detailToggleOpenRef, requestDetail, closeDetail,
    studioWorkspace.documentVisible && detailActive);

  const setColumnWidth = useCallback((columnId: string, width: number | undefined): void => {
    dispatch({ type: 'SET_COLUMN_WIDTH', columnId, width });
  }, []);

  const setColumnOrder = useCallback((order: string[]): void => {
    dispatch({ type: 'SET_COLUMN_ORDER', order });
  }, []);

  const setSortDirection = useCallback((direction: SortDirection): void => {
    queryController.requestRowOrder(direction);
  }, [queryController]);

  const rebuild = useCallback((): void => {
    queryController.rebuild();
  }, [queryController]);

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

  const onMessage = useEffectEvent(preferenceMessages.forward(message => {
      if (operations.receive(message)) return;
      if (message.type === 'OPEN_NATIVE_DOCUMENT') {
        if (!readerRuntime && studioWorkspace.receiveNativeActivation?.(message.payload)) clearAttachedSession();
        return;
      }
      if (message.type === 'OPEN_EMBEDDED_SESSIONS' && (message.payload.presentation?.section === 'document'
        || (message.payload.presentation?.section === 'sessions' && message.payload.presentation.tree !== undefined))) {
        const opened = acceptedSessionRef.current;
        if (message.payload.intentId === undefined || opened?.documentId !== message.documentId
          || opened.generation !== message.generation || opened.epoch !== message.epoch) return;
      }
      if (message.type === 'OPEN_EMBEDDED_SESSIONS' && message.payload.intentId !== undefined
        && (navigation !== undefined || message.payload.presentation?.section === 'document')) {
        const { intentId } = message.payload;
        const opened = acceptedSessionRef.current;
        if (intentId === consumedNavigationId || opened?.documentId !== message.documentId
          || opened.generation !== message.generation || opened.epoch !== message.epoch) return;

        const confirmsSeed = navigation !== undefined && intentId === navigation.intentId;
        if (confirmsSeed && (!initialNavigationPending.current || Date.now() >= navigation.expiresAt
          || opened.documentId !== navigation.documentId || opened.generation !== navigation.generation
          || opened.epoch !== navigation.epoch)) return;

        initialNavigationPending.current = false;
        // The matching ticket confirms the existing shell. A replacement applies its own layout.
        embeddedStudio.receive(message, confirmsSeed);
        setAcceptedNavigationId(intentId);
        return;
      }
      if (embeddedStudio.receive(message)) return;
      lineageNavigation.receive(message);
      if (lineageController.receive(message)) return;
      if (message.type === 'ERROR' && stateRef.current.pending.insights?.id === message.requestId) {
        setInsightsRequestError(message.payload.message);
      } else if (message.type === 'INSIGHTS' && stateRef.current.pending.insights?.id === message.requestId) {
        setInsightsRequestError(undefined);
      }
      if (message.type === 'ERROR' && stateRef.current.pending.rows?.id === message.requestId) {
        failedRowsRequestOptionsRef.current = queryController.retryOptionsFor(message.requestId);
        setRowsProjectionFailed(true);
      } else if (message.type === 'ROWS') {
        failedRowsRequestOptionsRef.current = undefined;
        setRowsProjectionFailed(false);
      }
      if (message.type === 'PREVIEW_STATUS') { setPreviewStatus(message.payload); return; }
      if (message.type === 'NAVIGATOR_STATUS') setNavigatorBridgeState(navigatorUiState(message.payload));
      if (message.type === 'ERROR' && stateRef.current.pending.rows?.id === message.requestId) {
        const failedState = stateRef.current;
        if (failedState.page !== undefined && failedState.summary !== undefined) {
          const required = rowProjectionPlanForView(
            failedState.activeTab,
            failedState.displayMode,
            failedState.summary.profileId,
            datasetTableLensRef.current,
          );
          const available = failedState.page.projection ?? legacyRowProjectionPlan(
            failedState.pageProjectionProfileId ?? failedState.summary.profileId,
          );
          if (!rowProjectionPlanCovers(available, required) || acceptedRowsNeedProfileRefresh(failedState)) {
            projectionRefreshAttemptRef.current = projectionIntentKey(failedState, required);
          }
        }
      }
      if (message.type === 'ERROR' && acceptedSessionRef.current === undefined
        && startupReadyIdsRef.current.has(message.requestId)) {
        startupErrorRef.current = true;
        startupStopRef.current?.();
        if (!startupStagesRef.current.error) {
          startupStagesRef.current.error = true;
          reportStartupStage('startup-error', bodySession());
        }
      }
      const currentFollowMode = followModeRef.current;
      const transition = profileTransition(message, acceptedSessionRef.current, stateRef.current.summary);
      if (transition === undefined) return;
      const { firstOpenedSession, openedGenerationChanged, openedProjectionChanged } = transition;
      let projectionHandoff = false;
      if (message.type === 'SOURCE_INVALIDATED') {
        invalidationRef.current = nextInvalidationReason(invalidationRef.current, message.payload.reason);
      } else if (openedGenerationChanged) invalidationRef.current = undefined;
      if (openedGenerationChanged || openedProjectionChanged || message.type === 'SOURCE_INVALIDATED' || message.type === 'PROFILE_CHANGED') {
        pageActionOwnerRef.current = {};
        if (message.type !== 'SOURCE_INVALIDATED' || !canReadSnapshot(invalidationRef.current)) queryResultRequestRef.current = undefined;
        queryDraftScopeRef.current = undefined;
        queryWorkbench.retire();
      }
      if (openedGenerationChanged || message.type === 'DETAIL') {
        detailIntentRef.current = undefined;
      }
      if (openedGenerationChanged || openedProjectionChanged || message.type === 'PROFILE_CHANGED') {
        selectedDetailKeyRef.current = undefined;
        automaticFullDetailKeyRef.current = undefined;
        if (openedProjectionChanged || message.type === 'PROFILE_CHANGED') detailIntentRef.current = undefined;
      }
      if (message.type === 'REVEAL') {
        dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
        queryController.pauseFollowing();
        dispatch({ type: 'SELECT_ROW', ordinal: message.payload.anchorOrdinal });
        queueReveal(message);
        dispatch({ type: 'CLOSE_DETAIL' });
      } else if (((message.type === 'PROFILE_CHANGED' && message.delivery === 'broadcast') || openedProjectionChanged) && readerActiveRef.current
        && invalidationRef.current === undefined && message.documentId === clientRef.current.session.documentId
        && message.generation === clientRef.current.session.generation && message.epoch === clientRef.current.session.epoch) {
        projectionHandoff = prepareRevealProjection();
      } else if (message.type === 'SOURCE_INVALIDATED' || openedGenerationChanged || message.type === 'PROFILE_CHANGED') {
        invalidateReveal();
      } else if (message.type === 'ROWS') {
        revealController.rowsAccepted(message.requestId, message.payload);
      } else if (message.type === 'ERROR') revealController.requestFailed(message.requestId, message.payload.code);
      if (message.type === 'OPENED') {
        if (openedGenerationChanged) setSchemaLoadFailed(false);
        indexingCompleteRef.current = message.payload.indexingComplete;
        acceptedSessionRef.current = acceptedProfileSession(message.payload);
        if (firstOpenedSession && !startupStagesRef.current.opened) {
          startupStopRef.current?.();
          startupStagesRef.current.opened = true;
          reportStartupStage('opened-accepted', message.payload.snapshot);
        }
      } else if (message.type === 'PROFILE_CHANGED' && acceptedSessionRef.current !== undefined) {
        acceptedSessionRef.current = { ...acceptedSessionRef.current,
          profileId: message.payload.profileId, profileVersion: message.payload.profileVersion, profileEpoch: message.payload.profileEpoch };
      } else if (message.type === 'INDEX_PROGRESS'
        && acceptedSessionRef.current?.generation === message.generation) {
        indexingCompleteRef.current = message.payload.indexingComplete;
      }
      const followUp = queryController.handleAcceptedMessage(message, { firstOpenedSession, openedGenerationChanged, openedProjectionChanged,
        retiredDatasetOwner: datasetTable.retireForMessage(message) });
      if (message.type === 'SCHEMA' && message.requestId === schemaRequestIdRef.current) {
        setSchemaLoadFailed(false);
      } else if (message.type === 'ERROR' && message.requestId === schemaRequestIdRef.current) {
        setSchemaLoadFailed(true);
      }
      dispatch({ type: 'MESSAGE_RECEIVED', message });
      if ((message.type === 'ROWS' || message.type === 'ERROR') && queryResultRequestRef.current !== undefined
        && message.requestId === queryResultRequestRef.current) {
        queryResultRequestRef.current = undefined;
        if (message.type === 'ROWS' && queryOwnerActiveRef.current && canReadSnapshot(invalidationRef.current)
          && stateRef.current.pending.rows?.id === message.requestId) studioWorkspace.activate('document');
      }
      if (message.type === 'SOURCE_INVALIDATED') {
        if (invalidationRef.current === 'append') {
          for (const kind of ['profile', 'follow'] as const) finishCancelled(kind, clientRef.current.cancel(kind));
        } else {
          cancelReadRequests();
          for (const kind of ['profile', 'follow'] as const) finishCancelled(kind, clientRef.current.cancel(kind));
        }
      }
      // Reconciliation above updates the query model. A pending physical reveal owns
      // the replacement page after React commits the new projection, not this generic refresh.
      if (readerActiveRef.current && !projectionHandoff) followUp();
      if (readerActiveRef.current && message.type === 'OPENED' && currentFollowMode && openedGenerationChanged) {
        const request = clientRef.current.send('SET_FOLLOW_MODE', { enabled: true });
        dispatch({ type: 'REQUEST_SENT', request });
      }
  }));

  useEffect(() => {
    return runtime.subscribe(onMessage);
  }, [runtime]);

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
    const selected = selectedRecordColumns(state.columns, state.schema, state.columnVisibility);
    if (!selected?.some((column) => state.columnVisibility[column.id] === true
      && !state.columns.some((current) => current.id === column.id))) return;
    const viewport = queryController.currentViewportOptions();
    requestRows({ ...viewport, columns: selected }, { preserveOnRebuild: true });
  }, [readerActive, requestRows, queuedReveal, revealController.pending, state.columnVisibility, state.columns, state.invalidationReason,
    state.page, state.pending.rows, state.schema, state.summary, queryController.currentViewportOptions]);

  useEffect(() => {
    if (!readerActive || !state.page || state.pending.rows || revealController.pending || queuedReveal !== undefined || !state.summary
      || !canReadSnapshot(state.invalidationReason)
      || state.summary.snapshot.generation !== clientRef.current.session.generation) return;
    const required = rowProjectionPlanForView(state.activeTab, state.displayMode, state.summary.profileId, datasetTable.enabled);
    const available = state.page.projection ?? legacyRowProjectionPlan(
      state.pageProjectionProfileId ?? state.summary.profileId,
    );
    if (rowProjectionPlanCovers(available, required) && !acceptedRowsNeedProfileRefresh(state)) {
      projectionRefreshAttemptRef.current = '';
      return;
    }
    const intent = projectionIntentKey(state, required);
    if (projectionRefreshAttemptRef.current === intent) return;
    projectionRefreshAttemptRef.current = intent;
    requestRows(queryController.currentViewportOptions(), { preserveOnRebuild: true });
  }, [datasetTable.enabled, readerActive, requestRows, queuedReveal, revealController.pending, state.activeTab, state.displayMode, state.filters, state.invalidationReason,
    state.page, state.pageProjectionProfileId, state.pending.rows, state.query, state.rowTypes, state.sort, state.summary,
    queryController.currentViewportOptions, state]);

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

  // Query consumes its own scoped Escape; focus in reader detail still closes detail.
  useDetailEscape(stateRef, closeDetail, !studioWorkspace.documentVisible || Boolean(studioInspector) || attachedSession !== undefined);

  const summary = state.summary;
  const profileOptions = profileOptionList(summary?.profileId, summary?.profileSuggestions ?? []);
  const { baseColumns, selectedRecordIds, availableColumns, recordColumnLimit, filterableColumns, tableColumns } = useWorkspaceColumns(state);
  const timelineRows = selectTimelineRows(state);
  const problems = selectProblems(state);
  const problemEntries = state.problems === undefined
    ? problems
    : state.problems.items.map((problem) => ({
      ...problem,
      ...(problem.ref?.ordinal === undefined ? {} : { ordinal: problem.ref.ordinal }),
    }));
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
  const selectedFilterColumn = useMemo(
    () => filterableColumns.find((column) => column.id === filterColumnId),
    [filterColumnId, filterableColumns],
  );
  const availableFilterOperators = useMemo(
    () => selectedFilterColumn?.source === 'profile'
      ? filterOperators.filter((operator) => operator.value !== 'kind_is')
      : filterOperators,
    [selectedFilterColumn],
  );

  useEffect(() => {
    if (filterableColumns.length === 0) return;
    if (!filterableColumns.some((column) => column.id === filterColumnId)) {
      setFilterColumnId(filterableColumns[0]!.id);
    }
  }, [filterColumnId, filterableColumns]);

  useEffect(() => {
    if (availableFilterOperators.some((operator) => operator.value === filterOperator)) return;
    const fallback = availableFilterOperators[0]?.value;
    if (fallback !== undefined) setFilterOperator(fallback);
  }, [availableFilterOperators, filterOperator]);

  const submitStructuredFilter = (): void => {
    const filter = buildStructuredFilter({
      columnId: filterColumnId,
      operator: filterOperator,
      value: filterValue,
      caseSensitive: filterCaseSensitive,
      selectedColumn: selectedFilterColumn,
      filterColumns: filterableColumns,
    });
    if (filter === undefined) return;
    queryController.applyFilters([...queryController.filters, filter]);
  };

  const setProfile = (profileId: string): void => {
    if (invalidationRef.current !== undefined) return;
    invalidateReveal();
    queryController.abandonRestore();
    finishCancelled('insights', clientRef.current.cancel('insights'));
    finishCancelled('profile', clientRef.current.cancel('profile'));
    const request = clientRef.current.send('SET_PROFILE', { profileId });
    dispatch({ type: 'REQUEST_SENT', request });
  };

  const setFollow = (enabled: boolean): void => {
    if (invalidationRef.current !== undefined) return;
    queryController.abandonRestore();
    followModeRef.current = enabled;
    dispatch({ type: 'SET_FOLLOW_MODE', enabled });
    finishCancelled('follow', clientRef.current.cancel('follow'));
    const request = clientRef.current.send('SET_FOLLOW_MODE', { enabled });
    dispatch({ type: 'REQUEST_SENT', request });
    if (enabled) queryController.returnToLatest();
  };

  const returnToLatest = (): void => {
    queryController.returnToLatest();
    dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
    setFilterValue('');
  };

  const reportTailVisible = useCallback((ref: RecordRef): void => {
    dispatch({ type: 'TAIL_VISIBLE', generation: ref.generation, ordinal: ref.ordinal, indexedRecords: state.latestSeq });
  }, [state.latestSeq]);

  const pauseFollowing = useCallback((ref?: RecordRef): void => {
    queryController.pauseFollowing(ref);
  }, [queryController]);

  const reportViewport = useCallback((ref: RecordRef): void => {
    queryController.reportViewport(ref);
  }, [queryController]);

  const resumeFollowingAtTail = useCallback((ref: RecordRef): boolean => {
    return queryController.resumeFollowingAtTail(ref);
  }, [queryController]);

  const selectProblem = (ordinal: string): void => {
    const problem = state.problems?.items.find((candidate) => candidate.ref?.ordinal === ordinal);
    const row = state.rows.find((candidate) => candidate.ref.ordinal === ordinal);
    const ref = problem?.ref ?? row?.ref;
    if (ref) {
      dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
      requestDetail(ref);
    }
  };

  const continueProblems = useCallback((): void => {
    const page = stateRef.current.problems;
    if (page === undefined || !page.hasAfter || stateRef.current.pending.problems) return;
    requestProblems({
      anchorOrdinal: page.scan.cursorOrdinal ?? page.anchorOrdinal,
      direction: 'forward',
    });
  }, [requestProblems]);

  const nextPage = (): void => queryController.nextPage();
  const previousPage = (): void => queryController.previousPage();
  const jumpToPage = (): void => queryController.submitPageInput();

  const pageRange = workspacePageRange(state.rows);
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
    filterColumnId,
    filterOperator,
    filterOperators: availableFilterOperators,
    filterValue,
    filterCaseSensitive,
    onFilterColumnChange: setFilterColumnId,
    onFilterOperatorChange: setFilterOperator,
    onFilterValueChange: setFilterValue,
    onFilterCaseSensitiveChange: setFilterCaseSensitive,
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
    if (openAttachedQuery()) return;
    studioWorkspace.activate('query');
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
  }, [openAttachedQuery, queryStudioOpen, state.activeTab, studioWorkspace.activate]);
  useEffect(() => runtime.navigation?.registerQuery?.(openQueryStudio), [runtime, openQueryStudio]);
  const closeQueryStudio = useCallback((restoreFocus = true): void => {
    studioRestoreFocusRef.current = restoreFocus;
    setQueryStudioSize(QUERY_STUDIO_DEFAULT_SIZE);
    setQueryStudioMaximized(false);
    setQueryStudioPinned(false);
    setQueryStudioOpen(false);
  }, []);
  const closeQueryWorkspace = (): void => {
    if (readerRuntime !== undefined) { closeQueryStudio(); studioWorkspace.activate('document'); }
    else studioWorkspace.dispatchTab({ type: 'close', route: 'query', mode: 'current' });
  };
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
      const filter = buildStructuredFilter({ columnId: filterColumnId, operator: filterOperator, value: filterValue,
        caseSensitive: filterCaseSensitive, selectedColumn: selectedFilterColumn, filterColumns: filterableColumns });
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
      if (studioRestoreFocusRef.current) {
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
  }, [observedStudioGeneration, queryStudioOpen]);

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
  const dockedWorkspaceQuery = !readerRuntime && studioWorkspace.active === 'query' && queryStudioOpen && queryStudioPlacement === 'docked';
  const navigatorProps = dockedWorkspaceQuery ? {
    ...queryShell.sessionsHeaderProps, sessionsVisible: false, onToggleSessions: () => studioWorkspace.showDocument(true),
  } : queryShell.sessionsHeaderProps;
  const sourceFeedback = <StudioReaderSourceFeedback invalidationReason={state.invalidationReason} error={state.error}
    summaryAvailable={summary !== undefined} status={diagnosticActionStatus} onDiagnose={diagnoseError}
    onReload={rebuild} reloadBusy={Boolean(state.pending.rebuild)}
    onDismiss={() => dispatch({ type: 'DISMISS_ERROR' })} />;

  return (
    <>
    <StudioReaderToolsSurface tools={studioTools} mcp={state.summary?.snapshot.epoch === undefined
      ? <p role="status">Reader context is not ready. Open a session in Agent Sessions to use MCP Operations.</p>
      : effectiveStudio.mcpDiagnostics}
      diagnostics={<StudioReaderDiagnostics phase={state.phase} error={state.error} status={diagnosticActionStatus} onDiagnose={diagnoseError} />}
      operations={operations.content} />
    <AppShell readerOnly={readerRuntime !== undefined} activeDrawer={activeAppDrawer} initialLeftPaneWidth={studioLeftPaneWidth} leftPaneWidthRevision={leftPaneWidthRevision} onLeftPaneWidthChange={setStudioLeftPaneWidth}
      workspace={studioWorkspace} workspaceContexts={{ ...effectiveStudio.contexts, operations: attachedSession ? attachedTools.operationsNavigation : operations.navigation }} workspacePages={{ ...effectiveStudio.pages, history: effectiveStudio.drawers?.history,
        import: <StudioDrawers drawer="import" studio={effectiveStudio} onOpenNativeNavigator={openNavigator} />, mcp: attachedSession ? attachedTools.mcp : effectiveStudio.mcpDiagnostics,
        diagnostics: attachedSession ? attachedTools.diagnostics : <StudioReaderDiagnostics phase={state.phase} error={state.error} status={diagnosticActionStatus} onDiagnose={diagnoseError} />,
        operations: attachedSession ? attachedTools.operations : operations.content }}
      onOpenOperationsConfiguration={attachedSession ? attachedTools.openOperationsConfiguration : operations.openConfiguration}
      sessionsOverview={<StudioSessionsOverview sessions={effectiveStudio.sessions} onShowSessions={studioWorkspace.showSessions} />}
      onToggleDrawer={queryShell.toggleStudioDrawer}
      onCloseDrawer={() => setActiveAppDrawer('none')}
      onOpenQuery={openQueryStudio} onToggleQuery={toggleQueryWorkspace} queryOpen={queryStudioOpen && studioWorkspace.active === 'query'}
      queryDocked={queryStudioPlacement === 'docked'}
      queryCanvasRef={queryWorkspaceCanvasRef}
      onFocusCapture={queryShell.onFocusCapture}
      queryContent={<TopQueryStudio
        key={queryDraftScope} queryMode={queryController.queryMode} {...queryDraftOwnerProps(queryDraftOwner)} draftOwnerActive={queryOwnerActive}
        open={readerRuntime ? queryStudioOpen : studioWorkspace.routes.includes('query')} keepMounted placement={queryStudioPlacement}
        onPlacementChange={queryShell.onPlacementChange} canvasRef={queryWorkspaceCanvasRef}
        suspended={studioWorkspace.active !== 'query'}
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
        onHistoryDraftSelect={queryWorkbench.selectHistory} onDraftChanged={queryWorkbench.draftChanged} />}
      higherOverlayOpen={state.detailOpen}
      dropFeedback={<StudioDropFeedback dragging={studioDrop.dragging} notice={studioDrop.notice} onDismiss={studioDrop.clearNotice} />}
      sessionsContent={sessionsContent} sessionsNavigationRevision={navigation !== undefined || leftPaneWidthRevision > 0 ? leftPaneWidthRevision : undefined}
      drawerContent={activeAppDrawer === 'none' ? null : activeAppDrawer === 'operations' ? operations.navigation : <StudioDrawers drawer={activeAppDrawer} studio={effectiveStudio}
        onOpenNativeNavigator={openNavigator}
        diagnostics={<StudioReaderDiagnostics phase={state.phase} error={state.error} status={diagnosticActionStatus} onDiagnose={diagnoseError} />} />}>
    {attachedSession && <StudioReader key={attachedSession.attachmentId} attached={attachedSession}
      postMessage={message => vscode.postMessage(message)} onToggleSessions={navigatorProps.onToggleSessions}
      sessionsVisible={activeAppDrawer === 'sessions'} leftPaneControls="studio-drawer"
      active dataActive={studioWorkspace.documentVisible} tools={attachedTools.presentation} registerQuery={registerAttachedQuery} />}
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
              const count = id === 'timeline' ? timelineRows.length : id === 'problems' ? problemEntries.length : undefined;
              return (
                <button type="button" className={state.activeTab === id ? 'is-active' : ''}
                  aria-label={label + (count === undefined ? '' : ', ' + String(count) + (id === 'problems' ? ' entries' : ''))}
                  title={label} {...workspaceTabs.getTabProps(id)} key={id}>
                  <Icon size={14} aria-hidden /><span className="workspace-tab-label">{label}</span>
                  {count !== undefined ? <span className="tab-count" aria-hidden="true"
                    title={id === 'problems' ? 'Problem entries in the current scan page; the status strip counts distinct problem records observed so far' : undefined}>
                    {count}{id === 'problems' ? <span className="tab-count-unit">entries</span> : null}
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
        problemEntries={problemEntries}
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
        onRetryRows={() => {
          const retryOptions = failedRowsRequestOptionsRef.current
            ?? queryController.currentViewportOptions();
          failedRowsRequestOptionsRef.current = undefined;
          setRowsProjectionFailed(false);
          requestRows({ ...retryOptions,
            projection: rowProjectionPlanForView(state.activeTab, state.displayMode, state.summary?.profileId, datasetTableLensRef.current) }, { preserveOnRebuild: true });
        }}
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
