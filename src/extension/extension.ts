import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { exportOpenRawJsonl } from './raw-export/open-jsonl';
import { NativeRawExports, type NativeRawExportSource } from './raw-export/native-exports';
import { RawJsonlExportError, type RawJsonlExportResult } from './raw-export/jsonl';
import { readerActionAuthorized, selectReaderActionTarget, studioReaderViewBinding, type ReaderActionOwners, type StudioActionDocument } from './views/reader-action-target';
import * as vscode from 'vscode';
import { findExtensionContributionConflict } from './extension-conflicts';
import type { DocumentSummary } from '@shared/types';
import { RECORD_PAGE_LIMITS } from '@shared/record-page-limits';
import type { MaterialSelectionMessage } from '@shared/contracts/materials';
import { DocumentController } from './document-controller';
import { JsonlViewDocument } from './jsonl-view-document';
import { isStudioReaderEnvelope } from '@shared/contracts/studio-reader';
import { studioSessionsChangeReason } from '@shared/contracts/studio-sessions';
import { getWaterfallPreferenceOwner } from './waterfall-preference';
import { readOperationsConfiguration } from './operations-configuration';
import { EXECUTION_POLICY_SETTING, readHostExecutionPolicy } from './execution-policy-configuration';
import { DocumentGraphController } from './document-graph';
import type { ExactSnapshotIndexCache } from '../engine';
import { createLocalExactSnapshotIndex } from '../infrastructure/navigator/local-exact-snapshot-index';
import { getWebviewHtml } from './webview-html';
import { NativeDocumentNavigation } from './views/native-document-navigation';
import { MCP_NAVIGATION_CAPABILITY, RevealIntentRegistry } from '../experimental';
import type { RevealResult } from '@shared/protocol/reveal';
import { SessionNavigatorService, type NavigatorBridgeTarget } from '@experimental/session-navigator/session-navigator-service';
import { StudioReaderAttachments, type StudioReaderActionTarget, type StudioReaderAttachmentPorts } from './views/studio-reader-attachments';
import { StudioMaterialHost, type StudioMaterialHostDocument } from './studio-materials-host';
import type { SessionPreviews } from '@experimental/session-navigator/session-previews';
import { buildDiagnosticEnvelope, formatDiagnosticContext, formatDiagnosticPrompt, type JsonlViewDiagnosticEnvelope } from './diagnostics/diagnostic-context';
import { isWebviewDiagnostic } from './diagnostics/webview-message';
import { appendExecutionIdentityLog, appendOutputLog, createOutputLogObservabilitySink, type JsonlViewOutputChannel } from './observability/output-log';
import {
  createCompositeObservabilitySink,
  startCompositeObservabilitySink,
  type CompositeObservabilitySink,
} from './observability/composite-observability-sink';
import { createCdpQueryTap, isCdpQueryTapEnabled } from './observability/cdp-query-tap';
import { parseStartupStageReceipt } from './startup-stage';
import { logLifecycleFailure } from './observability/lifecycle-failure';
import { EXECUTION_IDENTITY, type RuntimeExecutionIdentity } from '@shared/execution-identity';
import { captureRuntimeExecutionIdentity } from './execution-runtime';
import { buildActivationConflictDiagnostic, buildSideAgentDiagnostic, createSideAgentDiagnosticPort, type SideAgentDiagnosticEvent, type SideAgentDiagnosticPort } from './diagnostics/side-agent-diagnostics';
import {
  buildActivationConflictPresentation,
  createDiagnosticActionController,
  DIAGNOSTIC_ACTION,
  isJsonlResource,
} from './extension-controller';
import { createMcpDiagnosticPlan } from './native-mcp-manager';
import { registerSessionTools } from './mcp/register-session-tools';
import { loadRustQueryBridge, type RustQueryBridge } from './rust-query-bridge';
import { openSessionsWorkbenchRoute, registerSessionsNavigationCommands, SessionsWorkbenchProvider } from './views/sessions-workbench-provider';
import { AcpSessionCancelledError, AcpSessionManager } from './acp/session-manager';
import type { AcpAgentProfile } from './acp/agent-profiles';
import { readConfiguredAcpProfiles, chooseAcpAgentProfile, selectConfiguredAcpAgentProfile } from './acp/agent-profile-picker';
import { AcpOperationLifetime } from './acp/operation-lifetime';
import { describeAcpFailure, withAcpDiagnosticProgress, type AcpDiagnosticProgress } from './acp/diagnostic-progress';
import { RevealTextDocuments } from './reveal-text/documents';
import { createRevealTextReadPort } from './reveal-text/source';
import type { AcpMcpServerStdio, AcpSessionStage } from './acp/session-manager';

export { JsonlViewDocument };

const STARTUP_STALL_MS = 10_000;

export class JsonlViewProvider implements vscode.CustomReadonlyEditorProvider<JsonlViewDocument> {
  private readonly context: vscode.ExtensionContext;
  private readonly revealRegistry: RevealIntentRegistry;
  private readonly openSessionNavigator: (target?: NavigatorBridgeTarget) => Promise<unknown> | unknown;
  private readonly output: JsonlViewOutputChannel | undefined;
  private readonly runtimeIdentity: RuntimeExecutionIdentity;
  private readonly previews: SessionPreviews | undefined;
  private readonly resolvedDocuments = new Set<JsonlViewDocument>();
  private readonly nativeDocumentNavigation = new NativeDocumentNavigation();
  private observeNativeEditor(): void {
    const group = vscode.window?.tabGroups?.activeTabGroup;
    const tab = group?.activeTab;
    const input = tab?.input;
    this.nativeDocumentNavigation.observe(tab, typeof vscode.TabInputCustom === 'function' && input instanceof vscode.TabInputCustom
      && input.viewType === 'jsonlView.editor' ? input.uri.toString() : undefined, group);
  }
  private isSelectedNativeEditor(panel: vscode.WebviewPanel, uri: string): boolean {
    const group = vscode.window?.tabGroups?.activeTabGroup;
    const input = group?.activeTab?.input;
    return panel.active && panel.visible && panel.viewColumn === group?.viewColumn
      && typeof vscode.TabInputCustom === 'function' && input instanceof vscode.TabInputCustom
      && input.viewType === 'jsonlView.editor' && input.uri.toString() === uri;
  }
  private readonly traceIds = new WeakMap<JsonlViewDocument, string>();
  private nextTraceId = 0;
  private nextStartupId = 0;
  private lastResolvedDocument: JsonlViewDocument | undefined;
  private navigatorVisible = false;
  private rowOrderWrite: Promise<void> = Promise.resolve();
  private recordTextDocuments: RevealTextDocuments | undefined;
  private readonly exports = new Map<NativeRawExportSource['session'], Promise<RawJsonlExportResult | undefined>>();
  private scopedRawExports: NativeRawExports | undefined;
  private readonly materials: StudioMaterialHost | undefined;
  private readonly navigator: SessionNavigatorService | undefined;
  private readonly exactSnapshotIndex: ExactSnapshotIndexCache | undefined;
  private readonly readerPorts: Pick<StudioReaderAttachmentPorts, 'openDocument' | 'pageSize' | 'hooks' | 'waterfallPreference'> | undefined;
  private readonly materialSelections = new WeakMap<JsonlViewDocument, MaterialSelectionMessage>();
  private readonly controllersByDocument = new Map<JsonlViewDocument, Map<vscode.WebviewPanel, DocumentController>>();
  private readonly readerAttachments = new Map<vscode.WebviewPanel, StudioReaderAttachments>();
  private readonly studioReaderSources = new Map<string, { readonly document: JsonlViewDocument; readonly current: () => boolean }>();
  private studioReaderOwner: () => boolean = () => false;
  private studioReaderAction: () => StudioReaderActionTarget = () => undefined;
  public setStudioReaderOwner(active: () => boolean, captureAction: () => StudioReaderActionTarget): void {
    this.studioReaderOwner = active;
    this.studioReaderAction = captureAction;
  }
  private actionOwners(): ReaderActionOwners<JsonlViewDocument> {
    return { nativeDocuments: [...this.resolvedDocuments], lastNative: this.lastResolvedDocument,
      studioActive: this.studioReaderOwner(), studioDocuments: [...this.studioReaderSources.values()] };
  }
  public activeQueryResource(): vscode.Uri | undefined {
    if (!this.hasActiveStudioReaderSurface()) return activeResourceUri();
    const target = this.rawExportTarget();
    return target?.current() ? target.document.uri : undefined;
  }

  private hasActiveStudioReaderSurface(): boolean {
    if (this.studioReaderOwner()) return true;
    const input = vscode.window?.tabGroups?.activeTabGroup?.activeTab?.input;
    return typeof vscode.TabInputCustom === 'function' && input instanceof vscode.TabInputCustom
      && input.viewType === 'jsonlView.editor';
  }

