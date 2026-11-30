import { statSync, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

export type RawSnapshot = Readonly<Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'>>;

interface RawOrdinalLookup {
  readonly sourceId: string;
  readonly sourcePath: string;
  readonly startOrdinal: bigint;
  readonly maxBytes: number;
  readonly snapshot: RawSnapshot;
}

interface ObservedRawBoundary {
  readonly contract: 'jsonlview.portable-raw-ordinal.v1';
  readonly snapshot: RawSnapshot;
  readonly ordinal: bigint;
  readonly byteOffset: bigint;
  /** Upper bound over all preceding physical lines, including CR but excluding LF. */
  readonly maxSkippedPhysicalLineBytes: bigint;
}

/** Trusted host port: attest a zero-based physical ordinal observed from this exact snapshot, not a predicted offset. */
export type PortableRawOrdinalLocator = (
  request: RawOrdinalLookup,
  signal: AbortSignal,
) => ObservedRawBoundary | undefined | Promise<ObservedRawBoundary | undefined>;

export interface PortableRawObservation {
  readonly line: (ordinal: bigint, start: bigint, end: bigint, physicalBytes: number) => void;
  readonly publish: () => void;
}

export type PortableRawOrdinalObserver = (sourceId: string, snapshot: RawSnapshot) => PortableRawObservation | undefined;

export interface PortableRawLocatorContext {
  readonly sourceId: string;
  readonly locate?: PortableRawOrdinalLocator;
  readonly authorize: () => string;
  readonly observe?: PortableRawOrdinalObserver;
}

export function checkPortableRawCancellation(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('MCP query was cancelled.');
}

function sameSnapshot(left: RawSnapshot, right: RawSnapshot): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

export function inspectPortableRawPath(path: string): BigIntStats {
  try {
    const stats = statSync(path, { bigint: true });
    if (stats.isFile()) return stats;
  } catch {
  }
  throw new Error('jsonl-query:source-changed');
}

export async function openPortableRawSnapshot(
  file: FileHandle, path: string, beforeOpen: RawSnapshot, context: PortableRawLocatorContext | undefined, signal: AbortSignal,
) {
  const stats = await file.stat({ bigint: true });
  if (!stats.isFile() || !sameSnapshot(stats, beforeOpen)) throw new Error('jsonl-query:source-changed');
  const { dev, ino, size, mtimeNs, ctimeNs } = stats;
  const snapshot = Object.freeze({ dev, ino, size, mtimeNs, ctimeNs });
  const verifyPath = (): void => {
    checkPortableRawCancellation(signal);
    if ((context !== undefined && context.authorize() !== path) || !sameSnapshot(snapshot, inspectPortableRawPath(path))
      || (context !== undefined && context.authorize() !== path)) {
      throw new Error('jsonl-query:source-changed');
    }
    checkPortableRawCancellation(signal);
  };
  const verify = async (handle: FileHandle): Promise<void> => {
    if (!sameSnapshot(snapshot, await handle.stat({ bigint: true }))) throw new Error('jsonl-query:source-changed');
    verifyPath();
  };
  verifyPath();
  return { snapshot, verify, verifyPath };
}

function lookup(
  locate: PortableRawOrdinalLocator,
  request: RawOrdinalLookup,
  signal: AbortSignal,
): Promise<ObservedRawBoundary | undefined> {
  return new Promise((resolve) => {
    const finish = (boundary?: ObservedRawBoundary) => {
      signal.removeEventListener('abort', cancel);
      resolve(boundary);
    };
    const cancel = () => finish();
    signal.addEventListener('abort', cancel, { once: true });
    Promise.resolve().then(() => signal.aborted ? undefined : locate(request, signal)).then(finish, cancel);
  });
}

export async function resolvePortableRawBoundary(
  file: FileHandle,
  path: string,
  startOrdinal: bigint,
  maxBytes: number,
  snapshot: RawSnapshot,
  context: PortableRawLocatorContext,
  signal: AbortSignal,
): Promise<{ readonly ordinal: bigint; readonly byteOffset: bigint } | undefined> {
  if (snapshot.ino === 0n || context.locate === undefined) return undefined;
  const hint = await lookup(context.locate, { sourceId: context.sourceId, sourcePath: path, startOrdinal, maxBytes, snapshot }, signal);
  checkPortableRawCancellation(signal);
  context.authorize();
  if (hint?.contract !== 'jsonlview.portable-raw-ordinal.v1' || !hint.snapshot || !sameSnapshot(snapshot, hint.snapshot)) return undefined;
  const { ordinal, byteOffset, maxSkippedPhysicalLineBytes } = hint;
  if (typeof ordinal !== 'bigint' || typeof byteOffset !== 'bigint' || typeof maxSkippedPhysicalLineBytes !== 'bigint'
    || ordinal <= 0n || ordinal > startOrdinal || byteOffset < ordinal || byteOffset >= snapshot.size
    || byteOffset > BigInt(Number.MAX_SAFE_INTEGER)
    || maxSkippedPhysicalLineBytes < 0n || maxSkippedPhysicalLineBytes > BigInt(maxBytes + 2)) return undefined;

  const previous = Buffer.alloc(1);
  const { bytesRead } = await file.read(previous, 0, 1, Number(byteOffset - 1n));
  checkPortableRawCancellation(signal);
  if (bytesRead !== 1 || previous[0] !== 10) return undefined;
  return { ordinal, byteOffset };
}
