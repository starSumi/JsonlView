import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { catalogSourceId } from '../../../src/application/catalog/catalog-identity';
import { CatalogRecordIndex, type RecordIndexIdentity } from '../../../src/infrastructure/navigator/catalog-record-index';
import { CatalogStore } from '../../../src/infrastructure/navigator/catalog-store';

const setting = { provider: 'generic', rootUri: 'synthetic://catalog/record-index' } as const;
const neighborSetting = { ...setting, rootUri: 'synthetic://catalog/neighbor' };
const sourceId = catalogSourceId(setting);
const baseIdentity = { sourceId, fileIdentity: 'file', generation: 'g-0', profileId: 'generic', profileVersion: '1' };
const boundary = (nextOrdinal: bigint, nextByteOffset: bigint, maxSkippedPhysicalLineBytes = 0n) => ({
  nextOrdinal, nextByteOffset, maxSkippedPhysicalLineBytes,
});
const start = boundary(0n, 0n);
const full = boundary(4_096n, 1_048_576n, 255n);
const oversized = boundary(4_097n, 2_097_153n, 1_048_576n);
const end = boundary(4_099n, 2_097_163n, 1_048_576n);

describe('CatalogStore record anchors', () => {
  let directory: string;
  let path: string;
  let store: CatalogStore;
  let reader: DatabaseSync;
  const capture = (catalog: CatalogStore, selectedSource = sourceId): RecordIndexIdentity & { sourceIncarnation: bigint } => {
    const epoch = catalog.recordAnchors.getSourceEpoch(selectedSource);
    if (epoch === undefined) throw new Error('Expected registered synthetic source');
    return { ...baseIdentity, sourceId: selectedSource, ...epoch };
  };

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'record-index-'));
    path = join(directory, 'catalog.db');
    store = await CatalogStore.open(path);
    reader = new DatabaseSync(path);
    store.syncSources([setting, neighborSetting]);
  });

  afterEach(() => {
    reader.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('falls back cold and creates only sparse tables on demand', () => {
    const tables = () => reader.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'record_index_*' ORDER BY name").all();
    expect(tables()).toEqual([]);
    const identity = capture(store);
    expect(store.recordAnchors.findAnchor(identity, 0n)).toBeUndefined();
    expect(store.recordAnchors.getCheckpoint(identity)).toBeUndefined();
    expect(tables()).toEqual([
      { name: 'record_index_fenced_v2_anchor_checkpoints' }, { name: 'record_index_fenced_v2_anchors' }, { name: 'record_index_source_incarnations' },
    ]);
  });

  it('returns the greatest covering predecessor, but not across an oversized row or frontier', () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    index.append(identity, start, full);
    index.append(identity, full, oversized);
    index.append(identity, oversized, end);
    expect(index.findAnchor(identity, 4_095n)).toEqual({ anchorOrdinal: 0n, byteOffset: 0n, maxSkippedPhysicalLineBytes: 0n, end: full });
    expect(index.findAnchor(identity, 4_096n)).toBeUndefined();
    const last = { anchorOrdinal: 4_097n, byteOffset: 2_097_153n, maxSkippedPhysicalLineBytes: 1_048_576n, end };
    expect(index.findAnchor(identity, 4_097n)).toEqual(last);
    expect(index.findAnchor(identity, 4_098n)).toEqual(last);
    expect(index.findAnchor(identity, 4_099n)).toBeUndefined();
    expect(index.getCheckpoint(identity)).toEqual(end);
  });

  it('round-trips the prefix proof, matches it on append and retry, and never reuses it across snapshots', async () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    const crlf = Buffer.from('abc\r\n');
    const first = boundary(1n, BigInt(crlf.length), BigInt(crlf.indexOf(0x0a)));
    const next = boundary(2n, 9n, 4n);
    expect(() => index.append(identity, boundary(0n, 0n, 1n), first)).toThrow(RangeError);
    expect(() => index.append(identity, start, boundary(1n, 5n, 6n))).toThrow(RangeError);
    index.append(identity, start, first);
    expect(() => index.append(identity, start, boundary(1n, 5n, 3n))).toThrow(/checkpoint/i);
    expect(() => index.append(identity, boundary(1n, 5n, 3n), next)).toThrow(/checkpoint/i);
    expect(() => index.append(identity, first, boundary(2n, 9n, 3n))).toThrow(RangeError);
    index.append(identity, first, next);
    index.append(identity, first, next);
    const reopened = await CatalogStore.open(path);
    try {
      expect(reopened.recordAnchors.getCheckpoint(identity)).toEqual(next);
      expect(reopened.recordAnchors.findAnchor(identity, 1n)).toEqual({
        anchorOrdinal: 1n, byteOffset: 5n, maxSkippedPhysicalLineBytes: 4n, end: next,
      });
      const differentSnapshot = { ...identity, generation: 'gen-2' };
      expect(reopened.recordAnchors.findAnchor(differentSnapshot, 1n)).toBeUndefined();
      expect(reopened.recordAnchors.getCheckpoint(differentSnapshot)).toBeUndefined();
      expect(() => reopened.recordAnchors.append(differentSnapshot, next, boundary(3n, 10n, 4n))).toThrow(/generation/i);
    } finally {
      reopened.close();
    }
  });

  it('rejects invalid spans, conflicts and stale writes while allowing exact retries', () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    for (const invalid of [boundary(4_097n, 5_000n), boundary(2n, 1_048_577n), boundary(1n, 0n),
      boundary(2n, 1n), boundary(0n, 7n), boundary(1n, 2n ** 63n)]) {
      expect(() => index.append(identity, start, invalid)).toThrow(RangeError);
    }
    expect(() => index.findAnchor(identity, -1n)).toThrow(RangeError);
    expect(() => index.findAnchor(identity, 2n ** 63n)).toThrow(RangeError);
    expect(() => index.append(identity, boundary(0n, 1n), full)).toThrow(/checkpoint/i);
    expect(index.getCheckpoint(identity)).toBeUndefined();
    index.append(identity, start, full);
    index.append(identity, start, full);
    expect(() => index.append(identity, start, boundary(4_095n, full.nextByteOffset))).toThrow(/checkpoint/i);
    index.append(identity, full, oversized);
    index.append(identity, full, oversized);
    expect(() => index.append(identity, start, full)).toThrow(/checkpoint/i);
  });

  it('rolls back the anchor when checkpoint publication fails', () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    index.append(identity, start, full);
    reader.exec(`CREATE TRIGGER reject_checkpoint BEFORE UPDATE ON record_index_fenced_v2_anchor_checkpoints
      BEGIN SELECT RAISE(ABORT, 'synthetic checkpoint failure'); END`);
    const second = boundary(4_097n, full.nextByteOffset + 2n, 255n);
    expect(() => index.append(identity, full, second)).toThrow('synthetic checkpoint failure');
    expect(index.getCheckpoint(identity)).toEqual(full);
    expect(index.findAnchor(identity, 4_096n)).toBeUndefined();
    expect(reader.prepare('SELECT count(*) AS count FROM record_index_fenced_v2_anchors').get()).toEqual({ count: 1 });
    reader.exec('DROP TRIGGER reject_checkpoint');
    index.append(identity, full, second);
  });

  it('retires only the exact identity in batches and fences late writes across reopen', async () => {
    const identity = capture(store);
    const neighbors = [capture(store, catalogSourceId(neighborSetting)),
      ...['fileIdentity', 'profileId', 'profileVersion'].map((field) => ({ ...identity, [field]: 'neighbor' }))];
    const index = store.recordAnchors;
    for (const neighbor of neighbors) index.append(neighbor, start, full);
    index.append(identity, start, full);
    index.append(identity, full, oversized);
    index.append(identity, oversized, end);
    expect(() => index.retire(identity, 0)).toThrow(RangeError);
    expect(() => index.retire(identity, 1_025)).toThrow(RangeError);
    expect(index.retire(identity, 1)).toEqual({ deleted: 1, done: false });
    const reopened = await CatalogStore.open(path);
    try {
      const reopenedIndex = reopened.recordAnchors;
      expect(reopenedIndex.getCheckpoint(identity)).toBeUndefined();
      expect(reopenedIndex.findAnchor(identity, 4_098n)).toBeUndefined();
      expect(() => reopenedIndex.append(identity, start, full)).toThrow(/retired/i);
      expect(reopenedIndex.retire(identity, 1)).toEqual({ deleted: 1, done: true });
      expect(reopenedIndex.retire(identity, 1)).toEqual({ deleted: 0, done: true });
      const absent = { ...identity, fileIdentity: 'never-written' };
      expect(index.retire(absent, 1)).toEqual({ deleted: 0, done: true });
      expect(reader.prepare('SELECT count(*) AS count FROM record_index_fenced_v2_anchor_checkpoints').get()).toEqual({ count: neighbors.length + 1 });
      index.append(absent, start, full);
      for (const neighbor of neighbors) expect(index.findAnchor(neighbor, 4_095n)?.end).toEqual(full);
    } finally {
      reopened.close();
    }
  });

  it('fences existing and never-written keys after cross-connection g-0 re-registration', async () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    const other = await CatalogStore.open(path);
    try {
      index.append(identity, start, full);
      other.syncSources([setting, neighborSetting]);
      expect(capture(other)).toEqual(identity);
      reader.exec(`CREATE TRIGGER reject_source_removal BEFORE DELETE ON sources
        BEGIN SELECT RAISE(ABORT, 'synthetic source removal failure'); END`);
      expect(() => other.syncSources([])).toThrow('synthetic source removal failure');
      expect(capture(other)).toEqual(identity);
      expect(index.getCheckpoint(identity)).toEqual(full);
      reader.exec('DROP TRIGGER reject_source_removal');
      other.syncSources([]);
      expect(index.getCheckpoint(identity)).toBeUndefined();
      expect(index.findAnchor(identity, 0n)).toBeUndefined();
      expect(() => index.append(identity, start, full)).toThrow(/incarnation/i);
      other.syncSources([setting, neighborSetting]);
      const current = capture(other);
      expect(current.sourceIncarnation).toBeGreaterThan(identity.sourceIncarnation);
      expect(index.getCheckpoint(identity)).toBeUndefined();
      expect(index.findAnchor(identity, 0n)).toBeUndefined();
      expect(index.getCheckpoint(current)).toBeUndefined();
      expect(() => index.append(identity, full, oversized)).toThrow(/incarnation/i);
      expect(() => index.append({ ...identity, fileIdentity: 'never-written' }, start, full)).toThrow(/incarnation/i);
      other.recordAnchors.append(current, start, full);
      expect(index.retire(identity, 1)).toEqual({ deleted: 1, done: true });
      expect(index.findAnchor(current, 0n)?.end).toEqual(full);
      expect(reader.prepare('SELECT count(*) AS count FROM record_index_fenced_v2_anchor_checkpoints').get()).toEqual({ count: 1 });
    } finally {
      other.close();
    }
  });

  it.each(['revoked', 'unknown'] as const)('fails closed for %s authorization and rotates on re-authorization', (authorizationState) => {
    const identity = capture(store);
    const index = store.recordAnchors;
    index.append(identity, start, full);
    const input = {
      sourceId, providerId: 'generic', sourceKind: 'folder', canonicalUri: setting.rootUri,
      displayLabel: 'Synthetic', configRevision: 'test',
    } as const;
    store.reconcileSourceMetadata([{ ...input, authorizationState }], true);
    expect(index.getSourceIncarnation(sourceId)).toBeUndefined();
    expect(index.getCheckpoint(identity)).toBeUndefined();
    expect(index.findAnchor(identity, 0n)).toBeUndefined();
    expect(() => index.append(identity, start, full)).toThrow(/incarnation/i);
    expect(() => index.append(baseIdentity, start, full)).toThrow(/incarnation/i);
    reader.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(2n ** 53n, 'record_index_source_incarnations');
    store.reconcileSourceMetadata([{ ...input, authorizationState: 'authorized' }], true);
    const current = capture(store);
    expect(current.sourceIncarnation).toBe(2n ** 53n + 1n);
    expect(() => index.append(baseIdentity, start, full)).toThrow(/incarnation/i);
    index.append(current, start, full);
    expect(index.getCheckpoint(current)).toEqual(full);
  });

  it('does not reseed a registry removal from legacy source rows on reopen', async () => {
    const identity = capture(store);
    store.recordAnchors.append(identity, start, full);
    store.reconcileSourceMetadata([], false);
    const reopened = await CatalogStore.open(path);
    try {
      expect(reopened.getSourceMetadata(sourceId)).toBeUndefined();
      expect(reopened.recordAnchors.getSourceIncarnation(sourceId)).toBeUndefined();
      expect(reopened.recordAnchors.findAnchor(identity, 0n)).toBeUndefined();
      expect(() => reopened.recordAnchors.append(identity, full, oversized)).toThrow(/incarnation/i);
    } finally {
      reopened.close();
    }
  });

  it('fences the previous generation after another connection replaces the snapshot', async () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    index.append(identity, start, full);
    const writer = await CatalogStore.open(path);
    try {
      const snapshot = writer.replaceSnapshot(sourceId, {
        schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'synthetic', snapshotId: 'synthetic',
        capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: false,
        entities: [], relations: [], locations: [],
      }, 'synthetic-fingerprint');
      expect(snapshot.sourceGeneration).toBe('g-1');
      expect(index.getSourceIncarnation(sourceId)).toBe(identity.sourceIncarnation);
      expect(index.getCheckpoint(identity)).toBeUndefined();
      expect(index.findAnchor(identity, 0n)).toBeUndefined();
      expect(() => index.append(identity, start, full)).toThrow(/generation/i);
      expect(() => index.append(identity, full, oversized)).toThrow(/generation/i);
      expect(() => index.append({ ...identity, fileIdentity: 'never-written' }, start, full)).toThrow(/generation/i);
      const current = capture(writer);
      expect(current).toEqual({ ...identity, generation: 'g-1' });
      expect(index.getCheckpoint(current)).toBeUndefined();
      writer.recordAnchors.append(current, start, full);
      expect(index.retire(identity, 1)).toEqual({ deleted: 1, done: true });
      expect(reader.prepare('SELECT generation FROM record_index_fenced_v2_anchor_checkpoints').all()).toEqual([{ generation: 'g-1' }]);
      expect(index.findAnchor(current, 0n)?.end).toEqual(full);
    } finally {
      writer.close();
    }
  });

  it('keeps retirement committed across reopen after the first deletion fails', async () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    index.append(identity, start, full);
    index.append(identity, full, boundary(4_097n, full.nextByteOffset + 2n, 255n));
    reader.exec(`CREATE TRIGGER reject_cleanup BEFORE DELETE ON record_index_fenced_v2_anchors
      BEGIN SELECT RAISE(ABORT, 'synthetic cleanup failure'); END`);
    expect(() => index.retire(identity, 1)).toThrow('synthetic cleanup failure');
    expect(index.findAnchor(identity, 0n)).toBeUndefined();
    store.close();
    const reopened = await CatalogStore.open(path);
    store = reopened;
    const reopenedIndex = reopened.recordAnchors;
    expect(reopenedIndex.getCheckpoint(identity)).toBeUndefined();
    expect(reopenedIndex.findAnchor(identity, 0n)).toBeUndefined();
    expect(() => reopenedIndex.append(identity, start, full)).toThrow(/retired/i);
    expect(reader.prepare('SELECT count(*) AS count FROM record_index_fenced_v2_anchors').get()).toEqual({ count: 2 });
    reader.exec('DROP TRIGGER reject_cleanup');
    expect(reopenedIndex.retire(identity, 1)).toEqual({ deleted: 1, done: false });
    expect(reopenedIndex.retire(identity, 1)).toEqual({ deleted: 1, done: true });
  });

  it('starts without a registry and never trusts unfenced rows in a durable catalog', () => {
    const memory = new DatabaseSync(':memory:');
    try {
      const portable = new CatalogRecordIndex(memory);
      portable.append(baseIdentity, start, full);
      expect(portable.getCheckpoint(baseIdentity)).toEqual(full);
      expect(portable.findAnchor(baseIdentity, 0n)?.end).toEqual(full);
      expect(memory.prepare("SELECT name FROM sqlite_schema WHERE name = 'source_registry'").get()).toBeUndefined();
    } finally {
      memory.close();
    }
    new CatalogRecordIndex(reader).append(baseIdentity, start, full);
    expect(store.recordAnchors.getCheckpoint(capture(store))).toBeUndefined();
    expect(store.recordAnchors.findAnchor(capture(store), 0n)).toBeUndefined();
  });

  it('starts cold beside prior durable schemas missing line-budget columns without deleting any existing table', async () => {
    reader.exec(`
      CREATE TABLE record_index_fenced_anchor_checkpoints AS SELECT
        'file' AS file_identity, 'g-0' AS generation, 1 AS source_incarnation, 4096 AS next_ordinal;
      CREATE TABLE record_index_fenced_anchors AS SELECT 0 AS anchor_ordinal, 0 AS byte_offset;
      CREATE TABLE unrelated_catalog_data AS SELECT 'preserve' AS data;
    `);
    const identity = capture(store);
    const index = store.recordAnchors;
    expect(index.getCheckpoint(identity)).toBeUndefined();
    expect(index.findAnchor(identity, 0n)).toBeUndefined();
    index.append(identity, start, full);
    store.close();
    store = await CatalogStore.open(path);
    expect(store.recordAnchors.findAnchor(identity, 0n)?.end).toEqual(full);
    expect(reader.prepare('SELECT next_ordinal FROM record_index_fenced_anchor_checkpoints').get()).toEqual({ next_ordinal: 4096 });
    expect(reader.prepare('SELECT byte_offset FROM record_index_fenced_anchors').get()).toEqual({ byte_offset: 0 });
    expect(reader.prepare('SELECT data FROM unrelated_catalog_data').get()).toEqual({ data: 'preserve' });
  });

  it('writes 32 anchors and one checkpoint for a 32 MiB synthetic source', () => {
    const identity = capture(store);
    const index = store.recordAnchors;
    const before = Number(reader.prepare('PRAGMA page_count').get()?.['page_count']);
    const segmentBoundary = (segment: bigint) => boundary(segment * 4_096n, segment * 1_048_576n, segment === 0n ? 0n : 255n);
    for (let segment = 0n; segment < 32n; segment++) index.append(identity, segmentBoundary(segment), segmentBoundary(segment + 1n));
    expect(index.getCheckpoint(identity)).toEqual(boundary(131_072n, 33_554_432n, 255n));
    expect(reader.prepare('SELECT count(*) AS count FROM record_index_fenced_v2_anchors').get()).toEqual({ count: 32 });
    expect(reader.prepare('SELECT count(*) AS count FROM record_index_fenced_v2_anchor_checkpoints').get()).toEqual({ count: 1 });
    const after = Number(reader.prepare('PRAGMA page_count').get()?.['page_count']);
    const pageSize = Number(reader.prepare('PRAGMA page_size').get()?.['page_size']);
    expect((after - before) * pageSize).toBeLessThanOrEqual(32 * 1_024);
  });
});