  private rawExportTarget(uri?: vscode.Uri, editorTitle = false): (StudioActionDocument<Pick<NativeRawExportSource, 'uri' | 'session'>> & { readonly reader?: object }) | undefined {
    if (!editorTitle && uri === undefined && this.studioReaderOwner()) {
      const shown = this.studioReaderAction();
      if (!shown) return undefined;
      const id = shown.document.session.getSummary().snapshot.documentId;
      const binding = this.studioReaderSources.get(id);
      if (binding?.document.session !== shown.document.session) return undefined;
      return { document: shown.document, reader: binding,
        current: () => this.studioReaderSources.get(id) === binding && binding.current() && shown.current() };
    }
    const groups = vscode.window?.tabGroups;
    const active = groups?.activeTabGroup;
    const tab = active?.activeTab;
    const input = tab?.input;
    if ((uri === undefined || editorTitle) && input !== undefined && typeof vscode.TabInputCustom === 'function'
      && input instanceof vscode.TabInputCustom && input.viewType === 'jsonlView.editor') {
      const nativeUri = input.uri.toString();
      if (editorTitle && uri?.toString() !== nativeUri) return undefined;
      // The title menu's groupId has no public mapping to TabGroup.viewColumn.
      if (editorTitle && groups.all.some(group => group !== active && group.activeTab?.input instanceof vscode.TabInputCustom
          && group.activeTab.input.viewType === 'jsonlView.editor' && group.activeTab.input.uri.toString() === nativeUri)) {
        return undefined;
      }
      const document = [...this.resolvedDocuments].find(candidate => candidate.uri.toString() === nativeUri);
      const view = document && [...(this.controllersByDocument.get(document) ?? [])]
        .find(([panel]) => this.isSelectedNativeEditor(panel, nativeUri));
      if (document === undefined || view === undefined) return undefined;
      const [panel, controller] = view;
      const reader = this.readerAttachments.get(panel);
      const shown = reader?.captureActionDocument();
      if (shown === false) return undefined;
      const current = () => active?.activeTab === tab && this.controllersByDocument.get(document)?.get(panel) === controller
        && this.isSelectedNativeEditor(panel, nativeUri);
      if (shown !== undefined) {
        const id = shown.document.session.getSummary().snapshot.documentId;
        const binding = this.studioReaderSources.get(id);
        return { document: shown.document,
          ...(binding?.document.session === shown.document.session ? { reader: binding } : {}),
          current: () => current() && shown.current()
            && (binding === undefined || (this.studioReaderSources.get(id) === binding && binding.current())) };
      }
      return { document, reader: controller, current: () => current() && reader?.captureActionDocument() === undefined };
    }
    if (editorTitle) return undefined;
    const resource = uri ?? activeResourceUri();
    const document = selectReaderActionTarget(this.actionOwners(), resource?.toString());
    // A URI or document fallback grants source operations only, without delivered scope from a panel.
    return document === undefined ? undefined : { document, current: () => readerActionAuthorized(document, this.actionOwners()) };
  }
  public constructor(
    context: vscode.ExtensionContext,
    revealRegistry: RevealIntentRegistry,
    openSessionNavigator: (target?: NavigatorBridgeTarget) => Promise<unknown> | unknown,
    output: JsonlViewOutputChannel | undefined,
    runtimeIdentity: RuntimeExecutionIdentity = captureRuntimeExecutionIdentity(context),
    previews?: SessionPreviews,
    materials?: StudioMaterialHost,
    navigator?: SessionNavigatorService,
    exactSnapshotIndex?: ExactSnapshotIndexCache,
    readerPorts?: Pick<StudioReaderAttachmentPorts, 'openDocument' | 'pageSize' | 'hooks' | 'waterfallPreference'>,
  ) {
    this.context = context;
    this.revealRegistry = revealRegistry;
    this.openSessionNavigator = openSessionNavigator;
    this.output = output;
    this.runtimeIdentity = runtimeIdentity;
    this.previews = previews;
    this.materials = materials;
    this.navigator = navigator;
    this.exactSnapshotIndex = exactSnapshotIndex;
    this.readerPorts = readerPorts;
    const tabs = vscode.window?.tabGroups;
    if (tabs?.onDidChangeTabs) context.subscriptions.push(tabs.onDidChangeTabs(() => this.observeNativeEditor()));
    if (tabs?.onDidChangeTabGroups) context.subscriptions.push(tabs.onDidChangeTabGroups(() => this.observeNativeEditor()));
    materials?.setContextPublisher((document, selected) => this.publishMaterialSelection(document, selected));
    if (navigator !== undefined) context.subscriptions.push(navigator.onDidChange(() => revealRegistry.retireUnauthorized('cancelled')));
    // Existing editors also consume the one-shot handoff; opening an already
    // visible custom editor does not necessarily re-run resolveCustomEditor.
    if (revealRegistry.onQueued !== undefined) context.subscriptions.push(revealRegistry.onQueued((uri) => {
      const document = [...this.resolvedDocuments].find((candidate) => candidate.hasPanels && candidate.uri.toString() === uri);
      const intent = document === undefined ? undefined : revealRegistry.take(uri);
      if (intent !== undefined) document!.setPendingReveal(intent);
    }));
  }

  public setNavigatorVisibility(visible: boolean): void {
    if (this.navigatorVisible === visible) return;
    this.navigatorVisible = visible;
    for (const document of this.resolvedDocuments) {
      void document.publishNavigatorVisibility(visible).catch((error: unknown) => {
        logLifecycleFailure(this.output, 'webview_delivery', error);
      });
    }
  }

  /** Route a Sessions entry directly into the active V3 editor. */
  public async openEmbeddedSessionsFromNavigator(isCurrent: () => boolean = () => true): Promise<'opened' | 'no-active-editor' | 'delivery-failed'> {
    return this.openStudioDrawer('sessions', isCurrent);
  }

  public async openStudioDrawer(drawer: 'sessions' | 'mcp', isCurrent: () => boolean = () => true): Promise<'opened' | 'no-active-editor' | 'delivery-failed'> {
    if (!isCurrent()) return 'no-active-editor';
    const activeInput = vscode.window?.tabGroups?.activeTabGroup?.activeTab?.input;
    const activeUri = typeof vscode.TabInputCustom === 'function'
      && activeInput instanceof vscode.TabInputCustom && activeInput.viewType === 'jsonlView.editor'
      ? activeInput.uri.toString()
      : undefined;
    if (activeUri === undefined) return 'no-active-editor';
    const document = [...this.resolvedDocuments].find((candidate) => candidate.uri.toString() === activeUri);
    const target = document === undefined ? undefined : [...(this.controllersByDocument.get(document) ?? [])]
      .find(([panel]) => this.isSelectedNativeEditor(panel, activeUri));
    if (target === undefined || !isCurrent()) return 'no-active-editor';
    const [panel, controller] = target;
    return await controller.publishStudioDrawer(drawer,
      () => isCurrent() && this.isSelectedNativeEditor(panel, activeUri)) ? 'opened' : 'delivery-failed';
  }

  public publishStudioMcpChanged(change: import('@shared/contracts/studio-mcp').StudioMcpChanged): void {
    for (const document of this.resolvedDocuments) {
      if (document.hasPanels) void document.publishStudioMcpChanged(change).catch(() => undefined);
    }
    for (const { document, current } of this.studioReaderSources.values()) {
      if (current()) void document.publishStudioMcpChanged(change).catch(() => undefined);
    }
  }

  public registerRecordTextDocuments(): void {
    if (this.recordTextDocuments !== undefined) return;
    this.recordTextDocuments = new RevealTextDocuments(createRevealTextReadPort((sourceId) => {
      const studio = this.studioReaderSources.get(sourceId);
      if (studio) return { session: studio.document.session, isAuthorized: studio.current };
      const document = [...this.resolvedDocuments].find((candidate) => candidate.session.getSummary().snapshot.documentId === sourceId);
      return document === undefined ? undefined : { session: document.session,
        isAuthorized: () => this.resolvedDocuments.has(document) && document.hasPanels };
    }));
    this.context.subscriptions.push(this.recordTextDocuments);
  }
  public registerStudioReaderSource(document: JsonlViewDocument, current: () => boolean) {
    const id = document.session.getSummary().snapshot.documentId;
    const binding = { document, current };
    this.studioReaderSources.set(id, binding);
    return {
      dispose: () => { if (this.studioReaderSources.get(id) === binding) this.studioReaderSources.delete(id); },
      acceptQuery: (summary: DocumentSummary, predicate: import('@shared/types').Predicate | undefined) => {
        if (this.studioReaderSources.get(id) === binding && current()) this.rawExports().acceptQuery(binding, summary, predicate);
      },
      acceptSelection: (summary: DocumentSummary, ref: import('@shared/types').RecordRef) => {
        if (this.studioReaderSources.get(id) === binding && current()) this.rawExports().acceptSelection(binding, summary, ref);
      },
      open: (ref: import('@shared/types').RecordRef, isCurrent: () => boolean) => this.recordTextDocuments?.open({ sourceId: id, generation: document.session.getSummary().snapshot.generation,
        ordinal: ref.ordinal, ref }, () => current() && isCurrent()) ?? Promise.resolve(false),
    };
  }

