import type { MaterialListRequest, MaterialPage, MaterialParseResult, MaterialView } from './materials';

type Fields = Readonly<Record<string, unknown>>;

/** Inspect descriptors before reading values: accessors are never executed. */
function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): Fields | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length < required.length || keys.length > required.length + optional.length) return undefined;
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    if (typeof key !== 'string' || (!required.includes(key) && !optional.includes(key))) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return undefined;
    result[key] = descriptor.value;
  }
  return required.every(key => Object.hasOwn(result, key)) ? result : undefined;
}

function boundedArray(value: unknown, maximum: number): readonly unknown[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  const length: unknown = lengthDescriptor?.value;
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > maximum) return undefined;
  if (Reflect.ownKeys(value).length !== length + 1) return undefined;
  const result: unknown[] = [];
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return undefined;
    result.push(descriptor.value);
  }
  return result;
}

function text(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxBytes
    && new TextEncoder().encode(value).byteLength <= maxBytes;
}

function label(value: unknown): value is string {
  return text(value, 480) && !/[\u0000-\u001f\u007f-\u009f]/u.test(value) && [...value].length <= 120;
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}

function decimal(value: unknown, positive = false): value is string {
  return typeof value === 'string' && value.length <= 20 && /^(0|[1-9][0-9]*)$/u.test(value)
    && (!positive || value !== '0') && (value.length < 20 || value <= '18446744073709551615');
}

function availability(value: unknown): boolean {
  return value === 'available' || value === 'unavailable' || value === 'changed' || value === 'unknown';
}

function errorCode(value: unknown): boolean {
  return typeof value === 'string' && ['invalid-input', 'unauthorized', 'unavailable', 'source-changed',
    'stale-revision', 'capacity', 'busy', 'cancelled', 'io-failed', 'recovery-required', 'unsupported'].includes(value);
}

function history(value: unknown): boolean {
  const row = fields(value, ['state'], ['operationId', 'receiptId', 'code']);
  if (!row) return false;
  if (row.state === 'durable') return !!fields(value, ['state', 'receiptId']) && uuid(row.receiptId);
  if (row.state === 'pending' || row.state === 'unknown') return !!fields(value, ['state', 'operationId']) && uuid(row.operationId);
  return row.state === 'failed' && !!fields(value, ['state', 'operationId', 'code']) && uuid(row.operationId) && errorCode(row.code);
}

function saveAttempt(value: unknown): Fields | undefined {
  const row = fields(value, ['state'], ['operationId', 'receiptId', 'code']);
  if (!row) return undefined;
  let valid = false;
  if (row.state === 'idle') valid = !!fields(value, ['state']);
  else if (row.state === 'verified') valid = !!fields(value, ['state', 'operationId', 'receiptId']) && uuid(row.operationId) && uuid(row.receiptId);
  else if (row.state === 'failed') valid = !!fields(value, ['state', 'operationId', 'code']) && uuid(row.operationId) && errorCode(row.code);
  else if (typeof row.state === 'string' && ['choosing', 'saving', 'unknown', 'cancelled'].includes(row.state)) {
    valid = !!fields(value, ['state', 'operationId']) && uuid(row.operationId);
  }
  return valid ? row : undefined;
}

function copyReceipt(value: unknown): Fields | undefined {
  const row = fields(value, ['receiptId', 'operationId', 'materialRevision', 'kind', 'verification', 'targetAvailability'], ['displayName']);
  if (!row || !uuid(row.receiptId) || !uuid(row.operationId) || !decimal(row.materialRevision, true)
    || !availability(row.targetAvailability) || (Object.hasOwn(row, 'displayName') && !label(row.displayName))) return undefined;
  if (row.kind === 'native-path-verified') return row.verification === 'verified' ? row : undefined;
  if (row.kind === 'browser-handle-closed') return row.verification === 'verified' || row.verification === 'unverified' ? row : undefined;
  return row.kind === 'download-initiated' && row.verification === 'unverified' && row.targetAvailability === 'unknown' ? row : undefined;
}

