import type {
  DocumentSummary,
  ExtensionMessage,
  HostExtensionMessage,
  HostDeliveryFor,
  AnalysisIntentV1,
  RowSort,
  SnapshotIdentity,
  TemporaryPreviewStatus,
  WebviewRequest,
  Predicate,
  RecordRef,
} from '@shared/types';
import { randomUUID } from 'node:crypto';
import { isIntakeStatusReply, type IntakeStatusReply, type SourceDropMessage } from '@shared/contracts/intake';
import { isMaterialWireReply, materialReplyMatchesRequest, type MaterialWireReply, type MaterialWireRequest } from '@shared/contracts/material-wire';
import { isStudioSessionsReply, studioSessionsChangeReason, mergeStudioSessionsChangeReason,
  type StudioSessionsReply, type StudioSessionsRequest, type StudioSessionsNavigationPresentation, type StudioSessionsChange, type StudioSessionsChangeReason } from '@shared/contracts/studio-sessions';
import type { StudioResourceNavigationPresentation } from '@shared/contracts/studio-sessions';
import type { PendingRevealIntent, PresentationOpenResult } from '@experimental/session-navigator/reveal-intents';
import { ResourcePresentationDelivery } from './resource-presentation-delivery';
import { isStudioMcpReply, studioMcpIsObservation, studioMcpReplyMatchesRequest, type StudioMcpReply, type StudioMcpRequest } from '@shared/contracts/studio-mcp';
import { isRevealOrdinal, type RevealResultOutcome } from '@shared/contracts/reveal';
import type { RevealResult, RevealRowTarget } from '@shared/protocol/reveal';
import {
  createQueryExecutionRequestV1,
  LoadProblemPage,
  QueryExecutionPort,
  type ProblemPageRequest,
  type RecordPageExecutionTiming,
  type RecordPageRequest,
  type IJsonlSessionPort,
} from '../application';
import { createProtocolEnvelope, readProtocolIdentity } from '@shared/transport';
import { isNavigatorBridgeResult } from '@shared/protocol/navigator-bridge';
import { validateWebviewRequest } from './message-validation';
import { RequestRegistry } from './request-registry';
import type { OperationsConfigurationSnapshot } from '@shared/contracts/operations';
import { readCurrentOperationsConfiguration } from './operations-controller';
import { DocumentLineageAuthority } from './document-lineage';
import type { WaterfallPreferencePort } from './waterfall-preference';
import type { DocumentGraphController } from './document-graph';
import { summaryIdentityMatches } from './summary-identity';
import { classifyErrorMetadata } from './observability/error-metadata';
import { JsonlEngineError } from '../engine/errors';
import { createObservabilityEvent, type ObservabilityEvent, type ObservabilityScalar,
  type QueryOperationOutcome, type QueryOperationDelivery, type QueryStaleReason } from './observability/observability-contract';

type ExtensionMessageByType = {
  [TType in ExtensionMessage['type']]: Extract<ExtensionMessage, { type: TType }>;
};

type ExtensionPayload<TType extends ExtensionMessage['type']> = ExtensionMessageByType[TType]['payload'];
type RequestAddress = Pick<WebviewRequest, 'requestId'>;
type AcceptedRequestIdentity = Readonly<Pick<SnapshotIdentity, 'documentId' | 'generation' | 'epoch'>>;
interface SessionsChangeDelivery {
  readonly identity: AcceptedRequestIdentity;
  pending: StudioSessionsChangeReason | undefined;
  inFlight: StudioSessionsChangeReason | undefined;
  delivery: Promise<boolean> | undefined;
  flight: Promise<void> | undefined;
}

function sameRawExportProfile(left: DocumentSummary, right: DocumentSummary): boolean {
  return left.profileId === right.profileId && left.profileVersion === right.profileVersion && left.profileEpoch === right.profileEpoch;
}

interface QueryObservation {
  readonly sequence: number;
  readonly startedAt: number;
  outcome: QueryOperationOutcome;
  delivery: QueryOperationDelivery;
  rows?: number;
  staleReason?: QueryStaleReason;
  errorName?: string;
  errorCode?: string;
  snapshotRecovery?: 'published' | 'not-published';
  timing?: RecordPageExecutionTiming;
}

/** @deprecated Import IJsonlSessionPort from application ports for new code. */
export type JsonlSessionPort = IJsonlSessionPort;

/** @deprecated Import RecordPageRequest from application ports for new code. */
export type RowsRequest = RecordPageRequest;

/** @deprecated Import ProblemPageRequest from application ports for new code. */
export type ProblemsRequest = ProblemPageRequest;

export interface MessageChannel {
  postMessage(message: HostExtensionMessage): PromiseLike<boolean>;
}

export interface DocumentControllerHooks {
  waterfallPreference?: WaterfallPreferencePort;
  graph?: DocumentGraphController;
  /** Host export authority only after successful, current, non-superseded delivery. */
  onAcceptedRawQuery?: (summary: DocumentSummary, predicate: Predicate | undefined) => void;
  onAcceptedRawSelection?: (summary: DocumentSummary, ref: RecordRef) => void;
  /** Cancel document-owned recovery before a user-triggered rebuild starts. */
  beforeRebuild?: () => void;
  isRebuildAuthorized?: () => boolean;
  onRowOrderChanged?: (direction: RowSort['direction']) => Promise<void>;
  /** Deliver host-owned positioning intents only after the Webview handshake. */
  onReady?: (isCurrent: () => boolean) => Promise<void> | void;
  /** Read the host TreeView state for an editor that missed earlier visibility events. */
  getNavigatorVisibility?: () => boolean;
  onReadyReceived?: () => void;
  /** Observe whether the Webview host accepted the initial summary post. */
  onOpenedDelivery?: (delivered: boolean) => void;
  onFirstRowsRequest?: () => void;
  onFirstRowsResult?: (result: { status: 'posted' | 'rejected' | 'stale' | 'failed' | 'cancelled'; rows?: number; indexedRecords?: string }) => void;
  /** Local metadata only; observer failures cannot change request behavior. */
  onQueryOperation?: (event: ObservabilityEvent) => void;
  /**
   * Run the Host-owned Navigator bridge without changing the document. The
   * result is intentionally opaque at this layer; the shared protocol adapter
   * owns its versioned status payload and may post a correlated receipt.
   */
  onOpenSessionNavigator?: () => Promise<unknown> | unknown;
  getPreviewStatus?: () => TemporaryPreviewStatus | undefined;
  /** Native Save As uses the current document, never a Webview-supplied path. */
  onSavePreviewAs?: (isCurrent: () => boolean) => Promise<unknown>;
  /** Explicit Studio actions; opening a drawer never invokes these callbacks. */
  onStudioIntake?: (message: SourceDropMessage, signal: AbortSignal, isCurrent: () => boolean) => Promise<IntakeStatusReply>;
  onStudioConnect?: (signal: AbortSignal, isCurrent: () => boolean) => Promise<IntakeStatusReply>;
  onStudioIntakeDelivered?: (reply: IntakeStatusReply) => Promise<void> | void;
  /** Explicit material actions; Host authorization and admission stay Host-owned. */
  onMaterialRequest?: (request: MaterialWireRequest, signal: AbortSignal, isCurrent: () => boolean) => Promise<MaterialWireReply>;
  onMaterialDelivered?: (reply: MaterialWireReply) => Promise<void> | void;
  getSessionsOpenActivationRevision?: () => number;
  onSessionsRequest?: (request: StudioSessionsRequest, signal: AbortSignal, isCurrent: () => boolean) => Promise<StudioSessionsReply>;
  onStudioMcpRequest?: (request: StudioMcpRequest, signal: AbortSignal, isCurrent: () => boolean) => Promise<StudioMcpReply>;
  /** Explicit read-only projection, bound to this document and request signal. */
  onReadOperationsConfiguration?: (signal: AbortSignal, isCurrent: () => boolean) => OperationsConfigurationSnapshot | Promise<OperationsConfigurationSnapshot>;
  /** Hand off a bounded Webview error to the host-owned diagnostic flow. */
  onDiagnosticError?: (diagnostic: { code: string; message: string; action?: 'explain' | 'copy' }) => Promise<void> | void;
  /** Schedule bounded source recovery without replacing the current snapshot. */
  onTransientSourceChange?: () => Promise<boolean> | boolean;
  onInitialSnapshotMismatch?: (snapshot: SnapshotIdentity, signal: AbortSignal) => Promise<boolean>;
  /** Current host source grant, separate from the Webview's claimed source ID. */
  isRevealAuthorized?: (sourceId: string) => boolean;
  /** Observe the real source again before a rendered target is accepted. */
  validateRevealSource?: () => Promise<boolean>;
  /** Native read-only text action; the Webview supplies no path or contents. */
  onOpenRecordText?: (ref: import('@shared/types').RecordRef, isCurrent: () => boolean) => Promise<unknown> | unknown;
}

