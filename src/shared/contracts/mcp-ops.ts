import type { ProtocolEnvelope } from './envelope';

export const MCP_OPS_SCHEMA = 'jsonlview.mcp-ops.view-model.v1' as const;
export const MCP_OPS_MESSAGE_SCHEMA = 'jsonlview.mcp-ops.message.v1' as const;
export const MCP_OPS_DOCUMENT_ID = 'jsonlview-mcp-ops';
export const MCP_OPS_RING_LIMIT = 500;
export const MCP_OPS_PAGE_LIMIT = 100;
export const MCP_OPS_FRESHNESS_MS = 15_000;
export const MCP_OPS_DIAGNOSTIC_BYTES: number = 64 * 1024;
export const MCP_OPS_TOOLS = [
  'jsonlview_query_records', 'jsonlview_query_trajectory_slice', 'jsonlview_list_threads', 'jsonlview_read_thread',
] as const;
export const MCP_OPS_PROTOCOLS = ['2026-07-28', '2025-11-25', '2025-06-18'] as const;
export const MCP_OPS_STATUSES = ['complete', 'partial', 'denied', 'failed', 'cancelled'] as const;
export const MCP_OPS_ERRORS = [
  'INVALID_ARGUMENT', 'SOURCE_NOT_AUTHORIZED', 'UNSUPPORTED_PROVIDER', 'SOURCE_UNAVAILABLE', 'SOURCE_CHANGED',
  'STALE_CURSOR', 'BUDGET_EXCEEDED', 'RECORD_TOO_LARGE', 'CANCELLED', 'SERVER_BUSY', 'INTERNAL',
] as const;
export type OpsToolName = typeof MCP_OPS_TOOLS[number];
export type OpsStatus = typeof MCP_OPS_STATUSES[number];
export type OpsError = typeof MCP_OPS_ERRORS[number];
export type OpsAvailability = 'known' | 'stale' | 'not-owned' | 'unavailable' | 'unknown';
export type OpsRuntimeState = 'starting' | 'ready' | 'stopping' | 'stopped' | 'degraded' | 'unknown';
export interface OpsLimits {
  maxConcurrency: number;
  maxQueuedRequests: number;
  budgetMs: number;
  maxInputLineBytes: number;
  maxResponseBytes: number;
  maxToolArgumentBytes: number;
}
export interface OpsSourceGrants { count: number; contentEnabledCount: number; pathDisclosure: 'never' }
export interface OpsEventInput {
  toolName: OpsToolName;
  status: OpsStatus;
  durationMs: number;
  bytesReturned: number;
  errorCode: OpsError | null;
}
export interface OpsEvent extends OpsEventInput { localEventId: string; observedAt: string }
export interface OpsRuntimeObservation {
  lifecycleOwner: 'extension-host' | 'stdio-client' | 'unknown';
  runtimeState: OpsRuntimeState;
  transport: 'stdio' | 'none' | 'unknown';
  protocolVersions: Array<typeof MCP_OPS_PROTOCOLS[number]>;
  toolNames: OpsToolName[];
  limits: OpsLimits;
  sourceGrants: OpsSourceGrants;
  active: number;
  queued: number;
}
export interface OpsSnapshot extends Omit<OpsRuntimeObservation, 'active' | 'queued'> {
  schema: typeof MCP_OPS_SCHEMA;
  origin: 'runtime-observation';
  revision: number;
  observedAt: string | null;
  availability: OpsAvailability;
  serverAlias: 'local-mcp';
  resourceTemplates: [];
  activity: {
    completed: number; partial: number; denied: number; failed: number;
    active: number; queued: number; p95DurationMs: number | null;
  };
  recentEvents: OpsEvent[];
}
type OpsPayload = { schema: typeof MCP_OPS_MESSAGE_SCHEMA };
export type OpsRequest =
  | ProtocolEnvelope<'MCP_OPS_GET_SNAPSHOT', OpsPayload & { knownRevision?: number }>
  | ProtocolEnvelope<'MCP_OPS_REFRESH' | 'MCP_OPS_COPY_DIAGNOSTICS', OpsPayload>
  | ProtocolEnvelope<'MCP_OPS_GET_EVENT_DETAIL', OpsPayload & { localEventId: string }>;