  public async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    token: vscode.CancellationToken,
  ): Promise<JsonlViewDocument> {
    const traceId = String(++this.nextTraceId);
    appendOutputLog(this.output, 'open-document', 'trace=' + traceId + ' stage=begin');
    const startedAt = performance.now();
    let stalled = false;
    let cancelled = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let cancellationRegistration: vscode.Disposable | undefined;
    const clearObservation = (): void => {
      if (stallTimer !== undefined) clearTimeout(stallTimer);
      stallTimer = undefined;
      cancellationRegistration?.dispose();
      cancellationRegistration = undefined;
    };
    const cancelObservation = (): void => {
      if (cancelled) return;
      cancelled = true;
      clearObservation();
      appendOutputLog(this.output, 'open-document', 'trace=' + traceId + ' stage=cancelled phase=create lastStage=create-begin'
        + ' elapsedMs=' + String(Math.round(performance.now() - startedAt)));
    };
    stallTimer = setTimeout(() => {
      stallTimer = undefined;
      stalled = true;
      appendOutputLog(this.output, 'open-document', 'trace=' + traceId + ' stage=stalled phase=create lastStage=create-begin'
        + ' elapsedMs=' + String(Math.round(performance.now() - startedAt)));
    }, STARTUP_STALL_MS);
    cancellationRegistration = token.onCancellationRequested(cancelObservation);
    // Registration may observe cancellation synchronously; also cover tokens
    // cancelled before registration without changing the creation result.
    if (token.isCancellationRequested) cancelObservation();
    if (cancelled) clearObservation();
    try {
      const exactSnapshotIndex = !token.isCancellationRequested && uri.scheme === 'file' && vscode.workspace.isTrusted
        && vscode.env?.remoteName === undefined ? this.exactSnapshotIndex : undefined;
      const document = await JsonlViewDocument.create(uri, token, (error) => {
        const reason = error instanceof Error ? error.name.replace(/[^A-Za-z0-9_]/gu, '').slice(0, 48) : 'unknown';
        appendOutputLog(this.output, 'index-failed', 'trace=' + traceId + ' reason=' + reason);
      }, (receipt) => {
        appendOutputLog(this.output, 'dataset-detection', 'trace=' + traceId
          + ' operation=' + String(receipt.operationId) + ' status=' + receipt.status + ' stage=' + receipt.stage
          + ' sourceEpoch=' + String(receipt.sourceEpoch) + ' profileEpoch=' + String(receipt.profileEpoch)
          + ' elapsedMs=' + String(receipt.elapsedMs) + (receipt.code === undefined ? '' : ' code=' + receipt.code));
      }, token.isCancellationRequested ? undefined : exactSnapshotIndex, currentOutputChannel);
      this.traceIds.set(document, traceId);
      const summary = document.session.getSummary();
      appendOutputLog(this.output, 'open-document', 'trace=' + traceId + ' stage=complete'
        + ' indexedBytes=' + summary.indexedBytes + ' indexedRecords=' + summary.indexedRecords
        + ' indexingComplete=' + String(summary.indexingComplete)
        + ' elapsedMs=' + String(Math.round(performance.now() - startedAt))
        + (stalled ? ' afterStall=true' : '')
        + (cancelled ? ' cancelled=true' : ''));
      this.materials?.registerDocument(document);
      const selectedMaterial = this.materials?.currentSelection(document);
      if (selectedMaterial !== undefined) this.materialSelections.set(document, selectedMaterial);
      return document;
    } catch (error) {
      const reason = error instanceof Error ? error.name.replace(/[^A-Za-z0-9_]/gu, '').slice(0, 48) : 'unknown';
      appendOutputLog(this.output, 'open-document', 'trace=' + traceId + ' stage=failed reason=' + reason + ' cancelled=' + String(cancelled || token.isCancellationRequested)
        + ' elapsedMs=' + String(Math.round(performance.now() - startedAt))
        + (stalled ? ' afterStall=true' : ''));
      throw error;
    } finally {
      clearObservation();
    }
  }

  public resolveCustomEditor(document: JsonlViewDocument, panel: vscode.WebviewPanel): void {
    const traceId = this.traceIds.get(document) ?? String(++this.nextTraceId);
    const startupId = String(++this.nextStartupId);
    this.traceIds.set(document, traceId);
    appendOutputLog(this.output, 'resolve-editor', 'trace=' + traceId + ' startup=' + startupId + ' stage=begin');
    const startedAt = performance.now();
    let lastStage = 'resolve-begin';
    let startupFinished = false;
    let startupOutcome: 'page-committed' | 'startup-error' | 'stalled' | 'disposed' | undefined;
    let startupStalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const finishStartup = (status: 'page-committed' | 'startup-error' | 'stalled' | 'disposed', rows?: number): void => {
      if (startupFinished) return;
      startupFinished = true;
      startupOutcome = status;
      if (stallTimer !== undefined) clearTimeout(stallTimer);
      appendOutputLog(this.output, 'startup-outcome', 'trace=' + traceId
        + ' status=' + status + ' lastStage=' + lastStage + ' startup=' + startupId
        + ' elapsedMs=' + String(Math.round(performance.now() - startedAt))
        + (rows === undefined ? '' : ' rows=' + String(rows))
        + (startupStalled ? ' afterStall=true' : ''));
    };
    this.resolvedDocuments.add(document);
    this.lastResolvedDocument = document;
    const viewId = randomUUID();
    let viewEpoch = randomUUID();
    // Weak keys retain no abandoned reply after cancellation or failed posting.
    // Bindings belong to this panel and are never recovered from another view.
    const materialDeliveryBindings = new WeakMap<object, { readonly viewId: string; readonly epoch: string }>();
    const materialIdentityKey = (): string => {
      const snapshot = document.session.getSummary().snapshot;
      return `${snapshot.documentId}\u0000${snapshot.generation}\u0000${snapshot.epoch ?? ''}`;
    };
    let currentMaterialIdentity = materialIdentityKey();
    const refreshMaterialBinding = (): { viewId: string; epoch: string } => {
      const next = materialIdentityKey();
      if (next !== currentMaterialIdentity) {
        currentMaterialIdentity = next;
        viewEpoch = randomUUID();
        this.materials?.activateView(viewId, viewEpoch);
      }
      return { viewId, epoch: viewEpoch };
    };
    const renewMaterialBinding = (): void => {
      this.materials?.retireView(viewId);
      currentMaterialIdentity = materialIdentityKey();
      viewEpoch = randomUUID();
      this.materials?.activateView(viewId, viewEpoch);
    };
    this.navigator?.attachEmbeddedPanel(viewId, panel.active, panel.visible);
    this.materials?.activateView(viewId, viewEpoch);
    const pendingReveal = this.revealRegistry.take(document.uri.toString());
    if (pendingReveal !== undefined) document.setPendingReveal(pendingReveal);
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
    };
    const pageSize = vscode.workspace.getConfiguration('jsonlView', document.uri).get<number>('pageSize', 100);
    const savedRowOrder = this.context.globalState.get('jsonlView.rowOrder');
    // These existing host counters are local correlators, not OTel trace context.
    const localQuerySink = createOutputLogObservabilitySink(this.output === undefined ? undefined : {
      appendLine: (line) => this.output?.appendLine(line + ' trace=' + traceId + ' startup=' + startupId),
    });
    const querySink = activeObservabilitySink?.withLocalSink(localQuerySink) ?? localQuerySink;
    const queryTap = createCdpQueryTap(panel.webview, { traceId, startupId }, isCdpQueryTapEnabled(
      this.runtimeIdentity.extensionMode, process.env.JSONLVIEW_CDP_QUERY_TAP,
    ));
    let panelReady = false;
    let readerReady = false;
    let panelDisposed = false;
    const readerGeneration = viewId.replaceAll('-', '');
    const reader = this.readerPorts === undefined ? undefined : new StudioReaderAttachments({
      ...this.readerPorts,
      generation: readerGeneration,
      canUse: () => panelReady && panel.visible && !panelDisposed,
      postMessage: message => panel.webview.postMessage(message),
      retryVisibleRetirement: true,
      ...(this.output === undefined ? {} : { output: this.output }),
    });
    if (reader !== undefined) this.readerAttachments.set(panel, reader);
    const readerCatalog = reader === undefined ? undefined : this.navigator?.onDidChange(change => {
      const reason = studioSessionsChangeReason(change);
      if (reason === 'authority') reader.invalidateAuthority();
      else if (reason !== 'catalog-hint') void reader.validateSource();
    });
    const nativeActivation = this.nativeDocumentNavigation.register(viewId, document.uri.toString(), () => this.isSelectedNativeEditor(panel, document.uri.toString()),
      activation => {
        if (!panelReady) return;
        reader?.returnToNativeDocument();
        void controller.publishNativeDocumentActivation(activation, () => panelReady && this.isSelectedNativeEditor(panel, document.uri.toString()))
          .catch(error => logLifecycleFailure(this.output, 'webview_delivery', error));
      });
    const flushRevealForPanel = () => document.flushPendingReveal(async (target, intent) => {
      const isAuthorized = intent.presentation?.section !== 'document' ? intent.isAuthorized
        : () => intent.isAuthorized() && panelReady && panel.active && panel.visible;
      if (intent.presentation?.section === 'document') {
        const result = await controller.publishResourceNavigation(intent.presentation, { ...intent, isAuthorized });
        if (result.outcome !== 'accepted') return { outcome: result.outcome, ...document.session.getSummary().snapshot,
          requestId: '', anchorOrdinal: target.anchorOrdinal } as RevealResult;
      } else if (intent.presentation !== undefined && !await controller.publishSessionsNavigation(intent.presentation, intent.isAuthorized, intent.intentId)) {
        return { outcome: 'no-view', ...document.session.getSummary().snapshot,
          requestId: '', anchorOrdinal: target.anchorOrdinal } as RevealResult;
      }
      if (!isAuthorized()) return { outcome: 'unauthorized', ...document.session.getSummary().snapshot,
        requestId: '', anchorOrdinal: target.anchorOrdinal } as RevealResult;
      return controller.revealRow(target, isAuthorized);
    }, () => panelReady && panel.active && panel.visible,
    intent => controller.publishResourceNavigation(intent.presentation, { ...intent,
      isAuthorized: () => intent.isAuthorized() && panelReady && panel.active && panel.visible }));
    const controller = new DocumentController(document.session, panel.webview, {
      waterfallPreference: getWaterfallPreferenceOwner(this.context),
      onReadOperationsConfiguration: (signal, isCurrent) => {
        if (!this.resolvedDocuments.has(document) || !document.hasPanels || !panel.active || !panel.visible || !isCurrent()) throw new Error('Configuration is unavailable.');
        return readOperationsConfiguration(key => vscode.workspace.getConfiguration(undefined, document.uri).inspect(key), signal);
      },
      graph: new DocumentGraphController(document.session, () => this.resolvedDocuments.has(document) && document.hasPanels),
      onAcceptedRawQuery: (summary, predicate) => this.rawExports().acceptQuery(controller, summary, predicate),
      onAcceptedRawSelection: (summary, ref) => this.rawExports().acceptSelection(controller, summary, ref),
      onQueryOperation: (event) => {
        querySink.record(event);
        queryTap.record(event);
      },
      beforeRebuild: () => { document.resetRecovery(); renewMaterialBinding(); },
      onRowOrderChanged: (direction) => {
        this.rowOrderWrite = this.rowOrderWrite.catch(() => {}).then(
          () => this.context.globalState.update('jsonlView.rowOrder', direction),
        );
        return this.rowOrderWrite;
      },
      onReady: async (isCurrent) => {
        const selected = this.materials?.currentSelection(document);
        if (selected !== undefined) this.materialSelections.set(document, selected);
        else this.materialSelections.delete(document);
        const material = await this.materials?.contextFor(document, new AbortController().signal);
        if (!isCurrent()) return;
        if (material !== undefined) await controller.publishMaterialContext(material);
        if (!isCurrent()) return;
        this.observeNativeEditor();
        panelReady = true;
        if (!readerReady && reader !== undefined) {
          const currentPanel = () => isCurrent() && panelReady && panel.visible && !panelDisposed;
          if (!currentPanel()) return;
          const resumed = await reader.resume({ retryNativeRetirement: true });
          if (!currentPanel()) return;
          readerReady = resumed;
        }
        await controller.publishNativeDocumentActivation(nativeActivation.activation(), () => panelReady && this.isSelectedNativeEditor(panel, document.uri.toString()));
        await flushRevealForPanel();
      },
      getNavigatorVisibility: () => this.navigatorVisible,
      onReadyReceived: () => {
        lastStage = 'ready-received';
        appendOutputLog(this.output, 'webview-ready', 'trace=' + traceId + ' received=true startup=' + startupId);
      },
      onOpenedDelivery: (delivered) => {
        lastStage = delivered ? 'opened-posted' : 'opened-post-rejected';
        appendOutputLog(this.output, 'webview-delivery', 'trace=' + traceId + ' type=OPENED delivered=' + String(delivered)
          + ' startup=' + startupId);
      },
      onFirstRowsRequest: () => {
        lastStage = 'rows-requested';
        appendOutputLog(this.output, 'first-rows', 'trace=' + traceId + ' stage=requested startup=' + startupId);
      },
      onFirstRowsResult: ({ status, rows, indexedRecords }) => {
        lastStage = 'rows-' + status;
        appendOutputLog(this.output, 'first-rows', 'trace=' + traceId + ' stage=result status=' + status
          + ' startup=' + startupId
          + (rows === undefined ? '' : ' rows=' + String(rows))
          + (indexedRecords === undefined ? '' : ' indexedRecords=' + indexedRecords));
      },
      onOpenSessionNavigator: () => {
        // This command is a navigation action, not authorization for the
        // current document. Targeted opens remain owned by explicit source
        // and collection actions.
        return this.openSessionNavigator();
      },
      onStudioIntake: async (message, signal, current) => {
        const binding = refreshMaterialBinding();
        const reply = await this.materials?.intake(message, binding, signal, current)
          ?? { intakeProtocolVersion: 1, type: 'status' as const, state: 'idle' as const, text: 'Studio intake is unavailable.' };
        if (reply.operationId !== undefined) materialDeliveryBindings.set(reply, binding);
        return reply;
      },
      onStudioIntakeDelivered: (reply) => {
        if (reply.operationId === undefined) return;
        const binding = materialDeliveryBindings.get(reply);
        materialDeliveryBindings.delete(reply);
        if (binding !== undefined) this.materials?.markIntakeDelivered(reply, binding);
      },
      onStudioConnect: (signal, current) => this.materials?.connect(signal, current)
        ?? Promise.resolve({ intakeProtocolVersion: 1, type: 'status', state: 'idle', text: 'Session authorization is unavailable.' }),
      onMaterialRequest: async (request, signal) => {
        const binding = refreshMaterialBinding();
        const selected = request.type === 'list' ? this.materialSelections.get(document)
          : request.type === 'ack' || request.type === 'inspect' ? undefined : request.selected;
        const reply = await this.materials?.handleMaterial(request, binding, signal, selected)
          ?? { materialProtocolVersion: 1 as const, type: 'error' as const, code: 'unavailable' };
        if (reply.type === 'operation') materialDeliveryBindings.set(reply, binding);
        return reply;
      },
      onMaterialDelivered: (reply) => {
        if (reply.type !== 'operation') return;
        const binding = materialDeliveryBindings.get(reply);
        materialDeliveryBindings.delete(reply);
        if (binding !== undefined) this.materials?.markDelivered(reply, binding);
      },
      getSessionsOpenActivationRevision: () => nativeActivation.activation().revision,
      onSessionsRequest: (request, signal, current) => this.navigator?.handleEmbeddedSessions(viewId, request, signal, current,
        target => reader && current() ? reader.open(target) : Promise.resolve(undefined), undefined, 'panel')
        ?? Promise.resolve({ version: 1, revision: request.revision, type: 'done', outcome: 'unavailable' }),
      onStudioMcpRequest: (request, signal, current) => sessionTools!.handleStudioRequest(request, signal, current),
      getPreviewStatus: () => this.previews?.status(document.uri),
      onSavePreviewAs: async (isCurrent) => this.previews?.saveAs(document.uri, isCurrent),
      onTransientSourceChange: () => document.notifyTransientSourceChange(),
      onInitialSnapshotMismatch: (snapshot, signal) => document.recoverInitialSnapshot(snapshot, signal, () => !panelDisposed && panel.visible),
      validateRevealSource: () => document.session.validateObservedSource(),
      onOpenRecordText: (ref, isCurrent) => {
        const snapshot = document.session.getSummary().snapshot;
        return this.recordTextDocuments?.open({ sourceId: snapshot.documentId, generation: snapshot.generation,
          ordinal: ref.ordinal, ref }, () => isCurrent() && this.resolvedDocuments.has(document) && document.hasPanels);
      },
      onDiagnosticError: ({ code, message, action }) => offerDiagnostic({
        stage: 'editor-error-banner',
        name: code,
        message,
      }, action),
    });
    const documentControllers = this.controllersByDocument.get(document) ?? new Map<vscode.WebviewPanel, DocumentController>();
    documentControllers.set(panel, controller);
    this.controllersByDocument.set(document, documentControllers);
    const materialEpochRegistration = { dispose: document.session.onProgress(() => { refreshMaterialBinding(); }) };
    const sessionsRegistration = this.navigator?.onDidChange(change => {
      void controller.publishSessionsChanged(change).catch(error => logLifecycleFailure(this.output, 'webview_delivery', error));
    });
    const previewRegistration = this.previews?.onDidChange(() => {
      void controller.publishPreviewStatus().catch(() => { /* A closed Webview cannot receive status. */ });
    });
    const panelRegistration = document.addPanel(panel);
    const messageRegistration = panel.webview.onDidReceiveMessage((message) => {
      const startupStage = parseStartupStageReceipt(message, EXECUTION_IDENTITY, this.runtimeIdentity);
      if (startupStage !== undefined) {
        const snapshot = document.session.getSummary().snapshot;
        if (startupStage.startupId !== startupId
          || startupStage.documentId !== snapshot.documentId || startupStage.generation !== snapshot.generation
          || startupStage.epoch !== snapshot.epoch) return;
        lastStage = startupStage.stage;
        appendOutputLog(this.output, 'webview-receipt', 'trace=' + traceId + ' stage=' + startupStage.stage
          + ' startup=' + startupId
          + ' identity=' + startupStage.executionIdentity.manifestSha256
          + ' extensionMode=' + startupStage.runtimeIdentity.extensionMode
          + (startupStage.rows === undefined ? '' : ' rows=' + String(startupStage.rows)));
        if (startupStage.stage === 'page-committed') {
          if (startupOutcome === 'startup-error' || startupOutcome === 'stalled') {
            appendOutputLog(this.output, 'startup-recovered', 'trace=' + traceId
              + ' after=' + startupOutcome + ' rows=' + String(startupStage.rows)
              + ' startup=' + startupId);
            startupOutcome = 'page-committed';
          } else {
            finishStartup('page-committed', startupStage.rows);
          }
        }
        if (startupStage.stage === 'startup-error') finishStartup('startup-error');
        return;
      }
      if (message !== null && typeof message === 'object' && message.type === 'JSONLVIEW_STARTUP_STAGE') {
        appendOutputLog(this.output, 'webview-receipt', 'trace=' + traceId + ' stage=rejected reason=invalid-startup-receipt startup=' + startupId);
        return;
      }
      if (isStudioReaderEnvelope(message)) {
        void reader?.handleMessage(message).catch(error => logLifecycleFailure(this.output, 'webview_delivery', error));
        return;
      }
      if (isWebviewDiagnostic(message)) {
        void offerDiagnostic({ stage: 'editor-webview', name: message.name, message: message.message });
        return;
      }
      void controller.handleMessage(message).catch((error: unknown) => {
        void offerDiagnostic({
          stage: 'editor-message',
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
        });
      });
    });
    let preparedIntentId: string | undefined;
    const assignEditorHtml = (navigation = document.initialSessionNavigation()) => {
      panel.webview.html = getWebviewHtml(panel.webview, this.context.extensionUri,
        document.session.getSummary().snapshot, pageSize, savedRowOrder === 'desc' ? 'desc' : 'asc',
        startupId, this.runtimeIdentity, navigation, nativeActivation.activation(), getWaterfallPreferenceOwner(this.context).read(),
        reader === undefined ? undefined : readerGeneration);
      preparedIntentId = navigation?.intentId;
    };
    // onQueued runs before openWith. This provider discards hidden contexts.
    // Updating the hidden panel's stored HTML retains its own VS Code getState.
    const syncHiddenNavigation = () => {
      if (panelDisposed || panel.visible) return;
      const navigation = document.initialSessionNavigation();
      if (preparedIntentId === navigation?.intentId) return;
      panelReady = false;
      readerReady = false;
      controller.cancelActive();
      try { assignEditorHtml(navigation); } catch (error) { logLifecycleFailure(this.output, 'webview_delivery', error); }
    };
    const navigationPreparation = document.onPendingReveal(syncHiddenNavigation);
    const viewStateRegistration = panel.onDidChangeViewState((event) => {
      this.observeNativeEditor();
      this.navigator?.setEmbeddedPanelState(viewId, event.webviewPanel.active, event.webviewPanel.visible);
      if (!event.webviewPanel.visible) {
        panelReady = false;
        readerReady = false;
        reader?.invalidateAuthority();
        controller.cancelActive();
        syncHiddenNavigation();
      } else if (event.webviewPanel.active) {
        this.lastResolvedDocument = document;
        if (panelReady) void flushRevealForPanel();
      }
    });
    const disposePanel = () => {
      panelDisposed = true;
      nativeActivation.dispose();
      panelReady = false;
      finishStartup('disposed');
      controller.dispose();
      queryTap.dispose();
      previewRegistration?.dispose();
      readerCatalog?.dispose();
      reader?.dispose();
      this.readerAttachments.delete(panel);
      messageRegistration.dispose();
      viewStateRegistration.dispose();
      materialEpochRegistration.dispose();
      sessionsRegistration?.dispose();
      navigationPreparation.dispose();
      panelRegistration.dispose();
      this.navigator?.detachEmbeddedPanel(viewId);
      this.materials?.retireView(viewId);
      if (!document.hasPanels) this.materialSelections.delete(document);
      documentControllers.delete(panel);
      if (documentControllers.size === 0) this.controllersByDocument.delete(document);
      if (!document.hasPanels) this.resolvedDocuments.delete(document);
      if (this.lastResolvedDocument === document && !document.hasPanels) {
        this.lastResolvedDocument = [...this.resolvedDocuments].at(-1);
      }
    };
    const disposeRegistration = panel.onDidDispose(disposePanel);
    try {
      lastStage = 'html-assigned';
      assignEditorHtml();
      this.observeNativeEditor();
      appendOutputLog(this.output, 'resolve-editor', 'trace=' + traceId + ' stage=html-assigned startup=' + startupId);
      if (!startupFinished) {
        stallTimer = setTimeout(() => {
          startupStalled = true;
          appendOutputLog(this.output, 'startup-stalled', 'trace=' + traceId
            + ' startup=' + startupId + ' lastStage=' + lastStage
            + ' elapsedMs=' + String(Math.round(performance.now() - startedAt)));
          finishStartup('stalled');
        }, STARTUP_STALL_MS);
      }
    } catch (error) {
      disposeRegistration.dispose();
      disposePanel();
      appendOutputLog(this.output, 'resolve-editor', 'trace=' + traceId + ' stage=failed startup=' + startupId);
      throw error;
    }
  }

  public async rebuildActiveDocument(): Promise<void> {
    let document: JsonlViewDocument | undefined;
    let current: (() => boolean) | undefined;
    if (this.hasActiveStudioReaderSurface()) {
      const target = this.rawExportTarget();
      if (target?.current()) {
        const { session } = target.document;
        const attached = this.studioReaderSources.get(session.getSummary().snapshot.documentId)?.document;
        document = attached?.session === session ? attached : [...this.resolvedDocuments].find(candidate => candidate.session === session);
        current = target.current;
      }
    } else {
      document = selectReaderActionTarget(this.actionOwners());
    }
    if (document === undefined || current?.() === false) {
      appendOutputLog(this.output, 'rebuild-skipped', 'reason=no-active-document');
      void vscode.window.showInformationMessage('Open a JSONL file in JsonlView before rebuilding its index.');
      return;
    }
    appendOutputLog(this.output, 'rebuild-requested');
    await document.rebuild(current);
    appendOutputLog(this.output, 'rebuild-complete');
  }

  public async exportRawRecords(uri?: vscode.Uri, context?: unknown): Promise<void> {
    const editorTitle = hasEditorTitleContext(context);
    const target = this.rawExportTarget(uri, editorTitle);
    if (target === undefined || !target.current() || target.document.uri.scheme !== 'file') {
      void vscode.window.showInformationMessage(editorTitle ? editorTitleExportHelp : 'Open a local file in JsonlView before exporting its raw records.');
      return;
    }
    await this.rawExports().export({ uri: target.document.uri, session: target.document.session, isAuthorized: target.current,
      ...(target.reader === undefined ? {} : { reader: target.reader }) });
  }

  public async recoverRawExport(): Promise<void> {
    await this.rawExports().recover((intent) => {
      const document = [...this.resolvedDocuments].find((item) => item.session.getSummary().snapshot.uri === intent.binding.uri);
      return document === undefined ? undefined : this.rawExportSource(document);
    });
  }

  private rawExports(): NativeRawExports {
    this.scopedRawExports ??= new NativeRawExports(this.context.globalStorageUri.fsPath);
    return this.scopedRawExports;
  }

  private publishMaterialSelection(materialDocument: StudioMaterialHostDocument, selected: MaterialSelectionMessage): void {
    const document = [...this.resolvedDocuments].find(candidate => candidate === materialDocument);
    if (document === undefined) return;
    this.materialSelections.set(document, selected);
    const service = this.materials?.current;
    if (service === undefined) return;
    void service.view(selected, new AbortController().signal).then(result => {
      if (!result.ok || this.materialSelections.get(document) !== selected) return;
      for (const controller of this.controllersByDocument.get(document)?.values() ?? []) void controller.publishMaterialContext(result.value);
    });
  }

  private rawExportSource(document: JsonlViewDocument): NativeRawExportSource {
    return { uri: document.uri, session: document.session,
      isAuthorized: () => readerActionAuthorized(document, this.actionOwners()) };
  }

  public exportRawSource(uri?: vscode.Uri, context?: unknown): Promise<RawJsonlExportResult | undefined> {
    const editorTitle = hasEditorTitleContext(context);
    const target = this.rawExportTarget(uri, editorTitle);
    if (target === undefined || !target.current() || target.document.uri.scheme !== 'file') {
      void vscode.window.showInformationMessage(editorTitle ? editorTitleExportHelp : 'Open a file in JsonlView before exporting its raw JSONL source.');
      return Promise.resolve(undefined);
    }
    const { document, current } = target;
    const existing = this.exports.get(document.session);
    if (existing !== undefined) return existing;
    const operation = this.exportDocument(document, current).finally(() => { this.exports.delete(document.session); });
    this.exports.set(document.session, operation);
    return operation;
  }

  private async exportDocument(document: Pick<NativeRawExportSource, 'uri' | 'session'>, current: () => boolean): Promise<RawJsonlExportResult | undefined> {
    const destination = await vscode.window.showSaveDialog({
      title: 'Export entire raw source (all physical rows; filters and sort excluded)',
      defaultUri: vscode.Uri.file(document.uri.fsPath.replace(/\.(jsonl|ndjson)$/iu, '.export.$1')),
      filters: { 'JSONL / NDJSON': ['jsonl', 'ndjson'] },
      saveLabel: 'Export New Copy',
    });
    if (destination === undefined) return undefined;
    if (destination.scheme !== 'file') {
      void vscode.window.showErrorMessage('Raw JSONL export requires a local filesystem destination.');
      return undefined;
    }
    try {
      const result = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'JsonlView: Exporting entire raw JSONL source (up to 1 GiB)', cancellable: true,
      }, async (_progress, token) => {
        const cancellation = new AbortController();
        const subscription = token.onCancellationRequested(() => cancellation.abort());
        if (token.isCancellationRequested) cancellation.abort();
        try {
          return await exportOpenRawJsonl({
            sourcePath: document.uri.fsPath,
            currentIdentity: () => current() ? document.session.getSummary().snapshot : undefined,
            isUnchanged: (signal) => document.session.validateObservedSource(signal),
          }, destination.fsPath, cancellation.signal);
        } finally { subscription.dispose(); }
      });
      if (result.status === 'committed') {
        void vscode.window.showInformationMessage('Raw JSONL export completed: all physical bytes copied and SHA-256 verified.');
      } else {
        void vscode.window.showWarningMessage('The export publication could not be verified. Inspect the selected destination before retrying; it was preserved.');
      }
      return result;
    } catch (error) {
      if (error instanceof RawJsonlExportError && error.code === 'cancelled') return undefined;
      void vscode.window.showErrorMessage(error instanceof RawJsonlExportError ? error.message : 'Raw JSONL export could not complete.');
      return undefined;
    }
  }

}

