import assert from 'node:assert/strict';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createMcpServer } from '../dist/index.js';

const root = resolve(import.meta.dirname, '..');
const executable = resolve(root, 'dist/cli.js');
const temporaryDirectories = [];

test.after(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('package manifest exposes the built CLI without exporting its side-effect entrypoint', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.bin, { 'jsonlview-mcp': './dist/cli.js' });
  assert.ok(manifest.files.includes('dist'));
  const cliSource = await readFile(executable, 'utf8');
  assert.match(cliSource, /^#!\/usr\/bin\/env node/u);
  assert.equal(manifest.exports['./cli'], undefined);
  // The package root's static library import above must not evaluate cli.js/main().
});

async function sourceFile(contents = '{"actor":"user","content":"sample"}\n') {
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-mcp-cli-'));
  temporaryDirectories.push(directory);
  const path = join(directory, 'events.jsonl');
  await writeFile(path, contents, 'utf8');
  return path;
}

function launch(args, rawIndexDirectory) {
  const env = { ...process.env };
  delete env.JSONLVIEW_MCP_RAW_INDEX_DIR;
  if (rawIndexDirectory !== undefined) env.JSONLVIEW_MCP_RAW_INDEX_DIR = rawIndexDirectory;
  return spawn(process.execPath, [executable, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

function lineReader(stream) {
  let buffer = '';
  const pending = [];
  const waiters = [];
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    while (true) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const value = buffer.slice(0, newline).replace(/\r$/u, '');
      buffer = buffer.slice(newline + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(value);
      else pending.push(value);
    }
  });
  let ended = false;
  stream.once('end', () => {
    ended = true;
    for (const waiter of waiters.splice(0)) waiter('null');
  });
  return () => pending.length > 0 ? Promise.resolve(pending.shift()) : ended ? Promise.resolve('null') : new Promise((resolveLine) => waiters.push(resolveLine));
}

async function request(child, readLine, id, method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
  return JSON.parse(await readLine());
}

function modern(params = {}) {
  return { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } };
}

test('CLI rejects malformed registration before writing protocol data and keeps paths out of diagnostics', async () => {
  const malformed = launch(['--source', 'not-an-absolute-path']);
  const stdout = [];
  const stderr = [];
  malformed.stdout.on('data', (chunk) => stdout.push(chunk));
  malformed.stderr.on('data', (chunk) => stderr.push(chunk));
  const [code] = await once(malformed, 'close');
  assert.equal(code, 2);
  assert.equal(Buffer.concat(stdout).length, 0);
  assert.match(Buffer.concat(stderr).toString('utf8'), /configuration is invalid/u);

  const privatePath = join(tmpdir(), 'does-not-exist-jsonlview-private.jsonl');
  const missingFile = launch(['--source', `private=${privatePath}`]);
  const missingOut = [];
  const missingErr = [];
  missingFile.stdout.on('data', (chunk) => missingOut.push(chunk));
  missingFile.stderr.on('data', (chunk) => missingErr.push(chunk));
  const [missingCode] = await once(missingFile, 'close');
  assert.equal(missingCode, 2);
  assert.equal(Buffer.concat(missingOut).length, 0);
  assert.doesNotMatch(Buffer.concat(missingErr).toString('utf8'), /does-not-exist-jsonlview-private/u);
});

test('built executable serves modern protocol, enforces source IDs, and exposes no source path', async () => {
  const path = await sourceFile();
  const child = launch(['--source', `local=${path}`, '--budget-ms', '5000', '--max-concurrency', '1']);
  const readLine = lineReader(child.stdout);
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  try {
    const discovery = await request(child, readLine, 1, 'server/discover', modern());
    assert.equal(discovery.result?.ttlMs, 0);
    const listed = await request(child, readLine, 2, 'tools/list', modern());
    assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), ['jsonlview_query_records', 'jsonlview_query_trajectory_slice']);
    const records = await request(child, readLine, 3, 'tools/call', modern({ name: 'jsonlview_query_records', arguments: { sourceId: 'local', limit: 10 } }));
    assert.equal(records.error, undefined);
    assert.match(JSON.stringify(records.result), /sample/u);
    assert.ok(!JSON.stringify({ discovery, listed, records }).includes(path));

    const denied = await request(child, readLine, 4, 'tools/call', modern({ name: 'jsonlview_query_records', arguments: { sourceId: 'unknown' } }));
    assert.ok(denied.error);
    const pathAttempt = await request(child, readLine, 5, 'tools/call', modern({ name: 'jsonlview_query_records', arguments: { sourceId: 'local', sourcePath: path } }));
    assert.ok(pathAttempt.error);
    assert.ok(!JSON.stringify({ denied, pathAttempt }).includes(path));
  } finally {
    child.stdin.end();
    await once(child, 'close');
  }
  assert.equal(Buffer.concat(stderr).length, 0);
});

test('built executable retains legacy initialize/tools compatibility and stops on EOF', async () => {
  const path = await sourceFile();
  const child = launch(['--source', `legacy=${path}`]);
  const readLine = lineReader(child.stdout);
  try {
    const initialized = await request(child, readLine, 1, 'initialize', { protocolVersion: '2025-11-25' });
    assert.equal(initialized.result?.protocolVersion, '2025-11-25');
    const listed = await request(child, readLine, 2, 'tools/list');
    assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), ['jsonlview_query_records', 'jsonlview_query_trajectory_slice']);
    const records = await request(child, readLine, 3, 'tools/call', { name: 'jsonlview_query_records', arguments: { sourceId: 'legacy', limit: 1 } });
    assert.equal(records.error, undefined);
    assert.match(JSON.stringify(records.result), /sample/u);
  } finally {
    child.stdin.end();
    await once(child, 'close');
  }
});