export type OpsReply =
  | ProtocolEnvelope<'MCP_OPS_SNAPSHOT', OpsPayload & { snapshot: OpsSnapshot }>
  | ProtocolEnvelope<'MCP_OPS_EVENT_DETAIL', OpsPayload & { revision: number; localEventId: string; event: OpsEvent | null }>
  | ProtocolEnvelope<'MCP_OPS_DIAGNOSTICS_COPIED', OpsPayload & { status: 'copied' | 'unavailable' }>;
export type OpsPush = ProtocolEnvelope<'MCP_OPS_EVENT', OpsPayload & { revision: number; event: OpsEvent | null }>;

/** Self-contained guard factory is shared by the Host and the nonce-protected client. */
export interface McpOpsGuards {
  opsRecord(value: unknown): value is Record<string, unknown>;
  opsKeys(value: Record<string, unknown>, required: readonly string[], optional?: readonly string[]): boolean;
  opsNumber(value: unknown, max?: number, integer?: boolean): value is number;
  isOpsLimits(value: unknown): value is OpsLimits;
  isOpsSourceGrants(value: unknown): value is OpsSourceGrants;
  isOpsRuntimeObservation(value: unknown): value is OpsRuntimeObservation;
  isOpsEventInput(value: unknown): value is OpsEventInput;
  isOpsEvent(value: unknown): value is OpsEvent;
  isOpsSnapshot(value: unknown): value is OpsSnapshot;
  isOpsRequest(value: unknown): value is OpsRequest;
  isOpsHostMessage(value: unknown): value is OpsReply | OpsPush;
}
export function createMcpOpsGuards(): McpOpsGuards {
const MCP_OPS_SCHEMA = 'jsonlview.mcp-ops.view-model.v1';
const MCP_OPS_MESSAGE_SCHEMA = 'jsonlview.mcp-ops.message.v1';
const MCP_OPS_DOCUMENT_ID = 'jsonlview-mcp-ops';
const MCP_OPS_PAGE_LIMIT = 100;
const MCP_OPS_TOOLS = ['jsonlview_query_records', 'jsonlview_query_trajectory_slice', 'jsonlview_list_threads', 'jsonlview_read_thread'];
const MCP_OPS_PROTOCOLS = ['2026-07-28', '2025-11-25', '2025-06-18'];
const MCP_OPS_STATUSES = ['complete', 'partial', 'denied', 'failed', 'cancelled'];
const MCP_OPS_ERRORS = ['INVALID_ARGUMENT', 'SOURCE_NOT_AUTHORIZED', 'UNSUPPORTED_PROVIDER', 'SOURCE_UNAVAILABLE', 'SOURCE_CHANGED', 'STALE_CURSOR', 'BUDGET_EXCEEDED', 'RECORD_TOO_LARGE', 'CANCELLED', 'SERVER_BUSY', 'INTERNAL'];
function opsRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function opsKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
function opsNumber(value: unknown, max: number = Number.MAX_SAFE_INTEGER, integer: boolean = true): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max && (!integer || Number.isSafeInteger(value));
}
function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && values.includes(value as T);
}
function uniqueMembers(values: readonly string[], value: unknown): boolean {
  return Array.isArray(value) && value.length <= values.length && new Set(value).size === value.length && value.every(item => member(values, item));
}
function isOpsLimits(value: unknown): value is OpsLimits {
  return opsRecord(value) && opsKeys(value, ['maxConcurrency', 'maxQueuedRequests', 'budgetMs', 'maxInputLineBytes', 'maxResponseBytes', 'maxToolArgumentBytes'])
    && opsNumber(value.maxConcurrency, 8) && opsNumber(value.maxQueuedRequests, 256) && opsNumber(value.budgetMs, 60_000)
    && opsNumber(value.maxInputLineBytes, 16_777_216) && opsNumber(value.maxResponseBytes, 16_777_216) && opsNumber(value.maxToolArgumentBytes, 1_048_576);
}
function isOpsSourceGrants(value: unknown): value is OpsSourceGrants {
  return opsRecord(value) && opsKeys(value, ['count', 'contentEnabledCount', 'pathDisclosure'])
    && opsNumber(value.count, 10_000) && opsNumber(value.contentEnabledCount, value.count) && value.pathDisclosure === 'never';
}
function isOpsRuntimeObservation(value: unknown): value is OpsRuntimeObservation {
  return opsRecord(value) && opsKeys(value, ['lifecycleOwner', 'runtimeState', 'transport', 'protocolVersions', 'toolNames', 'limits', 'sourceGrants', 'active', 'queued'])
    && member(['extension-host', 'stdio-client', 'unknown'], value.lifecycleOwner)
    && member(['starting', 'ready', 'stopping', 'stopped', 'degraded', 'unknown'], value.runtimeState)
    && member(['stdio', 'none', 'unknown'], value.transport)
    && uniqueMembers(MCP_OPS_PROTOCOLS, value.protocolVersions) && uniqueMembers(MCP_OPS_TOOLS, value.toolNames)
    && isOpsLimits(value.limits) && isOpsSourceGrants(value.sourceGrants)
    && opsNumber(value.active, value.limits.maxConcurrency) && opsNumber(value.queued, value.limits.maxQueuedRequests);
}
function isOpsEventInput(value: unknown): value is OpsEventInput {
  return opsRecord(value) && opsKeys(value, ['toolName', 'status', 'durationMs', 'bytesReturned', 'errorCode'])
    && member(MCP_OPS_TOOLS, value.toolName) && member(MCP_OPS_STATUSES, value.status)
    && opsNumber(value.durationMs, 3_600_000, false) && opsNumber(value.bytesReturned, 16_777_216)
    && (value.errorCode === null || member(MCP_OPS_ERRORS, value.errorCode));
}
function isOpsEvent(value: unknown): value is OpsEvent {
  if (!opsRecord(value) || !opsKeys(value, ['toolName', 'status', 'durationMs', 'bytesReturned', 'errorCode', 'localEventId', 'observedAt'])) return false;
  const { localEventId, observedAt, ...input } = value;
  return isOpsEventInput(input) && typeof localEventId === 'string' && /^event-[1-9][0-9]{0,15}$/u.test(localEventId)
    && typeof observedAt === 'string' && isOpsTimestamp(observedAt);
}
function isOpsTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value));
}
function isOpsSnapshot(value: unknown): value is OpsSnapshot {
  if (!opsRecord(value) || !opsKeys(value, ['schema', 'origin', 'revision', 'observedAt', 'availability', 'lifecycleOwner', 'runtimeState', 'transport', 'serverAlias', 'protocolVersions', 'toolNames', 'resourceTemplates', 'limits', 'activity', 'sourceGrants', 'recentEvents'])) return false;
  const activity = value.activity;
  if (!opsRecord(activity) || !opsKeys(activity, ['completed', 'partial', 'denied', 'failed', 'active', 'queued', 'p95DurationMs'])) return false;
  const runtime = { lifecycleOwner: value.lifecycleOwner, runtimeState: value.runtimeState, transport: value.transport, protocolVersions: value.protocolVersions, toolNames: value.toolNames, limits: value.limits, sourceGrants: value.sourceGrants, active: activity.active, queued: activity.queued };
  return value.schema === MCP_OPS_SCHEMA && value.origin === 'runtime-observation' && opsNumber(value.revision)
    && (value.observedAt === null || isOpsTimestamp(value.observedAt))
    && member(['known', 'stale', 'not-owned', 'unavailable', 'unknown'], value.availability)
    && value.serverAlias === 'local-mcp' && Array.isArray(value.resourceTemplates) && value.resourceTemplates.length === 0
    && isOpsRuntimeObservation(runtime) && ['completed', 'partial', 'denied', 'failed'].every(key => opsNumber(activity[key]))
    && (activity.p95DurationMs === null || opsNumber(activity.p95DurationMs, 3_600_000, false))
    && Array.isArray(value.recentEvents) && value.recentEvents.length <= MCP_OPS_PAGE_LIMIT && value.recentEvents.every(isOpsEvent)
    && (value.lifecycleOwner === 'extension-host' || (value.runtimeState === 'unknown' && value.availability !== 'known'));
}
function isOpsEnvelope(value: unknown): value is ProtocolEnvelope<string, Record<string, unknown>> {
  return opsRecord(value) && opsKeys(value, ['protocolVersion', 'direction', 'delivery', 'type', 'documentId', 'generation', 'requestId', 'payload'])
    && value.protocolVersion === 1 && value.documentId === MCP_OPS_DOCUMENT_ID
    && typeof value.generation === 'string' && /^[a-f0-9]{32}$/u.test(value.generation)
    && opsRecord(value.payload) && value.payload.schema === MCP_OPS_MESSAGE_SCHEMA;
}
function isOpsRequest(value: unknown): value is OpsRequest {
  if (!isOpsEnvelope(value) || value.direction !== 'webview-to-host' || value.delivery !== 'request'
    || typeof value.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value.requestId)) return false;
  if (value.type === 'MCP_OPS_GET_SNAPSHOT') return opsKeys(value.payload, ['schema'], ['knownRevision']) && (value.payload.knownRevision === undefined || opsNumber(value.payload.knownRevision));
  if (value.type === 'MCP_OPS_REFRESH' || value.type === 'MCP_OPS_COPY_DIAGNOSTICS') return opsKeys(value.payload, ['schema']);
  return value.type === 'MCP_OPS_GET_EVENT_DETAIL' && opsKeys(value.payload, ['schema', 'localEventId'])
    && typeof value.payload.localEventId === 'string' && /^event-[1-9][0-9]{0,15}$/u.test(value.payload.localEventId);
}
function isOpsHostMessage(value: unknown): value is OpsReply | OpsPush {
  if (!isOpsEnvelope(value) || value.direction !== 'host-to-webview') return false;
  if (value.type === 'MCP_OPS_EVENT') return value.delivery === 'broadcast' && value.requestId === ''
    && opsKeys(value.payload, ['schema', 'revision', 'event']) && opsNumber(value.payload.revision) && (value.payload.event === null || isOpsEvent(value.payload.event));
  if (value.delivery !== 'reply' || typeof value.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value.requestId)) return false;
  if (value.type === 'MCP_OPS_SNAPSHOT') return opsKeys(value.payload, ['schema', 'snapshot']) && isOpsSnapshot(value.payload.snapshot);
  if (value.type === 'MCP_OPS_EVENT_DETAIL') return opsKeys(value.payload, ['schema', 'revision', 'localEventId', 'event'])
    && opsNumber(value.payload.revision) && typeof value.payload.localEventId === 'string' && /^event-[1-9][0-9]{0,15}$/u.test(value.payload.localEventId)
    && (value.payload.event === null || (isOpsEvent(value.payload.event) && value.payload.event.localEventId === value.payload.localEventId));
  return value.type === 'MCP_OPS_DIAGNOSTICS_COPIED' && opsKeys(value.payload, ['schema', 'status']) && member(['copied', 'unavailable'], value.payload.status);
}
return { opsRecord, opsKeys, opsNumber, isOpsLimits, isOpsSourceGrants, isOpsRuntimeObservation, isOpsEventInput, isOpsEvent, isOpsSnapshot, isOpsRequest, isOpsHostMessage };
}

const guards: McpOpsGuards = createMcpOpsGuards();
export const opsRecord: McpOpsGuards['opsRecord'] = guards.opsRecord;
export const opsKeys: McpOpsGuards['opsKeys'] = guards.opsKeys;
export const opsNumber: McpOpsGuards['opsNumber'] = guards.opsNumber;
export const isOpsLimits: McpOpsGuards['isOpsLimits'] = guards.isOpsLimits;
export const isOpsSourceGrants: McpOpsGuards['isOpsSourceGrants'] = guards.isOpsSourceGrants;
export const isOpsRuntimeObservation: McpOpsGuards['isOpsRuntimeObservation'] = guards.isOpsRuntimeObservation;
export const isOpsEventInput: McpOpsGuards['isOpsEventInput'] = guards.isOpsEventInput;
export const isOpsEvent: McpOpsGuards['isOpsEvent'] = guards.isOpsEvent;
export const isOpsSnapshot: McpOpsGuards['isOpsSnapshot'] = guards.isOpsSnapshot;
export const isOpsRequest: McpOpsGuards['isOpsRequest'] = guards.isOpsRequest;
export const isOpsHostMessage: McpOpsGuards['isOpsHostMessage'] = guards.isOpsHostMessage;
