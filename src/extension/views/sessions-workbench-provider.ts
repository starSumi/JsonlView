import { randomBytes, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { isStudioSessionsReply, studioSessionsChangeReason, mergeStudioSessionsChangeReason,
  type StudioSessionsRequest, type StudioSessionsReply, type StudioSessionsChangeReason } from '@shared/contracts/studio-sessions';
import {
  isSessionsWorkbenchCancelMessage,
  isSessionsWorkbenchRequestMessage,
  SESSIONS_WORKBENCH_PROTOCOL_VERSION,
  type SessionsWorkbenchReplyMessage,
  type SessionsWorkbenchStateMessage,
  type SessionsWorkbenchChangedMessage,
} from '@shared/contracts/sessions-workbench';
import type { SessionNavigatorService } from '@experimental/session-navigator/session-navigator-service';
import { getSessionsWorkbenchHtml } from './sessions-workbench-html';
import { StudioReaderAttachments, type StudioReaderActionTarget, type StudioReaderAttachmentPorts } from './studio-reader-attachments';
import { appendOutputLog, type JsonlViewOutputChannel } from '../observability/output-log';
import { isStudioReaderEnvelope } from '@shared/contracts/studio-reader';
import type { ValidatedSessionOpenTarget } from '@experimental/session-navigator/session-navigator-service';
import type { RevealOpenResult } from '@experimental/session-navigator/reveal-intents';
import { isStudioSessionsNavigationPresentation, type StudioSessionsNavigationPresentation } from '@shared/contracts/studio-sessions';

export type EmbeddedSessionsOpenResult = 'opened' | 'no-active-editor' | 'delivery-failed';
export type SessionsWorkbenchOpenResult = 'opened' | 'revealed' | 'unavailable';
export type SessionsOpenRouteResult =
  | { readonly route: 'spa'; readonly result: 'opened' | 'delivery-failed' }
  | { readonly route: 'standalone'; readonly result: SessionsWorkbenchOpenResult };

/** Deprecated command identities retain navigation only, never their former actions. */
export const LEGACY_SESSIONS_NAVIGATION_COMMANDS = [
  'jsonlView.sessionNavigator.collections.create',
  'jsonlView.sessionNavigator.openImportCanvas',
  'jsonlView.sessionNavigator.collections.refresh',
  'jsonlView.sessionNavigator.enable',
  'jsonlView.sessionNavigator.settings',
  'jsonlView.sessionNavigator.addSource',
  'jsonlView.sessionNavigator.authorizeAgent',
  'jsonlView.sessionNavigator.source.files',
  'jsonlView.sessionNavigator.source.folder',
  'jsonlView.sessionNavigator.source.paste',
  'jsonlView.sessionNavigator.source.authorizeDetected',
  'jsonlView.sessionNavigator.sort',
  'jsonlView.sessionNavigator.refresh',
  'jsonlView.sessionNavigator.sortActivity',
  'jsonlView.sessionNavigator.sortCreated',
  'jsonlView.sessionNavigator.sortTitle',
  'jsonlView.sessionNavigator.addSourceFromClipboard',
] as const;

export const SESSIONS_OPEN_COMMANDS = [
  'jsonlView.sessionNavigator.open',
  'jsonlView.sessionNavigator.openSessionsWorkbench',
] as const;

export function registerSessionsNavigationCommands(openSessions: () => Promise<void>): vscode.Disposable[] {
  // Do not inspect or forward arguments: old keybindings/URIs may carry stale
  // native nodes, paths or grants. The current SPA owns fresh selection/action.
  return [...SESSIONS_OPEN_COMMANDS, ...LEGACY_SESSIONS_NAVIGATION_COMMANDS]
    .map(command => vscode.commands.registerCommand(command, () => openSessions()));
}

export async function openSessionsWorkbenchRoute(
  openEmbedded: (isCurrent: () => boolean) => Promise<EmbeddedSessionsOpenResult>,
  openStandalone: () => SessionsWorkbenchOpenResult,
  isCurrent: () => boolean = () => true,
): Promise<SessionsOpenRouteResult | undefined> {
  if (!isCurrent()) return undefined;
  const embedded = await openEmbedded(isCurrent);
  if (!isCurrent()) return undefined;
  if (embedded !== 'no-active-editor') return { route: 'spa', result: embedded };
  return { route: 'standalone', result: openStandalone() };
}

interface OwnedRequest {
  readonly token: object;
  readonly controller: AbortController;
}

const MAX_INFLIGHT_REQUESTS = 32;
const MAX_RETIRED_REQUESTS = 500;

/** Owns one independent Sessions panel and delegates all catalog work to the Navigator. */
export class SessionsWorkbenchProvider implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly navigator: Pick<SessionNavigatorService,
    'handleEmbeddedSessions' | 'attachEmbeddedPanel' | 'setEmbeddedPanelState' | 'detachEmbeddedPanel' | 'onDidChange'>;
  private panel: vscode.WebviewPanel | undefined;
  private generation = '';
  private viewId = '';
  private panelDisposables: vscode.Disposable[] = [];
  private readonly requests = new Map<string, OwnedRequest>();
  private readonly retired = new Set<string>();
  private disposed = false;
  private pendingChange: StudioSessionsChangeReason | undefined;
  private changeFlight: Promise<void> | undefined;
  private changeDelivery: Promise<boolean> | undefined;
  private changeOwner: object | undefined;
  private changeInFlightReason: StudioSessionsChangeReason | undefined;
  private reader: StudioReaderAttachments | undefined;
  private handoff: { readonly lifetime: AbortController; readonly target: ValidatedSessionOpenTarget;
    readonly lease: NonNullable<ReturnType<ValidatedSessionOpenTarget['transferSelection']>>;
    readonly settle: (result: Extract<RevealOpenResult, { kind: 'session-reveal' }> | undefined) => void;
    readonly timer: ReturnType<typeof setTimeout> } | undefined;
  private handoffRunning = false;
  private initialHandoff: StudioSessionsNavigationPresentation | undefined;
  private readonly readerPorts: Pick<StudioReaderAttachmentPorts, 'openDocument' | 'pageSize' | 'hooks' | 'waterfallPreference'> | undefined;
  private readonly output: JsonlViewOutputChannel | undefined;
  private readonly catalogRegistration: vscode.Disposable;

  constructor(context: vscode.ExtensionContext, navigator: Pick<SessionNavigatorService,
    'handleEmbeddedSessions' | 'attachEmbeddedPanel' | 'setEmbeddedPanelState' | 'detachEmbeddedPanel' | 'onDidChange'>,
    readerPorts?: Pick<StudioReaderAttachmentPorts, 'openDocument' | 'pageSize' | 'hooks' | 'waterfallPreference'>, output?: JsonlViewOutputChannel) {
    this.context = context;
    this.navigator = navigator;
    this.readerPorts = readerPorts;
    this.output = output;
    this.catalogRegistration = navigator.onDidChange(change => {
      const reason = studioSessionsChangeReason(change);
      if (reason === 'authority') this.reader?.invalidateAuthority();
      else if (reason !== 'catalog-hint') void this.reader?.validateSource();
      this.pendingChange = mergeStudioSessionsChangeReason(this.pendingChange, reason);
      this.publishChanged();
    });
  }

  open(): SessionsWorkbenchOpenResult {
    if (this.disposed) return 'unavailable';
    if (this.panel !== undefined) {
      this.panel.reveal();
      return 'revealed';
    }
    let panel: vscode.WebviewPanel | undefined;
    try {
      panel = vscode.window.createWebviewPanel('jsonlView.sessionsWorkbench', 'Agent Sessions', vscode.ViewColumn.One, {
        enableScripts: true,
        enableForms: false,
        enableCommandUris: false,
        // Only this singleton retains its bounded shell and one accepted reader.
        // Native custom editors retain their independent document lifecycle.
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
      });
      this.bindPanel(panel);
      return 'opened';
    } catch {
      if (panel !== undefined) {
        this.clearPanel(panel);
        panel.dispose();
      }
      return 'unavailable';
    }
  }
  public get active(): boolean { return !this.disposed && this.panel?.active === true && this.panel.visible; }
  public captureReaderAction(): StudioReaderActionTarget { return this.reader?.captureActionDocument(); }
  /** Transfer a current explicit native session click into the independent Studio owner. */
  public openSession(target: ValidatedSessionOpenTarget): Promise<Extract<RevealOpenResult, { kind: 'session-reveal' }> | undefined> {
    if (this.disposed || !this.readerPorts || !target.isCurrentAndAuthorized()) return Promise.resolve(undefined);
    const lease = target.transferSelection();
    if (!lease) return Promise.resolve(undefined);
    this.handoff?.lifetime.abort();
    this.handoff?.settle(undefined);
    if (this.handoff) { clearTimeout(this.handoff.timer); this.handoff.lease.dispose(); }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.handoff?.lease !== lease) return;
        this.handoff.lifetime.abort(); lease.dispose(); this.handoff.settle(undefined); this.handoff = undefined;
      }, 8000);
      this.handoff = { lifetime: new AbortController(), target, settle: resolve, lease, timer };
      this.initialHandoff = isStudioSessionsNavigationPresentation(target.intent.presentation) ? target.intent.presentation : undefined;
      if (this.open() === 'unavailable') {
        clearTimeout(this.handoff.timer);
        this.handoff.lifetime.abort();
        this.handoff.lease.dispose();
        this.handoff.settle(undefined);
        this.handoff = undefined;
      }
      // Delivery starts from the destination's first owned attention message, after its Webview is READY.
      else void this.flushHandoff();
    });
  }
  private async flushHandoff(): Promise<void> {
    const handoff = this.handoff;
    const reader = this.reader;
    if (!handoff || !reader || this.handoffRunning || !this.panel?.active || !this.panel.visible || !this.destinationReady) return;
    this.handoffRunning = true;
    try {
      const current = () => this.handoff === handoff && !handoff.lifetime.signal.aborted && !this.disposed
        && this.panel?.active === true && this.panel.visible && handoff.lease.isCurrentAndAuthorized();
      if (handoff.target.intent.presentation && current()) {
        const accepted = await this.panel!.webview.postMessage({ protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast',
          type: 'OPEN_EMBEDDED_SESSIONS', documentId: this.viewId, generation: this.generation, requestId: '',
          payload: { version: 1, presentation: handoff.target.intent.presentation } });
        if (!accepted || !current()) { handoff.settle(undefined); return; }
      }
      const result = await this.openReader({ ...handoff.target, signal: handoff.lifetime.signal, isCurrentAndAuthorized: current });
      handoff.settle(result);
    } catch {
      handoff.settle(undefined);
    } finally {
      if (this.handoff === handoff) this.handoff = undefined;
      clearTimeout(handoff.timer);
      handoff.lease.dispose();
      this.handoffRunning = false;
      if (this.handoff) void this.flushHandoff();
    }
  }
  private destinationReady = false;
  private visibilityRevision = 0;

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.catalogRegistration.dispose();
    const panel = this.panel;
    if (panel !== undefined) {
      this.clearPanel(panel);
      panel.dispose();
    }
  }

  private bindPanel(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    this.generation = randomBytes(16).toString('hex');
    this.viewId = `jsonlView.sessions-workbench:${randomUUID()}`;
    const generation = this.generation;
    const viewId = this.viewId;
    this.destinationReady = false;
    if (this.readerPorts) this.reader = new StudioReaderAttachments({ ...this.readerPorts, generation, ...(this.output === undefined ? {} : { output: this.output }),
      canUse: () => this.isPanelCurrent(panel, generation, viewId) && panel.active && panel.visible,
      postMessage: value => panel.webview.postMessage(value) });
    panel.webview.options = {
      enableScripts: true,
      enableForms: false,
      enableCommandUris: false,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
    };
    this.navigator.attachEmbeddedPanel(viewId, panel.active, panel.visible);
    this.panelDisposables.push(
      panel.webview.onDidReceiveMessage((value: unknown) => { void this.handleMessage(panel, generation, viewId, value); }),
      panel.onDidChangeViewState(event => { void this.handleViewState(panel, generation, viewId, event.webviewPanel.active, event.webviewPanel.visible); }),
      panel.onDidDispose(() => this.clearPanel(panel)),
    );
    panel.webview.html = getSessionsWorkbenchHtml(panel.webview, this.context.extensionUri, generation, panel.active, panel.visible, this.initialHandoff);
    this.initialHandoff = undefined;
    this.publishChanged();
  }

  private async handleViewState(panel: vscode.WebviewPanel, generation: string, viewId: string, active: boolean, visible: boolean): Promise<void> {
    if (!this.isPanelCurrent(panel, generation, viewId)) return;
    const visibility = ++this.visibilityRevision;
    this.destinationReady = false;
    this.navigator.setEmbeddedPanelState(viewId, active, visible);
    this.reader?.suspend();
    if (!active || !visible) {
      this.abortRequests();
      if (this.handoff) {
        clearTimeout(this.handoff.timer); this.handoff.lifetime.abort(); this.handoff.lease.dispose();
        this.handoff.settle(undefined); this.handoff = undefined;
      }
    } else if (this.reader) {
      try {
        if (!await panel.webview.postMessage({ type: 'SESSIONS_WORKBENCH_STATE', protocolVersion: SESSIONS_WORKBENCH_PROTOCOL_VERSION, generation, active: false, visible })) return;
      } catch { return; }
      if (!await this.reader.resume()) return;
      if (visibility !== this.visibilityRevision || !this.isPanelCurrent(panel, generation, viewId) || !panel.active || !panel.visible) return;
    }
    const message: SessionsWorkbenchStateMessage = {
      type: 'SESSIONS_WORKBENCH_STATE', protocolVersion: SESSIONS_WORKBENCH_PROTOCOL_VERSION,
      generation, active, visible,
    };
    void (async () => panel.webview.postMessage(message))().catch(() => undefined);
    if (active && visible) this.publishChanged();
  }

  private publishChanged(): Promise<void> {
    const panel = this.panel;
    if (this.changeFlight) return this.changeFlight;
    if (this.disposed || this.pendingChange === undefined || panel === undefined || !panel.active || !panel.visible) return Promise.resolve();
    const generation = this.generation;
    const token = {};
    this.changeOwner = token;
    let failed = false;
    const current = () => this.changeOwner === token && this.panel === panel && this.generation === generation && !this.disposed;
    const run = async (): Promise<void> => {
      while (current() && panel.active && panel.visible && this.pendingChange) {
        const reason = this.pendingChange;
        this.pendingChange = undefined;
        this.changeInFlightReason = reason;
        const message: SessionsWorkbenchChangedMessage = { type: 'SESSIONS_WORKBENCH_CHANGED', protocolVersion: SESSIONS_WORKBENCH_PROTOCOL_VERSION, generation,
          ...(reason === 'authority' ? {} : { reason }) };
        let accepted = false;
        try { this.changeDelivery = Promise.resolve(panel.webview.postMessage(message)); accepted = await this.changeDelivery; }
        catch { /* Retry through the existing owner lifecycle. */ }
        if (!current()) return;
        this.changeDelivery = undefined;
        this.changeInFlightReason = undefined;
        if (!accepted) { failed = true; this.pendingChange = mergeStudioSessionsChangeReason(this.pendingChange, reason); return; }
      }
    };
    const flight = run().finally(() => {
      if (this.changeOwner === token) { this.changeFlight = undefined; this.changeDelivery = undefined; this.changeInFlightReason = undefined; this.changeOwner = undefined; }
    }).then(() => { if (!failed && currentPanel() && this.pendingChange) return this.publishChanged(); });
    const currentPanel = () => this.panel === panel && this.generation === generation && !this.disposed;
    this.changeFlight = flight;
    return flight;
  }

  private async openReader(target: ValidatedSessionOpenTarget): ReturnType<StudioReaderAttachments['open']> {
    const reader = this.reader;
    const panel = this.panel;
    const generation = this.generation;
    const authorityPending = () => this.pendingChange === 'authority' || this.changeInFlightReason === 'authority';
    if (authorityPending()) {
      const flight = this.publishChanged();
      while (this.panel === panel && this.generation === generation && !this.disposed && authorityPending()) {
        const delivery = this.changeDelivery;
        if (!delivery) { await flight; break; }
        try { if (!await delivery) break; } catch { break; }
      }
      if (authorityPending()) return undefined;
    }
    if (!reader || this.reader !== reader || this.panel !== panel || this.generation !== generation || !target.isCurrentAndAuthorized()) return undefined;
    return reader.open(target);
  }

  private async handleMessage(panel: vscode.WebviewPanel, generation: string, viewId: string, value: unknown): Promise<void> {
    if (isStudioReaderEnvelope(value)) {
      if (this.isPanelCurrent(panel, generation, viewId)) await this.reader?.handleMessage(value);
      return;
    }
    if (!this.isPanelCurrent(panel, generation, viewId)) return;
    if (isSessionsWorkbenchCancelMessage(value)) {
      if (value.generation !== generation) return;
      const pending = this.requests.get(value.requestId);
      if (!pending) return;
      this.requests.delete(value.requestId);
      this.retire(value.requestId);
      pending.controller.abort();
      return;
    }
    if (!panel.active || !panel.visible || !isSessionsWorkbenchRequestMessage(value) || value.generation !== generation
      || this.requests.size >= MAX_INFLIGHT_REQUESTS || this.requests.has(value.requestId) || this.retired.has(value.requestId)) return;
    const request = value.payload;
    const token = {};
    const controller = new AbortController();
    this.requests.set(value.requestId, { token, controller });
    const current = (): boolean => this.isPanelCurrent(panel, generation, viewId) && panel.active && panel.visible
      && !controller.signal.aborted && this.requests.get(value.requestId)?.token === token;
    try {
      let reply: StudioSessionsReply;
      try {
        reply = await this.navigator.handleEmbeddedSessions(viewId, value.payload, controller.signal, current,
          this.reader === undefined ? undefined : target => this.openReader(target));
        if (value.payload.type === 'attention' && value.payload.active && current()) {
          this.destinationReady = true;
          void this.flushHandoff();
        }
      } catch {
        reply = { version: 1, revision: value.payload.revision, type: 'done', outcome: 'failed' };
      }
      if (!isStudioSessionsReply(reply)) reply = { version: 1, revision: value.payload.revision, type: 'done', outcome: 'failed' };
      if (request.type === 'load-more' && reply.type === 'done') {
        try { appendOutputLog(this.output, 'studio-page-restore', reply.outcome); } catch { /* Logging cannot change request completion. */ }
      }
      if (!current()) return;
      const response: SessionsWorkbenchReplyMessage = {
        type: 'SESSIONS_WORKBENCH_REPLY', protocolVersion: SESSIONS_WORKBENCH_PROTOCOL_VERSION,
        generation, requestId: value.requestId, payload: reply,
      };
      await panel.webview.postMessage(response);
    } catch {
      // Closing or hiding a workbench must not surface a stale delivery failure.
    } finally {
      if (this.requests.get(value.requestId)?.token === token) {
        this.requests.delete(value.requestId);
        this.retire(value.requestId);
      }
    }
  }

  private isPanelCurrent(panel: vscode.WebviewPanel, generation: string, viewId: string): boolean {
    return !this.disposed && this.panel === panel && this.generation === generation && this.viewId === viewId;
  }

  private abortRequests(): void {
    for (const [requestId, request] of this.requests) {
      request.controller.abort();
      this.retire(requestId);
    }
    this.requests.clear();
  }

  private retire(requestId: string): void {
    this.retired.add(requestId);
    if (this.retired.size > MAX_RETIRED_REQUESTS) this.retired.delete(this.retired.values().next().value!);
  }

  private clearPanel(panel: vscode.WebviewPanel): void {
    if (this.panel !== panel) return;
    this.pendingChange = undefined;
    this.changeFlight = undefined;
    this.changeDelivery = undefined;
    this.changeOwner = undefined;
    this.changeInFlightReason = undefined;
    const viewId = this.viewId;
    this.handoff?.lifetime.abort();
    this.handoff?.settle(undefined);
    if (this.handoff) { clearTimeout(this.handoff.timer); this.handoff.lease.dispose(); }
    this.handoff = undefined;
    this.reader?.dispose();
    this.reader = undefined;
    this.panel = undefined;
    this.generation = '';
    this.viewId = '';
    this.abortRequests();
    this.retired.clear();
    for (const disposable of this.panelDisposables.splice(0)) disposable.dispose();
    this.navigator.detachEmbeddedPanel(viewId);
  }
}
