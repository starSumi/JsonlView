import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  AuthorizedMaterial, MaterialAccessScope, MaterialExactCopyEvidence, MaterialLocator,
  MaterialPrivateRecord, MaterialSelection,
} from '@application/materials';
import type { MaterialCopyReceipt, MaterialView } from '@shared/contracts/materials';
import { MaterialHostController, type MaterialHostPorts } from '@extension/materials/host-controller';

function fixture() {
  const selected: MaterialSelection = { materialId: randomUUID(), expectedRevision: '1' };
  const view: MaterialView & { readonly storage: 'source-reference'; readonly sizeBytes: string } = {
    schema: 'jsonlview.material', version: 1, materialId: selected.materialId, revision: '1', sizeBytes: '2147483648',
    displayName: 'large.jsonl', storage: 'source-reference', origin: 'studio-drop', availability: 'available',
    history: { state: 'durable', receiptId: randomUUID() }, saveAttempt: { state: 'idle' },
    verifiedCopyCount: 0, savedCopy: false, copyReceipts: [],
  };
  const observed = { device: '1', inode: '2', sizeBytes: view.sizeBytes, mtimeNs: '3', ctimeNs: '4', boundedFingerprint: null };
  const record: MaterialPrivateRecord = { view, locator: 'file:///source.jsonl' as MaterialLocator,
    accessScope: 'scope' as MaterialAccessScope,
    observation: { state: 'observed', heldHandle: observed, currentPath: observed } };
  const authorized: AuthorizedMaterial = { selected, record, currentScope: 'scope' as MaterialAccessScope, observation: record.observation };
  const target = 'file:///saved.jsonl' as MaterialLocator;
  const receipt: MaterialCopyReceipt & { readonly verification: 'verified' } = {
    receiptId: randomUUID(), operationId: '', materialRevision: '1', kind: 'native-path-verified', verification: 'verified', targetAvailability: 'available',
  };
  const ports: MaterialHostPorts = {
    history: {
      listMaterials: vi.fn<MaterialHostPorts['history']['listMaterials']>(async () => ({ ok: true, value: { items: [view], historyRevision: '1' } })),
      lookupOperation: vi.fn<MaterialHostPorts['history']['lookupOperation']>(async () => ({ ok: true, value: { state: 'absent' } })),
      acceptIntent: vi.fn(), commitHistory: vi.fn(), removeMaterial: vi.fn(), reconcile: vi.fn(),
      recordCopy: vi.fn<MaterialHostPorts['history']['recordCopy']>(async ({ evidence }) => ({ ok: true, value: evidence.receipt })),
    },
    access: { resolveMaterial: vi.fn<MaterialHostPorts['access']['resolveMaterial']>(async () => ({ ok: true, value: record })),
      authorizeAndObserve: vi.fn<MaterialHostPorts['access']['authorizeAndObserve']>(async () => ({ ok: true, value: authorized })) },
    open: { openMaterial: vi.fn<MaterialHostPorts['open']['openMaterial']>(async () => ({ ok: true, value: { state: 'opened' } })) },
    chooseDestination: vi.fn(async () => target),
    acceptSaveIntent: vi.fn<MaterialHostPorts['acceptSaveIntent']>(async ({ intent }) => ({ ok: true, value: { state: 'accepted', accepted: { intent, acceptanceReceiptId: randomUUID() } } })),
    copy: { copyExact: vi.fn<MaterialHostPorts['copy']['copyExact']>(async ({ operationId, selected: source }) => {
      const evidence: MaterialExactCopyEvidence = { selected: source.selected, operationId, sha256: 'a'.repeat(64),
        sizeBytes: '2', target, receipt: { ...receipt, operationId } };
      return { ok: true, value: { state: 'verified', evidence } };
    }) },
  };
  const controller = new MaterialHostController(ports);
  const viewId = randomUUID();
  const epoch = randomUUID();
  function request() {
    const issued = controller.issueSaveAs(selected, viewId, epoch);
    if (!issued.ok) throw new Error('fixture issue failed');
    return { selected, operationId: issued.value.operationId, viewId, epoch };
  }
  return { controller, ports, selected, view, authorized, request };
}

