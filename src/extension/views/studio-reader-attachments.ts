import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import { DocumentController, type DocumentControllerHooks, type MessageChannel } from '../document-controller';
import type { IntegratedJsonlSession } from '../integrated-session/integrated-session';
import { DocumentGraphController } from '../document-graph';
import { isStudioReaderEnvelope, sameStudioReaderAddress, STUDIO_READER_VERSION, type StudioReaderAddress, type StudioReaderAttached, type StudioReaderRetired } from '@shared/contracts/studio-reader';
import type { ValidatedSessionOpenTarget } from '@experimental/session-navigator/session-navigator-service';
import type { RevealOpenResult } from '@experimental/session-navigator/reveal-intents';
import { validateWebviewRequest } from '../message-validation';
import { isStartupStageReceipt } from '@shared/contracts/errors';
import { appendOutputLog, type JsonlViewOutputChannel } from '../observability/output-log';
import type { StudioActionDocument } from './reader-action-target';

export interface StudioReaderDocument {
  readonly session: IntegratedJsonlSession;
  addMessageChannel(channel: MessageChannel): { dispose(): void };
  resetRecovery(): void;
  dispose(): void;
}

export type StudioReaderActionTarget = StudioActionDocument<{ readonly uri: vscode.Uri; readonly session: IntegratedJsonlSession }> | false | undefined;
export interface StudioReaderAttachmentPorts {
  readonly generation: string;
  readonly canUse: () => boolean;
  readonly openDocument: (uri: vscode.Uri, signal: AbortSignal) => Promise<StudioReaderDocument>;
  readonly postMessage: (message: unknown) => PromiseLike<boolean>;
  readonly retryVisibleRetirement?: boolean;
  readonly pageSize: (uri: vscode.Uri) => number;
  readonly waterfallPreference?: NonNullable<DocumentControllerHooks['waterfallPreference']>;
  readonly hooks?: (document: StudioReaderDocument, target: ValidatedSessionOpenTarget, current: () => boolean, address: StudioReaderAddress) => DocumentControllerHooks & { onReaderRetired?: () => void };
  readonly output?: JsonlViewOutputChannel;
}
type OpenResult = Extract<RevealOpenResult, { kind: 'session-reveal' }>;
type RetirementCause = 'unavailable' | 'superseded' | 'delivery' | 'reveal' | 'timeout' | 'signal' | 'open' | 'hidden' | 'authority' | 'disposed' | 'source-validation' | 'page-restore' | 'native-activation';
interface Opening { readonly revision: number; readonly lifetime: AbortController }
interface Attachment {
  readonly address: StudioReaderAddress;
  readonly target: ValidatedSessionOpenTarget;
  readonly document: StudioReaderDocument;
  readonly controller: DocumentController;
  readonly channel: { dispose(): void };
  readonly settle: (result: OpenResult | undefined) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanup: (() => void) | undefined;
  acknowledged: boolean;
  admission: boolean;
}

/** Exact acknowledged selection and document observation, without reusable source authority. */
export interface ConfirmedStudioSession {
  readonly address: StudioReaderAddress;
  readonly sourceId: string;
  readonly catalogGeneration: string;
  readonly nativeId: string;
  readonly canonicalUri: string;
  readonly anchorOrdinal: string;
  readonly ownerCurrent: () => boolean;
  readonly validateObservedSource: (signal: AbortSignal) => Promise<boolean>;
}

/** One panel, one accepted reader and one supersedable pending source open. */
export class StudioReaderAttachments {
  private revision = 0;
  private pending: Opening | undefined;
  private active: Attachment | undefined;
  private disposed = false;
  private resumption: AbortController | undefined;
  private retired: StudioReaderRetired | undefined;
  private retirementFlight: { readonly retired: StudioReaderRetired; readonly promise: Promise<boolean> } | undefined;
  private factoryAvailable: Promise<void> = Promise.resolve();
  private sourceValidation: { readonly active: Attachment; readonly lifetime: AbortController; readonly promise: Promise<boolean> } | undefined;
  private readonly ports: StudioReaderAttachmentPorts;
  public constructor(ports: StudioReaderAttachmentPorts) { this.ports = ports; }

  /** Undefined means the native document owns the view. False means its reader is unsettled. */
  public captureActionDocument(): StudioReaderActionTarget {
    const active = this.active;
    if (this.pending || this.retired) return false;
    if (active === undefined) return undefined;
    const current = () => this.active === active && active.acknowledged && active.admission
      && this.pending === undefined && this.available() && active.target.isAuthorized();
    return current() ? { document: { uri: active.target.uri, session: active.document.session }, current } : false;
  }

