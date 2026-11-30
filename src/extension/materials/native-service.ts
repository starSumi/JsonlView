import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MaterialObservation, MaterialResult, MaterialSelection } from '@application/materials';
import type { MaterialCopyReceipt, MaterialListRequest, MaterialPage, MaterialView } from '@shared/contracts/materials';
import { exportRawJsonl, fingerprintRawJsonlSource, inspectRawJsonlCommit, releaseRawJsonlTemporary, resolveRawJsonlDestination,
  RawJsonlExportError, type RawJsonlPreparedCommit } from '../raw-export/jsonl';
import { MaterialAdmissionTickets, materialPayloadDigest } from './admission-tickets';
import { validateManagedPaste } from './intake';
import { localPath, observeLocalFile, samePath } from './local-files';
import { ManagedMaterialFiles } from './managed-files';
import { MaterialMutationQueue } from './mutation-queue';
import { MaterialSqliteStore, type MaterialMutationSession } from './sqlite-store';
import { selection, uuid, type MaterialOperation, type MaterialStoredRecord } from './store-model';

export interface MaterialViewBinding { readonly viewId: string; readonly epoch: string }
export interface NativeMaterialOptions {
  readonly storageRoot: string;
  readonly lockCapability: 'verified';
  readonly authorize: (input: { readonly uri: string; readonly storage: MaterialView['storage'];
    readonly selected: MaterialSelection }, signal: AbortSignal) => Promise<string | undefined>;
  readonly openFile: (input: { readonly uri: string; readonly selected: MaterialSelection }, signal: AbortSignal) =>
    Promise<MaterialResult<{ readonly state: 'opened'; readonly closed: Promise<void> }>>;
  readonly chooseDestination: (selected: MaterialSelection, signal: AbortSignal) => Promise<string | undefined>;
}
interface ResolvedSource {
  readonly uri: string;
  readonly scope: string;
  readonly record: MaterialStoredRecord;
  readonly observation: MaterialObservation;
  release(): void;
}

/** Local Host owner. Composition must establish cross-process storage capability first. */
export class NativeMaterialService {
  private readonly tickets = new MaterialAdmissionTickets();
  private readonly queue = new MaterialMutationQueue();
  private readonly views = new Map<string, string>();
  private readonly viewSignals = new Map<string, AbortController>();
  private readonly delivered = new Map<string, Set<string>>();
  private readonly lifetime = new AbortController();
  private readonly operations = new Set<Promise<unknown>>();
  private readonly readers = new Set<() => void>();
  private disposal: Promise<void> | undefined;
  private readonly options: NativeMaterialOptions;
  private readonly store: MaterialSqliteStore;
  private readonly files: ManagedMaterialFiles;

  private constructor(options: NativeMaterialOptions, store: MaterialSqliteStore, files: ManagedMaterialFiles) {
    this.options = options;
    this.store = store;
    this.files = files;
  }

