import React from 'react';
import { SessionsWorkbenchLayout } from './features/app-shell/SessionsWorkbenchLayout';
import { useStudioInspector } from './features/app-shell/use-studio-inspector';
import { useStudioReaderTools } from './features/app-shell/use-studio-reader-tools';
import { studioSessionsChangeReason } from '@shared/contracts/studio-sessions';
import { createRoot } from 'react-dom/client';
import { Clock3 } from 'lucide-react';
import type { StudioCollectionEntryRow, StudioCollectionMutation, StudioPreviewRow, StudioSessionProvider, StudioSessionRow, StudioSessionScope, StudioSessionSelection, StudioSessionSource, StudioSessionsReply, StudioSessionsRequest, StudioSourceGrantRow } from '@shared/contracts/studio-sessions';
import {
  createSessionsWorkbenchCancelMessage,
  createSessionsWorkbenchRequestMessage,
  isSessionsWorkbenchChangedMessage,
  isSessionsWorkbenchReplyMessage,
  isSessionsWorkbenchStateMessage,
} from '@shared/contracts/sessions-workbench';
import { StudioSessionsDrawer, type StudioCollectionDestinationsState, type StudioCollectionsState, type StudioSessionsDrawerProps } from './features/app-shell/StudioSessionsDrawer';
import { preferredLeftPaneWidth } from './features/app-shell/left-pane-width';
import { StudioCollectionsPage, StudioPreviewsPage } from './features/app-shell/StudioResourcePages';
import { STANDALONE_DEFAULT_WORKSPACES, STANDALONE_WORKSPACE_ROUTES, isStudioWorkspaceTabPresentation, persistStudioWorkspaceTabs, type StudioWorkspaceRoute,
  type StudioWorkspaceTabPresentation } from './features/app-shell/studio-workspace-state';
import { useWorkspaceTabs } from './features/app-shell/use-workspace-tabs';
import { sessionTreePage } from './features/app-shell/session-tree-viewport';
import type { StudioResourceLocations } from './features/app-shell/studio-resource-return';
import { acceptCollectionPage, beginCollectionPage } from './features/app-shell/studio-collection-pages';
import { useStudioResourceReturn } from './features/app-shell/use-studio-resource-return';
import { useSessionTreePages, type SessionTreePageRequest } from './features/app-shell/use-session-tree-pages';
import { authorizedSessionTreeRows, reconcileSessionTreeSources, sessionTreeParent, sessionTreeRows } from './features/app-shell/session-tree-pages';
import './styles.css';
import './sessions-workbench.css';
import { StudioReader } from './features/studio-reader/StudioReader';
import { isStudioReaderEnvelope, sameStudioReaderAddress, type StudioReaderAttached, type StudioReaderShown } from '@shared/contracts/studio-reader';
import { nativeAppRuntime } from './runtime/app-runtime';
import { isStudioSessionsNavigationPresentation, type StudioSessionsFailureReason } from '@shared/contracts/studio-sessions';
import { sessionBrowseFailureMessage, type SessionBrowseFailurePhase } from './features/app-shell/session-browse-status';
import { isExtensionMessage } from '@shared/contracts/extension-message';
import { StudioImportPanel } from './features/app-shell/StudioImportPanel';
import { useStudioImport, type StudioImportRecovery } from './features/app-shell/use-studio-import';
import { sessionProviders } from './features/app-shell/session-providers';

const standaloneTabConfig = { available: STANDALONE_WORKSPACE_ROUTES, defaults: STANDALONE_DEFAULT_WORKSPACES, initial: 'sessions' as const };

interface PendingRequest {
  readonly type: StudioSessionsRequest['type'];
  readonly revision: number;
  readonly scope: StudioSessionScope;
  readonly flowId?: number;
  readonly collectionId?: string;
  readonly cursor?: string;
  readonly navigatorAction?: string;
  readonly selected?: StudioSessionSelection;
  readonly operationId?: string;
  readonly collectionDestination?: boolean;
  readonly projectionEpoch: number;
  readonly resourceReplayId?: string;
  readonly treePage?: SessionTreePageRequest;
  readonly rootToken?: number;
  readonly catalogPage?: boolean;
  readonly pageSourceId?: string;
  readonly importOperationId?: string;
  readonly importRecovery?: StudioImportRecovery;
}

type SessionsBrowsePhase = 'connect' | 'attention' | 'enable' | 'refresh';
type SessionsBrowseKind = 'connect' | 'enable';

export interface SessionsBrowseFlow {
  readonly id: number;
  readonly kind: SessionsBrowseKind;
  readonly phase: SessionsBrowsePhase;
  readonly generation: string;
  readonly revision: number;
  readonly scope: StudioSessionScope;
  readonly authorizationPending: boolean;
  readonly providerId: StudioSessionProvider;
  readonly operationId: string;
}

export interface SessionsBrowseCurrent {
  readonly generation: string;
  readonly revision: number;
  readonly scope: StudioSessionScope;
  readonly enabled: boolean;
  readonly active: boolean;
}

type SessionsBrowseDone = Extract<StudioSessionsReply, { readonly type: 'done' }>;

type SessionsBrowseTransition =
  | { readonly type: 'ignore' }
  | { readonly type: 'retire' }
  | { readonly type: 'failed'; readonly phase: SessionsBrowsePhase; readonly reason?: StudioSessionsFailureReason }
  | { readonly type: 'attention'; readonly flow: SessionsBrowseFlow; readonly scope: StudioSessionScope }
  | { readonly type: 'request'; readonly flow: SessionsBrowseFlow; readonly requestType: 'connect' | 'enable' | 'refresh' }
  | { readonly type: 'list'; readonly scope: StudioSessionScope; readonly revision: number };

export interface SessionsBrowseCoordinatorPort {
  current(): SessionsBrowseCurrent;
  send(requestType: SessionsBrowsePhase, flow: SessionsBrowseFlow): void;
  selectScope(scope: StudioSessionScope, revision: number): void;
  list(scope: StudioSessionScope, revision: number): void;
  fail(flow: SessionsBrowseFlow, phase: SessionBrowseFailurePhase, reason?: StudioSessionsFailureReason): void;
}

function createRequestContextPrefix(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    return Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export class SessionsWorkbenchRequestIdSequence {
  private sequence = 0;
  private readonly prefix: string;

  constructor(prefix = createRequestContextPrefix()) {
    this.prefix = prefix;
  }

  next(): string {
    return `sessions-${this.prefix}-${++this.sequence}`;
  }
}

function sameScope(left: StudioSessionScope, right: StudioSessionScope): boolean {
  return left.provider === right.provider && left.sourceId === right.sourceId && left.sort === right.sort;
}

export function createSessionsBrowseFlow(id: number, kind: SessionsBrowseKind, generation: string,
  revision: number, scope: StudioSessionScope, providerId: StudioSessionProvider = 'codex', operationId = createOperationId()): SessionsBrowseFlow {
  return { id, kind, phase: 'attention', generation, revision, scope, authorizationPending: kind === 'connect', providerId, operationId };
}

function createOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
}

export function createSessionsBrowseRequest(requestType: SessionsBrowsePhase, flow: SessionsBrowseFlow): StudioSessionsRequest {
  const identity = { version: 1 as const, revision: flow.revision, scope: flow.scope };
  if (requestType === 'attention') return { ...identity, type: 'attention', active: true };
  if (requestType === 'connect') return { ...identity, type: 'connect', providerId: flow.providerId, operationId: flow.operationId };
  return { ...identity, type: requestType };
}

export function resolveSessionsBrowseFlowReply(flow: SessionsBrowseFlow, requestType: SessionsBrowsePhase,
  reply: SessionsBrowseDone, current: SessionsBrowseCurrent): SessionsBrowseTransition {
  if (flow.generation !== current.generation || flow.revision !== current.revision || !sameScope(flow.scope, current.scope)) {
    return { type: 'retire' };
  }
  if (requestType !== flow.phase || reply.revision !== flow.revision) return { type: 'ignore' };
  if (!current.active || reply.outcome !== 'accepted') return { type: 'failed', phase: flow.phase, ...(reply.reason === undefined ? {} : { reason: reply.reason }) };

  if (flow.phase === 'connect') {
    if (reply.selectedSourceId === undefined) return { type: 'failed', phase: 'connect' };
    const scope: StudioSessionScope = { provider: 'all', sourceId: reply.selectedSourceId, sort: flow.scope.sort };
    return { type: 'attention', scope, flow: { ...flow, phase: 'attention', revision: flow.revision + 1, scope, authorizationPending: false } };
  }
  if (flow.phase === 'attention') {
    if (flow.authorizationPending) return { type: 'request', requestType: 'connect', flow: { ...flow, phase: 'connect' } };
    const next = flow.kind === 'enable' || !current.enabled ? 'enable' : 'refresh';
    return { type: 'request', requestType: next, flow: { ...flow, phase: next } };
  }
  if (flow.phase === 'enable') {
    return { type: 'request', requestType: 'refresh', flow: { ...flow, phase: 'refresh' } };
  }
  return { type: 'list', scope: flow.scope, revision: flow.revision };
}

