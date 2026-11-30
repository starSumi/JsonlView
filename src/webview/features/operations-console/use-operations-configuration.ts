import { useCallback, useEffect, useRef, useState } from 'react';
import { isOperationsConfigurationReply, type OperationsConfigurationRequest } from './operations-config-dto';
import type { OperationsConfigurationReadState } from './operations-console-model';

export interface OperationsConfigurationIdentity {
  readonly documentId: string;
  readonly generation: string;
  readonly epoch?: number;
}

export interface OperationsConfigurationTransport {
  getIdentity(): OperationsConfigurationIdentity | undefined;
  read(payload: OperationsConfigurationRequest): { readonly id: string };
  cancel(requestId: string): void;
}

export interface UseOperationsConfigurationOptions {
  readonly transport: OperationsConfigurationTransport;
  readonly identity: OperationsConfigurationIdentity | undefined;
  readonly active: boolean;
  readonly timeoutMs?: number;
}

export interface OperationsConfigurationActions {
  readonly configuration: OperationsConfigurationReadState;
  readonly refresh: () => void;
  readonly cancel: () => void;
  /** Only the existing protocol client accepts and settles wire messages. */
  readonly receive: (message: unknown) => boolean;
}

interface ConfigurationContext {
  readonly identity: OperationsConfigurationIdentity | undefined;
  readonly active: boolean;
  readonly transport: OperationsConfigurationTransport;
}

/** Mask retained values during the render before lifecycle effects retire them. */
export function configurationForContext(configuration: OperationsConfigurationReadState,
  applied: ConfigurationContext, current: ConfigurationContext): OperationsConfigurationReadState {
  return current.identity !== undefined && applied.identity !== undefined
    && current.active && applied.active && current.transport === applied.transport
    && sameIdentity(applied.identity, current.identity) ? configuration : initialState(current.identity);
}

/** Explicit read lifecycle; transport/correlation and authority remain caller-owned. */
export class OperationsConfigurationController {
  private readonly transport: OperationsConfigurationTransport;
  private readonly publish: (state: OperationsConfigurationReadState) => void;
  private identity: OperationsConfigurationIdentity | undefined;
  private active: boolean;
  private disposed = false;
  private pending: { id: string; timer: ReturnType<typeof setTimeout> } | undefined;
  private readonly timeoutMs: number;

  public constructor(
    transport: OperationsConfigurationTransport,
    publish: (state: OperationsConfigurationReadState) => void,
    identity: OperationsConfigurationIdentity | undefined,
    active: boolean,
    timeoutMs = 5_000,
  ) {
    this.transport = transport;
    this.publish = publish;
    this.identity = identity === undefined ? undefined : { ...identity };
    this.active = active;
    this.timeoutMs = Number.isFinite(timeoutMs) ? Math.min(15_000, Math.max(1_000, timeoutMs)) : 5_000;
  }

  public setContext(identity: OperationsConfigurationIdentity | undefined, active: boolean): void {
    if (this.disposed) return;
    const changed = !sameIdentity(this.identity, identity);
    const deactivated = this.active && !active;
    if (changed || !active) this.stop();
    this.identity = identity === undefined ? undefined : { ...identity };
    this.active = active;
    if (changed || deactivated) this.publish(initialState(identity));
  }

  public refresh(): void {
    if (this.disposed) return;
    this.stop();
    try {
      if (!this.usable()) {
        this.publish({ status: 'unavailable', reason: 'unsupported-host' });
        return;
      }
      const request = this.transport.read({ version: 1 });
      if (typeof request.id !== 'string' || request.id.length === 0 || request.id.length > 256) {
        this.publish({ status: 'error', code: 'request-failed' });
        return;
      }
      const pending: { id: string; timer: ReturnType<typeof setTimeout> } = {
        id: request.id,
        timer: setTimeout(() => {
          if (this.pending !== pending) return;
          this.stop();
          this.publish({ status: 'error', code: 'request-failed' });
        }, this.timeoutMs),
      };
      this.pending = pending;
      if (!this.usable()) {
        this.stop();
        this.publish(initialState(this.identity));
        return;
      }
      this.publish({ status: 'loading' });
    } catch {
      this.stop();
      this.publish({ status: 'error', code: 'request-failed' });
    }
  }

