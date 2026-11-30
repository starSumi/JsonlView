import type { DatabaseSync } from 'node:sqlite';

export interface TrajectoryPosition {
  readonly offset: bigint;
  readonly profile: { readonly id: string; readonly version: string };
}

export interface TrajectoryPositionIndex {
  get(key: string): TrajectoryPosition | undefined;
  put(key: string, value: TrajectoryPosition, limit: number): boolean;
}

export function createTrajectoryPositionIndex(open = openProcessDatabase): TrajectoryPositionIndex & { close(): void } {
  let database: DatabaseSync | undefined;
  let unavailable = false;
  let sequence = 0n;
  function close(): void {
    unavailable = true;
    try { database?.close(); } catch {}
    database = undefined;
  }

  return {
    get(key) {
      if (database === undefined) return undefined;
      try {
        const row = database.prepare('SELECT offset, profile, version FROM trajectory_positions WHERE key = ?').get(key);
        if (typeof row?.offset !== 'string' || typeof row.profile !== 'string' || typeof row.version !== 'string') return undefined;
        database.prepare('UPDATE trajectory_positions SET used = ? WHERE key = ?').run(++sequence, key);
        return { offset: BigInt(row.offset), profile: { id: row.profile, version: row.version } };
      } catch { close(); return undefined; }
    },
    put(key, value, limit) {
      if (unavailable) return false;
      try {
        if (database === undefined) {
          database = open();
          if (database === undefined) { close(); return false; }
          database.exec(`CREATE TABLE trajectory_positions (
            key TEXT PRIMARY KEY, offset TEXT NOT NULL, profile TEXT NOT NULL,
            version TEXT NOT NULL, used INTEGER NOT NULL UNIQUE
          ) STRICT`);
        }
        database.prepare(`INSERT INTO trajectory_positions VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET offset=excluded.offset,
          profile=excluded.profile, version=excluded.version, used=excluded.used`)
          .run(key, value.offset.toString(), value.profile.id, value.profile.version, ++sequence);
        database.prepare(`DELETE FROM trajectory_positions WHERE used < (
          SELECT used FROM trajectory_positions ORDER BY used DESC LIMIT 1 OFFSET ?
        )`).run(limit - 1);
        return true;
      } catch { close(); return false; }
    },
    close,
  };
}

function openProcessDatabase(): DatabaseSync | undefined {
  const sqlite = process.getBuiltinModule('node:sqlite');
  return sqlite === undefined ? undefined : new sqlite.DatabaseSync(':memory:');
}
