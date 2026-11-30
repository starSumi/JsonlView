import { createHash } from 'node:crypto';
import { lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MaterialResult } from '@application/materials';
import { MANAGED_PASTE_MAX_BYTES } from './intake';

export interface ManagedFileIdentity {
  readonly device: string;
  readonly inode: string;
}

export interface ManagedFileIntent {
  readonly operationId: string;
  readonly blobId: string;
  readonly stagePath: string;
  readonly sizeBytes: string;
  readonly sha256: string;
}

export interface ManagedFileProof extends ManagedFileIntent {
  readonly identity: ManagedFileIdentity;
}

export interface ManagedFileJournal {
  /** Commit exact path/digest/quota reservation before wx; no I/O in the DB transaction. */
  accept(intent: ManagedFileIntent): Promise<MaterialResult<undefined>>;
  /** Flush this identity before the first byte write. */
  identify(proof: ManagedFileProof): Promise<MaterialResult<undefined>>;
  /** Commit material and terminal receipt after flush + full bounded readback. */
  commit(proof: ManagedFileProof): Promise<MaterialResult<undefined>>;
}

export interface ManagedFileCheckpoint {
  readonly afterAccepted?: () => Promise<void>;
  readonly afterCreated?: () => Promise<void>;
  readonly afterIdentified?: () => Promise<void>;
  readonly afterFlushed?: () => Promise<void>;
  readonly afterCommitted?: () => Promise<void>;
}

export type ManagedFileInspection =
  | { readonly state: 'absent' }
  | { readonly state: 'verified'; readonly proof: ManagedFileProof }
  | { readonly state: 'unknown' };

/** Immutable private files; the owning caller holds the cross-process writer gate. */
export class ManagedMaterialFiles {
  private readonly root: string;

  public constructor(root: string) { this.root = resolve(root); }

