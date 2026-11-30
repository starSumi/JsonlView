import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionReferenceIdentity, CollectionsMutationCommand } from '../../src/application';
import { CollectionsStore } from '../../src/infrastructure/navigator/collections-store';
import { COLLECTIONS_SCHEMA_V2 } from '../../src/infrastructure/navigator/collections-schema';
import { CollectionsMutationRecovery, COLLECTIONS_PENDING_PREFIX } from '../../src/experimental/session-navigator/collections-recovery';
import { isStudioSessionsReply } from '../../src/shared/contracts/studio-sessions';

import { CollectionsMetadataService, type CollectionsHost } from '../../src/experimental/session-navigator/collections-metadata-service';

let root: string;
let path: string;
let store: CollectionsStore;
const source: CollectionReferenceIdentity = { providerId: 'codex', sourceId: 'source-a', nativeId: 'session-a', referenceKind: 'session' };
const target: CollectionReferenceIdentity = { ...source, sourceId: 'source-b' };
const revision = () => store.listCollections().metadataRevision;
function mutate(mutation: Omit<CollectionsMutationCommand, 'requestId' | 'expectedRevision'>) {
  return store.applyMutation({ ...mutation, requestId: randomUUID(), expectedRevision: revision() } as CollectionsMutationCommand);
}
function seed() { const collection = store.createCollection('Work', revision()); return store.addEntry(collection.collectionId, source, revision()); }
function journal(values = new Map<string, unknown>()) {
  return { values, keys: () => [...values.keys()], get: (key: string) => values.get(key),
    update: vi.fn(async (key: string, value: unknown) => { if (value === undefined) values.delete(key); else values.set(key, structuredClone(value)); }) };
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jsonlview-collection-attrs-')); path = join(root, 'collections', 'metadata.sqlite');
  store = await CollectionsStore.open(path); vi.clearAllMocks();
});
afterEach(async () => { vi.restoreAllMocks(); store.close(); await rm(root, { recursive: true, force: true }); });

