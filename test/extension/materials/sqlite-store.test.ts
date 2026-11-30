import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MaterialResult } from '@application/materials';
import { MaterialSqliteStore } from '@extension/materials/sqlite-store';
import type { MaterialDurableIntent } from '@extension/materials/store-model';

const signal = () => new AbortController().signal;
const value = <T>(result: MaterialResult<T>): T => {
  if (!result.ok) throw new Error('Expected success: ' + result.code);
  return result.value;
};
let root: string;
const stores: MaterialSqliteStore[] = [];
const viewId = randomUUID();
const epoch = randomUUID();
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'material-store-')); await mkdir(join(root, 'blobs')); });
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  await rm(root, { recursive: true, force: true });
});
const referenceIntent = (materialId = randomUUID()): MaterialDurableIntent => ({
  kind: 'retain-reference', selected: { materialId, expectedRevision: '1' }, displayName: 'source.jsonl',
  origin: 'studio-drop', sourceUri: pathToFileURL(join(root, 'source.jsonl')).href, observation: { state: 'unknown' } });
async function open(): Promise<MaterialSqliteStore> {
  const store = value(await MaterialSqliteStore.open({ databasePath: join(root, 'history.sqlite'),
    lockPath: join(root, 'lock.sqlite'), blobsRoot: join(root, 'blobs') }, signal()));
  stores.push(store); return store;
}
function accept(store: MaterialSqliteStore, intent: MaterialDurableIntent, operationId = randomUUID(), digest = 'a'.repeat(64)) {
  return store.mutate(async (session) => session.accept({ operationId, viewId, epoch, payloadDigest: digest }, intent), signal());
}

