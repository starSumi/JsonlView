import { describe, expect, it } from 'vitest';
import {
  canParseMaterialListRequest, canParseMaterialPage, canParseMaterialView,
  parseMaterialListRequest, parseMaterialPage, parseMaterialView,
} from '@shared/contracts/materials-guards';
import type {
  AcceptedMaterialIntent, MaterialExactCopyEvidence, MaterialOperationLookup,
  MaterialOwnedBlobProof, MaterialSelection, MaterialVerifiedOperationEvidence,
} from '@application/materials';

/** Compile-only legal/illegal recovery stage fixtures; never execute effects. */
function verificationStageFixtures(
  accepted: AcceptedMaterialIntent, proof: MaterialOwnedBlobProof,
  copy: MaterialExactCopyEvidence, unknownInput: unknown,
): readonly MaterialOperationLookup[] {
  const selected: MaterialSelection = accepted.intent.selected;
  const operationId = accepted.intent.operationId;
  const intake: MaterialVerifiedOperationEvidence = { kind: 'intake-owned-blob', selected, operationId, proof };
  const external: MaterialVerifiedOperationEvidence = { kind: 'external-copy', selected, operationId, evidence: copy };
  // @ts-expect-error Owned bytes do not establish an external destination/verified receipt.
  const mislabeled: MaterialVerifiedOperationEvidence = { kind: 'external-copy', selected, operationId, evidence: proof };
  // @ts-expect-error Owned intake does not accept copy evidence in place of its blob proof.
  const reverse: MaterialVerifiedOperationEvidence = { kind: 'intake-owned-blob', selected, operationId, proof: copy };
  if (canParseMaterialView(unknownInput)) {
    // @ts-expect-error Parseability is boolean and cannot certify the hostile original.
    const originalName: string = unknownInput.displayName;
    void originalName;
  }
  void mislabeled;
  void reverse;
  return [{ state: 'verified', accepted, evidence: intake }, { state: 'verified', accepted, evidence: external }];
}
void verificationStageFixtures;

const MATERIAL = '12345678-1234-4234-9234-123456789abc';
const OPERATION = '12345678-1234-7234-8234-123456789abc';
const RECEIPT = '12345678-1234-1234-a234-123456789abc';

function receipt() {
  return { receiptId: RECEIPT, operationId: OPERATION, materialRevision: '1',
    kind: 'native-path-verified', verification: 'verified', targetAvailability: 'unavailable' };
}

function material() {
  return { schema: 'jsonlview.material', version: 1, materialId: MATERIAL,
    revision: '1', sizeBytes: '18446744073709551615', displayName: 'Synthetic import',
    storage: 'source-reference', origin: 'studio-drop', availability: 'available',
    history: { state: 'durable', receiptId: RECEIPT }, saveAttempt: { state: 'idle' },
    verifiedCopyCount: 1, savedCopy: true, copyReceipts: [receipt()] };
}

function rejectsView(value: unknown) {
  expect(parseMaterialView(value)).toEqual({ ok: false, code: 'invalid-input' });
  expect(canParseMaterialView(value)).toBe(false);
}

