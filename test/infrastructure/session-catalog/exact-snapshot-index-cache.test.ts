import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ExactSnapshotIndexCache } from '../../../src/infrastructure/navigator/exact-snapshot-index-cache.js';
import { createLocalExactSnapshotIndex } from '../../../src/infrastructure/navigator/local-exact-snapshot-index.js';

const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const otherKey = (index: number) => index.toString(16).padStart(64, '0');
const directory = [
  { id: 0, firstOrdinal: 0n, recordCount: 2, byteStart: 0n, physicalEndExclusive: 17n },
  { id: 1, firstOrdinal: 2n, recordCount: 1, byteStart: 17n, physicalEndExclusive: 9007199254740993123n },
] as const;

async function withLocalCache(run: (paths: { parent: string; root: string; path: string }) => Promise<void>): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), 'local-exact-index-'));
  const root = join(parent, 'storage');
  const path = join(root, 'exact-snapshot-index-v1.sqlite');
  try { await run({ parent, root, path }); }
  finally {
    for (const file of [path, `${path}-journal`, join(parent, 'foreign.sqlite')]) {
      await unlink(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(parent);
  }
}

describe('local exact snapshot index', () => {
  it('does not create storage on a miss and reopens positions with a new owner', async () => {
    await withLocalCache(async ({ root, path }) => {
      const first = await createLocalExactSnapshotIndex(root);
      expect(first!.load(key)).toBeUndefined();
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
      first!.save(key, directory);
      const second = await createLocalExactSnapshotIndex(root);
      expect(second!.load(key)).toEqual(directory);
    });
  });

  it('leaves an existing rollback journal and database unchanged', async () => {
    await withLocalCache(async ({ root, path }) => {
      const cache = (await createLocalExactSnapshotIndex(root))!;
      cache.save(key, directory);
      const before = await readFile(path);
      const journal = Buffer.from('unowned journal');
      await writeFile(`${path}-journal`, journal);
      expect(() => cache.load(key)).toThrow(/sidecars/);
      expect(() => cache.save(key, [])).toThrow(/sidecars/);
      expect(await readFile(path)).toEqual(before);
      expect(await readFile(`${path}-journal`)).toEqual(journal);
    });
  });

  it('does not open or alter a hard-linked database', async () => {
    await withLocalCache(async ({ parent, root, path }) => {
      const foreign = join(parent, 'foreign.sqlite');
      const original = Buffer.from('outside cache ownership');
      await mkdir(root);
      await writeFile(foreign, original);
      await link(foreign, path);
      const cache = (await createLocalExactSnapshotIndex(root))!;
      expect(() => cache.load(key)).toThrow(/unsafe/i);
      expect(() => cache.save(key, directory)).toThrow(/unsafe/i);
      expect(await readFile(foreign)).toEqual(original);
    });
  });

  it.each(['zero-byte file', 'empty SQLite', 'unrelated schema'] as const)('does not adopt a pre-existing %s', async (kind) => {
    await withLocalCache(async ({ root, path }) => {
      await mkdir(root);
      if (kind === 'zero-byte file') await writeFile(path, '');
      else {
        using foreign = new DatabaseSync(path);
        foreign.exec(kind === 'empty SQLite' ? 'PRAGMA user_version = 7' : 'CREATE TABLE foreign_owner (value TEXT)');
      }
      const original = await readFile(path);
      const cache = (await createLocalExactSnapshotIndex(root))!;
      expect(() => cache.load(key)).toThrow();
      expect(() => cache.save(key, directory)).toThrow();
      expect(await readFile(path)).toEqual(original);
    });
  });
});

describe('ExactSnapshotIndexCache', () => {
  it('round-trips bounded segment metadata with bigint values across SQLite reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'exact-index-cache-'));
    const path = join(root, 'index.sqlite');
    try {
      const writer = new DatabaseSync(path);
      try {
        const cache = new ExactSnapshotIndexCache(writer);
        cache.save(key, directory);
        cache.save(otherKey(1), []);
      } finally { writer.close(); }
      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        const cache = new ExactSnapshotIndexCache(reader);
        expect(cache.load(key)).toEqual(directory);
        expect(cache.load(otherKey(1))).toEqual([]);
        expect(cache.load(otherKey(2))).toBeUndefined();
        expect(() => cache.save(otherKey(3), [])).toThrow(/readonly/i);
      } finally { reader.close(); }
    } finally {
      await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      await rmdir(root);
    }
  });

  it('reopens an initialized cache while another connection holds a reserved write lock', async () => {
    const root = await mkdtemp(join(tmpdir(), 'exact-index-contention-'));
    const path = join(root, 'index.sqlite');
    try {
      using writer = new DatabaseSync(path);
      new ExactSnapshotIndexCache(writer).save(key, directory);
      writer.exec('BEGIN IMMEDIATE');
      try {
        using reader = new DatabaseSync(path);
        const reopened = new ExactSnapshotIndexCache(reader);
        expect(reopened.load(key)).toEqual(directory);
        expect(() => reopened.save(otherKey(1), [])).toThrow(/locked|busy/i);
        expect(reader.isTransaction).toBe(false);
      } finally { writer.exec('ROLLBACK'); }
    } finally {
      await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      await rmdir(root);
    }
  });

  it('rejects invalid keys and oversized or discontinuous directories before writing', () => {
    using db = new DatabaseSync(':memory:');
    const cache = new ExactSnapshotIndexCache(db);
    expect(() => cache.load(`${key}\n`)).toThrow(/key/);
    expect(() => cache.save(key.toUpperCase(), [])).toThrow(/key/);
    expect(() => cache.save(key, new Array(4097))).toThrow(/directory/);
    expect(() => cache.save(key, [directory[0], { ...directory[1], firstOrdinal: 3n }])).toThrow(/segment/);
    expect(cache.load(key)).toBeUndefined();
  });

  it('rejects checksum corruption and structurally invalid payloads', () => {
    using db = new DatabaseSync(':memory:');
    const cache = new ExactSnapshotIndexCache(db);
    cache.save(key, directory);
    const payload = Buffer.from('[["0",1,"0","01"]]');
    db.prepare('UPDATE exact_snapshot_index_v1 SET payload = ?').run(payload);
    expect(() => cache.load(key)).toThrow(/corrupt/i);
    db.prepare('UPDATE exact_snapshot_index_v1 SET checksum = ?')
      .run(createHash('sha256').update(key).update(payload).digest('hex'));
    expect(() => cache.load(key)).toThrow(/coordinate/);
  });

  it('rejects lookalike schemas without altering unrelated data', () => {
    using db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE exact_snapshot_index_v1 (payload TEXT); INSERT INTO exact_snapshot_index_v1 VALUES (\'kept\')');
    expect(() => new ExactSnapshotIndexCache(db)).toThrow(/schema/);
    expect(db.prepare('SELECT payload FROM exact_snapshot_index_v1').get()?.payload).toBe('kept');
  });

  it('upserts by key, refreshes write recency, and evicts the oldest key at capacity', () => {
    using db = new DatabaseSync(':memory:');
    const cache = new ExactSnapshotIndexCache(db);
    for (let index = 0; index < 32; index += 1) cache.save(otherKey(index), directory);
    cache.save(otherKey(0), []);
    expect(cache.load(otherKey(0))).toEqual([]);
    expect(cache.load(otherKey(1))).toEqual(directory);
    cache.save(otherKey(32), directory);
    expect(cache.load(otherKey(0))).toEqual([]);
    expect(cache.load(otherKey(1))).toBeUndefined();
    expect(cache.load(otherKey(32))).toEqual(directory);
    expect(db.prepare('SELECT count(*) AS count FROM exact_snapshot_index_v1').get()?.count).toBe(32);
  });

  it('rolls back the publication if eviction fails inside the transaction', () => {
    using db = new DatabaseSync(':memory:');
    const cache = new ExactSnapshotIndexCache(db);
    cache.save(key, directory);
    for (let index = 0; index < 31; index += 1) cache.save(otherKey(index), []);
    db.exec(`CREATE TEMP TRIGGER fail_eviction BEFORE DELETE ON main.exact_snapshot_index_v1
      BEGIN SELECT RAISE(ABORT, 'synthetic eviction failure'); END;`);
    expect(() => cache.save(otherKey(31), directory)).toThrow(/synthetic eviction failure/);
    expect(cache.load(key)).toEqual(directory);
    expect(cache.load(otherKey(31))).toBeUndefined();
    expect(db.isTransaction).toBe(false);
  });
});
