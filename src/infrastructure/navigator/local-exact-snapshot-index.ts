import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ExactSnapshotIndexCache as CachePort } from '../../engine/jsonl-engine-types';
import { ExactSnapshotIndexCache } from './exact-snapshot-index-cache';

const MAX_DATABASE_BYTES = 16 * 1024 * 1024;

export async function createLocalExactSnapshotIndex(storageRoot: string): Promise<CachePort | undefined> {
  try {
    if (!isAbsolute(storageRoot) || /^[\\/]{2}/u.test(storageRoot)) return undefined;
    const root = resolve(storageRoot);
    const path = join(root, 'exact-snapshot-index-v1.sqlite');
    const { DatabaseSync } = await import('node:sqlite');
    const withCache = <Result>(write: boolean, operation: (cache: ExactSnapshotIndexCache) => Result): Result | undefined => {
      if (!isOwnedDirectory(dirname(root))) throw new Error('Unsafe snapshot cache parent');
      if (write && lstatSync(root, { throwIfNoEntry: false }) === undefined) {
        try { mkdirSync(root, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      if (!isOwnedDirectory(root)) {
        if (!write && lstatSync(root, { throwIfNoEntry: false }) === undefined) return;
        throw new Error('Unsafe snapshot cache directory');
      }
      if (['-journal', '-wal', '-shm'].some((suffix) => lstatSync(path + suffix, { throwIfNoEntry: false }))) {
        throw new Error('Snapshot cache has SQLite sidecars');
      }
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (file === undefined && !write) return;
      if (file !== undefined && (!file.isFile() || file.nlink !== 1 || file.size === 0 || file.size > MAX_DATABASE_BYTES
        || !isOwnerWritableOnly(file))) throw new Error('Unsafe snapshot cache file');
      const created = file === undefined;
      if (created) closeSync(openSync(path, 'wx', 0o600));
      if (write && !created) {
        const reader = new DatabaseSync(path, { readOnly: true, timeout: 0 });
        try { openExistingCache(reader); } finally { reader.close(); }
      }
      const database = new DatabaseSync(path, { readOnly: !write, timeout: 0 });
      try {
        configureDatabase(database);
        if (write) limitDatabasePages(database);
        return operation(new ExactSnapshotIndexCache(database, created));
      } finally { database.close(); }
    };
    return { load: key => withCache(false, cache => cache.load(key)),
      save: (key, directory) => { withCache(true, cache => cache.save(key, directory)); } };
  } catch { return undefined; }
}

function configureDatabase(database: DatabaseSync): void {
  database.exec('PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF');
  if (database.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') {
    throw new Error('Unsupported snapshot cache journal mode');
  }
}

function openExistingCache(database: DatabaseSync): void {
  configureDatabase(database);
  new ExactSnapshotIndexCache(database, false);
}

function isOwnedDirectory(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isDirectory() || !isOwnerWritableOnly(info)) return false;
  const canonical = realpathSync.native(path);
  return process.platform === 'win32' ? canonical.toLowerCase() === path.toLowerCase() : canonical === path;
}

function isOwnerWritableOnly(info: { uid: number; mode: number }): boolean {
  return process.getuid === undefined || (info.uid === process.getuid() && (info.mode & 0o022) === 0);
}

function limitDatabasePages(database: DatabaseSync): void {
  const pageSize = Number(database.prepare('PRAGMA page_size').get()?.page_size);
  if (!Number.isSafeInteger(pageSize) || pageSize < 512 || pageSize > 65536) throw new Error('Invalid SQLite page size');
  const pageLimit = Math.floor(MAX_DATABASE_BYTES / pageSize);
  if (database.prepare(`PRAGMA max_page_count = ${pageLimit}`).get()?.max_page_count !== pageLimit) {
    throw new Error('Snapshot cache database exceeds page limit');
  }
}
