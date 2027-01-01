import React from 'react';
import type { ExtensionMessage } from '@shared/types';
import { studioSessionsChangeReason, type StudioSessionsFailureReason } from '@shared/contracts/studio-sessions';
import { sessionBrowseFailureMessage, type SessionBrowseFailurePhase } from './session-browse-status';
import { resolveSessionsBrowseStep, type SessionsBrowseDone, type SessionsBrowseKind, type SessionsBrowsePhase } from './session-browse-flow';
import { createIntakeStatusReply, type IntakeStatusReply, type SourceDropMessage } from '@shared/contracts/intake';
import type { MaterialSelectionMessage, MaterialView } from '@shared/contracts/materials';
import type { StudioCollectionEntryRow, StudioCollectionMutation, StudioPreviewRow, StudioSessionRow, StudioSessionScope, StudioSessionSelection, StudioSessionSource, StudioSessionsRequest, StudioSourceGrantRow, StudioNavigationBootstrap, StudioNavigationPresentation, StudioSessionsNavigationPresentation } from '@shared/contracts/studio-sessions';
import type { VsCodeMessageClient } from '../../protocol-client';
import { SESSION_REQUEST_KINDS, sessionProjectionKind, type RequestKind } from '../../shared/request-state';
import type { ActiveAppDrawer } from './app-shell-state';
import type { StudioUiPort } from './StudioDrawers';
import { StudioMaterialHistory } from './StudioMaterialHistory';
import { StudioSessionsDrawer, type StudioCollectionDestinationsState, type StudioCollectionsState, type StudioNavigatorAction, type StudioSessionsDrawerProps } from './StudioSessionsDrawer';
import { StudioMcpDiagnostics } from './StudioMcp';
import { useStudioMcp } from './use-studio-mcp';
import { canAttemptMaterialSave, projectUnknownMaterialSave, reconcileUnknownMaterialSave, type UnknownMaterialSave } from './studio-material-state';
import { StudioCollectionsPage, StudioPreviewsPage } from './StudioResourcePages';
import { StudioCollectionsContext, StudioPreviewsContext, StudioMcpContext } from './StudioResourceContext';
import type { StudioWorkspaceRoute } from './studio-workspace-state';
import { sameSessionRow, sessionTreePage } from './session-tree-viewport';
import { acceptCollectionPage, beginCollectionPage } from './studio-collection-pages';
import { useStudioResourceReturn } from './use-studio-resource-return';
import { useSessionTreePages, type SessionTreePageRequest } from './use-session-tree-pages';
import { authorizedSessionTreeRows, reconcileSessionTreeSources, sessionTreeParent } from './session-tree-pages';
import type { StudioResourceLocationStore } from './use-studio-resource-locations';
import type { StudioReaderToolsPresentation } from '@features/studio-reader/presentation';

interface SessionsState {
  scope: StudioSessionScope; enabled: boolean; sources: readonly StudioSessionSource[]; rows: readonly StudioSessionRow[];
  catalogState: NonNullable<StudioSessionsDrawerProps['catalogState']>;
  nextCursor: string | undefined; cursors: readonly (string | undefined)[]; parent: StudioSessionSelection | undefined;
  currentSession?: StudioSessionSelection | undefined;
  treeRestoration?: StudioSessionsDrawerProps['treeRestoration'];
  treeNotice?: string | undefined;
  busy: boolean; status: string | undefined;
  collections: StudioCollectionsState;
  collectionDestinations: StudioCollectionDestinationsState;
  previews: readonly StudioPreviewRow[]; previewsBusy: boolean; previewsStatus: string | undefined;
  pendingGrant: { readonly grant: StudioSourceGrantRow; readonly operationId: string; readonly origin: string } | undefined;
}
interface MaterialState {
  items: readonly MaterialView[]; nextCursor: string | undefined; cursors: readonly (string | undefined)[];
  busy: boolean; status: string | undefined;
}
interface OwnedRequest { owner: 'sessions' | 'materials' | 'intake'; lane: RequestKind; action: string; navigatorAction?: string; revision?: number; projectionEpoch?: number; intakeEpoch?: number; operationId?: string; origin?: string; selected?: MaterialSelectionMessage; collectionId?: string; cursor?: string; collectionDestination?: boolean; treeNavigationId?: string; resourceReplayId?: string; treePage?: SessionTreePageRequest; catalogPage?: boolean; pageSourceId?: string }
interface BrowseFlow {
  readonly kind: SessionsBrowseKind;
  readonly phase: SessionsBrowsePhase;
  readonly sourceId?: string;
  readonly revision: number;
  readonly requestId: string;
}
type TreeNavigation = { key: string; tree: NonNullable<StudioSessionsNavigationPresentation['tree']>; interaction: number };
export interface EmbeddedStudioController { readonly port: StudioUiPort; receive(message: ExtensionMessage, confirmsSeed?: boolean): boolean }
const operationId = (): string => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;

