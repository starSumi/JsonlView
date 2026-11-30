import { execFile as execFileCallback } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, open, readFile, realpath, rename, rm, symlink, unlink, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, toNamespacedPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hasSidecars } from '@infrastructure/session-catalog/codex-metadata';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

interface Lease {
  path(): string;
  close(): void;
}
interface Addon {
  capabilities(): number;
  metadataPathLeaseCapability(): number;
  MetadataPathLease: new (path: string) => Lease;
}

const execFile = promisify(execFileCallback);
const capacityFixture = fileURLToPath(new URL('../../fixtures/metadata-path-lease-capacity.mjs', import.meta.url));

// Qualification requires the actual isolated candidate addon. A missing or old
// addon fails Windows qualification instead of silently testing a stub/fallback.
describe.skipIf(process.platform !== 'win32')('Windows metadata path lease, real filesystem', () => {
  let addon: Addon;
  let binary: string;
  let fixture: string;
  let database: string;
  const leases: Lease[] = [];
  const acquire = (path = database): Lease => {
    const lease = new addon.MetadataPathLease(path);
    leases.push(lease);
    return lease;
  };

  beforeAll(() => {
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: Direct candidate qualification is deliberately outside cached Turbo tasks.
    binary = resolve(process.env.JSONLVIEW_METADATA_PATH_LEASE_BINARY ?? 'native/jsonl-core/jsonl_core.win32-x64-msvc.node');
    addon = createRequire(import.meta.url)(binary) as Addon;
    expect(addon.metadataPathLeaseCapability()).toBe(8);
    expect(addon.capabilities() & 8).toBe(8);
  });
  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'jsonlview-metadata-lease-'));
    await mkdir(join(fixture, 'real', 'parent'), { recursive: true });
    database = join(fixture, 'real', 'parent', 'state_5.sqlite');
    await writeFile(database, 'synthetic metadata');
  });
  afterEach(async () => {
    for (const lease of leases.splice(0)) lease.close();
    await rm(fixture, { recursive: true, force: true });
  });

  it('returns the canonical physical file and permits compatible reads', async () => {
    const lease = acquire();
    expect(await realpath(lease.path())).toBe(await realpath(database));
    const reader = await open(lease.path(), 'r');
    try {
      expect(await reader.readFile('utf8')).toBe('synthetic metadata');
    } finally {
      await reader.close();
    }
  });
  it('blocks leaf writes, deletion, renaming and replacement until close', async () => {
    const lease = acquire();
    const replacement = join(fixture, 'replacement.sqlite');
    await writeFile(replacement, 'replacement');
    await expect(writeFile(database, 'mutation')).rejects.toBeDefined();
    await expect(unlink(database)).rejects.toBeDefined();
    await expect(rename(database, database + '.renamed')).rejects.toBeDefined();
    await expect(rename(replacement, database)).rejects.toBeDefined();
    expect(await readFile(database, 'utf8')).toBe('synthetic metadata');
    lease.close();
    await writeFile(database, 'released');
    expect(await readFile(database, 'utf8')).toBe('released');
  });
  it('allows SQLite reads but prevents SQLite writes under a metadata lease', async () => {
    await unlink(database);
    const journal = database + '-journal';
    const baseline = new DatabaseSync(database);
    try {
      baseline.exec('PRAGMA journal_mode=DELETE; CREATE TABLE fixture (value INTEGER); INSERT INTO fixture VALUES (1);');
      baseline.exec('BEGIN IMMEDIATE; UPDATE fixture SET value = 2;');
      expect((await readFile(journal)).byteLength).toBeGreaterThan(0);
      baseline.exec('ROLLBACK;');
    } finally {
      baseline.close();
    }

    const lease = acquire();
    const reader = new DatabaseSync(lease.path(), { readOnly: true });
    try {
      expect(reader.prepare('SELECT value FROM fixture').get()).toEqual({ value: 1 });
      expect(() => {
        const writer = new DatabaseSync(lease.path(), { timeout: 50 });
        try {
          writer.exec('BEGIN IMMEDIATE; UPDATE fixture SET value = 3; COMMIT;');
        } finally {
          writer.close();
        }
      }).toThrow();
      expect(reader.prepare('SELECT value FROM fixture').get()).toEqual({ value: 1 });
      await expect(readFile(journal)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      reader.close();
    }
  });
  it.each(['-journal', '-wal', '-shm'])('detects a %s sibling created through the original path while holding the lease', async (suffix) => {
    const lease = acquire();
    const sidecar = database + suffix;
    expect(await hasSidecars(lease.path())).toBe(false);
    await writeFile(sidecar, 'synthetic sidecar', { flag: 'wx' });
    expect(await hasSidecars(lease.path())).toBe(true);
    expect(await readFile(sidecar, 'utf8')).toBe('synthetic sidecar');
  });
  it('fails closed with an existing writer and succeeds after it closes', async () => {
    const writer = await open(database, 'r+');
    try {
      expect(() => acquire()).toThrow('metadata path lease unavailable');
    } finally {
      await writer.close();
    }
    acquire();
  });
  it('blocks rename of every fixture ancestor, including the parent', async () => {
    acquire();
    for (const ancestor of [join(fixture, 'real', 'parent'), join(fixture, 'real'), fixture]) {
      await expect(rename(ancestor, ancestor + '.renamed')).rejects.toBeDefined();
    }
  });
  it('blocks hardlink writes and preserves the canonical name when another link is deleted', async () => {
    const alias = join(fixture, 'hardlink.sqlite');
    await link(database, alias);
    const lease = acquire();
    await expect(writeFile(alias, 'mutation')).rejects.toBeDefined();
    // Windows permits unlinking a different hardlink name. Its removal does not
    // mutate the pinned name or the file data used by SQLite.
    await unlink(alias);
    expect(await readFile(lease.path(), 'utf8')).toBe('synthetic metadata');
    await expect(unlink(database)).rejects.toBeDefined();
  });
  it('keeps the original canonical name when an ancestor junction is redirected and restored', async () => {
    const alias = join(fixture, 'alias');
    const original = join(fixture, 'real');
    const alternate = join(fixture, 'alternate');
    await mkdir(join(alternate, 'parent'), { recursive: true });
    await writeFile(join(alternate, 'parent', 'state_5.sqlite'), 'other metadata');
    await symlink(original, alias, 'junction');
    const lease = acquire(join(alias, 'parent', 'state_5.sqlite'));
    const pinned = lease.path();
    await unlink(alias);
    await symlink(alternate, alias, 'junction');
    expect(await readFile(join(alias, 'parent', 'state_5.sqlite'), 'utf8')).toBe('other metadata');
    expect(await readFile(pinned, 'utf8')).toBe('synthetic metadata');
    await unlink(alias);
    await symlink(original, alias, 'junction');
    expect(await realpath(join(alias, 'parent', 'state_5.sqlite'))).toBe(await realpath(pinned));
  });
  const runCapacity = (mode = 'capacity', selectedBinary = binary) => execFile(process.execPath, [
    capacityFixture, selectedBinary, database, mode,
  ], { windowsHide: true, timeout: 4_000, maxBuffer: 64 * 1024, encoding: 'utf8' });

  it('has a bounded process lease count and releases capacity on explicit close', async () => {
    // Other Vitest threads share this process's native budget. The child must
    // admit all 16 even while this process retains a lease on the same file.
    acquire();
    const { stdout } = await runCapacity();
    expect(JSON.parse(stdout)).toEqual({
      capacity: 16, overflowRejected: true, replacementAdmitted: true,
      replacementOverflowRejected: true, workerHeld: 1, mainWhileWorkerHeld: 15,
      sharedOverflowRejected: true, workerExitCode: 0, capacityAfterWorkerExit: 16,
      recoveryAfterClose: true,
    });
  });
  it('fails qualification if the selected child addon cannot load', async () => {
    await expect(runCapacity('capacity', join(fixture, 'missing.node'))).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('Cannot find module'),
    });
    acquire();
  });
  it.each(['exit-before-ready', 'error-before-ready'])('settles a worker %s without leaving file leases', async (mode) => {
    await expect(runCapacity(mode)).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining(mode === 'exit-before-ready'
        ? 'capacity worker exited before ready (7)' : 'capacity worker failed before ready: synthetic worker failure'),
    });
    await writeFile(database, 'released after worker failure');
    acquire();
  });
  it('bounds a stalled worker and releases its file leases when the child exits', async () => {
    await expect(runCapacity('stall-before-ready')).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('metadata lease capacity fixture exceeded its 3000 ms deadline'),
    });
    await writeFile(database, 'released after child deadline');
    acquire();
  });
  it('rejects an ancestor chain exceeding the handle bound', async () => {
    let directory = toNamespacedPath(fixture);
    for (let i = 0; i < 128; i += 1) {
      directory = join(directory, 'd');
      await mkdir(directory);
    }
    const deepDatabase = join(directory, 'state_5.sqlite');
    await writeFile(deepDatabase, 'synthetic metadata');
    expect(() => acquire(deepDatabase)).toThrow('metadata path lease unavailable');
    await writeFile(deepDatabase, 'not pinned after rejection');
    acquire();
  });
  it('closes idempotently and prevents use of a released path', () => {
    const lease = acquire();
    lease.close();
    lease.close();
    expect(() => lease.path()).toThrow('metadata path lease unavailable');
  });
  it('sanitizes missing, oversized and directory failures without leaking paths', () => {
    for (const path of [join(fixture, 'missing'), 'x'.repeat(32_768), fixture]) {
      try {
        acquire(path);
        throw new Error('expected unavailable');
      } catch (error) {
        expect((error as Error).message).toBe('metadata path lease unavailable');
      }
    }
    // Failed acquisitions must return their capacity permits and opened handles.
    acquire();
  });
});
