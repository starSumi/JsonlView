import { lstat, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as vscode from 'vscode';
import type { MaterialResult } from '@application/materials';
import type { MaterialSelectionMessage, MaterialView } from '@shared/contracts/materials';
import type { MaterialWireReply, MaterialWireRequest } from '@shared/contracts/material-wire';
import { probeMaterialLockCapability } from './materials/lock-capability-probe';
import { NativeMaterialService } from './materials/native-service';
import type { MaterialOperation } from './materials/store-model';
import type { SessionNavigatorService } from '@experimental/session-navigator/session-navigator-service';
import type { IntakeStatusReply, SourceDropMessage } from '@shared/contracts/intake';
import type { StudioIntakeOutcome } from '@experimental/session-navigator/studio-intake';

export interface StudioMaterialHostDocument {
  readonly uri: vscode.Uri;
  readonly whenDisposed: () => Promise<void>;
}

/**
 * Composition boundary for the durable material owner. Startup is deliberately
 * inert on remote/virtual hosts; callers can always use Navigator previews.
 */
export class StudioMaterialHost implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly navigator: SessionNavigatorService;
  private readonly lifetime = new AbortController();
  private readonly documents = new Map<string, StudioMaterialHostDocument>();
  private readonly pendingDocuments = new Map<string, Array<(document: StudioMaterialHostDocument) => void>>();
  private readonly selections = new WeakMap<StudioMaterialHostDocument, MaterialSelectionMessage>();
  private readonly activeViews = new Map<string, string>();
  private contextPublisher: ((document: StudioMaterialHostDocument, selected: MaterialSelectionMessage) => void) | undefined;
  private service: NativeMaterialService | undefined;
  private startup: Promise<NativeMaterialService | undefined> | undefined;
  private shutdownOperation: Promise<void> | undefined;
  private disposed = false;

  public constructor(context: vscode.ExtensionContext, navigator: SessionNavigatorService) {
    this.context = context;
    this.navigator = navigator;
  }

  public start(): Promise<NativeMaterialService | undefined> {
    this.startup ??= this.initialize();
    return this.startup;
  }

  public registerDocument(document: StudioMaterialHostDocument): void {
    const key = document.uri.toString();
    this.documents.set(key, document);
    for (const resolveDocument of this.pendingDocuments.get(key) ?? []) resolveDocument(document);
    this.pendingDocuments.delete(key);
    void document.whenDisposed().finally(() => {
      if (this.documents.get(key) === document) this.documents.delete(key);
      this.selections.delete(document);
    });
  }

  public unregisterDocument(document: StudioMaterialHostDocument): void {
    if (this.documents.get(document.uri.toString()) === document) this.documents.delete(document.uri.toString());
    this.selections.delete(document);
  }
  public get enabled(): boolean { return this.service !== undefined && !this.disposed; }
  public get current(): NativeMaterialService | undefined { return this.service; }
  public currentSelection(document: StudioMaterialHostDocument): MaterialSelectionMessage | undefined {
    return this.documents.get(document.uri.toString()) === document ? this.selections.get(document) : undefined;
  }
  public activateView(viewId: string, epoch: string): void {
    if (this.disposed || this.activeViews.get(viewId) === epoch) return;
    this.activeViews.set(viewId, epoch);
    this.navigator.setStudioIntakeOwner(viewId, epoch);
    this.service?.activateView(viewId, epoch);
  }
  public retireView(viewId: string): void { this.activeViews.delete(viewId); this.navigator.setStudioIntakeOwner(viewId); this.service?.retireView(viewId); }
  public setContextPublisher(publisher: (document: StudioMaterialHostDocument, selected: MaterialSelectionMessage) => void): void { this.contextPublisher = publisher; }

  public async contextFor(document: StudioMaterialHostDocument, signal: AbortSignal): Promise<MaterialView | undefined> {
    await this.start();
    const selected = this.currentSelection(document);
    const service = this.service;
    if (selected === undefined || service === undefined) return undefined;
    const result = await service.view(selected, signal);
    return result.ok ? result.value : undefined;
  }

  public async handleMaterial(request: MaterialWireRequest, binding: { viewId: string; epoch: string }, signal: AbortSignal,
    currentSelection?: MaterialSelectionMessage): Promise<MaterialWireReply> {
    await this.start();
    const service = this.service;
    if (service === undefined) return errorReply('unavailable');
    if (request.type === 'list') {
      const result = await service.list({ limit: request.limit, ...(request.cursor === undefined ? {} : { cursor: request.cursor }) }, signal);
      const current = currentSelection === undefined ? undefined : await service.view(currentSelection, signal);
      return result.ok ? { materialProtocolVersion: 1, type: 'page', page: result.value,
        ...(current?.ok ? { currentMaterial: current.value } : {}) } : errorReply(result.code);
    }
    if (request.type === 'open') {
      const result = await service.open(request.selected, signal);
      return result.ok ? { materialProtocolVersion: 1, type: 'opened' } : errorReply(result.code);
    }
    if (request.type === 'ack') {
      const result = await service.acknowledge({ operationId: request.operationId, ...binding }, signal);
      return result.ok ? { materialProtocolVersion: 1, type: 'acknowledged', operationId: request.operationId } : errorReply(result.code);
    }
    if (request.type === 'inspect') return this.inspect(service, request.operationId, signal);
    const issued = service.issueSaveAs(request.selected, binding);
    if (!issued.ok) return errorReply(issued.code);
    const result = await service.saveAs({ selected: request.selected, operationId: issued.value.operationId, ...binding }, signal);
    if (result.ok) return { materialProtocolVersion: 1, type: 'operation', operationId: issued.value.operationId, state: 'verified', receiptId: result.value.receiptId };
    return operationFailure(issued.value.operationId, result.code);
  }

  public markDelivered(reply: MaterialWireReply, binding: { viewId: string; epoch: string }): void {
    if (reply.type !== 'operation' || !['verified', 'retained', 'failed', 'cancelled'].includes(reply.state)) return;
    this.service?.markDelivered({ operationId: reply.operationId, ...binding });
  }

  public markIntakeDelivered(reply: IntakeStatusReply, binding: { viewId: string; epoch: string }): void {
    if (reply.operationId === undefined) return;
    this.service?.markDelivered({ operationId: reply.operationId, ...binding });
  }

  public async intake(message: SourceDropMessage, binding: { viewId: string; epoch: string }, signal: AbortSignal, isCurrent: () => boolean): Promise<IntakeStatusReply> {
    await this.start();
    const temporary = async (operation: () => Promise<boolean>): Promise<StudioIntakeOutcome> => ({ accepted: await operation(), opened: true });
    if (message.type === 'import-jsonl') {
      if (this.service === undefined) return this.statusFromOutcome(await temporary(() => this.navigator.openTemporaryStudioText(message.text, signal)), 'Temporary preview opened; durable material storage is unavailable.');
      const imported = await this.service.importPaste({ text: message.text, displayName: 'pasted.jsonl', ...binding }, signal);
      if (!imported.ok) return this.statusError(imported.code);
      const selected = { materialId: imported.value.material.materialId, expectedRevision: imported.value.material.revision };
      const opened = await this.service.open(selected, signal);
      return this.statusFromOutcome({ accepted: true, opened: opened.ok, operationId: imported.value.operationId, material: imported.value.material },
        opened.ok ? 'Pasted JSONL retained and opened. Provenance and Save As are available in Material History.' : 'Pasted JSONL retained; open it from Material History.');
    }
    return this.navigator.handleStudioIntake(message, signal, isCurrent, {
      openSourceReference: async (uri, origin, actionSignal, current) => {
        if (this.service === undefined) return temporary(() => this.navigator.openTemporaryStudioUri(uri, actionSignal));
        const grant = await this.navigator.authorizeStudioSource(uri, actionSignal, current);
        if (grant === undefined) return { accepted: false, opened: false };
        const imported = await this.service!.importReference({ uri: pathToFileURL(uri.fsPath).href, displayName: basename(uri.fsPath), origin, ...binding }, actionSignal);
        if (!imported.ok) return { accepted: false, opened: false, message: `Import failed: ${imported.code}.` };
        const selected = { materialId: imported.value.material.materialId, expectedRevision: imported.value.material.revision };
        const opened = await this.service!.open(selected, actionSignal);
        return { accepted: true, opened: opened.ok, operationId: imported.value.operationId, material: imported.value.material,
          message: opened.ok ? 'Original source imported and opened. Provenance and Save As are available in Material History.' : 'Original source imported; open it from Material History.' };
      },
      importText: async (text, actionSignal) => {
        if (this.service === undefined) return temporary(() => this.navigator.openTemporaryStudioText(text, actionSignal));
        const imported = await this.service.importPaste({ text, displayName: 'pasted.jsonl', ...binding }, actionSignal);
        if (!imported.ok) return { accepted: false, opened: false, message: `Import failed: ${imported.code}.` };
        const selected = { materialId: imported.value.material.materialId, expectedRevision: imported.value.material.revision };
        const opened = await this.service.open(selected, actionSignal);
        return { accepted: true, opened: opened.ok, operationId: imported.value.operationId, material: imported.value.material,
          message: opened.ok ? 'Pasted JSONL retained and opened. Provenance and Save As are available in Material History.' : 'Pasted JSONL retained; open it from Material History.' };
      },
    }, binding).then(reply => reply);
  }

  public async connect(signal: AbortSignal, isCurrent: () => boolean): Promise<IntakeStatusReply> {
    return this.navigator.connectStudioAgent(signal, isCurrent);
  }

  public dispose(): void {
    void this.shutdown();
  }

  public async shutdown(): Promise<void> {
    this.shutdownOperation ??= (async () => {
      this.disposed = true;
      this.lifetime.abort();
      const service = this.service;
      this.service = undefined;
      for (const viewId of this.activeViews.keys()) this.navigator.setStudioIntakeOwner(viewId);
      this.documents.clear(); this.pendingDocuments.clear(); this.activeViews.clear();
      await this.startup?.catch(() => undefined);
      await service?.dispose();
    })();
    await this.shutdownOperation;
  }

  private async initialize(): Promise<NativeMaterialService | undefined> {
    if (this.disposed || vscode.env.remoteName !== undefined || this.context.globalStorageUri.scheme !== 'file') return undefined;
    const storageRoot = resolve(this.context.globalStorageUri.fsPath);
    if (/^[\\/]{2}/u.test(storageRoot)) return undefined;
    try {
      await mkdir(storageRoot, { recursive: true, mode: 0o700 });
      const rootInfo = await lstat(storageRoot);
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return undefined;
      const probe = await probeMaterialLockCapability(storageRoot, this.lifetime.signal);
      if (!probe.ok || this.disposed) return undefined;
      const created = await NativeMaterialService.create({ storageRoot, lockCapability: probe.value,
        authorize: async (input, signal) => this.authorize(input.uri, input.storage, input.selected, signal),
        openFile: (input, signal) => this.openFile(input.uri, input.selected, signal),
        chooseDestination: (selected, signal) => this.chooseDestination(selected, signal),
      }, this.lifetime.signal);
      if (!created.ok || this.disposed) { if (created.ok) await created.value.dispose(); return undefined; }
      this.service = created.value;
      for (const [viewId, epoch] of this.activeViews) created.value.activateView(viewId, epoch);
      return created.value;
    } catch { return undefined; }
  }

  private async authorize(uri: string, storage: 'source-reference' | 'managed-copy', _selected: MaterialSelectionMessage, signal: AbortSignal): Promise<string | undefined> {
    if (signal.aborted || !vscode.workspace.isTrusted || storage === 'managed-copy') return signal.aborted || !vscode.workspace.isTrusted ? undefined : 'managed-copy';
    const target = vscode.Uri.parse(uri, true);
    return this.navigator.studioSourceGrant(target)
      ?? await this.navigator.authorizeStudioSource(target, signal, () => !signal.aborted);
  }

  private async openFile(uri: string, selected: MaterialSelectionMessage, signal: AbortSignal): Promise<MaterialResult<{ state: 'opened'; closed: Promise<void> }>> {
    if (signal.aborted || this.disposed) return { ok: false, code: 'cancelled' };
    const target = vscode.Uri.parse(uri, true);
    if (target.scheme !== 'file') return { ok: false, code: 'invalid-input' };
    const existing = this.documents.get(target.toString());
    try {
      await vscode.commands.executeCommand('vscode.openWith', target, 'jsonlView.editor');
      if (signal.aborted || this.disposed) return { ok: false, code: 'cancelled' };
      const document = existing ?? await this.waitForDocument(target, signal);
      if (signal.aborted || this.disposed) return { ok: false, code: 'cancelled' };
      if (this.documents.get(target.toString()) !== document) return { ok: false, code: 'unavailable' };
      this.selections.set(document, selected);
      this.contextPublisher?.(document, selected);
      return { ok: true, value: { state: 'opened', closed: document.whenDisposed() } };
    } catch { return { ok: false, code: signal.aborted || this.disposed ? 'cancelled' : 'unavailable' }; }
  }

  private async waitForDocument(uri: vscode.Uri, signal: AbortSignal): Promise<StudioMaterialHostDocument> {
    if (signal.aborted || this.disposed) throw new Error('cancelled');
    const existing = this.documents.get(uri.toString());
    if (existing !== undefined) return existing;
    return await new Promise<StudioMaterialHostDocument>((resolveDocument, reject) => {
      const key = uri.toString();
      let resolveOnce: (document: StudioMaterialHostDocument) => void;
      const finish = (error?: Error, document?: StudioMaterialHostDocument): void => {
        clearTimeout(timeout); signal.removeEventListener('abort', onAbort);
        this.pendingDocuments.set(key, (this.pendingDocuments.get(key) ?? []).filter(item => item !== resolveOnce));
        if ((this.pendingDocuments.get(key) ?? []).length === 0) this.pendingDocuments.delete(key);
        if (error !== undefined) reject(error); else resolveDocument(document!);
      };
      const onAbort = (): void => finish(new Error('cancelled'));
      const timeout = setTimeout(() => finish(new Error('open timed out')), 10_000);
      resolveOnce = (document) => finish(undefined, document);
      signal.addEventListener('abort', onAbort, { once: true });
      this.pendingDocuments.set(key, [...(this.pendingDocuments.get(key) ?? []), resolveOnce]);
    });
  }

  private async chooseDestination(_selected: MaterialSelectionMessage, signal: AbortSignal): Promise<string | undefined> {
    if (signal.aborted) return undefined;
    const target = await vscode.window.showSaveDialog({ title: 'Save material as a verified JSONL copy', filters: { 'JSONL / NDJSON': ['jsonl', 'ndjson'] } });
    return !signal.aborted && target?.scheme === 'file' ? pathToFileURL(target.fsPath).href : undefined;
  }

  private async inspect(service: NativeMaterialService, operationId: string, signal: AbortSignal): Promise<MaterialWireReply> {
    const found = await service.lookup(operationId, signal);
    if (!found.ok) return errorReply(found.code);
    return mapOperation(found.value, operationId);
  }

  private statusFromOutcome(outcome: StudioIntakeOutcome, text: string): IntakeStatusReply {
    return { intakeProtocolVersion: 1, type: 'status', state: outcome.accepted ? 'success' : 'idle', text,
      ...(outcome.operationId === undefined || outcome.material === undefined ? {} : { operationId: outcome.operationId, material: outcome.material }) };
  }
  private statusError(code: string): IntakeStatusReply { return { intakeProtocolVersion: 1, type: 'status', state: 'error', text: `Material import failed: ${code}.` }; }
}