let lastDiagnostic: JsonlViewDiagnosticEnvelope | undefined;

const editorTitleExportHelp = 'Focus the JsonlView reader you want to export, then run the export from the Command Palette.';

function hasEditorTitleContext(context: unknown): boolean {
  return typeof context === 'object' && context !== null && 'groupId' in context && typeof context.groupId === 'number';
}
let extensionContext: vscode.ExtensionContext | undefined;
let outputChannel: vscode.LogOutputChannel | undefined;

function currentOutputChannel(): JsonlViewOutputChannel | undefined {
  return outputChannel;
}

function readCurrentHostExecutionPolicy() {
  const configuration = vscode.workspace.getConfiguration();
  return readHostExecutionPolicy(key => configuration.inspect(key));
}
let activeNavigator: SessionNavigatorService | undefined;
let activeStudioMaterials: StudioMaterialHost | undefined;
let activeSessionsWorkbench: SessionsWorkbenchProvider | undefined;
let activeObservabilitySink: CompositeObservabilitySink | undefined;
let sideAgentDiagnostics: SideAgentDiagnosticPort | undefined;
let rustQueryBridge: RustQueryBridge | undefined;
let acpSession: AcpSessionManager | undefined;
let sessionTools: ReturnType<typeof registerSessionTools> | undefined;
const acpOperationLifetime = new AcpOperationLifetime();
const SEND_TO_SIDE_AGENT = DIAGNOSTIC_ACTION.sendToSideAgent;
const OPEN_JSONLVIEW_LOG = DIAGNOSTIC_ACTION.openLog;
const COPY_DIAGNOSTIC_CONTEXT = DIAGNOSTIC_ACTION.copyContext;
const QUERY_RUST_PAGE = 'jsonlView.queryRustPage';
const SEND_DIAGNOSTIC_VIA_ACP = 'jsonlView.sendLastDiagnosticViaAcp';
const ACP_TRANSCRIPT_MAX_BYTES = 512 * 1024;
const ACP_TRANSCRIPT_MAX_UPDATES = 256;