test('relocated portable package keeps legacy tools usable without a native addon', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-portable-package-synthetic-'));
  temporaryDirectories.push(directory);
  await cp(join(root, 'dist'), join(directory, 'dist'), { recursive: true });
  await rm(join(directory, 'dist/native/jsonl_core.win32-x64-msvc.node'), { force: true });
  const path = await sourceFile();
  const child = spawn(process.execPath, [join(directory, 'dist/cli.js'), '--source', `portable=${path}`], { cwd: directory, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const readLine = lineReader(child.stdout);
  try {
    const initialized = await request(child, readLine, 1, 'initialize', { protocolVersion: '2025-11-25' });
    assert.equal(initialized.result.protocolVersion, '2025-11-25');
    const records = await request(child, readLine, 2, 'tools/call', { name: 'jsonlview_query_records', arguments: { sourceId: 'portable', limit: 1 } });
    assert.equal(records.error, undefined); assert.match(JSON.stringify(records.result), /sample/u);
  } finally { child.stdin.end(); await once(child, 'close'); }
});

test('built executable accepts the older legacy protocol version', async () => {
  const path = await sourceFile();
  const child = launch(['--source', `legacy=${path}`]);
  const readLine = lineReader(child.stdout);
  try {
    const initialized = await request(child, readLine, 1, 'initialize', { protocolVersion: '2025-06-18' });
    assert.equal(initialized.result?.protocolVersion, '2025-06-18');
    const listed = await request(child, readLine, 2, 'tools/list');
    assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), ['jsonlview_query_records', 'jsonlview_query_trajectory_slice']);
  } finally {
    child.stdin.end();
    await once(child, 'close');
  }
});

test('package root exports the standalone library runtime and validates explicit source grants', async () => {
  const path = await sourceFile();
  const input = new PassThrough();
  const output = new PassThrough();
  const server = await createMcpServer({ sources: [{ sourceId: 'library', sourcePath: path }], input, output });
  server.start();
  assert.equal(server.started, true);
  server.stop();
  assert.equal(server.started, false);
  input.destroy();
  output.destroy();
  await assert.rejects(createMcpServer({ sources: [{ sourceId: '../path', sourcePath: path }], input: new PassThrough(), output: new PassThrough() }), /valid source ID/u);
});

test('library rejects Claude source IDs shared with other grant types', async () => {
  const path = await sourceFile();
  const claudeProfileSources = [{ sourceId: 'shared', sourcePath: path }];
  const input = new PassThrough();
  const output = new PassThrough();
  try {
    for (const grants of [
      { sources: [{ sourceId: 'shared', sourcePath: path }] },
      { sources: [], sessionSources: [{ sourceId: 'shared', rootPath: dirname(path), contentLevel: 'content' }] },
      { sources: [], claudeProfileSources: [...claudeProfileSources, ...claudeProfileSources] },
    ]) {
      await assert.rejects(createMcpServer({ input, output, claudeProfileSources, ...grants }), /Source IDs must be unique across grant types/u);
    }
  } finally {
    input.destroy();
    output.destroy();
  }
});

async function withRawIndexRuntime(path, openRawRecordIndexDatabase, run) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = lineReader(output);
  const server = await createMcpServer({ input, output, openRawRecordIndexDatabase,
    sources: [{ sourceId: 'local', sourcePath: path }] });
  const call = (id, method, params) => request({ stdin: input }, lines, id, method, modern(params));
  try {
    await run(server, call);
  } finally {
    server.stop();
    await server.whenStopped();
    input.destroy();
    output.destroy();
  }
}

function queryRaw(call, id, sourceId = 'local', startOrdinal = '0') {
  return call(id, 'tools/call', { name: 'jsonlview_query_records', arguments: { sourceId, startOrdinal, limit: 1 } });
}

test('durable raw opener waits for an authorized raw query and is not called by early disposal', async () => {
  const path = await sourceFile();
  let opens = 0;
  const open = () => { opens += 1; return new DatabaseSync(':memory:'); };
  await withRawIndexRuntime(path, open, async () => {});
  assert.equal(opens, 0, 'dispose before start must not open storage');
  await withRawIndexRuntime(path, open, async (server, call) => {
    server.start();
    assert.ok((await call(1, 'tools/list')).result);
    assert.equal(opens, 0, 'start and tool discovery must not open storage');
    assert.ok((await queryRaw(call, 2, 'not-granted', '1')).error);
    assert.equal(opens, 0, 'an unauthorized raw request must not open storage');
    assert.match(JSON.stringify((await queryRaw(call, 3)).result), /sample/u);
    assert.match(JSON.stringify((await queryRaw(call, 4)).result), /sample/u);
    assert.equal(opens, 1, 'the first authorized observation opens storage, later requests reuse it');
  });
});

