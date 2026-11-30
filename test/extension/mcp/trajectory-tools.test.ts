import { mkdtemp, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpTrajectoryHandlers, MCP_TRAJECTORY_SPINE_TEMPLATE, MCP_TRAJECTORY_TOOL_NAME, sourceIdFromSpineUri } from '../../../src/extension/mcp/trajectory-tools';
import { MCP_READ_ONLY_TOOL_NAME, McpReadOnlyServer, type McpReadOnlyResourceRequest, type McpReadOnlyServerOptions } from '../../../src/extension/mcp/read-only-server';
import { createMcpRustQueryHandler, RustQueryBridge } from '../../../src/extension/rust-query-bridge';
import { createMcpRustQueryHandler as createPortableQuery, RustQueryBridge as PortableBridge } from '../../../packages/mcp-server/src/rust-query-bridge';
import { createTrajectoryPositionIndex } from '../../../packages/mcp-server/src/trajectory-position-index';
import { trajectorySnapshotId } from '../../../packages/mcp-server/src/trajectory-source';
import { AgentProfileRegistry } from '../../../src/profiles/profile-registry';
import { pinStdioFileGrant } from '../../../src/extension/mcp/stdio-file-grant';
import { TrajectorySliceQuery } from '../../../src/extension/trajectory/slice-query';
import { TRAJECTORY_REQUEST_SCHEMA, type TrajectorySliceResult } from '../../../src/shared/contracts/trajectory-slice';

const roots: string[] = [];
const servers: McpReadOnlyServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const modern = (params: Record<string, unknown> = {}) => ({ ...params, _meta: {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {},
} });
const args = (extra: Record<string, unknown> = {}) => ({ schema: TRAJECTORY_REQUEST_SCHEMA, requestId: 'slice-test', sourceId: 'source', predicate: { actor: 'user' }, ...extra });
const call = (server: McpReadOnlyServer, id: number, method: string, params?: unknown) => server.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
const tool = (server: McpReadOnlyServer, id: number, arguments_: Record<string, unknown>) => call(server, id, 'tools/call', modern({ name: MCP_TRAJECTORY_TOOL_NAME, arguments: arguments_ }));
interface Response {
  result?: {
    resultType?: string; capabilities?: object; ttlMs?: number; cacheScope?: string;
    tools?: { name: string; inputSchema: object }[];
    resourceTemplates?: unknown[]; resources?: unknown[];
    structuredContent?: TrajectorySliceResult;
    content?: { text: string }[]; isError?: boolean;
    contents?: { uri: string; mimeType: string; text: string }[];
  };
  error?: { code: number; message: string; data?: { code: string } };
}
function response(line: string | undefined): Response {
  if (line === undefined) throw new Error('Expected JSON-RPC response');
  return JSON.parse(line) as Response;
}
function start(options: Omit<McpReadOnlyServerOptions, 'transport'>): McpReadOnlyServer {
  const server = new McpReadOnlyServer({ ...options, transport: { sendLine() {}, onLine() { return () => {}; } } });
  server.start(); servers.push(server); return server;
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-mcp-trajectory-')); roots.push(root);
  const path = join(root, 'synthetic.jsonl');
  await writeFile(path, ['first', 'middle', 'last'].map((text, index) => JSON.stringify({
    type: index === 1 ? 'assistant' : 'user', sessionId: 'synthetic', uuid: `synthetic-${index}`,
    message: { role: index === 1 ? 'assistant' : 'user', content: text },
  })).join('\n'));
  const unusualId = 'opaque/id 空%2F';
  const sources = new Map([['source', path], [unusualId, path]]);
  const handlers = createMcpTrajectoryHandlers({ sources, allowedRoots: [root],
    legacyQuery: createMcpRustQueryHandler(new RustQueryBridge(), sources, { preferPortable: true }) });
  return { root, path, unusualId, handlers, server: start({ ...handlers, cancellationMode: 'cooperative' }) };
}

