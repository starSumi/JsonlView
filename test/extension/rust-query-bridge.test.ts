import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMcpRustQueryHandler, RUST_QUERY_SCHEMA, RustQueryAuthorizationError, RustQueryBridge, readPortableRustQuery, type RustQueryBinding, type RustQueryRequest } from '../../src/extension/rust-query-bridge';
import { createMcpRustQueryHandler as createPackageHandler, readPortableRustQuery as readPackagePortableRustQuery, RustQueryBridge as PackageBridge, type PortableRawOrdinalLocator } from '../../packages/mcp-server/src/rust-query-bridge.js';
import { createPortableRawRecordIndex } from '../../packages/mcp-server/src/portable-raw-record-index.js';
import { JsonlFileEngine } from '../../src/engine/jsonl-engine';

const nativeAddonPath = process.env.JSONLVIEW_TEST_NATIVE_ADDON;

describe('standalone portable ordinal locator', () => {
  const row = '{"n":"\u96ea"}\r\n';
  const ordinal = 40_000n;
  const offset = BigInt(Buffer.byteLength(row)) * ordinal;

  async function withSource(run: (path: string, root: string) => Promise<void>, contents = row.repeat(41_000) + '\n{}\r'): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-raw-locator-'));
    const path = join(root, 'events.jsonl');
    try {
      writeFileSync(path, contents);
      await run(path, root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  function query(path: string, root: string, portableRawOrdinalLocator?: PortableRawOrdinalLocator) {
    return createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
      preferPortable: true,
      ...(portableRawOrdinalLocator === undefined ? {} : { portableRawOrdinalLocator }),
    });
  }

  function boundary(path: string) {
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
    return { contract: 'jsonlview.portable-raw-ordinal.v1' as const, snapshot: { dev, ino, size, mtimeNs, ctimeNs }, ordinal, byteOffset: offset, maxSkippedPhysicalLineBytes: 12n };
  }

  async function trackReads(path: string, afterRead?: (position: number) => void) {
    const handle = await open(path, 'r');
    const prototype = Object.getPrototypeOf(handle) as {
      read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
    };
    await handle.close();
    const original = prototype.read;
    const reads: { position: number; bytesRead: number }[] = [];
    const spy = vi.spyOn(prototype, 'read').mockImplementation(async function (this: typeof prototype, ...args) {
      const result = await original.call(this, ...args);
      reads.push({ position: args[3], bytesRead: result.bytesRead });
      afterRead?.(args[3]);
      return result;
    });
    return { reads, restore: () => spy.mockRestore() };
  }

  const request = (startOrdinal = String(ordinal), signal = new AbortController().signal) => ({
    arguments: { sourceId: 'source', startOrdinal, limit: 3, maxBytes: 64 }, signal,
  });

  it('learns a real SQLite checkpoint and invalidates it on append and shutdown', () => withSource(async (path, root) => {
    const cache = createPortableRawRecordIndex();
    const indexed = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
      preferPortable: true, portableRawOrdinalLocator: cache.locate, portableRawOrdinalObserver: cache.observe,
    });
    const { reads, restore } = await trackReads(path);
    const bytesRead = () => reads.reduce((total, entry) => total + entry.bytesRead, 0);
    try {
      const cold = await indexed(request());
      const coldBytes = bytesRead();
      expect(coldBytes).toBe(524_288);
      reads.length = 0;
      expect(await indexed(request())).toEqual({ ...cold, settlement: { ...cold.settlement, requestId: 'mcp-query-2' } });
      expect(bytesRead()).toBe(45_057);
      appendFileSync(path, '\n{}\n');
      reads.length = 0;
      const rotated = await indexed(request());
      expect(bytesRead()).toBe(coldBytes);
      expect(rotated.records).toEqual(cold.records);
      expect(rotated.snapshot).not.toEqual(cold.snapshot);
      cache.close();
      reads.length = 0;
      expect(await indexed(request())).toEqual({ ...rotated, settlement: { ...rotated.settlement, requestId: 'mcp-query-4' } });
      expect(bytesRead()).toBe(coldBytes);
    } finally {
      restore();
      cache.close();
    }
  }));

  it('reuses the verified boundary from a short page without changing its continuation', () => withSource(async (path, root) => {
    const cache = createPortableRawRecordIndex();
    const indexed = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
      preferPortable: true, portableRawOrdinalLocator: cache.locate, portableRawOrdinalObserver: cache.observe,
    });
    const { reads, restore } = await trackReads(path);
    try {
      const first = await indexed(request('0'));
      expect(first.nextOrdinal).toBe('3');
      const cold = await query(path, root)(request(first.nextOrdinal!));
      reads.length = 0;
      const warm = await indexed(request(first.nextOrdinal!));
      expect(warm).toEqual({ ...cold, settlement: { ...cold.settlement, requestId: 'mcp-query-2' } });
      expect(reads[0]).toEqual({ position: Buffer.byteLength(row) * 3 - 1, bytesRead: 1 });
      expect(reads.some(read => read.position === 0)).toBe(false);
    } finally {
      restore();
      cache.close();
    }
  }, row.repeat(64)));

  it('keeps exact continuation checkpoints across more than 128 short pages', () => withSource(async (path, root) => {
    const cache = createPortableRawRecordIndex();
    const indexed = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
      preferPortable: true, portableRawOrdinalLocator: cache.locate, portableRawOrdinalObserver: cache.observe,
    });
    const { reads, restore } = await trackReads(path);
    try {
      let start = '0';
      for (let page = 0; page < 132; page += 1) {
        reads.length = 0;
        const result = await indexed(request(start));
        expect(result.records).toHaveLength(3);
        expect(result.nextOrdinal).toBe(String((page + 1) * 3));
        if (page > 0) expect(reads[0]).toEqual({ position: Buffer.byteLength(row) * Number(start) - 1, bytesRead: 1 });
        start = result.nextOrdinal!;
      }
    } finally {
      restore();
      cache.close();
    }
  }, row.repeat(450)));

  it('does not publish observations after cancellation or grant withdrawal', () => withSource(async (path, root) => {
    const cache = createPortableRawRecordIndex();
    const grants = new Map([['source', path]]);
    const indexed = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), grants, {
      preferPortable: true, portableRawOrdinalLocator: cache.locate, portableRawOrdinalObserver: cache.observe,
    });
    const controller = new AbortController();
    let action: (() => void) | undefined = () => controller.abort();
    const { restore } = await trackReads(path, (position) => {
      if (position >= 65_536 && action !== undefined) { const current = action; action = undefined; current(); }
    });
    const lookup = () => cache.locate({ sourceId: 'source', sourcePath: path, startOrdinal: ordinal,
      maxBytes: 64, snapshot: boundary(path).snapshot }, new AbortController().signal);
    try {
      await expect(indexed(request(String(ordinal), controller.signal))).rejects.toThrow(/cancelled/u);
      expect(await lookup()).toBeUndefined();
      action = () => { grants.delete('source'); };
      await expect(indexed(request())).rejects.toThrow(/authorized/u);
      expect(await lookup()).toBeUndefined();
    } finally {
      restore();
      cache.close();
    }
  }));

  it('does not hide a cold line-budget failure after learning at a larger budget', () => withSource(async (path, root) => {
    const cache = createPortableRawRecordIndex();
    const indexed = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
      preferPortable: true, portableRawOrdinalLocator: cache.locate, portableRawOrdinalObserver: cache.observe,
    });
    try {
      const input = request();
      await indexed({ ...input, arguments: { ...input.arguments, maxBytes: 131_072 } });
      await expect(query(path, root)(input)).rejects.toThrow(/record-exceeds-max-bytes/u);
      await expect(indexed(input)).rejects.toThrow(/record-exceeds-max-bytes/u);
    } finally { cache.close(); }
  }, `${'x'.repeat(100_000)}\n${row.repeat(41_000)}`));

  it('returns the identical deep page with fewer actual bytes and the same chunk end', () => withSource(async (path, root) => {
    const hint = boundary(path);
    const locate = vi.fn<PortableRawOrdinalLocator>(async () => hint);
    const { reads, restore } = await trackReads(path);
    try {
      const baseline = await query(path, root)(request());
      expect(reads.reduce((total, read) => total + read.bytesRead, 0)).toBe(524_288);
      reads.length = 0;
      const input = request();
      expect(await query(path, root, locate)(input)).toEqual(baseline);
      expect(locate).toHaveBeenCalledWith({ sourceId: 'source', sourcePath: path, startOrdinal: ordinal, maxBytes: 64, snapshot: hint.snapshot }, input.signal);
      expect(reads).toEqual([{ position: Number(offset) - 1, bytesRead: 1 }, { position: Number(offset), bytesRead: 4_288 }]);
    } finally {
      restore();
    }
  }));

  it('rescans on missing, failed, mismatched, or interior-byte hints', () => withSource(async (path, root) => {
    const hint = boundary(path);
    const baseline = await query(path, root)(request());
    const candidates: PortableRawOrdinalLocator[] = [
      () => undefined,
      async () => { throw new Error('index offline'); },
      () => ({ ...hint, byteOffset: hint.byteOffset + 1n }),
      () => ({ ...hint, ordinal: ordinal + 1n }),
      ...(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'] as const).map((field) => () => (
        { ...hint, snapshot: { ...hint.snapshot, [field]: hint.snapshot[field] + 1n } }
      )),
    ];
    const { reads, restore } = await trackReads(path);
    try {
      for (const candidate of candidates) {
        reads.length = 0;
        expect(await query(path, root, candidate)(request())).toEqual(baseline);
        expect(reads.find(({ bytesRead }) => bytesRead > 1)?.position).toBe(0);
      }
    } finally {
      restore();
    }
  }));

  it('does not hide the legacy unfinished-prefix record error', () => withSource(async (path, root) => {
    const hint = { ...boundary(path), ordinal: 1n, byteOffset: 70_001n, maxSkippedPhysicalLineBytes: 70_000n };
    await expect(query(path, root, () => hint)(request('1'))).rejects.toThrow('record-exceeds-max-bytes');
  }, ' '.repeat(70_000) + '\n{}\n'));

  it('reads an indexed page beyond the 64 MiB scan ceiling', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-deep-page-'));
    const path = join(root, 'events.jsonl');
    const stride = 1_048_577;
    const rows = Buffer.alloc(stride * 66, 32);
    const cache = createPortableRawRecordIndex();
    try {
      for (let ordinal = 0; ordinal < 66; ordinal++) {
        const start = ordinal * stride;
        Buffer.from(`{"n":${ordinal},"p":"`).copy(rows, start);
        rows[start + stride - 3] = 34;
        rows[start + stride - 2] = 125;
        rows[start + stride - 1] = 10;
      }
      writeFileSync(path, rows);
      const indexed = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
        preferPortable: true, portableRawOrdinalLocator: cache.locate, portableRawOrdinalObserver: cache.observe,
      });
      for (let ordinal = 0; ordinal <= 64; ordinal += 8) {
        const input = request(String(ordinal));
        input.arguments.limit = ordinal === 64 ? 1 : 7;
        input.arguments.maxBytes = input.arguments.limit * (stride - 1);
        const page = await indexed(input).catch((error: unknown) => { throw new Error(`ordinal=${ordinal}`, { cause: error }); });
        if (ordinal === 64) expect(page.records[0]).toMatchObject({ ordinal: '64', startByte: String(64n * BigInt(stride)) });
      }
    } finally {
      cache.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it('applies the scan ceiling to bytes read after an indexed boundary', () => withSource(async (path, root) => {
    const chunkBytes = 64 * 1024;
    const lastOrdinal = 1_023n;
    const unit = ' '.repeat(chunkBytes - 1) + '\n';
    writeFileSync(path, unit.repeat(1_024) + 'x');
    const hint = { ...boundary(path), ordinal: lastOrdinal, byteOffset: lastOrdinal * BigInt(chunkBytes), maxSkippedPhysicalLineBytes: BigInt(chunkBytes - 1) };
    const input = request(String(lastOrdinal));
    input.arguments.maxBytes = chunkBytes;
    const { reads, restore } = await trackReads(path);
    try {
      await expect(query(path, root)(input)).rejects.toThrow('scan-budget-exceeded');
      reads.length = 0;
      const page = await query(path, root, () => hint)(input);
      expect(page.records).toMatchObject([
        { ordinal: '1023', startByte: String(hint.byteOffset) },
        { ordinal: '1024', raw: 'x' },
      ]);
      expect(reads.map(({ bytesRead }) => bytesRead)).toEqual([1, chunkBytes, 1]);
    } finally {
      restore();
    }
  }, '{}\n'));

  it('rescans when the source rotates at the same path', () => withSource(async (path, root) => {
    const hint = boundary(path);
    renameSync(path, join(root, 'old.jsonl'));
    writeFileSync(path, '{}\n'.repeat(Number(ordinal)) + '{"rotated":true}\n');
    const { reads, restore } = await trackReads(path);
    try {
      const result = await query(path, root, () => hint)(request());
      expect(result.records[0]?.raw).toBe('{"rotated":true}');
      expect(reads[0]?.position).toBe(0);
    } finally {
      restore();
    }
  }));

  it('rejects a source changed during a hit read', () => withSource(async (path, root) => {
    const hint = boundary(path);
    const { restore } = await trackReads(path, (position) => {
      if (position === Number(offset)) appendFileSync(path, '{}\n');
    });
    try {
      await expect(query(path, root, () => hint)(request())).rejects.toThrow('source-changed');
    } finally {
      restore();
    }
  }));

  it('rejects a source replaced during a cold read without an index', () => withSource(async (path, root) => {
    let replaced = false;
    const { restore } = await trackReads(path, (position) => {
      if (position !== 0 || replaced) return;
      renameSync(path, join(root, 'prior.jsonl'));
      writeFileSync(path, '{}\n');
      replaced = true;
    });
    try {
      await expect(query(path, root)(request())).rejects.toThrow('source-changed');
      expect(replaced).toBe(true);
    } finally {
      restore();
    }
  }));

  it('rejects a grant withdrawn during a cold read without an index', () => withSource(async (path, root) => {
    const grants = new Map([['source', path]]);
    const cold = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), grants, { preferPortable: true });
    const { restore } = await trackReads(path, (position) => {
      if (position === 0) grants.delete('source');
    });
    try {
      await expect(cold(request())).rejects.toThrow(/authorized/u);
      expect(grants.has('source')).toBe(false);
    } finally {
      restore();
    }
  }));

  it.each(['revoked', 'cancelled'] as const)('does not deliver a page %s during query settlement', (failure) => withSource(async (path, root) => {
    const grants = new Map([['source', path]]);
    const controller = new AbortController();
    const publish = vi.fn(() => queueMicrotask(() => {
      if (failure === 'revoked') grants.delete('source');
      else controller.abort();
    }));
    const execute = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), grants, {
      preferPortable: true,
      portableRawOrdinalObserver: () => ({ line: () => undefined, publish }),
    });
    await expect(execute(request(String(ordinal), controller.signal))).rejects.toThrow(failure === 'revoked' ? /authorized/u : /cancelled/u);
    expect(publish).toHaveBeenCalledOnce();
  }));

  it('does not deliver a page for a file rotated during query settlement', () => withSource(async (path, root) => {
    const execute = createPackageHandler(new PackageBridge({ allowedRoots: [root] }), new Map([['source', path]]), {
      preferPortable: true,
      portableRawOrdinalObserver: () => ({ line: () => undefined, publish: () => queueMicrotask(() => {
        renameSync(path, join(root, 'settled-prior.jsonl'));
        writeFileSync(path, '{}\n');
      }) }),
    });
    await expect(execute(request())).rejects.toThrow('source-changed');
  }));

  it('cancels a stalled lookup without reading a prefix or suffix', () => withSource(async (path, root) => {
    const controller = new AbortController();
    const { reads, restore } = await trackReads(path);
    try {
      await expect(query(path, root, () => {
        controller.abort();
        return new Promise(() => {});
      })(request(String(ordinal), controller.signal))).rejects.toThrow(/cancelled/iu);
      expect(reads).toEqual([]);
    } finally {
      restore();
    }
  }));

  it('does not consult the locator before authorization', () => withSource(async (path, root) => {
    const locate = vi.fn<PortableRawOrdinalLocator>();
    await expect(query(path, join(root, 'denied'), locate)(request())).rejects.toThrow(/authorized roots/iu);
    await expect(query(path, root, locate)({ ...request(), arguments: { sourceId: 'unregistered' } })).rejects.toThrow(/not authorized/iu);
    expect(locate).not.toHaveBeenCalled();
  }));
});

