import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SegmentMeta } from '../../engine/segment-index-types.js';

const MAX_SNAPSHOTS = 32;
const MAX_SEGMENTS = 4096;
const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_COORDINATE = (1n << 64n) - 1n;
const HEX_KEY = /^[0-9a-f]{64}$/u;
const DECIMAL = /^(?:0|[1-9][0-9]{0,19})$/u;
const TABLE = 'exact_snapshot_index_v1';
const SCHEMA = `CREATE TABLE ${TABLE} (
  revision INTEGER PRIMARY KEY CHECK (revision > 0),
  cache_key TEXT NOT NULL UNIQUE CHECK (length(cache_key) = 64 AND cache_key NOT GLOB '*[^0-9a-f]*'),
  payload BLOB NOT NULL CHECK (length(payload) BETWEEN 2 AND ${MAX_PAYLOAD_BYTES}),
  checksum TEXT NOT NULL CHECK (length(checksum) = 64 AND checksum NOT GLOB '*[^0-9a-f]*')
) STRICT`;

export class ExactSnapshotIndexCache {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync, initialize = true) {
    this.db = db;
    if (this.hasCacheSchema()) return;
    if (!initialize) throw new Error('Missing exact snapshot cache schema');
    this.write(() => {
      if (!this.hasCacheSchema()) db.exec(SCHEMA);
    });
  }

  public load(key: string): readonly SegmentMeta[] | undefined {
    assertKey(key);
    const row = this.db.prepare(`SELECT CASE WHEN length(payload) BETWEEN 2 AND ${MAX_PAYLOAD_BYTES}
      THEN payload END AS payload, CASE WHEN length(checksum) = 64 THEN checksum END AS checksum
      FROM main.${TABLE} WHERE cache_key = ?`).get(key);
    if (row === undefined) return undefined;
    if (!(row.payload instanceof Uint8Array) || row.checksum !== checksum(key, row.payload)) {
      throw new Error('Corrupt exact snapshot cache payload');
    }
    const decoded: unknown = JSON.parse(Buffer.from(row.payload).toString('utf8'));
    if (!Array.isArray(decoded) || decoded.length > MAX_SEGMENTS) throw new Error('Invalid exact snapshot directory');
    const directory = Array.from(decoded, (tuple: unknown, id): SegmentMeta => {
      if (!Array.isArray(tuple) || tuple.length !== 4 || typeof tuple[1] !== 'number') {
        throw new Error('Invalid exact snapshot segment');
      }
      return { id, firstOrdinal: parseCoordinate(tuple[0]), recordCount: tuple[1],
        byteStart: parseCoordinate(tuple[2]), physicalEndExclusive: parseCoordinate(tuple[3]) };
    });
    validateDirectory(directory);
    return directory;
  }

  public save(key: string, directory: readonly SegmentMeta[]): void {
    assertKey(key);
    validateDirectory(directory);
    const payload = Buffer.from(JSON.stringify(Array.from(directory, (segment) => [segment.firstOrdinal.toString(),
      segment.recordCount, segment.byteStart.toString(), segment.physicalEndExclusive.toString()])));
    if (payload.byteLength > MAX_PAYLOAD_BYTES) throw new Error('Exact snapshot cache payload exceeds write bound');
    const digest = checksum(key, payload);
    this.write(() => {
      const revisions = this.db.prepare(`SELECT revision, cache_key FROM main.${TABLE} ORDER BY revision LIMIT ?`);
      revisions.setReadBigInts(true);
      const rows = revisions.all(MAX_SNAPSHOTS + 1);
      if (rows.length > MAX_SNAPSHOTS) throw new Error('Exact snapshot cache exceeds retention bound');
      const last = rows.at(-1)?.revision;
      if (last !== undefined && (typeof last !== 'bigint' || last >= (1n << 63n) - 1n)) {
        throw new Error('Invalid exact snapshot cache revision');
      }
      this.db.prepare(`INSERT INTO main.${TABLE}(revision, cache_key, payload, checksum) VALUES (?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET revision = excluded.revision, payload = excluded.payload,
        checksum = excluded.checksum`).run((last ?? 0n) + 1n, key, payload, digest);
      const oldest = rows[0];
      if (oldest !== undefined && rows.length === MAX_SNAPSHOTS && !rows.some((row) => row.cache_key === key)) {
        if (typeof oldest.revision !== 'bigint') throw new Error('Invalid exact snapshot cache revision');
        this.db.prepare(`DELETE FROM main.${TABLE} WHERE revision = ?`).run(oldest.revision);
      }
    });
  }

  private hasCacheSchema(): boolean {
    const objects = this.db.prepare(`SELECT type, name, sql FROM main.sqlite_schema
      WHERE name NOT GLOB 'sqlite_*' LIMIT 2`).all();
    if (objects.length === 0) return false;
    if (objects.length !== 1 || objects[0]?.type !== 'table'
      || objects[0]?.name !== TABLE || objects[0]?.sql !== SCHEMA) {
      throw new Error('Unrecognized exact snapshot cache schema');
    }
    return true;
  }

  private write(operation: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      operation();
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

function assertKey(key: string): void {
  if (typeof key !== 'string' || key.length !== 64 || !HEX_KEY.test(key)) throw new Error('Invalid exact snapshot cache key');
}

function checksum(key: string, payload: Uint8Array): string {
  return createHash('sha256').update(key).update(payload).digest('hex');
}

function parseCoordinate(value: unknown): bigint {
  if (typeof value !== 'string' || !DECIMAL.test(value)) throw new Error('Invalid exact snapshot coordinate');
  const coordinate = BigInt(value);
  if (coordinate.toString() !== value || coordinate > MAX_COORDINATE) throw new Error('Invalid exact snapshot coordinate');
  return coordinate;
}

function validateDirectory(directory: readonly SegmentMeta[]): void {
  if (!Array.isArray(directory) || directory.length > MAX_SEGMENTS) throw new Error('Invalid exact snapshot directory');
  let ordinal = 0n;
  let byte = 0n;
  for (let id = 0; id < directory.length; id += 1) {
    const segment = directory[id];
    if (!segment || segment.id !== id || segment.firstOrdinal !== ordinal || segment.byteStart !== byte
      || !Number.isSafeInteger(segment.recordCount) || segment.recordCount < 1
      || typeof segment.physicalEndExclusive !== 'bigint' || segment.physicalEndExclusive > MAX_COORDINATE
      || segment.physicalEndExclusive - byte < BigInt(segment.recordCount)) {
      throw new Error('Invalid exact snapshot segment');
    }
    ordinal += BigInt(segment.recordCount);
    byte = segment.physicalEndExclusive;
  }
}