/** Drawer state only. It shares the reader's client and never owns query/source state. */
export function useEmbeddedStudio(client: VsCodeMessageClient, activeDrawer: string,
  summary: { documentId: string; generation: string; epoch?: number } | undefined,
  setActiveDrawer: React.Dispatch<React.SetStateAction<ActiveAppDrawer>>,
  shell?: { disabled?: boolean; leftPaneWidth: number; initialNavigation?: StudioNavigationBootstrap | undefined;
    consumedNavigationId?: string | undefined;
    workspaceRoute?: StudioWorkspaceRoute | null;
    readerTools?: StudioReaderToolsPresentation | undefined;
    attachedMcp?: { isCurrent(): boolean; refresh(): void } | undefined;
    /** Presence makes the attachment acknowledgement the current-marker owner. */
    attachedReaderSelection?: { readonly current: StudioSessionSelection | undefined; readonly invalidate: () => void } | undefined;
    resourceLocations?: StudioResourceLocationStore;
    onNavigate: (presentation: StudioNavigationPresentation) => void }): EmbeddedStudioController {
  const resourceDrawer = shell?.workspaceRoute === undefined ? activeDrawer : shell.workspaceRoute ?? 'none';
  const attachedReaderSelection = shell?.attachedReaderSelection;
  const tools = shell?.readerTools;
  const attachedMcp = shell?.attachedMcp;
  const mcpRoute = (tools ? tools.canUse('mcp') : !shell?.disabled && resourceDrawer === 'mcp') ? 'mcp' : 'none';
  const mcpSummary = (shell?.disabled && !tools) || attachedMcp?.isCurrent() ? undefined : summary;
  const mcp = useStudioMcp(client, mcpRoute, mcpSummary,
    () => {
      if (tools) tools.openMcp();
      else {
        setActiveDrawer('mcp');
        if (attachedMcp?.isCurrent()) attachedMcp.refresh();
      }
    },
    tools ? () => tools.canUse('mcp') : attachedMcp ? () => !attachedMcp.isCurrent() : undefined);
  React.useLayoutEffect(() => tools?.registerMcpRefresh?.(mcp.refresh), [tools?.registerMcpRefresh, mcp.refresh]);
  const [sessions, setSessions] = React.useState<SessionsState>({ scope: shell?.initialNavigation?.presentation.section === 'sessions'
    ? shell.initialNavigation.presentation.scope : { provider: 'all', sort: 'activity' }, enabled: false,
    catalogState: 'loading',
    sources: [], rows: [], nextCursor: undefined, cursors: [undefined], parent: undefined, busy: false, status: undefined,
    collections: { collections: [], entries: [], metadataRevision: '0', cursors: [undefined], busy: false },
    collectionDestinations: { collections: [], metadataRevision: '0', cursors: [undefined], busy: false },
    previews: [], previewsBusy: false, previewsStatus: undefined, pendingGrant: undefined });
  const [materials, setMaterials] = React.useState<MaterialState>({ items: [], nextCursor: undefined, cursors: [undefined], busy: false, status: undefined });
  const [navigationRevision, setNavigationRevision] = React.useState(shell?.initialNavigation === undefined ? 0 : 1);
  const lastNavigationId = React.useRef<string | undefined>(undefined);
  const treeNavigation = React.useRef<TreeNavigation | undefined>(undefined);
  const [treeWait, setTreeWait] = React.useState<{ key: string; expiresAt: number }>();
  const [awaitingTreeTicket, setAwaitingTreeTicket] = React.useState(shell?.initialNavigation !== undefined && 'treePending' in shell.initialNavigation && shell.initialNavigation.treePending === true);
  const [presentationAck, setPresentationAck] = React.useState<Extract<ExtensionMessage, { type: 'OPEN_EMBEDDED_SESSIONS' }>>();
  const treeInteraction = React.useRef(0);
  const lastOpen = React.useRef<{ selected: StudioSessionSelection; interaction: number } | undefined>(undefined);
  const onTreeInteraction = React.useCallback(() => {
    treeInteraction.current++;
    if (treeNavigation.current !== undefined) treeNavigation.current = { ...treeNavigation.current, interaction: -1 };
    setTreeWait(undefined);
    setAwaitingTreeTicket(false);
    setSessions(current => ({ ...current, treeRestoration: undefined }));
  }, []);
  React.useEffect(() => {
    const expiresAt = shell?.initialNavigation?.expiresAt;
    if (!awaitingTreeTicket || expiresAt === undefined) return;
    const timer = setTimeout(() => setAwaitingTreeTicket(false), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [awaitingTreeTicket, shell?.initialNavigation?.expiresAt]);
  React.useEffect(() => {
    if (treeWait === undefined) return;
    const timer = setTimeout(() => {
      if (treeNavigation.current?.key !== treeWait.key || treeNavigation.current.interaction < 0) return;
      treeNavigation.current = { ...treeNavigation.current, interaction: -1 };
      setTreeWait(undefined);
      setSessions(current => ({ ...current, treeRestoration: undefined,
        treeNotice: 'Sessions position could not be restored. The current page will appear when available.' }));
    }, Math.max(0, treeWait.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [treeWait]);
  const [intakeStatus, setIntakeStatus] = React.useState<IntakeStatusReply>();
  const [materialContext, setMaterialContext] = React.useState<MaterialView>();
  const [acknowledgements, setAcknowledgements] = React.useState<readonly string[]>([]);
  const revision = React.useRef(0);
  const attentionState = React.useRef<{ active: boolean; scope: StudioSessionScope; identity: string | undefined; route?: string | null | undefined } | undefined>(undefined);
  const browseFlow = React.useRef<BrowseFlow | undefined>(undefined);
  const owned = React.useRef(new Map<string, OwnedRequest>());
  const unknownSaves = React.useRef<ReadonlyMap<string, UnknownMaterialSave>>(new Map());
  const dirty = React.useRef(false);
  const catalogPageDirty = React.useRef(false);
  const projectionEpoch = React.useRef(0);
  const intakeEpoch = React.useRef(0);
  const intakeDisposed = React.useRef(false);
  const refreshingProjections = React.useRef(false);
  const loadedResources = React.useRef({ collections: false, previews: false });
  const workspaceRoute = shell?.workspaceRoute;
  const latest = React.useRef({ sessions, materials, activeDrawer, workspaceRoute, ready: summary !== undefined });
  latest.current = { sessions, materials, activeDrawer, workspaceRoute, ready: summary !== undefined };
  const catalogActive = (): boolean => latest.current.activeDrawer === 'sessions' || latest.current.workspaceRoute === 'sessions';
  const active = (): boolean => !shell?.disabled && latest.current.ready && document.visibilityState === 'visible'
    && (catalogActive() || latest.current.workspaceRoute === 'collections' || latest.current.workspaceRoute === 'previews');
  const requestScope = (): StudioSessionScope => latest.current.sessions.scope;
  const summaryKey = summary === undefined ? undefined : `${summary.documentId}\u0000${summary.generation}\u0000${summary.epoch ?? ''}`;
  const intakeLifecycle = React.useRef({ activeDrawer: resourceDrawer, summaryKey, client });
  const updateSessions = (change: (current: SessionsState) => SessionsState): void => {
    const next = change(latest.current.sessions); latest.current.sessions = next; setSessions(next);
  };
  const cancel = React.useCallback((lane: RequestKind): void => {
    client.cancel(lane);
    // setSession can already have retired protocol IDs; UI ownership still needs cleanup.
    for (const [id, request] of owned.current) if (request.lane === lane) owned.current.delete(id);
  }, [client]);
  const resourceReturn = useStudioResourceReturn(workspaceRoute ?? undefined, sessions.collections, shell?.resourceLocations, {
    readCollection: (collectionId, cursor, replayId) => collectionList(collectionId, cursor, replayId),
    readPreviews: replayId => previewsList(replayId),
    unavailable: (route, notice) => updateSessions(current => route === 'collections'
      ? { ...current, collections: { ...current.collections, selectedCollection: undefined, collections: [], entries: [], busy: false, status: notice } }
      : { ...current, previews: [], previewsBusy: false, previewsStatus: notice }),
    cancel: route => cancel(route === 'collections' ? 'sessions-collections' : 'sessions-previews'),
  });
  React.useLayoutEffect(() => {
    if (!presentationAck || (workspaceRoute !== undefined && workspaceRoute !== 'document')) return;
    client.acknowledgeStudioPresentation(presentationAck);
    setPresentationAck(undefined);
  }, [presentationAck, workspaceRoute, client]);
  const sendSessions = (payload: StudioSessionsRequest, origin?: string, collectionDestination = false, resourceReplayId?: string, treePage?: SessionTreePageRequest, catalogPage = false): string => {
    if (workspaceRoute !== undefined && !catalogActive()) payload = { ...payload, scope: requestScope() };
    const projectionKind = sessionProjectionKind(payload.type, collectionDestination);
    if (projectionKind !== undefined) cancel(projectionKind);
    const pending = client.send('SESSIONS_REQUEST', payload.type === 'open' && shell !== undefined
      ? { ...payload, presentation: { ...payload.presentation, leftPaneWidth: shell.leftPaneWidth } } : payload,
    collectionDestination ? { collectionDestination: true } : undefined);
    const treeNavigationId = payload.type === 'list' ? treeNavigation.current?.key : undefined;
    owned.current.set(pending.id, { owner: 'sessions', lane: pending.kind, action: payload.type, revision: payload.revision, projectionEpoch: projectionEpoch.current,
      ...(treePage === undefined ? {} : { treePage }),
      ...(catalogPage ? { catalogPage: true } : {}),
      ...(payload.type === 'load-more' ? { pageSourceId: payload.selected.sourceId } : {}),
      ...(treeNavigationId === undefined ? {} : { treeNavigationId }),
      ...(resourceReplayId === undefined ? {} : { resourceReplayId }),
      ...('action' in payload ? { navigatorAction: payload.action } : {}),
      ...('operationId' in payload ? { operationId: payload.operationId } : {}), ...(origin === undefined ? {} : { origin }),
      ...(collectionDestination ? { collectionDestination } : {}),
      ...(payload.type === 'collections-list' ? { ...(payload.collectionId === undefined ? {} : { collectionId: payload.collectionId }), ...(payload.cursor === undefined ? {} : { cursor: payload.cursor }) } : {}) });
    return pending.id;
  };
  const treePages = useSessionTreePages(sessions, (page, cursor) => {
    const parent = sessionTreeParent(page.target);
    sendSessions({ version: 1, revision: revision.current, type: 'list',
      scope: { ...latest.current.sessions.scope, sourceId: page.target.sourceId },
      ...(cursor === undefined ? {} : { cursor }), ...(parent === undefined ? {} : { parent }) }, undefined, false, undefined, page);
  }, () => cancel('sessions'));
  const listSessions = (cursor = latest.current.sessions.cursors.at(-1), catalogPage = false): void => {
    if (!active() || !catalogActive()) return;
    cancel('sessions');
    treePages.rootBegin(catalogPage);
    const state = latest.current.sessions;
    updateSessions(current => ({ ...current, busy: true }));
    sendSessions({ version: 1, revision: revision.current, scope: state.scope, type: 'list',
      ...(cursor === undefined ? {} : { cursor }), ...(state.parent === undefined ? {} : { parent: state.parent }) }, undefined, false, undefined, undefined, catalogPage);
  };
  const pageSessions = (change: (current: SessionsState) => SessionsState): void => {
    onTreeInteraction();
    treeNavigation.current = undefined;
    setTreeWait(undefined);
    updateSessions(current => change({ ...current, treeRestoration: undefined, treeNotice: undefined }));
    listSessions();
  };
  const refuseTreePage = (request: OwnedRequest): boolean => {
    if (request.treeNavigationId === undefined || request.treeNavigationId !== treeNavigation.current?.key) return false;
    treeNavigation.current = undefined;
    setTreeWait(undefined);
    updateSessions(current => ({ ...current, busy: false, catalogState: 'unavailable', cursors: [undefined], parent: undefined,
      treeNotice: 'The previous Sessions page is unavailable. Reopen Sessions to load the current page.' }));
    return true;
  };
  const attention = (isActive: boolean, persistSort = false, reloadTree = false): void => {
    if (shell?.disabled) return;
    const previous = attentionState.current;
    if (previous?.identity !== undefined && previous.identity !== summaryKey) {
      loadedResources.current = { collections: false, previews: false };
      resourceReturn.invalidate();
      treeNavigation.current = undefined;
      setTreeWait(undefined);
      updateSessions(current => ({ ...current, currentSession: undefined, treeRestoration: undefined, parent: undefined, cursors: [undefined] }));
    }
    if (!isActive || (previous !== undefined && previous.identity !== summaryKey)) browseFlow.current = undefined;
    const next = { active: isActive, scope: workspaceRoute === undefined ? latest.current.sessions.scope : requestScope(), identity: summaryKey, route: workspaceRoute };
    if (previous !== undefined && previous.route !== workspaceRoute && [...owned.current.values()].some(request => request.action === 'load-more')) {
      attentionState.current = next;
      revision.current++;
      for (const lane of SESSION_REQUEST_KINDS) cancel(lane);
      resourceReturn.pause(); treePages.rootBegin(); treePages.rootEnd();
      updateSessions(current => ({ ...current, busy: false }));
      sendSessions({ version: 1, revision: revision.current, scope: next.scope, type: 'attention', active: isActive });
      refreshInvalidated();
      return;
    }
    if (previous === undefined && !isActive) {
      attentionState.current = next;
      return;
    }
    if (previous?.active === isActive && previous.identity === next.identity
      && previous.scope.provider === next.scope.provider && previous.scope.sourceId === next.scope.sourceId
      && previous.scope.sort === next.scope.sort) {
      attentionState.current = next;
      if (isActive) {
        if (dirty.current) refreshInvalidated();
        else if (reloadTree && catalogActive()) listSessions();
      }
      else updateSessions(current => ({ ...current, busy: false }));
      return;
    }
    attentionState.current = next;
    if ([...owned.current.values()].some(request => request.catalogPage)) { catalogPageDirty.current = true; dirty.current = true; }
    treePages.rootBegin();
    resourceReturn.pause();
    if (refreshingProjections.current) dirty.current = true;
    revision.current++;
    for (const lane of SESSION_REQUEST_KINDS) cancel(lane);
    sendSessions({ version: 1, revision: revision.current, scope: next.scope, type: 'attention', active: isActive });
    if (persistSort) sendSessions({ version: 1, revision: revision.current, scope: next.scope, type: 'set-sort', sort: next.scope.sort });
    if (isActive) {
      if (dirty.current) refreshInvalidated();
      else if (catalogActive()) listSessions();
    }
    else updateSessions(current => ({ ...current, busy: false }));
  };
  const changeScope = (scope: StudioSessionScope, persistSort = false, navigation?: TreeNavigation): void => {
    treePages.reset();
    if (refreshingProjections.current) dirty.current = true;
    browseFlow.current = undefined;
    treeNavigation.current = navigation;
    setTreeWait(navigation === undefined ? undefined : { key: navigation.key, expiresAt: Date.now() + 5_000 });
    updateSessions(current => ({ ...current, scope, parent: navigation?.tree.parent,
      cursors: navigation?.tree.cursors.map(cursor => cursor ?? undefined) ?? [undefined], status: undefined,
      treeRestoration: undefined, treeNotice: undefined, currentSession: undefined,
      catalogState: current.scope.provider !== scope.provider || current.scope.sourceId !== scope.sourceId
        ? 'loading' : current.catalogState }));
    attention(active(), persistSort, true);
  };
  const onSessionsScope: StudioSessionsDrawerProps['onScope'] = scope => {
    onTreeInteraction();
    setAwaitingTreeTicket(false);
    const changedSort = scope.sort !== latest.current.sessions.scope.sort;
    changeScope(scope, changedSort);
  };
  const beginBrowseAt = (kind: BrowseFlow['kind'], sourceId: string): void => {
    const state = latest.current.sessions;
    const scope: StudioSessionScope = { provider: 'all', sourceId, sort: state.scope.sort };
    updateSessions(current => ({ ...current, scope, parent: undefined, cursors: [undefined], busy: true, status: undefined }));
    revision.current++;
    for (const lane of SESSION_REQUEST_KINDS) cancel(lane);
    attentionState.current = { active: true, scope, identity: summaryKey };
    const requestId = sendSessions({ version: 1, revision: revision.current, scope, type: 'attention', active: true });
    browseFlow.current = { kind, phase: 'attention', sourceId, revision: revision.current, requestId };
  };
  const sendBrowseAction = (phase: 'enable' | 'refresh', flow: BrowseFlow): void => {
    updateSessions(current => ({ ...current, busy: true, status: undefined }));
    const requestId = sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: phase });
    browseFlow.current = { ...flow, phase, revision: revision.current, requestId };
  };
  const failBrowse = (phase: SessionBrowseFailurePhase, reason?: StudioSessionsFailureReason, sourceAuthorized = browseFlow.current?.sourceId !== undefined): void => {
    browseFlow.current = undefined;
    updateSessions(current => ({ ...current, busy: false,
      sources: phase === 'refresh' && current.scope.sourceId !== undefined
        ? current.sources.map(source => source.sourceId === current.scope.sourceId ? { ...source, status: 'error' as const } : source)
        : current.sources,
      status: sessionBrowseFailureMessage(phase, reason, sourceAuthorized) }));
  };
  const advanceBrowse = (flow: BrowseFlow, reply: SessionsBrowseDone, confirmsGrant: boolean): void => {
    const step = resolveSessionsBrowseStep(flow.phase, reply, {
      kind: flow.kind,
      // Attention already admitted enable and refresh. Their replies are retired by the panel lifecycle.
      active: flow.phase === 'enable' || flow.phase === 'refresh' || active(),
      enabled: latest.current.sessions.enabled,
    });
    switch (step.type) {
      case 'failed': {
        if (confirmsGrant) {
          const authorized = reply.outcome === 'accepted';
          failBrowse(authorized ? 'attention' : 'authorization', step.reason, authorized);
        } else failBrowse(step.phase, step.reason);
        return;
      }
      case 'select-source':
        beginBrowseAt('connect', step.sourceId);
        return;
      case 'request':
        if (flow.phase === 'enable') updateSessions(current => ({ ...current, enabled: true }));
        sendBrowseAction(step.requestType, flow);
        return;
      case 'list':
        browseFlow.current = undefined;
        listSessions(undefined);
    }
  };
  const materialList = (cursor = latest.current.materials.cursors.at(-1)): void => {
    cancel('materials-list');
    setMaterials(current => ({ ...current, busy: true }));
    const pending = client.send('MATERIAL_LIST', { materialProtocolVersion: 1, type: 'list', limit: 50, ...(cursor === undefined ? {} : { cursor }) });
    owned.current.set(pending.id, { owner: 'materials', lane: pending.kind, action: 'list' });
  };
  const materialAction = (action: 'open' | 'save-as', material: MaterialView): void => {
    if (client.hasPending('materials-action')) return;
    if (action === 'save-as' && !canAttemptMaterialSave(projectUnknownMaterialSave(material, unknownSaves.current))) return;
    setMaterials(current => ({ ...current, busy: true, status: undefined }));
    const selected = { materialId: material.materialId, expectedRevision: material.revision };
    const pending = action === 'open' ? client.send('MATERIAL_OPEN', { materialProtocolVersion: 1, type: 'open', selected })
      : client.send('MATERIAL_SAVE_AS', { materialProtocolVersion: 1, type: 'save-as', selected });
    owned.current.set(pending.id, { owner: 'materials', lane: pending.kind, action, selected });
  };
  const inspectOperation = (operationId: string): void => {
    if (client.hasPending('materials-action')) return;
    setMaterials(current => ({ ...current, busy: true, status: undefined }));
    const pending = client.send('MATERIAL_INSPECT', { materialProtocolVersion: 1, type: 'inspect', operationId });
    owned.current.set(pending.id, { owner: 'materials', lane: pending.kind, action: 'inspect' });
  };
  const intake = (payload: SourceDropMessage): void => {
    if (intakeDisposed.current || client.hasPending('studio')) return;
    setIntakeStatus(createIntakeStatusReply('busy', 'Working…'));
    const pending = client.send('STUDIO_INTAKE', payload);
    owned.current.set(pending.id, { owner: 'intake', lane: pending.kind, action: payload.type, intakeEpoch: intakeEpoch.current });
  };
  const sendSourceGrantAction = (action: Extract<StudioNavigatorAction, { type: 'source-grant-confirm' | 'source-grant-cancel' }>,
    grant = latest.current.sessions.pendingGrant): void => {
    const requestId = sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, ...action }, grant?.origin);
    const flow = browseFlow.current;
    if (flow?.phase === 'connect' && flow.revision === revision.current && grant?.origin === 'connect'
      && grant.operationId === action.operationId && grant.grant.grantId === action.grantId) {
      browseFlow.current = { ...flow, requestId };
    }
  };
  const sessionAction: StudioSessionsDrawerProps['onAction'] = (action, position) => {
    if (client.hasPending('sessions-action')) {
      const actions = [...owned.current.values()].filter(request => request.lane === 'sessions-action');
      if (action.type !== 'open' || actions.some(request => request.action !== 'load-more' && request.action !== 'open')) return;
      cancel('sessions-action');
      if (actions.some(request => request.action === 'load-more') && !client.hasPending('sessions')) {
        updateSessions(current => ({ ...current, busy: false }));
      }
    }
    onTreeInteraction();
    if (action.type === 'add-source' && action.action === 'agent') {
      action = { type: 'connect', providerId: action.providerId, operationId: action.operationId };
    }
    if (action.type === 'open') {
      const current = latest.current.sessions;
      lastOpen.current = { selected: action.selected, interaction: treeInteraction.current };
      if (position !== undefined && shell !== undefined && !current.busy) {
        action = { ...action, presentation: { leftPaneWidth: shell.leftPaneWidth,
          tree: sessionTreePage(position, current.cursors, current.parent) } };
      }
      sendSessions({ version: 1, revision: revision.current, scope: current.scope, ...action });
      return;
    }
    if (action.type === 'connect') {
      updateSessions(current => ({ ...current, busy: true, status: undefined }));
      const requestId = sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'connect', providerId: action.providerId, operationId: action.operationId });
      browseFlow.current = { kind: 'connect', phase: 'connect', revision: revision.current, requestId };
      return;
    }
    if (action.type === 'source-grant-confirm' || action.type === 'source-grant-cancel') {
      updateSessions(current => ({ ...current, busy: true, status: undefined }));
      sendSourceGrantAction(action);
      return;
    }
    if (action.type === 'enable') {
      const sourceId = latest.current.sessions.scope.sourceId;
      if (sourceId === undefined || !latest.current.sessions.sources.some(source => source.sourceId === sourceId)) {
        updateSessions(current => ({ ...current, busy: false, status: 'Select an authorized source before enabling sessions.' }));
        return;
      }
      beginBrowseAt('enable', sourceId);
      return;
    }
    if (action.type === 'source-remove' || action.type === 'source-action' || action.type === 'session-action') {
      updateSessions(current => ({ ...current, busy: true, status: undefined }));
      sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, ...action }, latest.current.sessions.pendingGrant?.origin);
      return;
    }
    updateSessions(current => ({ ...current, busy: true, status: undefined }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, ...action }, latest.current.sessions.pendingGrant?.origin);
  };
  const collectionList = (collectionId?: string, cursor?: string, resourceReplayId?: string): void => {
    updateSessions(current => ({ ...current, collections: beginCollectionPage(current.collections, collectionId, cursor) }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'collections-list', ...(collectionId === undefined ? {} : { collectionId }), ...(cursor === undefined ? {} : { cursor }) }, undefined, false, resourceReplayId);
  };
  const collectionPickReference: NonNullable<StudioSessionsDrawerProps['onCollectionPickReference']> = choice => {
    updateSessions(current => ({ ...current, collections: { ...current.collections, busy: true, status: undefined } }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'collection-select-reference', ...choice });
  };
  const collectionDestinationsList = (cursor?: string): void => {
    updateSessions(current => ({ ...current, collectionDestinations: { ...current.collectionDestinations, busy: true, status: undefined,
      cursors: cursor === undefined ? [undefined] : current.collectionDestinations.cursors.includes(cursor)
        ? current.collectionDestinations.cursors.slice(0, current.collectionDestinations.cursors.indexOf(cursor) + 1)
        : [...current.collectionDestinations.cursors, cursor] } }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'collections-list', ...(cursor === undefined ? {} : { cursor }) }, undefined, true);
  };
  const collectionDestinationsPrevious = (): void => {
    const cursors = latest.current.sessions.collectionDestinations.cursors;
    if (cursors.length < 2) return;
    collectionDestinationsList(cursors.at(-2));
  };
  const collectionRetry = (): void => {
    updateSessions(current => ({ ...current, collections: { ...current.collections, busy: true, status: undefined } }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'collections-retry' });
  };
  const collectionMutation = (mutation: StudioCollectionMutation): void => {
    updateSessions(current => ({ ...current, collections: { ...current.collections, busy: true, status: undefined } }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'collection-mutate', mutation, metadataRevision: latest.current.sessions.collections.metadataRevision, operationId: operationId() });
  };
  const collectionOpen = (entry: StudioCollectionEntryRow): void => {
    const presentation = shell === undefined ? undefined : resourceReturn.locations.collectionPresentation(entry, shell.leftPaneWidth);
    updateSessions(current => ({ ...current, collections: { ...current.collections, busy: true, status: undefined } }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'collection-open', selected: { collectionId: entry.collectionId, entryId: entry.entryId }, ...(presentation ? { presentation } : {}) });
  };
  const previewsList = (resourceReplayId?: string): void => {
    updateSessions(current => ({ ...current, previewsBusy: true, previewsStatus: undefined }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'previews-list' }, undefined, false, resourceReplayId);
  };
  const previewOpen = (previewId: string, target: 'temporary' | 'saved-copy'): void => {
    const presentation = shell === undefined ? undefined : resourceReturn.locations.previewPresentation(previewId, shell.leftPaneWidth);
    updateSessions(current => ({ ...current, previewsBusy: true, previewsStatus: undefined }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'preview-open', previewId, target, ...(presentation ? { presentation } : {}) });
  };
  const previewSaveAs = (previewId: string): void => {
    const presentation = shell === undefined ? undefined : resourceReturn.locations.previewPresentation(previewId, shell.leftPaneWidth);
    updateSessions(current => ({ ...current, previewsBusy: true, previewsStatus: undefined }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'preview-save-as', previewId, ...(presentation ? { presentation } : {}) });
  };
  const previewAddAsSource = (previewId: string): void => {
    updateSessions(current => ({ ...current, previewsBusy: true, previewsStatus: undefined }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'preview-add-as-source', previewId, operationId: operationId() });
  };
  const previewFileInto = (previewId: string, collectionId: string, metadataRevision: string): void => {
    updateSessions(current => ({ ...current, previewsBusy: true, previewsStatus: undefined }));
    sendSessions({ version: 1, revision: revision.current, scope: latest.current.sessions.scope, type: 'preview-file-into', previewId, collectionId,
      metadataRevision, operationId: operationId() });
  };
  const isProjectionRead = (request: OwnedRequest): boolean => request.owner === 'sessions'
    && ['list', 'collections-list', 'previews-list'].includes(request.action);
  const refreshInvalidated = (): void => {
    const requests = [...owned.current.values()];
    if (refreshingProjections.current && !requests.some(isProjectionRead)) refreshingProjections.current = false;
    if (!dirty.current || !active() || refreshingProjections.current || browseFlow.current !== undefined
      || latest.current.sessions.pendingGrant !== undefined
      || requests.some(request => request.owner === 'sessions' && request.action !== 'attention' && !isProjectionRead(request))) return;
    if (catalogPageDirty.current && !catalogActive()) return;
    dirty.current = false;
    const catalogPage = catalogPageDirty.current;
    catalogPageDirty.current = false;
    refreshingProjections.current = true;
    if (catalogPage) {
      if (catalogActive()) {
        treeNavigation.current = undefined; setTreeWait(undefined);
        updateSessions(current => ({ ...current, parent: undefined, cursors: [undefined], nextCursor: undefined, treeRestoration: undefined }));
        listSessions(undefined, true);
      }
    } else if (workspaceRoute === undefined) { listSessions(); collectionList(); collectionDestinationsList(); previewsList(); }
    else {
      if (catalogActive()) listSessions();
      if (workspaceRoute === 'collections') { if (!resourceReturn.load('collections')) collectionList(latest.current.sessions.collections.selectedCollectionId, latest.current.sessions.collections.cursors.at(-1)); }
      else if (workspaceRoute === 'previews') { if (!resourceReturn.load('previews')) previewsList(); }
    }
  };
  const invalidateProjections = (): void => {
    catalogPageDirty.current = false;
    treePages.reset();
    loadedResources.current = { collections: false, previews: false };
    resourceReturn.invalidate();
    projectionEpoch.current++;
    dirty.current = true;
    updateSessions(current => ({ ...current, catalogState: 'loading', sources: [], rows: [], nextCursor: undefined, treeRestoration: undefined,
      ...(treeNavigation.current === undefined ? { parent: undefined, cursors: [undefined] } : {}),
      collections: { ...current.collections, selectedCollectionId: undefined, selectedCollection: undefined, catalogCursors: undefined, catalogNextCursor: undefined, collections: [], entries: [], metadataRevision: '0', cursors: [undefined], nextCursor: undefined, status: undefined },
      collectionDestinations: { ...current.collectionDestinations, collections: [], metadataRevision: '0', cursors: [undefined], nextCursor: undefined, status: undefined },
      previews: [], previewsStatus: undefined }));
    refreshInvalidated();
  };
  const loadResources = (): void => {
    if ([...owned.current.values()].some(request => request.owner === 'sessions' && !request.collectionDestination
      && request.projectionEpoch === projectionEpoch.current && request.action === (workspaceRoute === 'collections' ? 'collections-list' : workspaceRoute === 'previews' ? 'previews-list' : ''))) return;
    if (workspaceRoute === 'collections' && !resourceReturn.load('collections') && resourceReturn.current('collections') === undefined && !loadedResources.current.collections) collectionList(latest.current.sessions.collections.selectedCollectionId, latest.current.sessions.collections.cursors.at(-1));
    else if (workspaceRoute === 'previews' && !resourceReturn.load('previews') && resourceReturn.current('previews') === undefined && !loadedResources.current.previews) previewsList();
  };
  const callbacks = React.useRef({ attention, listSessions, materialList, loadResources, active });
  const attentionDrawer = React.useRef(activeDrawer);
  callbacks.current = { attention, listSessions, materialList, loadResources, active };
  React.useLayoutEffect(() => {
    const previous = intakeLifecycle.current;
    intakeLifecycle.current = { activeDrawer: resourceDrawer, summaryKey, client };
    if ((previous.activeDrawer === 'import' && resourceDrawer !== 'import')
      || previous.summaryKey !== summaryKey || previous.client !== client) {
      intakeEpoch.current++;
      cancel('studio');
      // Retire UI ownership; cancellation cannot undo an already committed Host effect.
      setIntakeStatus(current => current?.state === 'busy' ? undefined : current);
    }
  }, [resourceDrawer, summaryKey, client, cancel]);
  React.useEffect(() => {
    if (summaryKey === undefined) return;
    const reloadTree = activeDrawer === 'sessions' && attentionDrawer.current !== 'sessions';
    attentionDrawer.current = activeDrawer;
    const update = () => {
      if (workspaceRoute === undefined && activeDrawer === 'none') { callbacks.current.attention(false); return; }
      callbacks.current.attention(callbacks.current.active(), false, reloadTree);
      if (!callbacks.current.active()) return;
      callbacks.current.loadResources();
    };
    document.addEventListener('visibilitychange', update);
    update();
    return () => { document.removeEventListener('visibilitychange', update); };
  }, [activeDrawer, workspaceRoute, summaryKey]);
  React.useEffect(() => { if (summaryKey !== undefined && resourceDrawer === 'history') callbacks.current.materialList(); },
    [resourceDrawer, summaryKey]);
  React.useEffect(() => {
    const operationId = acknowledgements[0];
    if (operationId === undefined || client.hasPending('materials-ack')) return;
    const pending = client.send('MATERIAL_ACK', { materialProtocolVersion: 1, type: 'ack', operationId });
    owned.current.set(pending.id, { owner: 'materials', lane: pending.kind, action: 'ack', operationId });
  }, [acknowledgements, client]);
  React.useLayoutEffect(() => {
    intakeDisposed.current = false;
    return () => {
      intakeDisposed.current = true;
      intakeEpoch.current++;
      for (const lane of [...SESSION_REQUEST_KINDS, 'materials-list', 'materials-action', 'materials-ack', 'studio'] as const) client.cancel(lane);
      owned.current.clear();
    };
  }, [client]);

  const receive = (message: ExtensionMessage, confirmsSeed = false): boolean => {
    if (mcp.receive(message)) return true;
    if (shell?.disabled) return false;
    if (message.type === 'OPEN_EMBEDDED_SESSIONS') {
      if (message.payload.presentation?.section === 'document') {
        const { intentId, presentation } = message.payload;
        if (!intentId || intentId === shell?.consumedNavigationId || intentId === lastNavigationId.current
          || message.documentId !== summary?.documentId || message.generation !== summary.generation
          || message.epoch !== summary.epoch) return true;
        lastNavigationId.current = intentId;
        resourceReturn.pause();
        resourceReturn.locations.adopt(presentation.origin);
        if (!confirmsSeed) shell?.onNavigate(presentation);
        setPresentationAck(message);
        return true;
      }
      if (message.payload.presentation !== undefined) {
        if (message.payload.intentId !== undefined
          && (message.payload.intentId === shell?.consumedNavigationId || message.payload.intentId === lastNavigationId.current)) return true;
        const { intentId, presentation } = message.payload;
        setAwaitingTreeTicket(false);
        if (intentId !== undefined) lastNavigationId.current = intentId;
        const tree = presentation.tree;
        if (tree !== undefined && intentId !== undefined) {
          const origin = lastOpen.current;
          const movedSinceOpen = origin !== undefined && client.hasPending('sessions-action')
            && sameSessionRow(tree.selected, origin.selected) && origin.interaction !== treeInteraction.current;
          if (movedSinceOpen || (confirmsSeed && treeInteraction.current !== 0)) return true;
          changeScope(presentation.scope, false, { key: intentId, tree, interaction: treeInteraction.current });
        } else if (!confirmsSeed) changeScope(presentation.scope);
        if (confirmsSeed) return true;
        shell?.onNavigate(presentation);
        setNavigationRevision(value => value + 1);
      }
      setActiveDrawer('sessions');
      return true;
    }
    if (message.type === 'SESSIONS_CHANGED') {
      if (summary !== undefined && message.documentId === summary.documentId && message.generation === summary.generation
        && message.epoch === summary.epoch) {
        const reason = studioSessionsChangeReason(message.payload);
        if (reason === 'catalog-page' || reason === 'catalog-refresh' || reason === 'catalog-hint') {
          if ([...owned.current.values()].some(request => request.catalogPage)) {
            if (reason !== 'catalog-hint') catalogPageDirty.current = true;
            return true;
          }
          if (reason !== 'catalog-hint') {
            catalogPageDirty.current = true;
            const affected = [...owned.current.values()].flatMap(request => request.pageSourceId === undefined ? [] : [request.pageSourceId]);
            updateSessions(current => ({ ...current, sources: current.sources.map(source => affected.length === 0 || affected.includes(source.sourceId)
              ? { ...source, status: 'loading' as const } : source) }));
          }
          dirty.current = true;
          refreshInvalidated();
        } else {
          attachedReaderSelection?.invalidate();
          invalidateProjections();
        }
      }
      return true;
    }
    if (message.type === 'MATERIAL_CONTEXT') { setMaterialContext(message.payload.material); return true; }
    const request = owned.current.get(message.requestId);
    if (request === undefined) return false;
    owned.current.delete(message.requestId);
    if (request.owner === 'intake' && request.intakeEpoch !== intakeEpoch.current) return true;
    if (request.action === 'ack') setAcknowledgements(current => current.filter(operationId => operationId !== request.operationId));
    if (request.owner === 'sessions' && request.revision !== revision.current) return true;
    try {
    if (request.projectionEpoch !== projectionEpoch.current && isProjectionRead(request)) return true;
    if (request.catalogPage) {
      if (message.type === 'SESSIONS_RESULT' && message.payload.type === 'page') catalogPageDirty.current = false;
      else if (catalogPageDirty.current) dirty.current = true;
    }
    if (message.type === 'ERROR') {
      if (request.owner === 'sessions') {
        if (request.action === 'open') {
          lastOpen.current = undefined;
          updateSessions(current => ({ ...current, status: message.payload.message }));
          return true;
        }
        if (request.treePage !== undefined) { treePages.finish(request.treePage, undefined, message.payload.message); return true; }
        if (request.action === 'list') treePages.rootEnd();
        if (resourceReturn.fail(request.action === 'collections-list' ? 'collections' : 'previews', request.resourceReplayId,
          'The saved resource position is unavailable. Reload this page to browse current resources.')) return true;
        if (refuseTreePage(request)) return true;
        if (request.origin === 'studio-intake') setIntakeStatus(createIntakeStatusReply('error', message.payload.message));
        const flow = browseFlow.current;
        if (flow?.requestId === message.requestId) {
          if (request.action === 'source-grant-cancel') {
            browseFlow.current = undefined;
            updateSessions(current => ({ ...current, busy: false, status: message.payload.message }));
          } else failBrowse(request.action === 'source-grant-confirm' ? 'authorization' : flow.phase);
        }
        else if (flow !== undefined && request.action === 'attention') return true;
        else if (request.collectionDestination) updateSessions(current => ({ ...current, collectionDestinations: { ...current.collectionDestinations, busy: false, status: message.payload.message } }));
        else if (request.action === 'collections-list' || request.action === 'collections-retry' || request.action === 'collection-mutate' || request.action === 'collection-select-reference') {
          updateSessions(current => ({ ...current, collections: { ...current.collections, busy: false, status: message.payload.message } }));
        } else if (request.action.startsWith('preview-') || request.action === 'previews-list') updateSessions(current => ({ ...current, previewsBusy: false, previewsStatus: message.payload.message }));
        else updateSessions(current => ({ ...current, busy: false, status: message.payload.message,
          catalogState: request.action === 'list' && current.catalogState === 'loading' ? 'unavailable' : current.catalogState }));
      }
      else if (request.owner === 'materials') setMaterials(current => ({ ...current, busy: false, status: message.payload.message }));
      else setIntakeStatus(createIntakeStatusReply('error', message.payload.message));
      return true;
    }
    if (message.type === 'STUDIO_INTAKE_RESULT') {
      setIntakeStatus(message.payload);
      if (message.payload.sourceGrant !== undefined && message.payload.sourceGrantOperationId !== undefined) {
        browseFlow.current = undefined;
        updateSessions(current => ({ ...current, pendingGrant: { grant: message.payload.sourceGrant!,
          operationId: message.payload.sourceGrantOperationId!, origin: 'studio-intake' }, busy: false, status: undefined }));
        setActiveDrawer('sessions');
      }
      if (message.payload.operationId !== undefined) {
        setAcknowledgements(current => [...new Set([...current, message.payload.operationId!])]);
      }
      return true;
    }
    if (message.type === 'SESSIONS_RESULT') {
      const reply = message.payload;
      if (reply.revision !== revision.current) return true;
      if (reply.type === 'inline-preview-created') return true;
      if (reply.type === 'source-grant') {
        const flow = browseFlow.current;
        if (flow?.phase === 'connect' && flow.requestId !== message.requestId
          && latest.current.sessions.pendingGrant?.origin === 'connect') {
          browseFlow.current = undefined;
        }
        updateSessions(current => ({ ...current, pendingGrant: { grant: reply.grant, operationId: request.operationId ?? '', origin: request.action }, busy: false,
          status: undefined, previewsBusy: false, previewsStatus: undefined }));
        if (workspaceRoute !== undefined && !catalogActive()) setActiveDrawer('sessions');
        return true;
      }
      if (request.action === 'source-grant-cancel') {
        if (browseFlow.current?.requestId === message.requestId) browseFlow.current = undefined;
        updateSessions(current => ({ ...current, pendingGrant: undefined, busy: false,
          status: reply.type === 'done' && (reply.outcome === 'cancelled' || reply.outcome === 'accepted') ? 'Source authorization cancelled.' : reply.type === 'done' ? `Source authorization: ${reply.outcome}.` : 'Source authorization cancel failed.',
          previewsBusy: false, previewsStatus: request.origin === 'preview-add-as-source' ? 'Source intake cancelled.' : current.previewsStatus }));
        if (request.origin === 'studio-intake') setIntakeStatus(createIntakeStatusReply('idle', 'Source intake cancelled.'));
        return true;
      }
      if (request.action === 'source-grant-confirm' && reply.type === 'done') {
        updateSessions(current => ({ ...current, pendingGrant: undefined, busy: false,
          status: reply.outcome === 'accepted' ? undefined : sessionBrowseFailureMessage('authorization', reply.reason),
          previewsStatus: request.origin === 'preview-add-as-source' && reply.outcome !== 'accepted' ? sessionBrowseFailureMessage('authorization', reply.reason) : current.previewsStatus }));
        if (request.origin === 'studio-intake') {
          if (reply.outcome === 'accepted' && reply.resumeIntakeId !== undefined) {
            intake({ intakeProtocolVersion: 1, type: 'resume-intake', intakeId: reply.resumeIntakeId });
          } else setIntakeStatus(createIntakeStatusReply('error', `Source intake authorization: ${reply.outcome}. Use Choose files to retry.`));
          return true;
        }
        const flow = browseFlow.current;
        if (flow?.phase === 'connect' && flow.requestId === message.requestId) {
          advanceBrowse(flow, reply, true);
        } else if (reply.outcome === 'accepted') {
          listSessions();
          if (request.origin === 'preview-add-as-source') previewsList();
        }
        return true;
      }
      const flow = browseFlow.current;
      if (flow?.requestId === message.requestId && reply.type === 'done') {
        if (flow.phase === 'connect') updateSessions(current => ({ ...current, pendingGrant: undefined }));
        advanceBrowse(flow, reply, false);
        return true;
      }
      if (reply.type === 'page') {
        if (request.treePage !== undefined) {
          if (!treePages.finish(request.treePage, reply)) return true;
          updateSessions(current => ({ ...current, sources: reconcileSessionTreeSources(current.sources, reply.sources),
            rows: reply.enabled ? authorizedSessionTreeRows(current.rows, reply.sources) : [], enabled: reply.enabled }));
          return true;
        }
        const navigation = treeNavigation.current;
        const restores = navigation !== undefined && request.treeNavigationId === navigation.key;
        const matches = restores && reply.enabled && (reply.sort === undefined || reply.sort === latest.current.sessions.scope.sort)
          && reply.sources.some(source => source.sourceId === navigation.tree.selected.sourceId && source.generation === navigation.tree.selected.generation)
          && reply.rows.some(row => sameSessionRow(row, navigation.tree.selected));
        if (restores) { treeNavigation.current = undefined; setTreeWait(undefined); }
        updateSessions(current => ({ ...current, catalogState: 'known', scope: reply.sort === undefined ? current.scope : { ...current.scope, sort: reply.sort }, enabled: reply.enabled, rows: reply.rows, sources: reply.sources,
          nextCursor: reply.nextCursor, busy: [...owned.current.values()].some(pending => pending.lane === 'sessions-action'
            && pending.revision === revision.current && pending.action !== 'open'),
          currentSession: matches && attachedReaderSelection === undefined ? navigation.tree.selected : current.currentSession,
          treeRestoration: matches && navigation.interaction === treeInteraction.current ? { key: navigation.key, tree: navigation.tree } : undefined,
          treeNotice: restores && !matches ? 'The opened session is no longer on this Sessions page.' : current.treeNotice,
          status: current.scope.sourceId !== undefined && !reply.sources.some(source => source.sourceId === current.scope.sourceId)
            ? 'The selected source is no longer available. Reconnect or choose an authorized source.' : request.catalogPage ? current.status : undefined }));
        treePages.rootPage(latest.current.sessions);
      } else if (reply.type === 'collections') {
        if (request.collectionDestination) {
          updateSessions(current => ({ ...current, collectionDestinations: { ...current.collectionDestinations,
            collections: reply.collections, metadataRevision: reply.metadataRevision, nextCursor: reply.nextCursor, busy: false, status: undefined } }));
          return true;
        }
        if (request.resourceReplayId !== undefined && resourceReturn.current('collections') !== request.resourceReplayId) return true;
        loadedResources.current.collections = true;
        updateSessions(current => ({ ...current, collections: acceptCollectionPage(current.collections, reply, request.collectionId, request.cursor) }));
        const result = resourceReturn.receive(reply, request.resourceReplayId);
        if (result === 'next') updateSessions(current => ({ ...current, collections: { ...current.collections, busy: true } }));
      } else if (reply.type === 'previews') {
        if (request.resourceReplayId !== undefined && resourceReturn.current('previews') !== request.resourceReplayId) return true;
        loadedResources.current.previews = true;
        updateSessions(current => ({ ...current, previews: reply.previews, previewsBusy: false, previewsStatus: undefined }));
        resourceReturn.receive(reply, request.resourceReplayId);
      } else if (request.action !== 'attention') {
        if (request.treePage !== undefined) { treePages.finish(request.treePage, undefined, `Branch: ${reply.outcome}.`); return true; }
        if (request.action === 'list') treePages.rootEnd();
        if (resourceReturn.fail(request.action === 'collections-list' ? 'collections' : 'previews', request.resourceReplayId,
          'The saved resource page has expired. Reload this page to continue.')) return true;
        if (refuseTreePage(request)) return true;
        if (request.action === 'open') {
          const opened = lastOpen.current;
          lastOpen.current = undefined;
          if (opened !== undefined && reply.outcome === 'shown' && opened.interaction === treeInteraction.current) {
            updateSessions(current => ({ ...current, status: undefined,
              currentSession: attachedReaderSelection === undefined ? opened.selected : current.currentSession }));
          } else if (reply.outcome !== 'shown') {
            updateSessions(current => ({ ...current, status: `Session action: ${reply.outcome}.` }));
          }
          return true;
        }
        if (request.collectionDestination) {
          updateSessions(current => ({ ...current, collectionDestinations: { ...current.collectionDestinations, busy: false, status: `Collections: ${reply.outcome}.` } }));
          return true;
        }
        if (request.action === 'refresh' && reply.outcome === 'failed') failBrowse('refresh');
        else if (request.action === 'collection-mutate' || request.action === 'collection-select-reference' || request.action === 'collections-retry') {
          updateSessions(current => ({ ...current, collections: { ...current.collections, busy: false, status: reply.outcome === 'accepted' ? undefined : `Collection action: ${reply.outcome}.` } }));
          if (reply.outcome === 'accepted') collectionList(latest.current.sessions.collections.selectedCollectionId);
        } else if (request.action.startsWith('preview-') || request.action === 'previews-list') {
          updateSessions(current => ({ ...current, previewsBusy: false,
            previewsStatus: reply.outcome === 'accepted' || reply.outcome === 'shown' ? undefined : `Preview action: ${reply.outcome}.` }));
          if ((request.action === 'preview-open' || request.action === 'preview-save-as' || request.action === 'preview-file-into') && reply.outcome === 'accepted') previewsList();
          if (request.action === 'preview-file-into' && reply.outcome === 'accepted') collectionList();
        } else if (request.action === 'collection-open' || request.action === 'collections-list') updateSessions(current => ({ ...current, collections: { ...current.collections, busy: false, status: reply.outcome === 'accepted' || reply.outcome === 'shown' ? undefined : `Collection: ${reply.outcome}.` } }));
        else updateSessions(current => ({ ...current, busy: false, status: reply.outcome === 'accepted' || reply.outcome === 'shown' ? undefined : `Session action: ${reply.outcome}.`,
          catalogState: request.action === 'list' && current.catalogState === 'loading' ? 'unavailable' : current.catalogState }));
        if (request.navigatorAction === 'file-into' && reply.outcome === 'shown') collectionList(latest.current.sessions.collections.selectedCollectionId);
        if (reply.outcome === 'accepted' && request.action !== 'load-more' && request.action !== 'collection-mutate' && request.action !== 'collection-select-reference' && request.action !== 'collection-open' && request.action !== 'collections-retry' && request.action !== 'set-sort' && !request.action.startsWith('preview-') && request.action !== 'source-grant-confirm' && request.action !== 'source-grant-cancel') listSessions();
      }
      return true;
    }
    if (message.type === 'MATERIAL_RESULT') {
      const reply = message.payload;
      if (reply.type === 'page') {
        setMaterials(current => ({ ...current, items: reply.page.items, nextCursor: reply.page.nextCursor, busy: false }));
        if (reply.currentMaterial !== undefined) setMaterialContext(reply.currentMaterial);
      } else if (reply.type === 'operation') {
        unknownSaves.current = reconcileUnknownMaterialSave(unknownSaves.current, request.action === 'save-as' ? request.selected : undefined, reply);
        setMaterials(current => ({ ...current, busy: false, status: reply.state === 'verified' ? 'Exact copy verified. The current source remains open.'
          : reply.state === 'retained' ? 'Material retained. Its original source remains available.'
            : reply.state === 'unknown' ? 'Operation status is still unknown. Check again or wait for recovery.'
              : `Save As: ${reply.state}${reply.code ? ` (${reply.code})` : ''}.` }));
        if (['verified', 'retained', 'failed', 'cancelled'].includes(reply.state)) setAcknowledgements(current => [...current, reply.operationId]);
        if (request.action === 'inspect' || reply.state === 'verified' || reply.state === 'retained') materialList();
      } else if (reply.type === 'error') setMaterials(current => ({ ...current, busy: false, status: `Material action: ${reply.code}.` }));
      else if (reply.type === 'opened') setMaterials(current => ({ ...current, busy: false, status: 'Material opened.' }));
      else if (reply.type === 'acknowledged') materialList();
      return true;
    }
    return false;
    } finally {
      refreshInvalidated();
    }
  };
  const sessionsUi: StudioSessionsDrawerProps = {
    currentCollectionEntryId: resourceReturn.locations.selected.collections?.entryId,
    currentPreviewId: resourceReturn.locations.selected.previews?.previewId,
    treeVisible: activeDrawer === 'sessions' && catalogActive(),
    navigationRevision, currentSession: attachedReaderSelection === undefined ? sessions.currentSession : attachedReaderSelection.current,
    treeRestoration: sessions.treeRestoration,
    treeRestoring: awaitingTreeTicket || (treeNavigation.current !== undefined && treeNavigation.current.interaction === treeInteraction.current),
    onTreeInteraction, scope: sessions.scope, enabled: sessions.enabled, catalogState: sessions.catalogState, sources: sessions.sources, rows: sessions.rows,
    branchPages: treePages.pages, onBranch: treePages.request, onBranchCollapse: treePages.collapse,
    collections: sessions.collections, collectionDestinations: sessions.collectionDestinations, onCollectionDestinationsList: collectionDestinationsList,
    onCollectionDestinationsPrevious: collectionDestinationsPrevious, previews: sessions.previews, previewsBusy: sessions.previewsBusy, previewsStatus: sessions.previewsStatus,
    sourceGrant: sessions.pendingGrant?.grant, sourceGrantOperationId: sessions.pendingGrant?.operationId,
    busy: sessions.busy || treePages.rebuilding, status: sessions.treeNotice ?? sessions.status ?? treePages.notice, hasNext: sessions.nextCursor !== undefined, hasPrevious: sessions.cursors.length > 1,
    nested: sessions.parent !== undefined, onScope: onSessionsScope, onAction: sessionAction,
    onCollectionList: (collectionId, cursor) => { resourceReturn.retire('collections', collectionId === undefined || collectionId !== sessions.collections.selectedCollectionId);
      collectionList(collectionId, collectionId === undefined && cursor === undefined && sessions.collections.selectedCollectionId !== undefined
        ? sessions.collections.catalogCursors?.at(-1) : cursor); }, onCollectionRetry: () => { resourceReturn.retire('collections', false); collectionRetry(); },
    onCollectionPrevious: () => { resourceReturn.retire('collections', false); const cursors = sessions.collections.cursors.slice(0, -1); updateSessions(current => ({ ...current, collections: { ...current.collections, cursors } })); collectionList(sessions.collections.selectedCollectionId, cursors.at(-1)); },
    onCollectionPickReference: collectionPickReference, onCollectionMutation: collectionMutation, onCollectionOpen: collectionOpen,
    onSourceGrantDismiss: () => {
      const grant = latest.current.sessions.pendingGrant;
      if (!grant) return;
      updateSessions(current => ({ ...current, busy: true, pendingGrant: undefined, previewsStatus: current.previewsStatus ?? 'Cancelling source intake…' }));
      sendSourceGrantAction({ type: 'source-grant-cancel', grantId: grant.grant.grantId, operationId: grant.operationId }, grant);
    },
    onPreviewList: () => { resourceReturn.retire('previews'); previewsList(); }, onPreviewOpen: previewOpen, onPreviewSaveAs: previewSaveAs, onPreviewAddAsSource: previewAddAsSource, onPreviewFileInto: previewFileInto,
    onNext: () => pageSessions(current => ({ ...current, cursors: [...current.cursors, current.nextCursor] })),
    onPrevious: () => pageSessions(current => ({ ...current, cursors: current.cursors.slice(0, -1) })),
    onChildren: row => { onTreeInteraction(); treePages.request({ ...row, sort: sessions.scope.sort }); },
    onRoot: () => pageSessions(current => ({ ...current, parent: undefined, cursors: [undefined] })),
  };
  const port: StudioUiPort = {
    sessions: sessionsUi,
    pages: { collections: <StudioCollectionsPage sessions={sessionsUi} />, previews: <StudioPreviewsPage sessions={sessionsUi} /> },
    contexts: { collections: <StudioCollectionsContext sessions={sessionsUi} />, previews: <StudioPreviewsContext sessions={sessionsUi} />, mcp: <StudioMcpContext ui={mcp.ui} /> },
    mcpDiagnostics: <StudioMcpDiagnostics ui={mcp.ui} />,
    drawers: {
      sessions: <StudioSessionsDrawer {...sessionsUi} hideResourceNavigation={workspaceRoute !== undefined} />,
      history: <StudioMaterialHistory items={materials.items.map(material => projectUnknownMaterialSave(material, unknownSaves.current))} busy={materials.busy} status={materials.status} onRefresh={() => materialList()}
        onOpen={material => materialAction('open', material)} onSaveAs={material => materialAction('save-as', material)} onInspect={inspectOperation}
        hasPrevious={materials.cursors.length > 1}
        onPrevious={() => { const cursors = materials.cursors.slice(0, -1); latest.current.materials = { ...materials, cursors }; setMaterials(latest.current.materials); materialList(); }}
        onNext={materials.nextCursor === undefined ? undefined : () => { const cursors = [...materials.cursors, materials.nextCursor]; latest.current.materials = { ...materials, cursors }; setMaterials(latest.current.materials); materialList(); }} />,
    },
    ...(intakeStatus === undefined ? {} : { intakeStatus }), ...(materialContext === undefined ? {} : { materialContext: projectUnknownMaterialSave(materialContext, unknownSaves.current) }),
    materialSaving: materials.busy, onSaveMaterialCopy: material => materialAction('save-as', material),
    onChooseFiles: () => intake({ intakeProtocolVersion: 1, type: 'pick-files' }), onChooseFolder: () => intake({ intakeProtocolVersion: 1, type: 'pick-folder' }),
    onPasteJsonl: text => intake({ intakeProtocolVersion: 1, type: 'import-jsonl', text }),
    onDropIntake: Object.assign(intake, { captureIntake: () => {
      const epoch = intakeEpoch.current;
      return () => !intakeDisposed.current && intakeEpoch.current === epoch;
    } }),
    onConnect: () => { const pending = client.send('STUDIO_CONNECT', {}); owned.current.set(pending.id, { owner: 'intake', lane: pending.kind, action: 'connect', intakeEpoch: intakeEpoch.current }); },
  };
  return { port, receive };
}
