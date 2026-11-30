import { afterEach, describe, expect, it, vi } from 'vitest';
import { OFFSET_PAGE_CAPACITY } from '../../src/engine/newline-scanner-types';

describe('packaged newline scanner process fuse', () => {
  const originalFilename = Object.getOwnPropertyDescriptor(globalThis, '__filename');

  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.doUnmock('node:module');
    vi.resetModules();
    if (originalFilename === undefined) {
      Reflect.deleteProperty(globalThis, '__filename');
    } else {
      Object.defineProperty(globalThis, '__filename', originalFilename);
    }
  });

  it('restarts a partially scanned chunk and fuses active and future packaged peers after panic', async () => {
    const calls: number[] = [];
    const binding = {
      abiVersion: () => 2,
      capabilities: () => 1,
      scanLf(chunk: Uint8Array, start: number, limit: number): Uint32Array {
        calls.push(start);
        if (start > 0) {
          throw Object.assign(new Error('native operation panicked'), { code: 'JSONLVIEW_NATIVE_PANIC' });
        }
        if (chunk.length < limit) return new Uint32Array([1]);
        return Uint32Array.from({ length: limit }, (_, index) => index);
      },
    };

    vi.resetModules();
    vi.doMock('node:fs', () => ({ existsSync: () => true }));
    vi.doMock('node:module', () => ({ createRequire: () => () => binding }));
    Object.defineProperty(globalThis, '__filename', {
      configurable: true,
      value: 'E:\\jsonl-view-test\\dist\\extension.cjs',
    });

    const { createNewlineScanner } = await import('../../src/engine/newline-scanner');
    const peer = createNewlineScanner({ mode: 'native' });
    const failing = createNewlineScanner({ mode: 'native' });
    const input = Buffer.alloc(OFFSET_PAGE_CAPACITY + 1, '\n');

    expect(peer.scan(Buffer.from('a\nb'))).toMatchObject({ count: 1 });
    expect(collect(failing.scan(input))).toEqual(Array.from({ length: input.length }, (_, index) => index));
    expect(calls).toEqual([0, 0, OFFSET_PAGE_CAPACITY]);
    expect(failing.diagnostics()).toMatchObject({
      activeMode: 'node',
      fallbackReason: expect.stringContaining('native operation panicked'),
    });

    expect(collect(failing.scan(Buffer.from('a\nb')))).toEqual([1]);
    expect(collect(peer.scan(Buffer.from('a\nb')))).toEqual([1]);
    expect(collect(createNewlineScanner({ mode: 'native' }).scan(Buffer.from('a\nb')))).toEqual([1]);
    expect(calls).toEqual([0, 0, OFFSET_PAGE_CAPACITY]);
    expect(peer.diagnostics()).toMatchObject({
      activeMode: 'node',
      fallbackReason: expect.stringContaining('process fuse'),
    });
  });

  it('falls back once for an ordinary error without quarantining the binding', async () => {
    const scanLf = vi.fn()
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('JSONLVIEW_NATIVE_PANIC is only text here'), { code: 'InvalidArg' });
      })
      .mockReturnValue(new Uint32Array([1]));
    vi.resetModules();
    vi.doMock('node:fs', () => ({ existsSync: () => true }));
    vi.doMock('node:module', () => ({
      createRequire: () => () => ({ abiVersion: () => 2, capabilities: () => 1, scanLf }),
    }));
    Object.defineProperty(globalThis, '__filename', {
      configurable: true,
      value: 'E:\\jsonl-view-test\\dist\\extension.cjs',
    });

    const { createNewlineScanner } = await import('../../src/engine/newline-scanner');
    const scanner = createNewlineScanner({ mode: 'native' });
    const peer = createNewlineScanner({ mode: 'native' });
    const input = Buffer.from('a\nb');
    expect(collect(scanner.scan(input))).toEqual([1]);
    expect(scanner.diagnostics().fallbackReason).toContain('only text here');
    expect(collect(peer.scan(input))).toEqual([1]);
    expect(collect(scanner.scan(input))).toEqual([1]);
    expect(scanLf).toHaveBeenCalledTimes(3);
    expect(scanner.diagnostics()).toMatchObject({ activeMode: 'native' });
    expect(scanner.diagnostics().fallbackReason).toBeUndefined();
  });

  it('falls back safely when a packaged Rust N-API dynamic library exists but cannot load', async () => {
    const load = vi.fn(() => { throw new Error('invalid Win32 application'); });

    vi.resetModules();
    vi.doMock('node:fs', () => ({ existsSync: () => true }));
    vi.doMock('node:module', () => ({ createRequire: () => load }));
    Object.defineProperty(globalThis, '__filename', {
      configurable: true,
      value: 'E:\\jsonl-view-test\\dist\\extension.cjs',
    });

    const { createNewlineScanner } = await import('../../src/engine/newline-scanner');
    const scanner = createNewlineScanner({ mode: 'native' });

    expect(collect(scanner.scan(Buffer.from('a\nb\n')))).toEqual([1, 3]);
    expect(load).toHaveBeenCalled();
    expect(scanner.diagnostics()).toMatchObject({
      requestedMode: 'native',
      activeMode: 'node',
      fallbackReason: expect.stringContaining('invalid Win32 application'),
    });
  });
});

function collect(batch: { forEach(visitor: (offset: number) => void): void }): number[] {
  const offsets: number[] = [];
  batch.forEach((offset) => { offsets.push(offset); });
  return offsets;
}