  public static async create(options: NativeMaterialOptions, signal: AbortSignal): Promise<MaterialResult<NativeMaterialService>> {
    if (options.lockCapability !== 'verified') return { ok: false, code: 'unsupported' };
    const root = options.storageRoot;
    if (!isAbsolute(root) || root.startsWith('\\\\')) return { ok: false, code: 'unsupported' };
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await mkdir(join(root, 'blobs'), { recursive: true, mode: 0o700 });
      for (const path of [root, join(root, 'blobs')]) {
        const stat = await lstat(path);
        if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await realpath(path), path)) return { ok: false, code: 'unsupported' };
      }
      for (const name of ['history.sqlite', 'lock.sqlite']) {
        try { const stat = await lstat(join(root, name)); if (!stat.isFile() || stat.isSymbolicLink()) return { ok: false, code: 'unsupported' }; }
        catch (error) { if (!isAbsent(error)) throw error; }
      }
      const opened = await MaterialSqliteStore.open({ databasePath: join(root, 'history.sqlite'),
        lockPath: join(root, 'lock.sqlite'), blobsRoot: join(root, 'blobs') }, signal);
      if (!opened.ok) return opened;
      const service = new NativeMaterialService(options, opened.value, new ManagedMaterialFiles(join(root, 'blobs')));
      const recovered = await service.store.mutate((session) => service.reconcile(session, signal), signal);
      if (!recovered.ok) { await service.dispose(); return recovered; }
      return { ok: true, value: service };
    } catch { return { ok: false, code: signal.aborted ? 'cancelled' : 'unavailable' }; }
  }

  public activateView(viewId: string, epoch: string): void {
    if (!uuid(viewId) || !uuid(epoch) || this.lifetime.signal.aborted) return;
    this.retireView(viewId); this.views.set(viewId, epoch); this.viewSignals.set(viewId, new AbortController());
  }
  public retireView(viewId: string): void {
    this.views.delete(viewId); this.viewSignals.get(viewId)?.abort(); this.viewSignals.delete(viewId);
    this.tickets.retire(viewId); this.delivered.delete(viewId);
  }
  public list(request: MaterialListRequest, signal: AbortSignal): Promise<MaterialResult<MaterialPage>> {
    return this.track(() => this.store.list(request, this.signal(signal)));
  }
  public view(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<MaterialView>> {
    return this.track(() => this.store.view(selected, this.signal(signal)));
  }
  public lookup(operationId: string, signal: AbortSignal): Promise<MaterialResult<MaterialOperation | null>> {
    return this.track(() => this.store.lookup(operationId, this.signal(signal)));
  }

  public open(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<{ readonly state: 'opened' }>> {
    const frozen = Object.freeze({ ...selected });
    return this.track(async () => {
      const currentSignal = this.signal(signal);
      const resolved = await this.resolve(frozen, currentSignal);
      if (!resolved.ok) return resolved;
      const source = resolved.value;
      try {
        if (currentSignal.aborted) return { ok: false, code: 'cancelled' };
        const openedResult = await raceAbort(this.options.openFile({ uri: source.uri, selected: frozen }, currentSignal), currentSignal);
        if (openedResult.aborted) return { ok: false, code: 'cancelled' };
        const opened = openedResult.value;
        if (!opened.ok) return opened;
        // The adapter promises actual document/source lifetime, not merely open completion.
        if (source.record.managed) {
          this.readers.add(source.release);
          void opened.value.closed.then(() => { source.release(); this.readers.delete(source.release); },
            () => { source.release(); this.readers.delete(source.release); });
        } else source.release();
        return { ok: true, value: { state: 'opened' } };
      } catch { return { ok: false, code: currentSignal.aborted ? 'cancelled' : 'unavailable' }; }
      finally { if (!this.readers.has(source.release)) source.release(); }
    });
  }

  public issueSaveAs(selected: MaterialSelection, binding: MaterialViewBinding): MaterialResult<{ readonly operationId: string }> {
    if (!selection(selected) || !this.current(binding)) return { ok: false, code: 'invalid-input' };
    return this.tickets.issue(this.binding(selected, binding));
  }

  public importReference(input: MaterialViewBinding & { readonly uri: string; readonly displayName: string;
    readonly origin: 'studio-drop' | 'studio-pick' }, signal: AbortSignal): Promise<MaterialResult<{ readonly material: MaterialView; readonly operationId: string }>> {
    const frozen = Object.freeze({ ...input });
    return this.mutate(this.viewSignal(frozen, signal), async (session, currentSignal) => {
      if (!this.current(frozen) || !localPath(frozen.uri)) return { ok: false, code: 'invalid-input' };
      const selected = { materialId: randomUUID(), expectedRevision: '1' };
      const scopeResult = await raceAbort(this.options.authorize({ uri: frozen.uri, storage: 'source-reference', selected }, currentSignal), currentSignal);
      if (scopeResult.aborted) return { ok: false, code: 'cancelled' };
      const scope = scopeResult.value;
      if (!scope) return { ok: false, code: 'unauthorized' };
      const observation = await observeLocalFile(frozen.uri, currentSignal);
      const digest = materialPayloadDigest(['import-reference', selected.materialId, frozen.uri, frozen.origin, frozen.displayName, JSON.stringify(observation)]);
      const binding = { ...frozen, kind: 'import-reference' as const, payloadDigest: digest };
      const issued = this.tickets.issue(binding);
      if (!issued.ok) return issued;
      const operationId = issued.value.operationId;
      try {
        const afterResult = await raceAbort(this.options.authorize({ uri: frozen.uri, storage: 'source-reference', selected }, currentSignal), currentSignal);
        if (afterResult.aborted) return { ok: false, code: 'cancelled' };
        const after = afterResult.value;
        if (!after || after !== scope) return { ok: false, code: 'unauthorized' };
        if (JSON.stringify(await observeLocalFile(frozen.uri, currentSignal)) !== JSON.stringify(observation)) return { ok: false, code: 'source-changed' };
        if (!this.current(frozen) || currentSignal.aborted || !this.tickets.check(operationId, binding).ok) return { ok: false, code: 'cancelled' };
        const accepted = session.accept({ operationId, viewId: frozen.viewId, epoch: frozen.epoch, payloadDigest: digest },
          { kind: 'retain-reference', selected, sourceUri: frozen.uri, origin: frozen.origin, displayName: frozen.displayName, observation });
        if (!accepted.ok) return accepted;
        if (!this.tickets.consume(operationId, binding).ok) { session.markUnknown(operationId); return { ok: false, code: 'recovery-required' }; }
        const committed = session.commitReference(operationId);
        return committed.ok ? { ok: true, value: { material: committed.value, operationId } } : committed;
      } finally { this.tickets.settle(operationId); }
    });
  }

  public importPaste(input: MaterialViewBinding & { readonly text: string; readonly displayName: string }, signal: AbortSignal):
    Promise<MaterialResult<{ readonly material: MaterialView; readonly operationId: string }>> {
    const frozen = Object.freeze({ ...input });
    const validated = validateManagedPaste(frozen.text);
    if (!validated.ok) return Promise.resolve(validated);
    return this.mutate(this.viewSignal(frozen, signal), async (session, currentSignal) => {
      if (!this.current(frozen)) return { ok: false, code: 'invalid-input' };
      const selected = { materialId: randomUUID(), expectedRevision: '1' };
      const blobId = randomUUID();
      const digest = materialPayloadDigest(['import-managed', selected.materialId, frozen.displayName, validated.value.sha256]);
      const binding = { ...frozen, kind: 'import-managed' as const, payloadDigest: digest };
      const issued = this.tickets.issue(binding);
      if (!issued.ok) return issued;
      const operationId = issued.value.operationId;
      let material: MaterialView | undefined;
      try {
        const made = await this.files.create({ operationId, blobId, bytes: validated.value.bytes }, {
          accept: async (intent) => {
            const uri = pathToFileURL(intent.stagePath).href;
            const authorized = await raceAbort(this.options.authorize({ uri, storage: 'managed-copy', selected }, currentSignal), currentSignal);
            if (authorized.aborted) return { ok: false, code: 'cancelled' };
            if (!authorized.value) return { ok: false, code: 'unauthorized' };
            if (!this.current(frozen) || currentSignal.aborted || !this.tickets.check(operationId, binding).ok) return { ok: false, code: 'cancelled' };
            const accepted = session.accept({ operationId, viewId: frozen.viewId, epoch: frozen.epoch, payloadDigest: digest },
              { kind: 'retain-managed', selected, displayName: frozen.displayName, blobId, stagePath: intent.stagePath,
                sizeBytes: intent.sizeBytes, sha256: intent.sha256 });
            if (!accepted.ok) return accepted;
            return this.tickets.consume(operationId, binding);
          },
          identify: async (proof) => session.identifyStage(operationId, proof.identity),
          commit: async (proof) => { const result = session.commitManaged(proof); if (result.ok) material = result.value; return result.ok ? { ok: true, value: undefined } : result; },
        }, currentSignal);
        if (!made.ok || !material) {
          await this.reconcile(session, new AbortController().signal);
          return made.ok ? { ok: false, code: 'recovery-required' } : made;
        }
        return { ok: true, value: { material, operationId } };
      } finally { this.tickets.settle(operationId); }
    });
  }

  public saveAs(input: MaterialViewBinding & { readonly selected: MaterialSelection; readonly operationId: string }, signal: AbortSignal):
    Promise<MaterialResult<MaterialCopyReceipt>> {
    const request = { ...input, selected: Object.freeze({ ...input.selected }) };
    const currentSignal = this.viewSignal(request, signal);
    return this.track(() => this.queue.run(async () => {
      if (!selection(request.selected) || !this.current(request)) return { ok: false, code: 'invalid-input' };
      const prior = await this.store.lookup(request.operationId);
      if (!prior.ok) return prior;
      if (prior.value) return this.copyOutcome(prior.value, request.selected);
      const binding = this.binding(request.selected, request);
      if (!this.tickets.check(request.operationId, binding).ok) return { ok: false, code: 'invalid-input' };
      const recovery = await this.store.mutate(async (session) => this.reconcile(session, currentSignal), currentSignal);
      if (!recovery.ok) return recovery;
      const before = await this.resolve(request.selected, currentSignal);
      if (!before.ok) { this.tickets.settle(request.operationId); return before; }
      const source = before.value;
      let accepted = false;
      let prepared: RawJsonlPreparedCommit | undefined;
      try {
        const targetResult = await raceAbort(this.options.chooseDestination(request.selected, currentSignal), currentSignal);
        if (targetResult.aborted) return { ok: false, code: 'cancelled' };
        const target = targetResult.value;
        if (!target || currentSignal.aborted || !this.current(request)) return { ok: false, code: 'cancelled' };
        const requestedPath = localPath(target);
        if (!requestedPath) return { ok: false, code: 'invalid-input' };
        const checkedTarget = await this.checkDestination(requestedPath);
        if (!checkedTarget.ok) return checkedTarget;
        const targetPath = checkedTarget.value;
        const sourcePath = localPath(source.uri)!;
        const currentScopeResult = await raceAbort(this.options.authorize({ uri: source.uri, storage: source.record.view.storage, selected: request.selected }, currentSignal), currentSignal);
        if (currentScopeResult.aborted) return { ok: false, code: 'cancelled' };
        const currentScope = currentScopeResult.value;
        if (!currentScope || currentScope !== source.scope) return { ok: false, code: 'unauthorized' };
        if (JSON.stringify(await observeLocalFile(source.uri, currentSignal)) !== JSON.stringify(source.observation)) return { ok: false, code: 'source-changed' };
        if (!this.current(request) || currentSignal.aborted) return { ok: false, code: 'cancelled' };
        const fingerprint = await fingerprintRawJsonlSource(sourcePath, currentSignal);
        const snapshot = { sourceId: request.selected.materialId, documentId: request.selected.expectedRevision,
          generation: materialPayloadDigest([JSON.stringify(source.observation), source.scope]), authorizationEpoch: '1',
          byteLength: fingerprint.byteLength, sha256: fingerprint.sha256 };
        const reauthorize = async () => {
          const currentTarget = await this.checkDestination(targetPath);
          if (!currentTarget.ok || !samePath(currentTarget.value, targetPath)) return undefined;
          const authorized = await raceAbort(this.options.authorize({ uri: source.uri, storage: source.record.view.storage, selected: request.selected }, currentSignal), currentSignal);
          if (authorized.aborted) return undefined;
          const scope = authorized.value;
          if (!scope || scope !== source.scope) return undefined;
          const observation = await observeLocalFile(source.uri, currentSignal);
          if (JSON.stringify(observation) !== JSON.stringify(source.observation)) return undefined;
          return { authorization: 'authorized' as const, sourcePath, snapshot };
        };
        return await this.store.mutate(async (session) => {
          const recovered = await this.reconcile(session, currentSignal);
          if (!recovered.ok) return recovered;
          if (!this.current(request) || currentSignal.aborted || !this.tickets.check(request.operationId, binding).ok) return { ok: false, code: 'cancelled' };
          try {
            const copied = await exportRawJsonl({ source: snapshot, destinationPath: targetPath, signal: currentSignal }, {
              authorizeAndResolveSource: reauthorize, createTemporaryId: () => request.operationId, retainPreparedTemporary: true,
              onBeforeCreate: async ({ temporaryPath, destinationPath }) => {
                const checked = await this.checkDestination(destinationPath);
                if (!checked.ok || !samePath(checked.value, targetPath)) throw new RawJsonlExportError('destination-invalid');
                if (!this.current(request) || currentSignal.aborted || !this.tickets.check(request.operationId, binding).ok) throw new RawJsonlExportError('cancelled');
                const admitted = session.accept({ operationId: request.operationId, viewId: request.viewId, epoch: request.epoch,
                  payloadDigest: materialPayloadDigest([binding.payloadDigest, target, fingerprint.sha256]) },
                  { kind: 'save-copy', selected: request.selected, stagePath: temporaryPath, targetUri: pathToFileURL(destinationPath).href,
                    sizeBytes: fingerprint.byteLength, observation: source.observation });
                if (!admitted.ok) throw new RawJsonlExportError('write-failed');
                accepted = true;
                if (!this.tickets.consume(request.operationId, binding).ok) throw new RawJsonlExportError('cancelled');
              },
              onCreated: async ({ identity }) => {
                if (!session.identifyStage(request.operationId, identity).ok) throw new RawJsonlExportError('write-failed');
              },
              onPrepared: async (proof) => {
                prepared = proof;
                if (!session.prepareCopy(request.operationId, { identity: proof.identity, sizeBytes: proof.byteLength,
                  sha256: proof.sha256.slice(7), observation: source.observation }).ok) throw new RawJsonlExportError('write-failed');
              },
            });
            if (copied.status === 'commit-unknown') { if (accepted) session.markUnknown(request.operationId); return { ok: false, code: 'recovery-required' }; }
            if (!prepared) { session.markUnknown(request.operationId); return { ok: false, code: 'recovery-required' }; }
            const destination = await inspectRawJsonlCommit(prepared);
            if (destination !== 'owned-and-verified') { session.markUnknown(request.operationId); return { ok: false, code: 'recovery-required' }; }
            await releaseRawJsonlTemporary(prepared);
            if (!await absent(prepared.temporaryPath)) { session.markUnknown(request.operationId); return { ok: false, code: 'recovery-required' }; }
            const committed = session.commitCopy({ operationId: request.operationId, selected: request.selected,
              targetUri: pathToFileURL(prepared.destinationPath).href, destinationIdentity: { device: prepared.identity.device, inode: prepared.identity.inode },
              sizeBytes: prepared.byteLength, sha256: prepared.sha256.slice(7) });
            if (!committed.ok) return committed;
            return { ok: true, value: committed.value };
          } catch (error) {
            if (accepted) { session.markUnknown(request.operationId); return { ok: false, code: 'recovery-required' }; }
            return { ok: false, code: currentSignal.aborted ? 'cancelled' : error instanceof RawJsonlExportError
              && error.code === 'source-too-large' ? 'capacity' : error instanceof RawJsonlExportError
              && error.code === 'destination-invalid' ? 'invalid-input' : 'io-failed' };
          }
        }, currentSignal);
      } finally { source.release(); this.tickets.settle(request.operationId); }
    }, currentSignal)).finally(() => this.tickets.settle(request.operationId));
  }

  public markDelivered(input: MaterialViewBinding & { readonly operationId: string }): MaterialResult<undefined> {
    if (!this.current(input) || !uuid(input.operationId)) return { ok: false, code: 'invalid-input' };
    let ids = this.delivered.get(input.viewId);
    if (!ids) { ids = new Set(); this.delivered.set(input.viewId, ids); }
    if (ids.size >= 10_000) return { ok: false, code: 'capacity' };
    ids.add(input.operationId); return { ok: true, value: undefined };
  }
  public acknowledge(input: MaterialViewBinding & { readonly operationId: string }, signal: AbortSignal): Promise<MaterialResult<undefined>> {
    return this.track(() => this.store.mutate(async (session) => {
      if (!this.current(input) || !this.delivered.get(input.viewId)?.has(input.operationId)) return { ok: false, code: 'invalid-input' };
      return session.acknowledge(input.operationId, input, input);
    }, this.signal(signal)));
  }

  public dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.lifetime.abort(); for (const viewId of this.views.keys()) this.retireView(viewId);
    this.delivered.clear();
    this.disposal = (async () => {
      await Promise.allSettled([...this.operations]);
      for (const release of this.readers) release();
      this.readers.clear(); this.store.close();
    })();
    return this.disposal;
  }

  private async resolve(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<ResolvedSource>> {
    const lease = await this.store.acquireRead(selected, signal);
    if (!lease.ok) return lease;
    const record = lease.value.record;
    const uri = record.source?.uri ?? pathToFileURL(record.managed!.stagePath).href;
    try {
      const authorized = await raceAbort(this.options.authorize({ uri, storage: record.view.storage, selected }, signal), signal);
      if (authorized.aborted) { lease.value.release(); return { ok: false, code: 'cancelled' }; }
      const scope = authorized.value;
      if (!scope) { lease.value.release(); return { ok: false, code: 'unauthorized' }; }
      const observation = await observeLocalFile(uri, signal);
      if (record.source?.observation.state === 'observed' && JSON.stringify(record.source.observation) !== JSON.stringify(observation)) {
        lease.value.release(); return { ok: false, code: 'source-changed' };
      }
      if (record.managed && (await this.files.inspect(record.managed, record.managed.identity)).state !== 'verified') {
        lease.value.release(); return { ok: false, code: 'source-changed' };
      }
      return { ok: true, value: { uri, scope, record, observation, release: lease.value.release } };
    } catch { lease.value.release(); return { ok: false, code: signal.aborted ? 'cancelled' : 'unavailable' }; }
  }

  private async reconcile(session: MaterialMutationSession, signal: AbortSignal): Promise<MaterialResult<undefined>> {
    for (const op of this.store.pending()) {
      if (signal.aborted) return { ok: false, code: 'cancelled' };
      const intent = op.intent;
      if (intent.kind === 'retain-managed') {
        const inspected = await this.files.inspect({ operationId: op.admission.operationId, ...intent }, op.stageIdentity);
        if (inspected.state === 'verified') { if (!session.commitManaged(inspected.proof).ok) session.markUnknown(op.admission.operationId); }
        else if (inspected.state === 'absent') session.settleAbsent(op.admission.operationId);
        else session.markUnknown(op.admission.operationId);
      } else if (intent.kind === 'retain-reference') {
        try {
          const authorized = await raceAbort(this.options.authorize({ uri: intent.sourceUri, storage: 'source-reference', selected: intent.selected }, signal), signal);
          if (authorized.aborted) return { ok: false, code: 'cancelled' };
          const scope = authorized.value;
          const observed = scope ? await observeLocalFile(intent.sourceUri, signal) : undefined;
          if (scope && JSON.stringify(observed) === JSON.stringify(intent.observation) && op.state === 'accepted') session.commitReference(op.admission.operationId);
          else session.markUnknown(op.admission.operationId);
        } catch { session.markUnknown(op.admission.operationId); }
      } else if (intent.kind === 'save-copy') {
        if (op.stageIdentity && op.verified) {
          const prepared = preparedCopy(op);
          const target = await inspectRawJsonlCommit(prepared);
          if (target === 'owned-and-verified') {
            await releaseRawJsonlTemporary(prepared);
            if (await absent(prepared.temporaryPath)) session.commitCopy({ operationId: op.admission.operationId,
              selected: intent.selected, targetUri: intent.targetUri, destinationIdentity: op.stageIdentity,
              sizeBytes: op.verified.sizeBytes, sha256: op.verified.sha256 });
            else session.markUnknown(op.admission.operationId);
          } else session.markUnknown(op.admission.operationId);
        } else if (await absent(intent.stagePath)) session.settleAbsent(op.admission.operationId);
        else session.markUnknown(op.admission.operationId);
      } else session.markUnknown(op.admission.operationId);
    }
    return { ok: true, value: undefined };
  }

  private copyOutcome(op: MaterialOperation, selected: MaterialSelection): MaterialResult<MaterialCopyReceipt> {
    if (op.intent.kind !== 'save-copy' || op.intent.selected.materialId !== selected.materialId
      || op.intent.selected.expectedRevision !== selected.expectedRevision) return { ok: false, code: 'invalid-input' };
    return op.state === 'terminal' && op.outcome === 'succeeded'
      ? { ok: true, value: { receiptId: op.admission.operationId, operationId: op.admission.operationId,
        materialRevision: selected.expectedRevision, kind: 'native-path-verified', verification: 'verified', targetAvailability: 'unknown' } }
      : { ok: false, code: op.outcome === 'cancelled' ? 'cancelled' : 'recovery-required' };
  }
  private async checkDestination(path: string): Promise<MaterialResult<string>> {
    if (within(this.options.storageRoot, path)) return { ok: false, code: 'invalid-input' };
    try {
      const canonical = await resolveRawJsonlDestination(path);
      const root = await realpath(this.options.storageRoot);
      if (within(root, canonical) || within(this.options.storageRoot, canonical)) return { ok: false, code: 'invalid-input' };
      if (!localPath(pathToFileURL(canonical).href) || !await absent(canonical)) return { ok: false, code: 'invalid-input' };
      return { ok: true, value: canonical };
    } catch { return { ok: false, code: 'invalid-input' }; }
  }
  private current(binding: MaterialViewBinding): boolean {
    return !this.lifetime.signal.aborted && this.views.get(binding.viewId) === binding.epoch;
  }
  private binding(selected: MaterialSelection, binding: MaterialViewBinding) {
    return { ...binding, kind: 'save-as' as const, payloadDigest: materialPayloadDigest(['save-as', selected.materialId, selected.expectedRevision]) };
  }
  private signal(signal: AbortSignal): AbortSignal { return AbortSignal.any([signal, this.lifetime.signal]); }
  private viewSignal(binding: MaterialViewBinding, signal: AbortSignal): AbortSignal {
    const owned = this.viewSignals.get(binding.viewId)?.signal;
    return owned ? AbortSignal.any([signal, owned]) : signal;
  }
  private mutate<T>(signal: AbortSignal, effect: (session: MaterialMutationSession, signal: AbortSignal) => Promise<MaterialResult<T>>): Promise<MaterialResult<T>> {
    return this.track(() => this.queue.run(() => this.store.mutate(async (session) => {
      const currentSignal = this.signal(signal);
      const recovered = await this.reconcile(session, currentSignal);
      return recovered.ok ? effect(session, currentSignal) : recovered;
    }, this.signal(signal)), this.signal(signal)));
  }
  private track<T>(effect: () => Promise<MaterialResult<T>>): Promise<MaterialResult<T>> {
    if (this.lifetime.signal.aborted) return Promise.resolve({ ok: false, code: 'cancelled' });
    const promise = effect().catch((): MaterialResult<T> => ({ ok: false, code: 'io-failed' }));
    this.operations.add(promise);
    void promise.finally(() => { this.operations.delete(promise); });
    return promise;
  }
}

function preparedCopy(op: MaterialOperation): RawJsonlPreparedCommit {
  if (op.intent.kind !== 'save-copy' || !op.stageIdentity || !op.verified) throw new Error('Unverified operation');
  return { temporaryPath: op.intent.stagePath, destinationPath: localPath(op.intent.targetUri)!,
    byteLength: op.verified.sizeBytes, sha256: 'sha256:' + op.verified.sha256,
    identity: { ...op.stageIdentity, size: op.verified.sizeBytes, mtimeNs: '0', ctimeNs: '0', isFile: true, isSymbolicLink: false } };
}
async function absent(path: string): Promise<boolean> { try { await lstat(path); return false; } catch (error) { return isAbsent(error); } }
function isAbsent(error: unknown): boolean { return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'; }
function within(root: string, path: string): boolean {
  const child = relative(root, path);
  return child === '' || child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
}
function raceAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<{ readonly aborted: true } | { readonly aborted: false; readonly value: T }> {
  if (signal.aborted) return Promise.resolve({ aborted: true });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (result: { readonly aborted: true } | { readonly aborted: false; readonly value: T }) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ aborted: true });
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then((value) => finish({ aborted: false, value }), (error: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}
