import type { StudioSessionProvider, StudioSessionScope, StudioSessionsFailureReason, StudioSessionsRequest } from '@shared/contracts/studio-sessions';
import { resolveSessionsBrowseStep, type SessionsBrowseDone, type SessionsBrowseKind, type SessionsBrowsePhase } from './session-browse-flow';
import type { SessionBrowseFailurePhase } from './session-browse-status';

export interface SessionsBrowseFlow {
  readonly id: number;
  readonly kind: SessionsBrowseKind;
  readonly phase: SessionsBrowsePhase;
  readonly generation: string;
  readonly revision: number;
  readonly scope: StudioSessionScope;
  readonly authorizationPending: boolean;
  readonly providerId: StudioSessionProvider;
  readonly operationId: string;
}

export interface SessionsBrowseCurrent {
  readonly generation: string;
  readonly revision: number;
  readonly scope: StudioSessionScope;
  readonly enabled: boolean;
  readonly active: boolean;
}

type SessionsBrowseTransition =
  | { readonly type: 'ignore' }
  | { readonly type: 'retire' }
  | { readonly type: 'failed'; readonly phase: SessionsBrowsePhase; readonly reason?: StudioSessionsFailureReason }
  | { readonly type: 'attention'; readonly flow: SessionsBrowseFlow; readonly scope: StudioSessionScope }
  | { readonly type: 'request'; readonly flow: SessionsBrowseFlow; readonly requestType: 'connect' | 'enable' | 'refresh' }
  | { readonly type: 'list'; readonly scope: StudioSessionScope; readonly revision: number };

export interface SessionsBrowseCoordinatorPort {
  current(): SessionsBrowseCurrent;
  send(requestType: SessionsBrowsePhase, flow: SessionsBrowseFlow): void;
  selectScope(scope: StudioSessionScope, revision: number): void;
  list(scope: StudioSessionScope, revision: number): void;
  fail(flow: SessionsBrowseFlow, phase: SessionBrowseFailurePhase, reason?: StudioSessionsFailureReason): void;
}

export function sameScope(left: StudioSessionScope, right: StudioSessionScope): boolean {
  return left.provider === right.provider && left.sourceId === right.sourceId && left.sort === right.sort;
}

export function createSessionsBrowseFlow(id: number, kind: SessionsBrowseKind, generation: string,
  revision: number, scope: StudioSessionScope, providerId: StudioSessionProvider = 'codex', operationId = createOperationId()): SessionsBrowseFlow {
  return { id, kind, phase: 'attention', generation, revision, scope, authorizationPending: kind === 'connect', providerId, operationId };
}

export function createOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
}

export function createSessionsBrowseRequest(requestType: SessionsBrowsePhase, flow: SessionsBrowseFlow): StudioSessionsRequest {
  const identity = { version: 1 as const, revision: flow.revision, scope: flow.scope };
  if (requestType === 'attention') return { ...identity, type: 'attention', active: true };
  if (requestType === 'connect') return { ...identity, type: 'connect', providerId: flow.providerId, operationId: flow.operationId };
  return { ...identity, type: requestType };
}

export function resolveSessionsBrowseFlowReply(flow: SessionsBrowseFlow, requestType: SessionsBrowsePhase,
  reply: SessionsBrowseDone, current: SessionsBrowseCurrent): SessionsBrowseTransition {
  if (flow.generation !== current.generation || flow.revision !== current.revision || !sameScope(flow.scope, current.scope)) {
    return { type: 'retire' };
  }
  if (requestType !== flow.phase || reply.revision !== flow.revision) return { type: 'ignore' };
  const step = resolveSessionsBrowseStep(flow.phase, reply, {
    kind: flow.kind, active: current.active, enabled: current.enabled,
  });
  switch (step.type) {
    case 'failed':
      return step;
    case 'select-source': {
      const scope: StudioSessionScope = { provider: 'all', sourceId: step.sourceId, sort: flow.scope.sort };
      return { type: 'attention', scope, flow: { ...flow, phase: 'attention', revision: flow.revision + 1, scope, authorizationPending: false } };
    }
    case 'request': {
      const next = flow.phase === 'attention' && flow.authorizationPending ? 'connect' : step.requestType;
      return { type: 'request', requestType: next, flow: { ...flow, phase: next } };
    }
    case 'list':
      return { type: 'list', scope: flow.scope, revision: flow.revision };
  }
}

export class SessionsBrowseCoordinator {
  private flow: SessionsBrowseFlow | undefined;
  private readonly port: SessionsBrowseCoordinatorPort;

  constructor(port: SessionsBrowseCoordinatorPort) {
    this.port = port;
  }

  get currentFlow(): SessionsBrowseFlow | undefined { return this.flow; }

  begin(flow: SessionsBrowseFlow): void {
    this.flow = flow;
    this.port.send(flow.phase, flow);
  }

  retire(): void {
    this.flow = undefined;
  }

  receive(flowId: number, requestType: SessionsBrowsePhase, reply: SessionsBrowseDone, failurePhase?: SessionBrowseFailurePhase): void {
    const flow = this.flow;
    if (flow === undefined || flow.id !== flowId) return;
    const transition = resolveSessionsBrowseFlowReply(flow, requestType, reply, this.port.current());
    if (transition.type === 'ignore') return;
    if (transition.type === 'retire') {
      this.flow = undefined;
      return;
    }
    if (transition.type === 'failed') {
      this.flow = undefined;
      if (transition.reason === undefined) this.port.fail(flow, failurePhase ?? transition.phase);
      else this.port.fail(flow, failurePhase ?? transition.phase, transition.reason);
      return;
    }
    if (transition.type === 'attention') {
      this.flow = transition.flow;
      this.port.selectScope(transition.scope, transition.flow.revision);
      this.port.send('attention', transition.flow);
      return;
    }
    if (transition.type === 'request') {
      this.flow = transition.flow;
      this.port.send(transition.requestType, transition.flow);
      return;
    }
    this.flow = undefined;
    this.port.list(transition.scope, transition.revision);
  }
}
