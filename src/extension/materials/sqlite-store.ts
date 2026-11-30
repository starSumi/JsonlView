import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { MaterialObservation, MaterialResult, MaterialSelection } from '@application/materials';
import type { MaterialCopyReceipt, MaterialListRequest, MaterialPage, MaterialView } from '@shared/contracts/materials';
import { parseMaterialListRequest, parseMaterialView } from '@shared/contracts/materials-guards';
import type { ManagedFileIdentity, ManagedFileProof } from './managed-files';
import { MATERIAL_APPLICATION_ID, MATERIAL_SCHEMA, verifyMaterialSchema } from './schema';
import { MaterialSqliteLock } from './sqlite-lock';
import { localPath } from './local-files';
import { decimal, fail, hash, positiveDecimal, selection, text, uuid, validObservation,
  type MaterialAdmission, type MaterialCopyProof, type MaterialDurableIntent,
  type MaterialOperation, type MaterialStoredRecord } from './store-model';

type Row = Record<string, SQLOutputValue>;
const MAX_OPERATIONS = 10_000;
const MAX_COPY_FACTS = 10_000;
const INT64_MAX = 9223372036854775807n;
const NO_SIGNAL = new AbortController().signal;

/** Only composition may enable this store after the ADR runtime/review gate. */
export class MaterialSqliteStore {
  private readonly db: DatabaseSync;
  private readonly gate: MaterialSqliteLock;
  private readonly blobsRoot: string;

  private constructor(db: DatabaseSync, gate: MaterialSqliteLock, blobsRoot: string) {
    this.db = db;
    this.gate = gate;
    this.blobsRoot = blobsRoot;
  }