const physicalRecordCases = [
  { name: 'LF', source: '{"a":1}\n', raw: ['{"a":1}'] },
  { name: 'CRLF', source: '{"a":1}\r\n', raw: ['{"a":1}'] },
  { name: 'lone EOF CR', source: '{"a":1}\r', raw: ['{"a":1}\r'] },
  { name: 'EOF without delimiter', source: '{"a":1}', raw: ['{"a":1}'] },
  { name: 'empty source', source: '', raw: [] },
  { name: 'empty LF record', source: '\n', raw: [''] },
  { name: 'empty CRLF record', source: '\r\n', raw: [''] },
  { name: 'CR-only EOF record', source: '\r', raw: ['\r'] },
  { name: 'CR before CRLF', source: '\r\r\n', raw: ['\r'] },
  { name: 'mixed delimiters and UTF-8 whitespace', source: '\n{"é":"雪"}\r\n \t{"a":1}\r\r', raw: ['', '{"é":"雪"}', ' \t{"a":1}\r\r'] },
  { name: 'CRLF across read chunks', source: ' '.repeat(65535) + '\r\n{"a":1}\r', raw: [' '.repeat(65535), '{"a":1}\r'] },
  { name: 'UTF-8 across read chunks at EOF', source: ' '.repeat(65535) + '雪\r', raw: [' '.repeat(65535) + '雪\r'] },
];