function currentDiagnostic(): JsonlViewDiagnosticEnvelope {
  return lastDiagnostic ?? buildDiagnosticEnvelope({
    stage: 'webview-host-registration',
    name: 'InvalidStateError',
    message: 'The VS Code Webview host reported that the document is in an invalid state while registering its service worker. JsonlView does not register a service worker.',
    extensionId: 'Sumi-Sophia.jsonl-view',
  });
}

async function offerDiagnostic(input: { stage: string; name: string; message: string }, preferredAction?: 'explain' | 'copy'): Promise<void> {
  const envelope = buildDiagnosticEnvelope({
    ...input,
    extensionId: 'Sumi-Sophia.jsonl-view',
  });
  lastDiagnostic = envelope;
  logLifecycleFailure(outputChannel, 'webview_diagnostic', envelope.error);
  if (preferredAction === 'copy') {
    await handleDiagnosticAction('Copy diagnostic context', envelope);
    return;
  }
  if (preferredAction === 'explain') {
    await handleDiagnosticAction('Explain with VS Code Chat', envelope);
    return;
  }
  const action = await vscode.window.showErrorMessage(
    'JsonlView detected a bounded Webview error. Source contents were not included.',
    SEND_TO_SIDE_AGENT,
    'Explain with VS Code Chat',
    'Copy diagnostic context',
    'Open JsonlView Log',
  );
  await handleDiagnosticAction(action, envelope);
}