export class DocumentController {
  private readonly resourcePresentation: ResourcePresentationDelivery;
  private readonly session: JsonlSessionPort;
  private readonly channel: MessageChannel;
  private readonly hooks: DocumentControllerHooks;
  private readonly requests = new RequestRegistry();
  private readonly queryExecution: QueryExecutionPort;
  private readonly loadProblemPage: LoadProblemPage;
  private readonly lineage: DocumentLineageAuthority;
  private lineageRequestId: string | undefined;
  private disposed = false;
  private sessionsChanges: SessionsChangeDelivery | undefined;
  private readySequence = 0;
  private rebuildRequestSequence = 0;
  private firstRowsRequested = false;
  private firstRowsPosted = false;
  private queryRequestSequence = 0;
  /** Bounded per-view replay protection. Never evict an accepted action ID. */
  private readonly studioRequestIds = new Set<string>();
  private readonly materialRequestIds = new Set<string>();
  private readonly sessionsRequestIds = new Set<string>();
  private readonly mcpRequestIds = new Set<string>();
  private readonly operationsRequestIds = new Set<string>();
  private readonly waterfallRequestIds = new Set<string>();
  private readonly unsubscribeWaterfall: (() => void) | undefined;
  private pendingReveal: { result: Omit<RevealResult, 'outcome'>; sourceId: string; guard?: () => boolean;
    resolve: (result: RevealResult) => void; timer: ReturnType<typeof setTimeout> } | undefined;

  public constructor(
    session: JsonlSessionPort,
    channel: MessageChannel,
    hooks: DocumentControllerHooks = {},
  ) {
    this.session = session;
    this.channel = channel;
    this.hooks = hooks;
    this.queryExecution = new QueryExecutionPort((identity) => {
      const currentIdentity = querySourceIdentity(this.session.getSummary().snapshot);
      if (!sameQuerySourceIdentity(currentIdentity, identity)) return undefined;
      return { identity: currentIdentity, recordPage: this.session };
    });
    this.loadProblemPage = new LoadProblemPage(session);
    this.lineage = new DocumentLineageAuthority(session);
    this.resourcePresentation = new ResourcePresentationDelivery(() => captureSnapshotIdentity(this.session.getSummary().snapshot),
      (presentation, intentId, identity) => this.postIfCurrent({ requestId: '' }, identity, 'OPEN_EMBEDDED_SESSIONS', { version: 1, presentation, intentId }, 'broadcast'));
    this.unsubscribeWaterfall = hooks.waterfallPreference?.subscribe(snapshot => { void this.publishWaterfallPreference(snapshot); });
  }

