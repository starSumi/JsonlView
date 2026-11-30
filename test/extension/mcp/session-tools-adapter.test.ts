import { DatabaseSync } from 'node:sqlite';
import * as fsPromises from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostSessionMcpController } from '../../../src/extension/mcp/session-tools-adapter';
import { McpReadOnlyServer } from '../../../src/extension/mcp/read-only-server';
import { OpsStore } from '../../../src/extension/mcp/ops-store';
import { createMetadataPathLeaseFactory, type AcquireMetadataPathLease } from '../../../packages/mcp-server/src/session-catalog/infrastructure/metadata-path-lease';
import { SessionDomainError } from '../../../packages/mcp-server/src/session-catalog/application/errors';

const roots: string[] = [];
const controllers: HostSessionMcpController[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map(controller => controller.dispose()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function fixture(acquireMetadataLease: AcquireMetadataPathLease = createMetadataPathLeaseFactory(join(process.cwd(), 'native/jsonl-core/jsonl_core.win32-x64-msvc.node'))) {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-host-synthetic-')); roots.push(root);
  const metadataPath = join(root, 'state_5.sqlite');
  const db = new DatabaseSync(metadataPath);
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, updated_at INTEGER, archived INTEGER)');
  for (const [index, nativeId] of ['synthetic-a', 'synthetic-b'].entries()) {
    const path = join(root, nativeId + '.jsonl');
    const rows = [{ type: 'session_meta', payload: { id: nativeId } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'synthetic-turn' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'synthetic public question' } },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'synthetic public answer' } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'synthetic-turn' } }];
    await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run(nativeId, path, 'synthetic provider title', 100 - index, 0);
  }
  db.close();
  const observations = new OpsStore();
  let trusted = true;
  let sources = [{ sourceId: 'synthetic-source', rootPath: root, metadataPath }];
  const sourceReader = vi.fn(() => sources);
  const controller = new HostSessionMcpController({ sources: sourceReader, isTrusted: () => trusted, observations,
    acquireMetadataLease }); controllers.push(controller);
  const list = { schema: 'jsonlview.session-list.request.v1' as const, requestId: 'synthetic-list', sourceId: 'synthetic-source', limit: 1 };
  const read = { schema: 'jsonlview.read-thread.request.v1' as const, requestId: 'synthetic-read', session: { providerId: 'codex' as const, sourceId: 'synthetic-source', nativeId: 'synthetic-a' } };
  return { root, metadataPath, controller, sourceReader, observations, list, read,
    trust: (value: boolean) => { trusted = value; }, removeSources: () => { sources = []; } };
}
async function manifest(root: string) {
  return Object.fromEntries(await Promise.all((await readdir(root)).sort().map(async name => [name, createHash('sha256').update(await readFile(join(root, name))).digest('hex')])));
}
function call(server: McpReadOnlyServer, id: number, args: unknown) {
  return server.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: {
    name: 'jsonlview_list_threads', arguments: args, _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {},
    },
  } }));
}

