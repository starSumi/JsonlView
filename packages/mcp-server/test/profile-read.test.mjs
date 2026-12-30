import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createMcpProfileRead } from '../dist/mcp-profile-read.js';
import { createMcpServer } from '../dist/mcp-server-runtime.js';

const row = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
const grant = (path) => ({ sourceId: 'synthetic', sourcePath: path });
const request = (signal = new AbortController().signal) => ({
  toolName: 'jsonlview_read_profile', signal,
  arguments: { schema: 'jsonlview.read-profile.request.v1', sourceId: 'synthetic' },
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-profile-barrier-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'profile.jsonl');
  await writeFile(path, row('original'));
  const probe = await open(path, 'r');
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  return { path, prototype };
}

function pauseRead(t, prototype) {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const read = prototype.read;
  t.mock.method(prototype, 'read', async function (...args) {
    const result = await read.apply(this, args);
    entered.resolve(this);
    await released.promise;
    return result;
  });
  return { entered: entered.promise, release: released.resolve };
}

test('a Codex grant reads only its declared message shape from a mixed file', async (t) => {
  const { path } = await fixture(t);
  const codex = (role, type, text) => ({ type: 'response_item', payload: {
    type: 'message', role, content: [{ type, text }],
  } });
  await appendFile(path, [
    codex('user', 'input_text', 'question'),
    codex('assistant', 'input_text', 'wrong block'),
    codex('assistant', 'output_text', 'answer'),
    codex('user', 'input_text', '<environment_context>private</environment_context>'),
    { type: 'response_item', payload: { type: 'function_call_output', output: 'tool text' } },
  ].map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  const adapter = await createMcpProfileRead([{ ...grant(path), profileId: 'codex-rollout' }]);
  try {
    assert.deepEqual((await adapter.query(request())).structuredContent.data.messages.map(({ role, text }) => [role, text]),
      [['user', 'question'], ['assistant', 'answer']]);
  } finally {
    await adapter.close();
  }
});

test('cancellation during a physical read returns no text and leaves the grant usable', { timeout: 5000 }, async (t) => {
  const { path, prototype } = await fixture(t);
  const adapter = await createMcpProfileRead([grant(path)]);
  const barrier = pauseRead(t, prototype);
  const controller = new AbortController();
  const pending = adapter.query(request(controller.signal));
  try {
    const handle = await barrier.entered;
    controller.abort();
    barrier.release();
    assert.equal((await pending).structuredContent.error.code, 'CANCELLED');
    assert.equal((await adapter.query(request())).structuredContent.data.messages[0].text, 'original');
    assert.notEqual(handle.fd, -1);
    await adapter.close();
    assert.equal(handle.fd, -1);
  } finally {
    barrier.release();
    await pending;
    await adapter.close();
  }
});

test('append during a physical read returns SOURCE_CHANGED and allows a retry on the same grant', { timeout: 5000 }, async (t) => {
  const { path, prototype } = await fixture(t);
  const adapter = await createMcpProfileRead([grant(path)]);
  const barrier = pauseRead(t, prototype);
  const pending = adapter.query(request());
  try {
    const handle = await barrier.entered;
    await appendFile(path, row('appended'));
    barrier.release();
    const changed = await pending;
    assert.equal(changed.isError, true);
    assert.equal(changed.structuredContent.error.code, 'SOURCE_CHANGED');
    assert.equal(changed.structuredContent.data, null);
    assert.notEqual(handle.fd, -1);

    const retry = (await adapter.query(request())).structuredContent;
    assert.equal(retry.status, 'ok');
    assert.equal(retry.error, null);
    assert.deepEqual(retry.data.messages.map(({ text }) => text), ['original', 'appended']);
  } finally {
    barrier.release();
    await pending;
    await adapter.close();
  }
});

test('transient observation failure returns no data and preserves the pinned handle', async (t) => {
  const { path, prototype } = await fixture(t);
  const adapter = await createMcpProfileRead([grant(path)]);
  const stat = prototype.stat;
  let pinned;
  let observations = 0;
  t.mock.method(prototype, 'stat', function (...args) {
    pinned ??= this;
    assert.equal(this, pinned);
    if (++observations === 2) throw Object.assign(new Error('synthetic I/O failure'), { code: 'EIO' });
    return stat.apply(this, args);
  });
  try {
    const result = await adapter.query(request());
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.data, null);
    assert.equal(result.structuredContent.error.code, 'PROFILE_SOURCE_UNAVAILABLE');
    assert.notEqual(pinned.fd, -1);
    assert.equal((await adapter.query(request())).structuredContent.data.messages[0].text, 'original');
  } finally {
    await adapter.close();
  }
});

