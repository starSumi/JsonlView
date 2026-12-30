import { appendFile, mkdtemp, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const entryPoint = fileURLToPath(new URL('../../src/mcp-server.ts', import.meta.url));
const text = 'synthetic profile probe';
const content = [{ type: 'text', text }];
const profiles = [
  ['claude-code-session', { type: 'user', message: { role: 'user', content: text } }],
  ['codex-rollout', { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }],
  ['pi-coding-agent', { type: 'message', message: { role: 'user', content } }],
  ['kimi-code-session', { type: 'context.append_message', message: { role: 'user', origin: { kind: 'user' }, content, toolCalls: [] } }],
] as const;
let directory: string | undefined;
let serverPath: string;
const files: string[] = [];

async function writeFixture(path: string, payload: string): Promise<void> {
  await writeFile(path, payload, { flag: 'wx' });
  files.push(path);
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'jsonlview-profile-sidecar-'));
  const builtSidecar = process.env.JSONLVIEW_TEST_MCP_SIDECAR;
  if (builtSidecar !== undefined) {
    serverPath = resolve(builtSidecar);
  } else {
    serverPath = join(directory, 'sidecar.cjs');
    const result = await build({ entryPoints: [entryPoint], bundle: true, platform: 'node', format: 'cjs',
      target: 'node22', write: false });
    await writeFixture(serverPath, result.outputFiles[0]!.text);
  }
  for (const [profileId, row] of profiles) await writeFixture(join(directory, `${profileId}.jsonl`), `${JSON.stringify(row)}\n`);
});

afterAll(async () => {
  for (const file of files) await unlink(file);
  if (directory !== undefined) await rmdir(directory);
});

function launch(profileId: string, sourcePath: string) {
  return new StdioClientTransport({ command: process.execPath, args: [serverPath], stderr: 'pipe', env: {
    JSONLVIEW_MCP_SOURCE_ID: 'probe', JSONLVIEW_MCP_SOURCE_PATH: sourcePath, JSONLVIEW_MCP_PROFILE: profileId,
  } });
}