const dispatchDiagnosticAction = createDiagnosticActionController({
  copyText: (text) => vscode.env.clipboard.writeText(text),
  openLog: () => outputChannel?.show(true),
  sendToSideAgent: (diagnostic, envelope, context) =>
    sendDiagnosticToSideAgent(diagnostic, envelope, context ?? extensionContext),
  explainWithChat: async (prompt) => {
    await vscode.env.clipboard.writeText(prompt);
    try {
      await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
    } catch {
      void vscode.window.showInformationMessage('VS Code Chat is unavailable. The bounded diagnostic prompt was copied instead.');
    }
  },
});

async function handleDiagnosticAction(
  action: string | undefined,
  envelope: JsonlViewDiagnosticEnvelope,
  options: Parameters<typeof dispatchDiagnosticAction>[2] = {},
): Promise<void> {
  await dispatchDiagnosticAction(action, envelope, options);
}

async function sendDiagnosticToSideAgent(
  diagnostic: SideAgentDiagnosticEvent,
  envelope: JsonlViewDiagnosticEnvelope,
  context: vscode.ExtensionContext | undefined,
): Promise<void> {
  let pendingDelivery: Promise<void> | undefined;
  await acpOperationLifetime.run(async () => {
    const profiles = readConfiguredAcpProfiles();
    if (profiles.invalidCount > 0) {
      appendOutputLog(outputChannel, 'acp-profile-config', JSON.stringify({ invalidCount: profiles.invalidCount }));
      if (profiles.profiles.length === 0) {
        void vscode.window.showInformationMessage('ACP agent configuration is invalid. Review jsonlView.acp.profiles or the legacy jsonlView.acp.command setting.');
        return;
      }
    }
    if (profiles.profiles.length > 0 || profiles.configured) {
      if (profiles.profiles.length === 0) {
        void vscode.window.showInformationMessage('No valid ACP agent profile is configured. Review jsonlView.acp.profiles in Settings.');
        return;
      }
      if (!vscode.workspace.isTrusted) {
        await vscode.env.clipboard.writeText(formatDiagnosticPrompt(envelope));
        if (!acpOperationLifetime.isOpen) return;
        void vscode.window.showInformationMessage('The workspace is untrusted, so the configured ACP agent was not launched. The bounded diagnostic prompt was copied instead.');
        return;
      }
      if (context !== undefined) {
        const profile = profiles.profiles.length === 1
          ? profiles.profiles[0]
          : await chooseAcpAgentProfile(profiles.profiles, acpOperationLifetime.signal);
        if (profile === undefined || !acpOperationLifetime.isOpen) return;
        await runDiagnosticViaAcp(envelope, context, profile);
        return;
      }
    }
    // Only ACP-owned selection and session work participates in shutdown.
    // An optional host command may never settle, so start it outside the
    // tracked lifetime and guard all of its follow-up effects after awaiting.
    const diagnostics = sideAgentDiagnostics;
    pendingDelivery = (async () => {
      const delivery = await diagnostics?.publish(diagnostic);
      if (!acpOperationLifetime.isOpen) return;
      appendOutputLog(outputChannel, 'side-agent-diagnostic', `kind=${diagnostic.kind} outcome=${delivery ?? 'unavailable'}`);
      if (delivery === 'delivered' || delivery === 'duplicate') return;

      // The external side-agent command is optional. Keep the fallback provider-neutral.
      const prompt = formatDiagnosticPrompt(envelope);
      await vscode.env.clipboard.writeText(prompt);
      if (!acpOperationLifetime.isOpen) return;
      void vscode.window.showInformationMessage('No side-agent MCP bridge is available. The bounded diagnostic prompt was copied instead.');
    })();
  });
  if (pendingDelivery !== undefined) void pendingDelivery.catch(() => {});
}

function sendConfiguredDiagnosticViaAcp(envelope: JsonlViewDiagnosticEnvelope, context: vscode.ExtensionContext): Promise<void> {
  return acpOperationLifetime.run(async () => {
    const profile = await selectConfiguredAcpAgentProfile((invalidCount) => {
      appendOutputLog(outputChannel, 'acp-profile-config', JSON.stringify({ invalidCount }));
    }, acpOperationLifetime.signal);
    if (profile === undefined || !acpOperationLifetime.isOpen) return;
    await runDiagnosticViaAcp(envelope, context, profile);
  });
}

