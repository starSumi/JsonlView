import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as vscode from 'vscode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuredSessionToolSources, registerSessionTools, SESSION_TOOL_COMMANDS } from '../../../src/extension/mcp/register-session-tools';
import { isStudioMcpReply } from '../../../src/shared/contracts/studio-mcp';

const roots: string[] = [];
const registrations: Array<ReturnType<typeof registerSessionTools>> = [];
afterEach(async () => {
  await Promise.all(registrations.splice(0).map(registration => registration.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-native-host-synthetic-')); roots.push(root);
  const db = new DatabaseSync(join(root, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, updated_at INTEGER, archived INTEGER)');
  const path = join(root, 'synthetic-session.jsonl');
  const rows = [{ type: 'session_meta', payload: { id: 'synthetic-session' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'synthetic-turn' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'synthetic native public question' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'synthetic native public answer' } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'synthetic-turn' } }];
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run('synthetic-session', path, 'synthetic native title', 1, 0); db.close();
  const commands = new Map<string, () => unknown>();
  let configChanged: ((event: { affectsConfiguration(key: string): boolean }) => void) | undefined;
  let trustGranted: (() => void) | undefined;
  let trusted = true;
  let scope = 'metadata';
  let confirm = true;
  let exclude: string[] = [];
  let settings: unknown = [{ provider: 'codex', rootUri: pathToFileURL(root).toString() }];
  let onOpen: (() => void) | undefined;
  let pendingSource: Promise<unknown> | undefined;
  let pendingPicker: 'source' | 'scope' | 'session' | undefined;
  let settlePicker: ((value: unknown) => void) | undefined;
  let observationDelivery: (() => Promise<unknown> | unknown) | undefined;
  const configRead = vi.fn(() => settings);
  const shown: string[] = [];
  const cancellations: CancellationTokenSource[] = [];
  class CancellationTokenSource {
    private cancelled = false;
    private readonly listeners = new Set<(event: unknown) => unknown>();
    readonly token: vscode.CancellationToken;
    readonly cancel = vi.fn(() => { this.cancelled = true; for (const listener of this.listeners) listener(undefined); });
    readonly dispose = vi.fn(() => { this.listeners.clear(); });
    constructor() {
      const source = this;
      this.token = {
        get isCancellationRequested() { return source.cancelled; },
        onCancellationRequested: listener => {
          this.listeners.add(listener);
          return { dispose: () => { this.listeners.delete(listener); } };
        },
      };
      cancellations.push(this);
    }
  }
  const pick = vi.fn(async (items: Array<Record<string, unknown>>, _options?: vscode.QuickPickOptions, token?: vscode.CancellationToken) => {
    if ('source' in items[0]! && pendingSource !== undefined) return pendingSource;
    if ((pendingPicker === 'source' && 'source' in items[0]!) || (pendingPicker === 'scope' && 'level' in items[0]!)
      || (pendingPicker === 'session' && 'session' in items[0]!)) {
      return new Promise<unknown>(resolve => {
        const subscription = token?.onCancellationRequested(() => { subscription?.dispose(); resolve(undefined); });
        settlePicker = value => { subscription?.dispose(); resolve(value); };
        if (token?.isCancellationRequested) settlePicker(undefined);
      });
    }
    if ('level' in items[0]!) return items.find(item => item.level === scope);
    return items[0];
  });
  const workspace = {
    get isTrusted() { return trusted; },
    getConfiguration: () => ({ get: configRead }),
    onDidChangeConfiguration: (listener: typeof configChanged) => { configChanged = listener; return { dispose() { configChanged = undefined; } }; },
    onDidGrantWorkspaceTrust: (listener: () => void) => { trustGranted = listener; return { dispose() { trustGranted = undefined; } }; },
    openTextDocument: vi.fn(async (options: { content: string }) => { onOpen?.(); return { content: options.content }; }),
  };
  const host = { workspace, CancellationTokenSource,
    window: {
      showQuickPick: pick,
      showWarningMessage: vi.fn(async () => confirm ? 'Grant selected access' : undefined),
      showInformationMessage: vi.fn(async () => undefined),
      showTextDocument: vi.fn(async (document: { content: string }) => { shown.push(document.content); }),
      registerWebviewViewProvider: vi.fn(() => ({ dispose() {} })),
    },
    commands: { registerCommand: (id: string, callback: () => unknown) => { commands.set(id, callback); return { dispose: () => { commands.delete(id); } }; }, executeCommand: vi.fn(async () => undefined) },
    env: { clipboard: { writeText: vi.fn(async (_text: string) => undefined) } },
  };
  const context = { subscriptions: [] as vscode.Disposable[], globalState: { get: () => exclude }, extensionPath: process.cwd() };
  const showOperations = vi.fn(async () => undefined);
  const operationsChanged = vi.fn((_change: { version: 1; revision: number }) => observationDelivery?.());
  const registration = registerSessionTools(context as unknown as vscode.ExtensionContext, host as unknown as Parameters<typeof registerSessionTools>[1], { showOperations, operationsChanged }); registrations.push(registration);
  const invoke = (id: string) => Promise.resolve(commands.get(id)!());
  return { root, registration, host, configRead, commands, shown, pick, invoke, showOperations, operationsChanged, cancellations,
    pendingPicker: (value: typeof pendingPicker) => { pendingPicker = value; }, settlePicker: (value: unknown) => settlePicker?.(value),
    delivery: (callback: () => Promise<unknown> | unknown) => { observationDelivery = callback; },
    sourceId: () => configuredSessionToolSources(settings, [])[0]!.sourceId,
    scope: (value: string) => { scope = value; }, confirm: (value: boolean) => { confirm = value; },
    exclude: (value: string[]) => { exclude = value; }, settings: (value: unknown) => { settings = value; },
    trust: (value: boolean) => { trusted = value; }, grantTrust: () => trustGranted?.(),
    change: () => configChanged?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' }),
    onOpen: (hook: () => void) => { onOpen = hook; }, pendingSource: (promise: Promise<unknown>) => { pendingSource = promise; },
  };
}

describe.skipIf(process.platform !== 'win32')('native session grant/inspection registration with composed qualified Windows Host path', () => {
  it('subscribes to fixed store invalidations once, isolates rejected delivery and disposes before Host stop', async () => {
    const f = await fixture();
    expect(f.operationsChanged).not.toHaveBeenCalled();
    await f.invoke(SESSION_TOOL_COMMANDS.grant); await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    const before = f.operationsChanged.mock.calls.length;
    f.delivery(() => Promise.reject(new Error('synthetic closed editor')));
    f.registration.observations.recordEvent({ toolName: 'jsonlview_list_threads', status: 'complete', durationMs: 1, bytesReturned: 4, errorCode: null });
    await Promise.resolve();
    expect(f.operationsChanged).toHaveBeenCalledTimes(before + 1);
    expect(f.operationsChanged.mock.calls.at(-1)?.[0]).toEqual({ version: 1, revision: f.registration.observations.snapshot().revision });
    expect(Object.keys(f.operationsChanged.mock.calls.at(-1)![0]).sort()).toEqual(['revision', 'version']);
    expect(f.registration.observations.snapshot()).toMatchObject({ availability: 'known', runtimeState: 'ready' });
    const calls = f.operationsChanged.mock.calls.length;
    await f.registration.shutdown();
    expect(f.operationsChanged).toHaveBeenCalledTimes(calls);
    f.registration.observations.markUnknown();
    expect(f.operationsChanged).toHaveBeenCalledTimes(calls);
  });
  it('registers commands and Ops without reading source settings, scanning or starting', async () => {
    const f = await fixture();
    expect(f.configRead).not.toHaveBeenCalled();
    expect([...f.commands.keys()].sort()).toEqual(Object.values(SESSION_TOOL_COMMANDS).sort());
    const manifest = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      contributes: { commands: Array<{ command: string }>; views: Record<string, Array<{ id: string; type?: string }>> };
    };
    for (const command of f.commands.keys()) expect(manifest.contributes.commands.some(entry => entry.command === command)).toBe(true);
    expect(manifest.contributes.views?.jsonlViewSessionNavigator ?? []).not.toContainEqual(expect.objectContaining({ id: 'jsonlView.mcpOps' }));
    expect(f.host.window.registerWebviewViewProvider).not.toHaveBeenCalled();
    await f.invoke(SESSION_TOOL_COMMANDS.showOps); await f.invoke(SESSION_TOOL_COMMANDS.refreshOps);
    expect(f.configRead).not.toHaveBeenCalled();
    expect(f.showOperations).toHaveBeenCalledTimes(2);
    expect(f.host.commands.executeCommand).not.toHaveBeenCalled();
    expect(f.registration.observations.snapshot()).toMatchObject({ availability: 'not-owned', runtimeState: 'unknown', recentEvents: [] });
  });

  it('settles SPA snapshot, refresh and bounded copy from memory without native view creation, scanning or runtime start', async () => {
    const f = await fixture();
    const signal = new AbortController().signal;
    for (const action of ['snapshot', 'refresh', 'copy'] as const) {
      const reply = await f.registration.handleStudioRequest({ version: 1, action }, signal, () => true);
      expect(isStudioMcpReply(reply)).toBe(true);
      expect(reply).toMatchObject({ snapshot: { availability: 'not-owned', runtimeState: 'unknown', recentEvents: [] },
        access: { grantedCount: 0, contentEnabledCount: 0 }, outcome: action === 'copy' ? 'copied' : 'accepted' });
    }
    expect(f.configRead).not.toHaveBeenCalled();
    expect(f.pick).not.toHaveBeenCalled();
    expect(f.host.workspace.openTextDocument).not.toHaveBeenCalled();
    expect(f.host.window.registerWebviewViewProvider).not.toHaveBeenCalled();
    const copied = f.host.env.clipboard.writeText.mock.calls[0]![0];
    expect(Buffer.byteLength(copied)).toBeLessThanOrEqual(65536);
    expect(JSON.parse(copied).availability).toBe('not-owned');
    const abort = new AbortController(); abort.abort();
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'copy' }, abort.signal, () => true)).toMatchObject({ outcome: 'cancelled' });
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'copy' }, signal, () => false)).toMatchObject({ outcome: 'cancelled' });
    await f.registration.shutdown();
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'copy' }, signal, () => true)).toMatchObject({ outcome: 'cancelled' });
    expect(f.host.env.clipboard.writeText).toHaveBeenCalledOnce();
  });

  it('composes typed SPA explicit content grant, real canonical catalog/read, memory observation and settled revoke', async () => {
    const f = await fixture(); f.scope('content');
    const send = (action: 'grant' | 'inspect' | 'snapshot' | 'revoke') =>
      f.registration.handleStudioRequest({ version: 1, action }, new AbortController().signal, () => true);
    expect(await send('grant')).toMatchObject({ outcome: 'accepted', access: { grantedCount: 1, contentEnabledCount: 1 },
      snapshot: { availability: 'not-owned' } });
    expect(f.shown).toHaveLength(0);
    const inspected = await send('inspect');
    expect(inspected).toMatchObject({ outcome: 'accepted', snapshot: { runtimeState: 'ready', transport: 'none' } });
    expect(f.shown).toHaveLength(1);
    expect(f.shown[0]).toContain('synthetic native public answer');
    expect(JSON.stringify(await send('snapshot'))).not.toContain('synthetic native');
    expect(await send('revoke')).toMatchObject({ outcome: 'accepted', access: { grantedCount: 0 }, snapshot: { runtimeState: 'stopped' } });
    await expect(f.registration.controller.read({ schema: 'jsonlview.read-thread.request.v1', requestId: 'final-denied',
      session: { providerId: 'codex', sourceId: f.sourceId(), nativeId: 'synthetic-session' }, includeToolOutput: false, turnLimit: 1 }))
      .rejects.toMatchObject({ code: 'SOURCE_NOT_AUTHORIZED' });
  });

  it('does not continue a SPA grant after its exact editor request is cancelled or closed', async () => {
    const f = await fixture(); const abort = new AbortController();
    let settle!: (value: unknown) => void;
    f.pendingSource(new Promise(resolve => { settle = resolve; }));
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'grant' }, abort.signal, () => !abort.signal.aborted);
    const choice = f.pick.mock.calls[0]![0][0];
    abort.abort(); settle(choice);
    expect(await pending).toMatchObject({ outcome: 'cancelled', access: { grantedCount: 0 } });
    expect(f.host.window.showWarningMessage).not.toHaveBeenCalled();
    const picks = f.pick.mock.calls.length;
    await f.registration.handleStudioRequest({ version: 1, action: 'grant' }, new AbortController().signal, () => false);
    expect(f.pick.mock.calls).toHaveLength(picks);
    await expect(f.registration.handleStudioRequest({ version: 1, action: 'snapshot', command: 'unsafe' } as never,
      new AbortController().signal, () => true)).rejects.toThrow('Invalid Studio MCP action');
  });

  it.each(['source', 'scope'] as const)('dismisses the pending grant %s picker on its exact signal without confirmation or access', async phase => {
    const f = await fixture();
    const grant = vi.spyOn(f.registration.controller, 'grant');
    const list = vi.spyOn(f.registration.controller, 'list');
    const read = vi.spyOn(f.registration.controller, 'read');
    const abort = new AbortController();
    const added = vi.spyOn(abort.signal, 'addEventListener');
    const removed = vi.spyOn(abort.signal, 'removeEventListener');
    f.pendingPicker(phase);
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'grant' }, abort.signal, () => true);
    await vi.waitFor(() => expect(f.pick.mock.calls.at(-1)?.[0][0]).toHaveProperty(phase === 'scope' ? 'level' : 'source'));
    const tokenSource = f.cancellations.at(-1);
    expect(tokenSource).toBeDefined();
    expect(f.pick.mock.calls.at(-1)?.[2]).toBe(tokenSource!.token);
    const choice = f.pick.mock.calls.at(-1)![0][0];
    abort.abort();
    await expect(pending).resolves.toMatchObject({ outcome: 'cancelled', access: { grantedCount: 0 } });
    expect(tokenSource!.cancel).toHaveBeenCalledOnce();
    expect(tokenSource!.dispose).toHaveBeenCalledOnce();
    expect(f.host.window.showWarningMessage).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(f.shown).toEqual([]);
    expect(f.registration.observations.snapshot().recentEvents).toEqual([]);
    for (const [, listener] of added.mock.calls) expect(removed.mock.calls.some(([, retired]) => listener === retired)).toBe(true);

    f.settlePicker(choice);
    await Promise.resolve();
    expect(f.host.window.showWarningMessage).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
    f.pendingPicker(undefined);
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'grant' }, new AbortController().signal, () => true))
      .toMatchObject({ outcome: 'accepted', access: { grantedCount: 1 } });
    expect(grant).toHaveBeenCalledOnce();
    expect(f.cancellations.every(source => source.dispose.mock.calls.length === 1)).toBe(true);
    expect(f.cancellations.filter(source => source.cancel.mock.calls.length !== 0)).toEqual([tokenSource]);
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('does not show a pre-cancelled grant picker or let a retired grant signal cancel a later scope picker', async () => {
    const f = await fixture();
    const preAborted = new AbortController(); preAborted.abort();
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'grant' }, preAborted.signal, () => true))
      .toMatchObject({ outcome: 'cancelled', access: { grantedCount: 0 } });
    expect(f.pick).not.toHaveBeenCalled();
    expect(f.cancellations).toEqual([]);
    const previous = new AbortController();
    const added = vi.spyOn(previous.signal, 'addEventListener');
    const removed = vi.spyOn(previous.signal, 'removeEventListener');
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'grant' }, previous.signal, () => true))
      .toMatchObject({ outcome: 'accepted' });
    const previousTokens = [...f.cancellations];
    expect(previousTokens).toHaveLength(2);
    for (const [, listener] of added.mock.calls) expect(removed.mock.calls.some(([, retired]) => listener === retired)).toBe(true);
    f.pendingPicker('scope');
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'grant' }, new AbortController().signal, () => true);
    await vi.waitFor(() => expect(f.pick.mock.calls.at(-1)?.[0][0]).toHaveProperty('level'));
    const next = f.cancellations.at(-1)!;
    previous.abort();
    expect(previousTokens.every(source => source.cancel.mock.calls.length === 0 && source.dispose.mock.calls.length === 1)).toBe(true);
    expect(next.cancel).not.toHaveBeenCalled();
    f.settlePicker(f.pick.mock.calls.at(-1)![0][0]);
    expect(await pending).toMatchObject({ outcome: 'accepted', access: { grantedCount: 1 } });
    expect(next.dispose).toHaveBeenCalledOnce();
  });

  it('denies a late grant modal reply after cancellation without changing the native modal contract', async () => {
    const f = await fixture();
    const grant = vi.spyOn(f.registration.controller, 'grant');
    let settle!: (value: 'Grant selected access') => void;
    f.host.window.showWarningMessage.mockImplementationOnce(() => new Promise<'Grant selected access' | undefined>(resolve => { settle = resolve; }));
    const abort = new AbortController();
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'grant' }, abort.signal, () => true);
    await vi.waitFor(() => expect(f.host.window.showWarningMessage).toHaveBeenCalledOnce());
    abort.abort(); settle('Grant selected access');
    expect(await pending).toMatchObject({ outcome: 'cancelled', access: { grantedCount: 0 } });
    expect(grant).not.toHaveBeenCalled();
    expect(f.shown).toEqual([]);
    expect(f.registration.observations.snapshot().recentEvents).toEqual([]);
    expect(f.cancellations.every(source => source.dispose.mock.calls.length === 1)).toBe(true);
  });

  it.each(['list', 'read'] as const)('passes the exact document signal through SPA inspect %s and suppresses display after close', async phase => {
    const f = await fixture();
    await f.registration.controller.grant(f.sourceId(), 'content');
    const abort = new AbortController();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let signalSeen: AbortSignal | undefined; let calls = 0;
    if (phase === 'list') {
      const original = f.registration.controller.list.bind(f.registration.controller);
      vi.spyOn(f.registration.controller, 'list').mockImplementation(async (request, signal) => {
        signalSeen = signal; calls++;
        const result = await original(request, signal);
        await hold;
        return result;
      });
    } else {
      const original = f.registration.controller.read.bind(f.registration.controller);
      vi.spyOn(f.registration.controller, 'read').mockImplementation(async (request, signal) => {
        signalSeen = signal; calls++;
        const result = await original(request, signal);
        await hold;
        return result;
      });
    }
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, abort.signal, () => !abort.signal.aborted);
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(signalSeen).toBe(abort.signal);
    expect(f.shown).toEqual([]);
    abort.abort(); release();
    expect(await pending).toMatchObject({ outcome: 'cancelled' });
    expect(f.shown).toEqual([]);
  });

  it('settles the optional real content read before terminal presentation retires its Studio document', async () => {
    const f = await fixture();
    await f.registration.controller.grant(f.sourceId(), 'content');
    const abort = new AbortController(); let current = true;
    const order: string[] = [];
    const originalList = f.registration.controller.list.bind(f.registration.controller);
    const list = vi.spyOn(f.registration.controller, 'list').mockImplementation(async (request, signal) => {
      expect(signal).toBe(abort.signal);
      const result = await originalList(request, signal);
      order.push('list-settled'); return result;
    });
    const originalRead = f.registration.controller.read.bind(f.registration.controller);
    const read = vi.spyOn(f.registration.controller, 'read').mockImplementation(async (request, signal) => {
      expect(signal).toBe(abort.signal); order.push('read');
      const result = await originalRead(request, signal);
      order.push('read-settled'); return result;
    });
    f.host.window.showTextDocument.mockImplementation(async document => {
      order.push('show'); f.shown.push(document.content);
      current = false; abort.abort();
    });
    f.pendingPicker('session');
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, abort.signal, () => current);
    await vi.waitFor(() => expect(f.shown.length > 0 || f.pick.mock.calls.some(([items]) => 'session' in items[0]!)).toBe(true));
    expect(f.shown).toEqual([]);
    expect(list).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(f.pick.mock.calls.at(-1)?.[0][0]).toHaveProperty('session');
    f.settlePicker(f.pick.mock.calls.at(-1)![0][0]);
    // Terminal presentation can retire the editor reply only after canonical work has settled.
    expect(await pending).toMatchObject({ outcome: 'cancelled' });
    expect(order).toEqual(['list-settled', 'read', 'read-settled', 'show']);
    expect(f.shown).toHaveLength(1);
    expect(JSON.parse(f.shown[0]!)).toMatchObject({ catalog: { status: 'complete' }, thread: { status: 'complete' } });
    expect(f.shown[0]).toContain('synthetic native public answer');
    expect(read).toHaveBeenCalledOnce();
    expect(f.registration.observations.snapshot().recentEvents.map(event => event.status)).toEqual(['complete', 'complete']);
    expect(f.cancellations.every(source => source.dispose.mock.calls.length === 1 && source.cancel.mock.calls.length === 0)).toBe(true);
    await Promise.resolve();
    expect(read).toHaveBeenCalledOnce();
    expect(f.host.window.showTextDocument).toHaveBeenCalledOnce();
  });

  it.each(['metadata', 'empty', 'dismiss', 'provider-error'] as const)('presents one final catalog without a read for %s inspection', async mode => {
    const f = await fixture();
    await f.registration.controller.grant(f.sourceId(), mode === 'metadata' ? 'metadata' : 'content');
    if (mode === 'empty' || mode === 'provider-error') {
      const db = new DatabaseSync(join(f.root, 'state_5.sqlite'));
      db.exec(mode === 'empty' ? 'DELETE FROM threads' : 'PRAGMA journal_mode = WAL'); db.close();
    }
    const read = vi.spyOn(f.registration.controller, 'read');
    if (mode === 'dismiss') f.pendingPicker('session');
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, new AbortController().signal, () => true);
    if (mode === 'dismiss') {
      await vi.waitFor(() => expect(f.pick.mock.calls.at(-1)?.[0][0]).toHaveProperty('session'));
      expect(f.shown).toEqual([]);
      f.settlePicker(undefined);
    }
    expect(await pending).toMatchObject({ outcome: mode === 'provider-error' ? 'unavailable' : 'accepted' });
    expect(read).not.toHaveBeenCalled();
    expect(f.shown).toHaveLength(1);
    expect(JSON.parse(f.shown[0]!)).toMatchObject({ status: mode === 'provider-error' ? 'error' : 'complete' });
    if (mode === 'empty') expect(JSON.parse(f.shown[0]!)).toMatchObject({ data: { items: [] } });
    expect(f.pick).toHaveBeenCalledTimes(mode === 'dismiss' ? 2 : 1);
  });

  it.each(['source', 'session'] as const)('dismisses the pending inspect %s picker on its exact signal and releases busy without late work', async phase => {
    const f = await fixture();
    await f.registration.controller.grant(f.sourceId(), 'content');
    const list = vi.spyOn(f.registration.controller, 'list');
    const read = vi.spyOn(f.registration.controller, 'read');
    const abort = new AbortController();
    const added = vi.spyOn(abort.signal, 'addEventListener');
    const removed = vi.spyOn(abort.signal, 'removeEventListener');
    f.pendingPicker(phase);
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, abort.signal, () => !abort.signal.aborted);
    await vi.waitFor(() => expect(f.pick.mock.calls.at(-1)?.[0][0]).toHaveProperty(phase));
    const tokenSource = f.cancellations.at(-1)!;
    expect(f.pick.mock.calls.at(-1)?.[2]).toBe(tokenSource.token);
    expect(tokenSource.token.isCancellationRequested).toBe(false);
    const displayed = f.shown.length;
    const terminalEvents = f.registration.observations.snapshot().recentEvents.length;
    abort.abort();
    await expect(pending).resolves.toMatchObject({ outcome: 'cancelled' });
    expect(tokenSource.cancel).toHaveBeenCalledOnce();
    expect(tokenSource.dispose).toHaveBeenCalledOnce();
    expect(tokenSource.token.isCancellationRequested).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(phase === 'source' ? 0 : 1);
    expect(f.shown).toHaveLength(displayed);
    expect(f.registration.observations.snapshot().recentEvents).toHaveLength(terminalEvents);
    for (const [, listener] of added.mock.calls) expect(removed.mock.calls.some(([, retired]) => listener === retired)).toBe(true);

    // A late native-picker settlement cannot continue the retired inspection.
    f.settlePicker(f.pick.mock.calls.at(-1)?.[0][0]);
    await Promise.resolve();
    expect(read).not.toHaveBeenCalled();
    expect(f.shown).toHaveLength(displayed);
    f.pendingPicker(undefined);
    const next = await f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, new AbortController().signal, () => true);
    expect(next.outcome).toBe('accepted'); // Cancellation released the inspection's busy owner.
    expect(read).toHaveBeenCalledOnce();
    expect(f.shown).toHaveLength(displayed + 1);
    expect(f.cancellations.every(source => source.dispose.mock.calls.length === 1)).toBe(true);
    expect(f.cancellations.filter(source => source.cancel.mock.calls.length !== 0)).toEqual([tokenSource]);
  });

  it('does not show a pre-cancelled inspect picker and leaves a normally settled picker unaffected by an old signal', async () => {
    const f = await fixture(); await f.registration.controller.grant(f.sourceId(), 'metadata');
    const aborted = new AbortController(); aborted.abort();
    expect(await f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, aborted.signal, () => true)).toMatchObject({ outcome: 'cancelled' });
    expect(f.pick).not.toHaveBeenCalled();
    expect(f.cancellations).toEqual([]);
    expect(f.registration.observations.snapshot().recentEvents).toEqual([]);

    const signal = new AbortController();
    const added = vi.spyOn(signal.signal, 'addEventListener');
    const removed = vi.spyOn(signal.signal, 'removeEventListener');
    f.pendingPicker('source');
    const pending = f.registration.handleStudioRequest({ version: 1, action: 'inspect' }, signal.signal, () => true);
    await vi.waitFor(() => expect(f.pick).toHaveBeenCalledOnce());
    const unrelated = new AbortController(); unrelated.abort();
    expect(f.cancellations[0]!.cancel).not.toHaveBeenCalled();
    f.settlePicker(f.pick.mock.calls[0]![0][0]);
    expect(await pending).toMatchObject({ outcome: 'accepted' });
    expect(f.cancellations[0]!.dispose).toHaveBeenCalledOnce();
    for (const [, listener] of added.mock.calls) expect(removed.mock.calls.some(([, retired]) => listener === retired)).toBe(true);
    signal.abort();
    expect(f.cancellations[0]!.cancel).not.toHaveBeenCalled();
    expect(f.shown).toHaveLength(1);
  });

  it('uses full snapshot settlement for revision gaps and returns null for evicted event detail', async () => {
    const f = await fixture(); f.scope('metadata');
    await f.invoke(SESSION_TOOL_COMMANDS.grant); await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    const store = f.registration.observations;
    const first = store.snapshot().recentEvents[0]!;
    const old = store.snapshot().revision;
    for (let index = 0; index < 501; index++) store.recordEvent({ toolName: 'jsonlview_list_threads', status: 'complete', durationMs: 1, bytesReturned: 20, errorCode: null });
    const send = (revision: number) => f.registration.handleStudioRequest({ version: 1, action: 'detail', revision, localEventId: first.localEventId }, new AbortController().signal, () => true);
    expect(await send(old)).toMatchObject({ outcome: 'resync', event: null, snapshot: { recentEvents: expect.any(Array) } });
    const evicted = await send(store.snapshot().revision);
    expect(isStudioMcpReply(evicted)).toBe(true);
    expect(evicted).toMatchObject({ outcome: 'evicted', event: null });
    expect(evicted.snapshot.recentEvents).toHaveLength(100);
  });

  it('metadata grant is explicit, inert until inspect, and native revoke awaits stopped', async () => {
    const f = await fixture();
    await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    expect(f.host.workspace.openTextDocument).not.toHaveBeenCalled();
    await f.invoke(SESSION_TOOL_COMMANDS.grant);
    expect(f.pick.mock.calls).toHaveLength(2);
    expect(f.pick.mock.calls.every(([, , token]) => token === undefined)).toBe(true);
    expect(f.cancellations).toEqual([]);
    expect(f.host.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('metadata only'), expect.objectContaining({ modal: true, detail: expect.stringContaining(f.root) }), 'Grant selected access');
    expect(f.registration.observations.snapshot().availability).toBe('not-owned');
    await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    expect(f.shown).toHaveLength(1);
    expect(JSON.parse(f.shown[0]!)).toMatchObject({ status: 'complete', data: { items: [{ providerTitle: null, nativeId: 'synthetic-session' }] } });
    expect(f.shown[0]).not.toContain('synthetic native public');
    expect(f.registration.observations.snapshot()).toMatchObject({ runtimeState: 'ready', transport: 'none' });
    await f.invoke(SESSION_TOOL_COMMANDS.revoke);
    expect(f.registration.controller.grantedSources()).toEqual([]);
    expect(f.registration.observations.snapshot()).toMatchObject({ runtimeState: 'stopped', sourceGrants: { count: 0 } });
  });

  it('explicit content choice lists titles and reads selected real JSONL without diagnostic disclosure', async () => {
    const f = await fixture(); f.scope('content');
    await f.invoke(SESSION_TOOL_COMMANDS.grant); await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    expect(f.shown).toHaveLength(1);
    expect(f.shown[0]).toContain('synthetic native title');
    expect(f.shown[0]).toContain('synthetic native public question');
    expect(f.shown[0]).toContain('synthetic native public answer');
    const diagnostics = f.registration.observations.diagnostics();
    expect(diagnostics).not.toContain('synthetic native');
    expect(diagnostics).not.toContain('synthetic-session');
    expect(diagnostics).not.toContain(f.root.replaceAll('\\', '\\\\'));
  });

  it('cancelled confirmation and excluded/non-Codex sources cannot grant access', async () => {
    const f = await fixture(); f.confirm(false);
    await f.invoke(SESSION_TOOL_COMMANDS.grant);
    expect(f.registration.controller.grantedSources()).toEqual([]);
    f.confirm(true); f.exclude([f.sourceId()]);
    const picks = f.pick.mock.calls.length;
    await f.invoke(SESSION_TOOL_COMMANDS.grant);
    expect(f.pick.mock.calls).toHaveLength(picks);
    f.settings([{ provider: 'claude', rootUri: pathToFileURL(f.root).toString() }, { provider: 'codex', rootUri: 'https://invalid.example' }]);
    await f.invoke(SESSION_TOOL_COMMANDS.grant);
    expect(f.registration.controller.grantedSources()).toEqual([]);
    expect(f.host.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it('config invalidation retires native picker ownership and suppresses display after source IO', async () => {
    const f = await fixture(); let choose: ((value: unknown) => void) | undefined;
    f.pendingSource(new Promise(resolve => { choose = resolve; }));
    const grant = f.invoke(SESSION_TOOL_COMMANDS.grant);
    const sourceChoice = f.pick.mock.calls[0]![0][0];
    f.change(); choose?.(sourceChoice); await grant;
    expect(f.registration.controller.grantedSources()).toEqual([]);
    // A new command gets a new explicit gesture after the retired picker.
    const second = await fixture(); second.scope('content');
    await second.invoke(SESSION_TOOL_COMMANDS.grant);
    second.onOpen(() => second.change());
    await second.invoke(SESSION_TOOL_COMMANDS.inspect);
    expect(second.shown).toEqual([]);
    expect(second.registration.controller.grantedSources()).toEqual([]);
    await vi.waitFor(() => expect(second.registration.observations.snapshot().runtimeState).toBe('stopped'));
  });

  it('trust checks revoke live grants; later trust grant does not restore them', async () => {
    const f = await fixture(); f.scope('content');
    await f.invoke(SESSION_TOOL_COMMANDS.grant); await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    f.trust(false); await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    expect(f.registration.controller.grantedSources()).toEqual([]);
    await vi.waitFor(() => expect(f.registration.observations.snapshot().runtimeState).toBe('stopped'));
    const documents = f.shown.length;
    f.trust(true); f.grantTrust(); await f.invoke(SESSION_TOOL_COMMANDS.inspect);
    expect(f.shown).toHaveLength(documents);
    expect(f.registration.controller.grantedSources()).toEqual([]);
    await f.registration.shutdown();
    expect(f.commands.size).toBe(0);
    expect(f.registration.observations.snapshot().recentEvents).toEqual([]);
  });
});
