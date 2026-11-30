import { isStudioSessionsChangeReasonText, isStudioSessionsReply, isStudioSessionsRequest, type StudioSessionsReply, type StudioSessionsRequest } from './studio-sessions';

export const SESSIONS_WORKBENCH_PROTOCOL_VERSION = 1 as const;

export interface SessionsWorkbenchRequestMessage {
  readonly type: 'SESSIONS_WORKBENCH_REQUEST';
  readonly protocolVersion: typeof SESSIONS_WORKBENCH_PROTOCOL_VERSION;
  readonly generation: string;
  readonly requestId: string;
  readonly payload: StudioSessionsRequest;
}

export interface SessionsWorkbenchReplyMessage {
  readonly type: 'SESSIONS_WORKBENCH_REPLY';
  readonly protocolVersion: typeof SESSIONS_WORKBENCH_PROTOCOL_VERSION;
  readonly generation: string;
  readonly requestId: string;
  readonly payload: StudioSessionsReply;
}

export interface SessionsWorkbenchCancelMessage {
  readonly type: 'SESSIONS_WORKBENCH_CANCEL';
  readonly protocolVersion: typeof SESSIONS_WORKBENCH_PROTOCOL_VERSION;
  readonly generation: string;
  readonly requestId: string;
}

export function createSessionsWorkbenchCancelMessage(generation: string, requestId: string): SessionsWorkbenchCancelMessage {
  return { type: 'SESSIONS_WORKBENCH_CANCEL', protocolVersion: SESSIONS_WORKBENCH_PROTOCOL_VERSION, generation, requestId };
}

export function isSessionsWorkbenchCancelMessage(value: unknown): value is SessionsWorkbenchCancelMessage {
  return record(value) && Object.keys(value).length === 4 && value.type === 'SESSIONS_WORKBENCH_CANCEL'
    && value.protocolVersion === SESSIONS_WORKBENCH_PROTOCOL_VERSION
    && typeof value.generation === 'string' && /^[a-f0-9]{32}$/u.test(value.generation)
    && typeof value.requestId === 'string' && value.requestId.length > 0 && value.requestId.length <= 128;
}

export interface SessionsWorkbenchStateMessage {
  readonly type: 'SESSIONS_WORKBENCH_STATE';
  readonly protocolVersion: typeof SESSIONS_WORKBENCH_PROTOCOL_VERSION;
  readonly generation: string;
  readonly active: boolean;
  readonly visible: boolean;
}

export interface SessionsWorkbenchChangedMessage {
  readonly type: 'SESSIONS_WORKBENCH_CHANGED';
  readonly protocolVersion: typeof SESSIONS_WORKBENCH_PROTOCOL_VERSION;
  readonly generation: string;
  readonly reason?: string;
}

export function isSessionsWorkbenchChangedMessage(value: unknown): value is SessionsWorkbenchChangedMessage {
  return record(value) && Object.keys(value).length === ('reason' in value ? 4 : 3) && value.type === 'SESSIONS_WORKBENCH_CHANGED'
    && value.protocolVersion === SESSIONS_WORKBENCH_PROTOCOL_VERSION
    && (!('reason' in value) || isStudioSessionsChangeReasonText(value.reason))
    && typeof value.generation === 'string' && /^[a-f0-9]{32}$/u.test(value.generation);
}

export function createSessionsWorkbenchRequestMessage(
  generation: string,
  requestId: string,
  payload: StudioSessionsRequest,
): SessionsWorkbenchRequestMessage {
  return { type: 'SESSIONS_WORKBENCH_REQUEST', protocolVersion: SESSIONS_WORKBENCH_PROTOCOL_VERSION, generation, requestId, payload };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isSessionsWorkbenchRequestMessage(value: unknown): value is SessionsWorkbenchRequestMessage {
  return record(value) && Object.keys(value).length === 5
    && value.type === 'SESSIONS_WORKBENCH_REQUEST'
    && value.protocolVersion === SESSIONS_WORKBENCH_PROTOCOL_VERSION
    && typeof value.generation === 'string' && /^[a-f0-9]{32}$/u.test(value.generation)
    && typeof value.requestId === 'string' && value.requestId.length > 0 && value.requestId.length <= 128
    && isStudioSessionsRequest(value.payload);
}

export function isSessionsWorkbenchReplyMessage(value: unknown): value is SessionsWorkbenchReplyMessage {
  return record(value) && Object.keys(value).length === 5
    && value.type === 'SESSIONS_WORKBENCH_REPLY'
    && value.protocolVersion === SESSIONS_WORKBENCH_PROTOCOL_VERSION
    && typeof value.generation === 'string' && /^[a-f0-9]{32}$/u.test(value.generation)
    && typeof value.requestId === 'string' && value.requestId.length > 0 && value.requestId.length <= 128
    && isStudioSessionsReply(value.payload);
}

export function isSessionsWorkbenchStateMessage(value: unknown): value is SessionsWorkbenchStateMessage {
  return record(value) && Object.keys(value).length === 5
    && value.type === 'SESSIONS_WORKBENCH_STATE'
    && value.protocolVersion === SESSIONS_WORKBENCH_PROTOCOL_VERSION
    && typeof value.generation === 'string' && /^[a-f0-9]{32}$/u.test(value.generation)
    && typeof value.active === 'boolean' && typeof value.visible === 'boolean';
}