describe('material value boundary', () => {
  it('preserves available originals and historical verified copies whose target is missing', () => {
    const value = material();
    expect(parseMaterialView(value)).toEqual({ ok: true, value });
    const parsed = parseMaterialView(value);
    if (parsed.ok) {
      expect(parsed.value).not.toBe(value);
      expect(parsed.value.copyReceipts).not.toBe(value.copyReceipts);
      expect(parsed.value.copyReceipts[0]).not.toBe(value.copyReceipts[0]);
      expect(Object.isFrozen(parsed.value)).toBe(true);
      expect(Object.isFrozen(parsed.value.history)).toBe(true);
      expect(Object.isFrozen(parsed.value.copyReceipts)).toBe(true);
      expect(Object.isFrozen(parsed.value.copyReceipts[0])).toBe(true);
    }
    expect(canParseMaterialView(value)).toBe(true);
  });

  it.each(['pending', 'unknown', 'failed', 'durable'])('accepts the exact history %s case', state => {
    const history = state === 'durable' ? { state, receiptId: RECEIPT }
      : state === 'failed' ? { state, operationId: OPERATION, code: 'io-failed' }
        : { state, operationId: OPERATION };
    expect(canParseMaterialView({ ...material(), history })).toBe(true);
  });

  it.each(['idle', 'choosing', 'saving', 'unknown', 'cancelled', 'failed', 'verified'])('retains old copies during save %s', state => {
    const saveAttempt = state === 'idle' ? { state }
      : state === 'failed' ? { state, operationId: OPERATION, code: 'io-failed' }
        : state === 'verified' ? { state, operationId: OPERATION, receiptId: RECEIPT }
          : { state, operationId: OPERATION };
    expect(canParseMaterialView({ ...material(), saveAttempt })).toBe(true);
  });

  it.each(['available', 'unavailable', 'changed', 'unknown'])('keeps source availability %s independent of retained history', availability => {
    expect(canParseMaterialView({ ...material(), availability })).toBe(true);
  });

  it.each([
    { version: 2 }, { schema: 'other' }, { materialId: MATERIAL.toUpperCase() },
    { materialId: 'x'.repeat(37) }, { materialId: '12345678-1234-4234-1234-123456789abc' },
    { revision: '0' }, { revision: '01' }, { revision: '18446744073709551616' },
    { revision: '1'.repeat(21) }, { sizeBytes: -1 }, { sizeBytes: Number.MAX_SAFE_INTEGER + 1 },
    { sizeBytes: '01' }, { sizeBytes: '18446744073709551616' },
    { displayName: '' }, { displayName: 'a'.repeat(121) }, { displayName: 'bad\u0000label' },
    { storage: 'saved-external' }, { origin: 'ordinary-open' }, { availability: 'missing' },
    { verifiedCopyCount: -1 }, { verifiedCopyCount: 10_001 }, { verifiedCopyCount: 1.5 },
    { savedCopy: false }, { sourceUri: 'file:///private' }, { grant: 'secret' },
    { history: { state: 'durable', receiptId: RECEIPT, operationId: OPERATION } },
    { history: { state: 'failed', operationId: OPERATION, code: 'raw path' } },
    { saveAttempt: { state: 'idle', operationId: OPERATION } },
    { saveAttempt: { state: 'verified', operationId: OPERATION, receiptId: RECEIPT }, copyReceipts: [] },
    { copyReceipts: [receipt(), receipt()] },
    { copyReceipts: [{ ...receipt(), materialRevision: '2' }] },
    { copyReceipts: [{ ...receipt(), savedPath: 'private' }] },
    { copyReceipts: [{ ...receipt(), kind: 'download-initiated' }] },
    { copyReceipts: [{ ...receipt(), verification: 'unverified' }] },
  ])('rejects malformed, private or contradictory fields: %j', patch => rejectsView({ ...material(), ...patch }));

  it('allows zero byte references and managed copies but never managed null size', () => {
    expect(canParseMaterialView({ ...material(), sizeBytes: null })).toBe(true);
    expect(canParseMaterialView({ ...material(), sizeBytes: null, availability: 'unavailable' })).toBe(true);
    expect(canParseMaterialView({ ...material(), sizeBytes: '0', storage: 'managed-copy' })).toBe(true);
    rejectsView({ ...material(), sizeBytes: null, storage: 'managed-copy' });
  });

  it('bounds Unicode labels in code points and accepts the inclusive 480-byte boundary', () => {
    expect(canParseMaterialView({ ...material(), displayName: '😀'.repeat(120) })).toBe(true);
    rejectsView({ ...material(), displayName: '😀'.repeat(121) });
  });

  it('keeps download delivery unverified and browser close independent of readback', () => {
    const download = { ...receipt(), kind: 'download-initiated', verification: 'unverified', targetAvailability: 'unknown' };
    expect(canParseMaterialView({ ...material(), verifiedCopyCount: 0, savedCopy: false, copyReceipts: [download] })).toBe(true);
    rejectsView({ ...material(), verifiedCopyCount: 0, savedCopy: false, copyReceipts: [{ ...download, targetAvailability: 'available' }] });
    expect(canParseMaterialView({ ...material(), copyReceipts: [{ ...receipt(), kind: 'browser-handle-closed' }] })).toBe(true);
    expect(canParseMaterialView({ ...material(), verifiedCopyCount: 0, savedCopy: false,
      copyReceipts: [{ ...receipt(), kind: 'browser-handle-closed', verification: 'unverified' }] })).toBe(true);
  });

  it('requires a matching verified current-attempt receipt and an adequate aggregate count', () => {
    rejectsView({ ...material(), saveAttempt: { state: 'verified', operationId: MATERIAL, receiptId: RECEIPT } });
    rejectsView({ ...material(), verifiedCopyCount: 0, savedCopy: false });
    expect(canParseMaterialView({ ...material(), verifiedCopyCount: 10_000, copyReceipts: [] })).toBe(true);
  });

  it('bounds receipt count at 20 and rejects sparse or decorated arrays', () => {
    const receipts = Array.from({ length: 20 }, (_, i) => ({ ...receipt(), receiptId: `12345678-1234-4234-9234-${String(i).padStart(12, '0')}` }));
    expect(canParseMaterialView({ ...material(), verifiedCopyCount: 20, copyReceipts: receipts })).toBe(true);
    rejectsView({ ...material(), verifiedCopyCount: 21, copyReceipts: [...receipts, { ...receipt(), receiptId: MATERIAL }] });
    rejectsView({ ...material(), copyReceipts: Array(1) });
    rejectsView({ ...material(), copyReceipts: Object.assign([receipt()], { secret: 'x' }) });
  });

  it('rejects accessors without invoking them and handles hostile objects with a fixed failure', () => {
    let reads = 0;
    const value = { ...material() };
    Object.defineProperty(value, 'displayName', { get() { reads++; throw new Error('private'); }, enumerable: true });
    rejectsView(value);
    expect(reads).toBe(0);
    rejectsView(Object.assign(Object.create({ private: true }), material()));
    rejectsView({ ...material(), [Symbol('private')]: true });
    const proxy = Proxy.revocable({}, {});
    proxy.revoke();
    rejectsView(proxy.proxy);
  });

  it('rejects object-valued discriminants without executing their coercion', () => {
    let calls = 0;
    const state = { toString() { calls++; return 'saving'; } };
    rejectsView({ ...material(), saveAttempt: { state, operationId: OPERATION } });
    expect(calls).toBe(0);
  });

  it('measures descriptor values without invoking a proxy get trap during serialization', () => {
    let reads = 0;
    const value = new Proxy(material(), { get() { reads++; throw new Error('private'); } });
    expect(canParseMaterialView(value)).toBe(true);
    expect(reads).toBe(0);
    const parsed = parseMaterialView(value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.displayName).toBe('Synthetic import');
    expect(reads).toBe(0);
  });

  it('returns an inert snapshot despite get traps returning different field types at every depth', () => {
    const source = material();
    const nested = new Proxy(receipt(), { get() { return 17; } });
    const original = new Proxy({ ...source, copyReceipts: [nested] }, { get() { return 17; } });
    const parsed = parseMaterialView(original);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.displayName).toBe('Synthetic import');
      expect(parsed.value.copyReceipts[0]?.verification).toBe('verified');
      expect(parsed.value.copyReceipts[0]).not.toBe(nested);
      expect(Object.isFrozen(parsed.value.copyReceipts[0])).toBe(true);
    }
  });

  it('isolates parsed fields and arrays from later mutation of valid JSON input', () => {
    const source = material();
    const parsed = parseMaterialView(JSON.parse(JSON.stringify(source)) as unknown);
    const direct = parseMaterialView(source);
    source.displayName = 'changed';
    source.copyReceipts[0]!.targetAvailability = 'changed';
    source.copyReceipts.length = 0;
    for (const result of [parsed, direct]) {
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.displayName).toBe('Synthetic import');
        expect(result.value.copyReceipts[0]?.targetAvailability).toBe('unavailable');
      }
    }
  });

  it('rejects toJSON and nested accessors without invoking input hooks', () => {
    let calls = 0;
    const toJSON = () => { calls++; return material(); };
    rejectsView({ ...material(), toJSON });
    const nested = receipt();
    Object.defineProperty(nested, 'kind', { get() { calls++; return 'native-path-verified'; }, enumerable: true });
    rejectsView({ ...material(), copyReceipts: [nested] });
    expect(calls).toBe(0);
  });
});

