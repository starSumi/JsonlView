import type { DatabaseSync, StatementSync } from 'node:sqlite';

export interface RecordIndexIdentity {
  readonly sourceId: string;
  readonly sourceIncarnation?: bigint;
  readonly fileIdentity: string;
  readonly generation: string;
  readonly profileId: string;
  readonly profileVersion: string;
}

export interface RecordIndexCheckpoint {
  readonly nextOrdinal: bigint;
  readonly nextByteOffset: bigint;
  readonly maxSkippedPhysicalLineBytes: bigint;
}

export interface RecordIndexAnchor {
  readonly anchorOrdinal: bigint;
  readonly byteOffset: bigint;
  readonly maxSkippedPhysicalLineBytes: bigint;
  readonly end: RecordIndexCheckpoint;
}

interface CheckpointRow {
  previous_offset: bigint;
  previous_ordinal: bigint;
  previous_max_line_bytes: bigint;
  next_offset: bigint;
  next_ordinal: bigint;
  next_max_line_bytes: bigint;
  retired: bigint;
}

interface AnchorRow {
  anchor_ordinal: bigint;
  byte_offset: bigint;
  anchor_max_line_bytes: bigint;
  end_ordinal: bigint;
  end_offset: bigint;
  end_max_line_bytes: bigint;
}

export const RECORD_INDEX_MAX_SPAN_ROWS = 4_096n;
export const RECORD_INDEX_MAX_SPAN_BYTES = 1_048_576n;
const MAX_COORDINATE = 9_223_372_036_854_775_807n;
const MAX_RETIRE_LIMIT = 1_024;
const INITIAL_CHECKPOINT: RecordIndexCheckpoint = { nextOrdinal: 0n, nextByteOffset: 0n, maxSkippedPhysicalLineBytes: 0n };
const IDENTITY_FIELDS = 'source_id, file_identity, generation, profile_id, profile_version';
const IDENTITY_MATCH = 'source_id = ? AND file_identity = ? AND generation = ? AND profile_id = ? AND profile_version = ?';
const IDENTITY_SCHEMA = `
  source_id TEXT NOT NULL CHECK (source_id <> ''),
  file_identity TEXT NOT NULL CHECK (file_identity <> ''),
  generation TEXT NOT NULL CHECK (generation <> ''),
  profile_id TEXT NOT NULL CHECK (profile_id <> ''),
  profile_version TEXT NOT NULL CHECK (profile_version <> '')
`;

export interface RecordIndexSourceFence {
  /** Trusted SQL yielding unique (source_id, incarnation, generation) rows for currently authorized sources. */
  readonly authorizedSourcesSql: string;
}

export type RecordIndexSourceEpoch = Readonly<{ sourceIncarnation: bigint; generation: string }>;

function readBigInts(statement: StatementSync): StatementSync {
  statement.setReadBigInts(true);
  return statement;
}

function matchesCheckpoint(checkpoint: RecordIndexCheckpoint, ordinal: bigint, offset: bigint, maxLineBytes: bigint): boolean {
  return checkpoint.nextOrdinal === ordinal && checkpoint.nextByteOffset === offset && checkpoint.maxSkippedPhysicalLineBytes === maxLineBytes;
}

function validateSpan(from: RecordIndexCheckpoint, to: RecordIndexCheckpoint): boolean {
  const rows = to.nextOrdinal - from.nextOrdinal;
  const bytes = to.nextByteOffset - from.nextByteOffset;
  if (from.nextOrdinal < 0n || from.nextByteOffset < 0n || to.nextOrdinal > MAX_COORDINATE || to.nextByteOffset > MAX_COORDINATE
    || rows < 1n || rows > RECORD_INDEX_MAX_SPAN_ROWS || bytes < rows || (rows > 1n && bytes > RECORD_INDEX_MAX_SPAN_BYTES)) {
    throw new RangeError('Invalid record index span');
  }
  const fromMax = from.maxSkippedPhysicalLineBytes;
  const toMax = to.maxSkippedPhysicalLineBytes;
  if (typeof fromMax !== 'bigint' || typeof toMax !== 'bigint' || fromMax < 0n || fromMax > from.nextByteOffset
    || (from.nextOrdinal === 0n && fromMax !== 0n) || toMax < fromMax || (toMax > fromMax && toMax > bytes)) {
    throw new RangeError('Invalid record index prefix line budget proof');
  }
  return bytes <= RECORD_INDEX_MAX_SPAN_BYTES;
}