  /** Host-only entry point. A delivered scroll is pending until the view confirms it. */
  public revealRow(target: RevealRowTarget, guard?: () => boolean): Promise<RevealResult> {
    this.settleReveal('superseded');
    const summary = this.session.getSummary();
    const identity = captureSnapshotIdentity(summary.snapshot);
    const result = { ...identity, requestId: `reveal-${randomUUID()}`, anchorOrdinal: target.anchorOrdinal };
    if (this.disposed) return Promise.resolve({ ...result, outcome: 'no-view' });
    if (!isRevealOrdinal(target.anchorOrdinal)
      || (summary.indexingComplete && BigInt(target.anchorOrdinal) >= BigInt(summary.indexedRecords))) {
      return Promise.resolve({ ...result, outcome: 'out-of-range' });
    }
    if (target.sourceId.length === 0 || target.sourceId.length > 256 || target.nativeId.length === 0
      || target.nativeId.length > 512 || guard?.() === false || this.hooks.isRevealAuthorized?.(target.sourceId) === false) {
      return Promise.resolve({ ...result, outcome: 'unauthorized' });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingReveal?.result.requestId !== result.requestId) return;
        this.settleReveal(this.isCurrentIdentity(identity) ? 'timeout' : 'stale');
      }, 5000);
      this.pendingReveal = { result, sourceId: target.sourceId, ...(guard === undefined ? {} : { guard }), resolve, timer };
      void this.post({ requestId: result.requestId }, identity, 'REVEAL', {
        ...target, generation: identity.generation,
      }, 'request')
        .then((delivered) => {
          if (!delivered && this.pendingReveal?.result.requestId === result.requestId) this.settleReveal('no-view');
        }, () => {
          if (this.pendingReveal?.result.requestId === result.requestId) this.settleReveal('no-view');
        });
    });
  }

  private settleReveal(outcome: RevealResultOutcome): void {
    const pending = this.pendingReveal;
    if (pending === undefined) return;
    this.pendingReveal = undefined;
    clearTimeout(pending.timer);
    pending.resolve({ ...pending.result, outcome });
  }

  public async handleMessage(value: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }
    const validation = validateWebviewRequest(value);
    if (!validation.ok || validation.request === undefined) {
      await this.postError(
        readProtocolIdentity(value),
        captureSnapshotIdentity(this.session.getSummary().snapshot),
        'INVALID_REQUEST',
        validation.error ?? 'Invalid request.',
        false,
      );
      return;
    }
    const request = validation.request;
    if (request.type === 'STUDIO_PRESENTATION_ACK') { this.resourcePresentation.accept(request); return; }
    if (request.type === 'REVEAL_ACK') {
      const pending = this.pendingReveal;
      if (pending === undefined || pending.result.requestId !== request.requestId) return;
      if (!this.isCurrentIdentity(pending.result)) { this.settleReveal('stale'); return; }
      if (request.documentId !== pending.result.documentId || request.generation !== pending.result.generation
        || request.epoch !== pending.result.epoch || request.payload.anchorOrdinal !== pending.result.anchorOrdinal) return;
      if (pending.guard?.() === false || this.hooks.isRevealAuthorized?.(pending.sourceId) === false) { this.settleReveal('unauthorized'); return; }
      if (request.payload.outcome === 'shown' && this.hooks.validateRevealSource !== undefined) {
        let valid = false;
        try { valid = await this.hooks.validateRevealSource(); } catch { /* Unobservable source is stale. */ }
        if (this.pendingReveal !== pending) return;
        if (!valid || !this.isCurrentIdentity(pending.result)) { this.settleReveal('stale'); return; }
        if (pending.guard?.() === false || this.hooks.isRevealAuthorized?.(pending.sourceId) === false) { this.settleReveal('unauthorized'); return; }
      }
      this.settleReveal(request.payload.outcome);
      return;
    }
    const liveSummary = this.session.getSummary();
    const summary = { ...liveSummary, snapshot: { ...liveSummary.snapshot } };
    const acceptedIdentity = captureSnapshotIdentity(summary.snapshot);
    if (request.documentId !== summary.snapshot.documentId) {
      await this.postError(request, acceptedIdentity, 'WRONG_DOCUMENT', 'The request belongs to a different document.', false);
      return;
    }
    // Cancellation is a control message for a request that may belong to the
    // previous generation. Keep the document boundary above, but handle it
    // before the generation gate so a rebuild can still stop old work.
    if (request.type === 'CANCEL') {
      this.requests.cancel(request.payload.targetRequestId);
      return;
    }
    // An error banner may outlive the generation that produced it. Keep
    // the bounded handoff available so the user can still ask the host to
    // explain or copy the last visible error after a source refresh.
    if (request.type === 'DIAGNOSE_ERROR') {
      await this.hooks.onDiagnosticError?.(request.payload);
      return;
    }
    if (request.type !== 'READY' && request.generation !== summary.snapshot.generation) {
      await this.postError(request, acceptedIdentity, 'STALE_GENERATION', 'The source file changed. Refreshing the current view is required.', true);
      return;
    }
    if (
      request.type !== 'READY'
      && request.epoch !== undefined
      && summary.snapshot.epoch !== undefined
      && request.epoch !== summary.snapshot.epoch
    ) {
      await this.postError(request, acceptedIdentity, 'STALE_EPOCH', 'The source lifecycle advanced. Refreshing the current view is required.', true);
      return;
    }

    let signal: AbortSignal | undefined;
    let firstRowsRequest = false;
    let queryObservation: QueryObservation | undefined;
    try {
      switch (request.type) {
        case 'SET_WATERFALL_PREFERENCE': {
          if (request.epoch !== acceptedIdentity.epoch || this.waterfallRequestIds.has(request.requestId)
            || this.waterfallRequestIds.size >= 4096) {
            await this.postError(request, acceptedIdentity, 'WATERFALL_PREFERENCE_REFUSED', 'This view preference cannot be saved.', true);
            return;
          }
          signal = this.requests.startLatest('waterfall-preference', request.requestId);
          this.waterfallRequestIds.add(request.requestId);
          const result = await this.hooks.waterfallPreference?.set(request.payload)
            ?? { preference: request.payload, revision: 0, persistence: 'failed' as const };
          if (!signal.aborted) await this.postIfCurrent(request, acceptedIdentity, 'WATERFALL_PREFERENCE', result);
          return;
        }
        case 'GET_OPERATIONS_CONFIGURATION': {
          if (request.epoch !== acceptedIdentity.epoch) {
            await this.postError(request, acceptedIdentity, 'STALE_EPOCH', 'Configuration requires the current editor lifecycle.', true);
            return;
          }
          if (this.operationsRequestIds.has(request.requestId) || this.operationsRequestIds.size >= 4096) {
            await this.postError(request, acceptedIdentity, 'OPERATIONS_ADMISSION_REFUSED', 'This configuration request cannot be admitted.', true);
            return;
          }
          signal = this.requests.startLatest('operations', request.requestId);
          this.operationsRequestIds.add(request.requestId);
          const operationsSignal = signal;
          const current = (): boolean => !this.disposed && !operationsSignal.aborted && this.isCurrentIdentity(acceptedIdentity);
          const result = await readCurrentOperationsConfiguration({
            ...(this.hooks.onReadOperationsConfiguration ? { read: this.hooks.onReadOperationsConfiguration } : {}),
            signal: operationsSignal, isCurrent: current,
          });
          if (!current() || result.kind === 'suppressed') return;
          if (result.kind === 'reply') await this.postIfCurrent(request, acceptedIdentity, 'OPERATIONS_CONFIGURATION', result.payload);
          else await this.postError(request, acceptedIdentity, result.code, 'Configuration is unavailable for this reader.', true);
          return;
        }
        case 'STUDIO_MCP_REQUEST': {
          if (request.epoch !== acceptedIdentity.epoch) {
            await this.postError(request, acceptedIdentity, 'STALE_EPOCH', 'MCP actions require the current editor lifecycle.', true);
            return;
          }
          if (this.mcpRequestIds.has(request.requestId) || this.mcpRequestIds.size >= 4096) {
            await this.postError(request, acceptedIdentity, 'MCP_ADMISSION_REFUSED', 'This MCP request cannot be admitted.', true);
            return;
          }
          signal = this.requests.startLatest(studioMcpIsObservation(request.payload) ? 'mcp-observation' : 'mcp-action', request.requestId);
          this.mcpRequestIds.add(request.requestId);
          const mcpSignal = signal;
          const current = (): boolean => !this.disposed && !mcpSignal.aborted && this.isCurrentIdentity(acceptedIdentity);
          const reply = await this.hooks.onStudioMcpRequest?.(request.payload, mcpSignal, current);
          if (!current()) return;
          if (reply === undefined || !isStudioMcpReply(reply) || !studioMcpReplyMatchesRequest(request.payload, reply)) {
            await this.postError(request, acceptedIdentity, 'MCP_UNAVAILABLE', 'MCP observation is unavailable in this editor.', true);
            return;
          }
          await this.postIfCurrent(request, acceptedIdentity, 'STUDIO_MCP_RESULT', reply);
          return;
        }
        case 'SESSIONS_REQUEST': {
          if (request.epoch !== acceptedIdentity.epoch) {
            await this.postError(request, acceptedIdentity, 'STALE_EPOCH', 'Sessions actions require the current source lifecycle.', true);
            return;
          }
          if (this.sessionsRequestIds.has(request.requestId) || this.sessionsRequestIds.size >= 4096) {
            await this.postError(request, acceptedIdentity, 'SESSIONS_ADMISSION_REFUSED', 'This Sessions request cannot be admitted.', true);
            return;
          }
          const lane = request.payload.type === 'list' ? 'sessions' : request.payload.type === 'attention' ? 'sessions-attention' : 'sessions-action';
          // Independent collection/destination/preview readers can share a wire shape.
          // Their UI owners cancel replacements explicitly; they must not retire siblings or dialogs.
          const projectionRead = request.payload.type === 'collections-list' || request.payload.type === 'previews-list';
          signal = projectionRead ? this.requests.start(request.requestId) : this.requests.startLatest(lane, request.requestId);
          this.sessionsRequestIds.add(request.requestId);
          const sessionSignal = signal;
          const current = (): boolean => !this.disposed && !sessionSignal.aborted && this.isCurrentIdentity(acceptedIdentity);
          const activationRevision = request.payload.type === 'open' ? this.hooks.getSessionsOpenActivationRevision?.() : undefined;
          const activationCurrent = () => activationRevision === undefined || this.hooks.getSessionsOpenActivationRevision?.() === activationRevision;
          if (request.payload.type === 'open' && this.sessionsAuthorityPending()) {
            await this.flushSessionsAuthority();
            if (!current()) return;
            if (this.sessionsAuthorityPending()) {
              await this.postError(request, acceptedIdentity, 'SESSIONS_ADMISSION_REFUSED', 'Sessions authority changes must be delivered before opening.', true);
              return;
            }
          }
          const reply = activationCurrent()
            ? await this.hooks.onSessionsRequest?.(request.payload, sessionSignal, () => current() && activationCurrent())
            : undefined;
          if (!current()) return;
          if (!activationCurrent()) {
            await this.postIfCurrent(request, acceptedIdentity, 'SESSIONS_RESULT', { version: 1, revision: request.payload.revision, type: 'done', outcome: 'stale' });
            return;
          }
          if (reply === undefined || !isStudioSessionsReply(reply) || reply.revision !== request.payload.revision) {
            await this.postError(request, acceptedIdentity, 'SESSIONS_UNAVAILABLE', 'Sessions are unavailable in this editor.', true);
            return;
          }
          await this.postIfCurrent(request, acceptedIdentity, 'SESSIONS_RESULT', reply);
          return;
        }
        case 'STUDIO_INTAKE':
        case 'STUDIO_CONNECT': {
          if (request.epoch !== acceptedIdentity.epoch) {
            await this.postError(request, acceptedIdentity, 'STALE_EPOCH', 'Studio actions require the current source lifecycle.', true);
            return;
          }
          if (this.studioRequestIds.has(request.requestId) || this.studioRequestIds.size >= 1024) {
            await this.postError(request, acceptedIdentity, 'STUDIO_ADMISSION_REFUSED', 'This Studio action cannot be admitted in the current view.', true);
            return;
          }
          signal = this.requests.startLatest('studio', request.requestId);
          this.studioRequestIds.add(request.requestId);
          const studioSignal = signal;
          const isCurrent = (): boolean => !this.disposed && !studioSignal.aborted && this.isCurrentIdentity(acceptedIdentity);
          if (!isCurrent()) return;
          const result = request.type === 'STUDIO_INTAKE'
            ? await this.hooks.onStudioIntake?.(request.payload, studioSignal, isCurrent)
            : await this.hooks.onStudioConnect?.(studioSignal, isCurrent);
          if (!isCurrent()) return;
          if (result === undefined || !isIntakeStatusReply(result)) {
            await this.postError(request, acceptedIdentity, 'STUDIO_UNAVAILABLE', 'This Studio action is unavailable.', true);
            return;
          }
          if (await this.postIfCurrent(request, acceptedIdentity, 'STUDIO_INTAKE_RESULT', result) && isCurrent()) {
            await this.hooks.onStudioIntakeDelivered?.(result);
          }
          return;
        }
        case 'MATERIAL_LIST':
        case 'MATERIAL_OPEN':
        case 'MATERIAL_SAVE_AS':
        case 'MATERIAL_INSPECT':
        case 'MATERIAL_ACK': {
          if (request.epoch !== acceptedIdentity.epoch) {
            await this.postError(request, acceptedIdentity, 'STALE_EPOCH', 'Material actions require the current source lifecycle.', true);
            return;
          }
          if (this.materialRequestIds.has(request.requestId) || this.materialRequestIds.size >= 1024) {
            await this.postError(request, acceptedIdentity, 'MATERIAL_ADMISSION_REFUSED', 'This material action cannot be admitted in the current view.', true);
            return;
          }
          signal = this.requests.startLatest(request.type === 'MATERIAL_LIST' ? 'materials-list'
            : request.type === 'MATERIAL_ACK' ? 'materials-ack' : 'materials-action', request.requestId);
          this.materialRequestIds.add(request.requestId);
          const materialSignal = signal;
          const materialIsCurrent = (): boolean => !this.disposed && !materialSignal.aborted && this.isCurrentIdentity(acceptedIdentity);
          if (!materialIsCurrent()) return;
          const reply = await this.hooks.onMaterialRequest?.(request.payload, materialSignal, materialIsCurrent);
          if (!materialIsCurrent()) return;
          if (reply === undefined || !isMaterialWireReply(reply) || !materialReplyMatchesRequest(request.payload, reply)) {
            await this.postError(request, acceptedIdentity, 'MATERIAL_UNAVAILABLE', 'This material action is unavailable.', true);
            return;
          }
          if (await this.postIfCurrent(request, acceptedIdentity, 'MATERIAL_RESULT', reply) && materialIsCurrent()) await this.hooks.onMaterialDelivered?.(reply);
          return;
        }
        case 'LOOKUP_LINEAGE_RECORD': {
          signal = this.requests.startLatest('lineage-lookup', request.requestId);
          this.lineageRequestId = request.requestId;
          const result = await this.lineage.lookup(request.payload, signal);
          if (!result.isCurrent() || this.lineageRequestId !== request.requestId) return;
          if (await this.postIfCurrent(request, acceptedIdentity, 'LINEAGE_LOOKUP_RESULT', result.reply)
            && result.isCurrent()) result.publish();
          return;
        }
        case 'GET_GRAPH': {
          if (this.hooks.graph === undefined) throw new Error('Current-document Graph is unavailable.');
          signal = this.requests.startLatest('graph', request.requestId);
          const reply = await this.hooks.graph.load(request.requestId, signal);
          if (signal.aborted) return;
          if (await this.postIfCurrent(request, acceptedIdentity, 'GRAPH', reply)) this.hooks.graph.publish(request.requestId, reply);
          return;
        }
        case 'REVEAL_GRAPH_RECORD': {
          signal = this.requests.startLatest('graph-reveal', request.requestId);
          const resolved = await this.hooks.graph?.resolve(request.payload);
          if (signal.aborted) return;
          let outcome: RevealResultOutcome = 'stale';
          if (resolved !== undefined) {
            const reveal = this.revealRow(resolved.target, () => !signal?.aborted && resolved.isCurrent());
            const pending = this.pendingReveal;
            const cancel = (): void => { if (this.pendingReveal === pending) this.settleReveal('cancelled'); };
            signal.addEventListener('abort', cancel, { once: true });
            try { outcome = (await reveal).outcome; }
            finally { signal.removeEventListener('abort', cancel); }
          }
          if (signal.aborted) return;
          await this.postIfCurrent(request, acceptedIdentity, 'GRAPH_REVEAL_RESULT', { ...request.payload, outcome });
          return;
        }
        case 'READY': {
          const readySequence = ++this.readySequence;
          const readyCurrent = () => !this.disposed && readySequence === this.readySequence && this.isCurrentIdentity(acceptedIdentity);
          this.hooks.onReadyReceived?.();
          if (await this.postIfCurrent(request, acceptedIdentity, 'OPENED', summary)) {
            this.hooks.onOpenedDelivery?.(true);
            await this.publishPreviewStatus();
            if (readyCurrent() && this.hooks.waterfallPreference) await this.publishWaterfallPreference(this.hooks.waterfallPreference.read());
            if (readyCurrent()) {
              const authorityPending = this.sessionsAuthorityPending();
              if (authorityPending) await this.flushSessionsAuthority();
              else void this.flushSessionsChanged().catch(() => undefined);
            }
            const visible = this.hooks.getNavigatorVisibility?.();
            if (visible !== undefined) {
              await this.postIfCurrent({ requestId: '' }, acceptedIdentity, 'NAVIGATOR_VISIBILITY', { visible }, 'broadcast');
            }
            if (readyCurrent() && !this.sessionsAuthorityPending()) await this.hooks.onReady?.(readyCurrent);
          } else {
            this.hooks.onOpenedDelivery?.(false);
          }
          return;
        }
        case 'OPEN_SESSION_NAVIGATOR':
          {
            const result = await this.hooks.onOpenSessionNavigator?.();
            if (result === undefined) return;
            if (!isNavigatorBridgeResult(result)) {
              await this.postError(request, acceptedIdentity, 'NAVIGATOR_RESULT_INVALID', 'The Navigator handoff returned an invalid Host result.', true);
              return;
            }
            await this.postIfCurrent(request, acceptedIdentity, 'NAVIGATOR_STATUS', result);
          }
          return;
        case 'SAVE_PREVIEW_AS':
          await this.hooks.onSavePreviewAs?.(() => !this.disposed && this.isCurrentIdentity(acceptedIdentity));
          return;
        case 'GET_ROWS': {
          signal = this.requests.startLatest('viewport', request.requestId);
          this.invalidateLineage();
          queryObservation = this.beginQueryObservation();
          firstRowsRequest = !this.firstRowsPosted;
          if (firstRowsRequest) {
            if (!this.firstRowsRequested) {
              this.firstRowsRequested = true;
              this.hooks.onFirstRowsRequest?.();
            }
          }
          const query = createQueryExecutionRequestV1(
            querySourceIdentity(summary.snapshot),
            request.requestId,
            request.payload,
          );
          const observedQuery = queryObservation;
          const onTiming = observedQuery === undefined ? undefined : (timing: RecordPageExecutionTiming): void => {
            observedQuery.timing = timing;
          };
          const execution = await this.queryExecution.execute(query, signal, onTiming);
          if (execution.target !== 'record-page') throw new Error('GET_ROWS resolved to a non-page query target.');
          const page = execution.page;
          if (queryObservation !== undefined) queryObservation.rows = page.rows.length;
          const current = this.isCurrentIdentity(acceptedIdentity, queryObservation);
          const posted = current && await this.postIfCurrent(
            request,
            acceptedIdentity,
            'ROWS',
            page,
            'reply',
            queryObservation,
          );
          if (posted && !signal.aborted && this.isCurrentIdentity(acceptedIdentity) && sameRawExportProfile(summary, this.session.getSummary())) {
            this.lineage.acceptPage(summary, page.rows);
            try { this.hooks.onAcceptedRawQuery?.(summary, request.payload.predicate); } catch { /* Export observers cannot change delivery. */ }
          }
          if (queryObservation !== undefined && queryObservation.outcome !== 'stale') {
            queryObservation.outcome = 'completed';
            queryObservation.delivery = posted ? 'accepted' : 'rejected';
          }
          if (firstRowsRequest) this.hooks.onFirstRowsResult?.({
            status: !current ? 'stale' : posted ? 'posted' : 'rejected',
            rows: page.rows.length,
            indexedRecords: page.indexedRecords,
          });
          if (firstRowsRequest && posted) this.firstRowsPosted = true;
          return;
        }
        case 'GET_PROBLEMS':
          signal = this.requests.startLatest('problems', request.requestId);
          await this.postIfCurrent(
            request,
            acceptedIdentity,
            'PROBLEMS',
            await this.loadProblemPage.execute(request.payload, signal),
          );
          return;
        case 'OPEN_RECORD_TEXT':
          await this.hooks.onOpenRecordText?.(request.payload.ref, () => !this.disposed && this.isCurrentIdentity(acceptedIdentity));
          return;
        case 'GET_DETAIL': {
          signal = this.requests.startLatest('detail', request.requestId);
          const detail = await this.session.getDetail(request.payload.ref, request.payload.full ?? false, signal);
          const posted = await this.postIfCurrent(
            request,
            acceptedIdentity,
            'DETAIL',
            detail,
          );
          if (posted && !signal.aborted && this.isCurrentIdentity(acceptedIdentity) && sameRawExportProfile(summary, this.session.getSummary())) {
            try { this.hooks.onAcceptedRawSelection?.(summary, detail.ref); } catch { /* Export observers cannot change delivery. */ }
          }
          return;
        }
        case 'GET_SCHEMA':
          signal = this.requests.startLatest('schema', request.requestId);
          await this.postIfCurrent(
            request,
            acceptedIdentity,
            'SCHEMA',
            await this.session.getSchema(request.payload.offset, request.payload.limit, signal),
          );
          return;
        case 'GET_INSIGHTS': {
          if (!this.matchesAnalysisIntent(request.payload.intent)) {
            await this.postError(request, acceptedIdentity, 'STALE_ANALYSIS_INTENT', 'Insights intent no longer matches the open document.', true);
            return;
          }
          signal = this.requests.startLatest('insights', request.requestId);
          const insights = await this.session.getInsights(request.payload.intent, signal);
          if (signal.aborted || !this.matchesAnalysisIntent(request.payload.intent)) return;
          await this.postIfCurrent(
            request,
            acceptedIdentity,
            'INSIGHTS',
            insights,
          );
          return;
        }
        case 'SET_PROFILE': {
          signal = this.requests.startLatest('profile', request.requestId);
          this.invalidateLineage();
          this.hooks.graph?.invalidate();
          const updated = await this.session.setProfile(request.payload.profileId, signal);
          if (signal.aborted || !this.isCurrentIdentity(acceptedIdentity)
            || updated.snapshot.documentId !== request.documentId
            || !summaryIdentityMatches(updated, this.session.getSummary())) return;
          if (updated.profileVersion === undefined) {
            await this.postError(request, acceptedIdentity, 'PROFILE_REVISION_UNAVAILABLE',
              'The selected profile did not provide a stable revision.', false);
            return;
          }
          await this.postIfCurrent(request, acceptedIdentity, 'PROFILE_CHANGED', {
            profileId: updated.profileId,
            profileVersion: updated.profileVersion,
            ...(updated.profileEpoch === undefined ? {} : { profileEpoch: updated.profileEpoch }),
            columns: [...this.session.getProfileColumns()],
          });
          if (signal.aborted || !summaryIdentityMatches(updated, this.session.getSummary())) return;
          // PROFILE_CHANGED completes the correlated request on the webview
          // side. Publish the follow-up summary as unsolicited progress so it
          // is accepted after that completion and cannot leave counts stale.
          await this.postIfCurrent({ requestId: '' }, acceptedIdentity, 'INDEX_PROGRESS', updated, 'broadcast');
          return;
        }
        case 'SET_FOLLOW_MODE':
          await this.postIfCurrent(
            request,
            acceptedIdentity,
            'INDEX_PROGRESS',
            await this.session.setFollowMode(request.payload.enabled),
          );
          return;
        case 'SET_ROW_ORDER':
          await this.hooks.onRowOrderChanged?.(request.payload.direction);
          await this.postIfCurrent(request, acceptedIdentity, 'ROW_ORDER_CHANGED', request.payload);
          return;
        case 'REBUILD_INDEX': {
          signal = this.requests.startLatest('rebuild', request.requestId);
          this.invalidateLineage();
          const rebuildRequestSequence = ++this.rebuildRequestSequence;
          this.hooks.beforeRebuild?.();
          const rebuilt = await this.session.rebuild(signal, this.hooks.isRebuildAuthorized);
          // A cancelled caller may still observe a shared rebuild result. Only
          // the latest live caller may publish it, and only when the session
          // still owns the returned generation.
          if (
            rebuilt.snapshot.documentId !== request.documentId
            || !this.canPublishRebuild(rebuildRequestSequence, signal, rebuilt)
          ) return;
          await this.post(request, captureSnapshotIdentity(rebuilt.snapshot), 'OPENED', rebuilt, 'reply');
          return;
        }
        default:
          await this.postError(request, acceptedIdentity, 'UNSUPPORTED_MESSAGE', 'Unsupported request.', false);
      }
    } catch (error) {
      if (queryObservation !== undefined && queryObservation.outcome !== 'completed') {
        queryObservation.outcome = signal?.aborted ? 'cancelled' : 'failed';
        if (queryObservation.outcome === 'failed') {
          const metadata = classifyErrorMetadata(error);
          queryObservation.errorName = metadata.errorName;
          if (metadata.errorCode !== undefined) queryObservation.errorCode = metadata.errorCode;
        }
      }
      if (firstRowsRequest) this.hooks.onFirstRowsResult?.({ status: signal?.aborted ? 'cancelled' : 'failed' });
      if (signal?.aborted) {
        return;
      }
      if (!this.isCurrentIdentity(acceptedIdentity, queryObservation)) return;
      const mismatch = error instanceof JsonlEngineError && (error.code === 'SOURCE_CHANGED' || error.code === 'UNEXPECTED_EOF');
      if (mismatch && request.type === 'GET_ROWS' && signal !== undefined && this.hooks.onInitialSnapshotMismatch !== undefined) {
        const published = await this.hooks.onInitialSnapshotMismatch(summary.snapshot, signal);
        if (queryObservation !== undefined) queryObservation.snapshotRecovery = published ? 'published' : 'not-published';
        if (published || signal.aborted || !this.isCurrentIdentity(acceptedIdentity, queryObservation)) return;
      }
      if (isTransientSourceChange(error)) {
        const handled = await this.hooks.onTransientSourceChange?.();
        if (!this.isCurrentIdentity(acceptedIdentity, queryObservation)) return;
        if (handled === true) {
          await this.postError(
            request,
            acceptedIdentity,
            'SOURCE_UPDATING',
            'The source is still changing; the previous snapshot remains visible while it settles.',
            true,
          );
          return;
        }
      }
      if (!this.isCurrentIdentity(acceptedIdentity, queryObservation)) return;
      if (mismatch || request.type === 'REBUILD_INDEX') {
        await this.postError(request, acceptedIdentity, request.type === 'REBUILD_INDEX' ? 'SNAPSHOT_RELOAD_FAILED' : 'SNAPSHOT_MISMATCH',
          request.type === 'REBUILD_INDEX' ? 'The snapshot could not be reloaded. Try again after the source settles.'
            : 'The source no longer matches this snapshot. Reload the snapshot to read the current file.', true);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.postError(request, acceptedIdentity, 'REQUEST_FAILED', message, true);
    } finally {
      if (signal !== undefined) this.requests.finish(request.requestId, signal);
      if (queryObservation !== undefined) this.finishQueryObservation(queryObservation, signal);
    }
  }

  public async publishPreviewStatus(): Promise<void> {
    if (this.disposed) return;
    const status = this.hooks.getPreviewStatus?.();
    if (status === undefined) return;
    const identity = captureSnapshotIdentity(this.session.getSummary().snapshot);
    await this.postIfCurrent({ requestId: '' }, identity, 'PREVIEW_STATUS', status, 'broadcast');
  }

  public async publishMaterialContext(material: import('@shared/contracts/materials').MaterialView): Promise<boolean> {
    if (this.disposed) return false;
    const identity = captureSnapshotIdentity(this.session.getSummary().snapshot);
    return this.postIfCurrent({ requestId: '' }, identity, 'MATERIAL_CONTEXT', { material }, 'broadcast');
  }

  public async publishWaterfallPreference(snapshot: import('@shared/contracts/waterfall-preference').WaterfallPreferenceSnapshot): Promise<void> {
    if (this.disposed) return;
    const identity = captureSnapshotIdentity(this.session.getSummary().snapshot);
    await this.postIfCurrent({ requestId: '' }, identity, 'WATERFALL_PREFERENCE', snapshot, 'broadcast');
  }

  public async publishSessionsChanged(change?: StudioSessionsChange | void): Promise<void> {
    if (this.disposed) return;
    if (!this.sessionsChanges || !this.isCurrentIdentity(this.sessionsChanges.identity)) this.sessionsChanges = {
      identity: captureSnapshotIdentity(this.session.getSummary().snapshot), pending: undefined, inFlight: undefined, delivery: undefined, flight: undefined,
    };
    this.sessionsChanges.pending = mergeStudioSessionsChangeReason(this.sessionsChanges.pending, studioSessionsChangeReason(change));
    await this.flushSessionsChanged();
  }

  private flushSessionsChanged(): Promise<void> {
    const owner = this.sessionsChanges;
    if (!owner || this.disposed || !this.isCurrentIdentity(owner.identity)) return Promise.resolve();
    if (owner.flight) return owner.flight;
    const current = () => !this.disposed && this.sessionsChanges === owner && this.isCurrentIdentity(owner.identity);
    let failed = false;
    const run = async (): Promise<void> => {
      while (current() && owner.pending) {
        const reason = owner.pending;
        owner.pending = undefined;
        owner.inFlight = reason;
        const retain = (): void => {
          if (current()) owner.pending = mergeStudioSessionsChangeReason(owner.pending, reason);
        };
        try {
          owner.delivery = this.postIfCurrent({ requestId: '' }, owner.identity, 'SESSIONS_CHANGED',
            { version: 1, ...(reason === 'authority' ? {} : { reason }) }, 'broadcast');
          const accepted = await owner.delivery;
          if (!accepted) { failed = true; retain(); return; }
        } catch (error) { failed = true; retain(); throw error; }
        finally { owner.inFlight = undefined; owner.delivery = undefined; }
      }
    };
    const flight = run().finally(() => { owner.flight = undefined; })
      .then(() => { if (!failed && current() && owner.pending) return this.flushSessionsChanged(); });
    owner.flight = flight;
    return flight;
  }

  private sessionsAuthorityPending(): boolean {
    const owner = this.sessionsChanges;
    return owner !== undefined && this.isCurrentIdentity(owner.identity) && (owner.pending === 'authority' || owner.inFlight === 'authority');
  }

  private async flushSessionsAuthority(): Promise<void> {
    const owner = this.sessionsChanges;
    const flight = this.flushSessionsChanged();
    void flight.catch(() => undefined);
    // A later hint may still be draining after the last authority post was admitted.
    while (owner && this.sessionsChanges === owner && this.isCurrentIdentity(owner.identity) && this.sessionsAuthorityPending()) {
      if (!owner.delivery) { await flight; return; }
      if (!await owner.delivery) return;
    }
  }

  public publishNativeDocumentActivation(activation: import('@shared/contracts/native-document-navigation').NativeDocumentActivation,
    isCurrent: () => boolean): Promise<boolean> {
    if (this.disposed || !isCurrent()) return Promise.resolve(false);
    const identity = captureSnapshotIdentity(this.session.getSummary().snapshot);
    return this.postIfCurrent({ requestId: '' }, identity, 'OPEN_NATIVE_DOCUMENT', activation, 'broadcast');
  }

  public publishStudioDrawer(drawer: 'sessions' | 'mcp', isCurrent: () => boolean): Promise<boolean> {
    if (this.disposed || !isCurrent()) return Promise.resolve(false);
    const identity = captureSnapshotIdentity(this.session.getSummary().snapshot);
    const type = drawer === 'mcp' ? 'OPEN_STUDIO_MCP' : 'OPEN_EMBEDDED_SESSIONS';
    return this.postIfCurrent({ requestId: '' }, identity, type, { version: 1 }, 'broadcast');
  }

  /** Same target panel and document identity as the following physical reveal. */
  public async publishSessionsNavigation(presentation: StudioSessionsNavigationPresentation, isCurrent: () => boolean, intentId?: string): Promise<boolean> {
    if (this.disposed || !isCurrent()) return false;
    const identity = captureSnapshotIdentity(this.session.getSummary().snapshot);
    return this.postIfCurrent({ requestId: '' }, identity, 'OPEN_EMBEDDED_SESSIONS', { version: 1, presentation,
      ...(intentId === undefined ? {} : { intentId }) }, 'broadcast');
  }

  public publishResourceNavigation(presentation: StudioResourceNavigationPresentation,
    guard: Pick<PendingRevealIntent, 'intentId' | 'retired' | 'isAuthorized'>): Promise<PresentationOpenResult> {
    if (this.disposed) return Promise.resolve({ kind: 'presentation-only', intentId: guard.intentId, outcome: 'no-view' });
    return this.resourcePresentation.deliver(presentation, guard);
  }

  public dispose(): void {
    this.unsubscribeWaterfall?.();
    this.sessionsChanges = undefined;
    this.resourcePresentation.cancel('cancelled');
    this.invalidateLineage();
    this.hooks.graph?.invalidate();
    this.settleReveal('cancelled');
    this.disposed = true;
    this.requests.cancelAll();
  }

  public cancelActive(): void {
    this.resourcePresentation.cancel('cancelled');
    this.readySequence++;
    this.invalidateLineage();
    this.hooks.graph?.invalidate();
    this.settleReveal('cancelled');
    this.requests.cancelAll();
  }

  private invalidateLineage(): void {
    this.lineage.invalidate();
    if (this.lineageRequestId !== undefined) this.requests.cancel(this.lineageRequestId);
    this.lineageRequestId = undefined;
  }

  private async post<TType extends ExtensionMessage['type']>(
    request: RequestAddress,
    identity: AcceptedRequestIdentity,
    type: TType,
    payload: ExtensionPayload<TType>,
    delivery: HostDeliveryFor<TType>,
  ): Promise<boolean> {
    return this.postEnvelope<TType>(request, identity, type, payload, delivery);
  }

  private async postEnvelope<TType extends ExtensionMessage['type']>(
    request: RequestAddress,
    identity: AcceptedRequestIdentity,
    type: TType,
    payload: ExtensionPayload<TType>,
    delivery: HostDeliveryFor<TType>,
  ): Promise<boolean> {
    const message = createProtocolEnvelope({
      type,
      direction: 'host-to-webview',
      documentId: identity.documentId,
      generation: identity.generation,
      ...(identity.epoch === undefined ? {} : { epoch: identity.epoch }),
      delivery,
      requestId: request.requestId,
      payload,
    }) as unknown as HostExtensionMessage & ExtensionMessageByType[TType];
    return this.channel.postMessage(message);
  }

  private async postIfCurrent<TType extends ExtensionMessage['type']>(
    request: RequestAddress,
    expectedIdentity: AcceptedRequestIdentity,
    type: TType,
    payload: ExtensionPayload<TType>,
    delivery: HostDeliveryFor<TType> = 'reply' as HostDeliveryFor<TType>,
    queryObservation?: QueryObservation,
  ): Promise<boolean> {
    if (!this.isCurrentIdentity(expectedIdentity, queryObservation)) return false;
    // This remains failed only if the existing ROWS post throws/rejects.
    if (queryObservation !== undefined) queryObservation.delivery = 'failed';
    return this.postEnvelope<TType>(request, expectedIdentity, type, payload, delivery);
  }

  private isCurrentIdentity(expectedIdentity: AcceptedRequestIdentity, queryObservation?: QueryObservation): boolean {
    const current = this.session.getSummary().snapshot;
    const mismatch: QueryStaleReason | undefined = current.documentId !== expectedIdentity.documentId ? 'document'
      : current.generation !== expectedIdentity.generation ? 'generation'
        : current.epoch !== expectedIdentity.epoch ? 'epoch' : undefined;
    if (mismatch !== undefined && queryObservation !== undefined && queryObservation.outcome !== 'completed') {
      queryObservation.outcome = 'stale';
      queryObservation.staleReason = mismatch;
    }
    return mismatch === undefined;
  }

  private beginQueryObservation(): QueryObservation | undefined {
    if (this.hooks.onQueryOperation === undefined || this.queryRequestSequence === Number.MAX_SAFE_INTEGER) return undefined;
    const observation: QueryObservation = {
      sequence: ++this.queryRequestSequence, startedAt: performance.now(), outcome: 'failed', delivery: 'skipped',
    };
    this.recordQueryObservation('jsonlview.query.started', { stage: 'get_rows', request_seq: observation.sequence });
    return observation;
  }

  private finishQueryObservation(observation: QueryObservation, signal: AbortSignal | undefined): void {
    this.recordQueryObservation('jsonlview.query.settled', {
      stage: 'get_rows',
      request_seq: observation.sequence,
      outcome: observation.outcome,
      delivery: observation.delivery,
      abort_observed: signal?.aborted ?? false,
      duration_ms: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(performance.now() - observation.startedAt))),
      ...(observation.rows === undefined ? {} : { rows: observation.rows }),
      ...(observation.outcome === 'stale' ? { stale_reason: observation.staleReason! } : {}),
      ...(observation.outcome === 'failed' ? { error_name: observation.errorName ?? 'UnknownError',
        ...(observation.errorCode === undefined ? {} : { error_code: observation.errorCode }),
        ...(observation.snapshotRecovery === undefined ? {} : { snapshot_recovery: observation.snapshotRecovery }) } : {}),
      ...(observation.timing === undefined ? {} : {
        queue_wait_ms: observation.timing.queueWaitMs,
        engine_exec_ms: observation.timing.engineExecMs,
        queue_blocked_by: observation.timing.queueBlockedBy,
        index_work_ms: observation.timing.indexWorkMs,
        read_wait_ms: observation.timing.readWaitMs,
        ...(observation.timing.readCalls === undefined ? {} : { read_calls: observation.timing.readCalls }),
        ...(observation.timing.readBytes === undefined ? {} : { read_bytes: observation.timing.readBytes }),
        ...(observation.timing.readMaxWaitMs === undefined ? {} : { read_max_wait_ms: observation.timing.readMaxWaitMs }),
        parse_ms: observation.timing.parseMs,
        projection_ms: observation.timing.projectionMs,
        snapshot_check_ms: observation.timing.snapshotCheckMs,
      }),
    });
  }

  private recordQueryObservation(
    name: 'jsonlview.query.started' | 'jsonlview.query.settled',
    attributes: Readonly<Record<string, ObservabilityScalar>>,
  ): void {
    try {
      const event = createObservabilityEvent(name, attributes);
      if (event !== undefined) this.hooks.onQueryOperation?.(event);
    } catch {
      // Logging is synchronous, bounded and best-effort; never affect a request.
    }
  }

  private matchesAnalysisIntent(intent: AnalysisIntentV1): boolean {
    const summary = this.session.getSummary();
    return intent.document.documentId === summary.snapshot.documentId
      && intent.document.generation === summary.snapshot.generation
      && intent.document.sourceEpoch === summary.snapshot.epoch
      && intent.profile.id === summary.profileId
      && intent.profile.version === summary.profileVersion
      && (intent.scope === 'current-view' || intent.predicate === undefined);
  }

  private canPublishRebuild(
    requestSequence: number,
    signal: AbortSignal,
    summary: DocumentSummary,
  ): boolean {
    if (this.disposed || signal.aborted || requestSequence !== this.rebuildRequestSequence) return false;
    const current = this.session.getSummary().snapshot;
    return current.documentId === summary.snapshot.documentId
      && current.generation === summary.snapshot.generation
      && current.epoch === summary.snapshot.epoch;
  }

  private async postError(
    request: RequestAddress,
    identity: AcceptedRequestIdentity,
    code: string,
    message: string,
    recoverable: boolean,
  ): Promise<void> {
    await this.channel.postMessage(createProtocolEnvelope({
      type: 'ERROR',
      direction: 'host-to-webview',
      documentId: identity.documentId,
      generation: identity.generation,
      ...(identity.epoch === undefined ? {} : { epoch: identity.epoch }),
      delivery: 'reply',
      requestId: request.requestId,
      payload: { code, message, recoverable },
    }) as HostExtensionMessage);
  }
}