  public captureConfirmedSession(): ConfirmedStudioSession | undefined {
    const active = this.active;
    if (!active?.acknowledged || !active.admission || this.pending || !this.available() || !active.target.isAuthorized()) return undefined;
    const ownerCurrent = (): boolean => this.available() && this.active === active && active.admission && active.acknowledged && !this.pending;
    return { address: { ...active.address }, sourceId: active.target.intent.sourceId, catalogGeneration: active.target.intent.catalogGeneration,
      nativeId: active.target.intent.nativeId, canonicalUri: active.target.uri.toString(), anchorOrdinal: active.target.intent.anchorOrdinal,
      ownerCurrent,
      validateObservedSource: async signal => {
        if (!ownerCurrent() || signal.aborted) return false;
        try { return await active.document.session.validateObservedSource(signal) && ownerCurrent() && !signal.aborted; }
        catch { return false; }
      } };
  }

  public retireConfirmed(expected: StudioReaderAddress): void { this.retireActive(expected, 'unavailable', 'page-restore'); }

  /** Catalog changes reobserve the accepted document; they never open a replacement. */
  public validateSource(): Promise<boolean> {
    const active = this.active;
    if (!active?.acknowledged || !active.admission || !this.available()) return Promise.resolve(false);
    if (!active.target.isAuthorized()) {
      this.retireActive(active.address, 'unavailable', 'authority');
      return Promise.resolve(false);
    }
    if (this.sourceValidation?.active === active && !this.sourceValidation.lifetime.signal.aborted) return this.sourceValidation.promise;
    const lifetime = new AbortController();
    const promise: Promise<boolean> = Promise.resolve().then(async () => {
      let valid = false;
      try { valid = await active.document.session.validateObservedSource(lifetime.signal); }
      catch { /* A failed observation can retire only the exact captured attachment. */ }
      if (lifetime.signal.aborted || this.active !== active || !active.admission || !this.available()) return false;
      if (!valid || !active.target.isAuthorized()) {
        this.retireActive(active.address, 'unavailable', 'source-validation');
        return false;
      }
      return true;
    }).finally(() => { if (this.sourceValidation?.promise === promise) this.sourceValidation = undefined; });
    this.sourceValidation = { active, lifetime, promise };
    return promise;
  }

