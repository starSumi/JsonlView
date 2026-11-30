import {
  isAgentTimingProjectionV1,
  isDurationNanoseconds,
  isUnixNanoseconds,
  TIMING_LIMITS_V1,
  type AgentTimingProjectionV1,
  type FieldPath,
  type ModelTimingPhasesV1,
  type SourceTimeUnitV1,
  type TimingFieldEvidenceV1,
  type TimingMeasurementV1,
  type TimingMetricV1,
} from '@shared/types';

/** The caller supplies the already verified source field and its known unit. */
export interface SourceTimingField {
  readonly value: unknown;
  readonly path: FieldPath;
  readonly unit: SourceTimeUnitV1;
}

export type SourceTimingMeasurement =
  | { readonly kind: 'point'; readonly at: SourceTimingField; readonly role: 'event' | 'operation-start' | 'operation-end'; readonly duration?: SourceTimingField }
  | { readonly kind: 'duration-only'; readonly duration: SourceTimingField }
  | { readonly kind: 'interval'; readonly basis: 'source-start-end'; readonly start: SourceTimingField; readonly end: SourceTimingField }
  | { readonly kind: 'interval'; readonly basis: 'source-start-duration'; readonly start: SourceTimingField; readonly duration: SourceTimingField }
  | { readonly kind: 'interval'; readonly basis: 'source-end-duration'; readonly end: SourceTimingField; readonly duration: SourceTimingField };

export interface SourceModelTimingPhases {
  readonly origin: ModelTimingPhasesV1['origin'];
  readonly ttft: SourceTimingField;
  readonly decoding: SourceTimingField;
}

/** Pure, single-record normalization. No row pairing, source access or clock guessing. */
export function projectSourceTiming(
  source: SourceTimingMeasurement,
  semanticKind: 'operation' | 'model-operation' | 'turn' | 'event',
  sourcePhases?: SourceModelTimingPhases,
): AgentTimingProjectionV1 | undefined {
  const evidence: TimingFieldEvidenceV1[] = [];
  const measurement = projectMeasurement(source, evidence);
  if (measurement === undefined) return undefined;
  const base: AgentTimingProjectionV1 = {
    version: 1, scope: semanticKind === 'model-operation' ? 'operation' : semanticKind, measurement, evidence,
  };
  if (!isAgentTimingProjectionV1(base)) return undefined;

  // A caller must know this is a model operation; actor/name/aggregate duration
  // do not establish that fact. None of the initial Profiles supplies phases.
  if (semanticKind !== 'model-operation' || measurement.kind !== 'interval' || sourcePhases === undefined) return base;
  const ttftNs = durationValue(sourcePhases.ttft);
  const decodingNs = durationValue(sourcePhases.decoding);
  if (ttftNs === undefined || decodingNs === undefined) return base;
  const candidate: AgentTimingProjectionV1 = {
    ...base,
    phases: { origin: sourcePhases.origin, ttftNs, decodingNs },
    evidence: [...evidence, fieldEvidence('ttft', sourcePhases.ttft), fieldEvidence('decoding', sourcePhases.decoding)],
  };
  // Conflicting, unsupported or over-budget phases never erase a valid interval.
  return isAgentTimingProjectionV1(candidate) ? candidate : base;
}

export function normalizeSourceTimestampNs(value: unknown, unit: SourceTimeUnitV1): string | undefined {
  if (unit === 'iso8601') return isoTimestampNs(value);
  if (unit !== 'unix-ns' && unit !== 'unix-ms') return undefined;
  return scaledDecimalNs(value, unit === 'unix-ms' ? 6 : 0, true);
}

export function normalizeSourceDurationNs(value: unknown, unit: SourceTimeUnitV1): string | undefined {
  if (unit !== 'ns' && unit !== 'ms' && unit !== 's') return undefined;
  return scaledDecimalNs(value, unit === 's' ? 9 : unit === 'ms' ? 6 : 0, false);
}

/** OTLP fixed64 has a narrower source range than the internal decimal DTO. */
export function normalizeOtlpUnixNanoseconds(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)
    ? String(value) : value;
  if (!isDurationNanoseconds(text) || BigInt(text) > 18446744073709551615n) return undefined;
  return text;
}

