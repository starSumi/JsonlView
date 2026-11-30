import {
  isOpsEventInput, isOpsRuntimeObservation, MCP_OPS_DIAGNOSTIC_BYTES, MCP_OPS_FRESHNESS_MS, MCP_OPS_PAGE_LIMIT,
  MCP_OPS_RING_LIMIT, MCP_OPS_SCHEMA, type OpsEvent, type OpsRuntimeObservation, type OpsSnapshot,
} from '@shared/contracts/mcp-ops';

export interface OpsStoreChange { revision: number; event: OpsEvent | null }
/** Process-local observation only. It owns no runtime, source handles, timers or disk state. */
export class OpsStore {
  private readonly now: () => number;
  private observation: OpsRuntimeObservation = {
    lifecycleOwner: 'stdio-client', runtimeState: 'unknown', transport: 'stdio', protocolVersions: [], toolNames: [],
    limits: { maxConcurrency: 0, maxQueuedRequests: 0, budgetMs: 0, maxInputLineBytes: 0, maxResponseBytes: 0, maxToolArgumentBytes: 0 },
    sourceGrants: { count: 0, contentEnabledCount: 0, pathDisclosure: 'never' }, active: 0, queued: 0,
  };
  private observedMs: number | null = null;
  private revision = 0;
  private sequence = 0;
  private events: OpsEvent[] = [];
  private counters = { completed: 0, partial: 0, denied: 0, failed: 0 };
  private observerFailed = false;
  private disposed = false;
  private readonly listeners = new Set<(change: OpsStoreChange) => void>();

  constructor(options: { now?: () => number } = {}) { this.now = options.now ?? Date.now; }

  observeRuntime(value: unknown): boolean {
    if (this.disposed || !isOpsRuntimeObservation(value)) return false;
    this.observation = structuredClone(value);
    if (value.lifecycleOwner !== 'extension-host') this.observation.runtimeState = 'unknown';
    this.observedMs = value.lifecycleOwner === 'extension-host' ? this.time() : null;
    this.observerFailed = false;
    this.publish(null);
    return true;
  }

  recordEvent(value: unknown): boolean {
    if (this.disposed || this.observation.lifecycleOwner !== 'extension-host' || !isOpsEventInput(value)) return false;
    const time = this.time();
    const event: OpsEvent = { ...value, localEventId: `event-${++this.sequence}`, observedAt: new Date(time).toISOString() };
    this.events.push(event);
    if (this.events.length > MCP_OPS_RING_LIMIT) this.events.shift();
    const key = value.status === 'complete' ? 'completed' : value.status;
    if (key !== 'cancelled') this.counters[key] = Math.min(Number.MAX_SAFE_INTEGER, this.counters[key] + 1);
    this.observedMs = time;
    this.observerFailed = false;
    this.publish(event);
    return true;
  }

  /** The lifecycle owner reports a failed observation, without forwarding an error body. */
  markUnknown(): void {
    if (this.disposed) return;
    this.observerFailed = true;
    this.publish(null);
  }

  snapshot(): OpsSnapshot {
    const owned = this.observation.lifecycleOwner === 'extension-host';
    const stale = this.observedMs !== null && this.time() - this.observedMs > MCP_OPS_FRESHNESS_MS;
    const availability = !owned ? (this.observation.lifecycleOwner === 'stdio-client' ? 'not-owned' : 'unknown')
      : this.observerFailed ? 'unknown' : stale ? 'stale' : this.observation.runtimeState === 'unknown' ? 'unknown' : 'known';
    const durations = this.events.map(event => event.durationMs).sort((a, b) => a - b);
    const { active, queued, ...runtime } = structuredClone(this.observation);
    return {
      ...runtime, schema: MCP_OPS_SCHEMA, origin: 'runtime-observation', revision: this.revision,
      observedAt: this.observedMs === null ? null : new Date(this.observedMs).toISOString(), availability,
      runtimeState: this.observerFailed ? 'unknown' : runtime.runtimeState, serverAlias: 'local-mcp', resourceTemplates: [],
      activity: { ...this.counters, active, queued, p95DurationMs: durations.length >= 20 ? durations[Math.ceil(durations.length * 0.95) - 1] ?? null : null },
      recentEvents: this.events.slice(-MCP_OPS_PAGE_LIMIT).reverse().map(event => ({ ...event })),
    };
  }

  eventDetail(localEventId: string): OpsEvent | null {
    if (this.disposed) return null;
    const event = this.events.find(item => item.localEventId === localEventId);
    return event === undefined ? null : { ...event };
  }

  diagnostics(): string {
    const snapshot = this.snapshot();
    // Trim complete oldest events only; never truncate serialized JSON.
    let encoded = JSON.stringify(snapshot, null, 2);
    while (Buffer.byteLength(encoded, 'utf8') > MCP_OPS_DIAGNOSTIC_BYTES && snapshot.recentEvents.length > 0) {
      snapshot.recentEvents.pop();
      encoded = JSON.stringify(snapshot, null, 2);
    }
    return encoded;
  }

  subscribe(listener: (change: OpsStoreChange) => void): { dispose(): void } {
    if (!this.disposed) this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  dispose(): void {
    this.disposed = true;
    this.events = [];
    this.listeners.clear();
    this.observedMs = null;
    this.observation = { ...this.observation, runtimeState: 'unknown', lifecycleOwner: 'unknown', toolNames: [], protocolVersions: [], active: 0, queued: 0,
      sourceGrants: { count: 0, contentEnabledCount: 0, pathDisclosure: 'never' } };
    this.counters = { completed: 0, partial: 0, denied: 0, failed: 0 };
  }

  private time(): number {
    const value = this.now();
    return Number.isFinite(value) && value >= 0 && value <= 8_640_000_000_000_000 ? value : 0;
  }

  private publish(event: OpsEvent | null): void {
    this.revision++;
    for (const listener of this.listeners) {
      try { listener({ revision: this.revision, event: event === null ? null : { ...event } }); }
      catch { /* An observer cannot change an MCP operation outcome. */ }
    }
  }
}
