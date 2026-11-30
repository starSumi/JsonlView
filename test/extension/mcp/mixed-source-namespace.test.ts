import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpServer } from '../../../packages/mcp-server/src/mcp-server-runtime';
import { createProcessSessionCatalog } from '../../../packages/mcp-server/src/mcp-session-grants';
import { createMetadataPathLeaseFactory } from '../../../packages/mcp-server/src/session-catalog/infrastructure/metadata-path-lease';
import { MCP_READ_ONLY_TOOL_NAME, type McpReadOnlyServer } from '../../../packages/mcp-server/src/mcp-read-only-server';
import { TRAJECTORY_REQUEST_SCHEMA } from '../../../packages/mcp-server/src/contracts/trajectory-slice';
import type { ContentLevel } from '../../../packages/mcp-server/src/contracts/session-catalog';

const roots: string[] = []; const servers: McpReadOnlyServer[] = []; const streams: PassThrough[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) { server.stop(); await server.whenStopped(); }
  for (const stream of streams.splice(0)) stream.destroy();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture(contentLevel: ContentLevel = 'metadata') {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-mixed-capabilities-')); roots.push(root);
  const sourcePath = join(root, 'synthetic-file.jsonl');
  await writeFile(sourcePath, ['SYNTHETIC_FILE_BODY', 'synthetic reply', 'synthetic follow-up'].map((content, index) => JSON.stringify({
    type: index === 1 ? 'assistant' : 'user', uuid: `synthetic-${index}`, sessionId: 'synthetic-session',
    message: { role: index === 1 ? 'assistant' : 'user', content },
  })).join('\n') + '\n');
  const db = new DatabaseSync(join(root, 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, updated_at INTEGER, archived INTEGER)');
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run('synthetic-thread', null, 'SYNTHETIC_PROVIDER_TITLE', 1, 0);
  } finally { db.close(); }
  const input = new PassThrough(); const output = new PassThrough(); streams.push(input, output);
  const server = await createMcpServer({ sources: [{ sourceId: 'file-source', sourcePath }],
    sessionSources: [{ sourceId: 'session-source', rootPath: root, contentLevel }], input, output,
    acquireMetadataLease: createMetadataPathLeaseFactory(join(process.cwd(), 'native/jsonl-core/jsonl_core.win32-x64-msvc.node')) });
  servers.push(server); server.start();
  let id = 0;
  const request = async (method: string, params: unknown) => {
    const reply = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }));
    if (reply === undefined) throw new Error('Expected synthetic RPC response');
    return JSON.parse(reply) as Record<string, unknown>;
  };
  await request('initialize', { protocolVersion: '2025-11-25' });
  const tool = (name: string, args: unknown) => request('tools/call', { name, arguments: args });
  return { root, sourcePath, input, output, request, tool };
}

function list(sourceId: string, extra: Record<string, unknown> = {}) {
  return { schema: 'jsonlview.session-list.request.v1', requestId: 'synthetic-list', sourceId, ...extra };
}
function read(sourceId: string) {
  return { schema: 'jsonlview.read-thread.request.v1', requestId: 'synthetic-read',
    session: { providerId: 'codex', sourceId, nativeId: 'synthetic-thread' } };
}