async function closeAndWait(client: Client, transport: StdioClientTransport): Promise<void> {
  const pid = transport.pid;
  await client.close();
  if (pid === null) return;
  const deadline = performance.now() + 2_000;
  for (;;) {
    try { process.kill(pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw error;
    }
    if (performance.now() >= deadline) throw new Error('Profile sidecar did not exit');
    await delay(25);
  }
}

describe('packaged MCP profile mode', () => {
  it.each(profiles)('reads the %s grant without exposing raw query tools', async (profileId) => {
    const sourcePath = join(directory!, `${profileId}.jsonl`);
    const client = new Client({ name: 'profile-sidecar-test', version: '1.0.0' });
    try {
      await client.connect(launch(profileId, sourcePath));
      expect(client.getServerCapabilities()).toEqual({ tools: {}, resources: {} });
      const uri = 'jsonlview://guide/query-syntax';
      expect((await client.listResources()).resources).toMatchObject([{ uri, mimeType: 'application/json' }]);
      const { contents } = await client.readResource({ uri });
      expect(contents).toMatchObject([{ uri, text: expect.stringContaining(profileId) }]);
      expect((await client.listResourceTemplates()).resourceTemplates).toEqual([]);
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name)).toEqual(['jsonlview_read_profile']);
      const call = (sourceId: string) => client.callTool({ name: 'jsonlview_read_profile', arguments: {
        schema: 'jsonlview.read-profile.request.v1', sourceId,
      } });
      const reply = await call('probe');
      expect(reply.structuredContent).toMatchObject({ status: 'ok', data: { messages: [{ role: 'user', text }] } });
      expect(JSON.stringify(reply)).not.toContain('jsonlview-profile-sidecar-');
      const denied = await call('ungranted');
      expect(denied).toMatchObject({ isError: true, structuredContent: { error: { code: 'SOURCE_NOT_AUTHORIZED' } } });
    } finally { await client.close(); }
  });

  it.each(['unknown-profile', ''])('rejects an invalid profile (%j) instead of falling back to raw mode', async (profileId) => {
    const client = new Client({ name: 'profile-sidecar-test', version: '1.0.0' });
    const transport = launch(profileId, join(directory!, 'claude-code-session.jsonl'));
    try { await expect(client.connect(transport)).rejects.toThrow(); }
    finally { await client.close(); }
  });

  it.each(profiles)('paginates and fences the %s grant across append, rotation and restart', async (profileId, row) => {
    const sourcePath = join(directory!, `${profileId}-lifecycle.jsonl`);
    const rotatedPath = `${sourcePath}.rotated`;
    const line = (label: string) => `${JSON.stringify(row).replace(text, label)}\n`;
    const older = line('older message');
    const latest = line('latest message');
    const olderSize = Buffer.byteLength(older);
    const fileSize = olderSize + Buffer.byteLength(latest);
    const client = new Client({ name: 'profile-lifecycle', version: '1.0.0' });
    const restarted = new Client({ name: 'profile-lifecycle-restart', version: '1.0.0' });
    const initialTransport = launch(profileId, sourcePath);
    const restartedTransport = launch(profileId, sourcePath);
    const request = (connection: Client, cursor?: string, limit = 1) => connection.callTool({
      name: 'jsonlview_read_profile', arguments: {
        schema: 'jsonlview.read-profile.request.v1', sourceId: 'probe', limit, ...(cursor === undefined ? {} : { cursor }),
      },
    });
    const expectMessage = (body: unknown, label: string, start: number, end: number) => {
      expect(body).toMatchObject({ data: { messages: [{ role: 'user', text: label, locator: {
        byteStart: String(start), byteEndExclusive: String(end), byteSpace: 'physical',
      } }] } });
    };
    const expectDenied = (reply: Awaited<ReturnType<typeof request>>, code: string) => {
      expect(reply).toMatchObject({ isError: true, structuredContent: { status: 'error', data: null, error: { code } } });
      expect(JSON.stringify(reply)).not.toContain('replacement message');
    };
    const readCursor = (body: unknown) => {
      expect(body).toMatchObject({ status: 'partial', error: null, data: { truncation: 'message-limit', nextCursor: expect.any(String) } });
      return (body as { data: { nextCursor: string } }).data.nextCursor;
    };
    await writeFile(sourcePath, older + latest, { flag: 'wx' });
    const exercise = async () => {
      await client.connect(initialTransport);
      const first = (await request(client)).structuredContent;
      expectMessage(first, 'latest message', olderSize, fileSize);
      const nextCursor = readCursor(first);
      expectDenied(await request(client, nextCursor, 2), 'PROFILE_CURSOR_INVALID');
      const second = (await request(client, nextCursor)).structuredContent;
      expectMessage(second, 'older message', 0, olderSize);
      expect(second).toMatchObject({ status: 'ok', error: null, data: { truncation: null } });
      expect(second).not.toHaveProperty('data.nextCursor');

      const appended = line('appended message');
      await appendFile(sourcePath, appended);
      expectDenied(await request(client, nextCursor), 'SOURCE_CHANGED');
      const appendedPage = (await request(client)).structuredContent;
      expectMessage(appendedPage, 'appended message', fileSize, fileSize + Buffer.byteLength(appended));
      const priorProcessCursor = readCursor(appendedPage);
      expect(initialTransport.pid).not.toBeNull();
      await closeAndWait(client, initialTransport);

      await restarted.connect(restartedTransport);
      expectDenied(await request(restarted, priorProcessCursor), 'PROFILE_CURSOR_INVALID');
      const restartedPage = (await request(restarted)).structuredContent;
      expectMessage(restartedPage, 'appended message', fileSize, fileSize + Buffer.byteLength(appended));
      const liveCursor = readCursor(restartedPage);

      await rename(sourcePath, rotatedPath);
      const replacement = line('replacement message');
      await writeFile(sourcePath, replacement, { flag: 'wx' });
      expectDenied(await request(restarted), 'PROFILE_SOURCE_IDENTITY_LOST');
      await unlink(sourcePath);
      await rename(rotatedPath, sourcePath);
      expectDenied(await request(restarted, liveCursor), 'PROFILE_SOURCE_IDENTITY_LOST');
    };
    const [outcome] = await Promise.allSettled([exercise()]);
    const closing = await Promise.allSettled([closeAndWait(client, initialTransport), closeAndWait(restarted, restartedTransport)]);
    const cleanup = closing.some((result) => result.status === 'rejected') ? [] : await Promise.allSettled([
      rm(sourcePath, { force: true }), rm(rotatedPath, { force: true }),
    ]);
    const errors = [outcome, ...closing, ...cleanup].flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Profile exercise or cleanup failed');
  }, 20_000);
});