test('durable raw index closes once and stops trying disk after a live read failure', async () => {
  const path = await sourceFile('{"content":"first"}\n{"content":"second"}\n');
  const databasePath = join(dirname(path), 'anchors.sqlite');
  let opens = 0;
  let closes = 0;
  let failedReads = 0;
  let failReads = false;
  class FaultDatabase extends DatabaseSync {
    prepare(sql) {
      if (failReads && sql.startsWith('SELECT') && sql.includes(' AS checkpoint WHERE ')) {
        failedReads += 1;
        throw new Error('synthetic cache read failure');
      }
      return super.prepare(sql);
    }

    close() {
      closes += 1;
      super.close();
    }
  }
  await withRawIndexRuntime(path, () => { opens += 1; return new FaultDatabase(databasePath); }, async (server, call) => {
    server.start();
    assert.match(JSON.stringify((await queryRaw(call, 1)).result), /first/u);
    failReads = true;
    for (const id of [2, 3]) {
      assert.match(JSON.stringify((await queryRaw(call, id, 'local', '1')).result), /second/u);
    }
    assert.equal(failedReads, 1);
    assert.equal(opens, 1);
    assert.equal(closes, 1);
  });
  assert.equal(closes, 1, 'shutdown must not close the failed durable connection again');
});

test('built runtime reuses durable raw anchors only for the current file grant and snapshot', { timeout: 25_000 }, async () => {
  const rows = (marker) => Array.from({ length: 9_000 }, (_, index) => JSON.stringify({ content: `${marker}-${index}` })).join('\n') + '\n';
  const path = await sourceFile(rows('original'));
  const alternate = await sourceFile(rows('alternate'));
  const databasePath = join(dirname(path), 'anchors.sqlite');
  const runtime = new URL('../dist/index.js', import.meta.url).href;
  const runner = `
    import { DatabaseSync } from 'node:sqlite';
    const [runtime, databasePath, grantPath] = process.argv.slice(1);
    const { createMcpServer } = await import(runtime);
    class ObservedDatabase extends DatabaseSync {
      prepare(sql) {
        const statement = super.prepare(sql);
        if (sql.startsWith('SELECT anchor_ordinal, byte_offset,')) {
          const get = statement.get.bind(statement);
          statement.get = (...args) => {
            const row = get(...args);
            if (row?.anchor_ordinal > 0n) process.stderr.write('anchor-hit\\n');
            return row;
          };
        }
        return statement;
      }
    }
    const server = await createMcpServer({ input: process.stdin, output: process.stdout,
      sources: [{ sourceId: 'local', sourcePath: grantPath }],
      openRawRecordIndexDatabase: () => new ObservedDatabase(databasePath) });
    server.start();
  `;
  async function query(grantPath, startOrdinal, sourceId = 'local') {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', runner,
      runtime, databasePath, grantPath], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const closed = once(child, 'close');
    const lines = lineReader(child.stdout);
    const diagnostics = [];
    child.stderr.on('data', (chunk) => diagnostics.push(chunk));
    let reply;
    try {
      reply = await request(child, lines, 1, 'tools/call', modern({ name: 'jsonlview_query_records',
        arguments: { sourceId, startOrdinal, limit: 1 } }));
    } finally { child.stdin.end(); }
    const [code] = await closed;
    const stderr = Buffer.concat(diagnostics).toString('utf8');
    assert.equal(code, 0, stderr);
    assert.notEqual(reply, null, stderr);
    return { reply, stderr };
  }
  const assertRow = ({ reply, stderr }, text, expectedDiagnostics) => {
    assert.equal(reply.error, undefined);
    assert.match(JSON.stringify(reply.result), new RegExp(text, 'u'));
    assert.equal(stderr, expectedDiagnostics);
  };
  assertRow(await query(path, '8500'), 'original-8500', '');
  assertRow(await query(path, '6000'), 'original-6000', 'anchor-hit\n');
  const competingConnection = new DatabaseSync(databasePath);
  try {
    competingConnection.exec('BEGIN EXCLUSIVE');
    assertRow(await query(path, '6000'), 'original-6000', '');
  } finally {
    competingConnection.close();
  }
  assertRow(await query(path, '6000'), 'original-6000', 'anchor-hit\n');
  const denied = await query(path, '6000', 'not-granted');
  assert.ok(denied.reply.error);
  assert.equal(denied.stderr, '');
  assertRow(await query(alternate, '6000'), 'alternate-6000', '');
  await rename(path, join(dirname(path), 'rotated.jsonl'));
  await writeFile(path, rows('replacement'));
  assertRow(await query(path, '6000'), 'replacement-6000', '');
  const originalDatabase = join(dirname(path), 'retired-anchors.sqlite');
  await rename(databasePath, originalDatabase);
  const invalidDatabase = Buffer.from('incomplete disposable cache');
  await writeFile(databasePath, invalidDatabase);
  assertRow(await query(path, '6000'), 'replacement-6000', '');
  assert.deepEqual(await readFile(databasePath), invalidDatabase);
  await rename(databasePath, join(dirname(path), 'invalid-anchors.sqlite'));
  assertRow(await query(path, '8500'), 'replacement-8500', '');
  assertRow(await query(path, '6000'), 'replacement-6000', 'anchor-hit\n');
});

const CLI_INDEX_FILENAME = 'jsonlview-raw-record-index-v1.sqlite';
const CLI_REBUILD_FILENAME = 'jsonlview-raw-record-index-v1-rebuild.sqlite';
const linuxPrivateRoot = process.platform === 'linux' ? process.env.JSONLVIEW_MCP_TEST_PRIVATE_ROOT : undefined;