  public static async open(input: { readonly databasePath: string; readonly lockPath: string; readonly blobsRoot: string },
    signal: AbortSignal): Promise<MaterialResult<MaterialSqliteStore>> {
    const gate = new MaterialSqliteLock(input.lockPath);
    const locked = await gate.acquire('writer', signal);
    if (!locked.ok) return locked;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(input.databasePath, { timeout: 0, enableForeignKeyConstraints: true });
      const existing = verifyMaterialSchema(db);
      if (!existing) {
        db.exec('PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0; PRAGMA max_page_count=16384; BEGIN IMMEDIATE');
        try {
          db.exec(`PRAGMA application_id=${MATERIAL_APPLICATION_ID}; PRAGMA user_version=1; ${MATERIAL_SCHEMA}`);
          db.prepare('INSERT INTO store_meta VALUES(1, ?, 1, 0, 0, ?)').run('jsonlview.material-history', Date.now());
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      if (db.prepare('PRAGMA page_size').get()?.page_size !== 4096
        || db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') throw new Error('Unsupported material storage');
      db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0; PRAGMA max_page_count=16384');
      verifyMaterialSchema(db);
      const store = new MaterialSqliteStore(db, gate, input.blobsRoot);
      store.validateRows();
      return { ok: true, value: store };
    } catch {
      try { db?.close(); } catch { /* fail closed */ }
      return { ok: false, code: signal.aborted ? 'cancelled' : 'unavailable' };
    } finally { locked.value.release(); }
  }

  public close(): void { this.db.close(); }

  /** Own the gate through all file effects; each session method uses a short transaction. */
  public async mutate<T>(effect: (session: MaterialMutationSession) => Promise<MaterialResult<T>>,
    modeOrSignal: 'writer' | 'delete' | AbortSignal = 'writer', maybeSignal?: AbortSignal): Promise<MaterialResult<T>> {
    const mode = typeof modeOrSignal === 'string' ? modeOrSignal : 'writer';
    const signal = modeOrSignal instanceof AbortSignal ? modeOrSignal : (maybeSignal ?? new AbortController().signal);
    const locked = await this.gate.acquire(mode, signal);
    if (!locked.ok) return locked;
    const session = new MaterialMutationSession(this.db, this.blobsRoot, mode);
    try {
      verifyMaterialSchema(this.db);
      this.validateRows();
      if (signal.aborted) return { ok: false, code: 'cancelled' };
      return await effect(session);
    } catch { return { ok: false, code: 'recovery-required' }; }
    finally { session.expire(); locked.value.release(); }
  }

  /** A real SHARED lock stays alive until the reader releases its returned lease. */
  public async acquireRead(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<{
    readonly record: MaterialStoredRecord; release(): void;
  }>> {
    if (!selection(selected)) return fail('invalid-input');
    const locked = await this.gate.acquire('reader', signal);
    if (!locked.ok) return locked;
    try {
      const record = readMaterial(this.db, selected.materialId, this.blobsRoot);
      if (!record || record.lifecycle !== 'retained' || record.view.revision !== selected.expectedRevision) {
        locked.value.release(); return fail('stale-revision');
      }
      return { ok: true, value: { record, release: () => locked.value.release() } };
    } catch { locked.value.release(); return { ok: false, code: 'unavailable' }; }
  }

  public async view(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<MaterialView>> {
    const lease = await this.acquireRead(selected, signal);
    if (!lease.ok) return lease;
    try { return { ok: true, value: lease.value.record.view }; }
    finally { lease.value.release(); }
  }

  public async list(request: MaterialListRequest, signal: AbortSignal): Promise<MaterialResult<MaterialPage>> {
    if (!parseMaterialListRequest(request).ok) return fail('invalid-input');
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    try {
      this.db.exec('BEGIN');
      const revision = String(get(this.db, 'SELECT history_revision FROM store_meta WHERE singleton=1')!.history_revision);
      let offset = 0;
      if (request.cursor !== undefined) {
        const match = /^([0-9]+):([0-9]+)$/u.exec(request.cursor);
        if (!match || match[1] !== revision || !Number.isSafeInteger(Number(match[2]))) return fail('stale-revision');
        offset = Number(match[2]);
      }
      const rows = all(this.db, "SELECT material_id FROM materials WHERE lifecycle='retained' ORDER BY last_opened_at_ms DESC,material_id LIMIT ? OFFSET ?", request.limit + 1, offset);
      const items = rows.slice(0, request.limit).map((row) => readMaterial(this.db, String(row.material_id), this.blobsRoot)!.view);
      return { ok: true, value: { items, historyRevision: revision,
        ...(rows.length > request.limit ? { nextCursor: revision + ':' + (offset + request.limit) } : {}) } };
    } catch { return { ok: false, code: 'unavailable' }; }
    finally { if (this.db.isTransaction) this.db.exec('ROLLBACK'); }
  }

  public async lookup(operationId: string, signal: AbortSignal = NO_SIGNAL): Promise<MaterialResult<MaterialOperation | null>> {
    if (!uuid(operationId)) return fail('invalid-input');
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    try { return { ok: true, value: readOperation(this.db, operationId) }; }
    catch { return { ok: false, code: 'unavailable' }; }
  }

  public pending(): readonly MaterialOperation[] {
    return all(this.db, "SELECT operation_id FROM operations WHERE state <> 'terminal' ORDER BY updated_at_ms,operation_id LIMIT 2")
      .map((row) => readOperation(this.db, String(row.operation_id))!);
  }

  private validateRows(): void {
    const materials = all(this.db, 'SELECT material_id FROM materials');
    const operations = all(this.db, 'SELECT operation_id FROM operations');
    if (materials.length > 1020 || operations.length > MAX_OPERATIONS || count(this.db, 'SELECT count(*) n FROM saved_copies') > MAX_COPY_FACTS) throw new Error('Material row cap');
    for (const row of materials) readMaterial(this.db, String(row.material_id), this.blobsRoot);
    for (const row of operations) readOperation(this.db, String(row.operation_id));
    const quota = get(this.db, `SELECT
      (SELECT count(*) FROM materials WHERE storage='managed-copy') + (SELECT coalesce(sum(reserved_managed_items),0) FROM operations) items,
      (SELECT coalesce(sum(blob_bytes),0) FROM materials) + (SELECT coalesce(sum(reserved_managed_bytes),0) FROM operations) bytes,
      (SELECT count(*) FROM materials WHERE storage='source-reference') refs,
      (SELECT count(*) FROM operations WHERE state<>'terminal') active,
      (SELECT coalesce(sum(reserved_save_bytes),0) FROM operations) save_bytes`)!;
    if (BigInt(String(quota.items)) > 20n || BigInt(String(quota.bytes)) > 20n * 1048576n
      || BigInt(String(quota.refs)) > 1000n || BigInt(String(quota.active)) > 1n || BigInt(String(quota.save_bytes)) > 1073741824n) throw new Error('Material quota mismatch');
    for (const row of all(this.db, 'SELECT * FROM saved_copies')) {
      if (!uuid(row.operation_id) || !uuid(row.material_id) || !positiveDecimal(row.material_revision)
        || !localPath(row.destination_uri) || !hash(row.sha256)) throw new Error('Invalid copy fact');
    }
  }
}

/** Not constructible by Webview input; a live writer/exclusive lease owns this object. */
export class MaterialMutationSession {
  private live = true;
  private readonly db: DatabaseSync;
  private readonly blobsRoot: string;
  private readonly mode: 'writer' | 'delete';
  public constructor(db: DatabaseSync, blobsRoot: string, mode: 'writer' | 'delete') {
    this.db = db;
    this.blobsRoot = blobsRoot;
    this.mode = mode;
  }
  public expire(): void { this.live = false; }

  /** Trusted Host admission only. Existing UUID is a query; a different digest conflicts. */
  public accept(admission: MaterialAdmission, intent: MaterialDurableIntent): MaterialResult<{
    readonly state: 'accepted' | 'prior'; readonly operation: MaterialOperation;
  }> {
    if (!validAdmission(admission) || !validIntent(intent)) return fail('invalid-input');
    return this.transaction(() => {
      const prior = readOperation(this.db, admission.operationId);
      if (prior) return prior.admission.payloadDigest === admission.payloadDigest
        && JSON.stringify(prior.intent) === JSON.stringify(intent)
        ? { ok: true, value: { state: 'prior', operation: prior } } : fail('invalid-input');
      if (count(this.db, 'SELECT count(*) n FROM operations') >= MAX_OPERATIONS) return fail('capacity');
      if (count(this.db, "SELECT count(*) n FROM operations WHERE state <> 'terminal'") !== 0) return fail('busy');
      const selected = 'selected' in intent ? intent.selected : undefined;
      if (intent.kind === 'retain-reference' || intent.kind === 'retain-managed') {
        if (get(this.db, 'SELECT material_id FROM materials WHERE material_id=?', intent.selected.materialId)) return fail('stale-revision');
        if (intent.selected.expectedRevision !== '1') return fail('invalid-input');
      } else if (selected && !this.current(selected)) return fail('stale-revision');
      const managedBytes = intent.kind === 'retain-managed' ? Number(intent.sizeBytes) : 0;
      if (intent.kind === 'retain-managed') {
        const used = get(this.db, "SELECT count(*) items,coalesce(sum(blob_bytes),0) bytes FROM materials WHERE storage='managed-copy'")!;
        const reserved = get(this.db, 'SELECT coalesce(sum(reserved_managed_items),0) items,coalesce(sum(reserved_managed_bytes),0) bytes FROM operations')!;
        if (BigInt(String(used.items)) + BigInt(String(reserved.items)) >= 20n || BigInt(String(used.bytes)) + BigInt(String(reserved.bytes)) + BigInt(managedBytes) > 20n * 1048576n) return fail('capacity');
        if (intent.stagePath !== join(this.blobsRoot, admission.operationId + '-' + intent.blobId + '.part')) return fail('invalid-input');
      }
      if (intent.kind === 'save-copy') {
        const targetPath = localPath(intent.targetUri);
        if (!targetPath || intent.stagePath !== join(dirname(targetPath), '.jsonlview-export-' + admission.operationId + '.tmp')) return fail('invalid-input');
      }
      if (intent.kind === 'retain-reference' && count(this.db, "SELECT count(*) n FROM materials WHERE storage='source-reference'") >= 1000) return fail('capacity');
      if (intent.kind === 'save-copy' && count(this.db, 'SELECT count(*) n FROM saved_copies') >= MAX_COPY_FACTS) return fail('capacity');
      const now = Date.now();
      this.db.prepare(`INSERT INTO operations(operation_id,kind,state,outcome,payload_sha256,admitted_view_id,admitted_connection_epoch,
        material_id,material_revision,intent_json,result_json,reserved_managed_items,reserved_managed_bytes,reserved_save_bytes,
        stage_uri,target_uri,stage_dev,stage_ino,verified_bytes,verified_sha256,source_observation_json,unresolved_effect,
        acknowledged,ack_view_id,ack_connection_epoch,ack_at_ms,created_at_ms,updated_at_ms)
        VALUES(?,?,'accepted',NULL,?,?,?,?,?,?,NULL,?,?,?, ?,?,NULL,NULL,NULL,NULL,?,0,0,NULL,NULL,NULL,?,?)`).run(
        admission.operationId, intent.kind, admission.payloadDigest, admission.viewId, admission.epoch,
        selected?.materialId ?? null, selected?.expectedRevision ?? null, JSON.stringify(intent),
        intent.kind === 'retain-managed' ? 1 : 0, managedBytes, intent.kind === 'save-copy' ? Number(intent.sizeBytes) : 0,
        'stagePath' in intent ? intent.stagePath : null, intent.kind === 'save-copy' ? intent.targetUri : null,
        'observation' in intent ? JSON.stringify(intent.observation) : null, now, now);
      return { ok: true, value: { state: 'accepted', operation: readOperation(this.db, admission.operationId)! } };
    });
  }

  /** Must be called immediately after exclusive create, before writing any bytes. */
  public identifyStage(operationId: string, identity: ManagedFileIdentity): MaterialResult<undefined> {
    if (!uuid(operationId) || !validIdentity(identity)) return fail('invalid-input');
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || !('stagePath' in op.intent) || op.state !== 'accepted') return fail('recovery-required');
      this.db.prepare("UPDATE operations SET state='staging',stage_dev=?,stage_ino=?,unresolved_effect=1,updated_at_ms=? WHERE operation_id=?")
        .run(identity.device, identity.inode, Date.now(), operationId);
      return { ok: true, value: undefined };
    });
  }

  public commitReference(operationId: string): MaterialResult<MaterialView> {
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.intent.kind !== 'retain-reference' || op.state !== 'accepted') return fail('recovery-required');
      const intent = op.intent;
      const now = Date.now();
      this.db.prepare(`INSERT INTO materials VALUES(?,?,'source-reference',?,?,?,'retained',?,?,NULL,NULL,NULL,NULL,NULL,0,?,?)`)
        .run(intent.selected.materialId, intent.selected.expectedRevision, intent.origin, intent.displayName, operationId,
          intent.sourceUri, JSON.stringify(intent.observation), now, now);
        this.terminal(operationId, { materialId: intent.selected.materialId, receiptId: operationId });
      this.bump();
      return { ok: true, value: readMaterial(this.db, intent.selected.materialId, this.blobsRoot)!.view };
    });
  }

  public commitManaged(proof: ManagedFileProof): MaterialResult<MaterialView> {
    return this.transaction(() => {
      const op = readOperation(this.db, proof.operationId);
      if (!op || op.intent.kind !== 'retain-managed' || !['staging', 'recovery-required'].includes(op.state)
        || !op.stageIdentity || !sameIdentity(op.stageIdentity, proof.identity)) return fail('recovery-required');
      const intent = op.intent;
      if (intent.blobId !== proof.blobId || intent.stagePath !== proof.stagePath || intent.sizeBytes !== proof.sizeBytes
        || intent.sha256 !== proof.sha256) return fail('recovery-required');
      const now = Date.now();
      this.db.prepare(`INSERT INTO materials VALUES(?,?,'managed-copy','studio-paste',?,?,'retained',NULL,NULL,?,?,?,?,?,0,?,?)`)
        .run(intent.selected.materialId, intent.selected.expectedRevision, intent.displayName, proof.operationId,
          proof.blobId, Number(proof.sizeBytes), proof.sha256, proof.identity.device, proof.identity.inode, now, now);
      this.terminal(proof.operationId, { materialId: intent.selected.materialId, receiptId: proof.operationId });
      this.bump();
      return { ok: true, value: readMaterial(this.db, intent.selected.materialId, this.blobsRoot)!.view };
    });
  }

  /** File owner supplies full readback proof and unchanged authorized observation. */
  public prepareCopy(operationId: string, proof: { readonly identity: ManagedFileIdentity; readonly sizeBytes: string;
    readonly sha256: string; readonly observation: MaterialObservation }): MaterialResult<undefined> {
    if (!validIdentity(proof.identity) || !decimal(proof.sizeBytes) || !hash(proof.sha256) || !validObservation(proof.observation)) return fail('invalid-input');
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.intent.kind !== 'save-copy' || op.state !== 'staging' || !op.stageIdentity
        || !sameIdentity(op.stageIdentity, proof.identity) || op.intent.sizeBytes !== proof.sizeBytes
        || JSON.stringify(op.intent.observation) !== JSON.stringify(proof.observation)) return fail('recovery-required');
      this.db.prepare("UPDATE operations SET state='prepared',verified_bytes=?,verified_sha256=?,updated_at_ms=? WHERE operation_id=?")
        .run(Number(proof.sizeBytes), proof.sha256, Date.now(), operationId);
      return { ok: true, value: undefined };
    });
  }

  public commitCopy(proof: MaterialCopyProof): MaterialResult<MaterialCopyReceipt> {
    if (!uuid(proof.operationId) || !selection(proof.selected) || !validIdentity(proof.destinationIdentity)
      || !hash(proof.sha256) || !decimal(proof.sizeBytes)) return fail('invalid-input');
    return this.transaction(() => {
      const op = readOperation(this.db, proof.operationId);
      if (!op || op.intent.kind !== 'save-copy' || !['prepared', 'recovery-required'].includes(op.state)
        || !op.verified || !op.stageIdentity || !sameIdentity(op.stageIdentity, proof.destinationIdentity)
        || op.intent.selected.materialId !== proof.selected.materialId || op.intent.selected.expectedRevision !== proof.selected.expectedRevision
        || op.intent.targetUri !== proof.targetUri || op.verified.sha256 !== proof.sha256 || op.verified.sizeBytes !== proof.sizeBytes) return fail('recovery-required');
      const material = this.current(proof.selected);
      if (!material || BigInt(String(material.verified_copy_count)) >= 10000n || count(this.db, 'SELECT count(*) n FROM saved_copies') >= MAX_COPY_FACTS) return fail('capacity');
      const total = BigInt(String(get(this.db, 'SELECT verified_copy_total FROM store_meta WHERE singleton=1')!.verified_copy_total));
      if (total >= INT64_MAX) return fail('capacity');
      this.db.prepare('INSERT INTO saved_copies VALUES(?,?,?,?,?,?,?,?,?)').run(proof.operationId, proof.selected.materialId,
        proof.selected.expectedRevision, proof.targetUri, Number(proof.sizeBytes), proof.sha256,
        proof.destinationIdentity.device, proof.destinationIdentity.inode, Date.now());
      this.db.prepare('UPDATE materials SET verified_copy_count=verified_copy_count+1 WHERE material_id=?').run(proof.selected.materialId);
      this.db.prepare('UPDATE store_meta SET verified_copy_total=verified_copy_total+1 WHERE singleton=1').run();
      this.terminal(proof.operationId, { materialId: proof.selected.materialId, receiptId: proof.operationId });
      this.bump();
      return { ok: true, value: receipt(proof.operationId, proof.selected.expectedRevision) };
    });
  }

  /** Unknown effects keep all reservations and paths; never erase ambiguity. */
  public markUnknown(operationId: string): MaterialResult<undefined> {
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.state === 'terminal') return fail('recovery-required');
      this.db.prepare("UPDATE operations SET state='recovery-required',unresolved_effect=1,updated_at_ms=? WHERE operation_id=?").run(Date.now(), operationId);
      return { ok: true, value: undefined };
    });
  }

  /** Caller proved the reserved stage absent and publication absent or impossible. */
  public settleAbsent(operationId: string): MaterialResult<undefined> {
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.state === 'terminal') return fail('recovery-required');
      this.terminal(operationId, { code: 'cancelled' }, 'cancelled');
      return { ok: true, value: undefined };
    });
  }

  public settleFailure(operationId: string, code: 'io-failed' | 'source-changed' | 'unauthorized' | 'cancelled' = 'io-failed'): MaterialResult<undefined> {
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.state === 'terminal') return fail('recovery-required');
      this.terminal(operationId, { code }, code === 'cancelled' ? 'cancelled' : 'failed');
      return { ok: true, value: undefined };
    });
  }

  public tombstone(operationId: string): MaterialResult<MaterialStoredRecord> {
    if (this.mode !== 'delete') return fail('busy');
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.intent.kind !== 'delete-material' || op.state !== 'accepted' || !this.current(op.intent.selected)) return fail('stale-revision');
      this.db.prepare("UPDATE materials SET lifecycle='delete-pending' WHERE material_id=?").run(op.intent.selected.materialId);
      this.db.prepare("UPDATE operations SET state='staging',unresolved_effect=1,updated_at_ms=? WHERE operation_id=?").run(Date.now(), operationId);
      this.bump();
      return { ok: true, value: readMaterial(this.db, op.intent.selected.materialId, this.blobsRoot)! };
    });
  }

  /** Caller proved owned blob absent under this still-held EXCLUSIVE gate. */
  public finishDelete(operationId: string): MaterialResult<undefined> {
    if (this.mode !== 'delete') return fail('busy');
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.intent.kind !== 'delete-material' || !['staging', 'recovery-required'].includes(op.state)) return fail('recovery-required');
      const row = get(this.db, "SELECT * FROM materials WHERE material_id=? AND revision=? AND lifecycle='delete-pending'", op.intent.selected.materialId, op.intent.selected.expectedRevision);
      if (!row) return fail('stale-revision');
      this.db.prepare('DELETE FROM materials WHERE material_id=?').run(op.intent.selected.materialId);
      this.terminal(operationId, { deleted: true }); this.bump();
      return { ok: true, value: undefined };
    });
  }

  /** liveDelivery must be supplied by the current Host connection owner, not the client. */
  public acknowledge(operationId: string, liveDelivery: { readonly viewId: string; readonly epoch: string },
    delivered: { readonly viewId: string; readonly epoch: string }): MaterialResult<undefined> {
    if (!uuid(liveDelivery.viewId) || !uuid(liveDelivery.epoch) || delivered.viewId !== liveDelivery.viewId || delivered.epoch !== liveDelivery.epoch) return fail('invalid-input');
    return this.transaction(() => {
      const op = readOperation(this.db, operationId);
      if (!op || op.state !== 'terminal') return fail('recovery-required');
      this.db.prepare('UPDATE operations SET acknowledged=1,ack_view_id=?,ack_connection_epoch=?,ack_at_ms=?,updated_at_ms=? WHERE operation_id=?')
        .run(liveDelivery.viewId, liveDelivery.epoch, Date.now(), Date.now(), operationId);
      return { ok: true, value: undefined };
    });
  }

  /** Explicit selected receipt retirement; durable material/copy facts have no FK dependency. */
  public retire(operationIds: readonly string[]): MaterialResult<undefined> {
    if (operationIds.length === 0 || operationIds.length > 200 || !operationIds.every(uuid)) return fail('invalid-input');
    return this.transaction(() => {
      for (const id of operationIds) {
        const row = get(this.db, 'SELECT * FROM operations WHERE operation_id=?', id);
        if (!row || row.state !== 'terminal' || row.acknowledged !== 1n || row.unresolved_effect !== 0n
          || row.reserved_managed_items !== 0n || row.reserved_managed_bytes !== 0n || row.reserved_save_bytes !== 0n) return fail('recovery-required');
      }
      for (const id of operationIds) this.db.prepare('DELETE FROM operations WHERE operation_id=?').run(id);
      return { ok: true, value: undefined };
    });
  }

  /** Explicit metadata action only; historical aggregates and all user files survive. */
  public clearCopyFacts(operationIds: readonly string[]): MaterialResult<undefined> {
    if (operationIds.length === 0 || operationIds.length > 200 || !operationIds.every(uuid)) return fail('invalid-input');
    return this.transaction(() => {
      for (const id of operationIds) this.db.prepare('DELETE FROM saved_copies WHERE operation_id=?').run(id);
      this.bump(); return { ok: true, value: undefined };
    });
  }

  private current(selected: MaterialSelection): Row | undefined {
    return get(this.db, "SELECT * FROM materials WHERE material_id=? AND revision=? AND lifecycle='retained'", selected.materialId, selected.expectedRevision);
  }
  private terminal(id: string, result: Record<string, unknown>, outcome: 'succeeded' | 'failed' | 'cancelled' = 'succeeded'): void {
    this.db.prepare("UPDATE operations SET state='terminal',outcome=?,result_json=?,reserved_managed_items=0,reserved_managed_bytes=0,reserved_save_bytes=0,unresolved_effect=0,updated_at_ms=? WHERE operation_id=?")
      .run(outcome, JSON.stringify(result), Date.now(), id);
  }
  private bump(): void {
    if (BigInt(String(get(this.db, 'SELECT history_revision FROM store_meta WHERE singleton=1')!.history_revision)) >= INT64_MAX) throw new Error('History revision exhausted');
    this.db.prepare('UPDATE store_meta SET history_revision=history_revision+1 WHERE singleton=1').run();
  }
  private transaction<T>(effect: () => MaterialResult<T>): MaterialResult<T> {
    if (!this.live) return fail('recovery-required');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = effect();
      this.db.exec(result.ok ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) { if (this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
  }
}

function get(db: DatabaseSync, sql: string, ...values: SQLInputValue[]): Row | undefined {
  const statement = db.prepare(sql); statement.setReadBigInts(true); return statement.get(...values);
}
function all(db: DatabaseSync, sql: string, ...values: SQLInputValue[]): Row[] {
  const statement = db.prepare(sql); statement.setReadBigInts(true); return statement.all(...values);
}
function count(db: DatabaseSync, sql: string): number { return Number(get(db, sql)!.n); }
function validIdentity(value: ManagedFileIdentity): boolean { return positiveDecimal(value.device) && positiveDecimal(value.inode); }
function sameIdentity(a: ManagedFileIdentity, b: ManagedFileIdentity): boolean { return a.device === b.device && a.inode === b.inode; }
function validAdmission(value: MaterialAdmission): boolean { return uuid(value.operationId) && uuid(value.viewId) && uuid(value.epoch) && hash(value.payloadDigest); }
function validIntent(value: MaterialDurableIntent): boolean {
  if (!value || typeof value !== 'object' || Buffer.byteLength(JSON.stringify(value)) > 8192) return false;
  if ('selected' in value && !selection(value.selected)) return false;
  switch (value.kind) {
    case 'retain-reference': return keys(value, 'displayName,kind,observation,origin,selected,sourceUri') && text(value.displayName, 480) && [...value.displayName].length <= 120
      && ['studio-drop', 'studio-pick'].includes(value.origin) && localPath(value.sourceUri) !== undefined && validObservation(value.observation);
    case 'retain-managed': return keys(value, 'blobId,displayName,kind,selected,sha256,sizeBytes,stagePath') && text(value.displayName, 480) && [...value.displayName].length <= 120 && uuid(value.blobId)
      && text(value.stagePath, 8192) && positiveDecimal(value.sizeBytes) && BigInt(value.sizeBytes) <= 1048576n && hash(value.sha256);
    case 'save-copy': return keys(value, 'kind,observation,selected,sizeBytes,stagePath,targetUri') && text(value.stagePath, 8192) && localPath(value.targetUri) !== undefined && value.stagePath !== localPath(value.targetUri)
      && decimal(value.sizeBytes) && BigInt(value.sizeBytes) <= 1073741824n && validObservation(value.observation) && value.observation.state === 'observed';
    case 'delete-material': return keys(value, 'kind,selected');
    case 'retire-operations': case 'clear-copy-facts': case 'cleanup-stage': return keys(value, 'kind');
    default: return false;
  }
}
function keys(value: object, expected: string): boolean { return Object.keys(value).sort().join(',') === expected; }
function readOperation(db: DatabaseSync, id: string): MaterialOperation | null {
  const row = get(db, 'SELECT * FROM operations WHERE operation_id=?', id);
  if (!row) return null;
  const intent: unknown = JSON.parse(String(row.intent_json));
  if (!validIntent(intent as MaterialDurableIntent)) throw new Error('Invalid material intent');
  const typed = intent as MaterialDurableIntent;
  const admission = { operationId: String(row.operation_id), viewId: String(row.admitted_view_id), epoch: String(row.admitted_connection_epoch), payloadDigest: String(row.payload_sha256) };
  if (!validAdmission(admission) || typed.kind !== row.kind
    || ('selected' in typed && (typed.selected.materialId !== row.material_id || typed.selected.expectedRevision !== row.material_revision))
    || ('stagePath' in typed && typed.stagePath !== row.stage_uri)
    || (typed.kind === 'save-copy' && typed.targetUri !== row.target_uri)) throw new Error('Material intent binding mismatch');
  const result: unknown = row.result_json === null ? null : JSON.parse(String(row.result_json));
  if (result !== null && (!result || typeof result !== 'object' || Array.isArray(result)
    || !(keys(result, 'materialId,receiptId') && 'materialId' in result && uuid(result.materialId) && 'receiptId' in result && result.receiptId === id
      || keys(result, 'deleted') && 'deleted' in result && result.deleted === true
      || keys(result, 'code') && 'code' in result && ['io-failed', 'source-changed', 'unauthorized', 'cancelled'].includes(String(result.code))))) throw new Error('Invalid operation result');
  if (typed.kind === 'retain-managed' && (!isAbsolute(typed.stagePath)
    || basename(typed.stagePath) !== admission.operationId + '-' + typed.blobId + '.part')) throw new Error('Invalid owned path');
  if (typed.kind === 'save-copy' && typed.stagePath !== join(dirname(localPath(typed.targetUri)!), '.jsonlview-export-' + admission.operationId + '.tmp')) throw new Error('Invalid save stage path');
  return { admission, intent: typed, state: row.state as MaterialOperation['state'], outcome: row.outcome as MaterialOperation['outcome'],
    result: result as Readonly<Record<string, unknown>> | null, acknowledged: row.acknowledged === 1n,
    ...(row.stage_dev !== null ? { stageIdentity: { device: String(row.stage_dev), inode: String(row.stage_ino) } } : {}),
    ...(row.verified_bytes !== null ? { verified: { sizeBytes: String(row.verified_bytes), sha256: String(row.verified_sha256) } } : {}) };
}
function receipt(id: string, revision: string): MaterialCopyReceipt {
  return { receiptId: id, operationId: id, materialRevision: revision, kind: 'native-path-verified', verification: 'verified', targetAvailability: 'unknown' };
}
function readMaterial(db: DatabaseSync, id: string, blobsRoot: string): MaterialStoredRecord | null {
  const row = get(db, 'SELECT * FROM materials WHERE material_id=?', id);
  if (!row) return null;
  const copies = all(db, 'SELECT operation_id,material_revision FROM saved_copies WHERE material_id=? ORDER BY verified_at_ms DESC,operation_id LIMIT 20', id)
    .map((copy) => receipt(String(copy.operation_id), String(copy.material_revision)));
  const pendingCopy = get(db, `SELECT operation_id FROM operations INDEXED BY operations_recovery
    WHERE state IN ('accepted','staging','prepared','recovery-required') AND kind='save-copy' AND material_id=? AND material_revision=?
    ORDER BY state,updated_at_ms,operation_id LIMIT 1`, id, String(row.revision));
  const observation: unknown = row.source_observation_json === null ? undefined : JSON.parse(String(row.source_observation_json));
  if (row.storage === 'source-reference' && (!validObservation(observation) || !localPath(row.source_uri))) throw new Error('Invalid source observation');
  const view: MaterialView = { schema: 'jsonlview.material', version: 1, materialId: String(row.material_id), revision: String(row.revision),
    displayName: String(row.display_name), storage: row.storage as MaterialView['storage'], origin: row.origin as MaterialView['origin'],
    sizeBytes: row.storage === 'managed-copy' ? String(row.blob_bytes) : observation && validObservation(observation) && observation.state === 'observed' ? observation.currentPath.sizeBytes : null,
    availability: 'unknown', history: { state: 'durable', receiptId: String(row.created_operation_id) },
    saveAttempt: pendingCopy ? { state: 'unknown', operationId: String(pendingCopy.operation_id) } : { state: 'idle' },
    verifiedCopyCount: Number(row.verified_copy_count), savedCopy: BigInt(String(row.verified_copy_count)) > 0n, copyReceipts: copies };
  if (!parseMaterialView(view).ok) throw new Error('Invalid material DTO');
  return { view, lifecycle: row.lifecycle as MaterialStoredRecord['lifecycle'],
    ...(row.storage === 'source-reference' ? { source: { uri: String(row.source_uri), observation: observation as MaterialObservation } }
      : { managed: { operationId: String(row.created_operation_id), blobId: String(row.blob_id),
        stagePath: join(blobsRoot, String(row.created_operation_id) + '-' + String(row.blob_id) + '.part'),
        sizeBytes: String(row.blob_bytes), sha256: String(row.blob_sha256), identity: { device: String(row.blob_dev), inode: String(row.blob_ino) } } }) };
}
