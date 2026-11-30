import { DEFAULT_HYDRATION_LIMITS } from './hydration-limits';

export type ExecutionPolicyMode = 'production' | 'diagnostic' | 'benchmark';

export interface ExecutionEnginePolicy {
  readonly newlineScanner: 'off' | 'auto' | 'on';
  readonly maxRecordBytes: number;
  readonly pageHydrationMaxBytes: number;
  readonly fullRecordMaxBytes: number;
}

export interface JsonlViewExecutionPolicy {
  readonly engine: ExecutionEnginePolicy;
  readonly policyTrace: boolean;
  readonly telemetrySink: 'noop' | 'otlp-metadata-only';
  readonly deferProfileDetection: boolean;
}

export const EXECUTION_POLICIES: Readonly<Record<ExecutionPolicyMode, JsonlViewExecutionPolicy>> = Object.freeze({
  production: Object.freeze({
    engine: Object.freeze({ ...DEFAULT_HYDRATION_LIMITS, newlineScanner: 'off' }),
    policyTrace: false,
    telemetrySink: 'noop',
    deferProfileDetection: true,
  }),
  diagnostic: Object.freeze({
    engine: Object.freeze({ ...DEFAULT_HYDRATION_LIMITS, newlineScanner: 'auto' }),
    policyTrace: true,
    telemetrySink: 'otlp-metadata-only',
    deferProfileDetection: true,
  }),
  benchmark: Object.freeze({
    engine: Object.freeze({ ...DEFAULT_HYDRATION_LIMITS, newlineScanner: 'on' }),
    policyTrace: false,
    telemetrySink: 'noop',
    deferProfileDetection: false,
  }),
});

export function resolveExecutionPolicy(value: unknown): Readonly<{
  mode: ExecutionPolicyMode;
  policy: JsonlViewExecutionPolicy;
}> {
  const mode = value === 'diagnostic' || value === 'benchmark' ? value : 'production';
  return { mode, policy: EXECUTION_POLICIES[mode] };
}