describe.each([
  { name: 'extension portable', read: readPortableRustQuery, skip: false },
  { name: 'standalone portable', read: readPackagePortableRustQuery, skip: false },
  {
    name: 'explicit rebuilt native addon',
    read: async (request: RustQueryRequest, _signal: AbortSignal) => {
      if (nativeAddonPath === undefined) throw new Error('JSONLVIEW_TEST_NATIVE_ADDON must select the rebuilt addon.');
      const binding = createRequire(import.meta.url)(nativeAddonPath) as RustQueryBinding;
      return new RustQueryBridge({ binding }).query(request);
    },
    skip: nativeAddonPath === undefined,
  },
])('raw physical record parity: $name', ({ read, skip }) => {
  it.skipIf(skip).each(physicalRecordCases)('preserves engine raw boundaries for $name', async ({ source, raw }) => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-raw-boundaries-'));
    const file = join(root, 'events.jsonl');
    const sourceBytes = Buffer.from(source, 'utf8');
    writeFileSync(file, sourceBytes);
    const engine = await JsonlFileEngine.open(file, { newlineScanner: 'off' });
    try {
      const result = await read({ sourcePath: file, limit: 100, maxBytes: 1024 * 1024 }, new AbortController().signal);
      const rows = await engine.getRows({ limit: 100 });
      const expected = await Promise.all(rows.rows.map(async ({ ref }) => {
        const text = await engine.getRecordText(ref, 1024 * 1024);
        expect(text.complete).toBe(true);
        expect(Buffer.from(text.text, 'utf8')).toEqual(sourceBytes.subarray(Number(ref.byteStart), Number(ref.byteEndExclusive)));
        return { ordinal: ref.ordinal, startByte: ref.byteStart, endByte: ref.byteEndExclusive, raw: text.text };
      }));
      expect(expected.map(({ raw }) => raw)).toEqual(raw);
      expect(result.records).toEqual(expected);
      expect(result).toMatchObject({ snapshot: { sizeBytes: String(sourceBytes.length) }, nextOrdinal: null, truncated: false });
      expect(readFileSync(file)).toEqual(sourceBytes);
    } finally {
      await engine.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(skip)('charges EOF CR to the byte budget and continues from its physical ordinal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-raw-cr-budget-'));
    const file = join(root, 'events.jsonl');
    writeFileSync(file, '{}\r\n{"a":1}\r', 'utf8');
    const signal = new AbortController().signal;
    try {
      await expect(read({ sourcePath: file, limit: 1, maxBytes: 100 }, signal)).resolves.toMatchObject({
        records: [{ ordinal: '0', startByte: '0', endByte: '2', raw: '{}' }], nextOrdinal: '1', truncated: true, truncationReason: 'page-limit',
      });
      await expect(read({ sourcePath: file, limit: 100, maxBytes: 9 }, signal)).resolves.toMatchObject({
        records: [{ ordinal: '0', raw: '{}' }], nextOrdinal: '1', truncated: true, truncationReason: 'max-bytes',
      });
      await expect(read({ sourcePath: file, startOrdinal: '1', limit: 1, maxBytes: 7 }, signal)).rejects.toThrow('record-exceeds-max-bytes');
      await expect(read({ sourcePath: file, startOrdinal: '1', limit: 1, maxBytes: 8 }, signal)).resolves.toMatchObject({
        records: [{ ordinal: '1', startByte: '4', endByte: '12', raw: '{"a":1}\r' }], nextOrdinal: null, truncated: false,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const result = JSON.stringify({
  schema: RUST_QUERY_SCHEMA,
  snapshot: { sizeBytes: '42', modifiedUnixMillis: '1000' },
  records: [{ ordinal: '2', startByte: '8', endByte: '20', raw: '{"ok":true}' }],
  nextOrdinal: '3',
  truncated: true,
  truncationReason: 'page-limit',
});

describe('RustQueryBridge', () => {
  it('validates budgets and returns the bounded native page', () => {
    const calls: unknown[] = [];
    const bridge = new RustQueryBridge({ binding: {
      abiVersion: () => 2,
      capabilities: () => 4,
      queryRecords: (...args) => { calls.push(args); return result; },
    } });
    expect(bridge.query({ sourcePath: 'C:/data/events.jsonl', startOrdinal: '2', limit: 1, maxBytes: 1024 })).toMatchObject({ nextOrdinal: '3', records: [{ ordinal: '2' }] });
    expect(calls).toHaveLength(1);
  });

  it('rejects paths outside the host authorization roots', () => {
    const bridge = new RustQueryBridge({ allowedRoots: ['C:/authorized'], binding: {
      abiVersion: () => 2, capabilities: () => 4, queryRecords: () => result,
    } });
    expect(() => bridge.query({ sourcePath: 'C:/other/events.jsonl' })).toThrow(RustQueryAuthorizationError);
  });

  it('rejects malformed native responses', () => {
    const bridge = new RustQueryBridge({ binding: {
      abiVersion: () => 2, capabilities: () => 4, queryRecords: () => '{}',
    } });
    expect(() => bridge.query({ sourcePath: 'C:/data/events.jsonl' })).toThrow(/invalid response schema/);
  });

  it('lets the cancellable stdio adapter prefer portable reads over synchronous native calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-mcp-portable-only-'));
    const file = join(root, 'events.jsonl');
    writeFileSync(file, '{"origin":"portable"}\n', 'utf8');
    const nativeLine = '{"origin":"native"}';
    const nativeByteLength = Buffer.byteLength(nativeLine, 'utf8');
    const native = vi.fn(() => JSON.stringify({
      schema: RUST_QUERY_SCHEMA,
      snapshot: { sizeBytes: String(nativeByteLength), modifiedUnixMillis: '1000' },
      records: [{ ordinal: '0', startByte: '0', endByte: String(nativeByteLength), raw: nativeLine }],
      nextOrdinal: null,
      truncated: false,
    }));
    const bridge = new RustQueryBridge({ binding: { abiVersion: () => 2, capabilities: () => 4, queryRecords: native } });
    try {
      const query = createMcpRustQueryHandler(bridge, new Map([['local', file]]), { preferPortable: true });
      const result = await query({ arguments: { sourceId: 'local' }, signal: new AbortController().signal });
      expect(result.records).toMatchObject([{ raw: '{"origin":"portable"}' }]);
      expect(native).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves symlinks before checking the authorized root', () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-query-root-'));
    const outside = mkdtempSync(join(tmpdir(), 'jsonlview-query-outside-'));
    const link = join(root, 'linked.jsonl');
    const target = join(outside, 'secret.jsonl');
    mkdirSync(root, { recursive: true });
    writeFileSync(target, '{}\n', 'utf8');
    try {
      symlinkSync(target, link, 'file');
      const bridge = new RustQueryBridge({ allowedRoots: [root], binding: {
        abiVersion: () => 2, capabilities: () => 4, queryRecords: () => result,
      } });
      expect(() => bridge.query({ sourcePath: link })).toThrow(RustQueryAuthorizationError);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('reads a bounded portable raw page with LF/CRLF byte cursors', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-portable-'));
    const file = join(root, 'events.jsonl');
    writeFileSync(file, '{"a":1}\r\n{"a":2}\n', 'utf8');
    try {
      await expect(readPortableRustQuery({ sourcePath: file, startOrdinal: '0', limit: 1, maxBytes: 100 }, new AbortController().signal))
        .resolves.toMatchObject({
          records: [{ ordinal: '0', startByte: '0', endByte: '7', raw: '{"a":1}' }],
          nextOrdinal: '1', truncated: true, truncationReason: 'page-limit',
        });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('processes complete rows in a large read chunk before enforcing the unfinished-line cap', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-portable-small-budget-'));
    const file = join(root, 'events.jsonl');
    const rows = Array.from({ length: 10_000 }, (_, index) => `{"n":${index}}\n`).join('');
    expect(Buffer.byteLength(rows)).toBeGreaterThan(64 * 1024);
    writeFileSync(file, rows, 'utf8');
    try {
      const result = await readPortableRustQuery(
        { sourcePath: file, limit: 100, maxBytes: 64 },
        new AbortController().signal,
      );

      expect(result.records).toHaveLength(9);
      expect(result.records.map(({ raw }) => raw)).toEqual(Array.from({ length: 9 }, (_, index) => `{"n":${index}}`));
      expect(result).toMatchObject({ nextOrdinal: '9', truncated: true, truncationReason: 'max-bytes' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects an unfinished portable record that exceeds maxBytes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-portable-oversized-line-'));
    const file = join(root, 'events.jsonl');
    writeFileSync(file, 'x'.repeat(67), 'utf8');
    try {
      await expect(readPortableRustQuery(
        { sourcePath: file, maxBytes: 64 },
        new AbortController().signal,
      )).rejects.toThrow('jsonl-query:record-exceeds-max-bytes');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects invalid UTF-8 instead of rewriting source bytes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-invalid-utf8-'));
    const file = join(root, 'events.jsonl');
    writeFileSync(file, Buffer.from([0xc3, 0x28, 0x0a]));
    try {
      await expect(readPortableRustQuery({ sourcePath: file }, new AbortController().signal))
        .rejects.toThrow('jsonl-query:invalid-utf8');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not open a source when a portable query is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readPortableRustQuery({ sourcePath: join(tmpdir(), 'missing-cancelled-jsonlview-source.jsonl') }, controller.signal))
      .rejects.toThrow('MCP query was cancelled.');
  });

  it('rejects portable raw budgets above the bounded fallback cap', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jsonlview-budget-'));
    const file = join(root, 'events.jsonl');
    writeFileSync(file, '{}\n', 'utf8');
    try {
      await expect(readPortableRustQuery({ sourcePath: file, maxBytes: 64 * 1024 * 1024 + 1 }, new AbortController().signal))
        .rejects.toThrow(/maxBytes.*bounded/iu);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