  public async open(target: ValidatedSessionOpenTarget): Promise<OpenResult | undefined> {
    if (!this.available() || !target.isCurrentAndAuthorized()) return undefined;
    this.resumption?.abort();
    this.pending?.lifetime.abort();
    const opening: Opening = { revision: ++this.revision, lifetime: new AbortController() };
    this.pending = opening;
    const signal = AbortSignal.any([target.signal, opening.lifetime.signal]);
    const current = () => this.pending === opening && !signal.aborted && this.available() && target.isCurrentAndAuthorized();
    let document: StudioReaderDocument | undefined;
    let releaseFactory: (() => void) | undefined;
    let installed: StudioReaderAddress | undefined;
    try {
      if (!await this.fileIsCanonical(target, current)) return undefined;
      await this.factoryAvailable;
      if (!current()) return undefined;
      this.factoryAvailable = new Promise(resolve => { releaseFactory = resolve; });
      document = await this.ports.openDocument(target.uri, signal);
      if (!current() || !await this.fileIsCanonical(target, current) || !await document.session.validateObservedSource(signal) || !current()) return undefined;
      const ownedDocument = document;
      const address: StudioReaderAddress = { generation: this.ports.generation, attachmentId: randomUUID(), navigationRevision: opening.revision };
      const authorized = () => this.available() && this.active?.address.attachmentId === address.attachmentId
        && this.active.admission && target.isAuthorized();
      const channel: MessageChannel = { postMessage: async payload => {
        if (!authorized()) return Promise.resolve(false);
        const accepted = await this.ports.postMessage({ ...address, type: 'STUDIO_READER_MESSAGE', protocolVersion: STUDIO_READER_VERSION, payload });
        return accepted && authorized();
      } };
      let settle!: (value: OpenResult | undefined) => void;
      const result = new Promise<OpenResult | undefined>(resolve => { settle = resolve; });
      const hooks = this.ports.hooks?.(ownedDocument, target, authorized, address);
      const controller = new DocumentController(ownedDocument.session, channel, {
        ...hooks,
        ...(this.ports.waterfallPreference ? { waterfallPreference: this.ports.waterfallPreference } : {}),
        graph: new DocumentGraphController(ownedDocument.session, authorized),
        beforeRebuild: () => ownedDocument.resetRecovery(),
        isRebuildAuthorized: authorized,
        isRevealAuthorized: () => authorized(),
        validateRevealSource: () => ownedDocument.session.validateObservedSource(new AbortController().signal),
        onReady: async isCurrent => {
          if (!authorized() || !isCurrent() || !current()) return;
          await hooks?.onReady?.(isCurrent);
          const reveal = await controller.revealRow({ sourceId: target.intent.sourceId, nativeId: target.intent.nativeId,
            anchorOrdinal: target.intent.anchorOrdinal }, () => authorized() && current());
          if (current() && authorized() && reveal.outcome === 'shown') {
            const snapshot = ownedDocument.session.getSummary().snapshot;
            const delivered = await this.ports.postMessage({ ...address, type: 'STUDIO_READER_SHOWN', protocolVersion: STUDIO_READER_VERSION,
              source: { documentId: snapshot.documentId, generation: snapshot.generation, ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }) },
              selected: { sourceId: target.intent.sourceId, generation: target.intent.catalogGeneration, nativeId: target.intent.nativeId } });
            if (!delivered || !current() || !authorized()) { this.retireActive(address, 'unavailable', 'delivery'); return; }
            if (this.active && sameStudioReaderAddress(this.active.address, address)) {
              this.active.acknowledged = true;
              clearTimeout(this.active.timer);
            }
            settle({ ...reveal, kind: 'session-reveal' });
          } else { settle({ ...reveal, kind: 'session-reveal' }); this.retireActive(address, 'unavailable', 'reveal'); }
        },
      });
      this.retireActive(undefined, 'superseded', 'superseded');
      const timer = setTimeout(() => this.retireActive(address, 'unavailable', 'timeout'), 7000);
      this.active = { address, target, document: ownedDocument, controller, channel: ownedDocument.addMessageChannel(channel), settle, timer, cleanup: hooks?.onReaderRetired, acknowledged: false, admission: true };
      installed = address;
      document = undefined;
      releaseFactory?.();
      releaseFactory = undefined;
      const cancelUnacknowledged = () => { if (this.active && !this.active.acknowledged) this.retireActive(address, 'unavailable', 'signal'); };
      signal.addEventListener('abort', cancelUnacknowledged, { once: true });
      const snapshot = ownedDocument.session.getSummary().snapshot;
      const attached: StudioReaderAttached = { ...address, type: 'STUDIO_READER_ATTACHED', protocolVersion: STUDIO_READER_VERSION,
        source: { uri: target.uri.toString(), documentId: snapshot.documentId, generation: snapshot.generation,
          ...(this.ports.waterfallPreference ? { waterfallPreference: this.ports.waterfallPreference.read() } : {}),
          ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }), pageSize: this.ports.pageSize(target.uri) } };
      try {
        if (!current() || !await this.ports.postMessage(attached) || !current()) { this.retireActive(address, 'unavailable', 'delivery'); return undefined; }
        return await result;
      } finally { signal.removeEventListener('abort', cancelUnacknowledged); }
    } catch {
      if (installed) this.retireActive(installed, 'unavailable', 'open');
      return undefined;
    } finally {
      if (document) { document.dispose(); await document.session.dispose(); }
      releaseFactory?.();
      if (this.pending === opening) this.pending = undefined;
    }
  }

  public async handleMessage(value: unknown): Promise<boolean> {
    if (!isStudioReaderEnvelope(value) || value.type !== 'STUDIO_READER_REQUEST') return false;
    const active = this.active;
    if (!active || !sameStudioReaderAddress(value, active.address) || !this.available() || !active.admission || !active.target.isAuthorized()) return true;
    if (isStartupStageReceipt(value.payload)) return true;
    const validated = validateWebviewRequest(value.payload);
    if (!validated.ok || !validated.request) return true;
    await active.controller.handleMessage(validated.request);
    return true;
  }

  public suspend(): void {
    this.resumption?.abort();
    this.sourceValidation?.lifetime.abort();
    if (this.active) this.active.admission = false;
    this.pending?.lifetime.abort();
    this.active?.controller.cancelActive();
    if (this.active && !this.active.acknowledged) this.retireActive(this.active.address, 'unavailable', 'hidden');
  }
  public invalidateAuthority(): void {
    this.retireSelection('authority');
  }
  public returnToNativeDocument(): void {
    this.retireSelection('native-activation');
  }
  private retireSelection(cause: 'authority' | 'native-activation'): void {
    this.resumption?.abort();
    this.sourceValidation?.lifetime.abort();
    this.pending?.lifetime.abort();
    this.retireActive(undefined, 'unavailable', cause);
  }
  public dispose(): void {
    this.disposed = true;
    this.resumption?.abort();
    this.sourceValidation?.lifetime.abort();
    this.pending?.lifetime.abort();
    this.retireActive(undefined, 'unavailable', 'disposed');
  }
  /** The retained singleton must revalidate before requests or source publication resume. */
  public async resume({ retryNativeRetirement = false }: { retryNativeRetirement?: boolean } = {}): Promise<boolean> {
    this.resumption?.abort();
    this.sourceValidation?.lifetime.abort();
    const resumption = new AbortController();
    this.resumption = resumption;
    const active = this.active;
    if (active) active.admission = false;
    const current = () => this.resumption === resumption && !resumption.signal.aborted && this.available();
    try {
      if (!current()) return false;
      const earlierFlight = this.retirementFlight;
      const retired = this.retired;
      const ownsRetirement = () => retired !== undefined && this.retired === retired && current();
      let delivered = await this.replayRetirement();
      // A delivery begun before this visibility barrier may fail while we join it.
      if (!delivered && earlierFlight?.retired === retired && ownsRetirement()) delivered = await this.replayRetirement();
      // OPENED completes the client handshake. Retry one fresh rejection for this exact retirement.
      if (!delivered && retryNativeRetirement && active === undefined && ownsRetirement()) delivered = await this.replayRetirement();
      if (!delivered || !current()) return false;
      if (!active) return this.active === undefined;
      if (this.active !== active) return false;
      let valid = false;
      try { valid = active.target.isAuthorized() && await active.document.session.validateObservedSource(resumption.signal); }
      catch { /* A source validation failure retires only the source captured by this barrier. */ }
      if (!current() || this.active !== active) return false;
      if (!valid || !active.target.isAuthorized()) {
        this.retireActive(active.address, 'unavailable', 'source-validation');
        return await this.replayRetirement() && current() && this.active === undefined;
      }
      active.admission = true;
      return true;
    } finally {
      if (this.resumption === resumption) this.resumption = undefined;
    }
  }
  private replayRetirement(): Promise<boolean> {
    const retired = this.retired;
    if (!retired) return Promise.resolve(true);
    if (this.retirementFlight?.retired === retired) return this.retirementFlight.promise;
    // Install the exact flight before invoking the port, including synchronous failures.
    let delivered!: (accepted: boolean) => void;
    const delivery = new Promise<boolean>(resolve => { delivered = resolve; });
    const promise = delivery.then(accepted => {
      if (accepted && this.retired === retired) this.retired = undefined;
      return accepted && this.retired === undefined;
    });
    const flight = { retired, promise };
    this.retirementFlight = flight;
    void promise.then(() => { if (this.retirementFlight === flight) this.retirementFlight = undefined; });
    try { void Promise.resolve(this.ports.postMessage(retired)).then(delivered, () => delivered(false)); }
    catch { delivered(false); }
    return promise;
  }
  private available(): boolean { return !this.disposed && this.ports.canUse(); }
  private retireActive(expected?: StudioReaderAddress, reason: NonNullable<StudioReaderRetired['reason']> = 'unavailable', cause: RetirementCause = 'unavailable'): void {
    const old = this.active;
    if (!old || (expected !== undefined && !sameStudioReaderAddress(old.address, expected))) return;
    if (this.sourceValidation?.active === old) this.sourceValidation.lifetime.abort();
    this.active = undefined;
    try { appendOutputLog(this.ports.output, 'studio-reader-retired', cause); } catch { /* Logging cannot change attachment ownership. */ }
    const retired: StudioReaderRetired = { ...old.address, type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, reason };
    this.retired = retired;
    clearTimeout(old.timer);
    old.settle(undefined);
    old.controller.dispose();
    old.channel.dispose();
    old.cleanup?.();
    old.document.dispose();
    const retryVisible = this.ports.retryVisibleRetirement === true && this.available();
    void this.replayRetirement().then(accepted => {
      // A ready native Webview can stay visible across this failure and never send another READY.
      if (!accepted && retryVisible && this.retired === retired && this.available()) void this.replayRetirement();
    });
  }
  private async fileIsCanonical(target: ValidatedSessionOpenTarget, current: () => boolean): Promise<boolean> {
    const [path, details] = await Promise.all([realpath(target.uri.fsPath), stat(target.uri.fsPath)]);
    return current() && details.isFile() && vscode.Uri.file(path).fsPath === target.uri.fsPath;
  }
}
