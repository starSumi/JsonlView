import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { createProcessSessionCatalog, McpReadOnlyServer } from '../dist/index.js';

const executable = resolve(import.meta.dirname, '../dist/cli.js');
const modern = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
// SDK 1.x Client owns the legacy initialize lifecycle. Its supported Protocol base
// still supplies real stdio framing/correlation for the stateless compatibility profile.
class StatelessSmokeClient extends Protocol {
  assertCapabilityForMethod(method) { assert.ok(['tools/list', 'tools/call'].includes(method)); }
  assertNotificationCapability() {}
  assertRequestHandlerCapability(method) { assert.equal(method, 'ping'); }
  assertTaskCapability() { throw new Error('Tasks are not supported'); }
  assertTaskHandlerCapability() { throw new Error('Tasks are not supported'); }
}
const turn = (id) => [
  { type: 'event_msg', payload: { type: 'task_started', turn_id: id } },
  { type: 'event_msg', payload: { type: 'user_message', message: `public-user-${id}` } },
  { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'PRIVATE-DEVELOPER' }] } },
  { type: 'response_item', payload: { type: 'reasoning', summary: [{ text: 'PRIVATE-REASONING' }] } },
  { type: 'response_item', payload: { type: 'function_call', name: 'safe-tool', arguments: 'PRIVATE-ARGUMENTS', call_id: id } },
  { type: 'response_item', payload: { type: 'function_call_output', call_id: id, output: 'PRIVATE-TOOL-OUTPUT' } },
  { type: 'event_msg', payload: { type: 'agent_message', message: `public-assistant-${id}` } },
  { type: 'event_msg', payload: { type: 'task_complete', turn_id: id } },
];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-sdk-session-synthetic-'));
  const db = new DatabaseSync(join(root, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,title TEXT,updated_at INTEGER,archived INTEGER)');
  for (let index = 1; index <= 3; index++) {
    const nativeId = `session-${index}`;
    const path = join(root, `${nativeId}.jsonl`);
    await writeFile(path, [{ type: 'session_meta', payload: { id: nativeId } }, ...turn('older'), ...turn('newer')].map(row => JSON.stringify(row)).join('\r\n') + '\r\n');
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run(nativeId, path, 'UNTRUSTED-PROVIDER-TITLE', index, 0);
  }
  db.close();
  return root;
}
async function manifest(root) {
  const result = {};
  for (const name of (await readdir(root)).sort()) result[name] = createHash('sha256').update(await readFile(join(root, name))).digest('hex');
  return result;
}

async function connect(root, level, version, entry = executable) {
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [entry, '--session-source', 'synthetic', level, root], cwd: dirname(entry), stderr: 'pipe' });
  let stderr = '';
  // Modern stateless requests use the official SDK protocol/transport without its legacy Client initialize wrapper.
  const client = version === '2026-07-28' ? new StatelessSmokeClient({}) : new Client({ name: 'jsonlview-session-smoke', version: '1' });
  if (version !== '2026-07-28') {
    const send = transport.send.bind(transport);
    transport.send = (message, options) => send(message.method === 'initialize'
      ? { ...message, params: { ...message.params, protocolVersion: version } } : message, options);
  }
  await client.connect(transport);
  transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
  const metadata = version === '2026-07-28' ? { _meta: modern } : {};
  return { client, transport, stderr: () => stderr,
    list: () => client.request({ method: 'tools/list', params: metadata }, ListToolsResultSchema),
    call: (name, args) => client.request({ method: 'tools/call', params: { name, arguments: args, ...metadata } }, CallToolResultSchema) };
}
const listRequest = (requestId, extra = {}) => ({ schema: 'jsonlview.session-list.request.v1', requestId, sourceId: 'synthetic', ...extra });
const readRequest = (requestId, extra = {}) => ({ schema: 'jsonlview.read-thread.request.v1', requestId,
  session: { providerId: 'codex', sourceId: 'synthetic', nativeId: 'session-3' }, ...extra });