async function packagedRawRead({ path, directory, sourceId = 'local', ordinal = '0', skipQuery = false, measure = false, grants = [], afterReady }) {
  const child = launch(['--source', `local=${path}`, '--budget-ms', '15000', ...grants], directory);
  const closed = once(child, 'close');
  const lines = lineReader(child.stdout);
  child.stderr.resume();
  const bytesRead = async () => BigInt(/^rchar:\s+(\d+)$/mu.exec(await readFile(`/proc/${child.pid}/io`, 'utf8'))[1]);
  let reply;
  let readCost;
  try {
    const ready = await request(child, lines, 1, 'tools/list', modern());
    assert.ok(ready?.result);
    await afterReady?.();
    if (!skipQuery) {
      const before = measure ? await bytesRead() : 0n;
      reply = await request(child, lines, 2, 'tools/call', modern({ name: 'jsonlview_query_records',
        arguments: { sourceId, startOrdinal: ordinal, limit: 1 } }));
      if (measure) readCost = (await bytesRead()) - before;
    }
  } finally {
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  }
  return { reply, readCost };
}

test('packaged raw still reads on Windows or with a relative index directory', { timeout: 25_000 }, async () => {
  const path = await sourceFile();
  const privatePath = join(dirname(path), 'private');
  await mkdir(privatePath, { mode: 0o700 });
  const result = await packagedRawRead({ path, directory: process.platform === 'win32' ? privatePath : './unsupported' });
  assert.match(JSON.stringify(result.reply?.result), /sample/u);
  assert.deepEqual(await readdir(privatePath), []);
});

test('packaged raw leaves a granted input in the cache directory byte-identical', {
  skip: linuxPrivateRoot === undefined && 'requires an explicit private ext-filesystem test root', timeout: 30_000,
}, async () => {
  const directory = await mkdtemp(join(linuxPrivateRoot, 'raw-overlap-'));
  temporaryDirectories.push(directory);
  const seeded = await sourceFile();
  assert.ok((await packagedRawRead({ path: seeded, directory })).reply?.result);
  const databasePath = join(directory, CLI_INDEX_FILENAME);
  const before = await readFile(databasePath);
  const path = await sourceFile();
  const profilePath = join(directory, 'overlap.jsonl');
  await writeFile(profilePath, '{"type":"response_item"}\n', { mode: 0o600 });
  for (const grants of [
    ['--source', `overlap=${databasePath}`],
    ['--profile-source', 'codex-rollout', `overlap=${profilePath}`],
  ]) {
    const result = await packagedRawRead({ path, directory, grants });
    assert.match(JSON.stringify(result.reply?.result), /sample/u);
    assert.deepEqual(await readFile(databasePath), before);
    assert.deepEqual((await readdir(directory)).sort(), [CLI_INDEX_FILENAME, 'overlap.jsonl'].sort());
  }
  const alias = join(dirname(path), 'alias.jsonl');
  const replacementAlias = join(dirname(path), 'replacement-alias.jsonl');
  await symlink(databasePath, alias);
  await symlink(path, replacementAlias);
  const aliasRead = await packagedRawRead({ path, directory, grants: ['--source', `overlap=${alias}`],
    afterReady: () => rename(replacementAlias, alias) });
  assert.match(JSON.stringify(aliasRead.reply?.result), /sample/u);
  assert.deepEqual(await readFile(databasePath), before);
  assert.match(JSON.stringify((await packagedRawRead({ path, directory })).reply?.result), /sample/u);
  assert.notDeepEqual(await readFile(databasePath), before);
});

test('packaged raw uses a private index across processes, once authorized, and never reuses a replaced snapshot', {
  skip: linuxPrivateRoot === undefined && 'requires an explicit private ext-filesystem test root', timeout: 30_000,
}, async () => {
  const directory = await mkdtemp(join(linuxPrivateRoot, 'raw-index-'));
  temporaryDirectories.push(directory);
  const rows = (marker) => Array.from({ length: 9_000 }, (_, index) =>
    `${JSON.stringify({ marker: `${marker}-${index}`, payload: 'x'.repeat(600) })}\n`).join('');
  const path = await sourceFile(rows('original'));
  const lookup = (options = {}) => packagedRawRead({ path, directory, ordinal: '6000', measure: true, ...options });
  await lookup({ skipQuery: true });
  assert.ok((await lookup({ sourceId: 'denied' })).reply.error);
  assert.deepEqual(await readdir(directory), []);

  const populate = await lookup({ ordinal: '8500' });
  assert.match(JSON.stringify(populate.reply?.result), /original-8500/u);
  assert.deepEqual(await readdir(directory), [CLI_INDEX_FILENAME]);
  const warm = await lookup();
  assert.match(JSON.stringify(warm.reply?.result), /original-6000/u);
  const cold = await lookup({ directory: undefined });
  assert.deepEqual(warm.reply.result, cold.reply.result);
  assert.ok(cold.readCost - warm.readCost > 1_000_000n, `cold ${cold.readCost}, warm ${warm.readCost}`);

  const locked = new DatabaseSync(join(directory, CLI_INDEX_FILENAME));
  try {
    locked.exec('BEGIN EXCLUSIVE');
    const degraded = await lookup();
    assert.deepEqual(degraded.reply.result, cold.reply.result);
    assert.ok(degraded.readCost - warm.readCost > 1_000_000n);
  } finally { locked.close(); }

  await rename(path, join(dirname(path), 'retired.jsonl'));
  await writeFile(path, rows('replaced'));
  const replaced = await lookup();
  assert.match(JSON.stringify(replaced.reply?.result), /replaced-6000/u);
  assert.ok(replaced.readCost - warm.readCost > 1_000_000n, `replaced ${replaced.readCost}, warm ${warm.readCost}`);
});