describe('Host material selection', () => {
  it('opens an authorized large source reference directly without managed-byte admission', async () => {
    const f = fixture();
    expect(await f.controller.open(f.selected, new AbortController().signal)).toEqual({ ok: true, value: { state: 'opened' } });
    expect(f.ports.open.openMaterial).toHaveBeenCalledWith(f.authorized, expect.any(AbortSignal));
    expect(f.ports.acceptSaveIntent).not.toHaveBeenCalled();
  });
  it('freezes the History selection across picker, persists exact target intent, and preserves active editor', async () => {
    const f = fixture();
    const request = f.request();
    vi.mocked(f.ports.chooseDestination).mockImplementation(async () => {
      (request.selected as { materialId: string }).materialId = randomUUID();
      return 'file:///saved.jsonl' as MaterialLocator;
    });
    // The source-authority result owns a separate frozen identity.
    const original = { ...f.selected };
    const before = { ...f.authorized, selected: original };
    vi.mocked(f.ports.access.authorizeAndObserve).mockResolvedValue({ ok: true, value: before });
    const result = await f.controller.saveAs(request, new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(f.ports.access.authorizeAndObserve).toHaveBeenNthCalledWith(2, original, expect.any(AbortSignal));
    expect(f.ports.acceptSaveIntent).toHaveBeenCalledWith(expect.objectContaining({ target: 'file:///saved.jsonl', intent: expect.objectContaining({ selected: original }) }), expect.any(AbortSignal));
    expect(f.ports.open.openMaterial).not.toHaveBeenCalled();
    expect(f.ports.history.recordCopy).toHaveBeenCalledOnce();
  });
  it('rejects arbitrary operation UUID before authorization or picker', async () => {
    const f = fixture();
    expect(await f.controller.saveAs({ ...f.request(), operationId: randomUUID() }, new AbortController().signal)).toEqual({ ok: false, code: 'invalid-input' });
    expect(f.ports.access.authorizeAndObserve).not.toHaveBeenCalled();
    expect(f.ports.chooseDestination).not.toHaveBeenCalled();
  });
  it('refuses stale/replaced/revoked selection after picker before copy or acceptance', async () => {
    const f = fixture();
    vi.mocked(f.ports.access.authorizeAndObserve).mockResolvedValueOnce({ ok: true, value: f.authorized })
      .mockResolvedValueOnce({ ok: false, code: 'unauthorized' });
    expect(await f.controller.saveAs(f.request(), new AbortController().signal)).toEqual({ ok: false, code: 'unauthorized' });
    expect(f.ports.copy.copyExact).not.toHaveBeenCalled();
    expect(f.ports.acceptSaveIntent).not.toHaveBeenCalled();
  });
  it('rechecks the current Host ticket and epoch after asynchronous authorization', async () => {
    const f = fixture(); const request = f.request();
    const original = vi.mocked(f.ports.access.authorizeAndObserve).getMockImplementation()!;
    vi.mocked(f.ports.access.authorizeAndObserve).mockImplementation(async (...args) => {
      const result = await original(...args);
      if (vi.mocked(f.ports.access.authorizeAndObserve).mock.calls.length === 2) f.controller.retire(request.viewId);
      return result;
    });
    expect(await f.controller.saveAs(request, new AbortController().signal)).toEqual({ ok: false, code: 'invalid-input' });
    expect(f.ports.acceptSaveIntent).not.toHaveBeenCalled();
    expect(f.ports.copy.copyExact).not.toHaveBeenCalled();
  });
  it('does not accept a picker cancellation and never retries a consumed ticket', async () => {
    const f = fixture();
    const request = f.request();
    vi.mocked(f.ports.chooseDestination).mockResolvedValueOnce(undefined);
    expect(await f.controller.saveAs(request, new AbortController().signal)).toEqual({ ok: false, code: 'cancelled' });
    expect(f.ports.acceptSaveIntent).not.toHaveBeenCalled();
    expect((await f.controller.saveAs(request, new AbortController().signal)).ok).toBe(true);
    expect(await f.controller.saveAs(request, new AbortController().signal)).toEqual({ ok: false, code: 'invalid-input' });
    expect(f.ports.copy.copyExact).toHaveBeenCalledOnce();
  });
  it('retains verified publication even when caller cancellation arrives during copy', async () => {
    const f = fixture();
    const abort = new AbortController();
    const copy = vi.mocked(f.ports.copy.copyExact).getMockImplementation()!;
    vi.mocked(f.ports.copy.copyExact).mockImplementationOnce(async (input, signal) => {
      const result = await copy(input, signal);
      abort.abort();
      return result;
    });
    expect((await f.controller.saveAs(f.request(), abort.signal)).ok).toBe(true);
    const recordSignal = vi.mocked(f.ports.history.recordCopy).mock.calls[0]?.[1];
    expect(recordSignal?.aborted).toBe(false);
  });
});