describe('closed non-normalizing material pages', () => {
  it.each([{}, { limit: undefined }, { limit: null }, { limit: 0 }, { limit: 201 }, { limit: 1.5 },
    { limit: '100' }, { limit: 100, cursor: '' }, { limit: 100, cursor: null },
    { limit: 100, cursor: undefined }, { limit: 100, cursor: '😀'.repeat(513) },
    { limit: 100, schema: 'jsonlview.material' }, { limit: 100, version: 1 }])('rejects request %j without filling defaults', value => {
    expect(parseMaterialListRequest(value)).toEqual({ ok: false, code: 'invalid-input' });
    expect(canParseMaterialListRequest(value)).toBe(false);
  });

  it.each([1, 100, 200])('preserves explicit limit %i in a separate frozen request', limit => {
    const value = { limit, cursor: '😀'.repeat(512) };
    const parsed = parseMaterialListRequest(value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).not.toBe(value);
      expect(parsed.value).toEqual(value);
      expect(Object.isFrozen(parsed.value)).toBe(true);
    }
    expect(canParseMaterialListRequest(value)).toBe(true);
  });

  it('accepts an empty history and a standalone 200-item page without a fictitious request context', () => {
    const empty = { items: [], historyRevision: '0' };
    const parsed = parseMaterialPage(empty);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).not.toBe(empty);
      expect(parsed.value.items).not.toBe(empty.items);
      expect(Object.isFrozen(parsed.value.items)).toBe(true);
    }
    expect(canParseMaterialPage({ items: Array.from({ length: 200 }, material), historyRevision: '18446744073709551615' })).toBe(true);
  });

  it.each([{}, { items: [] }, { historyRevision: '0' }, { items: [], historyRevision: '00' },
    { items: [], historyRevision: 0 }, { items: [], historyRevision: '18446744073709551616' },
    { items: [], historyRevision: '0', nextCursor: '' }, { items: [], historyRevision: '0', nextCursor: undefined },
    { items: [], historyRevision: '0', nextCursor: null }, { items: [], historyRevision: '0', nextCursor: 'a'.repeat(2049) },
    { items: [], historyRevision: '0', version: 1 }, { items: Array(1), historyRevision: '0' },
    { items: Array.from({ length: 201 }, material), historyRevision: '0' }])('rejects page %j', value => {
    expect(parseMaterialPage(value)).toEqual({ ok: false, code: 'invalid-input' });
    expect(canParseMaterialPage(value)).toBe(false);
  });

  it('rejects a structurally bounded metadata page over 512 KiB', () => {
    const copyReceipts = Array.from({ length: 20 }, (_, i) => ({ ...receipt(),
      receiptId: `12345678-1234-4234-9234-${String(i).padStart(12, '0')}`, displayName: '😀'.repeat(120) }));
    const page = { items: Array.from({ length: 200 }, () => ({ ...material(), verifiedCopyCount: 20, copyReceipts })), historyRevision: '1' };
    expect(Buffer.byteLength(JSON.stringify(page), 'utf8')).toBeGreaterThan(524_288);
    expect(canParseMaterialPage(page)).toBe(false);
  });
});
