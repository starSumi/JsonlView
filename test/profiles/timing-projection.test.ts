import { describe, expect, it } from 'vitest';
import { AgentProfileRegistry } from '../../src/profiles';
import { isAgentTimingProjectionV1, keyPath, type SourceTimeUnitV1 } from '../../src/shared/types';
import {
  normalizeOtlpUnixNanoseconds,
  normalizeSourceDurationNs,
  normalizeSourceTimestampNs,
  projectSourceTiming,
  type SourceTimingField,
  type SourceTimingMeasurement,
} from '../../src/profiles/timing-projection';

const registry = new AgentProfileRegistry();
const context = { generation: 'timing-generation' };
const project = (profile: string, value: unknown) => registry.project(profile, { value }, context);
const field = (value: unknown, unit: SourceTimeUnitV1 = 'unix-ns', name = 'clock'): SourceTimingField => ({ value, unit, path: keyPath(name) });
const sourceInterval: SourceTimingMeasurement = {
  kind: 'interval', basis: 'source-start-end', start: field('1800000000000000000'), end: field('1800000000000000123'),
};
const span = {
  traceId: 'trace', spanId: 'span', name: 'request',
  startTimeUnixNano: '1800000000000000000', endTimeUnixNano: '1800000000000000123', status: {},
};