for (const version of ['2026-07-28', '2025-11-25', '2025-06-18']) {
  test(`official SDK built-child list/read/continuation and privacy: ${version}`, { skip: process.platform !== 'win32' }, async () => {
    const root = await fixture(); const before = await manifest(root);
    const connection = await connect(root, 'content', version);
    try {
      const tools = await connection.list();
      assert.deepEqual(tools.tools.map(tool => tool.name), ['jsonlview_list_threads', 'jsonlview_read_thread']);
      const first = await connection.call('jsonlview_list_threads', listRequest('list-first', { limit: 1 }));
      assert.equal(first.isError, undefined);
      assert.equal(first.structuredContent.status, 'partial');
      assert.equal(first.structuredContent.data.items[0].nativeId, 'session-3');
      assert.equal(first.structuredContent.data.items[0].providerTitle, null);
      assert.match(first.structuredContent.data.nextCursor, /^[A-Za-z0-9_-]{43}$/u);
      const next = await connection.call('jsonlview_list_threads', listRequest('list-next', { limit: 1, cursor: first.structuredContent.data.nextCursor }));
      assert.equal(next.structuredContent.data.items[0].nativeId, 'session-2');
      const read = await connection.call('jsonlview_read_thread', readRequest('read-first', { turnLimit: 1 }));
      assert.notEqual(read.isError, true);
      assert.equal(read.structuredContent.data.turns.length, 1);
      assert.equal(read.structuredContent.data.turns[0].turnId, 'newer');
      assert.match(read.structuredContent.data.nextCursor, /^[A-Za-z0-9_-]{43}$/u);
      const older = await connection.call('jsonlview_read_thread', readRequest('read-next', { turnLimit: 1, cursor: read.structuredContent.data.nextCursor }));
      assert.equal(older.structuredContent.data.turns[0].turnId, 'older');
      assert.doesNotMatch(JSON.stringify({ first, next, read, older }), /PRIVATE-|UNTRUSTED-PROVIDER-TITLE/u);
      assert.ok(!JSON.stringify({ first, read }).includes(root));
      const unknown = await connection.call('jsonlview_list_threads', listRequest('deny', { sourceId: 'unknown' }));
      assert.equal(unknown.isError, true); assert.equal(unknown.structuredContent.error.code, 'SOURCE_NOT_AUTHORIZED');
      assert.equal(unknown.structuredContent.data, null);
      const stale = await connection.call('jsonlview_list_threads', listRequest('stale', { limit: 2, cursor: first.structuredContent.data.nextCursor }));
      assert.equal(stale.isError, true); assert.equal(stale.structuredContent.error.code, 'STALE_CURSOR');
      await assert.rejects(connection.call('jsonlview_list_threads', listRequest('invalid-path', { path: root })), { code: -32602 });
      const invalid = await connection.call('jsonlview_list_threads', listRequest('PRIVATE-/path'));
      assert.equal(invalid.structuredContent.requestId, 'invalid-request');
      assert.equal(invalid.structuredContent.error.code, 'INVALID_ARGUMENT');
      assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE-/u);
    } finally {
      await connection.client.close();
      assert.deepEqual(await manifest(root), before);
      assert.doesNotMatch(connection.stderr(), /PRIVATE-|UNTRUSTED-PROVIDER-TITLE/u);
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('metadata process capability denies title/search/content and restart invalidates cursors', { skip: process.platform !== 'win32' }, async () => {
  const root = await fixture(); let connection = await connect(root, 'metadata', '2026-07-28');
  let cursor;
  try {
    const first = await connection.call('jsonlview_list_threads', listRequest('metadata-list', { limit: 1 }));
    cursor = first.structuredContent.data.nextCursor;
    for (const options of [{ includeTitle: true }, { searchTerm: 'provider' }]) {
      const denied = await connection.call('jsonlview_list_threads', listRequest('metadata-deny', options));
      assert.equal(denied.structuredContent.error.code, 'SOURCE_NOT_AUTHORIZED');
    }
    const denied = await connection.call('jsonlview_read_thread', readRequest('metadata-read'));
    assert.equal(denied.structuredContent.error.code, 'SOURCE_NOT_AUTHORIZED');
    await connection.client.close(); connection = await connect(root, 'content', '2026-07-28');
    const old = await connection.call('jsonlview_list_threads', listRequest('restart-cursor', { limit: 1, cursor }));
    assert.equal(old.structuredContent.error.code, 'STALE_CURSOR');
  } finally { await connection.client.close(); await rm(root, { recursive: true, force: true }); }
});

test('relocated built package reads through its own exact native safety artifact', { skip: process.platform !== 'win32' }, async () => {
  const isolated = await mkdtemp(join(tmpdir(), 'jsonlview-relocated-package-synthetic-'));
  const root = await fixture(); const before = await manifest(root); let connection;
  try {
    await cp(resolve(import.meta.dirname, '../dist'), join(isolated, 'dist'), { recursive: true });
    const identity = JSON.parse(await readFile(join(isolated, 'dist/native/identity.json'), 'utf8'));
    const bytes = await readFile(join(isolated, 'dist/native/jsonl_core.win32-x64-msvc.node'));
    assert.equal(identity.abi, 2); assert.equal(identity.capability, 8);
    assert.equal(identity.sha256, createHash('sha256').update(bytes).digest('hex'));
    connection = await connect(root, 'content', '2025-11-25', join(isolated, 'dist/cli.js'));
    const list = await connection.call('jsonlview_list_threads', listRequest('isolated-list', { limit: 1 }));
    assert.equal(list.isError, undefined); assert.equal(list.structuredContent.data.items[0].nativeId, 'session-3');
    const read = await connection.call('jsonlview_read_thread', readRequest('isolated-read', { turnLimit: 1 }));
    assert.equal(read.structuredContent.data.turns[0].turnId, 'newer');
    const next = await connection.call('jsonlview_read_thread', readRequest('isolated-next', { turnLimit: 1, cursor: read.structuredContent.data.nextCursor }));
    assert.equal(next.structuredContent.data.turns[0].turnId, 'older');
  } finally {
    await connection?.client.close(); assert.deepEqual(await manifest(root), before);
    await rm(root, { recursive: true, force: true }); await rm(isolated, { recursive: true, force: true });
  }
});

test('stop settlement retains the actual work slot and waits for adapter cleanup exactly once', async () => {
  let finish; let closeCalls = 0; let deadline;
  const server = new McpReadOnlyServer({ transport: { sendLine() {}, onLine() { return () => {}; } },
    query: request => { deadline = request.deadlineMonoMs; return new Promise(resolve => { finish = resolve; }); },
    onStop: async () => { closeCalls++; } });
  server.start();
  const pending = server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    _meta: modern, name: 'jsonlview_query_records', arguments: {} } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof deadline, 'number'); server.stop(); server.stop();
  let settled = false; const stopped = server.whenStopped().then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false); assert.equal(closeCalls, 0); assert.equal(await pending, undefined);
  finish({ structuredContent: { ignored: true } }); await stopped;
  assert.equal(closeCalls, 1);
});

