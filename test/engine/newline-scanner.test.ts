import { describe, expect, it, vi } from 'vitest';
import {
  createNewlineScanner,
  MAX_NEWLINE_SCAN_BYTES,
  scanNewlinesWithNode,
  type NewlineOffsetBatch,
} from '../../src/engine/newline-scanner';

function collect(batch: NewlineOffsetBatch): number[] {
  const offsets: number[] = [];
  batch.forEach((offset) => { offsets.push(offset); });
  return offsets;
}

function validBinding(overrides: Partial<{
  abiVersion(): number;
  capabilities(): number;
  scanLf(chunk: Uint8Array, start: number, limit: number): Uint32Array;
}> = {}) {
  return {
    abiVersion: () => 2,
    capabilities: () => 1,
    scanLf(chunk: Uint8Array, start: number, limit: number): Uint32Array {
      const output = new Uint32Array(limit);
      let count = 0;
      for (let index = start; index < chunk.byteLength && count < output.length; index += 1) {
        if (chunk[index] === 0x0a) {
          output[count] = index;
          count += 1;
        }
      }
      return output.slice(0, count);
    },
    ...overrides,
  };
}

describe('newline scanner', () => {
  it.each([
    ['a UTF-8 BOM prefix', Buffer.from('\uFEFF{"a":1}\n'), [10]],
    ['mixed CRLF and LF delimiters', Buffer.from('{"a":1}\r\n{"b":2}\n{"c":3}'), [8, 16]],
    ['a final record without a delimiter', Buffer.from('{"a":1}'), []],
  ])('returns only physical LF offsets for %s', (_name, bytes, expected) => {
    expect(collect(scanNewlinesWithNode(bytes).batch)).toEqual(expected);
  });

  it('uses Buffer.indexOf for sparse data and a number loop for extremely dense data', () => {
    const empty = scanNewlinesWithNode(Buffer.alloc(0));
    expect(collect(empty.batch)).toEqual([]);
    expect(empty.strategy).toBe('indexOf');

    const sparse = scanNewlinesWithNode(Buffer.from('a\nb\n'));
    expect(collect(sparse.batch)).toEqual([1, 3]);
    expect(sparse.strategy).toBe('indexOf');

    const dense = scanNewlinesWithNode(Buffer.alloc(8 * 1024, 0x0a));
    expect(dense.batch.count).toBe(8 * 1024);
    expect(dense.strategy).toBe('number-loop');
  });

  it('honors the byte offset of typed-array views', () => {
    const storage = Buffer.from('prefix-a\nb\n-suffix');
    const view = new Uint8Array(storage.buffer, storage.byteOffset + 7, 4);
    expect(Buffer.from(view).toString()).toBe('a\nb\n');
    expect(collect(scanNewlinesWithNode(view).batch)).toEqual([1, 3]);
  });

  it.each([
    { stride: 97, strategy: 'indexOf' },
    { stride: 2, strategy: 'number-loop' },
  ] as const)('keeps every LF at the exact view-relative offset using $strategy', ({ stride, strategy }) => {
    const storage = new Uint8Array(2 * stride + 16_385).fill(0x0d);
    storage[0] = 0x0a;
    storage[storage.length - 1] = 0x0a;
    const view = storage.subarray(stride, storage.length - stride);
    const expected: number[] = [];
    for (let offset = 0; offset < view.length; offset += stride) {
      view[offset] = 0x0a;
      expected.push(offset);
    }

    const node = scanNewlinesWithNode(view);
    const native = createNewlineScanner({ mode: 'native', nativeBinding: validBinding() });
    expect(node.strategy).toBe(strategy);
    expect(collect(node.batch)).toEqual(expected);
    expect(collect(native.scan(view))).toEqual(expected);
  });

  it('uses the bounded owned-result scanLf ABI and follows full-page continuations', () => {
    const scanner = createNewlineScanner({ mode: 'native', nativeBinding: validBinding() });
    const dense = Buffer.alloc(16 * 1024 + 3, 0x0a);
    const offsets = collect(scanner.scan(dense));
    expect(offsets).toHaveLength(dense.length);
    expect(offsets[0]).toBe(0);
    expect(offsets.at(-1)).toBe(dense.length - 1);
    expect(scanner.diagnostics().activeMode).toBe('native');
  });

  it('rejects ABI mismatches before calling native and falls back diagnostically', () => {
    let calls = 0;
    const scanner = createNewlineScanner({
      mode: 'native',
      nativeBinding: validBinding({
        abiVersion: () => 1,
        scanLf() {
          calls += 1;
          return new Uint32Array();
        },
      }),
    });

    expect(collect(scanner.scan(Buffer.from('a\nb\n')))).toEqual([1, 3]);
    expect(calls).toBe(0);
    expect(scanner.diagnostics()).toMatchObject({
      requestedMode: 'native',
      activeMode: 'node',
    });
    expect(scanner.diagnostics().fallbackReason).toContain('unsupported native ABI');
  });

  it('retries initialization after an ordinary native error', () => {
    const abiVersion = vi.fn()
      .mockImplementationOnce(() => { throw Object.assign(new Error('transient ABI error'), { code: 'GenericFailure' }); })
      .mockReturnValue(2);
    const scanner = createNewlineScanner({ mode: 'native', nativeBinding: validBinding({ abiVersion }) });

    expect(collect(scanner.scan(Buffer.from('a\nb')))).toEqual([1]);
    expect(scanner.diagnostics()).toMatchObject({ activeMode: 'pending', lastBatchBackend: 'node' });
    expect(scanner.diagnostics().fallbackReason).toContain('transient ABI error');
    expect(collect(scanner.scan(Buffer.from('a\nb')))).toEqual([1]);
    expect(abiVersion).toHaveBeenCalledTimes(2);
    expect(scanner.diagnostics()).toMatchObject({ activeMode: 'native', lastBatchBackend: 'native' });
    expect(scanner.diagnostics().fallbackReason).toBeUndefined();
  });

  it('falls back for invalid offsets without fusing subsequent scans', () => {
    let calls = 0;
    const scanner = createNewlineScanner({
      mode: 'native',
      nativeBinding: validBinding({
        scanLf(_chunk, _start, _limit) {
          calls += 1;
          return new Uint32Array([calls === 2 ? 2 : 0]);
        },
      }),
    });

    expect(collect(scanner.scan(Buffer.from('\n')))).toEqual([0]);
    expect(scanner.diagnostics().lastBatchBackend).toBe('native');
    expect(collect(scanner.scan(Buffer.from('a\nb\n')))).toEqual([1, 3]);
    expect(scanner.diagnostics()).toMatchObject({ activeMode: 'native', lastBatchBackend: 'node' });
    expect(scanner.diagnostics().fallbackReason).toContain('invalid newline offset');
    expect(collect(scanner.scan(Buffer.from('\n')))).toEqual([0]);
    expect(calls).toBe(3);
    expect(scanner.diagnostics()).toMatchObject({ activeMode: 'native', lastBatchBackend: 'native' });
    expect(scanner.diagnostics().fallbackReason).toBeUndefined();
  });

  it('limits experimental auto mode to win32-x64', () => {
    const scanner = createNewlineScanner({
      mode: 'auto',
      nativeCandidates: [],
      platform: 'linux',
      architecture: 'x64',
    });
    expect(collect(scanner.scan(Buffer.from('a\n')))).toEqual([1]);
    expect(scanner.diagnostics().activeMode).toBe('node');
    expect(scanner.diagnostics().fallbackReason).toContain('limited to win32-x64');
  });

  it('keeps node in auto mode for samples too small to benchmark responsibly', () => {
    const scanner = createNewlineScanner({ mode: 'auto', nativeBinding: validBinding() });
    expect(collect(scanner.scan(Buffer.from('a\nb\n')))).toEqual([1, 3]);
    expect(scanner.diagnostics()).toMatchObject({ requestedMode: 'auto', activeMode: 'node' });
    expect(scanner.diagnostics().fallbackReason).toContain('sample below');
  });

  it('reports the 256 KiB scan quantum and enforces its exact boundary', () => {
    expect(MAX_NEWLINE_SCAN_BYTES).toBe(256 * 1024);
    const scanner = createNewlineScanner({ mode: 'node' });
    expect(scanner.diagnostics().maxScanBytes).toBe(MAX_NEWLINE_SCAN_BYTES);
    expect(scanner.diagnostics()).not.toHaveProperty('lastBatchBackend');
  });

  it.each([
    { name: 'exactly at the 256 KiB limit', byteLength: MAX_NEWLINE_SCAN_BYTES, rejected: false },
    { name: 'one byte above the 256 KiB limit', byteLength: MAX_NEWLINE_SCAN_BYTES + 1, rejected: true },
  ])('handles a scan $name', ({ byteLength, rejected }) => {
    const scanner = createNewlineScanner({ mode: 'node' });
    const scan = () => scanner.scan(Buffer.alloc(byteLength, 0x0a));
    if (rejected) {
      expect(scan).toThrow('fixed 262144 byte bound');
      expect(scanner.diagnostics()).not.toHaveProperty('lastBatchBackend');
    } else {
      expect(scan().count).toBe(byteLength);
      expect(scanner.diagnostics().lastBatchBackend).toBe('node');
    }
  });
});