describe('Material SQLite store', () => {
  it('initializes exact private schema once and verifies it on reopen', async () => {
    const first = await open(); const second = await open();
    expect(value(await first.list({ limit: 10 }, signal())).historyRevision).toBe('0');
    expect(value(await second.list({ limit: 10 }, signal())).historyRevision).toBe('0');
  });

  it('returns the same operation for same payload and refuses a changed digest or selection', async () => {
    const store = await open(); const operationId = randomUUID(); const intent = referenceIntent();
    expect(value(await accept(store, intent, operationId)).state).toBe('accepted');
    value(await store.mutate(async (s) => s.commitReference(operationId), signal()));
    expect(value(await accept(store, intent, operationId)).state).toBe('prior');
    expect(await accept(store, intent, operationId, 'b'.repeat(64))).toEqual({ ok: false, code: 'invalid-input' });
    expect(await accept(store, referenceIntent(), operationId)).toEqual({ ok: false, code: 'invalid-input' });
  });

  it('charges accepted managed reservation, preserves it while unknown and blocks another effect', async () => {
    const store = await open(); const operationId = randomUUID(); const blobId = randomUUID();
    const intent: MaterialDurableIntent = { kind: 'retain-managed', selected: { materialId: randomUUID(), expectedRevision: '1' },
      displayName: 'paste.jsonl', blobId, stagePath: join(root, 'blobs', operationId + '-' + blobId + '.part'),
      sizeBytes: '1048576', sha256: 'a'.repeat(64) };
    expect(value(await accept(store, intent, operationId)).state).toBe('accepted');
    value(await store.mutate(async (s) => s.markUnknown(operationId), signal()));
    expect(await accept(store, referenceIntent())).toEqual({ ok: false, code: 'busy' });
    const db = new DatabaseSync(join(root, 'history.sqlite'), { readOnly: true });
    try {
      expect(db.prepare('SELECT reserved_managed_items items,reserved_managed_bytes bytes FROM operations').get())
        .toMatchObject({ items: 1, bytes: 1048576 });
    } finally { db.close(); }
  });

  it('requires stage identity before prepare and verifies exact save-copy binding at commit', async () => {
    const store = await open(); const materialId = randomUUID(); const referenceId = randomUUID();
    value(await accept(store, referenceIntent(materialId), referenceId));
    value(await store.mutate(async (s) => s.commitReference(referenceId), signal()));
    const operationId = randomUUID(); const targetUri = pathToFileURL(join(root, 'saved.jsonl')).href;
    const observation = { state: 'observed' as const, heldHandle: observed(), currentPath: observed() };
    const intent: MaterialDurableIntent = { kind: 'save-copy', selected: { materialId, expectedRevision: '1' },
      stagePath: join(root, '.jsonlview-export-' + operationId + '.tmp'), targetUri, sizeBytes: '2', observation };
    value(await accept(store, intent, operationId));
    const identity = { device: '1', inode: '9' };
    expect(await store.mutate(async (s) => s.prepareCopy(operationId, { identity, sizeBytes: '2', sha256: 'a'.repeat(64), observation }), signal()))
      .toEqual({ ok: false, code: 'recovery-required' });
    value(await store.mutate(async (s) => s.identifyStage(operationId, identity), signal()));
    value(await store.mutate(async (s) => s.prepareCopy(operationId, { identity, sizeBytes: '2', sha256: 'a'.repeat(64), observation }), signal()));
    expect(await store.mutate(async (s) => s.commitCopy({ operationId, selected: intent.selected, targetUri,
      destinationIdentity: { device: '1', inode: '10' }, sizeBytes: '2', sha256: 'a'.repeat(64) }), signal()))
      .toEqual({ ok: false, code: 'recovery-required' });
    expect(value(await store.mutate(async (s) => s.commitCopy({ operationId, selected: intent.selected,
      targetUri, destinationIdentity: identity, sizeBytes: '2', sha256: 'a'.repeat(64) }), signal())).verification).toBe('verified');
    expect(value(await store.list({ limit: 10 }, signal())).items[0]?.verifiedCopyCount).toBe(1);
  });

  it('only retires acknowledged terminal receipts and keeps material facts', async () => {
    const store = await open(); const operationId = randomUUID(); const intent = referenceIntent();
    value(await accept(store, intent, operationId));
    value(await store.mutate(async (s) => s.commitReference(operationId), signal()));
    expect(await store.mutate(async (s) => s.retire([operationId]), signal())).toEqual({ ok: false, code: 'recovery-required' });
    expect(await store.mutate(async (s) => s.acknowledge(operationId, { viewId, epoch }, { viewId, epoch: randomUUID() }), signal()))
      .toEqual({ ok: false, code: 'invalid-input' });
    value(await store.mutate(async (s) => s.acknowledge(operationId, { viewId, epoch }, { viewId, epoch }), signal()));
    value(await store.mutate(async (s) => s.retire([operationId]), signal()));
    expect(value(await store.lookup(operationId))).toBeNull();
    expect(value(await store.list({ limit: 10 }, signal())).items).toHaveLength(1);
  });

  it.each(['accepted', 'staging', 'prepared', 'recovery-required'] as const)('projects an unresolved %s save after reopen independently of verified copy facts', async (state) => {
    const store = await open(); const materialId = randomUUID(); const referenceId = randomUUID();
    const selected = { materialId, expectedRevision: '1' };
    value(await accept(store, referenceIntent(materialId), referenceId));
    value(await store.mutate(async (s) => s.commitReference(referenceId), signal()));
    const otherId = randomUUID(); const otherReferenceId = randomUUID();
    value(await accept(store, referenceIntent(otherId), otherReferenceId));
    value(await store.mutate(async (s) => s.commitReference(otherReferenceId), signal()));
    const observation = { state: 'observed' as const, heldHandle: observed(), currentPath: observed() };
    const identity = { device: '1', inode: '9' }; const sha256 = 'a'.repeat(64);
    const saveIntent = (operationId: string): MaterialDurableIntent => ({ kind: 'save-copy', selected,
      stagePath: join(root, '.jsonlview-export-' + operationId + '.tmp'),
      targetUri: pathToFileURL(join(root, operationId + '.jsonl')).href, sizeBytes: '2', observation });
    const verifiedId = randomUUID(); const verifiedIntent = saveIntent(verifiedId);
    value(await accept(store, verifiedIntent, verifiedId));
    value(await store.mutate(async (s) => s.identifyStage(verifiedId, identity), signal()));
    value(await store.mutate(async (s) => s.prepareCopy(verifiedId, { identity, sizeBytes: '2', sha256, observation }), signal()));
    if (verifiedIntent.kind !== 'save-copy') throw new Error('invalid fixture');
    const verified = value(await store.mutate(async (s) => s.commitCopy({ operationId: verifiedId, selected,
      targetUri: verifiedIntent.targetUri, destinationIdentity: identity, sizeBytes: '2', sha256 }), signal()));
    expect(value(await store.view(selected, signal())).saveAttempt).toEqual({ state: 'idle' });
    const pendingId = randomUUID(); value(await accept(store, saveIntent(pendingId), pendingId));
    if (state !== 'accepted') value(await store.mutate(async (s) => s.identifyStage(pendingId, identity), signal()));
    if (state === 'prepared') value(await store.mutate(async (s) => s.prepareCopy(pendingId, { identity, sizeBytes: '2', sha256, observation }), signal()));
    if (state === 'recovery-required') value(await store.mutate(async (s) => s.markUnknown(pendingId), signal()));
    const expected = { saveAttempt: { state: 'unknown', operationId: pendingId }, savedCopy: true,
      verifiedCopyCount: 1, copyReceipts: [verified] };
    expect(value(await store.view(selected, signal()))).toMatchObject(expected);
    store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = await open();
    expect(value(await reopened.view(selected, signal()))).toMatchObject(expected);
    expect(value(await reopened.list({ limit: 10 }, signal())).items.find((item) => item.materialId === materialId)).toMatchObject(expected);
    expect(value(await reopened.view({ materialId: otherId, expectedRevision: '1' }, signal())).saveAttempt).toEqual({ state: 'idle' });
    expect(value(await reopened.lookup(pendingId))?.state).toBe(state);
  });

  it('does not project an unresolved save for a different material revision', async () => {
    const store = await open(); const materialId = randomUUID(); const referenceId = randomUUID();
    value(await accept(store, referenceIntent(materialId), referenceId));
    value(await store.mutate(async (s) => s.commitReference(referenceId), signal()));
    const operationId = randomUUID();
    value(await accept(store, { kind: 'save-copy', selected: { materialId, expectedRevision: '1' },
      stagePath: join(root, '.jsonlview-export-' + operationId + '.tmp'), targetUri: pathToFileURL(join(root, 'pending.jsonl')).href,
      sizeBytes: '2', observation: { state: 'observed', heldHandle: observed(), currentPath: observed() } }, operationId));
    store.close(); stores.splice(stores.indexOf(store), 1);
    const db = new DatabaseSync(join(root, 'history.sqlite'));
    try { db.prepare('UPDATE materials SET revision=? WHERE material_id=?').run('2', materialId); }
    finally { db.close(); }
    const reopened = await open();
    expect(value(await reopened.view({ materialId, expectedRevision: '2' }, signal())).saveAttempt).toEqual({ state: 'idle' });
    expect(value(await reopened.lookup(operationId))?.state).toBe('accepted');
  });

  it.each(['CREATE TABLE foreign_data(value TEXT)', 'CREATE INDEX foreign_index ON materials(origin)',
    'CREATE TRIGGER foreign_trigger AFTER INSERT ON materials BEGIN SELECT 1; END'])('rejects extra schema: %s', async (sql) => {
    const store = await open(); store.close(); stores.splice(stores.indexOf(store), 1);
    const db = new DatabaseSync(join(root, 'history.sqlite'));
    db.exec(sql); db.close();
    expect(await MaterialSqliteStore.open({ databasePath: join(root, 'history.sqlite'), lockPath: join(root, 'lock.sqlite'),
      blobsRoot: join(root, 'blobs') }, signal())).toEqual({ ok: false, code: 'unavailable' });
  });

  it('rejects unknown private JSON fields and invalid URI before admission', async () => {
    const store = await open();
    const reference = referenceIntent();
    expect(await accept(store, { ...reference, extra: true } as unknown as MaterialDurableIntent)).toEqual({ ok: false, code: 'invalid-input' });
    const intent = referenceIntent();
    if (intent.kind !== 'retain-reference') throw new Error('invalid fixture');
    expect(await accept(store, { ...intent, sourceUri: 'https://example.test/private' })).toEqual({ ok: false, code: 'invalid-input' });
  });
});

function observed() {
  return { device: '1', inode: '2', sizeBytes: '2', mtimeNs: '3', ctimeNs: '4', boundedFingerprint: null };
}
