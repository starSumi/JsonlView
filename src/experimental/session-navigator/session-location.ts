import { lstat, realpath } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import * as vscode from 'vscode';
import { getSessionCatalogStrategy } from './session-catalog-strategy';

export function isContainedFile(rootPath: string, targetPath: string): boolean {
  const suffix = relative(resolve(rootPath), resolve(targetPath));
  return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`));
}

export async function isRegularFile(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile(); } catch { return false; }
}

export function sessionLocationSegments(path: string): string[] | undefined {
  // Older Catalogs may contain absolute aliases; refreshing rebuilds them.
  if (path.length === 0 || isAbsolute(path) || /^[A-Za-z]:/u.test(path) || /^[\\/]/u.test(path)) return undefined;
  const segments = path.split(/[\\/]+/u);
  return segments.includes('..') ? undefined : segments;
}

export async function resolveSessionLocation(
  rootUri: string,
  provider: Parameters<typeof getSessionCatalogStrategy>[0],
  path: string,
  segments: string[],
  revealCurrent?: () => boolean,
  directoryCurrent?: () => boolean,
): Promise<vscode.Uri | undefined> {
  const configuredRoot = vscode.Uri.parse(rootUri);
  const rootPath = getSessionCatalogStrategy(provider).resolveLocationRoot(configuredRoot.fsPath);
  const root = rootPath === configuredRoot.fsPath ? configuredRoot : vscode.Uri.file(rootPath);
  const rootIsFile = await isRegularFile(root.fsPath);
  if (revealCurrent?.() === false) return undefined;
  if (rootIsFile && basename(root.fsPath) !== path) return undefined;
  if (rootIsFile && revealCurrent === undefined) {
    return directoryCurrent?.() === false ? undefined : root;
  }
  const target = rootIsFile ? root : vscode.Uri.joinPath(root, ...segments);
  const [canonicalRoot, canonicalTarget] = await Promise.all([
    realpath(root.fsPath).catch(() => undefined),
    realpath(target.fsPath).catch(() => undefined),
  ]);
  if (revealCurrent?.() === false || canonicalRoot === undefined || canonicalTarget === undefined
    || !isContainedFile(canonicalRoot, canonicalTarget) || !(await isRegularFile(canonicalTarget))
    || directoryCurrent?.() === false) return undefined;
  return vscode.Uri.file(canonicalTarget);
}
