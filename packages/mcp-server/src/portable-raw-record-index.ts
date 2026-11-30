import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CatalogRecordIndex, RECORD_INDEX_MAX_SPAN_BYTES, RECORD_INDEX_MAX_SPAN_ROWS,
  type RecordIndexCheckpoint, type RecordIndexIdentity } from './catalog-record-index.js';
import type { PortableRawOrdinalLocator, PortableRawOrdinalObserver, RawSnapshot } from './portable-raw-ordinal-locator.js';

const MAX_SLOTS = 8;
const MAX_SLOT_SPANS = 128;
const MAX_PENDING_SPANS = 16;
const MAX_DATABASE_PAGES = 4_096;
const EMPTY: RecordIndexCheckpoint = { nextOrdinal: 0n, nextByteOffset: 0n, maxSkippedPhysicalLineBytes: 0n };

interface Slot {
  readonly db: DatabaseSync;
  readonly index: CatalogRecordIndex;
  readonly identity: RecordIndexIdentity;
  spans: number;
}

export function createPortableRawRecordIndex(persistence?: {
  readonly openDatabase: () => DatabaseSync;
  readonly authorizedPath: (sourceId: string) => string | undefined;
}) {
  let sqlite: typeof import('node:sqlite') | undefined;
  try { sqlite = process.getBuiltinModule('node:sqlite'); } catch {}
  const slots = new Map<string, Slot>();
  let durable: { readonly db: DatabaseSync; readonly index: CatalogRecordIndex } | undefined;
  let attempted = false;
  let closed = false;

  function closeDatabase(db?: DatabaseSync): void {
    try { db?.close(); } catch { return; }
  }

  function getDurable(): typeof durable {
    if (closed || attempted || persistence === undefined) return durable;
    attempted = true;
    let db: DatabaseSync | undefined;
    try {
      db = persistence.openDatabase();
      if (closed) {
        closeDatabase(db);
        return undefined;
      }
      db.exec('PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF;');
      if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete'
        || db.prepare('PRAGMA page_size').get()?.page_size !== 4_096
        || db.prepare(`PRAGMA max_page_count = ${MAX_DATABASE_PAGES}`).get()?.max_page_count !== MAX_DATABASE_PAGES) {
        throw new Error('Unsupported raw index storage');
      }
      durable = { db, index: new CatalogRecordIndex(db) };
    } catch {
      closeDatabase(db);
    }
    return durable;
  }

  function drop(sourceId: string): void {
    const slot = slots.get(sourceId);
    slots.delete(sourceId);
    if (slot?.db !== durable?.db) closeDatabase(slot?.db);
  }

  function discardDurable(): void {
    const database = durable?.db;
    if (database === undefined) return;
    for (const [sourceId, slot] of slots) {
      if (slot.db === database) slots.delete(sourceId);
    }
    durable = undefined;
    closeDatabase(database);
  }

  function storageFailed(sourceId: string, index: CatalogRecordIndex): void {
    if (index === durable?.index) discardDurable();
    else drop(sourceId);
  }

  function snapshotIdentity(snapshot: RawSnapshot): string {
    return [snapshot.dev, snapshot.ino, snapshot.size, snapshot.mtimeNs, snapshot.ctimeNs].join(':');
  }

  function durableIdentity(path: string, snapshot: RawSnapshot): RecordIndexIdentity {
    return { sourceId: createHash('sha256').update(path).digest('hex'), generation: snapshotIdentity(snapshot),
      fileIdentity: `${snapshot.dev}:${snapshot.ino}`, profileId: 'portable-raw', profileVersion: '1' };
  }

  const locate: PortableRawOrdinalLocator = ({ sourceId, sourcePath, snapshot, startOrdinal }) => {
    if (closed) return undefined;
    const path = persistence?.authorizedPath(sourceId);
    if (persistence !== undefined && path !== sourcePath) return undefined;
    const storage = getDurable();
    let slot: Pick<Slot, 'identity' | 'index'> | undefined = slots.get(sourceId);
    if (storage !== undefined) {
      slot = { index: storage.index, identity: durableIdentity(sourcePath, snapshot) };
    }
    if (slot?.identity.generation !== snapshotIdentity(snapshot)) return undefined;
    try {
      const checkpoint = slot.index.getCheckpoint(slot.identity);
      if (checkpoint === undefined) return undefined;
      const anchor = startOrdinal >= checkpoint.nextOrdinal
        ? { anchorOrdinal: checkpoint.nextOrdinal, byteOffset: checkpoint.nextByteOffset,
          maxSkippedPhysicalLineBytes: checkpoint.maxSkippedPhysicalLineBytes }
        : slot.index.findAnchor(slot.identity, startOrdinal);
      if (anchor === undefined) return undefined;
      return { contract: 'jsonlview.portable-raw-ordinal.v1', snapshot, ordinal: anchor.anchorOrdinal,
        byteOffset: anchor.byteOffset, maxSkippedPhysicalLineBytes: anchor.maxSkippedPhysicalLineBytes };
    } catch {
      storageFailed(sourceId, slot.index);
      return undefined;
    }
  };

  const observe: PortableRawOrdinalObserver = (sourceId, snapshot) => {
    if (closed) return undefined;
    const path = persistence?.authorizedPath(sourceId);
    if (persistence !== undefined && path === undefined) return undefined;
    const storage = getDurable();
    if (closed || (sqlite === undefined && storage === undefined)) return undefined;
    const generation = snapshotIdentity(snapshot);
    let slot = slots.get(sourceId);
    if (slot?.identity.generation !== generation) {
      drop(sourceId);
      const oldest = slots.keys().next().value;
      if (slots.size >= MAX_SLOTS && oldest !== undefined) drop(oldest);
      let db: DatabaseSync | undefined;
      try {
        if (storage !== undefined && path !== undefined) {
          slot = { ...storage, spans: 0, identity: durableIdentity(path, snapshot) };
        } else {
          if (sqlite === undefined) return undefined;
          db = new sqlite.DatabaseSync(':memory:');
          slot = { db, index: new CatalogRecordIndex(db), spans: 0,
            identity: { sourceId, generation, fileIdentity: `${snapshot.dev}:${snapshot.ino}`,
              profileId: 'portable-raw', profileVersion: '1' } };
        }
        slots.set(sourceId, slot);
      } catch {
        closeDatabase(db);
        return undefined;
      }
    }
    const current = slot;
    if (current.spans >= MAX_SLOT_SPANS) return undefined;
    let initial: RecordIndexCheckpoint | undefined;
    try { initial = current.index.getCheckpoint(current.identity); } catch { storageFailed(sourceId, current.index); return undefined; }
    let from = initial ?? EMPTY;
    let nextOrdinal = from.nextOrdinal;
    let nextByteOffset = from.nextByteOffset;
    let maxSkippedPhysicalLineBytes = from.maxSkippedPhysicalLineBytes;
    const staged: [RecordIndexCheckpoint, RecordIndexCheckpoint][] = [];
    const cap = Math.min(MAX_PENDING_SPANS, MAX_SLOT_SPANS - current.spans);

    function stage(): void {
      const next = { nextOrdinal, nextByteOffset, maxSkippedPhysicalLineBytes };
      staged.push([from, next]);
      from = next;
    }

    return {
      line: (ordinal, start, end, physicalBytes) => {
        if (staged.length >= cap || ordinal !== nextOrdinal || start !== nextByteOffset) return;
        if (nextOrdinal !== from.nextOrdinal && end - from.nextByteOffset > RECORD_INDEX_MAX_SPAN_BYTES) stage();
        if (staged.length >= cap) return;
        const physical = BigInt(physicalBytes);
        nextOrdinal = ordinal + 1n;
        nextByteOffset = end;
        if (physical > maxSkippedPhysicalLineBytes) maxSkippedPhysicalLineBytes = physical;
        if (nextOrdinal - from.nextOrdinal >= RECORD_INDEX_MAX_SPAN_ROWS
          || nextByteOffset - from.nextByteOffset >= RECORD_INDEX_MAX_SPAN_BYTES) stage();
      },
      publish: () => {
        if (slots.get(sourceId) !== current || (path !== undefined && persistence?.authorizedPath(sourceId) !== path)) return;
        if (staged.length < cap && nextOrdinal > from.nextOrdinal) stage();
        if (staged.length === 0) return;
        try {
          const latest = current.index.getCheckpoint(current.identity) ?? EMPTY;
          const first = staged[0]?.[0];
          if (first === undefined || latest.nextOrdinal !== first.nextOrdinal || latest.nextByteOffset !== first.nextByteOffset
            || latest.maxSkippedPhysicalLineBytes !== first.maxSkippedPhysicalLineBytes) return;
          for (const [start, end] of staged) {
            if (current.index.append(current.identity, start, end, { extendTail: true })) current.spans += 1;
          }
        } catch { storageFailed(sourceId, current.index); }
      },
    };
  };

  return { locate, observe, close: (): void => {
    closed = true;
    discardDurable();
    for (const sourceId of slots.keys()) drop(sourceId);
  } };
}