export class SessionsBrowseCoordinator {
  private flow: SessionsBrowseFlow | undefined;
  private readonly port: SessionsBrowseCoordinatorPort;

  constructor(port: SessionsBrowseCoordinatorPort) {
    this.port = port;
  }

  get currentFlow(): SessionsBrowseFlow | undefined { return this.flow; }

  begin(flow: SessionsBrowseFlow): void {
    this.flow = flow;
    this.port.send(flow.phase, flow);
  }

  retire(): void {
    this.flow = undefined;
  }

  receive(flowId: number, requestType: SessionsBrowsePhase, reply: SessionsBrowseDone, failurePhase?: SessionBrowseFailurePhase): void {
    const flow = this.flow;
    if (flow === undefined || flow.id !== flowId) return;
    const transition = resolveSessionsBrowseFlowReply(flow, requestType, reply, this.port.current());
    if (transition.type === 'ignore') return;
    if (transition.type === 'retire') {
      this.flow = undefined;
      return;
    }
    if (transition.type === 'failed') {
      this.flow = undefined;
      if (transition.reason === undefined) this.port.fail(flow, failurePhase ?? transition.phase);
      else this.port.fail(flow, failurePhase ?? transition.phase, transition.reason);
      return;
    }
    if (transition.type === 'attention') {
      this.flow = transition.flow;
      this.port.selectScope(transition.scope, transition.flow.revision);
      this.port.send('attention', transition.flow);
      return;
    }
    if (transition.type === 'request') {
      this.flow = transition.flow;
      this.port.send(transition.requestType, transition.flow);
      return;
    }
    this.flow = undefined;
    this.port.list(transition.scope, transition.revision);
  }
}

interface WorkbenchApi {
  postMessage(value: unknown): void;
  getState?(): WorkbenchPresentationState | undefined;
  setState?(value: WorkbenchPresentationState): void;
}

interface WorkbenchPresentationState {
  readonly studioInspectorSession?: boolean;
  readonly studioInspectorWidth?: number;
  readonly studioLeftPaneWidth?: number;
  readonly studioActiveDrawer?: 'sessions' | 'none';
  readonly studioWorkbenchDetailOpen?: boolean;
  readonly studioWorkspaceRoute?: StudioWorkspaceRoute | undefined;
  readonly studioWorkspaceTabState?: StudioWorkspaceTabPresentation;
  readonly studioResourceLocations?: StudioResourceLocations;
  readonly studioImportDraft?: string;
}
const operationId = (): string => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : '00000000-0000-4000-8000-' + Math.random().toString(16).slice(2, 14).padEnd(12, '0');

interface SelectedSession {
  readonly row: StudioSessionRow;
  readonly source: StudioSessionSource;
}

type SessionInfoOwner =
  | { readonly type: 'handoff'; readonly explicitOwner: string | undefined; readonly readerRevision: number }
  | { readonly type: 'selection'; readonly explicitOwner: string | undefined; readonly selected: StudioSessionSelection; readonly confirmedRevision?: number };

export { SessionsWorkbenchLayout } from './features/app-shell/SessionsWorkbenchLayout';

function SessionReaderState({ selected, phase }: { readonly selected: StudioSessionRow | undefined; readonly phase: 'idle' | 'opening' | 'opened' | 'failed' }): React.JSX.Element {
  if (selected && (phase === 'opened' || phase === 'failed')) return <div className="sessions-workbench-empty">
    <div className="sessions-workbench-empty-content">
      <Clock3 size={21} aria-hidden="true" />
      <h2>{phase === 'failed' ? 'Session open failed' : 'Session reader unavailable'}</h2>
      <p>{selected.label}</p>
      <p>Select the session to open it again.</p>
    </div>
  </div>;
  if (selected && phase === 'opening') return <div className="sessions-workbench-empty">
    <div className="sessions-workbench-empty-content" role="status" aria-live="polite">
      <Clock3 size={21} aria-hidden="true" />
      <h2>Opening session</h2>
      <p>{selected.label}</p>
    </div>
  </div>;
  return <div className="sessions-workbench-empty">
    <div className="sessions-workbench-empty-content">
      <Clock3 size={21} aria-hidden="true" />
      <h2>Select a local session</h2>
      <p>Select a session to read it here.</p>
    </div>
  </div>;
}

function SessionMetadata({ selection, hasTarget, phase }: { readonly selection: SelectedSession | undefined; readonly hasTarget: boolean; readonly phase: string }): React.JSX.Element {
  if (!selection) return <div className="sessions-workbench-detail-empty">{hasTarget ? 'Session info unavailable' : 'No session selected'}</div>;
  const { row, source } = selection;
  return <section className="sessions-workbench-metadata" aria-label="Selected session metadata">
    <h3>{row.label}</h3>
    <p>Selected catalog session · {phase === 'opening' ? 'Opening' : phase === 'failed' ? 'Open failed' : 'Metadata'}</p>
    <dl>
      <div><dt>Source</dt><dd>{source.label}</dd></div>
      <div><dt>Provider</dt><dd>{source.provider}</dd></div>
      <div><dt>Type</dt><dd>{row.kind}</dd></div>
      <div><dt>Last activity</dt><dd>{row.activityAt ?? 'Unknown'}</dd></div>
    </dl>
  </section>;
}

type SourceInfoSelection = Pick<StudioSessionSource, 'provider' | 'sourceId' | 'generation'>;

function findSourceInfo(sources: readonly StudioSessionSource[], selection: SourceInfoSelection): StudioSessionSource | undefined {
  return sources.find(source => source.provider === selection.provider && source.sourceId === selection.sourceId
    && source.generation === selection.generation);
}

function SourceInfo({ source }: { readonly source: StudioSessionSource }): React.JSX.Element {
  return <section className="sessions-workbench-metadata" aria-label="Source Info">
    <h3>Source Info</h3>
    <dl>
      <div><dt>Name</dt><dd>{source.label}</dd></div>
      <div><dt>Provider</dt><dd>{source.provider}</dd></div>
      <div><dt>Catalog reference</dt><dd>{source.reference.referenceKind}</dd></div>
      <div><dt>Authorization</dt><dd>Listed as authorized in the current catalog</dd></div>
      <div><dt>Catalog generation</dt><dd>{source.generation}</dd></div>
      <div><dt>Catalog status</dt><dd>{source.status === 'loading' ? 'Unknown' : source.status}</dd></div>
      <div><dt>Cached sessions</dt><dd>{source.status === 'cached' ? source.count : 'Unknown'}</dd></div>
      <div><dt>Cached at</dt><dd>{source.cachedAt ?? 'Unknown'}</dd></div>
      <div><dt>Last checked</dt><dd>{source.checkedAt ?? 'Unknown'}</dd></div>
      <div><dt>Physical identity</dt><dd>Unavailable in the catalog</dd></div>
      <div><dt>Effective scanner</dt><dd>Unknown</dd></div>
      <div><dt>Problems baseline</dt><dd>Unknown</dd></div>
    </dl>
  </section>;
}