describe('independent Collections entry metadata', () => {
  it('shares alias and local intent across links, retains them after every unlink, and clears them without source changes', async () => {
    const entry = seed(); const second = store.createCollection('Other', revision());
    mutate({ action: 'setAlias', payload: { entryId: entry.entryId, displayAlias: 'My alias' } });
    mutate({ action: 'setLocalArchive', payload: { entryId: entry.entryId, archivedAtMs: 123 } });
    store.addEntry(second.collectionId, source, revision());
    for (const collectionId of [entry.collectionId, second.collectionId]) expect(store.listEntries(collectionId).items).toMatchObject([{ displayAlias: 'My alias', localArchivedAtMs: 123 }]);
    store.removeEntry(entry.collectionId, entry.entryId, revision()); store.removeEntry(second.collectionId, entry.entryId, revision());
    store.close(); store = await CollectionsStore.open(path);
    expect(store.addEntry(entry.collectionId, source, revision()).entryId).toBe(entry.entryId);
    expect(store.listEntries(entry.collectionId).items[0]).toMatchObject({ displayAlias: 'My alias', localArchivedAtMs: 123 });
    mutate({ action: 'setAlias', payload: { entryId: entry.entryId, displayAlias: null } });
    mutate({ action: 'setLocalArchive', payload: { entryId: entry.entryId, archivedAtMs: null } });
    expect(store.listEntries(entry.collectionId).items[0]).toEqual(entry);
  });

  it('rebinds the durable anchor and every link atomically, preserving aliases and session archive intent', () => {
    const entry = seed(); const second = store.createCollection('Other', revision()); store.addEntry(second.collectionId, source, revision());
    mutate({ action: 'setAlias', payload: { entryId: entry.entryId, displayAlias: 'Alias' } });
    mutate({ action: 'setLocalArchive', payload: { entryId: entry.entryId, archivedAtMs: 123 } });
    const originalRevision = revision();
    const command: CollectionsMutationCommand = { requestId: randomUUID(), expectedRevision: originalRevision, action: 'rebindEntry', payload: { entryId: entry.entryId, identity: target } };
    const receipt = store.applyMutation(command);
    expect(store.applyMutation(command)).toEqual(receipt);
    for (const collectionId of [entry.collectionId, second.collectionId]) expect(store.listEntries(collectionId).items).toMatchObject([{ ...target, entryId: entry.entryId, displayAlias: 'Alias', localArchivedAtMs: 123 }]);
    expect(() => store.applyMutation({ ...command, requestId: randomUUID(), payload: { entryId: entry.entryId, identity: source } })).toThrow('REVISION_CONFLICT');
  });

  it('refuses exact identity collisions instead of merging, and distinguishes equal native IDs under separate sources', () => {
    const entry = seed(); const other = store.addEntry(entry.collectionId, target, revision());
    expect(other.entryId).not.toBe(entry.entryId); const before = store.listEntries(entry.collectionId);
    expect(() => mutate({ action: 'rebindEntry', payload: { entryId: entry.entryId, identity: target } })).toThrow('IDENTITY_CONFLICT');
    expect(store.listEntries(entry.collectionId)).toEqual(before);
  });

  it('supports exact-file refs while preserving the separate legacy session identity domain', () => {
    const entry = seed(); const file = { providerId: 'generic' as const, sourceId: 'file-source', nativeId: '@file', referenceKind: 'file' as const };
    const ref = store.addEntry(entry.collectionId, file, revision());
    expect(ref.referenceKind).toBe('file');
    expect(() => mutate({ action: 'setLocalArchive', payload: { entryId: ref.entryId, archivedAtMs: 1 } })).toThrow('INVALID_ARGUMENT');
    expect(() => store.addEntry(entry.collectionId, { ...file, nativeId: 'path.jsonl' }, revision())).toThrow('INVALID_ARGUMENT');
    expect(store.addEntry(entry.collectionId, { ...source, nativeId: '@source' }, revision()).referenceKind).toBe('session');
    mutate({ action: 'setLocalArchive', payload: { entryId: entry.entryId, archivedAtMs: 1 } });
    expect(() => mutate({ action: 'rebindEntry', payload: { entryId: entry.entryId, identity: { ...file, sourceId: 'another-file' } } })).toThrow('INVALID_ARGUMENT');
  });

  it('rejects known collisions and invalid archive-kind transitions before journal acceptance, allowing the next valid action', async () => {
    const entry = seed(); store.addEntry(entry.collectionId, target, revision()); const state = journal(); const recovery = new CollectionsMutationRecovery(state);
    await expect(recovery.execute(store, { expectedRevision: revision(), action: 'rebindEntry', payload: { entryId: entry.entryId, identity: target } })).rejects.toThrow('IDENTITY_CONFLICT');
    expect(store.listPendingMutations()).toHaveLength(0);
    await recovery.execute(store, { expectedRevision: revision(), action: 'setLocalArchive', payload: { entryId: entry.entryId, archivedAtMs: 123 } });
    const file = { providerId: 'generic' as const, sourceId: 'file-source', nativeId: '@file', referenceKind: 'file' as const };
    await expect(recovery.execute(store, { expectedRevision: revision(), action: 'rebindEntry', payload: { entryId: entry.entryId, identity: file } })).rejects.toThrow('INVALID_ARGUMENT');
    expect(store.listPendingMutations()).toHaveLength(0);
    await recovery.execute(store, { expectedRevision: revision(), action: 'setLocalArchive', payload: { entryId: entry.entryId, archivedAtMs: null } });
    await recovery.execute(store, { expectedRevision: revision(), action: 'rebindEntry', payload: { entryId: entry.entryId, identity: file } });
    expect(store.listEntries(entry.collectionId).items.find((item) => item.entryId === entry.entryId)).toMatchObject(file);
    expect(store.listPendingMutations()).toHaveLength(0); expect(state.update).not.toHaveBeenCalled();
  });

  it.each(['setAlias', 'setLocalArchive', 'rebindEntry'] as const)('recovers %s once after a lost COMMIT response and reopen', async (action) => {
    const entry = seed(); const payload = action === 'setAlias' ? { entryId: entry.entryId, displayAlias: 'Retained' }
      : action === 'setLocalArchive' ? { entryId: entry.entryId, archivedAtMs: 77 } : { entryId: entry.entryId, identity: target };
    const command = { requestId: randomUUID(), expectedRevision: revision(), action, payload } as CollectionsMutationCommand;
    const original = DatabaseSync.prototype.exec; let lose = true;
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
      original.call(this, sql); if (sql === 'COMMIT' && lose) { lose = false; throw new Error('lost reply'); }
    });
    try { expect(() => store.applyMutation(command)).toThrow('METADATA_UNAVAILABLE'); } finally { exec.mockRestore(); }
    store.close(); store = await CollectionsStore.open(path);
    const recovered = store.applyMutation(command); expect(recovered.changed).toBe(true);
    expect(recovered.metadataRevision).toBe(String(Number(command.expectedRevision) + 1));
    expect(store.applyMutation(command)).toEqual(recovered);
  });

  it.each(['@source', '@file'])('replays a legacy session ID %s without changing its receipt or blocking later commands', async (nativeId) => {
    store.close();
    const legacyPath = join(root, 'legacy-session.sqlite');
    const db = new DatabaseSync(legacyPath); db.exec(COLLECTIONS_SCHEMA_V2);
    const collectionId = randomUUID(); const entryId = randomUUID();
    const identity: CollectionReferenceIdentity = { providerId: 'pi', sourceId: 'owned-source', nativeId, referenceKind: 'session' };
    const command: CollectionsMutationCommand = { requestId: randomUUID(), expectedRevision: '1', action: 'addEntry', payload: { collectionId, identity } };
    const resultJson = JSON.stringify({ ...identity, entryId, collectionId }, null, 2);
    const hash = createHash('sha256').update(JSON.stringify({ action: command.action, expectedRevision: command.expectedRevision,
      payload: { collectionId, identity: { nativeId, providerId: identity.providerId, referenceKind: 'session', sourceId: identity.sourceId } } })).digest('hex');
    db.prepare('INSERT INTO user_collection VALUES (?, ?)').run(collectionId, 'Legacy');
    db.prepare('INSERT INTO collection_entry VALUES (?, ?, ?, ?, ?)').run(entryId, identity.providerId, identity.sourceId, nativeId, 'session');
    db.prepare('INSERT INTO collection_membership VALUES (?, ?)').run(collectionId, entryId);
    db.exec('UPDATE collections_state SET revision = 2');
    db.prepare('INSERT INTO collections_mutation_receipt VALUES (?, ?, ?, 1, 2, 1, ?)').run(command.requestId, hash, command.action, resultJson);
    db.close();
    store = await CollectionsStore.open(legacyPath); store.close(); store = await CollectionsStore.open(legacyPath);
    const state = journal(new Map([[COLLECTIONS_PENDING_PREFIX + command.requestId, { version: 1, command }]]));
    const recovery = new CollectionsMutationRecovery(state);
    await recovery.recover(store);
    expect(state.values.size).toBe(1); expect(store.listPendingMutations()).toHaveLength(0); expect(state.update).not.toHaveBeenCalled();
    expect(store.applyMutation(command).result).toEqual(JSON.parse(resultJson));
    const check = new DatabaseSync(legacyPath, { readOnly: true });
    try { expect(check.prepare('SELECT command_hash, result_json FROM collections_mutation_receipt').get()).toEqual({ command_hash: hash, result_json: resultJson }); } finally { check.close(); }
    await recovery.execute(store, { expectedRevision: '2', action: 'createCollection', payload: { displayName: 'Still usable' } });
    expect(store.listCollections().items).toHaveLength(2);
  });

  it('preserves old v2 receipt hashes and JSON verbatim and replays the original pending journal after migration and second reopen', async () => {
    store.close(); const legacyPath = join(root, 'legacy.sqlite'); const db = new DatabaseSync(legacyPath); db.exec(COLLECTIONS_SCHEMA_V2);
    const collectionId = randomUUID(); const resultJson = JSON.stringify({ collectionId, displayName: 'Legacy', entryCount: 0 }, null, 2);
    const command: CollectionsMutationCommand = { requestId: randomUUID(), expectedRevision: '0', action: 'createCollection', payload: { displayName: 'Legacy' } };
    const hash = createHash('sha256').update(JSON.stringify({ action: command.action, expectedRevision: command.expectedRevision, payload: command.payload })).digest('hex');
    db.prepare('INSERT INTO user_collection VALUES (?, ?)').run(collectionId, 'Legacy'); db.exec('UPDATE collections_state SET revision = 1');
    db.prepare('INSERT INTO collections_mutation_receipt VALUES (?, ?, ?, 0, 1, 1, ?)').run(command.requestId, hash, command.action, resultJson); db.close();
    store = await CollectionsStore.open(legacyPath); store.close(); store = await CollectionsStore.open(legacyPath);
    const state = journal(new Map([[COLLECTIONS_PENDING_PREFIX + command.requestId, { version: 1, command }]]));
    await new CollectionsMutationRecovery(state).recover(store); expect(state.values.size).toBe(1); expect(store.listCollections().items).toHaveLength(1);
    expect(store.listPendingMutations()).toHaveLength(0); expect(state.update).not.toHaveBeenCalled();
    const check = new DatabaseSync(legacyPath, { readOnly: true });
    try { expect(check.prepare('SELECT command_hash, result_json FROM collections_mutation_receipt').get()).toEqual({ command_hash: hash, result_json: resultJson }); } finally { check.close(); }
    const [backupName] = (await readdir(root)).filter((name) => name.startsWith('legacy.sqlite.pre-v4.') && name.endsWith('.bak'));
    expect(backupName).toBeDefined(); expect((await readFile(join(root, backupName!))).byteLength).toBeGreaterThan(0);
    const copy = new DatabaseSync(join(root, backupName!), { readOnly: true });
    try { expect(copy.prepare('SELECT schema_version, revision FROM collections_state').get()).toEqual({ schema_version: 2, revision: 1 }); } finally { copy.close(); }
  });

  it('rolls back an interrupted v2 migration after DDL and retains its verified backup and reopenable old schema', async () => {
    store.close(); const legacyPath = join(root, 'interrupted.sqlite'); const db = new DatabaseSync(legacyPath); db.exec(COLLECTIONS_SCHEMA_V2);
    const collectionId = randomUUID(); const entryId = randomUUID();
    db.prepare('INSERT INTO user_collection VALUES (?, ?)').run(collectionId, 'Legacy');
    db.prepare('INSERT INTO collection_entry VALUES (?, ?, ?, ?, ?)').run(entryId, source.providerId, source.sourceId, source.nativeId, source.referenceKind);
    db.prepare('INSERT INTO collection_membership VALUES (?, ?)').run(collectionId, entryId); db.close();
    const before = await readFile(legacyPath); const original = DatabaseSync.prototype.exec;
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
      original.call(this, sql); if (sql.includes('CREATE TEMP TABLE retained_membership')) throw new Error('migration interrupted');
    });
    try { await expect(CollectionsStore.open(legacyPath)).rejects.toThrow('METADATA_UNAVAILABLE'); } finally { exec.mockRestore(); }
    expect(await readFile(legacyPath)).toEqual(before);
    const retained = new DatabaseSync(legacyPath, { readOnly: true });
    try { expect(retained.prepare('SELECT schema_version FROM collections_state').get()?.schema_version).toBe(2); expect(retained.prepare('SELECT * FROM collection_membership').all()).toHaveLength(1); } finally { retained.close(); }
    expect((await readdir(root)).some((name) => name.startsWith('interrupted.sqlite.pre-v4.'))).toBe(true);
    store = await CollectionsStore.open(legacyPath); store.close(); store = await CollectionsStore.open(legacyPath);
    expect(store.listEntries(collectionId).items).toMatchObject([{ ...source, entryId }]);
  });
});