describe.skipIf(process.platform !== 'win32')('composed qualified Windows Host session tools against real synthetic SQLite and JSONL', () => {
  it('registration is inert and source registration alone grants no access', async () => {
    const f = await fixture();
    expect(f.sourceReader).not.toHaveBeenCalled();
    expect(f.observations.snapshot()).toMatchObject({ availability: 'not-owned', runtimeState: 'unknown' });
    await expect(f.controller.list(f.list)).rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    expect(f.observations.snapshot().recentEvents).toEqual([]);
    expect(await f.controller.grant('missing', 'metadata')).toBe(false);
  });

  it('metadata allows real list, titles and content require separate explicit scope', async () => {
    const f = await fixture(); const before = await manifest(f.root);
    expect(await f.controller.grant('synthetic-source', 'metadata')).toBe(true);
    expect(f.observations.snapshot().availability).toBe('not-owned');
    const list = await f.controller.list(f.list);
    expect(list).toMatchObject({ status: 'partial', data: { items: [{ nativeId: 'synthetic-a', providerTitle: null }] } });
    expect(await f.controller.list({ ...f.list, includeTitle: true })).toMatchObject({ status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(await f.controller.read(f.read)).toMatchObject({ status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(await f.controller.grant('synthetic-source', 'metadata-with-title')).toBe(true);
    expect(await f.controller.list({ ...f.list, includeTitle: true })).toMatchObject({ data: { items: [{ providerTitle: 'synthetic provider title' }] } });
    expect(await f.controller.read(f.read)).toMatchObject({ status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(await f.controller.grant('synthetic-source', 'content')).toBe(true);
    const read = await f.controller.read(f.read);
    expect(read.status).toBe('complete');
    expect(JSON.stringify(read)).toContain('synthetic public question');
    expect(JSON.stringify(read)).toContain('synthetic public answer');
    expect(f.observations.snapshot()).toMatchObject({ availability: 'known', runtimeState: 'ready', transport: 'none', sourceGrants: { count: 1, contentEnabledCount: 1 } });
    expect(f.observations.diagnostics()).not.toContain('synthetic public');
    expect(f.observations.diagnostics()).not.toContain(f.root.replaceAll('\\', '\\\\'));
    await f.controller.revoke();
    expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'stopped', sourceGrants: { count: 0 } });
    expect(await manifest(f.root)).toEqual(before);
  });

  it('awaits actual stop settlement and clears process cursors on revoke/regrant', async () => {
    const f = await fixture(); await f.controller.grant('synthetic-source', 'metadata');
    const first = await f.controller.list(f.list);
    if (first.status === 'error') throw new Error('Expected synthetic list');
    const cursor = first.data.nextCursor;
    expect(cursor).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const revoke = f.controller.revoke();
    expect(f.controller.grantedSources()).toEqual([]);
    await revoke;
    expect(f.observations.snapshot().runtimeState).toBe('stopped');
    await f.controller.grant('synthetic-source', 'metadata');
    expect(await f.controller.list({ ...f.list, cursor: cursor! })).toMatchObject({ status: 'error', data: null, error: { code: 'STALE_CURSOR' } });
  });

  it('keeps WAL and unsupported metadata degraded until a successful qualified operation', async () => {
    const f = await fixture();
    const wal = new DatabaseSync(f.metadataPath); wal.exec('PRAGMA journal_mode = WAL'); wal.close();
    const before = await manifest(f.root);
    await f.controller.grant('synthetic-source', 'metadata');
    expect(await f.controller.list(f.list)).toMatchObject({ status: 'error', error: { code: 'SOURCE_UNAVAILABLE' } });
    expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'degraded', activity: { failed: 1 } });
    expect(await manifest(f.root)).toEqual(before);
    expect(await f.controller.list({ ...f.list, includeTitle: true })).toMatchObject({ status: 'error', error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(f.observations.snapshot().runtimeState).toBe('degraded');
    const unsupported = new DatabaseSync(f.metadataPath); unsupported.exec('PRAGMA journal_mode = DELETE; PRAGMA user_version = 6'); unsupported.close();
    expect(await f.controller.list(f.list)).toMatchObject({ status: 'error', error: { code: 'UNSUPPORTED_PROVIDER' } });
    expect(f.observations.snapshot().runtimeState).toBe('degraded');
    const supported = new DatabaseSync(f.metadataPath); supported.exec('PRAGMA user_version = 0'); supported.close();
    expect(await f.controller.list(f.list)).toMatchObject({ status: 'partial' });
    expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'ready', activity: { partial: 1, denied: 1, failed: 2 } });
    await f.controller.revoke();
    expect(f.observations.snapshot().runtimeState).toBe('stopped');
  });

  it.each(['SOURCE_CHANGED', 'INTERNAL', 'BUDGET_EXCEEDED', 'SERVER_BUSY'] as const)('reports injected %s lease failure and recovers through the real adapter', async code => {
    const qualifiedLease = createMetadataPathLeaseFactory(join(process.cwd(), 'native/jsonl-core/jsonl_core.win32-x64-msvc.node'));
    let fail = true;
    const f = await fixture(path => { if (fail) throw new SessionDomainError(code); return qualifiedLease(path); });
    await f.controller.grant('synthetic-source', 'metadata');
    expect(await f.controller.list(f.list)).toMatchObject({ status: 'error', error: { code } });
    expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'degraded', recentEvents: [{ status: 'failed', errorCode: code }] });
    fail = false;
    expect(await f.controller.list(f.list)).toMatchObject({ status: 'partial' });
    expect(f.observations.snapshot().runtimeState).toBe('ready');
  });

  it('degrades on canonical queue rejection, preserves health through invalid/denied/cancelled outcomes, and recovers on completion', async () => {
    const f = await fixture(); await f.controller.grant('synthetic-source', 'metadata');
    const server = f.controller.start({ sendLine() {}, onLine: () => () => {} });
    // Admit synchronously before provider awaits resume: two running plus eight waiting.
    const pending = Array.from({ length: 10 }, (_, id) => call(server, id, f.list));
    const busy = JSON.parse((await call(server, 10, f.list))!);
    expect(busy.result.structuredContent).toMatchObject({ status: 'error', error: { code: 'SERVER_BUSY' } });
    expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'degraded', activity: { active: 2, queued: 8, failed: 1 } });
    for (let requestId = 0; requestId < 10; requestId += 1) {
      await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }));
    }
    expect(await Promise.all(pending)).toEqual(Array(10).fill(undefined));
    await vi.waitFor(() => expect(f.observations.snapshot().activity).toMatchObject({ active: 0, queued: 0 }));
    expect(f.observations.snapshot().runtimeState).toBe('degraded');
    const invalid = JSON.parse((await call(server, 11, { ...f.list, requestId: 'x'.repeat(4096) }))!);
    expect(invalid.result.structuredContent.error.code).toBe('INVALID_ARGUMENT');
    const denied = JSON.parse((await call(server, 12, { ...f.list, includeTitle: true }))!);
    expect(denied.result.structuredContent.error.code).toBe('SOURCE_NOT_AUTHORIZED');
    expect(f.observations.snapshot().runtimeState).toBe('degraded');
    const recovered = JSON.parse((await call(server, 13, { ...f.list, limit: 2 }))!);
    expect(recovered.result.structuredContent.status).toBe('complete');
    expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'ready', activity: { completed: 1, denied: 1, failed: 2 } });
    expect(f.observations.snapshot().recentEvents.filter(event => event.errorCode === 'SERVER_BUSY')).toHaveLength(1);
    expect(f.observations.snapshot().recentEvents.filter(event => event.status === 'cancelled')).toHaveLength(10);
  });

  it.each(['complete', 'partial'] as const)('degrades at the canonical total deadline and recovers on a successful %s result', async status => {
    const f = await fixture(); await f.controller.grant('synthetic-source', 'metadata');
    const server = f.controller.start({ sendLine() {}, onLine: () => () => {} });
    const admitted = performance.now();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(admitted);
    try {
      const pending = call(server, 1, f.list);
      clock.mockReturnValue(admitted + 3001);
      // Fire the actual scheduler timeout before the authorizer/provider await resumes.
      vi.advanceTimersByTime(3001);
      const result = JSON.parse((await pending)!);
      expect(result.result.structuredContent).toMatchObject({ status: 'error', error: { code: 'BUDGET_EXCEEDED' } });
      expect(f.observations.snapshot()).toMatchObject({ runtimeState: 'degraded', activity: { failed: 1 },
        recentEvents: [{ status: 'failed', errorCode: 'BUDGET_EXCEEDED' }] });
      expect(f.observations.snapshot().recentEvents[0]?.durationMs).toBeCloseTo(3001, 6);
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(f.observations.snapshot().activity.active).toBe(0));
    expect(f.observations.snapshot().runtimeState).toBe('degraded');
    const recovered = JSON.parse((await call(server, 2, { ...f.list, limit: status === 'complete' ? 2 : 1 }))!);
    expect(recovered.result.structuredContent.status).toBe(status);
    expect(f.observations.snapshot().runtimeState).toBe('ready');
    expect(f.observations.snapshot().recentEvents).toHaveLength(2);
  });

  it('configuration changes fail final validation and trust loss revokes before content publication', async () => {
    const f = await fixture(); await f.controller.grant('synthetic-source', 'content');
    const original = f.observations.recordEvent.bind(f.observations);
    vi.spyOn(f.observations, 'recordEvent').mockImplementationOnce(event => { f.trust(false); return original(event); });
    await expect(f.controller.read(f.read)).rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    expect(f.controller.grantedSources()).toEqual([]);
    expect(f.observations.snapshot().runtimeState).toBe('stopped');
    f.trust(true); await f.controller.grant('synthetic-source', 'content');
    vi.spyOn(f.observations, 'recordEvent').mockImplementationOnce(event => { f.removeSources(); return original(event); });
    await expect(f.controller.read(f.read)).rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    expect(f.controller.grantedSources()).toEqual([]);
    expect(f.observations.snapshot().runtimeState).toBe('stopped');
  });

  it('revoking in-flight real work suppresses content and settles owned handles', async () => {
    const f = await fixture(); await f.controller.grant('synthetic-source', 'content');
    const pending = f.controller.read(f.read).then(value => value, error => error as { code: string });
    await f.controller.revoke();
    expect(await pending).toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
    expect(f.observations.snapshot().runtimeState).toBe('stopped');
    expect(f.controller.grantedSources()).toEqual([]);
    expect(f.observations.snapshot()).toMatchObject({ activity: { failed: 0, completed: 0, partial: 0 },
      recentEvents: [{ status: 'cancelled', errorCode: 'CANCELLED', bytesReturned: 0 }] });
    expect(f.observations.snapshot().recentEvents).toHaveLength(1);
  });

  it('revokes at a real 64KiB read, waits for its handle and never starts another batch', async () => {
    const f = await fixture();
    const path = join(f.root, 'synthetic-a.jsonl');
    await writeFile(path, JSON.stringify({ type: 'unknown', payload: { padding: 'p'.repeat(140_000) } }) + '\n', { flag: 'a' });
    await f.controller.grant('synthetic-source', 'content');
    // A complete read proves that this fixture has a readable turn behind several blocks.
    expect(await f.controller.read(f.read)).toMatchObject({ status: 'complete' });

    const identity = await fsPromises.stat(path, { bigint: true });
    const probe = await fsPromises.open(path, 'r');
    const handlePrototype = Object.getPrototypeOf(probe) as Record<string, unknown>;
    await probe.close();
    const readDescriptor = Object.getOwnPropertyDescriptor(handlePrototype, 'read')!;
    const originalRead = readDescriptor.value as (...args: unknown[]) => Promise<{ bytesRead: number }>;
    let enter!: () => void; let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false; let actualBytesRead = 0; let readsAfterGate = 0; let opened = 0; let closed = 0;
    const tracked = new WeakSet<FileHandle>();
    Object.defineProperty(handlePrototype, 'read', { ...readDescriptor, value: async function (this: FileHandle, ...args: unknown[]) {
      const current = await this.stat({ bigint: true });
      if (current.dev !== identity.dev || current.ino !== identity.ino) return Reflect.apply(originalRead, this, args) as unknown;
      if (!tracked.has(this)) {
        tracked.add(this); opened++;
        const closeDescriptor = Object.getOwnPropertyDescriptor(this, 'close')!;
        const close = closeDescriptor.value as () => Promise<void>;
        Object.defineProperty(this, 'close', { ...closeDescriptor, value: async function (this: FileHandle) {
          try { return await close.call(this); } finally { closed++; }
        } });
      }
      if (held) readsAfterGate++;
      const result = await Reflect.apply(originalRead, this, args) as { bytesRead: number };
      if (!held && typeof args[3] === 'number' && args[3] > 0) {
        held = true; actualBytesRead = result.bytesRead; enter();
        await gate;
      }
      return result;
    } });
    let pending: Promise<unknown> | undefined; let revoking: Promise<void> | undefined; let revokeSettled = false;
    try {
      pending = f.controller.read({ ...f.read, requestId: 'synthetic-revoke-at-block' }).then(value => value, (error: unknown) => error);
      await entered;
      expect(actualBytesRead).toBe(65_536); expect(opened).toBe(1); expect(closed).toBe(0);
      revoking = f.controller.revoke().then(() => { revokeSettled = true; });
      await Promise.resolve();
      expect(f.controller.grantedSources()).toEqual([]);
      expect(revokeSettled).toBe(false); expect(closed).toBe(0); expect(readsAfterGate).toBe(0);
      release();
      expect(await pending).toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
      await revoking;
      expect(readsAfterGate).toBe(0); expect(closed).toBe(1); expect(revokeSettled).toBe(true);
      expect(f.observations.snapshot().runtimeState).toBe('stopped');
      expect(f.observations.snapshot().recentEvents.filter(event => event.status === 'cancelled')).toMatchObject([
        { bytesReturned: 0, errorCode: 'CANCELLED' },
      ]);
      expect(f.observations.snapshot().activity).toMatchObject({ active: 0, queued: 0, completed: 1, failed: 0 });
    } finally {
      release();
      await Promise.allSettled([...(pending ? [pending] : []), ...(revoking ? [revoking] : [])]);
      Object.defineProperty(handlePrototype, 'read', readDescriptor);
    }
  });

  it('cancels queued and running real reads by exact RPC ID, retains slots and files until settlement, and detaches listeners', async () => {
    const lease = createMetadataPathLeaseFactory(join(process.cwd(), 'native/jsonl-core/jsonl_core.win32-x64-msvc.node'));
    let leaseAcquired = 0; let leaseReleased = 0;
    const f = await fixture(path => {
      const acquired = lease(path); leaseAcquired++;
      return { path: acquired.path, close() { leaseReleased++; acquired.close(); } };
    });
    await writeFile(join(f.root, 'synthetic-a.jsonl'), JSON.stringify({ type: 'unknown', payload: { padding: 'p'.repeat(70_000) } }) + '\n', { flag: 'a' });

    const gates: Array<{ release(): void }> = [];
    let openJsonl = 0; let activeFileReads = 0; let maxFileReads = 0;
    const sessionStat = await fsPromises.stat(join(f.root, 'synthetic-a.jsonl'), { bigint: true });
    const probe = await fsPromises.open(join(f.root, 'synthetic-a.jsonl'), 'r');
    const handlePrototype = Object.getPrototypeOf(probe) as Record<string, unknown>;
    await probe.close();
    const readDescriptor = Object.getOwnPropertyDescriptor(handlePrototype, 'read')!;
    const readHandles = new WeakSet<FileHandle>(); const blockedHandles = new WeakSet<FileHandle>();
    const originalRead = readDescriptor.value as (...args: unknown[]) => Promise<unknown>;
    Object.defineProperty(handlePrototype, 'read', { ...readDescriptor, value: async function (this: FileHandle, ...args: unknown[]) {
      const identity = await this.stat({ bigint: true });
      const isSession = identity.dev === sessionStat.dev && identity.ino === sessionStat.ino;
      if (isSession && !readHandles.has(this)) {
        readHandles.add(this); openJsonl++;
        const instanceClose = Object.getOwnPropertyDescriptor(this, 'close')!;
        const close = instanceClose.value as () => Promise<void>;
        Object.defineProperty(this, 'close', { ...instanceClose, value: async function (this: FileHandle) {
          if (readHandles.has(this)) { readHandles.delete(this); openJsonl--; }
          return close.call(this);
        } });
      }
      const position = args[3];
      if (isSession && !blockedHandles.has(this) && typeof position === 'number' && position > 0) {
        blockedHandles.add(this); activeFileReads++; maxFileReads = Math.max(maxFileReads, activeFileReads);
        let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
        gates.push({ release });
        await gate;
        try { return await Reflect.apply(originalRead, this, args) as unknown; }
        finally { activeFileReads--; }
      }
      return Reflect.apply(originalRead, this, args) as unknown;
    } });
    const wire: Array<Record<string, unknown>> = [];
    const canonicalHandleLine = McpReadOnlyServer.prototype.handleLine;
    const handleSpy = vi.spyOn(McpReadOnlyServer.prototype, 'handleLine').mockImplementation(function (this: McpReadOnlyServer, line: string) {
      wire.push(JSON.parse(line) as Record<string, unknown>);
      return canonicalHandleLine.call(this, line);
    });
    try {
      await f.controller.grant('synthetic-source', 'content');
      const signalA = new AbortController(); const signalB = new AbortController(); const signalQueued = new AbortController();
      const first = f.controller.read({ ...f.read, requestId: 'read-a' }, signalA.signal);
      await vi.waitFor(() => expect(gates).toHaveLength(1));
      const second = f.controller.read({ ...f.read, requestId: 'read-b' }, signalB.signal);
      await vi.waitFor(() => expect(gates).toHaveLength(2));
      const queued = f.controller.read({ ...f.read, requestId: 'read-queued' }, signalQueued.signal);
      await vi.waitFor(() => expect(f.observations.snapshot().activity).toMatchObject({ active: 2, queued: 1 }));
      signalQueued.abort();
      await expect(queued).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(gates).toHaveLength(2); // Cancelled while queued: no source handle was opened.

      signalA.abort();
      await expect(first).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(f.observations.snapshot().activity).toMatchObject({ active: 2, queued: 0 });
      expect(openJsonl).toBe(2); // The suppressed response does not release a running read or its file.
      const nextSignal = new AbortController();
      const next = f.controller.read({ ...f.read, requestId: 'read-next' }, nextSignal.signal);
      await vi.waitFor(() => expect(f.observations.snapshot().activity.queued).toBe(1));
      expect(gates).toHaveLength(2);

      gates[0]!.release();
      await vi.waitFor(() => expect(gates).toHaveLength(3));
      await vi.waitFor(() => expect(openJsonl).toBe(2));
      expect(maxFileReads).toBeLessThanOrEqual(2);
      expect(f.observations.snapshot().activity.active).toBe(2);
      signalB.abort();
      await expect(second).rejects.toMatchObject({ code: 'CANCELLED' });
      gates[1]!.release();
      await vi.waitFor(() => expect(openJsonl).toBe(1));
      gates[2]!.release();
      await expect(next).resolves.toMatchObject({ status: 'complete' });
      await vi.waitFor(() => expect(openJsonl).toBe(0));
      expect(leaseAcquired).toBe(leaseReleased);
      expect(maxFileReads).toBeLessThanOrEqual(2);

      const cancelLines = wire.filter(line => line.method === 'notifications/cancelled');
      const requestLines = wire.filter(line => line.method === 'tools/call');
      expect(cancelLines).toHaveLength(3);
      for (const cancel of cancelLines) {
        const requestId = (cancel.params as { requestId: unknown }).requestId;
        expect(requestLines.some(line => line.id === requestId)).toBe(true);
      }
      expect(f.observations.snapshot().recentEvents.filter(event => event.status === 'cancelled')).toHaveLength(3);
      expect(f.observations.snapshot().recentEvents.filter(event => event.errorCode === 'CANCELLED').every(event => event.bytesReturned === 0)).toBe(true);
      const eventCount = f.observations.snapshot().recentEvents.length;
      nextSignal.abort(); // The completed RPC listener has already been removed.
      const latest = await f.controller.list({ ...f.list, requestId: 'after-old-signal' }, new AbortController().signal);
      expect(latest.status).toBe('partial');
      expect(f.observations.snapshot().recentEvents).toHaveLength(Math.min(100, eventCount + 1));
      expect(wire.filter(line => line.method === 'notifications/cancelled')).toHaveLength(3);
    } finally {
      for (const gate of gates) gate.release();
      Object.defineProperty(handlePrototype, 'read', readDescriptor);
      handleSpy.mockRestore();
    }
  });

  it('repeated disposal shares the actual stop-settlement promise', async () => {
    const f = await fixture(); await f.controller.grant('synthetic-source', 'content');
    await f.controller.list(f.list);
    const first = f.controller.dispose();
    expect(f.controller.dispose()).toBe(first);
    await first;
    expect(f.observations.snapshot().runtimeState).toBe('stopped');
  });
});