async function runDiagnosticViaAcp(envelope: JsonlViewDiagnosticEnvelope, context: vscode.ExtensionContext, profile: AcpAgentProfile): Promise<void> {
  if (!acpOperationLifetime.isOpen) return;
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage('ACP agents can only be launched in a trusted workspace.');
    return;
  }
  const previousSession = acpSession;
  acpSession = undefined;
  await previousSession?.close();
  if (!acpOperationLifetime.isOpen) return;
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const source = activeResourceUri();
  const mcpServers: readonly AcpMcpServerStdio[] = source !== undefined && source.scheme === 'file' && isJsonlResource(source)
    ? [{
      name: 'jsonlview',
      command: process.execPath,
      args: [resolve(context.extensionPath, 'dist', 'mcp-server.cjs')],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'JSONLVIEW_EXTENSION_PATH', value: context.extensionPath },
        { name: 'JSONLVIEW_MCP_SOURCE_ID', value: 'active-jsonl' },
        { name: 'JSONLVIEW_MCP_SOURCE_PATH', value: source.fsPath },
      ],
    }]
    : [];
  const acpUpdates: unknown[] = [];
  let acpUpdatesBytes = 0;
  let acpUpdatesTruncated = false;
  let acpPromptResult: unknown;
  let acpSessionId: string | undefined;
  let cancellationRequested = false;
  let stage: AcpSessionStage = 'launch';
  let progress: AcpDiagnosticProgress | undefined;
  let awaitingPermission = false;
  const started = Date.now();
  const activeAcpSession = new AcpSessionManager({
    launch: {
      command: profile.command,
      args: profile.args,
      executionTarget: { kind: profile.executionTarget },
      ...(workspacePath === undefined ? {} : { cwd: workspacePath, sessionCwd: workspacePath }),
      sessionMcpServers: mcpServers,
      timeoutMs: profile.timeoutMs,
    },
    onStderr: (line) => appendOutputLog(outputChannel, 'acp-stderr', JSON.stringify({ bytes: Buffer.byteLength(line, 'utf8') })),
    onStage: (next) => {
      stage = next;
      progress?.report(next);
      appendOutputLog(outputChannel, 'acp-stage', JSON.stringify({ stage: next, elapsedMs: Date.now() - started }));
    },
    onRequestPermission: async (request, signal) => {
      if (signal.aborted) return { outcome: 'cancelled' };
      const options = request.options.filter((option) => option.kind === 'allow_once' || option.kind === 'reject_once');
      if (options.length === 0) return { outcome: 'cancelled' };
      const cancellation = new vscode.CancellationTokenSource();
      const abort = (): void => cancellation.cancel();
      signal.addEventListener('abort', abort, { once: true });
      try {
        awaitingPermission = true;
        progress?.report('permission');
        const picked = await vscode.window.showQuickPick(options.map((option) => ({
          label: option.name, description: option.kind === 'allow_once' ? 'Allow once' : 'Reject once', optionId: option.optionId,
        })), { title: 'ACP tool permission', placeHolder: request.toolCall.title ?? 'Choose a permission for this tool call', ignoreFocusOut: true }, cancellation.token);
        return picked === undefined || signal.aborted ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: picked.optionId };
      } finally {
        awaitingPermission = false;
        if (!cancellationRequested) progress?.report('session/prompt');
        signal.removeEventListener('abort', abort);
        cancellation.dispose();
      }
    },
    onUpdate: (event) => {
      const update = event.update;
      if (!awaitingPermission && !cancellationRequested && typeof update === 'object' && update !== null &&
        'sessionUpdate' in update && update.sessionUpdate === 'agent_message_chunk') progress?.report('receiving');
      if (acpUpdates.length >= ACP_TRANSCRIPT_MAX_UPDATES) {
        acpUpdatesTruncated = true;
        return;
      }
      let encoded: string;
      try { encoded = JSON.stringify(event); } catch { acpUpdatesTruncated = true; return; }
      const bytes = Buffer.byteLength(encoded, 'utf8');
      if (acpUpdatesBytes + bytes > ACP_TRANSCRIPT_MAX_BYTES) {
        acpUpdatesTruncated = true;
        return;
      }
      acpUpdates.push(JSON.parse(encoded) as unknown);
      acpUpdatesBytes += bytes;
    },
  });
  acpSession = activeAcpSession;
  try {
    await withAcpDiagnosticProgress(async (operationProgress) => {
      progress = operationProgress;
      const token = progress.token;
      const cancellation = token.onCancellationRequested(() => {
        cancellationRequested = true;
        progress?.report('cancelling');
        activeAcpSession.cancel();
      });
      try {
        if (!acpOperationLifetime.isOpen) return;
        if (token.isCancellationRequested) throw new AcpSessionCancelledError();
        acpSessionId = await activeAcpSession.start();
        if (token.isCancellationRequested) throw new AcpSessionCancelledError();
        acpPromptResult = await activeAcpSession.prompt(formatDiagnosticPrompt(envelope));
        cancellationRequested ||= token.isCancellationRequested;
      } finally {
        progress = undefined;
        cancellation.dispose();
      }
    });
    if (acpSession !== activeAcpSession) return;
    const cancelledByAgent = typeof acpPromptResult === 'object' && acpPromptResult !== null &&
      'stopReason' in acpPromptResult && acpPromptResult.stopReason === 'cancelled';
    const transcript = {
      schema: 'jsonlview.acp-transcript.v2',
      sessionId: acpSessionId,
      adapterId: profile.adapterId,
      agentProfileId: profile.id,
      protocolVersion: profile.protocolVersion,
      transport: profile.transport,
      executionTarget: profile.executionTarget,
      updates: acpUpdates,
      result: acpPromptResult,
      cancelled: cancellationRequested || cancelledByAgent,
      truncated: acpUpdatesTruncated,
    };
    const resultDocument = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(transcript, null, 2) });
    if (acpSession !== activeAcpSession) return;
    await vscode.window.showTextDocument(resultDocument, { preview: true });
    if (cancellationRequested || cancelledByAgent) {
      void vscode.window.showInformationMessage('The ACP diagnostic request was cancelled. The bounded transcript is open.');
    } else {
      void vscode.window.showInformationMessage('The bounded diagnostic was sent through the configured ACP agent.');
    }
  } catch (error) {
    if (acpSession !== activeAcpSession) return;
    if (error instanceof AcpSessionCancelledError) {
      void vscode.window.showInformationMessage('The ACP diagnostic request was cancelled.');
    } else {
      const { message, ...metadata } = describeAcpFailure(error, stage);
      appendOutputLog(outputChannel, 'acp-error', JSON.stringify({ ...metadata, elapsedMs: Date.now() - started }));
      void vscode.window.showErrorMessage(message, 'Open Output').then((action) => {
        if (action === 'Open Output') outputChannel?.show(true);
      });
    }
  } finally {
    const settlement = await activeAcpSession.close();
    if (settlement?.outcome === 'unknown') {
      appendOutputLog(outputChannel, 'acp-process-tree', 'outcome=unknown');
    }
    if (acpSession === activeAcpSession) acpSession = undefined;
  }
}

