import { basename, dirname } from 'node:path';
import { stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { PendingPresentationIntent, PendingRevealIntent, PendingSessionRevealIntent, PresentationOpenResult } from '@experimental/session-navigator/reveal-intents';
import type { StudioNavigationBootstrap } from '@shared/contracts/studio-sessions';
import type { RevealResult, RevealRowTarget } from '@shared/protocol/reveal';
import { createProtocolEnvelope } from '@shared/transport';
import type { DocumentSummary, ExtensionMessage, HostBroadcastMessageType } from '@shared/types';
import type { ExactSnapshotIndexCache, SourceRefreshResult } from '../engine';
import type { MessageChannel } from './document-controller';
import { readDocumentExecutionOptions, readMachineExecutionPolicy } from './execution-policy-configuration';
import { shouldAutoFollow } from './follow/policy';
import {
  FollowRecoveryCoordinator,
  isTransientFileLockError,
  postMessageBestEffort,
  shouldNotifyFollowRecovery,
  type FollowRecoveryIdentity,
  type FollowRecoveryProbe,
} from './follow/recovery';
import { IntegratedJsonlSession, type DatasetDetectionReceipt } from './integrated-session/integrated-session';
import { logLifecycleFailure } from './observability/lifecycle-failure';
import { createCausalLifecycleTrace, type CausalLifecycleTrace } from './observability/observability-contract';
import { appendExecutionPolicyTrace, appendOutputLog, createOutputLogObservabilitySink, type JsonlViewOutputChannel } from './observability/output-log';
import { summaryIdentityMatches } from './summary-identity';

const SOURCE_RECONCILE_DELAY_MS = 150;

export class JsonlViewDocument implements vscode.CustomDocument {
  private readonly readerChannels = new Set<MessageChannel>();
  public readonly uri: vscode.Uri;
  public readonly session: IntegratedJsonlSession;
  private readonly panels = new Set<vscode.WebviewPanel>();
  private readonly disposables: vscode.Disposable[] = [];
  private reconcileTimer: NodeJS.Timeout | undefined;
  private reconciling = false;
  private reconcilePending = false;
  private disposed = false;
  private readonly closedListeners = new Set<() => void>();
  private publishedProfileId: string;
  private publishedProfileVersion: string | undefined;
  private publishedProfileEpoch: number | undefined;
  private pendingReveal: PendingRevealIntent | undefined;
  private pendingRevealPreparers: Set<() => void> | undefined;
  private revealHandler: ((target: RevealRowTarget, intent: PendingSessionRevealIntent) => Promise<RevealResult>) | undefined;
  private presentationHandler: ((intent: PendingPresentationIntent) => Promise<PresentationOpenResult>) | undefined;
  private revealDeliveryReady: (() => boolean) | undefined;
  private readonly recovery: FollowRecoveryCoordinator;
  private readonly followModeRegistration: { dispose(): void };
  private readonly getOutput: () => JsonlViewOutputChannel | undefined;
  /** One bounded source-to-Webview trace for the active recovery attempt. */
  private recoveryTrace: CausalLifecycleTrace | undefined;

  private constructor(
    uri: vscode.Uri,
    session: IntegratedJsonlSession,
    getOutput: () => JsonlViewOutputChannel | undefined = () => undefined,
  ) {
    this.uri = uri;
    this.session = session;
    this.getOutput = getOutput;
    this.publishedProfileId = session.getSummary().profileId;
    this.publishedProfileVersion = session.getSummary().profileVersion;
    this.publishedProfileEpoch = session.getSummary().profileEpoch;
    this.recovery = new FollowRecoveryCoordinator({
      getExpectedIdentity: () => followIdentity(this.session.getSummary()),
      isExpectedIdentityCurrent: (expected) => this.isExpectedIdentityCurrent(expected),
      probe: (signal) => this.probeSource(signal),
      rebuildStable: (expected, signal) => this.session.rebuildStable(expected, signal),
      publish: async (summary) => {
        appendOutputLog(this.getOutput(), 'snapshot-published', `mode=${this.session.followMode ? 'follow' : 'normal'} reason=stable`);
        const published = await this.publishRecovered(summary);
        const trace = this.recoveryTrace;
        if (trace !== undefined) {
          trace.record('snapshot_publish', published.published ? 'published' : 'stale');
          if (published.published) trace.record('webview_delivery', published.delivered ? 'delivered' : 'failed');
          this.recoveryTrace = undefined;
        }
      },
      invalidate: async (reason, expected) => {
        if (expected === undefined || !this.isExpectedIdentityCurrent(expected)) return;
        appendOutputLog(this.getOutput(), 'recovery-decision', `mode=${this.session.followMode ? 'follow' : 'normal'} action=invalidate reason=${reason}`);
        // A terminal recovery does not publish a new snapshot. Retire its
        // partial trace so a later attempt starts with a fresh causal root.
        this.recoveryTrace = undefined;
        // In the regular (non-follow) view, an unknown classification usually
        // means the writer is still changing metadata. Retain the old
        // generation and let the watcher schedule another bounded attempt;
        // only destructive source transitions become a user-visible barrier.
        if (!this.session.followMode && reason === 'unknown') {
          this.recovery.reset();
          this.scheduleReconcile();
          return Promise.resolve();
        }
        await this.broadcast(expected, 'SOURCE_INVALIDATED', { reason });
      },
      report: async (message, expected) => {
        if (expected === undefined || !this.isExpectedIdentityCurrent(expected)) return;
        if (!this.session.followMode) {
          this.recovery.reset();
          this.scheduleReconcile();
          return Promise.resolve();
        }
        await this.broadcast(expected, 'ERROR', {
          code: 'FOLLOW_RECOVERY_STOPPED',
          message,
          recoverable: true,
        });
      },
      scheduleReconcile: () => this.scheduleReconcile(),
    });
    this.followModeRegistration = {
      dispose: session.onFollowMode((enabled) => {
        this.recoveryTrace = undefined;
        if (enabled) this.recovery.reset();
        else this.recovery.cancel();
      }),
    };
    const directory = vscode.Uri.file(dirname(uri.fsPath));
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(directory, basename(uri.fsPath)),
      false,
      false,
      false,
    );
    this.disposables.push(
      watcher,
      watcher.onDidChange(() => this.scheduleReconcile()),
      watcher.onDidCreate(() => this.scheduleReconcile()),
      watcher.onDidDelete(() => this.scheduleReconcile()),
      { dispose: session.onProgress((summary) => this.handleProgress(summary)) },
      this.followModeRegistration,
    );
  }

  public static async create(
    uri: vscode.Uri,
    token: vscode.CancellationToken,
    onBackgroundIndexError?: (error: unknown) => void,
    onDatasetDetection?: (receipt: DatasetDetectionReceipt) => void,
    exactSnapshotIndex?: ExactSnapshotIndexCache,
    getOutput?: () => JsonlViewOutputChannel | undefined,
  ): Promise<JsonlViewDocument> {
    if (uri.scheme !== 'file') {
      throw new Error('JsonlView currently requires a file-backed JSONL or NDJSON resource.');
    }
    const machineConfiguration = vscode.workspace.getConfiguration();
    const { mode, policy } = readMachineExecutionPolicy(key => machineConfiguration.inspect(key));
    const configuration = vscode.workspace.getConfiguration(undefined, uri);
    const options = readDocumentExecutionOptions(policy, key => configuration.inspect(key));
    const session = await IntegratedJsonlSession.open(uri.fsPath, {
      uri: uri.toString(),
      ...options,
      ...(onBackgroundIndexError === undefined ? {} : { onBackgroundIndexError }),
      ...(onDatasetDetection === undefined ? {} : { onDatasetDetection }),
      ...(exactSnapshotIndex === undefined ? {} : { exactSnapshotIndex }),
    }, cancellationSignal(token));
    if (token.isCancellationRequested) {
      await session.dispose();
      throw new vscode.CancellationError();
    }
    appendExecutionPolicyTrace(getOutput?.(), policy.policyTrace, mode, options);
    return new JsonlViewDocument(uri, session, getOutput);
  }

  public addPanel(panel: vscode.WebviewPanel): vscode.Disposable {
    this.panels.add(panel);
    return { dispose: () => this.panels.delete(panel) };
  }
  public addMessageChannel(channel: MessageChannel): vscode.Disposable {
    this.readerChannels.add(channel);
    return { dispose: () => this.readerChannels.delete(channel) };
  }

  public get hasPanels(): boolean {
    return this.panels.size > 0;
  }

  public whenDisposed(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise(resolve => this.closedListeners.add(resolve));
  }

  public async rebuild(isAuthorized?: () => boolean): Promise<void> {
    if (isAuthorized?.() === false) return;
    this.resetRecovery();
    const summary = await this.session.rebuild(new AbortController().signal, isAuthorized);
    await this.broadcast(summary.snapshot, 'OPENED', summary);
  }

  public resetRecovery(): void {
    this.recoveryTrace = undefined;
    this.recovery.reset();
  }

  public async recoverInitialSnapshot(snapshot: DocumentSummary['snapshot'], signal: AbortSignal, isAuthorized: () => boolean): Promise<boolean> {
    const current = this.session.getSummary();
    if (!this.isPublicationIdentityCurrent(capturePublicationIdentity(snapshot))) return false;
    const recovery = this.session.rebaselineSnapshot(followIdentity(current), signal, () => !this.disposed && isAuthorized());
    if (recovery === undefined) return false;
    const trace = this.beginLifecycleTrace('unknown');
    trace.record('recovery_decision', 'rebuild');
    let rebuilt: DocumentSummary;
    try {
      rebuilt = await recovery;
    } catch {
      trace.record('snapshot_publish', 'failed');
      trace.record('webview_delivery', 'skipped');
      return false;
    }
    const published = await this.publishRecovered(rebuilt);
    trace.record('snapshot_publish', published.published ? 'published' : 'stale');
    trace.record('webview_delivery', published.published ? (published.delivered ? 'delivered' : 'failed') : 'skipped');
    return published.published;
  }

  public publishNavigatorVisibility(visible: boolean): Promise<boolean> {
    return this.broadcast(this.session.getSummary().snapshot, 'NAVIGATOR_VISIBILITY', { visible });
  }

  public publishEmbeddedSessions(isCurrent: () => boolean = () => true): Promise<boolean> {
    if (!isCurrent()) return Promise.resolve(false);
    return this.broadcast(this.session.getSummary().snapshot, 'OPEN_EMBEDDED_SESSIONS', { version: 1 }, undefined, isCurrent);
  }
  public publishStudioMcp(): Promise<boolean> {
    return this.broadcast(this.session.getSummary().snapshot, 'OPEN_STUDIO_MCP', { version: 1 });
  }
  public publishStudioMcpChanged(change: import('@shared/contracts/studio-mcp').StudioMcpChanged): Promise<boolean> {
    return this.broadcast(this.session.getSummary().snapshot, 'STUDIO_MCP_CHANGED', change);
  }

  /** Schedule the same bounded recovery used by watcher hints. */
  public async notifyTransientSourceChange(): Promise<boolean> {
    if (this.disposed) return false;
    const identity = capturePublicationIdentity(this.session.getSummary().snapshot);
    let refresh: SourceRefreshResult;
    try {
      refresh = await this.session.classifyRefresh();
    } catch {
      return false;
    }
    if (!this.isPublicationIdentityCurrent(identity)) return false;
    if (refresh.kind !== 'unknown' && refresh.kind !== 'append') return false;
    if (!this.session.followMode) {
      // A normal view never adopts a candidate generation in the background.
      // Keep its old snapshot mounted and expose a verified append as the
      // explicit Rebuild boundary. Unknown metadata remains transient so the
      // controller can retry without turning an in-flight write into a hard
      // failure; the watcher will classify it on the next pass.
      if (refresh.kind === 'append') {
        // A verified append is an explicit Rebuild boundary in the normal
        // view. Retire any unknown recovery that was waiting on the same
        // write so it cannot later auto-publish over this decision.
        this.recovery.cancel();
        this.recoveryTrace = undefined;
        const trace = this.beginLifecycleTrace(refresh.kind);
        trace.record('recovery_decision', 'invalidate');
        trace.record('snapshot_publish', 'invalidate');
        appendOutputLog(this.getOutput(), 'recovery-decision', 'mode=normal action=source-invalidated reason=append');
        appendOutputLog(this.getOutput(), 'source-invalidated', 'reason=append');
        const delivered = await this.broadcast(identity, 'SOURCE_INVALIDATED', { reason: 'append' });
        trace.record('webview_delivery', delivered ? 'delivered' : 'failed');
      } else {
        // Unknown metadata is a transient read barrier in a normal view. Do
        // not start FollowRecoveryCoordinator here: its stable candidate
        // path adopts a new generation, which would silently replace the
        // snapshot while the user is inspecting a detail drawer. The caller
        // receives SOURCE_UPDATING and owns the bounded retry; Rebuild remains
        // the explicit adoption boundary.
        appendOutputLog(this.getOutput(), 'recovery-decision', 'mode=normal action=defer reason=unknown');
        this.scheduleReconcile();
      }
      return true;
    }
    this.beginRecoveryTrace(refresh.kind);
    appendOutputLog(this.getOutput(), 'recovery-decision', `mode=follow action=recover reason=${refresh.kind}`);
    this.recovery.notifyUnknown();
    return true;
  }

  public setPendingReveal(intent: PendingRevealIntent): void {
    this.pendingReveal = intent;
    intent.retired.addEventListener('abort', () => {
      if (this.pendingReveal === intent) this.pendingReveal = undefined;
      this.preparePendingReveal();
    }, { once: true });
    this.preparePendingReveal();
    void this.flushPendingReveal();
  }

  private preparePendingReveal(): void {
    for (const prepare of this.pendingRevealPreparers ?? []) prepare();
  }

  public onPendingReveal(prepare: () => void): vscode.Disposable {
    this.pendingRevealPreparers ??= new Set();
    this.pendingRevealPreparers.add(prepare);
    return { dispose: () => this.pendingRevealPreparers?.delete(prepare) };
  }

  public initialSessionNavigation(): StudioNavigationBootstrap | undefined {
    const intent = this.pendingReveal;
    if (intent?.presentation === undefined || !intent.isAuthorized()) return undefined;
    const snapshot = this.session.getSummary().snapshot;
    if (intent.presentation.section === 'document') return { intentId: intent.intentId, expiresAt: intent.expiresAt,
      documentId: snapshot.documentId, generation: snapshot.generation, ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }),
      presentation: { section: 'document', leftPaneWidth: intent.presentation.leftPaneWidth }, resourcePending: true };
    const { section, scope, leftPaneWidth } = intent.presentation;
    return { intentId: intent.intentId, expiresAt: intent.expiresAt, documentId: snapshot.documentId,
      generation: snapshot.generation, ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }),
      presentation: { section, scope, leftPaneWidth }, ...(intent.presentation.tree === undefined ? {} : { treePending: true }) };
  }

  public async flushPendingReveal(handler?: (target: RevealRowTarget, intent: PendingSessionRevealIntent) => Promise<RevealResult>, canDeliver?: () => boolean,
    presentationHandler?: (intent: PendingPresentationIntent) => Promise<PresentationOpenResult>): Promise<void> {
    if (handler !== undefined) { this.revealHandler = handler; this.revealDeliveryReady = canDeliver; }
    if (presentationHandler !== undefined) this.presentationHandler = presentationHandler;
    const intent = this.pendingReveal;
    if (intent === undefined || this.revealDeliveryReady?.() === false) return;
    if (intent.kind === 'presentation-only') {
      if (this.presentationHandler === undefined) return;
      this.pendingReveal = undefined;
      if (!intent.isAuthorized()) { intent.complete({ kind: 'presentation-only', intentId: intent.intentId, outcome: 'unauthorized' }); return; }
      const result = await this.presentationHandler(intent);
      intent.complete(result.outcome === 'accepted' && !intent.isAuthorized() ? { ...result, outcome: 'unauthorized' } : result);
      return;
    }
    if (this.revealHandler === undefined) return;
    this.pendingReveal = undefined;
    const current = { ...this.session.getSummary().snapshot };
    const target = {
      sourceId: intent.sourceId,
      nativeId: intent.nativeId,
      anchorOrdinal: intent.anchorOrdinal,
    };
    if (!intent.isAuthorized()) {
      intent.complete({ outcome: 'unauthorized', documentId: current.documentId, generation: current.generation,
        ...(current.epoch === undefined ? {} : { epoch: current.epoch }), requestId: '', anchorOrdinal: intent.anchorOrdinal });
      return;
    }
    const result = await this.revealHandler(target, intent);
    intent.complete(result.outcome === 'shown' && !intent.isAuthorized() ? { ...result, outcome: 'unauthorized' } : result);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const resolveClosed of this.closedListeners) resolveClosed();
    this.closedListeners.clear();
    this.revealHandler = undefined;
    this.presentationHandler = undefined;
    if (this.pendingReveal?.kind === 'presentation-only') this.pendingReveal.complete({ kind: 'presentation-only', intentId: this.pendingReveal.intentId, outcome: 'cancelled' });
    this.revealDeliveryReady = undefined;
    if (this.reconcileTimer !== undefined) clearTimeout(this.reconcileTimer);
    this.recovery.dispose();
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    this.panels.clear();
    this.readerChannels.clear();
    void this.session.dispose();
  }

  private scheduleReconcile(): void {
    if (this.disposed) return;
    if (this.reconciling) {
      this.reconcilePending = true;
      return;
    }
    if (this.reconcileTimer !== undefined) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = undefined;
      void this.reconcileSource();
    }, SOURCE_RECONCILE_DELAY_MS);
  }

  private async reconcileSource(): Promise<void> {
    if (this.disposed || this.reconciling) return;
    this.reconciling = true;
    const identity = capturePublicationIdentity(this.session.getSummary().snapshot);
    try {
      const refresh = await this.session.classifyRefresh();
      if (!this.isPublicationIdentityCurrent(identity)) return;
      appendOutputLog(this.getOutput(), 'source-classified', `mode=${this.session.followMode ? 'follow' : 'normal'} kind=${refresh.kind}`);
      if (refresh.kind === 'unchanged') return;
      if (!this.session.followMode && refresh.kind === 'unknown') {
        // A normal view never auto-adopts an unclassified source transition.
        // Keep the current snapshot mounted and wait for a later watcher hint
        // or an explicit Rebuild instead of polling or publishing OPENED.
        if (this.recovery.isRunning) {
          this.recovery.cancel();
          this.recoveryTrace = undefined;
        }
        appendOutputLog(this.getOutput(), 'recovery-decision', 'mode=normal action=defer reason=unknown');
        return;
      }
      if (shouldNotifyFollowRecovery(this.session.followMode, this.recovery.isRunning, refresh.kind)) {
        this.beginRecoveryTrace(refresh.kind);
        this.recovery.notifyUnknown();
        return;
      }
      if (this.session.followMode && shouldAutoFollow(refresh.kind)) {
        const trace = this.beginLifecycleTrace(refresh.kind);
        trace.record('recovery_decision', 'rebuild');
        const summary = await this.session.rebuild(new AbortController().signal);
        trace.record('snapshot_publish', 'published');
        const delivered = await this.broadcast(summary.snapshot, 'OPENED', summary);
        trace.record('webview_delivery', delivered ? 'delivered' : 'failed');
        return;
      }
      if (this.recovery.isRunning) {
        this.recovery.cancel();
        this.recoveryTrace = undefined;
      }
      const trace = this.beginLifecycleTrace(refresh.kind);
      trace.record('recovery_decision', 'invalidate');
      appendOutputLog(this.getOutput(), 'source-invalidated', `reason=${refresh.kind}`);
      trace.record('snapshot_publish', 'invalidate');
      const delivered = await this.broadcast(identity, 'SOURCE_INVALIDATED', { reason: refresh.kind });
      trace.record('webview_delivery', delivered ? 'delivered' : 'failed');
    } catch (error) {
      logLifecycleFailure(this.getOutput(), 'source_reconcile', error);
      await this.broadcast(identity, 'ERROR', {
        code: 'SOURCE_RECONCILE_FAILED',
        message: error instanceof Error ? error.message : String(error),
        recoverable: true,
      });
    } finally {
      this.reconciling = false;
      if (this.reconcilePending) {
        this.reconcilePending = false;
        this.scheduleReconcile();
      }
    }
  }

  private async handleProgress(summary: DocumentSummary): Promise<void> {
    const identity = capturePublicationIdentity(summary.snapshot);
    // Profile publication is itself a valid transition. Gate the incoming
    // snapshot tuple first, then recheck the full summary after delivery so a
    // concurrent epoch/profile change cannot publish the follow-up progress.
    if (this.disposed || !this.isPublicationIdentityCurrent(identity)) return;
    if (summary.profileId !== this.publishedProfileId || summary.profileVersion !== this.publishedProfileVersion
      || summary.profileEpoch !== this.publishedProfileEpoch) {
      this.publishedProfileId = summary.profileId;
      this.publishedProfileVersion = summary.profileVersion;
      this.publishedProfileEpoch = summary.profileEpoch;
      await this.broadcast(identity, 'PROFILE_CHANGED', {
        profileId: summary.profileId,
        ...(summary.profileVersion === undefined ? {} : { profileVersion: summary.profileVersion }),
        ...(summary.profileEpoch === undefined ? {} : { profileEpoch: summary.profileEpoch }),
        columns: [...this.session.getProfileColumns()],
      });
    }
    if (this.disposed || !summaryIdentityMatches(summary, this.session.getSummary())) return;
    await this.broadcast(identity, 'INDEX_PROGRESS', summary, summary);
  }

  private isExpectedIdentityCurrent(expected: FollowRecoveryIdentity): boolean {
    if (this.disposed) return false;
    const snapshot = this.session.getSummary().snapshot;
    return snapshot.documentId === expected.documentId
      && snapshot.uri === expected.uri
      && snapshot.generation === expected.generation
      && snapshot.epoch === expected.epoch
      && snapshot.sizeBytes === expected.sizeBytes
      && snapshot.device === expected.device
      && snapshot.inode === expected.inode;
  }

  private async probeSource(signal: AbortSignal): Promise<FollowRecoveryProbe> {
    if (signal.aborted) throw new Error('Follow recovery was cancelled.');
    const current = { ...this.session.getSummary().snapshot };
    try {
      const metadata = await stat(this.uri.fsPath, { bigint: true });
      if (signal.aborted) throw new Error('Follow recovery was cancelled.');
      if (!metadata.isFile()) return { kind: 'not_file' };
      return {
        kind: 'present',
        identity: {
          documentId: current.documentId,
          uri: current.uri,
          generation: current.generation,
          ...(current.epoch === undefined ? {} : { epoch: current.epoch }),
          sizeBytes: metadata.size.toString(),
          ...(metadata.dev === 0n ? {} : { device: metadata.dev.toString() }),
          ...(metadata.ino === 0n ? {} : { inode: metadata.ino.toString() }),
        },
        sizeBytes: metadata.size,
        mtimeNs: metadata.mtimeNs,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      if (isNodeError(error) && error.code === 'ENOENT') return { kind: 'missing' };
      return {
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
        // Sharing/ACL races on Windows can report EACCES/EPERM while the
        // writer is rotating the file. The coordinator's bounded retry cap
        // handles both transient locks and persistent permission failures.
        retryable: true,
        ...(isTransientFileLockError(error) ? { message: `transient file lock: ${error instanceof Error ? error.message : String(error)}` } : {}),
      };
    }
  }

  private async publishRecovered(summary: DocumentSummary): Promise<{ published: boolean; delivered: boolean }> {
    if (this.disposed) return { published: false, delivered: false };
    const identity = capturePublicationIdentity(summary.snapshot);
    if (!this.isPublicationIdentityCurrent(identity)) return { published: false, delivered: false };
    return { published: true, delivered: await this.broadcast(identity, 'OPENED', summary) };
  }

  private beginLifecycleTrace(kind: SourceRefreshResult['kind']): CausalLifecycleTrace {
    const trace = createCausalLifecycleTrace(createOutputLogObservabilitySink(this.getOutput()));
    trace.record('source_classification', kind);
    return trace;
  }

  private beginRecoveryTrace(kind: SourceRefreshResult['kind']): void {
    if (this.recoveryTrace !== undefined && !this.recoveryTrace.complete) return;
    const trace = this.beginLifecycleTrace(kind);
    trace.record('recovery_decision', 'retry');
    this.recoveryTrace = trace;
  }

  private async broadcast<TType extends HostBroadcastMessageType>(
    identity: PublicationIdentity,
    type: TType,
    payload: Extract<ExtensionMessage, { type: TType }>['payload'],
    expectedSummary?: DocumentSummary,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> {
    const captured = capturePublicationIdentity(identity);
    if (!isCurrent() || this.disposed || !this.isPublicationIdentityCurrent(captured)) return false;
    if (expectedSummary !== undefined && !summaryIdentityMatches(expectedSummary, this.session.getSummary())) return false;
    if (type === 'OPENED' || type === 'SOURCE_INVALIDATED') {
      appendOutputLog(this.getOutput(), 'webview-lifecycle', `type=${type} panels=${String(this.panels.size)}`);
    }
    const message = createProtocolEnvelope({
      type,
      direction: 'host-to-webview',
      documentId: captured.documentId,
      generation: captured.generation,
      ...(captured.epoch === undefined ? {} : { epoch: captured.epoch }),
      delivery: 'broadcast',
      requestId: '',
      payload,
    }) as unknown as Extract<ExtensionMessage, { type: TType }> & { delivery: 'broadcast' };
    return postMessageBestEffort(
      [...[...this.panels].map(panel => panel.webview), ...this.readerChannels].map(channel => ({ postMessage: (value: typeof message) => {
        if (!isCurrent() || this.disposed || !this.isPublicationIdentityCurrent(captured)
          || (expectedSummary !== undefined && !summaryIdentityMatches(expectedSummary, this.session.getSummary()))) return Promise.resolve(false);
        return channel.postMessage(value);
      } })),
      message,
      (error) => {
        // A panel can disappear between snapshot adoption and delivery. Keep
        // the successful generation authoritative while retaining a bounded
        // diagnostic for the disposed/failed recipient.
        logLifecycleFailure(this.getOutput(), 'webview_delivery', error, (line) => console.warn(line));
      },
    );
  }

  private isPublicationIdentityCurrent(identity: PublicationIdentity): boolean {
    if (this.disposed) return false;
    const current = this.session.getSummary().snapshot;
    return current.documentId === identity.documentId && current.generation === identity.generation && current.epoch === identity.epoch;
  }
}

type PublicationIdentity = Pick<DocumentSummary['snapshot'], 'documentId' | 'generation' | 'epoch'>;

function capturePublicationIdentity(snapshot: PublicationIdentity): Readonly<PublicationIdentity> {
  return Object.freeze({ documentId: snapshot.documentId, generation: snapshot.generation,
    ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }) });
}

function followIdentity(summary: DocumentSummary): FollowRecoveryIdentity {
  const snapshot = summary.snapshot;
  return {
    documentId: snapshot.documentId,
    uri: snapshot.uri,
    generation: snapshot.generation,
    ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }),
    sizeBytes: snapshot.sizeBytes,
    ...(snapshot.device === undefined ? {} : { device: snapshot.device }),
    ...(snapshot.inode === undefined ? {} : { inode: snapshot.inode }),
  };
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function cancellationSignal(token: vscode.CancellationToken): AbortSignal {
  const controller = new AbortController();
  if (token.isCancellationRequested) controller.abort();
  token.onCancellationRequested(() => controller.abort());
  return controller.signal;
}
