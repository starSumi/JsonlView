import { describe, expect, it } from 'vitest';
import {
  isAgentTimingProjectionV1,
  keyPath,
  TIMING_LIMITS_V1,
  type AgentTimingProjectionV1,
  type TimingFieldEvidenceV1,
} from '../../src/shared/types';
import { createProtocolEnvelope, isExtensionMessage } from '../../src/shared/transport';

const at: TimingFieldEvidenceV1 = { metric: 'at', path: keyPath('timestamp'), unit: 'iso8601' };
const start: TimingFieldEvidenceV1 = { metric: 'start', path: keyPath('startTimeUnixNano'), unit: 'unix-ns' };
const end: TimingFieldEvidenceV1 = { metric: 'end', path: keyPath('endTimeUnixNano'), unit: 'unix-ns' };
const duration: TimingFieldEvidenceV1 = { metric: 'duration', path: keyPath('durationMs'), unit: 'ms' };
const point: AgentTimingProjectionV1 = {
  version: 1, scope: 'event',
  measurement: { kind: 'point', clock: 'unix', atUnixNs: '0', role: 'event' },
  evidence: [at],
};
const interval: AgentTimingProjectionV1 = {
  version: 1, scope: 'operation',
  measurement: {
    kind: 'interval', clock: 'unix', startUnixNs: '1800000000000000000',
    endUnixNs: '1800000000000000123', durationNs: '123', basis: 'source-start-end',
  },
  evidence: [start, end],
};
const phases: AgentTimingProjectionV1 = {
  ...interval,
  phases: { origin: 'request-start', ttftNs: '23', decodingNs: '100' },
  evidence: [start, end,
    { metric: 'ttft', path: keyPath('ttft'), unit: 'ns' },
    { metric: 'decoding', path: keyPath('decoding'), unit: 'ns' }],
};

function message(type: 'ROWS' | 'DETAIL', timing?: unknown) {
  const ref = {
    generation: 'generation', ordinal: '0', byteStart: '0', byteEndExclusive: '2',
    contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid',
  };
  const profile = {
    profileId: 'test', eventKind: 'message', summary: 'Synthetic record', evidence: [], confidence: 'source',
    ...(timing === undefined ? {} : { timing }),
  };
  const payload = type === 'ROWS' ? {
    rows: [{ ref, cells: [], genericSummary: 'Record', profile }], columns: [],
    anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '1',
  } : { ref, rawPreview: '{}', rawComplete: true, problems: [], profile };
  return createProtocolEnvelope({
    type, documentId: 'document', generation: 'generation', requestId: 'request', delivery: 'reply', payload,
  });
}