describe('production MCP trajectory routing', () => {
  it.each(['sqlite', 'unavailable', 'fault'] as const)('rebuilds the Profile checkpoint after withdrawal and regrant (%s)', async (storage) => {
    const { root, path } = await fixture();
    const sources = new Map([['source', path]]);
    const registry = new AgentProfileRegistry();
    const detect = vi.spyOn(registry, 'detect');
    let epoch: number | undefined = 1;
    const positionIndex = storage === 'sqlite' ? createTrajectoryPositionIndex() : createTrajectoryPositionIndex(() => {
      if (storage === 'fault') throw new Error('Synthetic SQLite open failure');
      return undefined;
    });
    const put = vi.spyOn(positionIndex, 'put');
    const get = vi.spyOn(positionIndex, 'get');
    const handlers = createMcpTrajectoryHandlers({ sources, allowedRoots: [root], registry, positionIndex,
      authorization: () => epoch === undefined ? undefined : { path, epoch },
      legacyQuery: createMcpRustQueryHandler(new RustQueryBridge(), sources, { preferPortable: true }) });
    const server = start({ ...handlers, cancellationMode: 'cooperative', onStop: positionIndex.close });
    const page = response(await tool(server, 1, args({ limit: 1 }))).result?.structuredContent;
    if (page?.status !== 'partial') throw new Error('Expected Profile continuation');
    const continuePage = async (id: number) => response(await tool(server, id, args({ cursor: page.cursor }))).result?.structuredContent;
    const warm = await continuePage(2);
    expect(warm).toMatchObject({ status: 'complete', records: [{ ordinal: '2', text: 'last' }], usage: { examinedRecords: 2 } });
    expect(put).toHaveLastReturnedWith(storage === 'sqlite');
    expect(get).toHaveLastReturnedWith(storage === 'sqlite'
      ? expect.objectContaining({ offset: expect.any(BigInt) }) : undefined);
    epoch = undefined;
    expect(await continuePage(3)).toMatchObject({ status: 'error', error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(get).toHaveBeenCalledTimes(2);
    expect(detect).toHaveBeenCalledTimes(1);
    epoch = 2;
    expect(await continuePage(4)).toMatchObject({ status: 'complete', records: [{ ordinal: '2', text: 'last' }] });
    expect(get).toHaveLastReturnedWith(undefined);
    expect(detect).toHaveBeenCalledTimes(2);
    server.stop();
    await server.whenStopped();
    expect(positionIndex.get(put.mock.calls[0]![0])).toBeUndefined();
  });

  it('bounds the SQLite positions and retains a recently used checkpoint', () => {
    const index = createTrajectoryPositionIndex();
    const initial = { offset: 9_007_199_254_740_993n, profile: { id: 'generic', version: '1' } };
    try {
      expect(index.put('recent', initial, 2)).toBe(true);
      expect(index.put('older', initial, 2)).toBe(true);
      expect(index.get('recent')).toEqual(initial);
      expect(index.put('new', initial, 2)).toBe(true);
      expect(index.get('older')).toBeUndefined();
      expect(index.get('recent')).toEqual(initial);
    } finally { index.close(); }
    expect(index.put('after-close', initial, 2)).toBe(false);
  });

  it('reduces warm continuation reads and rescans after a v1-equivalent rewrite', async () => {
    const { root, path } = await fixture();
    const initialTime = 1_700_000_000;
    const makeRow = (text: string, padding: number) => JSON.stringify({
      type: 'user', sessionId: 'synthetic', uuid: 'synthetic-row',
      message: { role: 'user', content: text }, padding: 'x'.repeat(padding),
    }) + '\n';
    const prefix = makeRow('prefix', 8_192).repeat(10);
    const original = prefix + makeRow('before', 8_192) + makeRow('old', 8_192);
    const replacement = prefix + makeRow('before', 8_193) + makeRow('new', 8_191);
    await writeFile(path, original);
    await utimes(path, initialTime, initialTime);
    const before = await stat(path, { bigint: true });
    const sources = new Map([['source', path]]);
    const positionIndex = createTrajectoryPositionIndex();
    const get = vi.spyOn(positionIndex, 'get');
    const config = { sources, allowedRoots: [root], legacyQuery: createMcpRustQueryHandler(new RustQueryBridge(), sources, { preferPortable: true }) };
    const indexed = start({ ...createMcpTrajectoryHandlers({ ...config, positionIndex }), onStop: positionIndex.close });
    const cold = start(createMcpTrajectoryHandlers(config));
    const page = response(await tool(indexed, 1, args({ limit: 11 }))).result?.structuredContent;
    if (page?.status !== 'partial') throw new Error('Expected a trajectory continuation');
    const resume = async (server: McpReadOnlyServer, requestId: number) => {
      const result = response(await tool(server, requestId, args({ cursor: page.cursor }))).result?.structuredContent;
      if (result?.status !== 'complete') throw new Error(`Expected a complete continuation, got ${JSON.stringify(result)}`);
      return result;
    };
    const warmPage = await resume(indexed, 2);
    expect(get).toHaveLastReturnedWith(expect.objectContaining({ offset: expect.any(BigInt) }));
    const coldPage = await resume(cold, 3);
    const lastRowBytes = Buffer.byteLength(makeRow('old', 8_192));
    expect(coldPage.records).toEqual(warmPage.records);
    expect(coldPage.usage.examinedBytes).toBe(String(Buffer.byteLength(original)));
    expect(warmPage.usage.examinedBytes).toBe(String(lastRowBytes));

    await writeFile(path, replacement);
    await utimes(path, initialTime, initialTime);
    const after = await stat(path, { bigint: true });
    expect(trajectorySnapshotId('source', after)).toBe(trajectorySnapshotId('source', before));
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    const rewrittenPage = await resume(indexed, 4);
    expect(get).toHaveLastReturnedWith(undefined);
    expect(rewrittenPage.records).toMatchObject([{ ordinal: '11', byteStart: String(Buffer.byteLength(original) - lastRowBytes + 1), text: 'new' }]);
    expect(rewrittenPage.usage.examinedBytes).toBe(String(Buffer.byteLength(replacement)));
  });

  it('pins the same public stdio grant for raw, slice and spine while allowing direct rotation', async () => {
    const { root, path } = await fixture();
    const original = join(root, 'rotated-original.jsonl');
    const sibling = join(root, 'ungranted.jsonl');
    const row = (text: string) => JSON.stringify({ type: 'user', sessionId: 'synthetic', uuid: `synthetic-${text}`,
      message: { role: 'user', content: text } }) + '\n';
    await writeFile(sibling, row('ungranted-marker'));
    expect(pinStdioFileGrant(root)).toBeUndefined();
    expect(pinStdioFileGrant(join(root, 'missing.jsonl'))).toBeUndefined();
    const grant = pinStdioFileGrant(path);
    if (grant === undefined) throw new Error('Expected synthetic regular file grant');
    const sources = new Map([['source', grant.path]]);
    const authorized = (id: string) => id === 'source' ? grant.current() : undefined;
    const handlers = createMcpTrajectoryHandlers({ sources, allowedRoots: [grant.root],
      authorization: (id) => { const current = authorized(id); return current === undefined ? undefined : { path: current, epoch: 0 }; },
      legacyQuery: createPortableQuery(new PortableBridge({ allowedRoots: [grant.root] }), sources, {
        preferPortable: true, isSourceAuthorized: (id, sourcePath) => authorized(id) === sourcePath,
      }) });
    const server = start({ ...handlers, cancellationMode: 'cooperative' });
    const raw = (id: number) => call(server, id, 'tools/call', modern({ name: MCP_READ_ONLY_TOOL_NAME,
      arguments: { sourceId: 'source', limit: 1 } }));
    const spine = (id: number) => call(server, id, 'resources/read', modern({ uri: 'jsonlview://source/source/spine' }));
    const page = response(await tool(server, 1, args({ limit: 1 }))).result?.structuredContent;
    if (page?.status !== 'partial') throw new Error('Expected a generation-bound trajectory cursor');
    await rename(path, original);
    await symlink(sibling, path, 'file');
    expect(response(await raw(2)).error?.data?.code).toBe('query_failed');
    expect(response(await tool(server, 3, args())).result?.structuredContent).toMatchObject({ error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect((await spine(4))).toContain('SOURCE_NOT_AUTHORIZED');
    await rm(path);
    await writeFile(path, row('rotated-marker') + row('rotated-second') + row('rotated-third'));
    expect(await raw(5)).toContain('rotated-marker');
    expect(response(await tool(server, 6, args({ cursor: page.cursor }))).result?.structuredContent)
      .toMatchObject({ error: { code: 'STALE_CURSOR' } });
    expect(await tool(server, 7, args())).toContain('rotated-marker');
    expect(JSON.parse(response(await spine(8)).result?.contents?.[0]?.text ?? 'null'))
      .toMatchObject({ status: 'complete', entries: [{ text: 'rotated-marker' }, { text: 'rotated-second' }, { text: 'rotated-third' }] });
  });

  it.each(['2026-07-28', '2025-11-25'] as const)('serves discovery, raw records, slice cursors and bounded spine through %s JSON-RPC', async (version) => {
    const { server } = await fixture();
    const params = (value: Record<string, unknown> = {}) => version === '2026-07-28' ? modern(value) : value;
    if (version !== '2026-07-28') {
      expect(response(await call(server, 1, 'initialize', { protocolVersion: version })).result).toMatchObject({ capabilities: { tools: {}, resources: {} } });
    } else {
      expect(response(await call(server, 1, 'server/discover', modern())).result).toMatchObject({ capabilities: { tools: {}, resources: {} }, ttlMs: 0, cacheScope: 'private' });
    }
    const listed = response(await call(server, 2, 'tools/list', params())).result;
    expect(listed?.tools?.map((item) => item.name)).toEqual([MCP_READ_ONLY_TOOL_NAME, MCP_TRAJECTORY_TOOL_NAME]);
    expect(listed?.tools?.[1]?.inputSchema).toMatchObject({ additionalProperties: false, required: ['schema', 'requestId', 'sourceId', 'predicate'] });
    const raw = response(await call(server, 3, 'tools/call', params({ name: MCP_READ_ONLY_TOOL_NAME, arguments: { sourceId: 'source', limit: 1 } })));
    expect(raw.error).toBeUndefined();
    expect(raw.result?.isError).toBeUndefined();
    const first = response(await call(server, 4, 'tools/call', params({ name: MCP_TRAJECTORY_TOOL_NAME, arguments: args({ limit: 1 }) }))).result;
    expect(first?.structuredContent).toMatchObject({ status: 'partial', records: [{ ordinal: '0', text: 'first' }], reason: 'record_limit' });
    expect(JSON.parse(first?.content?.[0]?.text ?? 'null')).toEqual(first?.structuredContent);
    const payload = first?.structuredContent;
    if (payload?.status !== 'partial') throw new Error('Expected partial cursor');
    const second = response(await call(server, 5, 'tools/call', params({ name: MCP_TRAJECTORY_TOOL_NAME, arguments: args({ cursor: payload.cursor }) }))).result;
    expect(second?.structuredContent).toMatchObject({ status: 'complete', records: [{ ordinal: '2', text: 'last' }] });
    expect(response(await call(server, 6, 'resources/templates/list', params())).result?.resourceTemplates).toEqual([MCP_TRAJECTORY_SPINE_TEMPLATE]);
    expect(response(await call(server, 7, 'resources/list', params())).result?.resources).toEqual([]);
    const spine = response(await call(server, 8, 'resources/read', params({ uri: 'jsonlview://source/source/spine' }))).result;
    expect(spine?.contents?.[0]).toMatchObject({ uri: 'jsonlview://source/source/spine', mimeType: 'application/json' });
    expect(JSON.parse(spine?.contents?.[0]?.text ?? 'null')).toMatchObject({ schema: 'jsonlview.trajectory-spine.result.v1', status: 'complete',
      entries: [{ ordinal: '0' }, { ordinal: '1' }, { ordinal: '2' }], omitted: { invalidJson: 0, unknownActor: 0, toolPayloads: 0, textTruncated: 0 } });
    expect(spine?.resultType).toBe(version === '2026-07-28' ? 'complete' : undefined);
    expect(spine?.cacheScope).toBe(version === '2026-07-28' ? 'private' : undefined);
  });

  it('decodes a single encoded source segment once and compares the exact opaque binding', async () => {
    const { server, unusualId } = await fixture();
    const uri = `jsonlview://source/${encodeURIComponent(unusualId)}/spine`;
    expect(sourceIdFromSpineUri(uri)).toBe(unusualId);
    expect(response(await call(server, 1, 'resources/read', modern({ uri }))).result?.contents?.[0]?.text).toContain('"status":"complete"');
    for (const denied of ['file:///synthetic.jsonl', 'https://example.com/spine', 'jsonlview://source/source/spine?path=x',
      'jsonlview://source/source/spine#fragment', 'jsonlview://source/source/../spine', 'jsonlview://source/%73ource%252F/spine',
      'jsonlview://source/%252e%252e/spine', 'jsonlview://source/%FF/spine', 'jsonlview://source/C:\\private\\file/spine',
      'jsonlview://source/unknown/spine']) {
      expect(response(await call(server, 2, 'resources/read', modern({ uri: denied }))).error?.code, denied).toBe(-32602);
    }
    expect(response(await call(server, 3, 'resources/read', modern({ uri, path: 'private' }))).error?.code).toBe(-32602);
  });

  it('returns closed safe slice errors with identical structured and text representations', async () => {
    const { server, path } = await fixture();
    for (const [arguments_, code] of [[args({ predicate: {} }), 'INVALID_ARGUMENT'], [args({ predicate: { actor: 'owner' } }), 'INVALID_ARGUMENT'],
      [args({ predicate: { actor: 'user', extra: true } }), 'INVALID_ARGUMENT'], [args({ schema: 'unknown' }), 'INVALID_ARGUMENT'],
      [args({ sourceId: 'unknown' }), 'SOURCE_NOT_AUTHORIZED'], [args({ cursor: 'invalid' }), 'STALE_CURSOR']] as const) {
      const line = await tool(server, 1, arguments_);
      const result = response(line).result;
      expect(result).toMatchObject({ isError: true, structuredContent: { status: 'error', error: { code } } });
      expect(JSON.parse(result?.content?.[0]?.text ?? 'null')).toEqual(result?.structuredContent);
      expect(line).not.toContain(path);
    }
    expect(response(await tool(server, 2, args({ unexpected: 'private' }))).error?.code).toBe(-32602);
    vi.spyOn(TrajectorySliceQuery.prototype, 'query').mockRejectedValueOnce(new Error(`synthetic-private-content ${path}`));
    const failed = await tool(server, 3, args());
    expect(response(failed).result).toMatchObject({ isError: true, structuredContent: { error: { code: 'INTERNAL', recoverable: false } } });
    expect(failed).not.toContain('synthetic-private-content');
    expect(failed).not.toContain(path);
    expect(response(await tool(server, 4, args())).result?.structuredContent?.status).toBe('complete');
  });

  it('caps domain deadlines by the server budget and expires queued work without starting its scanner', async () => {
    const { handlers } = await fixture();
    expect(handlers.toolBudgetMs?.(MCP_TRAJECTORY_TOOL_NAME, args())).toBe(5000);
    const entered: AbortSignal[] = [];
    let release!: () => void;
    const blockingQuery = vi.fn(async ({ signal }: { signal: AbortSignal }) => new Promise((resolve) => {
      entered.push(signal); release = () => resolve({ ok: true });
    }));
    const server = start({ ...handlers, query: blockingQuery, budgetMs: 15, maxConcurrency: 1 });
    const active = tool(server, 1, args({ deadlineMs: 30_000 }));
    const queued = tool(server, 2, args({ deadlineMs: 100 }));
    expect(response(await active).error?.data?.code).toBe('request_timeout');
    expect(response(await queued).error?.data?.code).toBe('request_timeout');
    expect(entered.every((signal) => signal.aborted)).toBe(true);
    expect(blockingQuery).toHaveBeenCalledOnce();
    release();
  });
});

describe('resource admission uses the tool execution lifecycle', () => {
  it('shares queue capacity, cancellation and version capture across resource and tool requests', async () => {
    let release!: () => void;
    const readResource = vi.fn(async ({ uri }: McpReadOnlyResourceRequest) => new Promise<{ contents: { uri: string; mimeType: string; text: string }[] }>((resolve) => {
      release = () => resolve({ contents: [{ uri, mimeType: 'application/json', text: '{}' }] });
    }));
    const query = vi.fn(async () => ({ ok: true }));
    const server = start({ query, readResource, maxConcurrency: 1, maxQueuedRequests: 1 });
    const active = call(server, 1, 'resources/read', modern({ uri: 'jsonlview://source/source/spine' }));
    await call(server, 2, 'initialize', { protocolVersion: '2025-11-25' });
    const queued = call(server, 3, 'tools/call', { name: MCP_READ_ONLY_TOOL_NAME, arguments: {} });
    const overflow = response(await call(server, 4, 'resources/read', modern({ uri: 'jsonlview://source/source/spine' })));
    expect(overflow.error?.data?.code).toBe('server_busy');
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } }));
    await expect(queued).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
    const legacy = call(server, 5, 'tools/call', { name: MCP_READ_ONLY_TOOL_NAME, arguments: {} });
    release();
    expect(response(await active).result).toMatchObject({ resultType: 'complete', ttlMs: 0, cacheScope: 'private' });
    expect(response(await legacy).result?.resultType).toBeUndefined();
    expect(readResource).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledOnce();
  });

  it('cancels active resource reads and suppresses their responses before admitting the next tool', async () => {
    let resourceSignal: AbortSignal | undefined;
    const readResource = vi.fn(async ({ signal }: McpReadOnlyResourceRequest) => new Promise<never>((_resolve, reject) => {
      resourceSignal = signal; signal.addEventListener('abort', () => reject(new Error('private resource path')), { once: true });
    }));
    const server = start({ query: async () => ({ ok: true }), readResource, maxConcurrency: 1 });
    const active = call(server, 1, 'resources/read', modern({ uri: 'jsonlview://source/source/spine' }));
    const next = call(server, 2, 'tools/call', modern({ name: MCP_READ_ONLY_TOOL_NAME, arguments: {} }));
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }));
    await expect(active).resolves.toBeUndefined();
    expect(resourceSignal?.aborted).toBe(true);
    expect(response(await next).result?.structuredContent).toEqual({ ok: true });
  });

  it('expires queued resources without entering the resource handler and redacts unexpected failures', async () => {
    let release!: () => void;
    const readResource = vi.fn(async () => { throw new Error('synthetic-private-resource C:/private'); });
    const server = start({ query: async () => new Promise((resolve) => { release = () => resolve({ ok: true }); }), readResource, maxConcurrency: 1, budgetMs: 15 });
    const active = call(server, 1, 'tools/call', modern({ name: MCP_READ_ONLY_TOOL_NAME, arguments: {} }));
    const queued = call(server, 2, 'resources/read', modern({ uri: 'jsonlview://source/source/spine' }));
    expect(response(await queued).error?.data?.code).toBe('request_timeout');
    expect(readResource).not.toHaveBeenCalled();
    release(); await active;
    const line = await call(server, 3, 'resources/read', modern({ uri: 'jsonlview://source/source/spine' }));
    expect(response(line).error?.data?.code).toBe('query_failed');
    expect(line).not.toContain('private');
  });
});
