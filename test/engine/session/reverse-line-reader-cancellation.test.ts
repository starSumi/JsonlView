import { describe, expect, it } from 'vitest';
import { reverseSessionLines, type ReverseScanState, type SessionByteReader } from '@engine/session/reverse-line-reader';
import type { ExecutionContext } from '@application/session-catalog/ports';

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { pending, release: () => release() };
}

describe('reverse scanner cancellation at an outstanding block read', () => {
  it('settles the current 64KiB read without publishing its lines or requesting a second block', async () => {
    const bytes = Buffer.from((JSON.stringify({ synthetic: 'p'.repeat(10_000) }) + '\n').repeat(20));
    const context = (signal: AbortSignal): ExecutionContext => ({
      deadlineMonoMs: 10_000, signal, nowMonoMs: () => 0, requestId: 'synthetic-block-cancel',
    });
    const state = (): ReverseScanState => ({ examinedBytes: 0, reachedStart: false, budgetExhausted: false });
    let controlReads = 0; let controlLines = 0;
    const controlReader: SessionByteReader = { async read(buffer, offset, length, position) {
      controlReads++;
      return { bytesRead: bytes.copy(buffer, offset, position, position + length) };
    } };
    // The same input really needs multiple reads and contains complete publishable lines.
    for await (const _ of reverseSessionLines(controlReader, bytes.length, context(new AbortController().signal), state())) controlLines++;
    expect(controlReads).toBeGreaterThan(1); expect(controlLines).toBe(20);

    const entered = gate(); const release = gate(); const abort = new AbortController();
    const reads: Array<{ length: number; position: number }> = []; let published = 0; let settled = false;
    const scanState = state();
    const reader: SessionByteReader = { async read(buffer, offset, length, position) {
      reads.push({ length, position });
      const bytesRead = bytes.copy(buffer, offset, position, position + length);
      entered.release();
      await release.pending;
      return { bytesRead };
    } };
    const pending = (async () => {
      for await (const _ of reverseSessionLines(reader, bytes.length, context(abort.signal), scanState)) published++;
    })().then(() => ({ error: undefined }), (error: unknown) => ({ error })).finally(() => { settled = true; });
    try {
      await entered.pending;
      expect(reads).toEqual([{ length: 65_536, position: bytes.length - 65_536 }]);
      abort.abort();
      await Promise.resolve();
      expect(settled).toBe(false); expect(published).toBe(0);
      release.release();
      expect(await pending).toMatchObject({ error: { code: 'CANCELLED' } });
      expect(reads).toHaveLength(1); expect(published).toBe(0);
      expect(scanState).toEqual({ examinedBytes: 0, reachedStart: false, budgetExhausted: false });
    } finally {
      release.release();
      await pending;
    }
  });
});
