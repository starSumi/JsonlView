import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { MaterialFileObservation, MaterialObservation } from '@application/materials';

/** Only canonical local file URIs enter the private store. */
export function localPath(uri: unknown): string | undefined {
  if (typeof uri !== 'string' || Buffer.byteLength(uri) > 8192 || uri.includes('\0')) return undefined;
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:' || url.host !== '' || url.search !== '' || url.hash !== '') return undefined;
    const path = fileURLToPath(url);
    if (!isAbsolute(path) || path.includes('\0') || path.startsWith('\\\\')
      || pathToFileURL(resolve(path)).href !== uri) return undefined;
    return path;
  } catch { return undefined; }
}

export function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
}

/** A bounded prefix/tail fingerprint; it is an observation, never a full-file hash. */
export async function observeLocalFile(uri: string, signal: AbortSignal): Promise<MaterialObservation> {
  const path = localPath(uri);
  if (!path || signal.aborted) throw new Error('Invalid local source');
  const beforePath = await lstat(path, { bigint: true });
  if (!beforePath.isFile() || beforePath.isSymbolicLink() || !samePath(await realpath(path), path)) throw new Error('Unavailable source');
  const file = await open(path, 'r');
  try {
    const before = await file.stat({ bigint: true });
    if (!sameVersion(before, beforePath) || before.dev <= 0n || before.ino <= 0n) throw new Error('Unknown source identity');
    const digest = createHash('sha256');
    for (const offset of before.size > 4096n ? [0n, before.size - 4096n] : [0n]) {
      if (signal.aborted || offset > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Cancelled or unsupported source');
      const bytes = Buffer.alloc(Number(before.size < 4096n ? before.size : 4096n));
      const read = await file.read(bytes, 0, bytes.length, Number(offset));
      if (read.bytesRead !== bytes.length) throw new Error('Source changed');
      digest.update(bytes);
    }
    const after = await file.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (!sameVersion(before, after) || !sameVersion(after, current) || signal.aborted) throw new Error('Source changed');
    const fingerprint = digest.digest('hex');
    return { state: 'observed', heldHandle: observation(after, fingerprint), currentPath: observation(current, fingerprint) };
  } finally { await file.close(); }
}

function observation(stat: BigIntStats, boundedFingerprint: string): MaterialFileObservation {
  return { device: String(stat.dev), inode: String(stat.ino), sizeBytes: String(stat.size),
    mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs), boundedFingerprint };
}
function sameVersion(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && !b.isSymbolicLink() && a.dev === b.dev && a.ino === b.ino
    && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