describe('SPA Collections metadata service', () => {
  function host() {
    let authorized = true; let originalGeneration = 'g1'; let candidateGeneration = 'g2';
    const open = vi.fn<CollectionsHost['openReference']>(async () => true); const changed = vi.fn();
    const service = new CollectionsMetadataService(root, {
      labelForReference: () => authorized ? 'Synthetic title' : undefined,
      generationForReference: identity => identity.sourceId === source.sourceId ? originalGeneration : candidateGeneration,
      openReference: open, changed,
    }, journal(), async () => store);
    return { service, open, changed, revoke: () => { authorized = false; }, authorize: () => { authorized = true; },
      changeOriginal: () => { originalGeneration = 'g3'; }, changeCandidate: () => { candidateGeneration = 'g4'; } };
  }

  it('returns the exact header and later entry page without enumerating global collection pages', async () => {
    const collection = store.createCollection('Exact current header', revision());
    for (let index = 0; index < 205; index++) store.addEntry(collection.collectionId, { ...source, nativeId: 'session-' + index }, revision());
    const first = store.listEntries(collection.collectionId);
    const cursor = first.nextCursor!;
    const later = store.listEntries(collection.collectionId, { cursor });
    const entry = later.items[2]!;
    const h = host();
    const enumerate = vi.spyOn(store, 'listCollections').mockImplementation(() => { throw new Error('must not enumerate global pages'); });
    try {
      const page = await h.service.listForStudio(collection.collectionId, cursor);
      expect(page.collections).toEqual([{ ...collection, entryCount: 205 }]);
      expect(page.entries.map(row => row.entryId)).toEqual(later.items.map(row => row.entryId));
      const presentation = { leftPaneWidth: 388, origin: { route: 'collections', collectionId: collection.collectionId,
        entryId: entry.entryId, metadataRevision: later.metadataRevision, cursors: [null, cursor], anchor: { id: entry.entryId, offset: -6 } } } as const;
      expect(await h.service.openForStudio(collection.collectionId, entry.entryId, () => true, presentation)).toBe(true);
      expect(h.open).toHaveBeenCalledWith(entry, expect.any(Function), presentation, expect.any(Function));
      const authority = h.open.mock.calls[0]![3]!;
      expect(authority()).toBe(true); h.revoke(); expect(authority()).toBe(false);
      expect(enumerate).not.toHaveBeenCalled();
    } finally { enumerate.mockRestore(); }
  });

  it('refuses stale metadata, cursor or selected-entry origin rather than opening a fallback page', async () => {
    const entry = seed(); const h = host();
    const origin = { route: 'collections', collectionId: entry.collectionId, entryId: entry.entryId,
      metadataRevision: revision(), cursors: [null] } as const;
    expect(await h.service.openForStudio(entry.collectionId, entry.entryId, () => true,
      { leftPaneWidth: 388, origin: { ...origin, metadataRevision: 'stale' } })).toBe(false);
    expect(await h.service.openForStudio(entry.collectionId, entry.entryId, () => true,
      { leftPaneWidth: 388, origin: { ...origin, entryId: randomUUID() } })).toBe(false);
    await expect(h.service.openForStudio(entry.collectionId, entry.entryId, () => true,
      { leftPaneWidth: 388, origin: { ...origin, cursors: [null, 'stale-cursor'] } })).rejects.toBeInstanceOf(Error);
    expect(h.open).not.toHaveBeenCalled();
    await expect(h.service.listForStudio(randomUUID())).rejects.toThrow('NOT_FOUND');
  });

  it('redacts revoked identities and aliases while retaining remove/rebind anchors', async () => {
    const entry = seed(); const h = host();
    await h.service.mutateForStudio({ action: 'setAlias', collectionId: entry.collectionId, entryId: entry.entryId, displayAlias: 'My alias', expectedGeneration: 'g1' }, revision(), randomUUID());
    expect((await h.service.listForStudio(entry.collectionId)).entries).toMatchObject([{ available: true, ...source, generation: 'g1' }]);
    h.revoke();
    const page = await h.service.listForStudio(entry.collectionId);
    expect(page.entries).toEqual([{ available: false, collectionId: entry.collectionId, entryId: entry.entryId, referenceKind: 'session' }]);
    for (const identity of [source.providerId, source.sourceId, source.nativeId]) expect(JSON.stringify(page)).not.toContain(identity);
    expect(isStudioSessionsReply({ version: 1, revision: 1, type: 'collections', ...page })).toBe(true);
    expect(await h.service.openForStudio(entry.collectionId, entry.entryId)).toBe(false);
    expect(h.open).not.toHaveBeenCalled(); h.service.dispose();
  });

  it('maps every mutation through durable CAS, direct open, host archive time, and idempotent removal replay', async () => {
    const h = host();
    const apply = (mutation: Parameters<CollectionsMetadataService['mutateForStudio']>[0]) => h.service.mutateForStudio(mutation, revision(), randomUUID());
    await apply({ action: 'createCollection', displayName: 'Work' });
    const collectionId = store.listCollections().items[0]!.collectionId;
    await apply({ action: 'renameCollection', collectionId, displayName: 'Renamed' });
    await apply({ action: 'addEntry', collectionId, identity: source, expectedGeneration: 'g1' });
    const entryId = store.listEntries(collectionId).items[0]!.entryId;
    await apply({ action: 'setAlias', collectionId, entryId, displayAlias: 'Alias', expectedGeneration: 'g1' });
    const beforeArchive = Date.now();
    await apply({ action: 'setLocalArchive', collectionId, entryId, archived: true, expectedGeneration: 'g1' });
    expect(store.getEntry(collectionId, entryId)!.localArchivedAtMs).toBeGreaterThanOrEqual(beforeArchive);
    await apply({ action: 'setLocalArchive', collectionId, entryId, archived: false, expectedGeneration: 'g1' });
    await apply({ action: 'rebindEntry', collectionId, entryId, identity: target, expectedGeneration: 'g2', expectedOriginalGeneration: 'g1' });
    expect(store.getEntry(collectionId, entryId)).toMatchObject({ ...target, displayAlias: 'Alias' });
    expect(await h.service.openForStudio(collectionId, entryId)).toBe(true); expect(h.open).toHaveBeenCalledWith(expect.objectContaining(target), expect.any(Function));
    const removal = { action: 'removeEntry' as const, collectionId, entryId, expectedGeneration: 'g2' }; const expected = revision(); const operationId = randomUUID();
    await h.service.mutateForStudio(removal, expected, operationId);
    await h.service.mutateForStudio(removal, expected, operationId);
    expect(store.listEntries(collectionId).items).toEqual([]);
    await apply({ action: 'deleteCollection', collectionId });
    expect(store.listCollections().items).toEqual([]); expect(store.listPendingMutations()).toEqual([]);
    expect(h.changed).toHaveBeenCalledTimes(10); h.service.dispose();
  });

  it.each(['candidate', 'original', 'revision', 'revoke'] as const)('rejects stale %s before durable acceptance', async cause => {
    const entry = seed(); const h = host(); const expected = revision();
    if (cause === 'candidate') h.changeCandidate();
    if (cause === 'original') h.changeOriginal();
    if (cause === 'revoke') h.revoke();
    if (cause === 'revision') store.createCollection('Concurrent change', revision());
    await expect(h.service.mutateForStudio({ action: 'rebindEntry', collectionId: entry.collectionId, entryId: entry.entryId,
      identity: target, expectedGeneration: 'g2', expectedOriginalGeneration: 'g1' }, expected, randomUUID())).rejects.toThrow(cause === 'revision' ? 'REVISION_CONFLICT' : 'SOURCE_UNAVAILABLE');
    expect(store.getEntry(entry.collectionId, entry.entryId)).toMatchObject(source);
    expect(store.listPendingMutations()).toEqual([]); h.service.dispose();
  });

  it('retains accepted work across revocation and retries it exactly once after authorization returns', async () => {
    const entry = seed(); const h = host();
    const original = store.acceptPendingMutation.bind(store);
    vi.spyOn(store, 'acceptPendingMutation').mockImplementationOnce(command => { original(command); h.revoke(); });
    await expect(h.service.mutateForStudio({ action: 'rebindEntry', collectionId: entry.collectionId, entryId: entry.entryId,
      identity: target, expectedGeneration: 'g2', expectedOriginalGeneration: 'g1' }, revision(), randomUUID())).rejects.toThrow('SOURCE_UNAVAILABLE');
    expect(store.listPendingMutations()).toHaveLength(1);
    h.authorize(); await h.service.retryForStudio(); await h.service.retryForStudio();
    expect(store.getEntry(entry.collectionId, entry.entryId)).toMatchObject(target);
    expect(store.listPendingMutations()).toEqual([]); h.service.dispose();
  });

  it('replays acknowledged mutations after source revocation but rejects conflicting operation reuse', async () => {
    const entry = seed(); const h = host(); const expected = revision(); const operationId = randomUUID();
    const mutation = { action: 'setAlias' as const, collectionId: entry.collectionId, entryId: entry.entryId, displayAlias: 'Alias', expectedGeneration: 'g1' };
    await h.service.mutateForStudio(mutation, expected, operationId); h.revoke();
    await h.service.mutateForStudio(mutation, expected, operationId);
    await expect(h.service.mutateForStudio({ ...mutation, displayAlias: 'Other' }, expected, operationId)).rejects.toThrow('MUTATION_CONFLICT');
    expect(store.getEntry(entry.collectionId, entry.entryId)?.displayAlias).toBe('Alias'); h.service.dispose();
  });
});
