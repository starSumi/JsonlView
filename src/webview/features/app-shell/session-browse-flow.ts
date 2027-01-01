import type { StudioSessionsFailureReason, StudioSessionsReply } from '@shared/contracts/studio-sessions';

export type SessionsBrowsePhase = 'connect' | 'attention' | 'enable' | 'refresh';
export type SessionsBrowseKind = 'connect' | 'enable';
export type SessionsBrowseDone = Extract<StudioSessionsReply, { readonly type: 'done' }>;

type SessionsBrowseStep =
  | { readonly type: 'failed'; readonly phase: SessionsBrowsePhase; readonly reason?: StudioSessionsFailureReason }
  | { readonly type: 'select-source'; readonly sourceId: string }
  | { readonly type: 'request'; readonly requestType: 'enable' | 'refresh' }
  | { readonly type: 'list' };

/** Resolve an owned reply. Each shell retains its request identity and applies the effects. */
export function resolveSessionsBrowseStep(
  phase: SessionsBrowsePhase,
  reply: SessionsBrowseDone,
  state: { readonly kind: SessionsBrowseKind; readonly active: boolean; readonly enabled: boolean },
): SessionsBrowseStep {
  if (!state.active || reply.outcome !== 'accepted') {
    return { type: 'failed', phase, ...(reply.reason === undefined ? {} : { reason: reply.reason }) };
  }
  switch (phase) {
    case 'connect':
      return reply.selectedSourceId === undefined
        ? { type: 'failed', phase }
        : { type: 'select-source', sourceId: reply.selectedSourceId };
    case 'attention':
      return { type: 'request', requestType: state.kind === 'enable' || !state.enabled ? 'enable' : 'refresh' };
    case 'enable':
      return { type: 'request', requestType: 'refresh' };
    case 'refresh':
      return { type: 'list' };
  }
}