function captureSnapshotIdentity(snapshot: SnapshotIdentity): AcceptedRequestIdentity {
  return Object.freeze({
    documentId: snapshot.documentId,
    generation: snapshot.generation,
    ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }),
  });
}

function querySourceIdentity(snapshot: SnapshotIdentity): import('@shared/contracts/query-dto').QuerySourceIdentityV1 {
  return {
    // The document id is the host-owned opaque source handle. Physical paths
    // remain outside the DTO and are never resolved by the Webview.
    sourceId: snapshot.documentId,
    documentId: snapshot.documentId,
    generation: snapshot.generation,
    ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }),
    fingerprint: snapshot.prefixFingerprint,
  };
}

function sameQuerySourceIdentity(
  left: import('@shared/contracts/query-dto').QuerySourceIdentityV1,
  right: import('@shared/contracts/query-dto').QuerySourceIdentityV1,
): boolean {
  return left.sourceId === right.sourceId
    && left.documentId === right.documentId
    && left.generation === right.generation
    && left.epoch === right.epoch
    && left.fingerprint === right.fingerprint;
}

function isTransientSourceChange(error: unknown): boolean {
  return error instanceof JsonlEngineError
    && (error.code === 'UNEXPECTED_EOF' || (error.code === 'SOURCE_CHANGED' && error.sourceUpdating));
}