describe('exact source timing normalization', () => {
  it.each([
    ['1970-01-01T00:00:00Z', '0'],
    ['1970-01-01T00:00:00.000000123Z', '123'],
    ['1970-01-01T01:00:00.123456789+01:00', '123456789'],
    ['1969-12-31T23:59:59.999999999Z', '-1'],
    ['1970-01-01t00:00:00.1z', '100000000'],
    ['2000-02-29T00:00:00Z', '951782400000000000'],
  ])('retains the exact supported ISO timestamp %s', (value, expected) => {
    expect(normalizeSourceTimestampNs(value, 'iso8601')).toBe(expected);
  });

  it.each([
    '2026-01-01', '2026-01-01T00:00:00', '2026-01-01 00:00:00Z', '2026-01-01T00:00:00.1234567890Z',
    '2026-02-29T00:00:00Z', '1900-02-29T00:00:00Z', '2026-04-31T00:00:00Z',
    '2026-13-01T00:00:00Z', '2026-01-00T00:00:00Z', '2026-01-01T24:00:00Z',
    '2026-01-01T00:60:00Z', '2026-01-01T00:00:60Z', '2026-01-01T00:00:00+24:00',
    '2026-01-01T00:00:00+01:60', ' 1970-01-01T00:00:00Z', 'invalid', 0, null,
  ])('omits unsupported ISO forms without Date rollover: %s', (value) => {
    expect(normalizeSourceTimestampNs(value, 'iso8601')).toBeUndefined();
  });

  it('scales declared units with decimal arithmetic and no magnitude heuristics', () => {
    expect(normalizeSourceTimestampNs('1800000000000000123', 'unix-ns')).toBe('1800000000000000123');
    expect(normalizeSourceTimestampNs('-0.000001', 'unix-ms')).toBe('-1');
    expect(normalizeSourceTimestampNs(1, 'unix-ms')).toBe('1000000');
    expect(normalizeSourceTimestampNs(1, 'unix-ns')).toBe('1');
    expect(normalizeSourceDurationNs('1.234567', 'ms')).toBe('1234567');
    expect(normalizeSourceDurationNs('0.000000001', 's')).toBe('1');
    expect(normalizeSourceDurationNs(1e-7, 's')).toBe('100');
    expect(normalizeSourceDurationNs('0', 'ns')).toBe('0');
    expect(normalizeSourceDurationNs('1.0000000001', 's')).toBeUndefined();
    expect(normalizeSourceDurationNs('0.0000001', 'ms')).toBeUndefined();
    expect(normalizeSourceTimestampNs('1', 's')).toBeUndefined();
    expect(normalizeSourceDurationNs('1', 'unix-ms')).toBeUndefined();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, -0, '1e3', '+1', '01', ' 1', '-0', '9'.repeat(25)])(
    'omits lost precision or unsupported source syntax: %s', (value) => {
      expect(normalizeSourceTimestampNs(value, 'unix-ns')).toBeUndefined();
      expect(normalizeSourceDurationNs(value, 'ns')).toBeUndefined();
    },
  );

  it('checks OTLP fixed64 limits separately from the wider internal DTO', () => {
    expect(normalizeOtlpUnixNanoseconds('18446744073709551615')).toBe('18446744073709551615');
    expect(normalizeOtlpUnixNanoseconds(Number.MAX_SAFE_INTEGER)).toBe(String(Number.MAX_SAFE_INTEGER));
    for (const value of ['18446744073709551616', '-1', '1.0', Number('1800000000000000123'), -0]) {
      expect(normalizeOtlpUnixNanoseconds(value)).toBeUndefined();
    }
  });

  it('derives endpoints only when the producer explicitly supplies their relationship', () => {
    expect(projectSourceTiming(sourceInterval, 'operation')?.measurement).toMatchObject({ durationNs: '123' });
    expect(projectSourceTiming({
      kind: 'interval', basis: 'source-start-duration', start: field('1000'), duration: field('0.000123', 'ms'),
    }, 'operation')?.measurement).toMatchObject({ startUnixNs: '1000', endUnixNs: '1123', durationNs: '123' });
    expect(projectSourceTiming({
      kind: 'interval', basis: 'source-end-duration', end: field('0'), duration: field('123', 'ns'),
    }, 'turn')?.measurement).toMatchObject({ startUnixNs: '-123', endUnixNs: '0', durationNs: '123' });
    expect(projectSourceTiming({
      kind: 'point', role: 'event', at: field('1000'), duration: field('123', 'ns'),
    }, 'turn')?.measurement).toEqual({ kind: 'point', role: 'event', clock: 'unix', atUnixNs: '1000', durationNs: '123' });
    expect(projectSourceTiming({
      kind: 'interval', basis: 'source-start-end', start: field('2'), end: field('1'),
    }, 'operation')).toBeUndefined();
    expect(projectSourceTiming({
      kind: 'interval', basis: 'source-start-duration', start: field('1'), duration: field('-1', 'ns'),
    }, 'operation')).toBeUndefined();
    expect(projectSourceTiming({
      kind: 'point', role: 'event', at: field('1', 'unix-ns', 'x'.repeat(2048)),
    }, 'event')).toBeUndefined();
  });

  it('requires model semantics and consistent source phases, retaining the valid main interval', () => {
    const sourcePhases = { origin: 'request-start' as const, ttft: field('23', 'ns'), decoding: field('100', 'ns') };
    const valid = projectSourceTiming(sourceInterval, 'model-operation', sourcePhases);
    expect(valid?.phases).toEqual({ origin: 'request-start', ttftNs: '23', decodingNs: '100' });
    expect(isAgentTimingProjectionV1(valid)).toBe(true);
    expect(projectSourceTiming(sourceInterval, 'operation', sourcePhases)?.phases).toBeUndefined();
    for (const decoding of [field('101', 'ns'), field('-1', 'ns'), field('100', 'unix-ns'), field('100', 'ns', 'x'.repeat(2048))]) {
      const retained = projectSourceTiming(sourceInterval, 'model-operation', { ...sourcePhases, decoding });
      expect(retained?.measurement).toEqual(valid?.measurement);
      expect(retained?.phases).toBeUndefined();
      expect(retained?.evidence).toHaveLength(2);
    }
  });
});

