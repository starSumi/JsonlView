import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { constants, type BigIntStats } from 'node:fs';
import { SessionDomainError } from '../application/errors.js';

export interface ContainedSessionFile { readonly file: FileHandle; readonly path: string; readonly canonicalPath: string; readonly root: string; readonly observation: BigIntStats }
function contained(root: string, path: string): boolean {
  const rel = relative(root, path); return rel !== '' && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel);
}
function sameIdentity(a: BigIntStats, b: BigIntStats): boolean { return a.dev === b.dev && a.ino === b.ino && a.ino !== 0n; }
export function sameSessionObservation(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
export async function openContainedSessionFile(rootPath: string, candidate: string, options: {
  readonly preserveCandidatePath?: boolean;
  readonly exactIdentity?: BigIntStats;
} = {}): Promise<ContainedSessionFile> {
  let file: FileHandle | undefined;
  try {
    const root = await realpath(rootPath);
    const candidatePath = isAbsolute(candidate) ? candidate : resolve(root, candidate);
    const canonicalPath = await realpath(candidatePath);
    if (!contained(root, canonicalPath)) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    if (options.exactIdentity !== undefined) {
      const current = await stat(canonicalPath, { bigint: true });
      if (canonicalPath !== candidatePath || !current.isFile() || !sameIdentity(current, options.exactIdentity)) {
        throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
      }
    }
    // Keep native volume-GUID paths for metadata I/O; canonicalPath is only the
    // resolved containment identity and must not replace this stable open path.
    const path = options.preserveCandidatePath ? candidatePath : canonicalPath;
    file = await open(path, options.exactIdentity === undefined ? 'r' : constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const observation = await file.stat({ bigint: true });
    if (options.exactIdentity !== undefined && !sameIdentity(observation, options.exactIdentity)) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    const finalPath = await realpath(path); const finalStat = await stat(path, { bigint: true });
    if (!observation.isFile() || !contained(root, finalPath) || !sameIdentity(observation, finalStat) || finalPath !== canonicalPath) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    if (observation.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new SessionDomainError('SOURCE_UNAVAILABLE');
    return { file, path, canonicalPath, root, observation };
  } catch (error) {
    if (file) await file.close().catch(() => undefined);
    if (error instanceof SessionDomainError) throw error;
    throw new SessionDomainError('SOURCE_UNAVAILABLE');
  }
}
export async function revalidateContainedSessionFile(opened: ContainedSessionFile): Promise<boolean> {
  try {
    const canonicalPath = await realpath(opened.path); const root = await realpath(opened.root);
    if (root !== opened.root || canonicalPath !== opened.canonicalPath || !contained(root, canonicalPath)) return false;
    const [handle, current] = await Promise.all([opened.file.stat({ bigint: true }), stat(opened.path, { bigint: true })]);
    return sameSessionObservation(opened.observation, handle) && sameSessionObservation(handle, current);
  } catch { return false; }
}
