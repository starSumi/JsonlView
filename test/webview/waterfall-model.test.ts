import { describe, expect, it } from 'vitest';
import { keyPath } from '../../src/shared/types';
import type { AgentRowProjection, AgentTimingProjectionV1, RowProjection } from '../../src/shared/types';
import { CodexRolloutProfile } from '../../src/profiles/codex-profile';
import { buildPageWaterfall, waterfallScopeKey, type WaterfallPageScope } from '../../src/webview/features/record-query/waterfall-model';

const scope: WaterfallPageScope = { documentId: 'doc', readerKey: 'reader', generation: 'g', profileId: 'codex-rollout', acceptedRowsRevision: 1 };
const point = (at: string): AgentTimingProjectionV1 => ({ version: 1, scope: 'event',
  measurement: { kind: 'point', clock: 'unix', atUnixNs: at, role: 'event' }, evidence: [{ metric: 'at', path: keyPath('timestamp'), unit: 'unix-ns' }] });
const interval = (start: string, end: string): AgentTimingProjectionV1 => ({ version: 1, scope: 'operation',
  measurement: { kind: 'interval', clock: 'unix', startUnixNs: start, endUnixNs: end, durationNs: String(BigInt(end) - BigInt(start)), basis: 'source-start-end' },
  evidence: [{ metric: 'start', path: keyPath('start'), unit: 'unix-ns' }, { metric: 'end', path: keyPath('end'), unit: 'unix-ns' }] });

