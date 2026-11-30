import { describe, expect, it } from 'vitest';
import { readCodexSessionTurns } from '@engine/session/thread-reader';
import { reverseSessionLines, SESSION_RECORD_MAX_BYTES, SESSION_SCAN_MAX_BYTES, type ReverseScanState } from '@engine/session/reverse-line-reader';
import { projectCodexSessionLine } from '@engine/session/turn-projector';
import type { ExecutionContext, OpenedSessionSource } from '@application/session-catalog/ports';

const ctx = (): ExecutionContext => ({ deadlineMonoMs: 10_000, signal: new AbortController().signal, nowMonoMs: () => 0, requestId: 'synthetic-read' });
const event = (type: string, fields: Record<string, unknown> = {}) => ({ type: 'event_msg', payload: { type, ...fields } });
function fixture(rows: unknown[], delimiter = '\n', trailing = true) {
  const bytes = Buffer.from(rows.map((row) => typeof row === 'string' ? row : JSON.stringify(row)).join(delimiter) + (trailing ? delimiter : ''));
  const reader = { async read(buffer: Buffer, offset: number, length: number, position: number) { bytes.copy(buffer, offset, position, position + length); return { bytesRead: Math.min(length, bytes.length - position) }; } };
  const source: OpenedSessionSource = { handleKey: 'synthetic', updatedAtMs: null, snapshot: { providerId: 'codex', sourceId: 'synthetic-source', nativeId: 'synthetic-thread', generation: 'g1', snapshotId: 's1', storageKind: 'jsonl', byteSpace: 'physical', observedSizeBytes: String(bytes.length), observedAtMs: 0, consistency: 'observed-metadata' } };
  return { bytes, reader, source };
}
const options = { turnLimit: 5, maxOutputCharsPerItem: 64, includeToolOutput: false };
describe('physical reverse scanner', () => {
  it.each([['\n', true], ['\r\n', true], ['\n', false], ['\r\n', false]] as const)('preserves UTF8 physical locators delimiter=%j trailing=%s', async (delimiter, trailing) => {
    const f = fixture([{ text: '你好😀' }, { text: 'second' }], delimiter, trailing);
    const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
    const lines = []; for await (const line of reverseSessionLines(f.reader, f.bytes.length, ctx(), state)) lines.push(line);
    expect(lines).toHaveLength(2); expect(lines[0]?.locator.byteEndExclusive).toBe(String(f.bytes.length));
    for (const line of lines) {
      const slice = f.bytes.subarray(Number(line.locator.byteStart), Number(line.locator.byteEndExclusive));
      expect(slice.toString('utf8').replace(/\r?\n$/u, '')).toBe(line.bytes.toString('utf8').replace(/\r$/u, ''));
    }
    expect(lines[1]?.locator.ordinal).toBe('0'); expect(lines[0]?.locator.ordinal).toBeNull();
  });
  it('joins a UTF8 record across 64KiB blocks', async () => {
    const f = fixture([{ text: '😀'.repeat(20_000) }]);
    const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
    const lines = []; for await (const line of reverseSessionLines(f.reader, f.bytes.length, ctx(), state)) lines.push(line);
    expect(JSON.parse(lines[0]?.bytes.toString('utf8') ?? '').text).toHaveLength(40_000);
  });
  it('rejects an oversized physical record', async () => {
    const f = fixture(['x'.repeat(SESSION_RECORD_MAX_BYTES + 1)]);
    const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
    await expect((async () => { for await (const _ of reverseSessionLines(f.reader, f.bytes.length, ctx(), state)) { /* consume */ } })()).rejects.toMatchObject({ code: 'RECORD_TOO_LARGE' });
    expect(state.examinedBytes).toBeLessThanOrEqual(SESSION_RECORD_MAX_BYTES + 2);
  });
  it('never yields a partial prefix after scan budget', async () => {
    const f = fixture(['long-record', 'tail']); const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
    const lines = []; for await (const line of reverseSessionLines(f.reader, f.bytes.length, ctx(), state, 7)) lines.push(line);
    expect(lines.map((line) => line.bytes.toString())).toEqual(['tail']); expect(state.budgetExhausted).toBe(true); expect(state.examinedBytes).toBe(7);
  });
  it('checks cancellation after awaited OS reads', async () => {
    const abort = new AbortController(); const context = { ...ctx(), signal: abort.signal };
    const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
    const reader = { async read() { abort.abort(); return { bytesRead: 1 }; } };
    await expect((async () => { for await (const _ of reverseSessionLines(reader, 1, context, state)) { /* consume */ } })()).rejects.toMatchObject({ code: 'CANCELLED' });
  });
  it('enforces the default 64MiB scan cap with bounded reusable blocks', async () => {
    const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
    const reader = { async read(buffer: Buffer, offset: number, length: number) { buffer.fill(120, offset, offset + length); buffer[offset + length - 1] = 10; return { bytesRead: length }; } };
    let lines = 0; for await (const _ of reverseSessionLines(reader, SESSION_SCAN_MAX_BYTES + 65_536, ctx(), state)) lines++;
    expect(lines).toBeGreaterThan(1000); expect(state.examinedBytes).toBe(SESSION_SCAN_MAX_BYTES); expect(state.budgetExhausted).toBe(true); expect(state.reachedStart).toBe(false);
  });
});
describe('public Codex turn reader', () => {
  it('preserves a newest complete turn before an older indivisible oversized turn', async () => {
    const rows = [event('task_started', { turn_id: 'large' }),
      ...Array.from({ length: 20 }, () => event('agent_message', { message: 'x'.repeat(32_000) })),
      event('task_complete', { turn_id: 'large' }), event('task_started', { turn_id: 'newest' }),
      event('user_message', { message: 'small' }), event('task_complete', { turn_id: 'newest' })];
    const f = fixture(rows);
    const page = await readCodexSessionTurns(f.reader, f.source, { ...options, maxOutputCharsPerItem: 32_000 }, ctx());
    expect(page.turns.map((turn) => turn.turnId)).toEqual(['newest']);
    expect(page.truncatedBy).toBe('output-budget'); expect(page.nextPosition).not.toBeNull();
    await expect(readCodexSessionTurns(f.reader, f.source, { ...options, maxOutputCharsPerItem: 32_000,
      ...(page.nextPosition ? { nextPosition: page.nextPosition } : {}) }, ctx())).rejects.toMatchObject({ code: 'RECORD_TOO_LARGE' });
  });
  it('pages whole turns newest page first with chronological records', async () => {
    const rows = [1, 2, 3].flatMap((i) => [event('task_started', { turn_id: 'turn-' + i }), event('user_message', { message: 'user-' + i }), event('agent_message', { message: 'assistant-' + i }), event('task_complete', { turn_id: 'turn-' + i })]);
    const f = fixture(rows);
    const first = await readCodexSessionTurns(f.reader, f.source, { ...options, turnLimit: 2 }, ctx());
    expect(first.turns.map((turn) => turn.turnId)).toEqual(['turn-2', 'turn-3']);
    expect(first.turns.map((turn) => turn.state)).toEqual(['complete', 'complete']);
    const second = await readCodexSessionTurns(f.reader, f.source, { ...options, ...(first.nextPosition ? { nextPosition: first.nextPosition } : {}) }, ctx());
    expect(second.turns.map((turn) => turn.turnId)).toEqual(['turn-1']); expect(second.nextPosition).toBeNull();
  });
  it('preserves unknown refs and omits hidden/system/developer/tool arguments', async () => {
    const hidden = 'NEVER_PUBLISH_SYNTHETIC';
    const f = fixture([event('task_started', { turn_id: 't1' }), event('user_message', { message: 'visible' }),
      { type: 'response_item', payload: { type: 'message', role: 'system', content: [{ type: 'input_text', text: hidden }] } },
      { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: hidden }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'analysis', content: [{ type: 'output_text', text: hidden }] } },
      { type: 'response_item', payload: { type: 'reasoning', summary: [{ text: hidden }] } },
      { type: 'response_item', payload: { type: 'function_call', name: 'safe_tool', arguments: hidden } },
      { type: 'response_item', payload: { type: 'function_call_output', output: hidden } }, '{bad',
      event('agent_message', { message: 'visible-assistant' }), event('task_complete')]);
    const page = await readCodexSessionTurns(f.reader, f.source, options, ctx());
    expect(JSON.stringify(page)).not.toContain(hidden); expect(JSON.stringify(page)).toContain('visible-assistant');
    expect(page.turns[0]?.records.filter((r) => r.kind === 'unknown')).toHaveLength(5);
    expect(page.turns[0]?.records.find((r) => r.kind === 'tool-result')?.toolOutputOmitted).toBe(true);
    const allowed = await readCodexSessionTurns(f.reader, f.source, { ...options, includeToolOutput: true }, ctx());
    expect(allowed.turns[0]?.records.find((r) => r.kind === 'tool-result')?.text).toBe(hidden);
    expect(allowed.turns[0]?.records.find((r) => r.kind === 'tool-call')).not.toHaveProperty('text');
  });
  it('distinguishes aborted/incomplete and truncates exact Unicode scalars', async () => {
    const f = fixture([event('task_started', { turn_id: 'failed' }), event('turn_aborted'), event('task_started', { turn_id: 'open' }), event('agent_message', { message: '😀'.repeat(80) })]);
    const page = await readCodexSessionTurns(f.reader, f.source, options, ctx());
    expect(page.turns.map((t) => t.state)).toEqual(['failed', 'incomplete']);
    const text = page.turns[1]?.records.at(-1); expect(text?.text).toBe('😀'.repeat(64)); expect(text?.textTruncated).toBe(true);
  });
  it('labels user-event fallback and respects its page boundary', async () => {
    const f = fixture([event('user_message', { message: 'one' }), event('agent_message', { message: 'answer' }), event('user_message', { message: 'two' }), event('agent_message', { message: 'tail' })]);
    const page = await readCodexSessionTurns(f.reader, f.source, { ...options, turnLimit: 1 }, ctx());
    expect(page.turns).toHaveLength(1); expect(page.turns[0]?.boundaryConfidence).toBe('provider-fallback');
    expect(page.turns[0]?.records[0]?.text).toBe('two'); expect(page.nextPosition).not.toBeNull();
  });
  it('returns unknown physical reference for invalid UTF8', () => {
    const projected = projectCodexSessionLine({ bytes: Buffer.from([0xff]), locator: { byteStart: '0', byteEndExclusive: '1', byteSpace: 'physical', ordinal: null } }, 64, false);
    expect(projected.record.kind).toBe('unknown'); expect(projected.record).not.toHaveProperty('text');
  });
  it('never declares a contradictory or startless terminal to be complete', async () => {
    const contradictory = fixture([event('task_started', { turn_id: 'a' }), event('task_complete', { turn_id: 'b' })]);
    const unknown = fixture([event('task_complete', { turn_id: 'b' })]);
    expect((await readCodexSessionTurns(contradictory.reader, contradictory.source, options, ctx())).turns[0]?.state).toBe('unknown');
    expect((await readCodexSessionTurns(unknown.reader, unknown.source, options, ctx())).turns[0]?.state).toBe('unknown');
  });
});