function errorReply(code: string): MaterialWireReply { return { materialProtocolVersion: 1, type: 'error', code: normalizeCode(code) }; }
function operationFailure(operationId: string, code: string): MaterialWireReply {
  return { materialProtocolVersion: 1, type: 'operation', operationId, state: code === 'cancelled' ? 'cancelled' : code === 'recovery-required' ? 'unknown' : 'failed', ...(code === 'cancelled' || code === 'recovery-required' ? {} : { code: normalizeCode(code) }) };
}
function mapOperation(operation: MaterialOperation | null, operationId: string): MaterialWireReply {
  if (operation === null) return { materialProtocolVersion: 1, type: 'operation', operationId, state: 'unknown' };
  if (operation.state !== 'terminal') return operationFailure(operationId, 'recovery-required');
  if (operation.outcome === 'cancelled') return { materialProtocolVersion: 1, type: 'operation', operationId, state: 'cancelled' };
  if (operation.outcome !== 'succeeded') return { materialProtocolVersion: 1, type: 'operation', operationId, state: 'failed', code: 'io-failed' };
  const receiptId = operation.result?.receiptId;
  if (typeof receiptId !== 'string') return operationFailure(operationId, 'recovery-required');
  return { materialProtocolVersion: 1, type: 'operation', operationId,
    state: operation.intent.kind === 'retain-reference' || operation.intent.kind === 'retain-managed' ? 'retained' : 'verified', receiptId };
}
function normalizeCode(code: string): 'invalid-input' | 'unauthorized' | 'unavailable' | 'source-changed' | 'stale-revision' | 'capacity' | 'busy' | 'cancelled' | 'io-failed' | 'recovery-required' | 'unsupported' {
  return ['invalid-input', 'unauthorized', 'unavailable', 'source-changed', 'stale-revision', 'capacity', 'busy', 'cancelled', 'io-failed', 'recovery-required', 'unsupported'].includes(code)
    ? code as ReturnType<typeof normalizeCode> : 'unavailable';
}