function row(ordinal: string | number, profile: Partial<AgentRowProjection> = {}): RowProjection {
  const start = BigInt(ordinal) * 3n;
  return { ref: { generation: 'g', ordinal: String(ordinal), byteStart: String(start), byteEndExclusive: String(start + 2n),
    contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: `row ${ordinal}`,
    profile: { profileId: 'codex-rollout', eventKind: 'message', summary: `event ${ordinal}`, confidence: 'source', evidence: [], ...profile } };
}
function tool(ordinal: number, kind: 'tool_call' | 'tool_result', at: string): RowProjection {
  return row(ordinal, { eventKind: kind, sessionId: 'session', turnId: 'turn', toolCallId: 'call', timing: point(at),
    evidence: [{ field: 'toolCallId', path: keyPath('payload', 'call_id') }] });
}

describe('pure accepted-page waterfall model', () => {
  it('pairs one verified Codex call/result once on a descending page, retaining both complete refs', () => {
    const call = tool(42, 'tool_call', '1000000000');
    const result = tool(48, 'tool_result', '2000000000');
    const timed = buildPageWaterfall({ scope, rows: [result, call] });
    expect(timed.effectiveMode).toBe('duration');
    expect(timed.nodes.map((node) => node.ref)).toEqual([result.ref, call.ref]);
    expect(timed.pairs).toHaveLength(1);
    expect(timed.spans).toHaveLength(1);
    expect(timed.spans[0]).toMatchObject({ primaryRef: call.ref, partnerRef: result.ref, durationNs: '1000000000', basis: 'paired-events' });
    expect(timed.ordinalRange).toEqual({ min: '42', max: '48' });
    const sequence = buildPageWaterfall({ scope, rows: [result, call], requestedMode: 'sequence' });
    expect(sequence.spans.map((span) => [span.primaryRef.ordinal, span.domain])).toEqual([
      ['48', { start: 0, end: 1 }], ['42', { start: 1, end: 2 }],
    ]);
  });

  it.each(['sessionId', 'turnId', 'toolCallId'] as const)('refuses missing %s without borrowing the document identity', (field) => {
    const call = tool(1, 'tool_call', '10');
    const result = tool(2, 'tool_result', '20');
    delete call.profile![field];
    const model = buildPageWaterfall({ scope, rows: [call, result] });
    expect(model.pairs).toEqual([]);
    expect(model.spans).toHaveLength(2);
    expect(model.issues.some((issue) => issue.code === 'missing-tool-context')).toBe(true);
  });

  it('does not choose the first duplicate call or result, even if a duplicate has the exact same ref', () => {
    const call = tool(1, 'tool_call', '10');
    const result = tool(2, 'tool_result', '20');
    for (const rows of [[call, result, tool(3, 'tool_result', '30')], [call, call, result], [call, tool(3, 'tool_call', '15'), result]]) {
      const model = buildPageWaterfall({ scope, rows });
      expect(model.pairs).toEqual([]);
      expect(model.nodes).toHaveLength(3);
      expect(model.spans).toHaveLength(3);
      expect(new Set(model.nodes.map((node) => node.occurrenceId)).size).toBe(3);
      expect(model.issues.some((issue) => issue.code === 'ambiguous-tool-pair')).toBe(true);
    }
  });

  it('keeps unsupported evidence, filtered-away partners and distinct contexts independent', () => {
    const call = tool(1, 'tool_call', '10');
    const result = tool(2, 'tool_result', '20');
    const variants = [
      row(2, { ...result.profile!, evidence: [{ field: 'toolCallId', path: keyPath('call_id') }] }),
      row(2, { ...result.profile!, confidence: 'correlated' }),
      row(2, { ...result.profile!, profileId: 'pi-coding-agent' }),
      row(2, { ...result.profile!, sessionId: 'other' }),
      row(2, { ...result.profile!, turnId: 'other' }),
    ];
    for (const candidate of variants) expect(buildPageWaterfall({ scope, rows: [call, candidate] }).pairs).toEqual([]);
    expect(buildPageWaterfall({ scope, rows: [call] }).issues.some((issue) => issue.code === 'unmatched-tool-pair')).toBe(true);
  });

  it('never changes explicit intervals, reversed source clocks, or reversed physical order into an event gap', () => {
    const call = tool(1, 'tool_call', '10');
    const result = tool(2, 'tool_result', '20');
    const explicit = row(1, { ...call.profile!, timing: interval('0', '100') });
    const model = buildPageWaterfall({ scope, rows: [explicit, result] });
    expect(model.pairs).toEqual([]);
    expect(model.spans.map((span) => span.basis)).toEqual(['source-start-end', 'source-point']);
    expect(model.issues.some((issue) => issue.code === 'explicit-interval-conflict')).toBe(true);
    expect(buildPageWaterfall({ scope, rows: [tool(1, 'tool_call', '30'), result] }).issues
      .some((issue) => issue.code === 'reversed-tool-time')).toBe(true);
    expect(buildPageWaterfall({ scope, rows: [tool(3, 'tool_call', '10'), result] }).issues
      .some((issue) => issue.code === 'reversed-physical-pair')).toBe(true);
  });

  it('separates point, zero interval, unanchored duration, and positive interval capabilities', () => {
    const duration: AgentTimingProjectionV1 = { version: 1, scope: 'turn', measurement: { kind: 'duration-only', durationNs: '500000000' },
      evidence: [{ metric: 'duration', path: keyPath('durationMs'), unit: 'ms' }] };
    const empty = buildPageWaterfall({ scope, rows: [] });
    expect(empty.effectiveMode).toBe('sequence');
    expect(empty.domain).toEqual({ start: 0, end: 1 });
    expect(empty.ordinalRange).toBeUndefined();
    for (const timing of [point('100'), interval('100', '100')]) {
      const model = buildPageWaterfall({ scope, rows: [row(1, { timing })] });
      expect(model.effectiveMode).toBe('actual');
      expect(model.capabilities.duration.available).toBe(false);
      expect(model.spans[0]!.domain).toEqual({ start: 0, end: 0 });
      expect(model.observedDomain).toEqual({ start: 0, end: 0 });
      expect(model.domain.end).toBeGreaterThan(model.domain.start);
    }
    expect(buildPageWaterfall({ scope, rows: [row(1, { timing: duration })] }).effectiveMode).toBe('sequence');
    const event = point('100');
    const pointWithDuration: AgentTimingProjectionV1 = { ...event,
      measurement: { kind: 'point', clock: 'unix', role: 'event', atUnixNs: '100', durationNs: '500000000' },
      evidence: [...event.evidence, { metric: 'duration', path: keyPath('durationMs'), unit: 'ms' }] };
    const unanchored = buildPageWaterfall({ scope, rows: [row(1, { timing: pointWithDuration })] });
    expect(unanchored.spans[0]).toMatchObject({ domain: { start: 0, end: 0 }, durationNs: '500000000', basis: 'source-point' });
    expect(unanchored.capabilities.duration.available).toBe(false);
    const mixed = buildPageWaterfall({ scope, rows: [row(1, { timing: interval('10', '30') }), row(2, { timing: point('20') }), row(3, { timing: duration }), row(4)] });
    expect(mixed.effectiveMode).toBe('duration');
    expect(mixed.unplacedRefs.map((ref) => ref.ordinal)).toEqual(['3', '4']);
    expect(mixed.coverage).toMatchObject({ totalRows: 4, timeLocatedRows: 2, durationWithoutAnchorRows: 1 });
  });

  it('retains unknown, malformed and generic error nodes without guessing timestamps or lanes', () => {
    const unknown = row(1, { eventKind: 'other' });
    const error = row(2, { eventKind: 'error' });
    const malformed = row(3);
    malformed.ref.parseState = 'invalid_json';
    delete malformed.profile;
    const span = row(4, { eventKind: 'span', actor: 'assistant', model: 'unconfirmed' });
    const reasoning = row(5, { eventKind: 'reasoning', actor: 'assistant' });
    const model = buildPageWaterfall({ scope, rows: [unknown, error, malformed, span, reasoning], requestedMode: 'sequence' });
    expect(model.nodes.map((node) => node.lane)).toEqual(['input', 'input', 'input', 'input', 'model']);
    expect(model.nodes.map((node) => node.isError)).toEqual([false, true, true, false, false]);
    expect(model.spans).toHaveLength(5);
    expect(model.capabilities.actual.available).toBe(false);
  });

  it('computes physical ordinal bounds using integers beyond 2^53 in arbitrary display order', () => {
    const ordinals = ['9007199254740995', '7', '9007199254740993'];
    const model = buildPageWaterfall({ scope, rows: ordinals.map((value) => row(value)), requestedMode: 'sequence' });
    expect(model.ordinalRange).toEqual({ min: '7', max: '9007199254740995' });
    expect(model.spans.map((span) => span.primaryRef.ordinal)).toEqual(ordinals);
  });

  it('does not elevate legacy timestamps or invalid timing into a positioned span', () => {
    const rawTimestamp = row(1, { timestamp: '2026-11-21T00:00:00Z' });
    const invalid = row(2, { timing: { ...point('10'), measurement: { kind: 'point', clock: 'unix', atUnixNs: '01', role: 'event' } } });
    const model = buildPageWaterfall({ scope, rows: [rawTimestamp, invalid] });
    expect(model.effectiveMode).toBe('sequence');
    expect(model.coverage.timeLocatedRows).toBe(0);
    expect(model.nodes).toHaveLength(2);
    expect(model.issues.some((issue) => issue.code === 'invalid-time' && issue.refs[0] === invalid.ref)).toBe(true);
  });

  it('rejects stale or over-budget pages before projection and preserves the exact 500-row boundary', () => {
    expect(buildPageWaterfall({ scope, rows: Array.from({ length: 500 }, (_, index) => row(index)) }).nodes).toHaveLength(500);
    expect(() => buildPageWaterfall({ scope, rows: Array.from({ length: 501 }, (_, index) => row(index)) })).toThrow(/limit/);
    const stale = row(1);
    stale.ref.generation = 'old';
    expect(() => buildPageWaterfall({ scope, rows: [stale] })).toThrow(/stale/);
    expect(() => buildPageWaterfall({ scope: { ...scope, acceptedRowsRevision: Number.NaN }, rows: [] })).toThrow(/scope/);
    const broken = row(1);
    broken.ref.contentByteLength = '1';
    expect(() => buildPageWaterfall({ scope, rows: [broken] })).toThrow(/reference/);
  });

  it('keeps source objects unchanged and does not read cells or conversation', () => {
    const input = row(1, { timing: point('100') });
    Object.defineProperties(input, { cells: { get: () => { throw new Error('cells read'); } },
      conversation: { get: () => { throw new Error('conversation read'); } } });
    Object.freeze(input.ref);
    Object.freeze(input.profile);
    Object.freeze(input);
    const model = buildPageWaterfall({ scope, rows: Object.freeze([input]) });
    expect(model.nodes[0]!.ref).toBe(input.ref);
    expect(model.nodes[0]!.profile).toBe(input.profile);
    expect(model.spans[0]!.sourceRange).toEqual({ startUnixNs: '100', endUnixNs: '100' });
  });

  it('binds keys to structured reader/page identities, including a same-generation accepted-page revision', () => {
    const key = waterfallScopeKey(scope);
    expect(waterfallScopeKey({ ...scope, acceptedRowsRevision: 2 })).not.toBe(key);
    expect(waterfallScopeKey({ ...scope, readerKey: 'other' })).not.toBe(key);
    expect(waterfallScopeKey({ ...scope, documentId: 'a:b', readerKey: 'c' }))
      .not.toBe(waterfallScopeKey({ ...scope, documentId: 'a', readerKey: 'b:c' }));
  });

  it('checks real Codex projection output: event timing does not establish absent session context', () => {
    const profile = new CodexRolloutProfile();
    const values = [
      { timestamp: '2026-11-21T00:00:00.000000001Z', type: 'response_item', payload: { type: 'function_call', name: 'read', call_id: 'call', turn_id: 'turn', arguments: '{}' } },
      { timestamp: '2026-11-21T00:00:00.000000124Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'call', turn_id: 'turn', output: 'ok' } },
    ];
    const rows = values.map((value, index) => row(index, profile.project({ value }, { generation: 'g' })));
    expect(rows.map((item) => item.profile?.timing?.measurement.kind)).toEqual(['point', 'point']);
    expect(rows.map((item) => item.profile?.sessionId)).toEqual([undefined, undefined]);
    const model = buildPageWaterfall({ scope, rows });
    expect(model.pairs).toEqual([]);
    expect(model.effectiveMode).toBe('actual');
    expect(model.spans).toHaveLength(2);
    expect(model.issues.filter((issue) => issue.code === 'missing-tool-context')).toHaveLength(2);
    expect(model.spans[1]!.domain.start).toBe(0.000123);
  });
});