function materialShape(value: unknown): boolean {
  const row = fields(value, ['schema', 'version', 'materialId', 'revision', 'sizeBytes', 'displayName',
    'storage', 'origin', 'availability', 'history', 'saveAttempt', 'verifiedCopyCount', 'savedCopy', 'copyReceipts']);
  if (!row || row.schema !== 'jsonlview.material' || row.version !== 1 || !uuid(row.materialId)
    || !decimal(row.revision, true) || !label(row.displayName) || !availability(row.availability)
    || (row.storage !== 'source-reference' && row.storage !== 'managed-copy')
    || (row.origin !== 'studio-drop' && row.origin !== 'studio-paste' && row.origin !== 'studio-pick')
    || !(row.sizeBytes === null ? row.storage === 'source-reference' : decimal(row.sizeBytes))
    || !history(row.history) || typeof row.verifiedCopyCount !== 'number' || !Number.isInteger(row.verifiedCopyCount)
    || row.verifiedCopyCount < 0 || row.verifiedCopyCount > 10_000 || row.savedCopy !== (row.verifiedCopyCount > 0)) return false;
  const attempt = saveAttempt(row.saveAttempt);
  const receipts = boundedArray(row.copyReceipts, 20);
  if (!attempt || !receipts) return false;
  const ids = new Set<string>();
  let verified = 0;
  let currentVerified = attempt.state !== 'verified';
  for (const value of receipts) {
    const receipt = copyReceipt(value);
    if (!receipt || typeof receipt.receiptId !== 'string' || typeof receipt.materialRevision !== 'string'
      || ids.has(receipt.receiptId) || BigInt(receipt.materialRevision) > BigInt(row.revision)) return false;
    ids.add(receipt.receiptId);
    if (receipt.verification === 'verified') {
      verified++;
      if (receipt.receiptId === attempt.receiptId && receipt.operationId === attempt.operationId) currentVerified = true;
    }
  }
  return verified <= row.verifiedCopyCount && currentVerified;
}

function listShape(value: unknown): boolean {
  const row = fields(value, ['limit'], ['cursor']);
  return !!row && typeof row.limit === 'number' && Number.isInteger(row.limit) && row.limit >= 1 && row.limit <= 200
    && (!Object.hasOwn(row, 'cursor') || text(row.cursor, 2_048));
}

function pageShape(value: unknown): boolean {
  const row = fields(value, ['items', 'historyRevision'], ['nextCursor']);
  if (!row || !decimal(row.historyRevision) || (Object.hasOwn(row, 'nextCursor') && !text(row.nextCursor, 2_048))) return false;
  const items = boundedArray(row.items, 200);
  return !!items && items.every(materialShape);
}

/** Descriptor-only bounded inspection prevents serialization from calling input hooks. */
function snapshot(value: unknown, budget: { remaining: number }, depth = 0): unknown {
  if (--budget.remaining < 0 || depth > 6) throw new Error('invalid-input');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string' && value.length <= 2_048) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    const items = boundedArray(value, 200);
    if (!items) throw new Error('invalid-input');
    return items.map(item => snapshot(item, budget, depth + 1));
  }
  if (typeof value !== 'object') throw new Error('invalid-input');
  const prototype: unknown = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);
  if ((prototype !== Object.prototype && prototype !== null) || keys.length > 15) throw new Error('invalid-input');
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    if (typeof key !== 'string') throw new Error('invalid-input');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) throw new Error('invalid-input');
    result[key] = snapshot(descriptor.value, budget, depth + 1);
  }
  return result;
}

/** Called only on a validated module-owned snapshot, never on unknown input. */
function freezeSnapshot(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
}

/** Structural bounds precede serialization; failures never expose raw values. */
function parse<T>(value: unknown, shape: (candidate: unknown) => boolean): MaterialParseResult<T> {
  try {
    // Every legal 200-item/20-receipt page has fewer than 40,000 value nodes.
    const inspected = snapshot(value, { remaining: 100_000 });
    if (shape(inspected) && new TextEncoder().encode(JSON.stringify(inspected)).byteLength <= 524_288) {
      freezeSnapshot(inspected);
      return { ok: true, value: inspected as T };
    }
  } catch {
    // Revoked/hostile proxies and serialization failures are invalid input.
  }
  return { ok: false, code: 'invalid-input' };
}

export function parseMaterialView(value: unknown): MaterialParseResult<MaterialView> { return parse(value, materialShape); }
export function canParseMaterialView(value: unknown): boolean { return parseMaterialView(value).ok; }
export function parseMaterialListRequest(value: unknown): MaterialParseResult<MaterialListRequest> { return parse(value, listShape); }
export function canParseMaterialListRequest(value: unknown): boolean { return parseMaterialListRequest(value).ok; }
export function parseMaterialPage(value: unknown): MaterialParseResult<MaterialPage> { return parse(value, pageShape); }
export function canParseMaterialPage(value: unknown): boolean { return parseMaterialPage(value).ok; }