export class CatalogRecordIndex {
  readonly #db: DatabaseSync;
  readonly #fence: RecordIndexSourceFence | undefined;
  readonly #anchors: string;
  readonly #checkpoints: string;
  readonly #identityMatch: string;
  readonly #identityFields: string;
  readonly #identityParameters: string;
  readonly #currentCheckpoint: string;

  /** The durable v2 cache starts cold beside earlier layouts; their tables are left untouched. */
  public constructor(db: DatabaseSync, fence?: RecordIndexSourceFence) {
    this.#db = db;
    this.#fence = fence;
    const prefix = fence ? 'record_index_fenced_v2_' : 'record_index_';
    this.#anchors = `${prefix}anchors`;
    this.#checkpoints = `${prefix}anchor_checkpoints`;
    this.#identityMatch = IDENTITY_MATCH + (fence ? ' AND source_incarnation = ?' : '');
    this.#identityFields = IDENTITY_FIELDS + (fence ? ', source_incarnation' : '');
    this.#identityParameters = fence ? '?, ?, ?, ?, ?, ?' : '?, ?, ?, ?, ?';
    this.#currentCheckpoint = fence ? `AND EXISTS (SELECT 1 FROM (${fence.authorizedSourcesSql}) AS authorized
      WHERE authorized.source_id = checkpoint.source_id AND authorized.incarnation = checkpoint.source_incarnation
        AND authorized.generation = checkpoint.generation)` : '';
    const identitySchema = IDENTITY_SCHEMA + (fence ? ', source_incarnation INTEGER NOT NULL CHECK (source_incarnation > 0)' : '');
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.#checkpoints} (
        ${identitySchema},
        previous_offset INTEGER NOT NULL CHECK (previous_offset >= 0),
        previous_ordinal INTEGER NOT NULL CHECK (previous_ordinal >= 0),
        previous_max_line_bytes INTEGER NOT NULL CHECK (previous_max_line_bytes BETWEEN 0 AND previous_offset),
        next_offset INTEGER NOT NULL CHECK (next_offset >= previous_offset),
        next_ordinal INTEGER NOT NULL CHECK (next_ordinal >= previous_ordinal),
        next_max_line_bytes INTEGER NOT NULL CHECK (next_max_line_bytes BETWEEN previous_max_line_bytes AND next_offset),
        retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0, 1)),
        PRIMARY KEY (${this.#identityFields})
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS ${this.#anchors} (
        ${identitySchema},
        anchor_ordinal INTEGER NOT NULL CHECK (anchor_ordinal >= 0),
        byte_offset INTEGER NOT NULL CHECK (byte_offset >= 0),
        anchor_max_line_bytes INTEGER NOT NULL CHECK (anchor_max_line_bytes BETWEEN 0 AND byte_offset),
        end_ordinal INTEGER NOT NULL CHECK (end_ordinal - anchor_ordinal BETWEEN 1 AND ${RECORD_INDEX_MAX_SPAN_ROWS}),
        end_offset INTEGER NOT NULL CHECK (end_offset - byte_offset BETWEEN end_ordinal - anchor_ordinal AND ${RECORD_INDEX_MAX_SPAN_BYTES}),
        end_max_line_bytes INTEGER NOT NULL CHECK (end_max_line_bytes BETWEEN anchor_max_line_bytes AND end_offset),
        PRIMARY KEY (${this.#identityFields}, anchor_ordinal),
        FOREIGN KEY (${this.#identityFields}) REFERENCES ${this.#checkpoints} (${this.#identityFields})
          DEFERRABLE INITIALLY DEFERRED
      ) STRICT, WITHOUT ROWID;
    `);
  }

  /** Capture both values once with the work; never refresh an in-flight identity. */
  public getSourceEpoch(sourceId: string): RecordIndexSourceEpoch | undefined {
    if (!this.#fence) return undefined;
    return readBigInts(this.#db.prepare(`SELECT incarnation AS sourceIncarnation, generation FROM (${this.#fence.authorizedSourcesSql})
      WHERE source_id = ?`)).get(sourceId) as RecordIndexSourceEpoch | undefined;
  }

  public getSourceIncarnation(sourceId: string): bigint | undefined {
    return this.getSourceEpoch(sourceId)?.sourceIncarnation;
  }

  public getCheckpoint(identity: RecordIndexIdentity): RecordIndexCheckpoint | undefined {
    const checkpoint = this.#checkpoint(this.#identityValues(identity), this.#currentCheckpoint);
    if (!checkpoint || checkpoint.retired === 1n) return undefined;
    return { nextOrdinal: checkpoint.next_ordinal, nextByteOffset: checkpoint.next_offset,
      maxSkippedPhysicalLineBytes: checkpoint.next_max_line_bytes };
  }

  public findAnchor(identity: RecordIndexIdentity, requestedOrdinal: bigint): RecordIndexAnchor | undefined {
    if (requestedOrdinal < 0n || requestedOrdinal > MAX_COORDINATE) throw new RangeError('Invalid requested record ordinal');
    const key = this.#identityValues(identity);
    const row = readBigInts(this.#db.prepare(`SELECT anchor_ordinal, byte_offset, anchor_max_line_bytes, end_ordinal, end_offset, end_max_line_bytes
      FROM ${this.#anchors}
      WHERE ${this.#identityMatch} AND anchor_ordinal <= ? AND EXISTS (
        SELECT 1 FROM ${this.#checkpoints} AS checkpoint WHERE ${this.#identityMatch}
          AND retired = 0 AND next_ordinal > ? ${this.#currentCheckpoint}
      ) ORDER BY anchor_ordinal DESC LIMIT 1`)).get(...key, requestedOrdinal, ...key, requestedOrdinal) as AnchorRow | undefined;
    if (!row || requestedOrdinal >= row.end_ordinal) return undefined;
    return { anchorOrdinal: row.anchor_ordinal, byteOffset: row.byte_offset, maxSkippedPhysicalLineBytes: row.anchor_max_line_bytes,
      end: { nextOrdinal: row.end_ordinal, nextByteOffset: row.end_offset, maxSkippedPhysicalLineBytes: row.end_max_line_bytes } };
  }

  public append(identity: RecordIndexIdentity, from: RecordIndexCheckpoint, to: RecordIndexCheckpoint,
    options?: { readonly extendTail?: boolean }): boolean {
    const anchored = validateSpan(from, to);
    const key = this.#identityValues(identity);
    return this.#transaction(() => {
      if (this.#fence && !this.#isCurrent(identity)) throw new Error('Record index source incarnation or generation is no longer current');
      const checkpoint = this.#checkpoint(key);
      if (checkpoint?.retired === 1n) throw new Error('Record index identity is retired');
      if (checkpoint && matchesCheckpoint(from, checkpoint.previous_ordinal, checkpoint.previous_offset, checkpoint.previous_max_line_bytes)
        && matchesCheckpoint(to, checkpoint.next_ordinal, checkpoint.next_offset, checkpoint.next_max_line_bytes)) return false;
      if (!matchesCheckpoint(from, checkpoint?.next_ordinal ?? INITIAL_CHECKPOINT.nextOrdinal,
        checkpoint?.next_offset ?? INITIAL_CHECKPOINT.nextByteOffset, checkpoint?.next_max_line_bytes ?? INITIAL_CHECKPOINT.maxSkippedPhysicalLineBytes)) {
        throw new Error('Record index checkpoint mismatch');
      }
      const extended = anchored && options?.extendTail === true && this.#db.prepare(`UPDATE ${this.#anchors}
        SET end_ordinal = ?, end_offset = ?, end_max_line_bytes = ?
        WHERE ${this.#identityMatch} AND anchor_ordinal >= ? AND anchor_ordinal < ? AND byte_offset >= ?
          AND end_ordinal = ? AND end_offset = ? AND end_max_line_bytes = ?`)
        .run(to.nextOrdinal, to.nextByteOffset, to.maxSkippedPhysicalLineBytes, ...key,
          to.nextOrdinal - RECORD_INDEX_MAX_SPAN_ROWS, from.nextOrdinal, to.nextByteOffset - RECORD_INDEX_MAX_SPAN_BYTES,
          from.nextOrdinal, from.nextByteOffset, from.maxSkippedPhysicalLineBytes).changes !== 0;
      if (anchored && !extended) {
        this.#db.prepare(`INSERT INTO ${this.#anchors}
          (${this.#identityFields}, anchor_ordinal, byte_offset, anchor_max_line_bytes, end_ordinal, end_offset, end_max_line_bytes)
          VALUES (${this.#identityParameters}, ?, ?, ?, ?, ?, ?)`).run(...key, from.nextOrdinal, from.nextByteOffset, from.maxSkippedPhysicalLineBytes,
          to.nextOrdinal, to.nextByteOffset, to.maxSkippedPhysicalLineBytes);
      }
      this.#db.prepare(`INSERT INTO ${this.#checkpoints}
        (${this.#identityFields}, previous_offset, previous_ordinal, previous_max_line_bytes, next_offset, next_ordinal, next_max_line_bytes)
        VALUES (${this.#identityParameters}, ?, ?, ?, ?, ?, ?) ON CONFLICT (${this.#identityFields}) DO UPDATE SET
        previous_offset = excluded.previous_offset, previous_ordinal = excluded.previous_ordinal,
        previous_max_line_bytes = excluded.previous_max_line_bytes, next_offset = excluded.next_offset,
        next_ordinal = excluded.next_ordinal, next_max_line_bytes = excluded.next_max_line_bytes`)
        .run(...key, from.nextByteOffset, from.nextOrdinal, from.maxSkippedPhysicalLineBytes,
          to.nextByteOffset, to.nextOrdinal, to.maxSkippedPhysicalLineBytes);
      return !extended;
    });
  }

  /**
   * Commit retirement before deleting at most limit anchors. Existing current
   * checkpoints keep one tombstone; stale epochs drop it on final cleanup.
   * Revocation and generation changes do not sweep rows: retry with the old identity. This bounds
   * work per call, not total disk retention. Never-written keys leave no row.
   */
  public retire(identity: RecordIndexIdentity, limit: number): { deleted: number; done: boolean } {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RETIRE_LIMIT) throw new RangeError('Invalid record index cleanup limit');
    const key = this.#identityValues(identity);
    const exists = this.#transaction(() => {
      const checkpoint = this.#checkpoint(key);
      if (!checkpoint) return false;
      if (checkpoint.retired === 0n) {
        this.#db.prepare(`UPDATE ${this.#checkpoints} SET
          previous_offset = 0, previous_ordinal = 0, previous_max_line_bytes = 0,
          next_offset = 0, next_ordinal = 0, next_max_line_bytes = 0, retired = 1
          WHERE ${this.#identityMatch}`).run(...key);
      }
      return true;
    });
    if (!exists) return { deleted: 0, done: true };
    return this.#transaction(() => {
      const result = this.#db.prepare(`DELETE FROM ${this.#anchors} WHERE ${this.#identityMatch} AND anchor_ordinal IN (
        SELECT anchor_ordinal FROM ${this.#anchors} WHERE ${this.#identityMatch} ORDER BY anchor_ordinal LIMIT ?
      )`).run(...key, ...key, limit);
      const remaining = this.#db.prepare(`SELECT 1 FROM ${this.#anchors} WHERE ${this.#identityMatch} LIMIT 1`).get(...key);
      if (remaining === undefined && this.#fence && !this.#isCurrent(identity)) {
        this.#db.prepare(`DELETE FROM ${this.#checkpoints} WHERE ${this.#identityMatch}`).run(...key);
      }
      return { deleted: Number(result.changes), done: remaining === undefined };
    });
  }

  #identityValues(identity: RecordIndexIdentity): (string | bigint)[] {
    const values = [identity.sourceId, identity.fileIdentity, identity.generation, identity.profileId, identity.profileVersion];
    return this.#fence ? [...values, identity.sourceIncarnation ?? 0n] : values;
  }

  #isCurrent(identity: RecordIndexIdentity): boolean {
    const current = this.getSourceEpoch(identity.sourceId);
    return current !== undefined && current.sourceIncarnation === identity.sourceIncarnation && current.generation === identity.generation;
  }

  #checkpoint(key: (string | bigint)[], currentCheckpoint = ''): CheckpointRow | undefined {
    return readBigInts(this.#db.prepare(`SELECT previous_offset, previous_ordinal, previous_max_line_bytes,
      next_offset, next_ordinal, next_max_line_bytes, retired
      FROM ${this.#checkpoints} AS checkpoint WHERE ${this.#identityMatch} ${currentCheckpoint}`)).get(...key) as CheckpointRow | undefined;
  }

  #transaction<Result>(execute: () => Result): Result {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = execute();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error;
    }
  }
}
