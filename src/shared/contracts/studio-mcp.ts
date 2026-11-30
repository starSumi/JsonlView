import { isOpsEvent, isOpsSnapshot, opsKeys, opsNumber, opsRecord, type OpsEvent, type OpsSnapshot } from './mcp-ops';

export const STUDIO_MCP_ACTIONS = ['snapshot', 'refresh', 'detail', 'copy', 'grant', 'revoke', 'inspect'] as const;
export type StudioMcpAction = typeof STUDIO_MCP_ACTIONS[number];
export interface StudioMcpChanged { version: 1; revision: number }
export function isStudioMcpChanged(value: unknown): value is StudioMcpChanged {
  return opsRecord(value) && opsKeys(value, ['version', 'revision']) && value.version === 1 && opsNumber(value.revision);
}
export type StudioMcpRequest =
  | { version: 1; action: Exclude<StudioMcpAction, 'detail'> }
  | { version: 1; action: 'detail'; revision: number; localEventId: string };
export type StudioMcpOutcome = 'accepted' | 'cancelled' | 'denied' | 'busy' | 'failed' | 'copied' | 'unavailable' | 'evicted' | 'resync';
export interface StudioMcpAccess { revision: number; trusted: boolean; grantedCount: number; contentEnabledCount: number }
interface StudioMcpSettlement { version: 1; outcome: StudioMcpOutcome; snapshot: OpsSnapshot; access: StudioMcpAccess }
export type StudioMcpReply =
  | (StudioMcpSettlement & { action: Exclude<StudioMcpAction, 'detail'> })
  | (StudioMcpSettlement & { action: 'detail'; localEventId: string; event: OpsEvent | null });
const eventId = (value: unknown): value is string => typeof value === 'string' && /^event-[1-9][0-9]{0,15}$/u.test(value);
export function isStudioMcpRequest(value: unknown): value is StudioMcpRequest {
  if (!opsRecord(value) || value.version !== 1 || !STUDIO_MCP_ACTIONS.includes(value.action as StudioMcpAction)) return false;
  return value.action === 'detail'
    ? opsKeys(value, ['version', 'action', 'revision', 'localEventId']) && opsNumber(value.revision) && eventId(value.localEventId)
    : opsKeys(value, ['version', 'action']);
}
export function isStudioMcpReply(value: unknown): value is StudioMcpReply {
  if (!opsRecord(value) || value.version !== 1 || !STUDIO_MCP_ACTIONS.includes(value.action as StudioMcpAction)
    || !['accepted', 'cancelled', 'denied', 'busy', 'failed', 'copied', 'unavailable', 'evicted', 'resync'].includes(value.outcome as string)
    || !isOpsSnapshot(value.snapshot) || !opsRecord(value.access) || !opsKeys(value.access, ['revision', 'trusted', 'grantedCount', 'contentEnabledCount'])
    || !opsNumber(value.access.revision) || typeof value.access.trusted !== 'boolean' || !opsNumber(value.access.grantedCount, 10000)
    || !opsNumber(value.access.contentEnabledCount, value.access.grantedCount)) return false;
  return value.action === 'detail'
    ? opsKeys(value, ['version', 'action', 'outcome', 'snapshot', 'access', 'localEventId', 'event']) && eventId(value.localEventId)
      && (value.event === null || (isOpsEvent(value.event) && value.event.localEventId === value.localEventId))
    : opsKeys(value, ['version', 'action', 'outcome', 'snapshot', 'access']);
}
export function studioMcpReplyMatchesRequest(request: StudioMcpRequest, reply: StudioMcpReply): boolean {
  return request.action === reply.action && (request.action !== 'detail'
    || (reply.action === 'detail' && request.localEventId === reply.localEventId
      && (request.revision === reply.snapshot.revision || (reply.outcome === 'resync' && reply.event === null))));
}
export function studioMcpIsObservation(request: StudioMcpRequest): boolean {
  return request.action === 'snapshot' || request.action === 'refresh' || request.action === 'detail';
}