/** Production Host composition; the Navigator retains validation and grant lifetime. */
export function createSessionNavigator(context: vscode.ExtensionContext, revealRegistry: RevealIntentRegistry): SessionNavigatorService {
  return new SessionNavigatorService(context, revealRegistry, undefined, undefined, async roots => {
    const answer = await vscode.window.showWarningMessage('Authorize read-only Codex source access?', {
      modal: true, detail: 'Sessions root:\n' + vscode.Uri.parse(roots.rootUri).fsPath + '\n\nMetadata root:\n' + vscode.Uri.parse(roots.stateRootUri).fsPath
        + (roots.replacesLegacy ? '\n\nThis replaces the existing Codex configuration for this sessions folder.' : ''),
    }, 'Authorize source');
    return answer === 'Authorize source';
  });
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  acpOperationLifetime.open();
  extensionContext = context;
  outputChannel = vscode.window.createOutputChannel('JsonlView', { log: true });
  context.subscriptions.push(outputChannel);
  sideAgentDiagnostics = createSideAgentDiagnosticPort(
    (command, dispatch) => vscode.commands.executeCommand(command, dispatch),
    undefined,
    (diagnostic) => createMcpDiagnosticPlan(context.extensionPath, diagnostic),
  );
  appendOutputLog(outputChannel, 'activated', 'output-channel=JsonlView');
  const runtimeIdentity = captureRuntimeExecutionIdentity(context);
  appendExecutionIdentityLog(outputChannel, EXECUTION_IDENTITY, runtimeIdentity);
  const conflict = findExtensionContributionConflict(context.extension.id, vscode.extensions.all);
  if (conflict !== undefined) {
    appendOutputLog(outputChannel, 'activation-blocked', `conflict=${conflict.extensionId}`);
    const { diagnostic, envelope, notificationMessage } = buildActivationConflictPresentation(context.extension.id, conflict);
    lastDiagnostic = envelope;
    void (async () => {
      const action = await vscode.window.showErrorMessage(
        notificationMessage,
        SEND_TO_SIDE_AGENT, COPY_DIAGNOSTIC_CONTEXT, OPEN_JSONLVIEW_LOG,
      );
      await handleDiagnosticAction(action, envelope, { sideAgentDiagnostic: diagnostic, context });
    })();
    return;
  }
  const readCurrentOtlpSettings = () => readCurrentHostExecutionPolicy().otlp;
  const observabilitySink = createCompositeObservabilitySink({
    settings: readCurrentOtlpSettings(),
    writeOutputChannelWarning: (message) => appendOutputLog(outputChannel, 'otlp-initialization-warning', message),
  });
  activeObservabilitySink = observabilitySink;
  const observabilityLifecycle = startCompositeObservabilitySink(
    observabilitySink,
    (onSettingsChange) => vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(EXECUTION_POLICY_SETTING)
        || event.affectsConfiguration('jsonlView.telemetry.otlp')
        || event.affectsConfiguration('jsonlview.telemetry.otlp')) onSettingsChange();
    }),
    readCurrentOtlpSettings,
  );
  context.subscriptions.push(
    observabilityLifecycle.subscription,
    { dispose: () => { void observabilitySink.dispose(); } },
  );
  await observabilityLifecycle.ready;
  const revealRegistry = new RevealIntentRegistry();
  const navigator = createSessionNavigator(context, revealRegistry);
  activeNavigator = navigator;
  const readerPorts: Pick<StudioReaderAttachmentPorts, 'openDocument' | 'pageSize' | 'hooks' | 'waterfallPreference'> = {
    waterfallPreference: getWaterfallPreferenceOwner(context),
    openDocument: async (uri, signal) => {
      const cancellation = new vscode.CancellationTokenSource();
      const abort = () => cancellation.cancel();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) cancellation.cancel();
      try { return await JsonlViewDocument.create(uri, cancellation.token, undefined, undefined, undefined, currentOutputChannel); }
      finally { signal.removeEventListener('abort', abort); cancellation.dispose(); }
    },
    pageSize: uri => Math.min(RECORD_PAGE_LIMITS.maxRowsPerPage,
      Math.max(20, vscode.workspace.getConfiguration('jsonlView', uri).get<number>('pageSize', 100))),
    hooks: (document, target, current, address) => {
      if (!(document instanceof JsonlViewDocument)) return {};
      const binding = studioReaderViewBinding(address.attachmentId);
      // A Studio reader has its own view lease; do not replace the material facade's native URI registration.
      materials.activateView(binding.viewId, binding.epoch);
      const text = provider.registerStudioReaderSource(document, current);
      return {
        onReadOperationsConfiguration: (signal, isCurrent) => {
          if (!current() || !isCurrent()) throw new Error('Configuration is unavailable.');
          return readOperationsConfiguration(key => vscode.workspace.getConfiguration(undefined, document.uri).inspect(key), signal);
        },
        onAcceptedRawQuery: text.acceptQuery,
        onInitialSnapshotMismatch: (snapshot, signal) => document.recoverInitialSnapshot(snapshot, signal, current),
        onAcceptedRawSelection: text.acceptSelection,
        onReaderRetired: () => { materials.retireView(binding.viewId); text.dispose(); },
        onOpenRecordText: (ref, isCurrent) => text.open(ref, isCurrent),
        onOpenSessionNavigator: () => Promise.resolve(sessionsWorkbench.open()),
        onStudioMcpRequest: async (request, signal, isCurrent) =>
          sessionTools!.handleStudioRequest(request, signal, () => current() && isCurrent()),
        onMaterialRequest: (request, signal, isCurrent) => current() && isCurrent()
          ? materials.handleMaterial(request, binding, signal) : Promise.resolve({ materialProtocolVersion: 1, type: 'error', code: 'unavailable' }),
        onMaterialDelivered: reply => { if (current()) materials.markDelivered(reply, binding); },
        getPreviewStatus: () => navigator.previews.status(target.uri),
        onSavePreviewAs: isCurrent => navigator.previews.saveAs(target.uri, () => current() && isCurrent()),
      };
    },
  };
  const sessionsWorkbench = new SessionsWorkbenchProvider(context, navigator, readerPorts, outputChannel);
  activeSessionsWorkbench = sessionsWorkbench;
  const materials = new StudioMaterialHost(context, navigator);
  activeStudioMaterials = materials;
  void materials.start();
  const exactSnapshotIndex = process.platform !== 'win32'
    && vscode.env.remoteName === undefined && context.globalStorageUri.scheme === 'file'
    ? await createLocalExactSnapshotIndex(context.globalStorageUri.fsPath)
    : undefined;
  const provider = new JsonlViewProvider(context, revealRegistry, (target) => navigator.open(target), outputChannel,
    runtimeIdentity, navigator.previews, materials, navigator, exactSnapshotIndex, readerPorts);
  provider.setStudioReaderOwner(() => sessionsWorkbench.active, () => sessionsWorkbench.captureReaderAction());
  const openSessions = (isCurrent: () => boolean = () => true) => openSessionsWorkbenchRoute(
    current => provider.openEmbeddedSessionsFromNavigator(current),
    () => isCurrent() ? sessionsWorkbench.open() : 'unavailable',
    isCurrent,
  );
  const reportSessionsOpenResult = (result: NonNullable<Awaited<ReturnType<typeof openSessions>>>): void => {
    if (result.route === 'spa' && result.result === 'delivery-failed') {
      void vscode.window.showInformationMessage('Agent Sessions could not be delivered to the active JsonlView editor.');
    } else if (result.route === 'standalone' && result.result === 'unavailable') {
      void vscode.window.showInformationMessage('Agent Sessions workbench could not be opened.');
    }
  };
  sessionTools = registerSessionTools(context, vscode, { operationsChanged: change => provider.publishStudioMcpChanged(change), showOperations: async () => {
    const result = await provider.openStudioDrawer('mcp');
    if (result !== 'opened') void vscode.window.showInformationMessage(result === 'no-active-editor'
      ? 'Open a JsonlView editor to show MCP Operations in its Diagnostics drawer.'
      : 'MCP Operations could not be delivered to the active JsonlView editor.');
  } });
  provider.registerRecordTextDocuments();
  context.subscriptions.push(
    navigator.start(),
    navigator,
    materials,
    sessionsWorkbench,
    vscode.window.registerTreeDataProvider('jsonlView.sessionsEntry', {
      getTreeItem: (item: vscode.TreeItem) => item,
      getChildren: () => [],
    }),
    ...registerSessionsNavigationCommands(async () => {
      try {
        const result = await openSessions();
        if (result !== undefined) reportSessionsOpenResult(result);
      } catch (error) {
        logLifecycleFailure(outputChannel, 'webview_delivery', error);
        void vscode.window.showInformationMessage('Agent Sessions could not be opened.');
      }
    }),
    vscode.window.registerCustomEditorProvider('jsonlView.editor', provider, {
      supportsMultipleEditorsPerDocument: true,
      webviewOptions: { retainContextWhenHidden: false },
    }),
    vscode.commands.registerCommand('jsonlView.open', async (uri?: vscode.Uri) => {
      const target = uri ?? activeResourceUri();
      if (target === undefined) {
        void vscode.window.showInformationMessage('Select a JSONL or NDJSON file to open in JsonlView.');
        return;
      }
      if (!isJsonlResource(target)) {
        void vscode.window.showInformationMessage(
          "JsonlView currently supports .jsonl and .ndjson. Regular .json files stay with VS Code's JSON editor.",
        );
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, 'jsonlView.editor');
    }),
    vscode.commands.registerCommand('jsonlView.rebuildIndex', async () => provider.rebuildActiveDocument()),
    vscode.commands.registerCommand('jsonlView.exportRawSource', async (uri?: vscode.Uri, context?: unknown) => provider.exportRawSource(uri, context)),
    vscode.commands.registerCommand('jsonlView.exportRawRecords', async (uri?: vscode.Uri, context?: unknown) => provider.exportRawRecords(uri, context)),
    vscode.commands.registerCommand('jsonlView.recoverRawExport', async () => provider.recoverRawExport()),
    vscode.commands.registerCommand(QUERY_RUST_PAGE, async (uri?: vscode.Uri) => {
      const target = uri ?? provider.activeQueryResource();
      if (target === undefined || target.scheme !== 'file') {
        void vscode.window.showInformationMessage('Select a file-backed JSONL or NDJSON source before querying the Rust data plane.');
        return undefined;
      }
      if (!isJsonlResource(target)) {
        void vscode.window.showInformationMessage('The Rust data plane accepts JSONL and NDJSON sources only.');
        return undefined;
      }
      rustQueryBridge = loadRustQueryBridge(context.extensionPath, [dirname(target.fsPath)]);
      try {
        const page = rustQueryBridge.query({ sourcePath: target.fsPath, limit: 100, maxBytes: 1024 * 1024 });
        appendOutputLog(outputChannel, 'rust-query', JSON.stringify({ records: page.records.length, nextOrdinal: page.nextOrdinal, truncated: page.truncated }));
        const resultDocument = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(page, null, 2) });
        await vscode.window.showTextDocument(resultDocument, { preview: true });
        return page;
      } catch (error) {
        appendOutputLog(outputChannel, 'rust-query-error', error instanceof Error ? error.name : 'Error');
        void vscode.window.showErrorMessage('The Rust query capability is unavailable or rejected the bounded page. The normal JsonlView reader remains available.');
        return undefined;
      }
    }),
    vscode.commands.registerCommand(SEND_DIAGNOSTIC_VIA_ACP, async () => {
      await sendConfiguredDiagnosticViaAcp(currentDiagnostic(), context);
    }),
    vscode.commands.registerCommand('jsonlView.diagnoseWebview', async () => {
      const envelope = currentDiagnostic();
      lastDiagnostic = envelope;
      const action = await vscode.window.showInformationMessage('JsonlView prepared a bounded Webview diagnosis without source contents.', 'Explain with VS Code Chat', 'Copy diagnostic context');
      await handleDiagnosticAction(action, envelope);
    }),
    vscode.commands.registerCommand('jsonlView.showOutput', () => outputChannel?.show(true)),
    vscode.commands.registerCommand('jsonlView.explainLastDiagnostic', () => handleDiagnosticAction('Explain with VS Code Chat', currentDiagnostic())),
    vscode.commands.registerCommand('jsonlView.copyLastDiagnostic', () => vscode.env.clipboard.writeText(formatDiagnosticContext(currentDiagnostic()))),
    vscode.commands.registerCommand('jsonlView.sendLastDiagnosticToSideAgent', async () => {
      const envelope = currentDiagnostic();
      const sideAgentDiagnostic = envelope.stage === 'activation-contribution-conflict'
        ? buildActivationConflictDiagnostic(
          envelope.extension?.id ?? context.extension.id,
          { extensionId: 'unknown', contributionIds: [envelope.stage] },
        )
        : buildSideAgentDiagnostic(envelope);
      await sendDiagnosticToSideAgent(sideAgentDiagnostic, envelope, context);
    }),
    vscode.commands.registerCommand('jsonlView.sessionNavigator.mcpCapability', async () => {
      appendOutputLog(outputChannel, 'mcp-capability', JSON.stringify(MCP_NAVIGATION_CAPABILITY));
      const action = await vscode.window.showInformationMessage(
        'MCP navigation is experimental and disabled by default. No transport, process, network, or source write is enabled.',
        'Open JsonlView Log',
      );
      if (action === 'Open JsonlView Log') outputChannel?.show(true);
    }),
  );
  appendOutputLog(outputChannel, 'activated', 'commands-and-views=registered');
}

export async function deactivate(): Promise<void> {
  await sessionTools?.shutdown().catch(() => appendOutputLog(outputChannel, 'mcp-session-stop', 'outcome=unknown'));
  sessionTools = undefined;
  const sessionsWorkbench = activeSessionsWorkbench;
  activeSessionsWorkbench = undefined;
  sessionsWorkbench?.dispose();
  const pendingAcpOperations = acpOperationLifetime.close();
  const sessionClose = acpSession?.close();
  acpSession = undefined;
  const [, sessionSettlement] = await Promise.all([pendingAcpOperations, sessionClose]);
  if (sessionSettlement?.outcome === 'unknown') {
    appendOutputLog(outputChannel, 'acp-process-tree', 'outcome=unknown');
  }
  const observabilitySink = activeObservabilitySink;
  activeObservabilitySink = undefined;
  await observabilitySink?.dispose();
  const materials = activeStudioMaterials;
  activeStudioMaterials = undefined;
  await materials?.shutdown();
  const navigator = activeNavigator;
  activeNavigator = undefined;
  navigator?.dispose();
  await navigator?.previews.dispose();
  appendOutputLog(outputChannel, 'deactivated');
  sideAgentDiagnostics = undefined;
  rustQueryBridge = undefined;
  outputChannel = undefined;
}

function activeResourceUri(): vscode.Uri | undefined {
  const editorUri = vscode.window.activeTextEditor?.document.uri;
  if (editorUri !== undefined) return editorUri;

  const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  if (input === undefined) return undefined;
  if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) {
    return input.uri;
  }
  return undefined;
}