  public cancel(): void {
    if (this.stop() && !this.disposed) this.publish({ status: 'cancelled' });
  }

  public receive(message: unknown): boolean {
    if (this.disposed || this.pending === undefined) return false;
    try {
      if (!this.usable() || typeof message !== 'object' || message === null) return false;
      const value = message as Record<string, unknown>;
      if (value.type !== 'OPERATIONS_CONFIGURATION' && value.type !== 'ERROR') return false;
      if (value.delivery !== 'reply' || value.direction !== 'host-to-webview' || value.requestId !== this.pending.id
        || value.documentId !== this.identity?.documentId || value.generation !== this.identity?.generation
        || value.epoch !== this.identity?.epoch) return false;
      if (value.type === 'OPERATIONS_CONFIGURATION') {
        if (!isOperationsConfigurationReply(value.payload)) {
          this.stop();
          this.publish({ status: 'error', code: 'invalid-response' });
        } else {
          this.finish();
          this.publish({ status: 'ready', snapshot: value.payload.snapshot });
        }
      } else {
        const payload = value.payload;
        const code: unknown = typeof payload === 'object' && payload !== null
          ? Object.getOwnPropertyDescriptor(payload, 'code')?.value : undefined;
        this.finish();
        this.publish(code === 'OPERATIONS_UNAVAILABLE'
          ? { status: 'unavailable', reason: 'host-inspection-not-connected' }
          : { status: 'error', code: code === 'OPERATIONS_INVALID_RESPONSE' ? 'invalid-response' : 'request-failed' });
      }
      return true;
    } catch {
      return false;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private usable(): boolean {
    return this.active && this.identity !== undefined && sameIdentity(this.identity, this.transport.getIdentity());
  }

  private finish(): string | undefined {
    const pending = this.pending;
    this.pending = undefined;
    if (pending !== undefined) clearTimeout(pending.timer);
    return pending?.id;
  }

  private stop(): boolean {
    const id = this.finish();
    if (id === undefined) return false;
    try { this.transport.cancel(id); } catch { /* Local cancellation remains terminal. */ }
    return true;
  }
}

/** Memoize the supplied transport; opening and resuming never initiate a read. */
export function useOperationsConfiguration({ transport, identity, active, timeoutMs }: UseOperationsConfigurationOptions): OperationsConfigurationActions {
  const [configuration, setConfiguration] = useState<OperationsConfigurationReadState>(() => initialState(identity));
  const latest = useRef({ identity, active, transport });
  latest.current = { identity, active, transport };
  const applied = useRef(latest.current);
  const controllerRef = useRef<OperationsConfigurationController | undefined>(undefined);
  useEffect(() => {
    const context = latest.current;
    applied.current = context;
    const controller = new OperationsConfigurationController(transport, setConfiguration, context.identity, context.active, timeoutMs);
    controllerRef.current = controller;
    setConfiguration(initialState(context.identity));
    return () => {
      if (controllerRef.current === controller) controllerRef.current = undefined;
      controller.dispose();
    };
  }, [transport, timeoutMs]);
  useEffect(() => {
    controllerRef.current?.setContext(identity, active);
    applied.current = latest.current;
  }, [identity, active]);
  const refresh = useCallback(() => { controllerRef.current?.refresh(); }, []);
  const cancel = useCallback(() => { controllerRef.current?.cancel(); }, []);
  const receive = useCallback((message: unknown) => controllerRef.current?.receive(message) ?? false, []);
  return { configuration: configurationForContext(configuration, applied.current, latest.current), refresh, cancel, receive };
}

function initialState(identity: OperationsConfigurationIdentity | undefined): OperationsConfigurationReadState {
  return identity === undefined ? { status: 'unavailable', reason: 'unsupported-host' } : { status: 'initial' };
}

function sameIdentity(left: OperationsConfigurationIdentity | undefined, right: OperationsConfigurationIdentity | undefined): boolean {
  return left?.documentId === right?.documentId && left?.generation === right?.generation && left?.epoch === right?.epoch;
}
