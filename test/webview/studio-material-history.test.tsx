import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MaterialResult } from '../../src/application/materials';
import { MaterialSqliteStore } from '../../src/extension/materials/sqlite-store';
import type { MaterialView } from '../../src/shared/contracts/materials';
import { StudioMaterialContext, StudioMaterialHistory } from '../../src/webview/features/app-shell/StudioMaterialHistory';
import { canAttemptMaterialSave, projectUnknownMaterialSave, reconcileUnknownMaterialSave } from '../../src/webview/features/app-shell/studio-material-state';

const value = <T,>(result: MaterialResult<T>): T => {
  if (!result.ok) throw new Error(`Unexpected synthetic store failure: ${result.code}`);
  return result.value;
};
const signal = (): AbortSignal => new AbortController().signal;
const selected = { materialId: randomUUID(), expectedRevision: '1' };
const operationId = randomUUID();
const material: MaterialView = { schema: 'jsonlview.material', version: 1, materialId: selected.materialId, revision: '1', sizeBytes: null,
  displayName: 'synthetic.jsonl', storage: 'source-reference', origin: 'studio-drop', availability: 'unknown',
  history: { state: 'durable', receiptId: randomUUID() }, saveAttempt: { state: 'idle' }, verifiedCopyCount: 0, savedCopy: false, copyReceipts: [] };

function history(dto: MaterialView): string {
  return renderToStaticMarkup(<StudioMaterialHistory items={[dto]} busy={false} onRefresh={vi.fn()} onOpen={vi.fn()}
    onSaveAs={vi.fn()} onInspect={vi.fn()} onPrevious={vi.fn()} hasPrevious={false} />);
}
function context(dto: MaterialView): string {
  return renderToStaticMarkup(<StudioMaterialContext material={dto} busy={false} onSaveAs={vi.fn()} onOpenHistory={vi.fn()} />);
}

describe('material History and Save As view projection', () => {
  it('keeps explicit Save As available for the real store unknown-availability DTO', async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-material-ui-'));
    let store: MaterialSqliteStore | undefined;
    try {
      await mkdir(join(root, 'blobs'));
      store = value(await MaterialSqliteStore.open({ databasePath: join(root, 'history.sqlite'), lockPath: join(root, 'lock.sqlite'), blobsRoot: join(root, 'blobs') }, signal()));
      const retainId = randomUUID();
      value(await store.mutate(async session => session.accept({ operationId: retainId, viewId: randomUUID(), epoch: randomUUID(), payloadDigest: 'a'.repeat(64) }, {
        kind: 'retain-reference', selected, displayName: 'synthetic.jsonl', origin: 'studio-pick', sourceUri: pathToFileURL(join(root, 'source.jsonl')).href,
        observation: { state: 'unknown' },
      }), signal()));
      value(await store.mutate(async session => session.commitReference(retainId), signal()));
      const dto = value(await store.list({ limit: 1 }, signal())).items[0]!;
      expect(dto.availability).toBe('unknown');
      expect(canAttemptMaterialSave(dto)).toBe(true);
      expect(history(dto)).toMatch(/<button[^>]*>Save As<\/button>/u);
      expect(context(dto)).toMatch(/<button[^>]*>Save As<\/button>/u);
      expect(history(dto)).not.toMatch(/<button[^>]*disabled=""[^>]*>Save As/u);
      expect(context(dto)).not.toMatch(/<button[^>]*disabled=""[^>]*>Save As/u);
    } finally { store?.close(); await rm(root, { recursive: true, force: true }); }
  });

  it.each(['unavailable', 'changed'] as const)('keeps a known %s material disabled', availability => {
    const dto = { ...material, availability };
    expect(canAttemptMaterialSave(dto)).toBe(false);
    expect(history(dto)).toMatch(/<button[^>]*disabled=""[^>]*>Save As/u);
    expect(context(dto)).toMatch(/<button[^>]*disabled=""[^>]*>Save As/u);
  });

  it('retains the selected unknown operation across Host page refresh and exposes inspect without replacing verified copy facts', () => {
    const receiptId = randomUUID();
    const saved: MaterialView = { ...material, savedCopy: true, verifiedCopyCount: 1, copyReceipts: [{ kind: 'native-path-verified',
      verification: 'verified', receiptId, operationId: receiptId, materialRevision: '1', targetAvailability: 'unknown' }] };
    let attempts = reconcileUnknownMaterialSave(new Map(), selected, { materialProtocolVersion: 1, type: 'operation', operationId, state: 'unknown' });
    const projected = projectUnknownMaterialSave(saved, attempts);
    expect(projected.saveAttempt).toEqual({ state: 'unknown', operationId });
    expect(projected.savedCopy).toBe(true); expect(projected.verifiedCopyCount).toBe(1); expect(projected.copyReceipts).toEqual(saved.copyReceipts);
    expect(history(projected)).toContain('Check Save As status');
    expect(history(projected)).not.toMatch(/>Save As<\/button>/u);
    expect(canAttemptMaterialSave(projected)).toBe(false);
    attempts = reconcileUnknownMaterialSave(attempts, undefined, { materialProtocolVersion: 1, type: 'operation', operationId, state: 'unknown' });
    expect(projectUnknownMaterialSave(saved, attempts).saveAttempt).toEqual({ state: 'unknown', operationId });
    attempts = reconcileUnknownMaterialSave(attempts, undefined, { materialProtocolVersion: 1, type: 'operation', operationId, state: 'verified', receiptId: operationId });
    expect(attempts.size).toBe(0); expect(projectUnknownMaterialSave(saved, attempts)).toBe(saved);
  });
});