describe('mixed file and process-session capability namespaces', () => {
  it('keeps the registered file usable through raw query, trajectory query and spine resource', async () => {
    const f = await fixture();
    const raw = await f.tool(MCP_READ_ONLY_TOOL_NAME, { sourceId: 'file-source', limit: 1 });
    expect(raw).not.toHaveProperty('error'); expect(JSON.stringify(raw)).toContain('SYNTHETIC_FILE_BODY');
    expect(await f.tool('jsonlview_query_trajectory_slice', { schema: TRAJECTORY_REQUEST_SCHEMA, requestId: 'synthetic-slice',
      sourceId: 'file-source', predicate: { actor: 'user' }, limit: 1 })).toMatchObject({
      result: { structuredContent: { records: [{ text: 'SYNTHETIC_FILE_BODY' }] } },
    });
    const spine = await f.request('resources/read', { uri: 'jsonlview://source/file-source/spine' });
    expect(spine).toHaveProperty('result.contents'); expect(spine).not.toHaveProperty('error');
  });

  it('rechecks the standalone file grant and invalidates a Profile cursor after direct rotation', async () => {
    const f = await fixture();
    const raw = () => f.tool(MCP_READ_ONLY_TOOL_NAME, { sourceId: 'file-source', limit: 1 });
    const slice = (extra: Record<string, unknown> = {}) => f.tool('jsonlview_query_trajectory_slice', {
      schema: TRAJECTORY_REQUEST_SCHEMA, requestId: 'synthetic-rotate', sourceId: 'file-source',
      predicate: { actor: 'user' }, limit: 1, ...extra,
    });
    const spine = () => f.request('resources/read', { uri: 'jsonlview://source/file-source/spine' });
    const first = await slice() as { result: { structuredContent: { status: string; cursor?: string } } };
    const page = first.result.structuredContent;
    expect(page.status).toBe('partial');
    expect(page.cursor).toEqual(expect.any(String));
    const moved = join(f.root, 'rotated-original.jsonl');
    const unrelated = join(f.root, 'not-granted.jsonl');
    const makeRow = (content: string, role: 'user' | 'assistant' = 'user') => JSON.stringify({ type: role,
      uuid: content, sessionId: 'synthetic-session', message: { role, content } }) + '\n';
    await rename(f.sourcePath, moved);
    await writeFile(unrelated, makeRow('SYNTHETIC_UNGRANTED_BODY'));
    await symlink(unrelated, f.sourcePath, 'file');
    const denied = [await raw(), await slice(), await spine()];
    expect(denied[0]).toMatchObject({ error: { data: { code: 'query_failed' } } });
    expect(denied[1]).toMatchObject({ result: { structuredContent: { error: { code: 'SOURCE_NOT_AUTHORIZED' } } } });
    expect(JSON.stringify(denied[2])).toContain('SOURCE_NOT_AUTHORIZED');
    expect(JSON.stringify(denied)).not.toContain('SYNTHETIC_UNGRANTED_BODY');
    await rm(f.sourcePath);
    await writeFile(f.sourcePath, makeRow('SYNTHETIC_ROTATED_BODY') + makeRow('synthetic answer', 'assistant')
      + makeRow('synthetic next turn'));
    expect(await slice({ cursor: page.cursor })).toMatchObject({ result: { structuredContent: { error: { code: 'STALE_CURSOR' } } } });
    for (const reply of [await raw(), await slice(), await spine()]) {
      expect(JSON.stringify(reply)).toContain('SYNTHETIC_ROTATED_BODY');
    }
  });

  it.each(['session-source', 'unknown-source'])('rejects %s at every file entry without returning content or paths', async sourceId => {
    const f = await fixture('content');
    const replies = [
      await f.tool(MCP_READ_ONLY_TOOL_NAME, { sourceId, limit: 1 }),
      await f.tool('jsonlview_query_trajectory_slice', { schema: TRAJECTORY_REQUEST_SCHEMA, requestId: 'synthetic-denied',
        sourceId, predicate: { actor: 'user' }, limit: 1 }),
      await f.request('resources/read', { uri: `jsonlview://source/${sourceId}/spine` }),
    ];
    expect(replies[0]).toMatchObject({ error: { data: { code: 'query_failed' } } });
    expect(replies[1]).toMatchObject({ result: { isError: true,
      structuredContent: { status: 'error', error: { code: 'SOURCE_NOT_AUTHORIZED' } } } });
    expect(replies[2]).toMatchObject({ error: { code: -32602, data: { code: 'invalid_params' } } });
    const encoded = JSON.stringify(replies);
    expect(encoded).not.toContain('SYNTHETIC_FILE_BODY'); expect(encoded).not.toContain('SYNTHETIC_PROVIDER_TITLE');
    expect(encoded).not.toContain(JSON.stringify(f.root).slice(1, -1)); expect(encoded).not.toContain('synthetic-file.jsonl');
  });

  it.each(['file-source', 'unknown-source'])('rejects %s at both session tools', async sourceId => {
    const f = await fixture();
    for (const reply of [await f.tool('jsonlview_list_threads', list(sourceId)), await f.tool('jsonlview_read_thread', read(sourceId))]) {
      expect(reply).toMatchObject({ result: { isError: true, structuredContent: {
        status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' },
      } } });
      expect(JSON.stringify(reply)).not.toContain('SYNTHETIC_FILE_BODY');
    }
  });

  it('preserves the session content level when a file grant is present', async () => {
    const f = await fixture();
    for (const reply of [await f.tool('jsonlview_list_threads', list('session-source', { includeTitle: true })),
      await f.tool('jsonlview_list_threads', list('session-source', { searchTerm: 'synthetic' })),
      await f.tool('jsonlview_read_thread', read('session-source'))]) {
      expect(reply).toMatchObject({ result: { isError: true, structuredContent: {
        status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' },
      } } });
      expect(JSON.stringify(reply)).not.toContain('SYNTHETIC_PROVIDER_TITLE');
    }
  });

  it.skipIf(process.platform !== 'win32')('also routes a valid metadata session grant in the mixed runtime', async () => {
    const f = await fixture();
    expect(await f.tool('jsonlview_list_threads', list('session-source'))).toMatchObject({ result: {
      structuredContent: { status: 'complete', data: { items: [{ nativeId: 'synthetic-thread', providerTitle: null }] } },
    } });
  });

  it('rejects an ID shared by a file grant and a session grant before starting a runtime', async () => {
    const f = await fixture();
    await expect(createMcpServer({ sources: [{ sourceId: 'same-source', sourcePath: f.sourcePath }],
      sessionSources: [{ sourceId: 'same-source', rootPath: f.root, contentLevel: 'metadata' }], input: f.input, output: f.output }))
      .rejects.toThrow('Source IDs must be unique across file and session grants.');
  });
});

describe('process-session root registration', () => {
  it.each([String.raw`\\server\share`, '//server/share', String.raw`\\?\UNC\server\share`,
    String.raw`\\.\PhysicalDrive0`, String.raw`\/server/share`])('rejects a UNC or device prefix before acquiring metadata: %s', rootPath => {
    const acquireMetadataLease = vi.fn(() => { throw new Error('Unexpected metadata access'); });
    expect(() => createProcessSessionCatalog([{ sourceId: 'session-source', rootPath, contentLevel: 'metadata' }],
      { acquireMetadataLease })).toThrow('absolute local root');
    expect(acquireMetadataLease).not.toHaveBeenCalled();
  });

  it('accepts an explicit local root without reading it during registration', async () => {
    const rootPath = join(tmpdir(), 'jsonlview-unopened-synthetic-root');
    const acquireMetadataLease = vi.fn(() => { throw new Error('Unexpected metadata access'); });
    const catalog = createProcessSessionCatalog([{ sourceId: 'session-source', rootPath, contentLevel: 'metadata' }], { acquireMetadataLease });
    try { expect(acquireMetadataLease).not.toHaveBeenCalled(); }
    finally { await catalog.close(); }
  });
});
