import type { RecordPageExecutionTiming } from '../../application';
import {
  createObservabilityEvent,
  type ObservabilityEvent,
  type ObservabilityScalar,
  type QueryOperationDelivery,
  type QueryOperationOutcome,
  type QueryStaleReason,
} from './observability-contract';

export interface QueryObservation {
  readonly sequence: number;
  readonly startedAt: number;
  outcome: QueryOperationOutcome;
  delivery: QueryOperationDelivery;
  rows?: number;
  staleReason?: QueryStaleReason;
  errorName?: string;
  errorCode?: string;
  snapshotRecovery?: 'published' | 'not-published';
  timing?: RecordPageExecutionTiming;
}

export interface QueryObservationHooks {
  /** Local metadata only; observer failures cannot change request behavior. */
  onQueryOperation?: (event: ObservabilityEvent) => void;
}

/** Projects per-controller query observations to the existing Host sink. */
export class QueryObservations {
  private readonly hooks: QueryObservationHooks;
  private sequence = 0;

  constructor(hooks: QueryObservationHooks) {
    this.hooks = hooks;
  }

  begin(): QueryObservation | undefined {
    if (this.hooks.onQueryOperation === undefined || this.sequence === Number.MAX_SAFE_INTEGER) return undefined;
    const observation: QueryObservation = {
      sequence: ++this.sequence, startedAt: performance.now(), outcome: 'failed', delivery: 'skipped',
    };
    this.record('jsonlview.query.started', { stage: 'get_rows', request_seq: observation.sequence });
    return observation;
  }

  finish(observation: QueryObservation, signal: AbortSignal | undefined): void {
    this.record('jsonlview.query.settled', {
      stage: 'get_rows',
      request_seq: observation.sequence,
      outcome: observation.outcome,
      delivery: observation.delivery,
      abort_observed: signal?.aborted ?? false,
      duration_ms: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(performance.now() - observation.startedAt))),
      ...(observation.rows === undefined ? {} : { rows: observation.rows }),
      ...(observation.outcome === 'stale' ? { stale_reason: observation.staleReason! } : {}),
      ...(observation.outcome === 'failed' ? { error_name: observation.errorName ?? 'UnknownError',
        ...(observation.errorCode === undefined ? {} : { error_code: observation.errorCode }),
        ...(observation.snapshotRecovery === undefined ? {} : { snapshot_recovery: observation.snapshotRecovery }) } : {}),
      ...(observation.timing === undefined ? {} : {
        queue_wait_ms: observation.timing.queueWaitMs,
        engine_exec_ms: observation.timing.engineExecMs,
        queue_blocked_by: observation.timing.queueBlockedBy,
        index_work_ms: observation.timing.indexWorkMs,
        read_wait_ms: observation.timing.readWaitMs,
        ...(observation.timing.readCalls === undefined ? {} : { read_calls: observation.timing.readCalls }),
        ...(observation.timing.readBytes === undefined ? {} : { read_bytes: observation.timing.readBytes }),
        ...(observation.timing.readMaxWaitMs === undefined ? {} : { read_max_wait_ms: observation.timing.readMaxWaitMs }),
        parse_ms: observation.timing.parseMs,
        projection_ms: observation.timing.projectionMs,
        snapshot_check_ms: observation.timing.snapshotCheckMs,
      }),
    });
  }

  private record(
    name: 'jsonlview.query.started' | 'jsonlview.query.settled',
    attributes: Readonly<Record<string, ObservabilityScalar>>,
  ): void {
    try {
      const event = createObservabilityEvent(name, attributes);
      if (event !== undefined) this.hooks.onQueryOperation?.(event);
    } catch {
      // Logging is synchronous, bounded and best-effort; never affect a request.
    }
  }
}
