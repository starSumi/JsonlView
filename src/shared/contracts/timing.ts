import type { FieldPath } from './record';

/** Bounds apply to the optional metadata, never to the physical source row. */
export const TIMING_LIMITS_V1 = {
  decimalDigits: 24,
  evidencePaths: 8,
  fieldPathDepth: 32,
  metadataUtf8Bytes: 2048,
} as const;

export type UnixNanoseconds = string;
export type DurationNanoseconds = string;
export type TimingScopeV1 = 'operation' | 'turn' | 'event';
export type TimingMetricV1 = 'at' | 'start' | 'end' | 'duration' | 'ttft' | 'decoding';
export type SourceTimeUnitV1 = 'unix-ns' | 'unix-ms' | 'iso8601' | 'ns' | 'ms' | 's';

export interface TimingFieldEvidenceV1 {
  readonly metric: TimingMetricV1;
  readonly path: FieldPath;
  readonly unit: SourceTimeUnitV1;
}

export type ExplicitIntervalBasisV1 =
  | 'source-start-end'
  | 'source-start-duration'
  | 'source-end-duration';

export type TimingMeasurementV1 =
  | {
      readonly kind: 'point';
      readonly clock: 'unix';
      readonly atUnixNs: UnixNanoseconds;
      readonly role: 'event' | 'operation-start' | 'operation-end';
      /** A duration without a confirmed endpoint relationship stays unanchored. */
      readonly durationNs?: DurationNanoseconds;
    }
  | {
      readonly kind: 'interval';
      readonly clock: 'unix';
      readonly startUnixNs: UnixNanoseconds;
      readonly endUnixNs: UnixNanoseconds;
      readonly durationNs: DurationNanoseconds;
      readonly basis: ExplicitIntervalBasisV1;
    }
  | { readonly kind: 'duration-only'; readonly durationNs: DurationNanoseconds };

export interface ModelTimingPhasesV1 {
  readonly origin: 'request-start' | 'step-start';
  readonly ttftNs: DurationNanoseconds;
  readonly decodingNs: DurationNanoseconds;
}

/** Internal additive Profile metadata; it does not change the IPC version. */
export interface AgentTimingProjectionV1 {
  readonly version: 1;
  readonly scope: TimingScopeV1;
  readonly measurement: TimingMeasurementV1;
  readonly evidence: readonly TimingFieldEvidenceV1[];
  /** Only a producer with verified model-operation semantics may supply phases. */
  readonly phases?: ModelTimingPhasesV1;
}

const ABSOLUTE_UNITS = new Set<unknown>(['unix-ns', 'unix-ms', 'iso8601']);
const DURATION_UNITS = new Set<unknown>(['ns', 'ms', 's']);
const ABSOLUTE_METRICS = new Set<unknown>(['at', 'start', 'end']);
const DURATION_METRICS = new Set<unknown>(['duration', 'ttft', 'decoding']);
const INTERVAL_METRICS: Record<ExplicitIntervalBasisV1, readonly TimingMetricV1[]> = {
  'source-start-end': ['start', 'end'],
  'source-start-duration': ['start', 'duration'],
  'source-end-duration': ['end', 'duration'],
};

/** Canonical, bounded decimal values; BigInt is used only after this check. */
export function isUnixNanoseconds(value: unknown): value is UnixNanoseconds {
  return typeof value === 'string'
    && value.length <= TIMING_LIMITS_V1.decimalDigits + (value.startsWith('-') ? 1 : 0)
    && /^(?:0|-?[1-9]\d*)$/u.test(value);
}

export function isDurationNanoseconds(value: unknown): value is DurationNanoseconds {
  return typeof value === 'string' && value.length <= TIMING_LIMITS_V1.decimalDigits
    && /^(?:0|[1-9]\d*)$/u.test(value);
}