function projectMeasurement(source: SourceTimingMeasurement, evidence: TimingFieldEvidenceV1[]): TimingMeasurementV1 | undefined {
  if (source.kind === 'point') {
    const atUnixNs = absoluteValue(source.at);
    if (atUnixNs === undefined) return undefined;
    const metric = source.role === 'operation-start' ? 'start' : source.role === 'operation-end' ? 'end' : 'at';
    evidence.push(fieldEvidence(metric, source.at));
    const durationNs = source.duration === undefined ? undefined : durationValue(source.duration);
    if (durationNs !== undefined && source.duration !== undefined) evidence.push(fieldEvidence('duration', source.duration));
    return {
      kind: 'point', clock: 'unix', atUnixNs, role: source.role,
      ...(durationNs === undefined ? {} : { durationNs }),
    };
  }
  if (source.kind === 'duration-only') {
    const durationNs = durationValue(source.duration);
    if (durationNs === undefined) return undefined;
    evidence.push(fieldEvidence('duration', source.duration));
    return { kind: 'duration-only', durationNs };
  }

  let start: string | undefined;
  let end: string | undefined;
  if (source.basis === 'source-start-end') {
    start = absoluteValue(source.start);
    end = absoluteValue(source.end);
    evidence.push(fieldEvidence('start', source.start), fieldEvidence('end', source.end));
  } else if (source.basis === 'source-start-duration') {
    start = absoluteValue(source.start);
    const duration = durationValue(source.duration);
    if (start !== undefined && duration !== undefined) end = String(BigInt(start) + BigInt(duration));
    evidence.push(fieldEvidence('start', source.start), fieldEvidence('duration', source.duration));
  } else {
    end = absoluteValue(source.end);
    const duration = durationValue(source.duration);
    if (end !== undefined && duration !== undefined) start = String(BigInt(end) - BigInt(duration));
    evidence.push(fieldEvidence('end', source.end), fieldEvidence('duration', source.duration));
  }
  if (start === undefined || end === undefined || BigInt(end) < BigInt(start)) return undefined;
  return {
    kind: 'interval', clock: 'unix', startUnixNs: start, endUnixNs: end,
    durationNs: String(BigInt(end) - BigInt(start)), basis: source.basis,
  };
}

function fieldEvidence(metric: TimingMetricV1, source: SourceTimingField): TimingFieldEvidenceV1 {
  return { metric, path: source.path, unit: source.unit };
}

function absoluteValue(source: SourceTimingField): string | undefined {
  return normalizeSourceTimestampNs(source.value, source.unit);
}

function durationValue(source: SourceTimingField): string | undefined {
  return normalizeSourceDurationNs(source.value, source.unit);
}

function scaledDecimalNs(value: unknown, scale: number, signed: boolean): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER || Object.is(value, -0))) return undefined;
  const text = String(value);
  if (text.length > TIMING_LIMITS_V1.decimalDigits + 12) return undefined;
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/u.exec(text);
  if (match === null || (typeof value === 'string' && match[4] !== undefined)) return undefined;
  const negative = match[1] === '-';
  if (negative && !signed) return undefined;
  const fraction = match[3] ?? '';
  let coefficient = BigInt(`${match[2]}${fraction}`);
  if (negative && coefficient === 0n) return undefined;
  const shift = scale + Number(match[4] ?? 0) - fraction.length;
  if (shift >= 0) coefficient *= 10n ** BigInt(shift);
  else {
    const divisor = 10n ** BigInt(-shift);
    if (coefficient % divisor !== 0n) return undefined;
    coefficient /= divisor;
  }
  const result = String(negative ? -coefficient : coefficient);
  return (signed ? isUnixNanoseconds(result) : isDurationNanoseconds(result)) ? result : undefined;
}

/** Bounded RFC 3339 subset: explicit zone and 0–9 fractional digits, no leap seconds. */
function isoTimestampNs(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 35) return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([Zz]|[+-]\d{2}:\d{2})$/u.exec(value);
  if (match === null) return undefined;
  const [, date = '', hour = '', minute = '', second = '', fraction = '', zone = ''] = match;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (monthDays[month - 1] ?? 0)
    || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59
    || (zone.length > 1 && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59))) return undefined;
  // Only validated whole seconds use Date. Preserve the source fraction before
  // converting to nanoseconds; Date's millisecond rounding must not erase it.
  const wholeSecondMs = Date.parse(`${date}T${hour}:${minute}:${second}${zone.toUpperCase()}`);
  if (!Number.isSafeInteger(wholeSecondMs)) return undefined;
  const result = String(BigInt(wholeSecondMs) * 1000000n + BigInt(fraction.padEnd(9, '0')));
  return isUnixNanoseconds(result) ? result : undefined;
}
