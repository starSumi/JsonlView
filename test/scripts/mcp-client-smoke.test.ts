import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  mkdtemp: vi.fn(), writeFile: vi.fn(), rename: vi.fn(), rm: vi.fn(),
  connect: vi.fn(), listTools: vi.fn(), callTool: vi.fn(), readResource: vi.fn(), close: vi.fn(), createClient: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({ mkdtemp: io.mkdtemp, writeFile: io.writeFile, rename: io.rename, rm: io.rm }));
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({ StdioClientTransport: class {} }));
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    listTools = io.listTools;
    callTool = io.callTool;
    readResource = io.readResource;

    constructor() {
      io.createClient();
    }

    connect(transport: unknown) {
      return io.connect.call(this, transport);
    }

    close() {
      return io.close();
    }
  },
}));

const fixtureRoot = join(tmpdir(), 'synthetic-mcp-smoke-test');
const success = 'MCP SDK v1.32.2 initialize/tools/list/tools/call passed.\n';
const denied = Object.assign(new Error('query rejected'), { code: -32000, data: { code: 'query_failed' } });
const originalTexts = ['jsonlview-mcp-sdk-smoke', 'original second record'];
const rotatedTexts = ['different first record after rotation', 'jsonlview-mcp-sdk-rotated'];
const isMissing = () => io.rename.mock.calls.length > 0 && io.writeFile.mock.calls.length === 1;
const texts = () => io.writeFile.mock.calls.length === 1 ? originalTexts : rotatedTexts;
const runSmoke = () => {
  // @ts-expect-error The standalone CLI script has no declarations.
  return import('../../scripts/mcp-client-smoke.mjs');
};

function createSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>((signal) => {
    resolve = signal;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  io.mkdtemp.mockResolvedValue(fixtureRoot);
  io.close.mockResolvedValue(undefined);
  io.listTools.mockResolvedValue({ tools: [{ name: 'jsonlview_query_records' }, { name: 'jsonlview_query_trajectory_slice' }] });
  io.callTool.mockImplementation(async ({ name, arguments: { sourceId, startOrdinal, limit, cursor } }) => {
    if (name === 'jsonlview_query_records') {
      if (sourceId !== 'smoke-source' || isMissing()) throw denied;
      return { content: [{ type: 'text', text: texts()[Number(startOrdinal)] }] };
    }
    const errorCode = isMissing() ? 'SOURCE_NOT_AUTHORIZED' : cursor ? 'STALE_CURSOR' : undefined;
    if (errorCode !== undefined) return { isError: true, structuredContent: { status: 'error', error: { code: errorCode } } };
    const records = texts().slice(0, limit).map((text, index) => ({ ordinal: String(index), text }));
    return { structuredContent: limit === 1 ? { status: 'partial', records, cursor: 'original-cursor' } : { status: 'complete', records } };
  });
  io.readResource.mockImplementation(async ({ uri }) => {
    const payload = isMissing() ? { status: 'error', error: { code: 'SOURCE_NOT_AUTHORIZED' } }
      : { status: 'complete', entries: texts().map((text) => ({ text })) };
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload) }] };
  });
});

afterEach(() => vi.restoreAllMocks());

