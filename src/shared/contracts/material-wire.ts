import type { MaterialPage, MaterialSelectionMessage, MaterialView } from './materials';
import { canParseMaterialPage, canParseMaterialView } from './materials-guards';

/** Wire DTOs for correlated material operations; admission stays Host-internal. */
export const MATERIAL_WIRE_VERSION = 1 as const;
const MAX_MATERIAL_REVISION_LENGTH = 20;

export type MaterialWireRequest =
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'list'; readonly limit: number; readonly cursor?: string }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'open'; readonly selected: MaterialSelectionMessage }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'save-as'; readonly selected: MaterialSelectionMessage }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'inspect'; readonly operationId: string }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'ack'; readonly operationId: string };

/** Terminal reply only; intermediate save states stay in the Host view model. */
export type MaterialWireReply =
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'page'; readonly page: MaterialPage; readonly currentMaterial?: MaterialView }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'opened' }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'acknowledged'; readonly operationId: string }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'operation'; readonly operationId: string;
      readonly state: 'unknown' | 'cancelled' | 'failed' | 'verified' | 'retained';
      readonly receiptId?: string; readonly code?: string }
  | { readonly materialProtocolVersion: typeof MATERIAL_WIRE_VERSION; readonly type: 'error'; readonly code: string };

export function isMaterialSelectionMessage(value: unknown): value is MaterialSelectionMessage {
  return isRecord(value) && hasOnlyKeys(value, ['materialId', 'expectedRevision'])
    && isUuid(value.materialId)
    && typeof value.expectedRevision === 'string' && value.expectedRevision.length > 0
    && value.expectedRevision.length <= MAX_MATERIAL_REVISION_LENGTH
    && /^[1-9][0-9]*$/u.test(value.expectedRevision)
    && BigInt(value.expectedRevision) <= 18446744073709551615n;
}

const MATERIAL_ERROR_CODES = ['invalid-input', 'unauthorized', 'unavailable', 'source-changed', 'stale-revision',
  'capacity', 'busy', 'cancelled', 'io-failed', 'recovery-required', 'unsupported'] as const;

function isMaterialErrorCode(value: unknown): value is string {
  return typeof value === 'string' && (MATERIAL_ERROR_CODES as readonly string[]).includes(value);
}

/** Pure shape guard for untrusted material wire requests. */
export function isMaterialWireRequest(value: unknown): value is MaterialWireRequest {
  if (!isRecord(value) || value.materialProtocolVersion !== MATERIAL_WIRE_VERSION) return false;
  if (value.type === 'list') {
    return hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'limit', ...(Object.hasOwn(value, 'cursor') ? ['cursor'] : [])])
      && typeof value.limit === 'number' && Number.isInteger(value.limit) && value.limit >= 1 && value.limit <= 200
      && (!Object.hasOwn(value, 'cursor') || isBoundedString(value.cursor, 2_048));
  }
  if (value.type === 'open' || value.type === 'save-as') {
    return hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'selected']) && isMaterialSelectionMessage(value.selected);
  }
  return (value.type === 'ack' || value.type === 'inspect') && hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'operationId'])
    && isUuid(value.operationId);
}

/** Pure shape guard for Host material replies; unknown fields fail closed. */
export function isMaterialWireReply(value: unknown): value is MaterialWireReply {
  if (!isRecord(value) || value.materialProtocolVersion !== MATERIAL_WIRE_VERSION) return false;
  if (value.type === 'page') {
    return hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'page', ...(Object.hasOwn(value, 'currentMaterial') ? ['currentMaterial'] : [])])
      && canParseMaterialPage(value.page) && (!Object.hasOwn(value, 'currentMaterial') || canParseMaterialView(value.currentMaterial));
  }
  if (value.type === 'opened') {
    return hasOnlyKeys(value, ['materialProtocolVersion', 'type']);
  }
  if (value.type === 'acknowledged') {
    return hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'operationId']) && isUuid(value.operationId);
  }
  if (value.type === 'operation') {
    return hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'operationId', 'state',
      ...(Object.hasOwn(value, 'receiptId') ? ['receiptId'] : []), ...(Object.hasOwn(value, 'code') ? ['code'] : [])])
      && isUuid(value.operationId)
      && typeof value.state === 'string'
      && ['unknown', 'cancelled', 'failed', 'verified', 'retained'].includes(value.state)
      && (value.state === 'verified' || value.state === 'retained' ? isUuid(value.receiptId) : !Object.hasOwn(value, 'receiptId'))
      && (value.state === 'failed' ? isMaterialErrorCode(value.code) : !Object.hasOwn(value, 'code'));
  }
  return value.type === 'error' && hasOnlyKeys(value, ['materialProtocolVersion', 'type', 'code'])
    && isMaterialErrorCode(value.code);
}

/** Correlation includes the action and an existing operation identity. */
export function materialReplyMatchesRequest(request: MaterialWireRequest, reply: MaterialWireReply): boolean {
  if (reply.type === 'error') return true;
  if (request.type === 'list') return reply.type === 'page';
  if (request.type === 'open') return reply.type === 'opened';
  if (request.type === 'ack') return reply.type === 'acknowledged' && reply.operationId === request.operationId;
  return reply.type === 'operation' && (request.type === 'save-as' || reply.operationId === request.operationId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const allowed = new Set(keys);
  return Object.keys(value).every((key) => allowed.has(key));
}

function isBoundedString(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= limit;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}