test('packaged raw leaves unsupported storage and unrecognized database bytes untouched', {
  skip: linuxPrivateRoot === undefined && 'requires an explicit private ext-filesystem test root', timeout: 25_000,
}, async () => {
  const directory = await mkdtemp(join(linuxPrivateRoot, 'raw-unavailable-'));
  temporaryDirectories.push(directory);
  const path = await sourceFile();
  const read = async (storage = directory) => {
    const { reply } = await packagedRawRead({ path, directory: storage });
    assert.match(JSON.stringify(reply?.result), /sample/u);
  };
  await chmod(directory, 0o755);
  await read();
  assert.deepEqual(await readdir(directory), []);
  await chmod(directory, 0o700);
  const databasePath = join(directory, CLI_INDEX_FILENAME);
  await writeFile(databasePath, 'foreign or damaged data', { mode: 0o600 });
  const rebuildJournal = join(directory, `${CLI_REBUILD_FILENAME}-journal`);
  await writeFile(rebuildJournal, 'unrecognized journal', { mode: 0o600 });
  await read();
  assert.equal(await readFile(databasePath, 'utf8'), 'foreign or damaged data');
  assert.equal(await readFile(rebuildJournal, 'utf8'), 'unrecognized journal');
  assert.deepEqual((await readdir(directory)).sort(), [CLI_INDEX_FILENAME, `${CLI_REBUILD_FILENAME}-journal`].sort());
});

for (const crash of ['initialization', 'transaction']) {
  test(`packaged raw rebuilds and reuses anchors after interrupted ${crash}`, {
    skip: linuxPrivateRoot === undefined && 'requires an explicit private ext-filesystem test root', timeout: 30_000,
  }, async () => {
    const directory = await mkdtemp(join(linuxPrivateRoot, 'raw-rebuild-'));
    temporaryDirectories.push(directory);
    const path = await sourceFile(Array.from({ length: 9_000 }, (_, index) =>
      `${JSON.stringify({ marker: `row-${index}`, payload: 'x'.repeat(600) })}\n`).join(''));
    const lookup = (options = {}) => packagedRawRead({ path, directory, ordinal: '6000', measure: true, ...options });
    const databasePath = join(directory, CLI_INDEX_FILENAME);
    const journalPath = `${databasePath}-journal`;
    let journal;
    if (crash === 'initialization') {
      await writeFile(databasePath, '', { flag: 'wx', mode: 0o600 });
    } else {
      assert.match(JSON.stringify((await lookup({ ordinal: '8500' })).reply?.result), /row-8500/u);
      const writer = spawn(process.execPath, ['--input-type=module', '-e', `
        import { DatabaseSync } from 'node:sqlite';
        const db = new DatabaseSync(process.argv[1]);
        db.exec('PRAGMA cache_size = 1; PRAGMA synchronous = FULL; BEGIN IMMEDIATE;');
        db.exec('CREATE TABLE interrupted (value BLOB); INSERT INTO interrupted VALUES (randomblob(1048576));');
        process.kill(process.pid, 'SIGKILL');
      `, databasePath], { stdio: 'ignore' });
      assert.deepEqual(await once(writer, 'close'), [null, 'SIGKILL']);
      journal = await readFile(journalPath);
      assert.ok(journal.length > 512);
      assert.equal(journal.subarray(0, 8).toString('hex'), 'd9d505f920a163d7');
    }
    const original = await readFile(databasePath);
    const denied = await lookup({ sourceId: 'denied' });
    assert.ok(denied.reply.error);
    assert.ok(!(await readdir(directory)).includes(CLI_REBUILD_FILENAME));
    const first = await Promise.all([lookup({ ordinal: '8500' }), lookup({ ordinal: '8500' })]);
    for (const result of first) assert.match(JSON.stringify(result.reply?.result), /row-8500/u);
    const warm = await lookup();
    const cold = await lookup({ directory: undefined });
    assert.deepEqual(warm.reply.result, cold.reply.result);
    assert.ok(cold.readCost - warm.readCost > 1_000_000n, `cold ${cold.readCost}, warm ${warm.readCost}`);
    assert.deepEqual(await readFile(databasePath), original);
    if (journal !== undefined) assert.deepEqual(await readFile(journalPath), journal);
    assert.deepEqual((await readdir(directory)).sort(), [CLI_INDEX_FILENAME, CLI_REBUILD_FILENAME,
      ...(journal === undefined ? [] : [`${CLI_INDEX_FILENAME}-journal`])].sort());
  });
}

test('library rejects a closed stdio stream before attaching a dead server', async () => {
  const path = await sourceFile();
  const input = new PassThrough();
  input.destroy();
  await assert.rejects(createMcpServer({ sources: [{ sourceId: 'closed', sourcePath: path }], input, output: new PassThrough() }), /stdio streams must be open/u);
});

test('built executable cooperatively cancels requests and continues serving after cancellation', async () => {
  const path = await sourceFile(Array.from({ length: 200 }, (_, index) => JSON.stringify({ actor: 'user', content: `row-${index}` })).join('\n') + '\n');
  const child = launch(['--source', `local=${path}`]);
  const readLine = lineReader(child.stdout);
  try {
    await request(child, readLine, 1, 'server/discover', modern());
    child.stdin.write([
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: modern({ name: 'jsonlview_query_records', arguments: { sourceId: 'local', limit: 200 } }) }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }),
    ].join('\n') + '\n');
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
    const ping = await request(child, readLine, 3, 'ping', modern());
    assert.equal(ping.result?.resultType, 'complete');
  } finally {
    child.stdin.end();
    await once(child, 'close');
  }
});