test('oversized physical record returns no text, even after reading a newer valid record', async (t) => {
  const { path } = await fixture(t);
  await writeFile(path, row('\u00e9'.repeat(512 * 1024)) + row('newer'));
  const adapter = await createMcpProfileRead([grant(path)]);
  try {
    const result = await adapter.query(request());
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, 'RECORD_TOO_LARGE');
    assert.equal(result.structuredContent.data, null);
  } finally {
    await adapter.close();
  }
});

test('replacement during a physical read latches identity loss even after restoration', { timeout: 5000 }, async (t) => {
  const { path, prototype } = await fixture(t);
  const adapter = await createMcpProfileRead([grant(path)]);
  const barrier = pauseRead(t, prototype);
  const pending = adapter.query(request());
  try {
    const handle = await barrier.entered;
    await rename(path, `${path}.saved`);
    await writeFile(path, row('replacement'));
    barrier.release();
    const lost = (await pending).structuredContent;
    assert.equal(lost.error.code, 'PROFILE_SOURCE_IDENTITY_LOST');
    assert.equal(lost.data, null);
    assert.equal(handle.fd, -1);
    await rm(path);
    await rename(`${path}.saved`, path);
    assert.deepEqual((await adapter.query(request())).structuredContent, lost);
  } finally {
    barrier.release();
    await pending;
    await adapter.close();
  }
});

for (const closeReason of ['explicit stop', 'output finish']) test(`unstarted server closes its lifetime grant handle on ${closeReason}`, { timeout: 5000 }, async (t) => {
  const { path, prototype } = await fixture(t);
  const handles = new Set();
  const stat = prototype.stat;
  t.mock.method(prototype, 'stat', function (...args) {
    handles.add(this);
    return stat.apply(this, args);
  });
  const output = new PassThrough({ autoDestroy: false });
  const server = await createMcpServer({ sources: [], claudeProfileSources: [grant(path)], input: new PassThrough(), output });
  t.after(async () => { server.stop(); await server.whenStopped(); });
  if (closeReason === 'explicit stop') server.stop();
  else {
    const finished = once(output, 'finish');
    output.end();
    await finished;
    assert.equal(output.destroyed, false);
  }
  await server.whenStopped();
  assert.equal(handles.size, 1);
  assert.equal([...handles][0].fd, -1);
});

test('output finish cancels an in-flight profile read and closes its grant after settlement', { timeout: 5000 }, async (t) => {
  const { path, prototype } = await fixture(t);
  const input = new PassThrough();
  const output = new PassThrough({ autoDestroy: false });
  const replies = [];
  output.on('data', (chunk) => replies.push(chunk.toString()));
  const server = await createMcpServer({ sources: [], claudeProfileSources: [grant(path)], input, output });
  const barrier = pauseRead(t, prototype);
  try {
    server.start();
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } }) + '\n');
    const [initialized] = await once(output, 'data');
    assert.deepEqual(JSON.parse(initialized.toString()).result.capabilities, { tools: {}, resources: {} });
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: request().toolName, arguments: request().arguments } }) + '\n');
    const handle = await barrier.entered;
    const finished = once(output, 'finish');
    output.end();
    await finished;
    assert.equal(server.started, false);
    assert.notEqual(handle.fd, -1);
    barrier.release();
    await server.whenStopped();
    assert.equal(handle.fd, -1);
    assert.equal(replies.length, 1);
  } finally {
    barrier.release();
    server.stop();
    await server.whenStopped();
    input.destroy();
    output.destroy();
  }
});

test('replacement while verifying the publication snapshot cannot return text', { timeout: 5000 }, async (t) => {
  const { path, prototype } = await fixture(t);
  const adapter = await createMcpProfileRead([grant(path)]);
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const stat = prototype.stat;
  let calls = 0;
  t.mock.method(prototype, 'stat', async function (...args) {
    const result = await stat.apply(this, args);
    if (++calls === 2) {
      entered.resolve();
      await released.promise;
    }
    return result;
  });
  const pending = adapter.query(request());
  try {
    await entered.promise;
    await rename(path, `${path}.saved`);
    await writeFile(path, row('replacement'));
    released.resolve();
    const result = (await pending).structuredContent;
    assert.equal(result.error.code, 'PROFILE_SOURCE_IDENTITY_LOST');
    assert.equal(result.data, null);
  } finally {
    released.resolve();
    await pending;
    await adapter.close();
  }
});

test('failed registration closes handles acquired for earlier grants', async (t) => {
  const { path, prototype } = await fixture(t);
  const handles = new Set();
  const stat = prototype.stat;
  t.mock.method(prototype, 'stat', function (...args) {
    handles.add(this);
    return stat.apply(this, args);
  });
  await assert.rejects(createMcpProfileRead([grant(path), { sourceId: 'missing', sourcePath: `${path}.missing` }]));
  assert.equal(handles.size, 1);
  assert.equal([...handles][0].fd, -1);
});