describe('MCP SDK smoke lifecycle', () => {
  it('does not clean up a directory that was never acquired', async () => {
    const failure = new Error('temp directory failed');
    io.mkdtemp.mockRejectedValue(failure);
    await expect(runSmoke()).rejects.toBe(failure);
    expect(io.writeFile).not.toHaveBeenCalled();
    expect(io.rm).not.toHaveBeenCalled();
  });

  it.each(['fixture write', 'client setup'])('removes the directory after %s fails', async (phase) => {
    const failure = new Error(`${phase} failed`);
    if (phase === 'fixture write') io.writeFile.mockRejectedValue(failure);
    else io.createClient.mockImplementation(() => {
      throw failure;
    });
    await expect(runSmoke()).rejects.toBe(failure);
    expect(io.close).not.toHaveBeenCalled();
    expect(io.rm).toHaveBeenCalledExactlyOnceWith(fixtureRoot, { recursive: true, force: true });
  });

  it.each(['connect', 'callTool'] as const)('keeps the %s failure primary if both cleanups fail', async (operation) => {
    const primary = new Error('probe failed');
    const closeFailure = new Error('close failed');
    const removeFailure = new Error('remove failed');
    io[operation].mockRejectedValue(primary);
    io.close.mockImplementation(() => {
      throw closeFailure;
    });
    io.rm.mockRejectedValue(removeFailure);
    await expect(runSmoke()).rejects.toMatchObject({ cause: primary, errors: [primary, closeFailure, removeFailure] });
    expect(io.close).toHaveBeenCalledBefore(io.rm);
  });

  it('fails on a rejected close and still removes the fixture', async () => {
    const failure = new Error('close rejected');
    const output = vi.spyOn(process.stdout, 'write');
    io.close.mockRejectedValue(failure);
    await expect(runSmoke()).rejects.toBe(failure);
    expect(io.rm).toHaveBeenCalledOnce();
    expect(output).not.toHaveBeenCalledWith(success);
  });

  it('joins the close started by the SDK on initialization failure', async () => {
    const failure = new Error('initialize failed');
    const closeStarted = createSignal();
    const closeFinished = createSignal();
    let closeSettled = false;
    io.connect.mockImplementation(async function (this: { close: () => Promise<void> }) {
      void this.close();
      throw failure;
    });
    io.close.mockImplementationOnce(async () => {
      closeStarted.resolve();
      await closeFinished.promise;
      closeSettled = true;
    });
    io.rm.mockImplementation(() => expect(closeSettled).toBe(true));

    const result = expect(runSmoke()).rejects.toBe(failure);
    await closeStarted.promise;
    expect(io.rm).not.toHaveBeenCalled();
    closeFinished.resolve();
    await result;
    expect(io.close).toHaveBeenCalledOnce();
    expect(io.rm).toHaveBeenCalledOnce();
  });

  it('verifies wrong source, missing path and rotation before reporting success', async () => {
    const output = vi.spyOn(process.stdout, 'write');
    await runSmoke();
    expect(io.callTool.mock.calls.map(([request]) => [request.name, request.arguments.sourceId,
      request.arguments.startOrdinal ?? request.arguments.cursor ?? request.arguments.limit ?? null])).toEqual([
      ['jsonlview_query_records', 'smoke-source', '0'],
      ['jsonlview_query_trajectory_slice', 'smoke-source', 1],
      ['jsonlview_query_records', 'ungranted-source', '0'],
      ['jsonlview_query_records', 'smoke-source', '0'],
      ['jsonlview_query_trajectory_slice', 'smoke-source', null],
      ['jsonlview_query_records', 'smoke-source', '1'],
      ['jsonlview_query_trajectory_slice', 'smoke-source', 'original-cursor'],
      ['jsonlview_query_trajectory_slice', 'smoke-source', null],
    ]);
    expect(io.readResource.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ uri: 'jsonlview://source/smoke-source/spine' }]));
    expect(io.rename).toHaveBeenCalledExactlyOnceWith(join(fixtureRoot, 'source.jsonl'), join(fixtureRoot, 'retired.jsonl'));
    expect(io.close).toHaveBeenCalledBefore(io.rm);
    const successCall = output.mock.calls.findIndex(([value]) => value === success);
    expect(successCall).toBeGreaterThanOrEqual(0);
    expect(output.mock.invocationCallOrder[successCall]).toBeGreaterThan(io.rm.mock.invocationCallOrder[0] ?? 0);
  });

  it('fails without announcing success when a pre-rotation cursor is accepted', async () => {
    const output = vi.spyOn(process.stdout, 'write');
    const handler = io.callTool.getMockImplementation();
    io.callTool.mockImplementation((request) => request.arguments.cursor
      ? Promise.resolve({ structuredContent: { status: 'complete', records: [] } }) : handler?.(request));
    await expect(runSmoke()).rejects.toMatchObject({ code: 'ERR_ASSERTION' });
    expect(io.close).toHaveBeenCalledBefore(io.rm);
    expect(output).not.toHaveBeenCalledWith(success);
  });
});