const profileTool = 'jsonlview_read_profile';
const profileArgs = { schema: 'jsonlview.read-profile.request.v1', sourceId: 'claude' };
const profileCall = (child, lines, id, args = {}) => request(child, lines, id,
  'tools/call', modern({ name: profileTool, arguments: { ...profileArgs, ...args } }));
const roleRow = (role, content, extra = {}) => ({ type: role, message: { role, content }, ...extra });

test('profile launch rejects unknown profiles and duplicate legacy IDs before serving', async () => {
  const path = await sourceFile();
  for (const args of [
    ['--profile-source', 'unsupported', `local=${path}`],
    ['--claude-profile-source', `local=${path}`, '--profile-source', 'codex-rollout', `local=${path}`],
  ]) {
    const child = launch(args);
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    const [code] = await once(child, 'close');
    assert.equal(code, 2);
    assert.equal(Buffer.concat(stdout).length, 0);
    assert.equal(Buffer.concat(stderr).toString('utf8').includes(path), false);
  }
});

test('profile continuation preserves physical rows and binds grants and snapshots', { timeout: 10_000 }, async () => {
  const rows = ['old', 'mid', 'new'].map((text) => JSON.stringify(roleRow('user', text)) + '\r\n');
  const path = await sourceFile(rows.join(''));
  const child = launch(['--claude-profile-source', `claude=${path}`, '--claude-profile-source', `other=${path}`]);
  const closed = once(child, 'close');
  const lines = lineReader(child.stdout);
  let cursorBeforeStop;
  const page = async (id, args = {}) => (await profileCall(child, lines, id, { limit: 1, ...args })).result.structuredContent;
  try {
    const first = (await page(1)).data;
    assert.equal(first.messages[0].text, 'new');
    assert.match(first.nextCursor, /^[A-Za-z0-9_-]{43}$/u);
    assert.equal((await page(2, { sourceId: 'other', cursor: first.nextCursor })).error.code, 'PROFILE_CURSOR_INVALID');
    assert.equal((await page(3, { limit: 2, cursor: first.nextCursor })).error.code, 'PROFILE_CURSOR_INVALID');
    const second = (await page(4, { cursor: first.nextCursor })).data;
    assert.deepEqual(second.messages[0], { role: 'user', text: 'mid', locator: {
      byteStart: String(Buffer.byteLength(rows[0])), byteEndExclusive: String(Buffer.byteLength(rows[0] + rows[1])), byteSpace: 'physical',
    } });
    const last = (await page(5, { cursor: second.nextCursor })).data;
    assert.deepEqual(last.messages.map(({ text }) => text), ['old']);
    assert.equal(last.nextCursor, undefined);
    assert.equal((await page(6, { maxScanBytes: 1 })).data.nextCursor, undefined);
    const scanBudget = Buffer.byteLength(rows[1] + rows[2]);
    const scanPage = (await page(7, { maxScanBytes: scanBudget })).data;
    assert.equal(scanPage.truncation, 'scan-limit');
    assert.match(scanPage.nextCursor, /^[A-Za-z0-9_-]{43}$/u);
    const scanNext = (await page(8, { maxScanBytes: scanBudget, cursor: scanPage.nextCursor })).data;
    assert.deepEqual(scanNext.messages.map(({ text }) => text), ['mid']);
    assert.match(scanNext.nextCursor, /^[A-Za-z0-9_-]{43}$/u);
    const scanLast = (await page(9, { maxScanBytes: scanBudget, cursor: scanNext.nextCursor })).data;
    assert.deepEqual(scanLast.messages.map(({ text }) => text), ['old']);
    assert.equal(scanLast.nextCursor, undefined);
    await writeFile(path, rows.join('') + rows[2]);
    assert.equal((await page(10, { cursor: first.nextCursor })).error.code, 'SOURCE_CHANGED');
    cursorBeforeStop = (await page(11)).data.nextCursor;
    assert.match(cursorBeforeStop, /^[A-Za-z0-9_-]{43}$/u);
    await rename(path, `${path}.original`);
    await writeFile(path, rows.join(''));
    assert.equal((await page(12, { cursor: cursorBeforeStop })).error.code, 'PROFILE_SOURCE_IDENTITY_LOST');
  } finally {
    child.stdin.end();
    await closed;
  }
  const reopened = launch(['--claude-profile-source', `claude=${path}`]);
  const reopenedClosed = once(reopened, 'close');
  try {
    const reply = await profileCall(reopened, lineReader(reopened.stdout), 1, { limit: 1, cursor: cursorBeforeStop });
    assert.equal(reply.result?.structuredContent?.error?.code, 'PROFILE_CURSOR_INVALID');
  } finally {
    reopened.stdin.end();
    await reopenedClosed;
  }
});

