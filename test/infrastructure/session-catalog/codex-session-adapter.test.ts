import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createCodexSessionAdapter } from '@infrastructure/session-catalog/codex-session-adapter';
import { hasSidecars, openCodexMetadata } from '@infrastructure/session-catalog/codex-metadata';
import { revalidateContainedSessionFile } from '@infrastructure/session-catalog/contained-file';
import { createMetadataPathLeaseFactory } from '../../../packages/mcp-server/src/session-catalog/infrastructure/metadata-path-lease';
import type { AuthorizedSource, ExecutionContext } from '@application/session-catalog/ports';
const hooks = vi.hoisted(() => ({ beforeOpen: undefined as ((path: unknown) => void) | undefined }));
vi.mock('node:sqlite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:sqlite')>();
  return { ...actual, DatabaseSync: class extends actual.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof actual.DatabaseSync>) {
      const hook = hooks.beforeOpen; hooks.beforeOpen = undefined; hook?.(args[0]); super(...args);
    }
  } };
});
const roots: string[] = [];
// biome-ignore lint/suspicious/noUndeclaredEnvVars: Native integration tests may pin a freshly built external addon.
const leaseAddon = process.env.JSONLVIEW_METADATA_PATH_LEASE_BINARY ?? join(process.cwd(), 'native/jsonl-core/jsonl_core.win32-x64-msvc.node');
const acquireMetadataLease = createMetadataPathLeaseFactory(leaseAddon);
afterEach(async () => { hooks.beforeOpen = undefined; await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const ctx = (): ExecutionContext => ({ deadlineMonoMs: performance.now() + 10_000, nowMonoMs: () => performance.now(), signal: new AbortController().signal, requestId: 'synthetic-fixture' });
const scope: AuthorizedSource = { providerId: 'codex', sourceId: 'synthetic-source', scopeRevision: 'r1', contentLevel: 'content', principalKey: 'p1', resolverKey: 'synthetic-resolver' };
async function fixture(millis = false) {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-synthetic-session-')); roots.push(root);
  const metadataPath = join(root, 'state_5.sqlite');
  const db = new DatabaseSync(metadataPath);
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, updated_at INTEGER, archived INTEGER' + (millis ? ', updated_at_ms INTEGER' : '') + ')');
  db.close();
  const registration = { sourceId: scope.sourceId, resolverKey: scope.resolverKey, rootPath: root, metadataPath };
  return { root, metadataPath, registration, adapter: createCodexSessionAdapter([registration], { acquireMetadataLease }) };
}
function insert(path: string, id: string, rollout: string, updated: number | null, archived = 0, title = 'provider-title') {
  const db = new DatabaseSync(path); try { db.prepare('INSERT INTO threads(id,rollout_path,title,updated_at,archived) VALUES(?,?,?,?,?)').run(id, rollout, title, updated, archived); } finally { db.close(); }
}
async function rollout(root: string, nativeId: string) {
  const path = join(root, nativeId + '.jsonl');
  const rows = [{ type: 'session_meta', payload: { id: nativeId } }, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } }, { type: 'event_msg', payload: { type: 'user_message', message: 'synthetic public user' } }, { type: 'event_msg', payload: { type: 'agent_message', message: 'synthetic public assistant' } }, { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } }];
  await writeFile(path, rows.map((row) => JSON.stringify(row)).join('\r\n') + '\r\n'); return path;
}
async function manifest(root: string): Promise<Record<string, string>> {
  const rows: Record<string, string> = {};
  for (const name of (await readdir(root)).sort()) rows[name] = createHash('sha256').update(await readFile(join(root, name))).digest('hex');
  return rows;
}
describe.skipIf(process.platform !== 'win32')('qualified Windows Codex state_5 read-only adapter', () => {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: This integration case requires a freshly built native addon.
  it.skipIf(!process.env.JSONLVIEW_METADATA_PATH_LEASE_BINARY)('opens and reads metadata through the lease volume path', async () => {
    const f = await fixture(); insert(f.metadataPath, 'volume-path', 'missing.jsonl', 1);
    let leasePath = ''; let databasePath: unknown;
    const acquireAndCapture = (path: string) => {
      const lease = acquireMetadataLease(path); leasePath = lease.path; return lease;
    };
    hooks.beforeOpen = (path) => { databasePath = path; };
    const opened = await openCodexMetadata(f.registration, acquireAndCapture);
    try {
      expect(leasePath.toLowerCase()).toMatch(/^\\\\\?\\volume\{/);
      expect(opened.pinned.path).toBe(leasePath);
      expect(databasePath).toBe(leasePath);
      const canonicalPath = await realpath(f.metadataPath);
      expect(opened.pinned.canonicalPath).toBe(canonicalPath);
      expect(await realpath(leasePath)).toBe(canonicalPath);
      expect(await revalidateContainedSessionFile(opened.pinned)).toBe(true);
      expect(opened.db.prepare('PRAGMA database_list').get()).toMatchObject({ name: 'main', file: leasePath });
      expect(opened.db.prepare('SELECT id FROM threads').get()).toEqual({ id: 'volume-path' });
      const sidecarPath = leasePath + '-journal';
      await writeFile(sidecarPath, 'synthetic GUID sibling sidecar', { flag: 'wx' });
      try { expect(await hasSidecars(leasePath)).toBe(true); }
      finally { await unlink(sidecarPath); }
      expect(await hasSidecars(leasePath)).toBe(false);
    } finally { await opened.close(); await f.adapter.close(); }
  });

  it('continues after a full scan page of unsafe IDs and nonmatching titles', async () => {
    const f = await fixture(); const db = new DatabaseSync(f.metadataPath);
    try {
      db.exec('BEGIN'); const statement = db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)');
      for (let index = 0; index < 10_000; index++) statement.run('/unsafe-' + String(index).padStart(5, '0'), 'missing.jsonl', 'nonmatch', 2, 0);
      statement.run('z-valid', 'missing.jsonl', 'needle', 1, 0); db.exec('COMMIT');
    } finally { db.close(); }
    const first = await f.adapter.catalog.list({ scope, limit: 5, archiveScope: 'all', searchTerm: 'needle' }, ctx());
    expect(first.items).toHaveLength(0); expect(first.truncatedBy).toBe('scan-budget'); expect(first.nextPosition).not.toBeNull();
    const next = await f.adapter.catalog.list({ scope, limit: 5, archiveScope: 'all', searchTerm: 'needle',
      ...(first.nextPosition ? { nextPosition: first.nextPosition } : {}) }, ctx());
    expect(next.items.map((item) => item.nativeId)).toEqual(['z-valid']); expect(next.nextPosition).toBeNull();
    await f.adapter.close();
  });
  it('supports qualified schema, stable null/key ordering, active/archive/title filters and missing content', async () => {
    const f = await fixture();
    insert(f.metadataPath, 'b', 'missing-b.jsonl', 3, 0, 'Provider Beta');
    insert(f.metadataPath, 'a', 'missing-a.jsonl', 3, 0, 'Provider Alpha');
    insert(f.metadataPath, 'archive', 'missing-archive.jsonl', 4, 1, 'Archived title');
    insert(f.metadataPath, 'nulltime', 'missing-null.jsonl', null);
    const before = await manifest(f.root);
    const first = await f.adapter.catalog.list({ scope, limit: 1, archiveScope: 'active' }, ctx());
    expect(first.items.map((item) => item.nativeId)).toEqual(['a']); expect(first.nextPosition).toEqual({ nativeId: 'a', updatedAtMs: 3000 });
    const second = await f.adapter.catalog.list({ scope, limit: 5, archiveScope: 'active', ...(first.nextPosition ? { nextPosition: first.nextPosition } : {}) }, ctx());
    expect(second.items.map((item) => item.nativeId)).toEqual(['b', 'nulltime']); expect(second.items.every((item) => item.availability === 'metadata-only')).toBe(true);
    const archived = await f.adapter.catalog.list({ scope, limit: 5, archiveScope: 'archived', searchTerm: 'TITLE' }, ctx());
    expect(archived.items.map((item) => item.nativeId)).toEqual(['archive']);
    expect(await f.adapter.catalog.revalidate(first.snapshot, ctx())).toBe(true);
    expect(await manifest(f.root)).toEqual(before); await f.adapter.close();
  });
  it('does not claim filesystem mtime as metadata activity and supports millisecond schema', async () => {
    const f = await fixture(true); insert(f.metadataPath, 'u', 'missing.jsonl', null);
    const db = new DatabaseSync(f.metadataPath); db.prepare('UPDATE threads SET updated_at_ms = ? WHERE id = ?').run(1234, 'u'); db.close();
    const page = await f.adapter.catalog.list({ scope, limit: 5, archiveScope: 'all' }, ctx());
    expect(page.items[0]?.updatedAtMs).toBe(1234); await f.adapter.close();
  });
  it('binds source and public header ID, holds a read-only handle and closes on release', async () => {
    const f = await fixture(); const path = await rollout(f.root, 'uuid-u'); insert(f.metadataPath, 'uuid-u', path, 1);
    const before = await manifest(f.root);
    const opened = await f.adapter.resolver.resolve(scope, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'uuid-u' }, ctx());
    const page = await f.adapter.reader.readTurns(opened, { turnLimit: 1, maxOutputCharsPerItem: 64, includeToolOutput: false }, ctx());
    expect(page.turns[0]?.state).toBe('complete'); expect(await f.adapter.resolver.revalidate(opened, ctx())).toBe(true);
    await f.adapter.resolver.release(opened); expect(await f.adapter.resolver.revalidate(opened, ctx())).toBe(false);
    await expect(f.adapter.resolver.resolve({ ...scope, resolverKey: 'wrong' }, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'uuid-u' }, ctx())).rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    expect(await manifest(f.root)).toEqual(before); await f.adapter.close();
  });
  it('rejects cross-root paths, symlink escape and swapped session identity', async () => {
    const f = await fixture(); const other = await fixture(); const external = await rollout(other.root, 'outside');
    insert(f.metadataPath, 'outside', external, 0);
    await expect(f.adapter.resolver.resolve(scope, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'outside' }, ctx())).rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    const wrong = await rollout(f.root, 'wrong-header'); insert(f.metadataPath, 'claimed', wrong, 0);
    await expect(f.adapter.resolver.resolve(scope, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'claimed' }, ctx())).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    // Directory junction is available without Windows symlink privilege.
    const junction = join(f.root, 'escape');
    await symlink(other.root, junction, process.platform === 'win32' ? 'junction' : 'dir');
    insert(f.metadataPath, 'escaped', join(junction, 'outside.jsonl'), 0);
    await expect(f.adapter.resolver.resolve(scope, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'escaped' }, ctx())).rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    await f.adapter.close(); await other.adapter.close();
  });
  it('invalidates observations on append, replacement and metadata changes', async () => {
    const f = await fixture(); const path = await rollout(f.root, 'uuid-u'); insert(f.metadataPath, 'uuid-u', path, 0);
    const page = await f.adapter.catalog.list({ scope, limit: 1, archiveScope: 'active' }, ctx());
    const opened = await f.adapter.resolver.resolve(scope, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'uuid-u' }, ctx());
    await rename(path, path + '.old'); await writeFile(path, '{}');
    expect(await f.adapter.resolver.revalidate(opened, ctx())).toBe(false); await f.adapter.resolver.release(opened);
    insert(f.metadataPath, 'new', 'missing.jsonl', 0); expect(await f.adapter.catalog.revalidate(page.snapshot, ctx())).toBe(false); await f.adapter.close();
  });
  it('refuses unknown schema and archive without creating or modifying provider files', async () => {
    const f = await fixture(); const db = new DatabaseSync(f.metadataPath); db.exec('PRAGMA user_version=99'); db.close();
    const before = await manifest(f.root); await expect(openCodexMetadata(f.registration, acquireMetadataLease)).rejects.toMatchObject({ code: 'UNSUPPORTED_PROVIDER' }); expect(await manifest(f.root)).toEqual(before);
    const valid = await fixture(); insert(valid.metadataPath, 'archive', 'thread.jsonl.zst', 0, 1);
    await expect(valid.adapter.resolver.resolve(scope, { providerId: 'codex', sourceId: scope.sourceId, nativeId: 'archive' }, ctx())).rejects.toMatchObject({ code: 'UNSUPPORTED_PROVIDER' });
    await f.adapter.close(); await valid.adapter.close();
  });
  it.each([false, true])('rejects WAL safely with active writer=%s and exact provider hash manifest', async (retainWriter) => {
    const f = await fixture(); const writer = new DatabaseSync(f.metadataPath); writer.exec('PRAGMA journal_mode=WAL; INSERT INTO threads VALUES(\'wal\',\'missing.jsonl\',\'synthetic\',1,0)');
    if (!retainWriter) writer.close();
    const before = await manifest(f.root);
    await expect(openCodexMetadata(f.registration, acquireMetadataLease)).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    expect(await manifest(f.root)).toEqual(before); if (retainWriter) writer.close(); await f.adapter.close();
  });
  it('blocks a rollback-to-WAL writer before first SQLite access without provider writes', async () => {
    const f = await fixture(); let afterProviderTransition: Record<string, string> | undefined;
    // Hash synchronously inside the constructor seam, after intentional provider writes.
    const fs = await import('node:fs');
    hooks.beforeOpen = () => {
      // SQLite may retry an OPEN_READWRITE failure as a read-only connection.
      // Such a connection cannot switch journal mode or write provider bytes.
      const writer = new DatabaseSync(f.metadataPath);
      try { expect(() => writer.exec('PRAGMA journal_mode=WAL')).toThrow(); }
      finally { writer.close(); }
      afterProviderTransition = Object.fromEntries(fs.readdirSync(f.root).sort().map((name) => [name, createHash('sha256').update(fs.readFileSync(join(f.root, name))).digest('hex')]));
    };
    const opened = await openCodexMetadata(f.registration, acquireMetadataLease); await opened.close();
    expect(afterProviderTransition).toBeDefined(); expect(await manifest(f.root)).toEqual(afterProviderTransition); await f.adapter.close();
  });
  it('closes the entire lease after a rejected query and blocks leaf replacement at the SQLite constructor seam', async () => {
    const f = await fixture(); const fs = await import('node:fs');
    hooks.beforeOpen = () => { expect(() => fs.renameSync(f.metadataPath, f.metadataPath + '.moved')).toThrow(); };
    const opened = await openCodexMetadata(f.registration, acquireMetadataLease); await opened.close(); await opened.close();
    await rename(f.metadataPath, f.metadataPath + '.moved'); await rename(f.metadataPath + '.moved', f.metadataPath);
    const bad = new DatabaseSync(f.metadataPath); bad.exec('PRAGMA user_version=99'); bad.close();
    await expect(openCodexMetadata(f.registration, acquireMetadataLease)).rejects.toMatchObject({ code: 'UNSUPPORTED_PROVIDER' });
    await rename(f.metadataPath, f.metadataPath + '.moved'); await f.adapter.close();
  });
});

it('fails closed without a qualified native lease before reopening a provider database', async () => {
  const f = await fixture(); const before = await manifest(f.root);
  await expect(openCodexMetadata(f.registration)).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
  expect(await manifest(f.root)).toEqual(before); await f.adapter.close();
});
