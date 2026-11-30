import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statfsSync, type Stats } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const INDEX_FILES = ['jsonlview-raw-record-index-v1.sqlite', 'jsonlview-raw-record-index-v1-rebuild.sqlite'] as const;
const EXT_FILESYSTEM = 0xef53;
const APPLICATION_ID = 0x4a565249;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');

function unavailable(): never {
  throw new Error('Private raw index storage unavailable');
}

function verifyDirectory(directory: string, uid: number): void {
  let current = '';
  for (const part of directory.split('/')) {
    current = join(current || '/', part);
    const stat = lstatSync(current);
    if (!stat.isDirectory() || (stat.uid !== uid && stat.uid !== 0) || (stat.mode & 0o022) !== 0
      || (current === directory && (stat.uid !== uid || (stat.mode & 0o7777) !== 0o700))
      || statfsSync(current).type !== EXT_FILESYSTEM) unavailable();
  }
}

function verifyNoSidecars(path: string): void {
  for (const suffix of ['-journal', '-wal', '-shm']) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false }) !== undefined) unavailable();
  }
}

function verifyFileMode(stat: Stats, uid: number): void {
  if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600) unavailable();
}

function verifyIndexFile(path: string, uid: number, stat: Stats): void {
  verifyFileMode(stat, uid);
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    verifyFileMode(fstatSync(descriptor), uid);
    const header = Buffer.alloc(72);
    if (readSync(descriptor, header, 0, header.length, 0) !== header.length
      || !header.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)
      || header[18] !== 1 || header[19] !== 1 || header.readUInt32BE(68) !== APPLICATION_ID) unavailable();
  } finally {
    closeSync(descriptor);
  }
}

function selectIndexFile(directory: string, uid: number): { path: string; exists: boolean } {
  for (const filename of INDEX_FILES) {
    const path = join(directory, filename);
    try {
      verifyNoSidecars(path);
      const existing = lstatSync(path, { throwIfNoEntry: false });
      if (existing !== undefined) verifyIndexFile(path, uid, existing);
      verifyNoSidecars(path);
      return { path, exists: existing !== undefined };
    } catch {
      continue;
    }
  }
  return unavailable();
}

function containsPath(directory: string, path: string): boolean {
  return directory === path || path.startsWith(directory.endsWith(sep) ? directory : directory + sep);
}

export function createCliRawIndexOpener(directory: string | undefined, pinnedFiles: () => readonly string[]): (() => DatabaseSync) | undefined {
  const uid = process.getuid?.();
  if (process.platform !== 'linux' || uid === undefined || uid === 0 || uid !== process.geteuid?.()
    || directory === undefined || directory === '/' || !isAbsolute(directory) || resolve(directory) !== directory) return undefined;
  return () => {
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (sqlite === undefined) unavailable();
    verifyDirectory(directory, uid);
    if (pinnedFiles().some((path) => containsPath(directory, path))) unavailable();
    const { path, exists } = selectIndexFile(directory, uid);
    if (!exists) {
      const descriptor = openSync(path, 'wx', 0o600);
      try { verifyFileMode(fstatSync(descriptor), uid); } finally { closeSync(descriptor); }
    }
    verifyNoSidecars(path);
    const db = new sqlite.DatabaseSync(path, { timeout: 0, enableDoubleQuotedStringLiterals: false });
    try {
      db.exec('PRAGMA trusted_schema = OFF;');
      if (!exists) db.exec(`PRAGMA application_id = ${APPLICATION_ID};`);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  };
}
