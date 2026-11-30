import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

class SmokeClient extends Client {
  #closing;

  close() {
    if (this.#closing === undefined) {
      this.#closing = Promise.resolve().then(() => super.close());
      void this.#closing.catch(() => undefined);
    }
    return this.#closing;
  }
}

const repositoryRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const serverPath = resolve(process.env.JSONLVIEW_DIST_OUTPUT ?? join(repositoryRoot, 'dist'), 'mcp-server.cjs');
const tempRoot = await mkdtemp(join(tmpdir(), 'jsonlview-mcp-sdk-'));
const failures = [];
let client;

function isQueryDenied(error) {
  return error?.code === -32000 && error.data?.code === 'query_failed';
}

function assertMessage(result, expected) {
  assert.notEqual(result.isError, true);
  assert.ok(result.content.some((item) => item.type === 'text' && item.text.includes(expected)));
}

function row(text) {
  return `${JSON.stringify({ type: 'user', sessionId: 'synthetic', uuid: `synthetic-${text}`, message: { role: 'user', content: text } })}\n`;
}

try {
  const sourcePath = join(tempRoot, 'source.jsonl');
  await writeFile(sourcePath, row('jsonlview-mcp-sdk-smoke') + row('original second record'), 'utf8');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    cwd: repositoryRoot,
    env: {
      ...(process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      JSONLVIEW_EXTENSION_PATH: repositoryRoot,
      JSONLVIEW_MCP_SOURCE_ID: 'smoke-source',
      JSONLVIEW_MCP_SOURCE_PATH: sourcePath,
    },
  });
  client = new SmokeClient({ name: 'jsonlview-mcp-interop-smoke', version: '1.0.0' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === 'jsonlview_query_records'));
  assert.ok(tools.some((tool) => tool.name === 'jsonlview_query_trajectory_slice'));

  const query = (sourceId, startOrdinal = '0') => client.callTool({
    name: 'jsonlview_query_records',
    arguments: { sourceId, startOrdinal, limit: 1, maxBytes: 4096 },
  });
  const slice = (extra = {}) => client.callTool({
    name: 'jsonlview_query_trajectory_slice',
    arguments: { schema: 'jsonlview.trajectory-slice.request.v1', requestId: 'sdk-smoke', sourceId: 'smoke-source', predicate: { actor: 'user' }, ...extra },
  });
  const spine = async () => {
    const uri = 'jsonlview://source/smoke-source/spine';
    const { contents } = await client.readResource({ uri });
    assert.equal(contents.length, 1);
    assert.equal(contents[0].uri, uri);
    assert.equal(contents[0].mimeType, 'application/json');
    return JSON.parse(contents[0].text);
  };

  assertMessage(await query('smoke-source'), 'jsonlview-mcp-sdk-smoke');
  const first = (await slice({ limit: 1 })).structuredContent;
  assert.equal(first?.status, 'partial');
  assert.deepEqual(first.records.map(({ ordinal, text }) => [ordinal, text]), [['0', 'jsonlview-mcp-sdk-smoke']]);
  assert.ok(typeof first.cursor === 'string' && first.cursor.length > 0);
  const original = await spine();
  assert.equal(original.status, 'complete');
  assert.deepEqual(original.entries.map(({ text }) => text), ['jsonlview-mcp-sdk-smoke', 'original second record']);
  await assert.rejects(query('ungranted-source'), isQueryDenied);

  await rename(sourcePath, join(tempRoot, 'retired.jsonl'));
  await assert.rejects(query('smoke-source'), isQueryDenied);
  const deniedSlice = await slice();
  assert.equal(deniedSlice.isError, true);
  assert.equal(deniedSlice.structuredContent?.error?.code, 'SOURCE_NOT_AUTHORIZED');
  const deniedSpine = await spine();
  assert.equal(deniedSpine.status, 'error');
  assert.equal(deniedSpine.error?.code, 'SOURCE_NOT_AUTHORIZED');

  await writeFile(sourcePath, row('different first record after rotation') + row('jsonlview-mcp-sdk-rotated'), { flag: 'wx' });
  assertMessage(await query('smoke-source', '1'), 'jsonlview-mcp-sdk-rotated');
  const stale = await slice({ cursor: first.cursor });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent?.error?.code, 'STALE_CURSOR');
  const fresh = (await slice()).structuredContent;
  assert.equal(fresh?.status, 'complete');
  const rotatedTexts = ['different first record after rotation', 'jsonlview-mcp-sdk-rotated'];
  assert.deepEqual(fresh.records.map(({ text }) => text), rotatedTexts);
  const rotated = await spine();
  assert.equal(rotated.status, 'complete');
  assert.deepEqual(rotated.entries.map(({ text }) => text), rotatedTexts);
} catch (error) {
  failures.push(error);
} finally {
  try {
    await client?.close();
  } catch (error) {
    failures.push(error);
  }
  try {
    await rm(tempRoot, { recursive: true, force: true });
  } catch (error) {
    failures.push(error);
  }
}

if (failures.length === 1) throw failures[0];
if (failures.length > 1) throw new AggregateError(failures, 'MCP SDK smoke encountered multiple failures.', { cause: failures[0] });
process.stdout.write('MCP SDK v1.32.2 initialize/tools/list/tools/call passed.\n');