test('built CLI isolates four explicit profile grants in one process', { timeout: 10_000 }, async () => {
  const text = (value) => ({ type: 'text', text: value });
  const codex = { type: 'response_item', payload: { type: 'message', role: 'assistant',
    content: [{ type: 'output_text', text: 'codex visible' }] } };
  const codexUser = (content) => ({ type: 'response_item', payload: { type: 'message', role: 'user',
    content: content.map((part) => ({ type: 'input_text', text: part })) } });
  const pi = { type: 'message', message: { role: 'assistant',
    content: [text('pi visible'), { type: 'thinking', text: 'PI-PRIVATE' }, { ...text('PI-HIDDEN'), hidden: true }] } };
  const kimi = { type: 'context.append_message', message: { role: 'user', origin: { kind: 'user' },
    content: [text('kimi visible')], toolCalls: [] } };
  const kimiEvent = { type: 'agent.message.appended', kind: 'event', message: { message: { role: 'assistant',
    content: [text('kimi appended')] } } };
  const records = [roleRow('user', 'claude visible'), codexUser(['codex question']), codex,
    codexUser(['<subagent_', 'notification>PRIVATE</subagent_notification>']), pi, kimi,
    { type: 'custom_message', display: true, message: pi.message },
    { ...kimi, message: { ...kimi.message, origin: { kind: 'tool' }, content: [text('KIMI-PRIVATE')] } },
    { ...kimi, message: { ...kimi.message, origin: undefined, content: [text('KIMI-AMBIGUOUS')] } },
    { ...kimi, message: { ...kimi.message, encrypted: null, content: [text('KIMI-ENCRYPTED')] } },
    { ...kimiEvent, kind: 'unknown' }, { ...kimiEvent, message: { ...kimiEvent.message, hidden: true } }, kimiEvent];
  const path = await sourceFile(records.map((record) => JSON.stringify(record)).join('\r\n') + '\r\n');
  const profiles = [['claude-code-session', 'claude'], ['codex-rollout', 'codex'], ['pi-coding-agent', 'pi'], ['kimi-code-session', 'kimi']];
  const child = launch(profiles.flatMap(([profileId, sourceId]) => ['--profile-source', profileId, `${sourceId}=${path}`]));
  const closed = once(child, 'close');
  const lines = lineReader(child.stdout);
  try {
    for (const [index, [, sourceId]] of profiles.entries()) {
      const result = await profileCall(child, lines, index + 1, { sourceId });
      assert.ok(result, `expected a CLI response for ${sourceId}`);
      assert.equal(result.error, undefined);
      const expected = {
        claude: [['user', 'claude visible']],
        codex: [['user', 'codex question'], ['assistant', 'codex visible']],
        pi: [['assistant', 'pi visible']],
        kimi: [['user', 'kimi visible'], ['assistant', 'kimi appended']],
      }[sourceId];
      assert.deepEqual(result.result?.structuredContent?.data?.messages.map(({ role, text }) => [role, text]), expected);
      assert.equal(JSON.stringify(result).includes(path), false);
    }
    const switchDenied = await profileCall(child, lines, 5, { sourceId: 'claude', profileId: 'codex-rollout' });
    assert.equal(switchDenied.error?.code, -32602);
    const ungranted = await profileCall(child, lines, 6, { sourceId: 'other' });
    assert.equal(ungranted.result?.structuredContent?.error?.code, 'SOURCE_NOT_AUTHORIZED');
  } finally {
    child.stdin.end();
    await closed;
  }
});

test('built Claude profile grants are opt-in and isolated from legacy file grants', { timeout: 10_000 }, async () => {
  const text = 'synthetic-shared-grant-sentinel';
  const record = JSON.stringify(roleRow('user', text));
  const path = await sourceFile(record + '\n');
  for (const enabled of [false, true]) {
    const child = launch(['--source', `legacy=${path}`, ...(enabled
      ? ['--claude-profile-source', `claude=${path}`, '--session-source', 'codex', 'content', dirname(path)] : [])]);
    const closed = once(child, 'close');
    const lines = lineReader(child.stdout);
    try {
      const listed = await request(child, lines, 1, 'tools/list', modern());
      assert.equal(listed?.result?.tools.some(tool => tool.name === profileTool), enabled);
      const rawCall = (id, sourceId) => request(child, lines, id, 'tools/call',
        modern({ name: 'jsonlview_query_records', arguments: { sourceId } }));
      const raw = await rawCall(2, 'legacy');
      assert.equal(raw.error, undefined);
      assert.deepEqual(raw.result?.structuredContent?.records.map(({ raw }) => raw), [record]);

      const profile = await profileCall(child, lines, 3);
      if (!enabled) assert.equal(profile.error?.code, -32601);
      else {
        assert.equal(profile.error, undefined);
        assert.equal(profile.result?.structuredContent?.data?.messages[0]?.text, text);

        const rawDenied = await rawCall(4, 'claude');
        assert.deepEqual(rawDenied.error, { code: -32000, message: 'MCP query failed.', data: { code: 'query_failed' } });
        assert.equal(rawDenied.result, undefined);
        assert.ok(!JSON.stringify(rawDenied).includes(text));

        for (const [id, sourceId] of [[5, 'legacy'], [6, 'codex']]) {
          const denied = await profileCall(child, lines, id, { sourceId });
          assert.equal(denied.result?.isError, true);
          assert.deepEqual(denied.result?.structuredContent, {
            schema: 'jsonlview.read-profile.result.v1', status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' },
          });
          assert.ok(!JSON.stringify(denied).includes(text));
        }
        assert.equal((await profileCall(child, lines, 7, { path })).error?.code, -32602);
      }
    } finally {
      child.stdin.end();
      await closed;
    }
  }
});