describe('Profile timing facts preserve source semantics', () => {
  it('projects one OTel span with an exact 123 ns interval and original evidence paths', () => {
    const row = project('opentelemetry', span);
    expect(row.timing).toEqual({
      version: 1, scope: 'operation',
      measurement: {
        kind: 'interval', clock: 'unix', startUnixNs: span.startTimeUnixNano,
        endUnixNs: span.endTimeUnixNano, durationNs: '123', basis: 'source-start-end',
      },
      evidence: [
        { metric: 'start', path: keyPath('startTimeUnixNano'), unit: 'unix-ns' },
        { metric: 'end', path: keyPath('endTimeUnixNano'), unit: 'unix-ns' },
      ],
    });
    expect(row.timestamp).toBe(span.startTimeUnixNano);
    expect(row.timing?.phases).toBeUndefined();
    expect(project('opentelemetry', { ...span, startTimeUnixNano: 0, endTimeUnixNano: 0 }).timing?.measurement).toMatchObject({ durationNs: '0' });
  });

  it('never turns parallel envelope totals into one operation interval', () => {
    const value = { resourceSpans: [{ scopeSpans: [{ spans: [
      { ...span, startTimeUnixNano: '1000000000', endTimeUnixNano: '1200000000' },
      { ...span, spanId: 'parallel', startTimeUnixNano: '1100000000', endTimeUnixNano: '1300000000' },
    ] }] }] };
    const original = structuredClone(value);
    const row = project('opentelemetry', value);
    expect(row.derivedFields).toMatchObject({ containerKind: 'resourceSpans', spanCount: 2, durationMs: 400 });
    expect(row.timing).toBeUndefined();
    expect(value).toEqual(original);
  });

  it('keeps event time separate from collection time and suppresses the OTLP log zero sentinel', () => {
    const value = { body: { stringValue: 'Synthetic event' }, severityNumber: 9, timeUnixNano: '123', observedTimeUnixNano: '999' };
    const row = project('opentelemetry', value);
    expect(row.timing?.measurement).toEqual({ kind: 'point', clock: 'unix', role: 'event', atUnixNs: '123' });
    expect(row.timing?.evidence).toEqual([{ metric: 'at', path: keyPath('timeUnixNano'), unit: 'unix-ns' }]);
    expect(row.derivedFields?.observedTimestamp).toBe('999');
    for (const timeUnixNano of ['0', 0, undefined, 'bad', '18446744073709551616']) {
      const retained = project('opentelemetry', { ...value, timeUnixNano });
      expect(retained.eventKind).toBe('log');
      expect(retained.summary).toContain('Synthetic event');
      expect(retained.timing).toBeUndefined();
    }
  });

  it('preserves recognized upper-case aliases and malformed spans without guessing units', () => {
    const upper = project('opentelemetry', { TraceId: 'trace', SpanId: 'span', Name: 'request', StartTime: '1000', EndTime: '1123' });
    expect(upper.eventKind).toBe('span');
    expect(upper.timestamp).toBe('1000');
    expect(upper.timing).toBeUndefined();
    for (const endTimeUnixNano of ['1', 'bad', '18446744073709551616', Number('1800000000000000123')]) {
      const row = project('opentelemetry', { ...span, endTimeUnixNano });
      expect(row.eventKind).toBe('span');
      expect(row.timestamp).toBe(span.startTimeUnixNano);
      expect(row.timing).toBeUndefined();
    }
  });

  it('keeps Claude turn duration unanchored and separate from the record event point', () => {
    const value = { type: 'system', subtype: 'turn_duration', durationMs: 1.234567, timestamp: '1970-01-01T00:00:00.000000123Z' };
    const row = project('claude-code-session', value);
    expect(row.timing).toMatchObject({
      scope: 'turn', measurement: { kind: 'point', clock: 'unix', role: 'event', atUnixNs: '123', durationNs: '1234567' },
    });
    expect(row.derivedFields?.durationMs).toBe(1.234567);
    expect(row.timestamp).toBe(value.timestamp);
    expect(row.timing?.phases).toBeUndefined();
    expect(project('claude-code-session', { ...value, timestamp: 'unknown' }).timing?.measurement)
      .toEqual({ kind: 'duration-only', durationNs: '1234567' });
    expect(project('claude-code-session', { ...value, durationMs: -1 }).timing?.measurement)
      .toEqual({ kind: 'point', clock: 'unix', role: 'event', atUnixNs: '123' });
  });

  it('only uses known Claude field units and does not promote arbitrary duration fields', () => {
    const transcript = { type: 'assistant', message: { role: 'assistant', content: 'Synthetic' }, timestamp: '1970-01-01T00:00:00Z', durationMs: 123 };
    expect(project('claude-code-session', transcript).timing?.measurement)
      .toEqual({ kind: 'point', clock: 'unix', role: 'event', atUnixNs: '0' });
    const history = { display: 'Synthetic command', timestamp: 123, project: 'synthetic', sessionId: 'session', pastedContents: {} };
    expect(project('claude-code-session', history).timing).toMatchObject({
      measurement: { kind: 'point', atUnixNs: '123000000' }, evidence: [{ metric: 'at', path: keyPath('timestamp'), unit: 'unix-ms' }],
    });
    const timeline = { at: '1970-01-01T00:00:00.000000123Z', state: 'working', text: 'Synthetic', detail: '' };
    expect(project('claude-code-session', timeline).timing?.evidence).toEqual([{ metric: 'at', path: keyPath('at'), unit: 'iso8601' }]);
    expect(project('claude-code-session', { ...transcript, timestamp: 123 }).timing).toBeUndefined();
    expect(project('claude-code-session', { ...transcript, type: 'future_type' }).timing).toBeUndefined();
  });

  it('projects Codex call/result as independent source points without fabricated execution spans', () => {
    const values = [
      { type: 'response_item', timestamp: '1970-01-01T00:00:00Z', payload: { type: 'function_call', name: 'tool', call_id: 'call', arguments: '{}' } },
      { type: 'response_item', timestamp: '1970-01-01T00:00:00.000000123Z', payload: { type: 'function_call_output', call_id: 'call', output: 'Synthetic' } },
    ];
    const rows = values.map((value) => project('codex-rollout', value));
    expect(rows.map((row) => row.eventKind)).toEqual(['tool_call', 'tool_result']);
    expect(rows.map((row) => row.timing?.measurement)).toEqual([
      { kind: 'point', clock: 'unix', role: 'event', atUnixNs: '0' },
      { kind: 'point', clock: 'unix', role: 'event', atUnixNs: '123' },
    ]);
    expect(rows.every((row) => row.sessionId === undefined && row.timing?.phases === undefined)).toBe(true);
    expect(rows.every((row) => isAgentTimingProjectionV1(row.timing))).toBe(true);
    const badClock = project('codex-rollout', { ...values[0], timestamp: '1970-01-01T00:00:00' });
    expect(badClock.eventKind).toBe('tool_call');
    expect(badClock.timestamp).toBe('1970-01-01T00:00:00');
    expect(badClock.timing).toBeUndefined();
    const flattened = { type: 'message', role: 'assistant', content: [], timestamp: '1970-01-01T00:00:00Z' };
    expect(project('codex-rollout', flattened).timing?.measurement).toMatchObject({ kind: 'point', atUnixNs: '0' });
    expect(project('codex-rollout', { ...flattened, content: undefined }).timing).toBeUndefined();
  });

  it('retains unknown, blank and bad physical projections without borrowing neighboring timing', () => {
    for (const profile of ['generic', 'claude-code-session', 'codex-rollout', 'opentelemetry']) {
      const values = [null, undefined, 'bad JSON', { type: 'future_record_type', timestamp: '1970-01-01T00:00:00Z', durationMs: 100 }];
      const rows = values.map((value) => project(profile, value));
      expect(rows).toHaveLength(values.length);
      expect(rows.every((row) => row.timing === undefined && typeof row.summary === 'string')).toBe(true);
    }
  });
});
