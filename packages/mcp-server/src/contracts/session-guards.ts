import type { ReadThreadRequest, SessionListRequest, SessionRef } from './session-catalog.js';

export const SESSION_LIST_REQUEST_SCHEMA = 'jsonlview.session-list.request.v1' as const;
export const SESSION_LIST_RESULT_SCHEMA = 'jsonlview.session-list.result.v1' as const;
export const READ_THREAD_REQUEST_SCHEMA = 'jsonlview.read-thread.request.v1' as const;
export const READ_THREAD_RESULT_SCHEMA = 'jsonlview.read-thread.result.v1' as const;
export const SESSION_RESULT_MAX_BYTES = 1_048_576;
export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
export function validSessionId(value: unknown, max = 128): value is string {
  return typeof value === 'string' && value.length <= max && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value);
}
export function validNativeId(value: unknown): value is string {
  return typeof value === 'string' && [...value].length >= 1 && [...value].length <= 256
    && !/[\u0000-\u001f\u007f\uD800-\uDFFF/\\]/u.test(value) && value !== '.' && value !== '..'
    && !/%(?:00|2f|5c|25)/iu.test(value);
}
export function validSessionRef(value: unknown): value is SessionRef {
  return object(value) && only(value, ['providerId', 'sourceId', 'nativeId']) && value.providerId === 'codex'
    && validSessionId(value.sourceId) && validNativeId(value.nativeId);
}
function integer(value: unknown, fallback: number, min: number, max: number): number | undefined {
  return value === undefined ? fallback : typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}
function validCursor(value: unknown): boolean { return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value); }
function optional(value: Record<string, unknown>, key: string, guard: (value: unknown) => boolean): boolean {
  return !Object.hasOwn(value, key) || guard(value[key]);
}
export function parseSessionListRequest(value: unknown): SessionListRequest | undefined {
  if (!object(value) || !only(value, ['schema', 'requestId', 'sourceId', 'limit', 'cursor', 'updatedSinceMs', 'archiveScope', 'includeTitle', 'searchTerm'])
    || value.schema !== SESSION_LIST_REQUEST_SCHEMA || !validSessionId(value.requestId) || !validSessionId(value.sourceId)
    || !optional(value, 'cursor', validCursor) || !optional(value, 'updatedSinceMs', (v) => integer(v, -1, 0, Number.MAX_SAFE_INTEGER) !== undefined && v !== undefined)
    || !optional(value, 'archiveScope', (v) => v === 'active' || v === 'archived' || v === 'all')
    || !optional(value, 'includeTitle', (v) => typeof v === 'boolean')
    || !optional(value, 'searchTerm', (v) => typeof v === 'string' && [...v].length >= 1 && [...v].length <= 128 && !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v))) return undefined;
  const limit = integer(value.limit, 20, 1, 100);
  if (limit === undefined || (Object.hasOwn(value, 'limit') && value.limit === undefined)) return undefined;
  return { schema: SESSION_LIST_REQUEST_SCHEMA, requestId: value.requestId, sourceId: value.sourceId, limit,
    archiveScope: value.archiveScope as SessionListRequest['archiveScope'] ?? 'active', includeTitle: value.includeTitle as boolean | undefined ?? false,
    ...(typeof value.cursor === 'string' ? { cursor: value.cursor } : {}), ...(typeof value.updatedSinceMs === 'number' ? { updatedSinceMs: value.updatedSinceMs } : {}),
    ...(typeof value.searchTerm === 'string' ? { searchTerm: value.searchTerm } : {}) };
}
export function parseReadThreadRequest(value: unknown): ReadThreadRequest | undefined {
  if (!object(value) || !only(value, ['schema', 'requestId', 'session', 'cursor', 'turnLimit', 'maxOutputCharsPerItem', 'includeToolOutput'])
    || value.schema !== READ_THREAD_REQUEST_SCHEMA || !validSessionId(value.requestId) || !validSessionRef(value.session)
    || !optional(value, 'cursor', validCursor) || !optional(value, 'includeToolOutput', (v) => typeof v === 'boolean')) return undefined;
  const turnLimit = integer(value.turnLimit, 5, 1, 50);
  const maxOutputCharsPerItem = integer(value.maxOutputCharsPerItem, 4000, 64, 32000);
  if (turnLimit === undefined || maxOutputCharsPerItem === undefined
    || (Object.hasOwn(value, 'turnLimit') && value.turnLimit === undefined)
    || (Object.hasOwn(value, 'maxOutputCharsPerItem') && value.maxOutputCharsPerItem === undefined)) return undefined;
  return { schema: READ_THREAD_REQUEST_SCHEMA, requestId: value.requestId, session: { ...value.session }, turnLimit, maxOutputCharsPerItem,
    includeToolOutput: value.includeToolOutput as boolean | undefined ?? false, ...(typeof value.cursor === 'string' ? { cursor: value.cursor } : {}) };
}
/** Scalar-safe truncation, including astral characters. */
export function truncateSessionText(value: string, limit: number): { text: string; truncated: boolean } {
  let end = 0; let count = 0;
  for (const scalar of value) { if (count === limit) break; end += scalar.length; count++; }
  return { text: value.slice(0, end), truncated: end < value.length };
}