test('built Claude profile read projects visible text with bounded decimal locators', { timeout: 10_000 }, async () => {
  const records = ['{malformed}\r\n', ...[
    roleRow('user', '你好', { uuid: 'PRIVATE-UUID' }),
    roleRow('user', 'PRIVATE-META', { isMeta: true }),
    roleRow('user', 'PRIVATE-SUMMARY', { isCompactSummary: true }),
    roleRow('assistant', 'PRIVATE-SIDECHAIN', { isSidechain: true }),
    roleRow('user', '<local-command-stdout>PRIVATE-COMMAND</local-command-stdout>'),
    roleRow('user', 'leading text\n<system-reminder>PRIVATE-REMINDER</system-reminder>'),
    roleRow('user', [{ type: 'text', text: 'abc<system-' }, { type: 'text', text: 'reminder>PRIVATE-SPLIT' }]),
    roleRow('user', [...Array.from({ length: 8 }, () => ({ type: 'text', text: 'safe-looking' })),
      { type: 'text', text: '<local-command-' }, { type: 'text', text: 'stdout>PRIVATE-LATE-SPLIT' }]),
    roleRow('user', [{ type: 'tool_result', content: [{ type: 'text', text: 'PRIVATE-RESULT' }] }]),
    roleRow('developer', 'PRIVATE-DEVELOPER'), roleRow('system', 'PRIVATE-SYSTEM'),
    roleRow('assistant', '', { message: { role: 'developer', content: 'PRIVATE-ROLE' } }),
    roleRow('assistant', [
      { type: 'text', text: 'OK😀after' }, { type: 'thinking', text: 'PRIVATE-THOUGHT' },
      { type: 'tool_use', text: 'PRIVATE-INPUT' }, { type: 'text', text: 'PRIVATE-HIDDEN', hidden: true },
      { type: 'text', text: 'PRIVATE-ENCRYPTED', encrypted: null },
    ]),
  ].map((row, index, rows) => JSON.stringify(row) + (index === rows.length - 1 ? '' : '\r\n'))];
  const path = await sourceFile(records.join(''));
  const child = launch(['--claude-profile-source', `claude=${path}`]);
  const closed = once(child, 'close');
  const lines = lineReader(child.stdout);
  try {
    const listed = await request(child, lines, 1, 'tools/list', modern());
    assert.deepEqual(listed?.result?.tools.map(tool => tool.name), [profileTool]);
    const reply = await profileCall(child, lines, 2, { maxCharsPerMessage: 3 });
    const result = reply.result?.structuredContent;
    assert.equal(result?.schema, 'jsonlview.read-profile.result.v1');
    assert.equal(result.status, 'partial');
    assert.equal(result.data.truncation, 'text-limit');
    const userStart = Buffer.byteLength(records[0]);
    const userEnd = userStart + Buffer.byteLength(records[1]);
    const assistantStart = Buffer.byteLength(records.slice(0, -1).join(''));
    assert.deepEqual(result.data.messages, [
      { role: 'user', text: '你好', locator: { byteStart: String(userStart), byteEndExclusive: String(userEnd), byteSpace: 'physical' } },
      { role: 'assistant', text: 'OK', locator: { byteStart: String(assistantStart), byteEndExclusive: String(Buffer.byteLength(records.join(''))), byteSpace: 'physical' } },
    ]);
    assert.ok(!JSON.stringify(reply).includes('PRIVATE-'));
    assert.equal((await profileCall(child, lines, 3, { limit: 1 })).result?.structuredContent?.data.truncation, 'message-limit');
    assert.equal((await profileCall(child, lines, 4, { maxScanBytes: 1 })).result?.structuredContent?.data.truncation, 'scan-limit');
    assert.equal((await profileCall(child, lines, 5, { limit: 17 })).error?.code, -32602);
  } finally {
    child.stdin.end();
    await closed;
  }
});

test('built Claude profile rejects replacement files and suppresses cancelled replies', { timeout: 10_000 }, async () => {
  const path = await sourceFile(JSON.stringify(roleRow('assistant', 'original')) + '\n');
  const child = launch(['--claude-profile-source', `claude=${path}`]);
  const closed = once(child, 'close');
  const lines = lineReader(child.stdout);
  try {
    assert.equal((await profileCall(child, lines, 1)).result?.structuredContent?.data?.messages[0]?.text, 'original');
    child.stdin.write([
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: modern({ name: profileTool, arguments: profileArgs }) },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } },
    ].map(message => JSON.stringify(message)).join('\n') + '\n');
    assert.equal((await request(child, lines, 3, 'ping', modern())).id, 3);
    await rename(path, `${path}.original`);
    await writeFile(path, JSON.stringify(roleRow('user', 'replacement')));
    const denied = await profileCall(child, lines, 4);
    assert.equal(denied.id, 4);
    assert.equal(denied.result?.structuredContent?.error?.code, 'PROFILE_SOURCE_IDENTITY_LOST');
    assert.ok(!JSON.stringify(denied).includes('replacement'));
  } finally {
    child.stdin.end();
    await closed;
  }
});

test('SIGTERM stops the server and closes the standalone CLI process', async () => {
  const path = await sourceFile();
  const child = launch(['--source', `local=${path}`]);
  try {
    await new Promise((resolveReady) => setTimeout(resolveReady, 30));
    child.kill('SIGTERM');
    const [code] = await once(child, 'close');
    assert.ok(code === 143 || code === null, `unexpected signal exit status: ${String(code)}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});
