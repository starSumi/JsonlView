import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import type { MaterialResult } from '@application/materials';

export interface MaterialLockHandle { release(): void }
export type MaterialLockMode = 'reader' | 'writer' | 'delete';
const LOCK_APPLICATION_ID = 1247169864;
const LOCK_SCHEMA = `CREATE TABLE lock_anchor (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  marker TEXT NOT NULL CHECK (marker = 'jsonlview.material-history.lock'),
  schema_version INTEGER NOT NULL CHECK (schema_version = 1)
) STRICT`;

/** Dedicated rollback-mode lock DB; never share it with the material data DB. */
export class MaterialSqliteLock {
  private readonly path: string;

  public constructor(path: string) { this.path = path; }

  public async acquire(mode: MaterialLockMode, signal: AbortSignal): Promise<MaterialResult<MaterialLockHandle>> {
    const start = performance.now();
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(this.path, { timeout: 0, enableForeignKeyConstraints: true });
      db.exec('PRAGMA busy_timeout = 0; PRAGMA synchronous = FULL');
      // A single short bootstrap transaction owns schema establishment.
      const bootstrapped = await poll(() => bootstrap(db!), start, signal);
      if (!bootstrapped.ok) { db.close(); return bootstrapped; }
      const acquired = await poll(() => {
        if (mode === 'reader') {
          db!.exec('BEGIN');
          try { db!.prepare('SELECT singleton FROM lock_anchor WHERE singleton=1').get(); }
          catch (error) { db!.exec('ROLLBACK'); throw error; }
        } else db!.exec(mode === 'delete' ? 'BEGIN EXCLUSIVE' : 'BEGIN IMMEDIATE');
      }, start, signal);
      if (!acquired.ok) { db.close(); return acquired; }
      const owned = db;
      let released = false;
      return { ok: true, value: { release: () => {
        if (released) return;
        released = true;
        try { owned.exec('ROLLBACK'); } finally { owned.close(); }
      } } };
    } catch {
      try { db?.close(); } catch { /* Keep the original bounded unavailable result. */ }
      return { ok: false, code: signal.aborted ? 'cancelled' : 'unavailable' };
    }
  }
}

function bootstrap(db: DatabaseSync): void {
  const id = db.prepare('PRAGMA application_id').get()?.application_id;
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  if (id === LOCK_APPLICATION_ID && version === 1) { verify(db); return; }
  db.exec('BEGIN EXCLUSIVE');
  try {
    const currentId = db.prepare('PRAGMA application_id').get()?.application_id;
    const currentVersion = db.prepare('PRAGMA user_version').get()?.user_version;
    if (currentId === LOCK_APPLICATION_ID && currentVersion === 1) verify(db);
    else {
      const rows = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
      if (currentId !== 0 || currentVersion !== 0 || rows.length !== 0) throw new Error('Foreign lock schema');
      if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') throw new Error('Unsupported lock journal');
      db.exec(LOCK_SCHEMA + "; INSERT INTO lock_anchor VALUES(1, 'jsonlview.material-history.lock', 1); PRAGMA application_id=" + LOCK_APPLICATION_ID + '; PRAGMA user_version=1;');
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function verify(db: DatabaseSync): void {
  const rows = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
  if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete' || rows.length !== 1
    || rows[0]?.type !== 'table' || rows[0]?.name !== 'lock_anchor' || rows[0]?.sql !== LOCK_SCHEMA
    || db.prepare('SELECT singleton FROM lock_anchor').all().length !== 1
    || db.prepare('SELECT singleton FROM lock_anchor').get()?.singleton !== 1
    || db.prepare('SELECT marker FROM lock_anchor').get()?.marker !== 'jsonlview.material-history.lock'
    || db.prepare('SELECT schema_version FROM lock_anchor').get()?.schema_version !== 1) throw new Error('Foreign lock schema');
}

async function poll(effect: () => void, start: number, signal: AbortSignal): Promise<MaterialResult<undefined>> {
  for (;;) {
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    try { effect(); return { ok: true, value: undefined }; }
    catch (error) {
      if (!(error instanceof Error) || !('errcode' in error) || ![5, 6].includes(Number(error.errcode))) throw error;
      const remaining = 250 - (performance.now() - start);
      if (remaining <= 0) return { ok: false, code: 'busy' };
      try { await pause(Math.min(10, remaining), undefined, { signal }); }
      catch { return { ok: false, code: 'cancelled' }; }
    }
  }
}