export function SessionsWorkbenchApp(): React.JSX.Element {
  const queryAction = React.useRef<(() => void) | undefined>(undefined);
  const registerQuery = React.useCallback((open: () => void) => {
    queryAction.current = open;
    return () => { if (queryAction.current === open) queryAction.current = undefined; };
  }, []);
  const generation = document.body.dataset.generation ?? '';
  const api = React.useMemo(() => nativeAppRuntime().api as WorkbenchApi, []);
  const [reader, setReader] = React.useState<StudioReaderAttached>();
  const readerAddress = React.useRef<StudioReaderAttached | undefined>(undefined);
  const confirmedReader = React.useRef<StudioReaderShown | undefined>(undefined);
  const readerRevision = React.useRef(0);
  const sessionInfoOwner = React.useRef<SessionInfoOwner | undefined>({ type: 'handoff', explicitOwner: undefined, readerRevision: 0 });
  React.useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (!isStudioReaderEnvelope(event.data) || event.data.generation !== generation) return;
      const value = event.data;
      if (value.type === 'STUDIO_READER_ATTACHED' && value.navigationRevision > readerRevision.current) {
        readerRevision.current = value.navigationRevision;
        readerAddress.current = value;
        setReader(value);
      } else if (value.type === 'STUDIO_READER_SHOWN' && readerAddress.current && sameStudioReaderAddress(value, readerAddress.current)
        && value.navigationRevision === readerRevision.current && value.source.documentId === readerAddress.current.source.documentId
        && value.source.generation === readerAddress.current.source.generation && value.source.epoch === readerAddress.current.source.epoch) {
        confirmedReader.current = value;
        setCurrentSession(value.selected);
        const owner = sessionInfoOwner.current;
        if (owner === undefined || owner.explicitOwner !== pendingOpen.current) return;
        if (owner.type === 'handoff') {
          if (value.navigationRevision <= owner.readerRevision) return;
        } else {
          if (value.selected.sourceId !== owner.selected.sourceId || value.selected.nativeId !== owner.selected.nativeId) return;
          // A page cannot rebind an intent. Only a later reveal owned by this confirmed session may restore its generation.
          if (value.selected.generation !== owner.selected.generation
            && (owner.confirmedRevision === undefined || value.navigationRevision <= owner.confirmedRevision)) return;
        }
        sessionInfoOwner.current = { type: 'selection', explicitOwner: owner.explicitOwner, selected: value.selected, confirmedRevision: value.navigationRevision };
        setSessionIntent(value.selected);
      } else if (value.type === 'STUDIO_READER_RETIRED') {
        readerRevision.current = Math.max(readerRevision.current, value.navigationRevision);
        if (readerAddress.current && sameStudioReaderAddress(readerAddress.current, value)) {
          readerAddress.current = undefined;
        }
        if (value.reason !== 'superseded' && confirmedReader.current && sameStudioReaderAddress(confirmedReader.current, value)) {
          confirmedReader.current = undefined;
          setCurrentSession(undefined);
        }
        setReader(current => current && sameStudioReaderAddress(current, value) ? undefined : current);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [generation]);
  const initialNavigation = React.useMemo(() => {
    try { const value: unknown = JSON.parse(document.body.dataset.studioHandoff ?? 'null');
      return isStudioSessionsNavigationPresentation(value) ? value : undefined; } catch { return undefined; }
  }, []);
  const [leftWidth, setLeftWidth] = React.useState(() => initialNavigation?.leftPaneWidth ?? api.getState?.()?.studioLeftPaneWidth);
  const { tabState: workspaceTabState, dispatchTab: onWorkspaceTabAction, activate: setWorkspaceRoute } = useWorkspaceTabs(
    standaloneTabConfig,
    isStudioWorkspaceTabPresentation(api.getState?.()?.studioWorkspaceTabState) ? api.getState?.()?.studioWorkspaceTabState
      : { version: 1, opened: STANDALONE_DEFAULT_WORKSPACES, pinned: [], active: api.getState?.()?.studioWorkspaceRoute ?? 'sessions' },
    initialNavigation === undefined ? undefined : 'sessions');
  const workspaceRoute = workspaceTabState.active;
  const [scope, setScope] = React.useState<StudioSessionScope>(initialNavigation?.scope ?? { provider: 'all', sort: 'activity' });
  const [enabled, setEnabled] = React.useState(false);
  const [sources, setSources] = React.useState<readonly StudioSessionSource[]>([]);
  const [rows, setRows] = React.useState<readonly StudioSessionRow[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<string>();
  const [nextCursor, setNextCursor] = React.useState<string>();
  const [cursors, setCursors] = React.useState<readonly (string | undefined)[]>(initialNavigation?.tree?.cursors.map(cursor => cursor ?? undefined) ?? [undefined]);
  const [parent, setParent] = React.useState<StudioSessionSelection | undefined>(initialNavigation?.tree?.parent);
  const treeNavigation = React.useRef(initialNavigation);
  const [treeRestoration, setTreeRestoration] = React.useState<StudioSessionsDrawerProps['treeRestoration']>();
  const [collections, setCollections] = React.useState<StudioCollectionsState>({ collections: [], entries: [], metadataRevision: '0', cursors: [undefined], busy: false });
  const [collectionDestinations, setCollectionDestinations] = React.useState<StudioCollectionDestinationsState>({ collections: [], metadataRevision: '0', cursors: [undefined], busy: false });
  const collectionDestinationsRef = React.useRef(collectionDestinations);
  collectionDestinationsRef.current = collectionDestinations;
  const [previews, setPreviews] = React.useState<readonly StudioPreviewRow[]>([]);
  const [previewsBusy, setPreviewsBusy] = React.useState(false);
  const [previewsStatus, setPreviewsStatus] = React.useState<string>();
  const [sourceGrant, setSourceGrant] = React.useState<{ readonly grant: StudioSourceGrantRow; readonly operationId: string; readonly origin: StudioSessionsRequest['type'] }>();
  const sourceGrantConnectFlow = React.useRef<number | undefined>(undefined);
  const sourceGrantOrigin = React.useRef<StudioSessionsRequest['type'] | undefined>(undefined);
  const [sessionIntent, setSessionIntent] = React.useState<StudioSessionSelection>();
  const [currentSession, setCurrentSession] = React.useState<StudioSessionSelection>();
  const [sourceInfoSelection, setSourceInfoSelection] = React.useState<SourceInfoSelection>();
  const sourceInfo = enabled && sourceInfoSelection ? findSourceInfo(sources, sourceInfoSelection) : undefined;
  const clearSourceInfo = React.useCallback(() => setSourceInfoSelection(undefined), []);
  const reconcileSourceInfo = React.useCallback((catalog: readonly StudioSessionSource[], authorized: boolean) => {
    setSourceInfoSelection(selection => authorized && selection && findSourceInfo(catalog, selection) ? selection : undefined);
  }, []);
  const [openPhase, setOpenPhase] = React.useState<'idle' | 'opening' | 'opened' | 'failed'>('idle');
  const [leftOpen, setLeftOpen] = React.useState(() => api.getState?.()?.studioActiveDrawer !== 'none');
  const [rightOpen, setRightOpen] = React.useState(() => api.getState?.()?.studioWorkbenchDetailOpen !== false);
  const inspector = useStudioInspector(reader, readerAddress, rightOpen, setRightOpen, workspaceRoute === 'sessions',
    api.getState?.()?.studioInspectorSession !== false, api.getState?.()?.studioInspectorWidth, clearSourceInfo);
  React.useEffect(() => {
    api.setState?.({ ...api.getState?.(), studioActiveDrawer: leftOpen ? 'sessions' : 'none', studioWorkbenchDetailOpen: rightOpen, studioWorkspaceRoute: workspaceRoute ?? undefined,
      studioWorkspaceTabState: persistStudioWorkspaceTabs(workspaceTabState), studioInspectorSession: inspector.sessionSelected, studioInspectorWidth: inspector.width });
  }, [api, leftOpen, rightOpen, workspaceRoute, workspaceTabState, inspector.sessionSelected, inspector.width]);
  const [hostState, setHostState] = React.useState({ active: document.body.dataset.active === 'true', visible: document.body.dataset.visible === 'true' });
  const [documentVisible, setDocumentVisible] = React.useState(document.visibilityState === 'visible');
  const revision = React.useRef(0);
  const requestIds = React.useMemo(() => new SessionsWorkbenchRequestIdSequence(), []);
  const pending = React.useRef(new Map<string, PendingRequest>());
  const pendingOpen = React.useRef<string | undefined>(undefined);
  const rootToken = React.useRef(0);
  const invalidated = React.useRef(false);
  const catalogPageDirty = React.useRef(false);
  const projectionEpoch = React.useRef(0);
  const browseSequence = React.useRef(0);
  const coordinatorRef = React.useRef<SessionsBrowseCoordinator | undefined>(undefined);
  const latest = React.useRef({ scope, cursors, parent, enabled, sources, rows, collections, previews });
  latest.current = { scope, cursors, parent, enabled, sources, rows, collections, previews };
  const active = hostState.active && hostState.visible && documentVisible;
  const readerTools = useStudioReaderTools(reader, readerAddress, active, workspaceRoute, setWorkspaceRoute);
  const activeRef = React.useRef(active);
  activeRef.current = active;
  const routeRef = React.useRef(workspaceRoute);
  routeRef.current = workspaceRoute;
  const treeActive = (leftOpen && workspaceRoute !== 'operations') || workspaceRoute === 'sessions';
  const treeActiveRef = React.useRef(treeActive);
  treeActiveRef.current = treeActive;
  const loadedResources = React.useRef({ collections: false, previews: false });
  const resourceReturn = useStudioResourceReturn(workspaceRoute ?? undefined, collections, {
    initial: api.getState?.()?.studioResourceLocations,
    persist: locations => api.setState?.({ ...api.getState?.(), studioResourceLocations: locations }),
  }, {
    readCollection: (collectionId, cursor, replayId) => collectionList(collectionId, cursor, replayId),
    readPreviews: replayId => previewsList(replayId),
    cancel: route => { for (const [id, request] of pending.current) if (request.type === (route === 'collections' ? 'collections-list' : 'previews-list') && !request.collectionDestination && request.importRecovery === undefined) pending.current.delete(id); },
    unavailable: (route, notice) => {
      if (route === 'collections') setCollections(current => ({ ...current, selectedCollection: undefined, collections: [], entries: [], busy: false, status: notice }));
      else { setPreviews([]); setPreviewsBusy(false); setPreviewsStatus(notice); }
    },
  });
  const effectiveScope = React.useCallback((value: StudioSessionScope): StudioSessionScope => value, []);

  const send = React.useCallback((payload: StudioSessionsRequest, flowId?: number, collectionDestination = false, resourceReplayId?: string, treePage?: SessionTreePageRequest, catalogPage = false, importOperationId?: string, importRecovery?: StudioImportRecovery): void => {
    payload = { ...payload, scope: effectiveScope(payload.scope) };
    if (importOperationId !== undefined) {
      for (const [id, entry] of pending.current) {
        if (entry.type === payload.type && entry.importOperationId === importOperationId) pending.current.delete(id);
      }
    }
    const requestId = requestIds.next();
    if (payload.type === 'open') {
      // This owner outlives its pending request, so terminal replies cannot admit an older handoff again.
      pendingOpen.current = requestId;
      sessionInfoOwner.current = { type: 'selection', explicitOwner: requestId, selected: payload.selected };
      setSessionIntent(payload.selected); setOpenPhase('opening');
    }
    pending.current.set(requestId, { type: payload.type, revision: payload.revision, scope: payload.scope, projectionEpoch: projectionEpoch.current,
      ...(treePage === undefined ? payload.type === 'list' ? { rootToken: ++rootToken.current } : {} : { treePage }),
      ...(payload.type === 'collections-list' ? { ...(payload.collectionId === undefined ? {} : { collectionId: payload.collectionId }), ...(payload.cursor === undefined ? {} : { cursor: payload.cursor }) } : {}),
      ...('action' in payload ? { navigatorAction: payload.action } : {}),
      ...(payload.type === 'open' ? { selected: payload.selected } : {}),
      ...(payload.type === 'load-more' ? { pageSourceId: payload.selected.sourceId } : {}),
      ...(catalogPage ? { catalogPage: true } : {}),
      ...(importOperationId === undefined ? {} : { importOperationId }),
      ...(importRecovery === undefined ? {} : { importRecovery }),
      ...('operationId' in payload ? { operationId: payload.operationId } : {}),
      ...(collectionDestination ? { collectionDestination } : {}),
      ...(resourceReplayId === undefined ? {} : { resourceReplayId }),
      ...(flowId === undefined ? {} : { flowId }) });
    api.postMessage(createSessionsWorkbenchRequestMessage(generation, requestId, payload.type === 'open'
      ? { ...payload, presentation: { ...payload.presentation, leftPaneWidth: preferredLeftPaneWidth(api.getState?.()?.studioLeftPaneWidth) } } : payload));
  }, [api, generation, requestIds, effectiveScope]);

  const treePages = useSessionTreePages({ scope, sources, rows, enabled }, (page, cursor) => {
    const parent = sessionTreeParent(page.target);
    send({ version: 1, revision: revision.current, type: 'list', scope: { ...latest.current.scope, sourceId: page.target.sourceId },
      ...(cursor === undefined ? {} : { cursor }), ...(parent === undefined ? {} : { parent }) }, undefined, false, undefined, page);
  }, () => { for (const [id, request] of pending.current) if (request.treePage !== undefined) pending.current.delete(id); });
  const selectedSource = enabled && sessionIntent !== undefined
    ? sources.find(source => source.sourceId === sessionIntent.sourceId && source.generation === sessionIntent.generation) : undefined;
  const selectedRow = selectedSource === undefined || sessionIntent === undefined ? undefined
    : authorizedSessionTreeRows(sessionTreeRows(rows, treePages.pages), [selectedSource]).find(row => row.nativeId === sessionIntent.nativeId);
  const selectedSession: SelectedSession | undefined = selectedRow && selectedSource ? { row: selectedRow, source: selectedSource } : undefined;

  const list = React.useCallback((requestScope: StudioSessionScope, cursor: string | undefined,
    requestParent: StudioSessionSelection | undefined, requestRevision: number, catalogPage = false): void => {
    if (!treeActiveRef.current) return;
    treePages.rootBegin(catalogPage);
    for (const [id, request] of pending.current) if (request.type === 'list') pending.current.delete(id);
    send({ version: 1, revision: requestRevision, scope: requestScope, type: 'list',
      ...(cursor === undefined ? {} : { cursor }), ...(requestParent === undefined ? {} : {
        parent: { sourceId: requestParent.sourceId, generation: requestParent.generation, nativeId: requestParent.nativeId },
      }) }, undefined, false, undefined, undefined, catalogPage);
  }, [send, treePages.rootBegin]);

  const resetScopeState = React.useCallback((nextScope: StudioSessionScope): void => {
    treePages.reset();
    latest.current = { ...latest.current, scope: nextScope, cursors: [undefined], parent: undefined };
    setScope(nextScope);
    setParent(undefined);
    setCursors([undefined]);
    setNextCursor(undefined);
    sessionInfoOwner.current = undefined; setSessionIntent(undefined);
    setOpenPhase('idle');
  }, [treePages.reset]);

  const changeScope = React.useCallback((nextScope: StudioSessionScope, persistSort = false): void => {
    const normalized = nextScope.sourceId === ''
      ? { provider: nextScope.provider, sort: nextScope.sort } as StudioSessionScope : nextScope;
    if (sameScope(latest.current.scope, normalized)) return;
    coordinatorRef.current?.retire();
    pending.current.clear();
    const nextRevision = ++revision.current;
    resetScopeState(normalized);
    setStatus(undefined);
    const isActive = activeRef.current;
    send({ version: 1, revision: nextRevision, scope: normalized, type: 'attention', active: isActive });
    if (persistSort) send({ version: 1, revision: nextRevision, scope: normalized, type: 'set-sort', sort: normalized.sort });
    if (isActive) {
      setBusy(true);
      list(normalized, undefined, undefined, nextRevision);
    } else setBusy(false);
  }, [list, send, resetScopeState]);
  const onSessionsScope: StudioSessionsDrawerProps['onScope'] = nextScope => {
    const changedSort = nextScope.sort !== latest.current.scope.sort;
    changeScope(nextScope, changedSort);
  };

  const failBrowse = React.useCallback((flow: SessionsBrowseFlow, phase: SessionBrowseFailurePhase, reason?: StudioSessionsFailureReason): void => {
    setBusy(false);
    setStatus(sessionBrowseFailureMessage(phase, reason, flow.kind !== 'connect' || !flow.authorizationPending));
  }, []);

  const coordinator = React.useMemo(() => new SessionsBrowseCoordinator({
    current: () => ({ generation, revision: revision.current, scope: latest.current.scope,
      enabled: latest.current.enabled, active: activeRef.current }),
    send: (requestType, flow) => send(createSessionsBrowseRequest(requestType, flow), flow.id),
    selectScope: (nextScope, nextRevision) => {
      pending.current.clear();
      revision.current = nextRevision;
      resetScopeState(nextScope);
      setBusy(true);
      setStatus(undefined);
    },
    list: (requestScope, requestRevision) => {
      setBusy(true);
      list(requestScope, undefined, undefined, requestRevision);
    },
    fail: failBrowse,
  }), [failBrowse, generation, list, resetScopeState, send]);
  coordinatorRef.current = coordinator;

  const beginBrowse = (kind: SessionsBrowseKind, providerId: StudioSessionProvider = latest.current.scope.provider === 'all' ? 'codex' : latest.current.scope.provider,
    requestOperationId = createOperationId()): void => {
    const current = latest.current;
    if (kind === 'enable' && (current.scope.sourceId === undefined
      || !current.sources.some(source => source.sourceId === current.scope.sourceId))) {
      setStatus('Select an authorized source before enabling sessions.');
      return;
    }
    if (!activeRef.current) {
      setStatus('Sessions are not active. Reopen the workbench to continue.');
      return;
    }
    pending.current.clear();
    const nextRevision = ++revision.current;
    if (kind === 'enable') resetScopeState(current.scope);
    const flow = createSessionsBrowseFlow(
      ++browseSequence.current, kind, generation, nextRevision, current.scope, providerId, requestOperationId,
    );
    setBusy(true);
    setStatus(undefined);
    coordinator.begin(flow);
  };

  const collectionList = (collectionId?: string, cursor?: string, resourceReplayId?: string): void => {
    for (const [id, request] of pending.current) if (request.type === 'collections-list' && !request.collectionDestination) pending.current.delete(id);
    setCollections(current => beginCollectionPage(current, collectionId, cursor));
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'collections-list', ...(collectionId === undefined ? {} : { collectionId }), ...(cursor === undefined ? {} : { cursor }) }, undefined, false, resourceReplayId);
  };
  const collectionPickReference: NonNullable<StudioSessionsDrawerProps['onCollectionPickReference']> = choice => {
    setCollections(current => ({ ...current, busy: true, status: undefined }));
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'collection-select-reference', ...choice });
  };
  const collectionDestinationsList = (cursor?: string): void => {
    for (const [id, request] of pending.current) if (request.type === 'collections-list' && request.collectionDestination) pending.current.delete(id);
    setCollectionDestinations(current => ({ ...current, busy: true, status: undefined,
      cursors: cursor === undefined ? [undefined] : current.cursors.includes(cursor)
        ? current.cursors.slice(0, current.cursors.indexOf(cursor) + 1) : [...current.cursors, cursor] }));
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'collections-list', ...(cursor === undefined ? {} : { cursor }) }, undefined, true);
  };
  const collectionDestinationsPrevious = (): void => {
    const cursors = collectionDestinationsRef.current.cursors;
    if (cursors.length < 2) return;
    collectionDestinationsList(cursors.at(-2));
  };
  const collectionRetry = (): void => {
    setCollections(current => ({ ...current, busy: true, status: undefined }));
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'collections-retry' });
  };
  const collectionMutation = (mutation: StudioCollectionMutation): void => {
    setCollections(current => ({ ...current, busy: true, status: undefined }));
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'collection-mutate', mutation, metadataRevision: latest.current.collections.metadataRevision, operationId: operationId() });
  };
  const collectionOpen = (entry: StudioCollectionEntryRow): void => {
    const presentation = resourceReturn.locations.collectionPresentation(entry, preferredLeftPaneWidth(api.getState?.()?.studioLeftPaneWidth));
    if (entry.referenceKind === 'session') setWorkspaceRoute('sessions');
    setCollections(current => ({ ...current, busy: true, status: undefined }));
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'collection-open', selected: { collectionId: entry.collectionId, entryId: entry.entryId }, ...(presentation ? { presentation } : {}) });
  };
  const previewsList = (resourceReplayId?: string): void => {
    for (const [id, request] of pending.current) if (request.type === 'previews-list' && request.importRecovery === undefined) pending.current.delete(id);
    setPreviewsBusy(true);
    setPreviewsStatus(undefined);
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'previews-list' }, undefined, false, resourceReplayId);
  };
  const previewOpen = (previewId: string, target: 'temporary' | 'saved-copy'): void => {
    const presentation = resourceReturn.locations.previewPresentation(previewId, preferredLeftPaneWidth(api.getState?.()?.studioLeftPaneWidth));
    setPreviewsBusy(true);
    setPreviewsStatus(undefined);
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'preview-open', previewId, target, ...(presentation ? { presentation } : {}) });
  };
  const previewSaveAs = (previewId: string): void => {
    const presentation = resourceReturn.locations.previewPresentation(previewId, preferredLeftPaneWidth(api.getState?.()?.studioLeftPaneWidth));
    setPreviewsBusy(true);
    setPreviewsStatus(undefined);
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'preview-save-as', previewId, ...(presentation ? { presentation } : {}) });
  };
  const previewAddAsSource = (previewId: string): void => {
    setPreviewsBusy(true);
    setPreviewsStatus(undefined);
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'preview-add-as-source', previewId, operationId: createOperationId() });
  };
  const previewFileInto = (previewId: string, collectionId: string, metadataRevision: string): void => {
    setPreviewsBusy(true);
    setPreviewsStatus(undefined);
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'preview-file-into', previewId, collectionId,
      metadataRevision, operationId: createOperationId() });
  };
  const previewsListRef = React.useRef(previewsList);
  previewsListRef.current = previewsList;
  const collectionListRef = React.useRef(collectionList);
  collectionListRef.current = collectionList;
  const importSource = useStudioImport({
    active, route: workspaceRoute, scope, initialDraft: api.getState?.()?.studioImportDraft, newId: createOperationId, activate: setWorkspaceRoute,
    persist: text => api.setState?.({ ...api.getState?.(), studioImportDraft: text }),
    dispatch: action => send({ version: 1, revision: revision.current, scope: latest.current.scope, ...action },
      undefined, false, undefined, undefined, false, 'operationId' in action ? action.operationId : undefined),
    open: (previewId, operationId) => send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'preview-open',
      previewId, target: 'temporary', presentation: { leftPaneWidth: preferredLeftPaneWidth(api.getState?.()?.studioLeftPaneWidth), origin: { route: 'previews', previewId } } },
      undefined, false, undefined, undefined, false, operationId),
    retire: (type, operationId) => {
      for (const [id, entry] of pending.current) {
        if (entry.type !== type || entry.importOperationId !== operationId) continue;
        pending.current.delete(id);
        api.postMessage(createSessionsWorkbenchCancelMessage(generation, id));
      }
    },
    selectSource: sourceId => {
      setLeftOpen(true);
      setWorkspaceRoute('sessions');
      onSessionsScope({ provider: 'all', sourceId, sort: latest.current.scope.sort });
    },
    refreshPreviews: () => {
      loadedResources.current.previews = false;
      if (activeRef.current && (routeRef.current === 'previews' || routeRef.current === 'import')) previewsListRef.current();
    },
    reconcile: recovery => {
      send({ version: 1, revision: revision.current, scope: latest.current.scope, type: recovery.kind === 'create' ? 'previews-list' : 'list' },
        undefined, false, undefined, undefined, false, undefined, recovery);
      return () => {
        for (const [id, entry] of pending.current) {
          if (entry.importRecovery !== recovery) continue;
          pending.current.delete(id);
          api.postMessage(createSessionsWorkbenchCancelMessage(generation, id));
        }
      };
    },
  });
  const importReceive = React.useRef(importSource.receive);
  importReceive.current = importSource.receive;
  const loadResources = (): void => {
    if ([...pending.current.values()].some(request => !request.collectionDestination && request.projectionEpoch === projectionEpoch.current
      && request.type === (routeRef.current === 'collections' ? 'collections-list' : routeRef.current === 'previews' ? 'previews-list' : ''))) return;
    if (routeRef.current === 'collections' && !resourceReturn.load('collections') && !resourceReturn.current('collections') && !loadedResources.current.collections) collectionListRef.current(latest.current.collections.selectedCollectionId, latest.current.collections.cursors.at(-1));
    else if (routeRef.current === 'previews' && !resourceReturn.load('previews') && !resourceReturn.current('previews') && !loadedResources.current.previews) previewsListRef.current();
  };
  const resourceReturnRef = React.useRef(resourceReturn);
  resourceReturnRef.current = resourceReturn;
  const loadResourcesRef = React.useRef(loadResources);
  loadResourcesRef.current = loadResources;
  const refreshInvalidated = React.useCallback((): void => {
    if (!invalidated.current || !activeRef.current || coordinator.currentFlow !== undefined) return;
    const replaceable = new Set<StudioSessionsRequest['type']>(['list', 'collections-list', 'previews-list']);
    if ([...pending.current.values()].some(request => request.type !== 'attention' && !replaceable.has(request.type))) return;
    if (catalogPageDirty.current && !treeActiveRef.current) return;
    invalidated.current = false;
    const catalogPage = catalogPageDirty.current;
    catalogPageDirty.current = false;
    for (const [id, request] of pending.current) if (replaceable.has(request.type)) pending.current.delete(id);
    const current = latest.current;
    if (treeActiveRef.current) {
      if (catalogPage) {
        latest.current = { ...current, cursors: [undefined], parent: undefined };
        setCursors([undefined]); setParent(undefined); setNextCursor(undefined);
        treeNavigation.current = undefined; setTreeRestoration(undefined);
      }
      setBusy(true); list(current.scope, catalogPage ? undefined : current.cursors.at(-1), catalogPage ? undefined : current.parent, revision.current, catalogPage);
    }
    if (!catalogPage) loadResourcesRef.current();
  }, [coordinator, list]);

  React.useEffect(() => {
    const updateVisibility = () => {
      const visible = document.visibilityState === 'visible';
      const willBeActive = hostState.active && hostState.visible && visible;
      if (activeRef.current !== willBeActive) {
        if ([...pending.current.values()].some(request => request.catalogPage)) { catalogPageDirty.current = true; invalidated.current = true; }
        revision.current += 1;
        pending.current.clear();
        coordinator.retire();
        setBusy(false);
      }
      if (!willBeActive) activeRef.current = false;
      setDocumentVisible(visible);
    };
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, [coordinator, hostState.active, hostState.visible]);

  React.useEffect(() => {
    const nextRevision = ++revision.current;
    resourceReturnRef.current.pause();
    if ([...pending.current.values()].some(request => request.catalogPage)) { catalogPageDirty.current = true; invalidated.current = true; }
    pending.current.clear();
    coordinator.retire();
    send({ version: 1, revision: nextRevision, scope: latest.current.scope, type: 'attention', active });
    if (active && invalidated.current) refreshInvalidated();
    if (!active) setBusy(false);
  }, [active, coordinator, refreshInvalidated, send]);
  const attentionRoute = React.useRef(workspaceRoute);
  React.useEffect(() => {
    const previous = attentionRoute.current; attentionRoute.current = workspaceRoute;
    if (previous === workspaceRoute || ![...pending.current.values()].some(request => request.type === 'load-more')) return;
    const nextRevision = ++revision.current;
    pending.current.clear(); coordinator.retire(); resourceReturnRef.current.pause();
    treePages.rootBegin(); treePages.rootEnd(); setBusy(false);
    send({ version: 1, revision: nextRevision, scope: latest.current.scope, type: 'attention', active: activeRef.current });
    refreshInvalidated();
  }, [workspaceRoute, coordinator, refreshInvalidated, send, treePages.rootBegin, treePages.rootEnd]);
  React.useEffect(() => {
    if (!active || !treeActive || [...pending.current.values()].some(request => request.type === 'list')) return;
    if (invalidated.current) { refreshInvalidated(); return; }
    const current = latest.current;
    setBusy(true); list(current.scope, current.cursors.at(-1), current.parent, revision.current);
  }, [active, treeActive, list, refreshInvalidated]);
  React.useEffect(() => {
    if (active && (workspaceRoute === 'collections' || workspaceRoute === 'previews')) loadResourcesRef.current();
  }, [active, workspaceRoute]);

  React.useEffect(() => () => {
    revision.current += 1;
    pending.current.clear();
    coordinator.retire();
  }, [coordinator]);

  React.useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      const value = event.data;
      if (isExtensionMessage(value) && value.type === 'OPEN_EMBEDDED_SESSIONS' && value.generation === generation
        && isStudioSessionsNavigationPresentation(value.payload.presentation)) {
        const navigation = value.payload.presentation;
        sessionInfoOwner.current = { type: 'handoff', explicitOwner: pendingOpen.current, readerRevision: readerRevision.current };
        setSessionIntent(undefined); setOpenPhase('idle');
        treeNavigation.current = navigation;
        setTreeRestoration(undefined);
        coordinator.retire(); pending.current.clear();
        const nextRevision = ++revision.current;
        const nextCursors = navigation.tree?.cursors.map(cursor => cursor ?? undefined) ?? [undefined];
        latest.current = { ...latest.current, scope: navigation.scope, cursors: nextCursors, parent: navigation.tree?.parent, sources: [], rows: [] };
        routeRef.current = 'sessions'; setWorkspaceRoute('sessions'); setLeftOpen(true); setLeftWidth(navigation.leftPaneWidth);
        api.setState?.({ ...api.getState?.(), studioLeftPaneWidth: navigation.leftPaneWidth });
        setScope(navigation.scope); setCursors(nextCursors); setParent(navigation.tree?.parent);
        clearSourceInfo(); setSources([]); setRows([]); setBusy(true); setStatus(undefined);
        send({ version: 1, revision: nextRevision, scope: navigation.scope, type: 'attention', active: activeRef.current });
        if (activeRef.current) list(navigation.scope, nextCursors.at(-1), navigation.tree?.parent, nextRevision);
        return;
      }
      if (isSessionsWorkbenchChangedMessage(value) && value.generation === generation) {
        const reason = studioSessionsChangeReason(value);
        if (reason === 'catalog-page' || reason === 'catalog-refresh' || reason === 'catalog-hint') {
          if ([...pending.current.values()].some(request => request.catalogPage)) {
            if (reason !== 'catalog-hint') catalogPageDirty.current = true;
            return;
          }
          if (reason !== 'catalog-hint') {
            catalogPageDirty.current = true;
            const affected = [...pending.current.values()].flatMap(request => request.pageSourceId === undefined ? [] : [request.pageSourceId]);
            const nextSources = latest.current.sources.map(source => affected.length === 0 || affected.includes(source.sourceId) ? { ...source, status: 'loading' as const } : source);
            latest.current = { ...latest.current, sources: nextSources }; setSources(nextSources);
          }
          invalidated.current = true;
          refreshInvalidated();
          return;
        }
        readerAddress.current = undefined; setReader(undefined);
        catalogPageDirty.current = false;
        treePages.reset();
        resourceReturnRef.current.invalidate();
        loadedResources.current = { collections: false, previews: false };
        for (const request of [...pending.current.values()]) request.importRecovery?.complete(false);
        projectionEpoch.current++;
        latest.current = { ...latest.current, sources: [], rows: [], parent: undefined, cursors: [undefined],
          collections: { ...latest.current.collections, selectedCollectionId: undefined, selectedCollection: undefined, catalogCursors: undefined, catalogNextCursor: undefined, collections: [], entries: [],
            metadataRevision: '0', cursors: [undefined], nextCursor: undefined, status: undefined }, previews: [] };
        clearSourceInfo(); setSources([]); setRows([]); setParent(undefined); setCursors([undefined]); setNextCursor(undefined);
        confirmedReader.current = undefined;
        sessionInfoOwner.current = undefined;
        setSessionIntent(undefined); setCurrentSession(undefined); setOpenPhase('idle'); setCollections(latest.current.collections);
        setCollectionDestinations(current => ({ ...current, collections: [], metadataRevision: '0', cursors: [undefined], nextCursor: undefined, status: undefined }));
        setPreviews([]); setPreviewsStatus(undefined);
        invalidated.current = true;
        refreshInvalidated();
        return;
      }
      if (isSessionsWorkbenchStateMessage(value) && value.generation === generation) {
        const wasActive = activeRef.current;
        const willBeActive = value.active && value.visible && document.visibilityState === 'visible';
        if (wasActive !== willBeActive) {
          if ([...pending.current.values()].some(request => request.catalogPage)) { catalogPageDirty.current = true; invalidated.current = true; }
          treePages.rootBegin();
          revision.current += 1;
          pending.current.clear();
          coordinator.retire();
          setBusy(false);
        }
        if (!willBeActive) activeRef.current = false;
        setHostState({ active: value.active, visible: value.visible });
        return;
      }
      if (!isSessionsWorkbenchReplyMessage(value) || value.generation !== generation) return;
      const request = pending.current.get(value.requestId);
      if (request === undefined) return;
      pending.current.delete(value.requestId);
      if (request.type === 'open' && pendingOpen.current !== value.requestId) return;
      if (request.revision !== revision.current || value.payload.revision !== revision.current
        || (request.treePage === undefined ? !sameScope(request.scope, effectiveScope(latest.current.scope))
          : request.scope.provider !== latest.current.scope.provider || request.scope.sort !== latest.current.scope.sort)) return;
      let recoverySucceeded = false;
      try {
      if (request.importRecovery !== undefined && (request.projectionEpoch !== projectionEpoch.current
        || !activeRef.current || routeRef.current !== 'import'
        || (request.importRecovery.kind === 'create' ? value.payload.type !== 'previews' : value.payload.type !== 'page'))) return;
      if (request.importOperationId !== undefined) {
        importReceive.current(request.importOperationId, value.payload);
        return;
      }
      if (request.projectionEpoch !== projectionEpoch.current
        && ['list', 'collections-list', 'previews-list'].includes(request.type)) return;
      if (request.treePage !== undefined) {
        const page = value.payload;
        const accepted = treePages.finish(request.treePage, page.type === 'page' ? page : undefined, page.type === 'done' ? `Branch: ${page.outcome}.` : undefined);
        if (!accepted) return;
        if (page.type === 'page') {
          const retainedRows = page.enabled ? authorizedSessionTreeRows(latest.current.rows, page.sources) : [];
          const retainedSources = reconcileSessionTreeSources(latest.current.sources, page.sources);
          latest.current = { ...latest.current, sources: retainedSources, rows: retainedRows, enabled: page.enabled };
          reconcileSourceInfo(retainedSources, page.enabled);
          setSources(retainedSources); setRows(retainedRows); setEnabled(page.enabled);
        }
        return;
      }
      if (request.rootToken !== undefined && request.rootToken !== rootToken.current) return;
      if (request.catalogPage) {
        if (value.payload.type === 'page') catalogPageDirty.current = false;
        else if (catalogPageDirty.current) invalidated.current = true;
      }
      if (request.type === 'list' && value.payload.type !== 'page') treePages.rootEnd();
      if (value.payload.type === 'page') {
        const availableSources = value.payload.sources;
        const nextScope = value.payload.sort === undefined ? latest.current.scope : { ...latest.current.scope, sort: value.payload.sort };
        latest.current = { ...latest.current, scope: nextScope, enabled: value.payload.enabled, sources: availableSources, rows: value.payload.rows };
        setScope(nextScope);
        setEnabled(value.payload.enabled);
        if (!value.payload.enabled) { sessionInfoOwner.current = undefined; setCurrentSession(undefined); }
        reconcileSourceInfo(availableSources, value.payload.enabled);
        setSources(availableSources);
        setRows(value.payload.rows);
        setNextCursor(value.payload.nextCursor);
        setBusy(false);
        if (!request.catalogPage) setStatus(undefined);
        treePages.rootPage(latest.current);
        const navigation = treeNavigation.current;
        if (navigation?.tree && sameScope(navigation.scope, request.scope)) {
          const selected = navigation.tree.selected;
          const known = value.payload.enabled && value.payload.sources.some(source => source.sourceId === selected.sourceId && source.generation === selected.generation);
          if (known) setTreeRestoration({ key: `studio-handoff:${generation}:${request.revision}`, tree: navigation.tree });
          treeNavigation.current = undefined;
        }
        const selectedSource = latest.current.scope.sourceId;
        if (selectedSource !== undefined && !availableSources.some(source => source.sourceId === selectedSource)) {
          changeScope({ provider: latest.current.scope.provider, sort: latest.current.scope.sort,
          });
          collectionListRef.current(latest.current.collections.selectedCollectionId);
          previewsListRef.current();
        }
      } else if (value.payload.type === 'collections') {
        const collectionReply = value.payload;
        if (request.collectionDestination) {
          setCollectionDestinations(current => ({ ...current, collections: collectionReply.collections,
            metadataRevision: collectionReply.metadataRevision, nextCursor: collectionReply.nextCursor, busy: false, status: undefined }));
          return;
        }
        if (request.resourceReplayId !== undefined && resourceReturnRef.current.current('collections') !== request.resourceReplayId) return;
        loadedResources.current.collections = true;
        setCollections(current => acceptCollectionPage(current, collectionReply, request.collectionId, request.cursor));
        if (resourceReturnRef.current.receive(collectionReply, request.resourceReplayId) === 'next') setCollections(current => ({ ...current, busy: true }));
      } else if (value.payload.type === 'previews') {
        if (request.resourceReplayId !== undefined && resourceReturnRef.current.current('previews') !== request.resourceReplayId) return;
        loadedResources.current.previews = true;
        setPreviews(value.payload.previews);
        setPreviewsBusy(false);
        setPreviewsStatus(undefined);
        resourceReturnRef.current.receive(value.payload, request.resourceReplayId);
      } else if (value.payload.type === 'source-grant') {
        setSourceGrant({ grant: value.payload.grant, operationId: request.operationId ?? '', origin: request.type });
        setWorkspaceRoute('sessions');
        setLeftOpen(true);
        sourceGrantOrigin.current = request.type;
        sourceGrantConnectFlow.current = request.type === 'connect' ? request.flowId : undefined;
        setBusy(false);
        setPreviewsBusy(false);
        setPreviewsStatus(undefined);
      } else if (request.flowId !== undefined && value.payload.type === 'done') {
        coordinator.receive(request.flowId, request.type as SessionsBrowsePhase, value.payload);
      } else if (value.payload.type === 'done' && request.type !== 'attention') {
        if (resourceReturnRef.current.fail(request.type === 'collections-list' ? 'collections' : 'previews', request.resourceReplayId,
          'The saved resource page has expired. Reload this page to continue.')) return;
        setBusy(false);
        const outcome = value.payload.outcome;
        if (request.collectionDestination) {
          setCollectionDestinations(current => ({ ...current, busy: false, status: `Collections: ${outcome}.` }));
          return;
        }
        if (request.type === 'source-grant-cancel') {
          const origin = sourceGrantOrigin.current;
          sourceGrantOrigin.current = undefined;
          sourceGrantConnectFlow.current = undefined;
          coordinator.retire();
          setSourceGrant(undefined);
          setStatus(outcome === 'accepted' || outcome === 'cancelled' ? 'Source authorization cancelled.' : `Source authorization: ${outcome}.`);
          if (origin === 'preview-add-as-source') setPreviewsStatus('Source intake cancelled.');
        } else if (request.type === 'source-grant-confirm') {
          const connectFlowId = sourceGrantConnectFlow.current;
          const origin = sourceGrantOrigin.current;
          sourceGrantOrigin.current = undefined;
          sourceGrantConnectFlow.current = undefined;
          setSourceGrant(undefined);
          if (connectFlowId !== undefined) coordinator.receive(connectFlowId, 'connect', value.payload, 'authorization');
          else {
            setStatus(outcome === 'accepted' ? undefined : sessionBrowseFailureMessage('authorization', value.payload.reason));
            if (origin === 'preview-add-as-source' && outcome !== 'accepted') setPreviewsStatus(sessionBrowseFailureMessage('authorization', value.payload.reason));
            if (outcome === 'accepted') list(latest.current.scope, latest.current.cursors.at(-1), latest.current.parent, revision.current);
            if (origin === 'preview-add-as-source' && outcome === 'accepted') previewsListRef.current();
          }
        } else if (request.type === 'collection-mutate' || request.type === 'collection-select-reference' || request.type === 'collection-open' || request.type === 'collections-retry' || request.type === 'collections-list') setCollections(current => ({ ...current, busy: false, status: outcome === 'accepted' || outcome === 'shown' ? undefined : `Collection action: ${outcome}.` }));
        else if (request.type.startsWith('preview-') || request.type === 'previews-list') {
          setPreviewsBusy(false);
          setPreviewsStatus(outcome === 'accepted' || outcome === 'shown' ? undefined : `Preview action: ${outcome}.`);
          if ((request.type === 'preview-open' || request.type === 'preview-save-as' || request.type === 'preview-file-into') && outcome === 'accepted') previewsListRef.current();
          if (request.type === 'preview-file-into' && outcome === 'accepted') collectionListRef.current();
        }
        else setStatus(outcome === 'accepted' || outcome === 'shown' ? undefined : `Session action: ${outcome}.`);
        if (request.type === 'open') {
          if (value.payload.outcome === 'accepted' || value.payload.outcome === 'shown') {
            setOpenPhase('opened');
          }
          else {
            setOpenPhase('failed');
          }
        }
        if (value.payload.outcome === 'accepted') {
          if (request.type === 'collection-mutate' || request.type === 'collection-select-reference' || request.type === 'collections-retry') collectionListRef.current(latest.current.collections.selectedCollectionId);
          else if (request.type !== 'load-more' && request.type !== 'collection-open' && request.type !== 'set-sort' && !request.type.startsWith('preview-') && request.type !== 'source-grant-confirm' && request.type !== 'source-grant-cancel') list(latest.current.scope, latest.current.cursors.at(-1), latest.current.parent, revision.current);
        }
        if (request.navigatorAction === 'file-into' && value.payload.outcome === 'shown') collectionListRef.current(latest.current.collections.selectedCollectionId);
      }
      recoverySucceeded = request.importRecovery !== undefined;
      } finally {
        request.importRecovery?.complete(recoverySucceeded && request.revision === revision.current
          && request.projectionEpoch === projectionEpoch.current && sameScope(request.scope, effectiveScope(latest.current.scope))
          && (request.rootToken === undefined || request.rootToken === rootToken.current)
          && activeRef.current && routeRef.current === 'import');
        refreshInvalidated();
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [api, changeScope, clearSourceInfo, coordinator, generation, list, reconcileSourceInfo, refreshInvalidated, effectiveScope, send, setWorkspaceRoute,
    treePages.finish, treePages.reset, treePages.rootBegin, treePages.rootEnd, treePages.rootPage]);
  const onAction: StudioSessionsDrawerProps['onAction'] = (action, position) => {
    if (action.type === 'add-source' && action.action === 'agent') {
      action = { type: 'connect', providerId: action.providerId, operationId: action.operationId };
    }
    if (action.type === 'connect' || action.type === 'enable') {
      beginBrowse(action.type, action.type === 'connect' ? action.providerId : undefined, action.type === 'connect' ? action.operationId : undefined);
      return;
    }
    if (action.type === 'source-grant-confirm' || action.type === 'source-grant-cancel') {
      setBusy(true);
      setStatus(undefined);
      send({ version: 1, revision: revision.current, scope: latest.current.scope, ...action });
      return;
    }
    if (coordinator.currentFlow !== undefined) {
      coordinator.retire();
      pending.current.clear();
      revision.current += 1;
    }
    const requestRevision = revision.current;
    if (action.type === 'open') {
      setSourceInfoSelection(undefined);
      for (const [id, request] of pending.current) if (request.type === 'load-more') pending.current.delete(id);
      setWorkspaceRoute('sessions');
      const selected = action.selected;
      const row = sessionTreeRows(rows, treePages.pages).find(candidate => candidate.sourceId === selected.sourceId
        && candidate.generation === selected.generation && candidate.nativeId === selected.nativeId);
      if (row) {
        if (position !== undefined && !busy) {
          action = { ...action, presentation: { leftPaneWidth: preferredLeftPaneWidth(api.getState?.()?.studioLeftPaneWidth),
            tree: sessionTreePage(position, cursors, parent === undefined ? undefined : {
              sourceId: parent.sourceId, generation: parent.generation, nativeId: parent.nativeId,
            }) } };
        }
      }
    }
    send({ version: 1, revision: requestRevision, scope: latest.current.scope, ...action });
    setBusy(true);
  };
  const onNext = (): void => {
    if (nextCursor === undefined || busy) return;
    const nextCursors = [...cursors, nextCursor];
    setCursors(nextCursors);
    setBusy(true);
    list(scope, nextCursor, parent, revision.current);
  };
  const onPrevious = (): void => {
    if (cursors.length < 2 || busy) return;
    const previous = cursors.slice(0, -1);
    setCursors(previous);
    setBusy(true);
    list(scope, previous.at(-1), parent, revision.current);
  };
  const onChildren = (row: StudioSessionRow): void => {
    treePages.request({ ...row, sort: scope.sort });
  };
  const onRoot = (): void => {
    setParent(undefined);
    setCursors([undefined]);
    setBusy(true);
    list(scope, undefined, undefined, revision.current);
  };

  const cancelSourceGrant = (): void => {
    if (!sourceGrant?.operationId) return;
    setBusy(true);
    send({ version: 1, revision: revision.current, scope: latest.current.scope, type: 'source-grant-cancel',
      grantId: sourceGrant.grant.grantId, operationId: sourceGrant.operationId });
    setSourceGrant(undefined);
  };

  const sessions: StudioSessionsDrawerProps = {
    currentCollectionEntryId: resourceReturn.locations.selected.collections?.entryId,
    currentPreviewId: resourceReturn.locations.selected.previews?.previewId,
    scope, enabled, sources, rows, busy: busy || treePages.rebuilding, status: status ?? treePages.notice, currentSession, treeRestoration,
    branchPages: treePages.pages, onBranch: treePages.request, onBranchCollapse: treePages.collapse,
    onTreeInteraction: () => { treeNavigation.current = undefined; setTreeRestoration(undefined); }, hasNext: nextCursor !== undefined,
    hasPrevious: cursors.length > 1, nested: parent !== undefined,
    collections, collectionDestinations, onCollectionDestinationsList: collectionDestinationsList, onCollectionDestinationsPrevious: collectionDestinationsPrevious,
    previews, previewsBusy, previewsStatus, onPreviewList: () => { resourceReturn.retire('previews'); previewsList(); },
    sourceGrant: sourceGrant?.grant, sourceGrantOperationId: sourceGrant?.operationId, onSourceGrantDismiss: cancelSourceGrant,
    onPreviewOpen: previewOpen, onPreviewSaveAs: previewSaveAs, onPreviewAddAsSource: previewAddAsSource, onPreviewFileInto: previewFileInto,
    onScope: onSessionsScope, onAction, onNext, onPrevious, onChildren, onRoot,
    onRefreshList: () => {
      const current = latest.current;
      setBusy(true);
      list(current.scope, current.cursors.at(-1), current.parent, revision.current);
    },
    onSourceInfo: selection => {
      if (!latest.current.enabled || !findSourceInfo(latest.current.sources, selection)) return;
      setSourceInfoSelection(selection);
      setWorkspaceRoute('sessions');
      inspector.showSession();
    },
    onCollectionList: (collectionId, cursor) => { resourceReturn.retire('collections', collectionId === undefined || collectionId !== collections.selectedCollectionId);
      collectionList(collectionId, collectionId === undefined && cursor === undefined && collections.selectedCollectionId !== undefined
        ? collections.catalogCursors?.at(-1) : cursor); }, onCollectionRetry: () => { resourceReturn.retire('collections', false); collectionRetry(); },
    onCollectionPrevious: () => { if (collections.cursors.length < 2) return; resourceReturn.retire('collections', false); const previous = collections.cursors.slice(0, -1); setCollections(current => ({ ...current, cursors: previous })); collectionList(collections.selectedCollectionId, previous.at(-1)); },
    onCollectionPickReference: collectionPickReference, onCollectionMutation: collectionMutation, onCollectionOpen: collectionOpen,
  };

  return <SessionsWorkbenchLayout leftOpen={leftOpen} rightOpen={rightOpen} initialLeftPaneWidth={leftWidth} onLeftPaneWidthChange={width => { setLeftWidth(width); api.setState?.({ ...api.getState?.(), studioLeftPaneWidth: width }); }}
    inspector={inspector} hasReader={reader !== undefined} readerSource={reader?.source.uri}
    status={status ?? treePages.notice}
    workspaceRoute={workspaceRoute} onWorkspaceRoute={setWorkspaceRoute} workspaceTabState={workspaceTabState} onWorkspaceTabAction={onWorkspaceTabAction}
    onOpenQuery={reader && confirmedReader.current && sameStudioReaderAddress(confirmedReader.current, reader) && active
      ? () => queryAction.current?.() : undefined}
    collections={<StudioCollectionsPage sessions={sessions} />} previews={<StudioPreviewsPage sessions={sessions} />}
    mcp={readerTools.mcp} diagnostics={readerTools.diagnostics}
    operations={readerTools.operations} operationsNavigation={readerTools.operationsNavigation}
    onOpenOperationsConfiguration={readerTools.openOperationsConfiguration}
    importExpanded={importSource.expanded} onCollapseImport={() => importSource.setExpanded(false)} onCloseImport={importSource.abandon} onImportDrop={importSource.drop}
    imports={<StudioImportPanel active={workspaceRoute === 'import'} expanded={importSource.expanded} draft={importSource.draft}
      busy={importSource.busy} error={importSource.error} status={importSource.status} review={importSource.review} grant={importSource.grant}
      providers={sessionProviders} confirmProvider={importSource.confirmProvider} sourcePending={importSource.sourcePending}
      onMode={importSource.setExpanded} onClose={importSource.abandon} onChoose={importSource.choose}
      onDraft={importSource.edit} onInspect={importSource.inspectDraft} onOpen={importSource.openReview} onDrop={importSource.drop}
      onGrant={importSource.confirm} onCancelGrant={importSource.cancel} onCancelSource={importSource.cancelSource} />}
    onToggleLeft={() => setLeftOpen(open => !open)} onToggleRight={() => setRightOpen(open => !open)}
    sessions={<StudioSessionsDrawer {...sessions} status={undefined} hideResourceNavigation treeVisible={leftOpen && workspaceRoute !== 'operations'} />}
    center={reader ? <StudioReader key={reader.attachmentId} attached={reader} active={active} dataActive={active && (workspaceRoute === 'sessions' || workspaceRoute === 'import' && !importSource.expanded)} tools={readerTools.presentation}
      registerQuery={registerQuery} postMessage={value => api.postMessage(value)}
      studioInspector={inspector.presentation}
      sessionsVisible={leftOpen} onToggleSessions={() => setLeftOpen(open => !open)} />
      : <SessionReaderState selected={selectedSession?.row} phase={openPhase} />}
    detail={sourceInfo ? <SourceInfo source={sourceInfo} /> : <SessionMetadata selection={selectedSession} hasTarget={sessionIntent !== undefined} phase={openPhase} />} />;
}

const root = typeof document === 'undefined' ? null : document.getElementById('root');
if (root) createRoot(root).render(<SessionsWorkbenchApp />);