/** Fail-closed receiver check. Producers omit bad timing without dropping rows. */
export function isAgentTimingProjectionV1(value: unknown): value is AgentTimingProjectionV1 {
  if (!closedObject(value, ['version', 'scope', 'measurement', 'evidence'], ['phases'])
    || value.version !== 1 || (value.scope !== 'operation' && value.scope !== 'turn' && value.scope !== 'event')
    || !isMeasurement(value.measurement) || !Array.isArray(value.evidence)
    || value.evidence.length === 0 || value.evidence.length > TIMING_LIMITS_V1.evidencePaths
    || !value.evidence.every(isTimingEvidence)) return false;

  const measurement = value.measurement;
  const metrics = new Set(value.evidence.map((item) => item.metric));
  if (measurement.kind === 'point') {
    const metric = measurement.role === 'operation-start' ? 'start'
      : measurement.role === 'operation-end' ? 'end' : 'at';
    if (!metrics.has(metric) || (measurement.role !== 'event' && value.scope !== 'operation')
      || (measurement.durationNs !== undefined && !metrics.has('duration'))) return false;
  } else if (measurement.kind === 'interval') {
    if (!INTERVAL_METRICS[measurement.basis].every((metric) => metrics.has(metric))) return false;
  } else if (!metrics.has('duration')) return false;

  if (value.phases !== undefined) {
    if (value.scope !== 'operation' || measurement.kind !== 'interval'
      || !isPhases(value.phases) || !metrics.has('ttft') || !metrics.has('decoding')
      || BigInt(value.phases.ttftNs) + BigInt(value.phases.decodingNs) !== BigInt(measurement.durationNs)) return false;
  }

  // All nested shapes and strings are bounded before encoding. TextEncoder is
  // shared by the Host and Webview; code-unit counts are not UTF-8 budgets.
  return new TextEncoder().encode(JSON.stringify(value)).byteLength <= TIMING_LIMITS_V1.metadataUtf8Bytes;
}

function isMeasurement(value: unknown): value is TimingMeasurementV1 {
  if (!isObject(value)) return false;
  if (value.kind === 'point') {
    return closedObject(value, ['kind', 'clock', 'atUnixNs', 'role'], ['durationNs'])
      && value.clock === 'unix' && isUnixNanoseconds(value.atUnixNs)
      && (value.role === 'event' || value.role === 'operation-start' || value.role === 'operation-end')
      && (value.durationNs === undefined || isDurationNanoseconds(value.durationNs));
  }
  if (value.kind === 'interval') {
    return closedObject(value, ['kind', 'clock', 'startUnixNs', 'endUnixNs', 'durationNs', 'basis'])
      && value.clock === 'unix' && isUnixNanoseconds(value.startUnixNs) && isUnixNanoseconds(value.endUnixNs)
      && isDurationNanoseconds(value.durationNs)
      && (value.basis === 'source-start-end' || value.basis === 'source-start-duration' || value.basis === 'source-end-duration')
      && BigInt(value.endUnixNs) - BigInt(value.startUnixNs) === BigInt(value.durationNs);
  }
  return value.kind === 'duration-only' && closedObject(value, ['kind', 'durationNs'])
    && isDurationNanoseconds(value.durationNs);
}

function isTimingEvidence(value: unknown): value is TimingFieldEvidenceV1 {
  return closedObject(value, ['metric', 'path', 'unit']) && isTimingPath(value.path)
    && ((ABSOLUTE_METRICS.has(value.metric) && ABSOLUTE_UNITS.has(value.unit))
      || (DURATION_METRICS.has(value.metric) && DURATION_UNITS.has(value.unit)));
}

function isTimingPath(value: unknown): value is FieldPath {
  return closedObject(value, ['tokens']) && Array.isArray(value.tokens)
    && value.tokens.length <= TIMING_LIMITS_V1.fieldPathDepth
    && value.tokens.every((token: unknown) => closedObject(token, ['kind', 'value'])
      && (token.kind === 'key'
        ? typeof token.value === 'string' && token.value.length <= TIMING_LIMITS_V1.metadataUtf8Bytes
        : token.kind === 'index' && typeof token.value === 'number' && Number.isSafeInteger(token.value) && token.value >= 0));
}

function isPhases(value: unknown): value is ModelTimingPhasesV1 {
  return closedObject(value, ['origin', 'ttftNs', 'decodingNs'])
    && (value.origin === 'request-start' || value.origin === 'step-start')
    && isDurationNanoseconds(value.ttftNs) && isDurationNanoseconds(value.decodingNs);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function closedObject(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length <= required.length + optional.length
    && required.every((key) => Object.hasOwn(value, key))
    && keys.every((key) => typeof key === 'string' && (required.includes(key) || optional.includes(key)));
}
