import type { BigIntStats } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { JsonlEngineError } from './errors';
import type { SourceRefreshResult } from './jsonl-engine-types';
import {
  assertBoundaryFingerprints,
  fingerprintRange,
  fingerprintStableRange,
  fingerprintWholeRange,
  formatFingerprint,
  type FullSourceFingerprint,
  type ReadWaitObserver,
  type SourceFingerprint,
} from './snapshot-fingerprint';

const BOUNDARY_FINGERPRINT_BYTES = 64n * 1024n;
// Larger sources defer their original-range baseline until an exact check
// needs it. A concurrent writer can make that baseline unknowable.
const INLINE_FULL_FINGERPRINT_BYTES = 8n * 1024n * 1024n;

/** Source evidence for one immutable engine snapshot. The engine owns its open handle. */
export class SnapshotValidation {
  private readonly filePath: string;
  private readonly handle: FileHandle;
  private readonly original: BigIntStats;
  private readonly prefix: SourceFingerprint;
  private readonly tail: SourceFingerprint;
  private readonly fingerprintAbort = new AbortController();
  private fullFingerprint: Promise<FullSourceFingerprint | undefined> | undefined;
  private fullFingerprintKnown = false;
  private invalidated = false;

  private constructor(
    filePath: string,
    handle: FileHandle,
    original: BigIntStats,
    prefix: SourceFingerprint,
    tail: SourceFingerprint,
  ) {
    this.filePath = filePath;
    this.handle = handle;
    this.original = original;
    this.prefix = prefix;
    this.tail = tail;
  }

  static async capture(filePath: string, handle: FileHandle, original: BigIntStats) {
    const boundaryBytes = original.size < BOUNDARY_FINGERPRINT_BYTES ? original.size : BOUNDARY_FINGERPRINT_BYTES;
    const prefix = await fingerprintRange(handle, 0n, Number(boundaryBytes));
    const tail = await fingerprintRange(handle, original.size - boundaryBytes, Number(boundaryBytes));
    const validation = new SnapshotValidation(filePath, handle, original, prefix, tail);
    let inlineBaseline: FullSourceFingerprint | undefined;
    if (original.size <= INLINE_FULL_FINGERPRINT_BYTES) {
      inlineBaseline = await validation.readOriginalFingerprint();
      validation.fullFingerprint = Promise.resolve(inlineBaseline);
      validation.fullFingerprintKnown = inlineBaseline !== undefined;
    }
    return { validation, inlineBaseline };
  }

  get formattedPrefix(): string { return formatFingerprint(this.prefix); }

  get canValidateOriginalSnapshot(): boolean { return this.fullFingerprintKnown; }

  cancelFingerprint(): void { this.fingerprintAbort.abort(); }

  assertTextBoundaries(guard: () => void): Promise<void> {
    return assertBoundaryFingerprints(this.handle, this.original.size, this.prefix, this.tail, guard);
  }

  /** Stat-only observation for bounded handoffs. It never establishes content equality. */
  async observe(guard: () => void): Promise<boolean> {
    try {
      guard();
      if (this.invalidated || !hasFileIdentity(this.original)) return false;
      const states = await Promise.all([stat(this.filePath, { bigint: true }), this.handle.stat({ bigint: true })]);
      guard();
      return !this.invalidated && states.every(state => state.isFile() && sameFileVersion(state, this.original));
    } catch { return false; }
  }

  async preservesPrefixOf(previous: SnapshotValidation, guard: () => void): Promise<boolean> {
    if (!hasFileIdentity(this.original) || !sameFile(this.original, previous.original)
      || this.original.size < previous.original.size) return false;
    if (sameSizeAndTimes(this.original, previous.original)) return this.observe(guard);
    if (!previous.canValidateOriginalSnapshot) return false;
    const original = await previous.getFullFingerprint();
    if (original === undefined) return false;
    const prefix = await fingerprintWholeRange(this.handle, previous.original.size, undefined, guard);
    return sameFingerprint(prefix, original) && await this.observe(guard);
  }

  async classifyRefresh(guard: () => void): Promise<SourceRefreshResult> {
    guard();
    const observedAt = new Date().toISOString();
    const previousSizeBytes = this.original.size.toString();
    const current = await this.statSourcePath();
    if (current === undefined) return { kind: 'delete', previousSizeBytes, observedAt };
    guard();
    const base = { previousSizeBytes, currentSizeBytes: current.size.toString(), observedAt };

    if (!current.isFile()) return { kind: 'replace', ...base };
    if (!hasFileIdentity(this.original) || !hasFileIdentity(current)) return { kind: 'unknown', ...base };
    if (!sameFile(current, this.original)) return { kind: 'replace', ...base };
    if (current.size < this.original.size) return { kind: 'truncate', ...base };

    let currentHandle: FileHandle;
    try { currentHandle = await open(this.filePath, 'r'); }
    catch (error) {
      // The path can change between stat and open. Let the next probe classify it.
      return { kind: isMissing(error) ? 'delete' : 'unknown', ...base };
    }
    try {
      const prefix = await fingerprintRange(currentHandle, 0n, this.prefix.length);
      guard();
      if (!sameFingerprint(prefix, this.prefix)) return { kind: 'replace', ...base };

      const tail = await fingerprintRange(currentHandle, this.tailStart(), this.tail.length);
      guard();
      if (!sameFingerprint(tail, this.tail)) return { kind: 'replace', ...base };

      const originalRange = await this.matchesOriginalRange(currentHandle, guard);
      if (originalRange === undefined) return { kind: 'unknown', ...base };
      if (!originalRange) return { kind: 'replace', ...base };

      // An overlapping writer must not publish an append/unchanged result
      // based on the previous path observation.
      const latest = await this.statSourcePath();
      if (latest === undefined) return { kind: 'delete', ...base };
      if (!latest.isFile()) return { kind: 'replace', ...base };
      if (!sameFileVersion(latest, current)) return { kind: 'unknown', ...base };
    } finally {
      await currentHandle.close();
    }
    return { kind: current.size > this.original.size ? 'append' : 'unchanged', ...base };
  }