describe('timing receive contract', () => {
  it.each(['ROWS', 'DETAIL'] as const)('accepts legacy and valid timing through %s', (type) => {
    expect(isExtensionMessage(message(type))).toBe(true);
    expect(isExtensionMessage(message(type, point))).toBe(true);
    expect(isExtensionMessage(message(type, interval))).toBe(true);
    expect(isExtensionMessage(message(type, phases))).toBe(true);
    expect(isExtensionMessage(message(type, { ...point, measurement: { ...point.measurement, atUnixNs: '-1' } }))).toBe(true);
  });

  it('keeps zero durations and unknown endpoint relationships distinct', () => {
    expect(isAgentTimingProjectionV1({
      version: 1, scope: 'turn', measurement: { kind: 'duration-only', durationNs: '0' }, evidence: [duration],
    })).toBe(true);
    expect(isAgentTimingProjectionV1({
      ...point, scope: 'turn', measurement: { ...point.measurement, durationNs: '123' }, evidence: [at, duration],
    })).toBe(true);
    expect(isAgentTimingProjectionV1({
      ...interval, measurement: {
        kind: 'interval', clock: 'unix', startUnixNs: '-1', endUnixNs: '-1', durationNs: '0', basis: 'source-start-end',
      },
    })).toBe(true);
  });

  it.each([
    ['source-start-duration', [start, duration]],
    ['source-end-duration', [end, duration]],
  ] as const)('requires the specific evidence for %s', (basis, evidence) => {
    expect(isAgentTimingProjectionV1({ ...interval, measurement: { ...interval.measurement, basis }, evidence })).toBe(true);
    expect(isAgentTimingProjectionV1({ ...interval, measurement: { ...interval.measurement, basis }, evidence: [start, end] })).toBe(false);
  });

  it.each([
    null, [], {}, { ...point, version: 2 }, { ...point, scope: {} }, { ...point, extra: 'source content' },
    { ...point, measurement: { ...point.measurement, clock: 'monotonic' } },
    { ...point, measurement: { ...point.measurement, kind: 'span' } },
    { ...point, measurement: { ...point.measurement, role: {} } },
    { ...point, measurement: { ...point.measurement, role: 'operation-start' } },
    { ...point, measurement: { ...point.measurement, startUnixNs: '1' } },
    { ...point, measurement: { ...point.measurement, durationNs: '1' } },
    { ...point, evidence: [] }, { ...interval, evidence: [start] },
    { ...point, evidence: [{ ...at, unit: 'ms' }] },
    { ...point, evidence: [{ ...at, metric: 'observed-at' }] },
    { ...point, evidence: [{ ...at, extra: 'content' }] },
    { ...point, evidence: [{ ...at, path: { tokens: [], extra: true } }] },
    { ...point, evidence: [{ ...at, path: { tokens: [{ kind: 'index', value: -1 }] } }] },
    { ...point, evidence: [{ ...at, path: { tokens: [{ kind: 'index', value: 0.5 }] } }] },
    { ...point, evidence: [{ ...at, path: { tokens: [{ kind: 'key', value: 1 }] } }] },
    { ...point, evidence: [{ ...at, path: { tokens: [{ kind: 'key', value: 'a', extra: true }] } }] },
    { ...point, phases: phases.phases },
    { ...phases, scope: 'turn' }, { ...phases, phases: { ...phases.phases, origin: 'unknown' } },
    { ...phases, phases: { ...phases.phases, decodingNs: '101' } },
    { ...phases, evidence: [start, end] },
    { ...phases, evidence: [start, end, { metric: 'ttft', path: keyPath('ttft'), unit: 'unix-ns' }, phases.evidence[3]] },
  ])('rejects malformed metadata in the guard and both messages: %#', (timing) => {
    expect(isAgentTimingProjectionV1(timing)).toBe(false);
    expect(isExtensionMessage(message('ROWS', timing))).toBe(false);
    expect(isExtensionMessage(message('DETAIL', timing))).toBe(false);
  });

  it.each(['-0', '+1', '01', '-01', '1e3', ' 1', '1 ', '1.0', '', '9'.repeat(25), 1800000000000000000])(
    'rejects a noncanonical or imprecise epoch: %s', (atUnixNs) => {
      expect(isAgentTimingProjectionV1({ ...point, measurement: { ...point.measurement, atUnixNs } })).toBe(false);
    },
  );

  it.each(['-1', '-0', '01', '+1', '1.0', '1e3', '9'.repeat(25), 1])('rejects malformed duration %s', (durationNs) => {
    expect(isAgentTimingProjectionV1({ ...interval, measurement: { ...interval.measurement, durationNs } })).toBe(false);
  });

  it('rejects reversed and inconsistent endpoints without rounding their difference', () => {
    expect(isAgentTimingProjectionV1({ ...interval, measurement: { ...interval.measurement, durationNs: '124' } })).toBe(false);
    expect(isAgentTimingProjectionV1({ ...interval, measurement: {
      ...interval.measurement, startUnixNs: '2', endUnixNs: '1', durationNs: '0',
    } })).toBe(false);
    for (const atUnixNs of ['9'.repeat(24), `-${'9'.repeat(24)}`]) {
      expect(isAgentTimingProjectionV1({ ...point, measurement: { ...point.measurement, atUnixNs } })).toBe(true);
    }
  });

  it('enforces the exact evidence count and path-depth boundaries', () => {
    const evidence = Array.from({ length: TIMING_LIMITS_V1.evidencePaths }, (_, i) => ({ ...at, path: keyPath(String(i)) }));
    expect(isAgentTimingProjectionV1({ ...point, evidence })).toBe(true);
    expect(isAgentTimingProjectionV1({ ...point, evidence: [...evidence, at] })).toBe(false);
    const tokens = Array.from({ length: TIMING_LIMITS_V1.fieldPathDepth }, () => ({ kind: 'index', value: 0 }));
    expect(isAgentTimingProjectionV1({ ...point, evidence: [{ ...at, path: { tokens } }] })).toBe(true);
    expect(isAgentTimingProjectionV1({ ...point, evidence: [{ ...at, path: { tokens: [...tokens, tokens[0]] } }] })).toBe(false);
  });

  it('uses UTF-8 bytes at the inclusive 2 KiB boundary', () => {
    const empty = { ...point, evidence: [{ ...at, path: keyPath('') }] };
    const remaining = TIMING_LIMITS_V1.metadataUtf8Bytes - Buffer.byteLength(JSON.stringify(empty), 'utf8');
    const key = 'é'.repeat(Math.floor(remaining / 2)) + 'x'.repeat(remaining % 2);
    const boundary = { ...point, evidence: [{ ...at, path: keyPath(key) }] };
    expect(Buffer.byteLength(JSON.stringify(boundary), 'utf8')).toBe(2048);
    expect(isAgentTimingProjectionV1(boundary)).toBe(true);
    expect(isAgentTimingProjectionV1({ ...point, evidence: [{ ...at, path: keyPath(`${key}x`) }] })).toBe(false);
  });
});