  public async create(input: { readonly operationId: string; readonly blobId: string; readonly bytes: Uint8Array },
    journal: ManagedFileJournal, signal: AbortSignal, checkpoint: ManagedFileCheckpoint = {}): Promise<MaterialResult<ManagedFileProof>> {
    if (!uuid(input.operationId) || !uuid(input.blobId) || input.bytes.byteLength === 0
      || input.bytes.byteLength > MANAGED_PASTE_MAX_BYTES) return { ok: false, code: 'invalid-input' };
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    // The producer may mutate its buffer while waiting for the transaction.
    const bytes = Buffer.from(input.bytes);
    const intent: ManagedFileIntent = { operationId: input.operationId, blobId: input.blobId,
      stagePath: this.path(input.operationId, input.blobId), sizeBytes: String(bytes.length), sha256: hash(bytes) };
    let accepted = false;
    let file: FileHandle | undefined;
    try {
      await this.assertRoot();
      const admission = await journal.accept(intent);
      if (!admission.ok) return admission;
      accepted = true;
      await checkpoint.afterAccepted?.();
      if (signal.aborted) return { ok: false, code: 'recovery-required' };
      file = await open(intent.stagePath, 'wx+', 0o600);
      await checkpoint.afterCreated?.();
      const identity = ownedIdentity(await file.stat({ bigint: true }));
      if (!identity) return { ok: false, code: 'recovery-required' };
      const proof: ManagedFileProof = { ...intent, identity };
      const identified = await journal.identify(proof);
      if (!identified.ok) return { ok: false, code: 'recovery-required' };
      await checkpoint.afterIdentified?.();
      let offset = 0;
      while (offset < bytes.length) {
        if (signal.aborted) return { ok: false, code: 'recovery-required' };
        const written = await file.write(bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
        if (written.bytesWritten <= 0) return { ok: false, code: 'recovery-required' };
        offset += written.bytesWritten;
      }
      await file.sync();
      const verified = await verifyHandle(file, proof);
      if (!verified || !sameIdentity(ownedIdentity(await lstat(intent.stagePath, { bigint: true })), identity)) return { ok: false, code: 'recovery-required' };
      await checkpoint.afterFlushed?.();
      if (signal.aborted) return { ok: false, code: 'recovery-required' };
      const committed = await journal.commit(proof);
      if (!committed.ok) return { ok: false, code: 'recovery-required' };
      await checkpoint.afterCommitted?.();
      return { ok: true, value: proof };
    } catch { return { ok: false, code: accepted ? 'recovery-required' : 'io-failed' }; }
    finally { await file?.close(); }
  }

  /** Unknown paths are never adopted/deleted; recovery compares identity before content. */
  public async inspect(intent: ManagedFileIntent, recordedIdentity?: ManagedFileIdentity): Promise<ManagedFileInspection> {
    if (!this.validIntent(intent)) return { state: 'unknown' };
    let file: FileHandle | undefined;
    try {
      await this.assertRoot();
      const stat = await lstat(intent.stagePath, { bigint: true });
      if (!recordedIdentity || !sameIdentity(ownedIdentity(stat), recordedIdentity)) return { state: 'unknown' };
      file = await open(intent.stagePath, 'r');
      const proof = { ...intent, identity: recordedIdentity };
      if (!await verifyHandle(file, proof) || !sameIdentity(ownedIdentity(await lstat(intent.stagePath, { bigint: true })), recordedIdentity)) return { state: 'unknown' };
      return { state: 'verified', proof };
    } catch (error) {
      return hasCode(error, 'ENOENT') ? { state: 'absent' } : { state: 'unknown' };
    } finally { await file?.close(); }
  }

  /** Caller owns BEGIN EXCLUSIVE, metadata tombstone and no-reference checks. */
  public async remove(proof: ManagedFileProof): Promise<MaterialResult<undefined>> {
    if (!this.validIntent(proof)) return { ok: false, code: 'invalid-input' };
    try {
      await this.assertRoot();
      const current = ownedIdentity(await lstat(proof.stagePath, { bigint: true }));
      if (!sameIdentity(current, proof.identity)) return { ok: false, code: 'recovery-required' };
      await unlink(proof.stagePath);
      try { await lstat(proof.stagePath); return { ok: false, code: 'recovery-required' }; }
      catch (error) { if (!hasCode(error, 'ENOENT')) return { ok: false, code: 'recovery-required' }; }
      return { ok: true, value: undefined };
    } catch (error) { return hasCode(error, 'ENOENT') ? { ok: true, value: undefined } : { ok: false, code: 'recovery-required' }; }
  }

  private path(operationId: string, blobId: string): string { return join(this.root, operationId + '-' + blobId + '.part'); }

  private validIntent(intent: ManagedFileIntent): boolean {
    return uuid(intent.operationId) && uuid(intent.blobId) && intent.stagePath === this.path(intent.operationId, intent.blobId)
      && /^[1-9][0-9]{0,6}$/u.test(intent.sizeBytes) && BigInt(intent.sizeBytes) <= BigInt(MANAGED_PASTE_MAX_BYTES)
      && /^[a-f0-9]{64}$/u.test(intent.sha256);
  }

  private async assertRoot(): Promise<void> {
    const stat = await lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(await realpath(this.root)).toLowerCase() !== this.root.toLowerCase()) throw new Error('Unsupported managed root');
  }
}

function uuid(value: string): boolean { return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value); }
function hash(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function hasCode(error: unknown, code: string): boolean { return typeof error === 'object' && error !== null && 'code' in error && error.code === code; }
function ownedIdentity(stat: BigIntStats): ManagedFileIdentity | undefined {
  return stat.isFile() && !stat.isSymbolicLink() && stat.ino > 0n
    ? { device: String(stat.dev), inode: String(stat.ino) } : undefined;
}
function sameIdentity(left: ManagedFileIdentity | undefined, right: ManagedFileIdentity): boolean {
  return left?.device === right.device && left?.inode === right.inode;
}
async function verifyHandle(file: FileHandle, proof: ManagedFileProof): Promise<boolean> {
  const stat = await file.stat({ bigint: true });
  if (!sameIdentity(ownedIdentity(stat), proof.identity) || String(stat.size) !== proof.sizeBytes) return false;
  const digest = createHash('sha256');
  const chunk = Buffer.alloc(64 * 1024);
  let offset = 0;
  for (;;) {
    const read = await file.read(chunk, 0, chunk.length, offset);
    if (read.bytesRead === 0) break;
    offset += read.bytesRead;
    if (offset > MANAGED_PASTE_MAX_BYTES) return false;
    digest.update(chunk.subarray(0, read.bytesRead));
  }
  const after = await file.stat({ bigint: true });
  return String(offset) === proof.sizeBytes && digest.digest('hex') === proof.sha256
    && sameIdentity(ownedIdentity(after), proof.identity) && after.size === stat.size
    && after.mtimeNs === stat.mtimeNs && after.ctimeNs === stat.ctimeNs;
}