test('relocated metadata tools fail closed without their qualified native artifact', { skip: process.platform !== 'win32' }, async () => {
  const isolated = await mkdtemp(join(tmpdir(), 'jsonlview-missing-native-synthetic-'));
  const root = await fixture(); const before = await manifest(root); let connection;
  try {
    await cp(resolve(import.meta.dirname, '../dist'), join(isolated, 'dist'), { recursive: true });
    await rm(join(isolated, 'dist/native/jsonl_core.win32-x64-msvc.node'));
    connection = await connect(root, 'content', '2025-11-25', join(isolated, 'dist/cli.js'));
    const list = await connection.call('jsonlview_list_threads', listRequest('missing-native'));
    assert.equal(list.structuredContent.status, 'error');
    assert.equal(list.structuredContent.data, null);
    assert.equal(list.structuredContent.error.code, 'SOURCE_UNAVAILABLE');
  } finally { await connection?.client.close(); assert.deepEqual(await manifest(root), before);
    await rm(root, { recursive: true, force: true }); await rm(isolated, { recursive: true, force: true }); }
});

test('process catalog closes and rejects new capabilities without provider reads', async () => {
  const catalog = createProcessSessionCatalog([{ sourceId: 'synthetic', rootPath: resolve('unopened-synthetic-root'), contentLevel: 'metadata' }]);
  await catalog.close();
  const result = await catalog.service.list(listRequest('after-close'), { requestId: 'after-close', deadlineMonoMs: performance.now() + 1000,
    nowMonoMs: () => performance.now(), signal: new AbortController().signal });
  assert.equal(result.error.code, 'SOURCE_NOT_AUTHORIZED');
});