  async assertUnchanged(guard: () => void, onReadWait?: ReadWaitObserver): Promise<void> {
    guard();
    if (this.invalidated) throw new JsonlEngineError('SOURCE_CHANGED', 'The JSONL source no longer matches this snapshot.');
    const pathState = await this.requireSourcePath();
    if (hasFileIdentity(this.original) && !sameFile(pathState, this.original)) {
      this.invalidate('The JSONL source path now identifies a different file.');
    }
    const current = await this.handle.stat({ bigint: true });
    guard();
    if (sameSizeAndTimes(current, this.original)) return;
    if (current.size < this.original.size) {
      this.invalidate('The JSONL source was truncated after this snapshot opened.');
    }
    if (current.size > this.original.size) {
      const prefix = await fingerprintRange(this.handle, 0n, this.prefix.length, onReadWait);
      guard();
      const tail = await fingerprintRange(this.handle, this.tailStart(), this.tail.length, onReadWait);
      guard();
      if (!sameFingerprint(prefix, this.prefix) || !sameFingerprint(tail, this.tail)) {
        this.invalidate('The JSONL source changed at the beginning of the snapshot range.');
      }
    }
    const originalRange = await this.matchesOriginalRange(this.handle, guard, onReadWait);
    if (originalRange === undefined) {
      throw new JsonlEngineError('SOURCE_CHANGED', 'The JSONL source has no stable baseline; rebuild after the writer settles.', { sourceUpdating: true });
    }
    if (!originalRange) this.invalidate('The JSONL source changed inside the open snapshot range.');
    const latest = await this.handle.stat({ bigint: true });
    guard();
    if (!sameFileVersion(latest, current)) {
      throw new JsonlEngineError('SOURCE_CHANGED', 'The JSONL source changed while the snapshot was being checked.', { sourceUpdating: true });
    }
  }

  /** The staged index checks metadata between reads and publication. */
  async assertIndexCommitMetadata(): Promise<void> {
    const pathState = await this.requireSourcePath();
    const handleState = await this.handle.stat({ bigint: true });
    const sameIdentity = sameFile(pathState, this.original);
    const sameOpenFile = sameFile(pathState, handleState);
    const truncated = pathState.size < this.original.size || handleState.size < this.original.size;
    const divergentSize = pathState.size !== handleState.size;
    const equalLengthRewrite = handleState.size === this.original.size && !sameSizeAndTimes(handleState, this.original);
    if (!sameIdentity || !sameOpenFile || truncated || divergentSize || equalLengthRewrite) {
      if (sameIdentity && sameOpenFile && !truncated && divergentSize && handleState.size > this.original.size) {
        // Keep the old boundary readable while an appender advances. Recovery
        // owns admission of the new range.
        return;
      }
      this.invalidate('The JSONL source changed before staged index data could commit.');
    }
  }

  private async matchesOriginalRange(handle: FileHandle, guard: () => void, onReadWait?: ReadWaitObserver): Promise<boolean | undefined> {
    const original = await this.getFullFingerprint(onReadWait);
    if (original === undefined) return undefined;
    const observed = await fingerprintWholeRange(handle, this.original.size, undefined, guard, onReadWait);
    return sameFingerprint(observed, original);
  }

  private getFullFingerprint(onReadWait?: ReadWaitObserver): Promise<FullSourceFingerprint | undefined> {
    this.fullFingerprint ??= Promise.resolve()
      .then(() => this.readOriginalFingerprint(onReadWait))
      .then(result => {
        this.fullFingerprintKnown = result !== undefined;
        return result;
      });
    return this.fullFingerprint;
  }

  private readOriginalFingerprint(onReadWait?: ReadWaitObserver): Promise<FullSourceFingerprint | undefined> {
    return fingerprintStableRange(this.handle, this.original.size, this.original.mtimeNs, this.original.ctimeNs,
      this.fingerprintAbort.signal, onReadWait);
  }

  private tailStart(): bigint { return this.original.size - BigInt(this.tail.length); }

  private async statSourcePath(): Promise<BigIntStats | undefined> {
    try { return await stat(this.filePath, { bigint: true }); }
    catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  private async requireSourcePath(): Promise<BigIntStats> {
    try { return await stat(this.filePath, { bigint: true }); }
    catch { this.invalidate('The JSONL source path no longer identifies this snapshot.'); }
  }

  private invalidate(message: string): never {
    this.invalidated = true;
    throw new JsonlEngineError('SOURCE_CHANGED', message);
  }
}

function hasFileIdentity(state: BigIntStats): boolean { return state.dev !== 0n && state.ino !== 0n; }

function sameFile(left: BigIntStats, right: BigIntStats): boolean { return left.dev === right.dev && left.ino === right.ino; }

function sameSizeAndTimes(left: BigIntStats, right: BigIntStats): boolean {
  return left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function sameFileVersion(left: BigIntStats, right: BigIntStats): boolean {
  return sameFile(left, right) && sameSizeAndTimes(left, right);
}

function sameFingerprint(left: SourceFingerprint | FullSourceFingerprint, right: SourceFingerprint | FullSourceFingerprint): boolean {
  return left.length === right.length && left.hash === right.hash;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
