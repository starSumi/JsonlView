import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { LEGACY_SESSIONS_NAVIGATION_COMMANDS, SESSIONS_OPEN_COMMANDS, registerSessionsNavigationCommands, SessionsWorkbenchProvider, openSessionsWorkbenchRoute } from '../../../src/extension/views/sessions-workbench-provider';
import { SessionsWorkbenchRequestIdSequence } from '../../../src/webview/sessions-workbench';
import type { StudioSessionsRequest, StudioSessionsReply } from '../../../src/shared/contracts/studio-sessions';
import { createSessionsWorkbenchCancelMessage, createSessionsWorkbenchRequestMessage, isSessionsWorkbenchRequestMessage, isSessionsWorkbenchReplyMessage } from '../../../src/shared/contracts/sessions-workbench';
import { StudioReaderAttachments } from '../../../src/extension/views/studio-reader-attachments';
import type { ValidatedSessionOpenTarget } from '../../../src/experimental/session-navigator/session-navigator-service';

const host = vi.hoisted(() => ({
  createWebviewPanel: undefined as ((...args: unknown[]) => unknown) | undefined,
  executeCommand: vi.fn(),
  registerCommand: vi.fn(),
  readClipboard: vi.fn(),
  showOpenDialog: vi.fn(),
  showQuickPick: vi.fn(),
  showInputBox: vi.fn(),
  updateConfiguration: vi.fn(),
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  Uri: { joinPath: (base: { path: string }, ...parts: string[]) => ({ path: [base.path, ...parts].join('/') }) },
  commands: { executeCommand: (...args: unknown[]) => host.executeCommand(...args), registerCommand: (...args: unknown[]) => host.registerCommand(...args) },
  env: { clipboard: { readText: (...args: unknown[]) => host.readClipboard(...args) } },
  workspace: { getConfiguration: () => ({ update: (...args: unknown[]) => host.updateConfiguration(...args) }) },
  window: {
    createWebviewPanel: (...args: unknown[]) => host.createWebviewPanel?.(...args),
    showOpenDialog: (...args: unknown[]) => host.showOpenDialog(...args),
    showQuickPick: (...args: unknown[]) => host.showQuickPick(...args),
    showInputBox: (...args: unknown[]) => host.showInputBox(...args),
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  host.createWebviewPanel = undefined;
  host.registerCommand.mockReset();
  host.executeCommand.mockReset();
  for (const effect of [host.readClipboard, host.showOpenDialog, host.showQuickPick, host.showInputBox, host.updateConfiguration]) effect.mockReset();
});

describe('native session handoff into the singleton Studio', () => {
  const shown = { kind: 'session-reveal', outcome: 'shown', anchorOrdinal: '0', requestId: 'physical-ack', documentId: 'reader-doc', generation: 'reader-gen' } as const;
  function setup() {
    const fake = fakePanel();
    host.createWebviewPanel = vi.fn(() => fake.panel);
    const navigator = { onDidChange: () => ({ dispose() {} }), attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(),
      detachEmbeddedPanel: vi.fn(), handleEmbeddedSessions: vi.fn(async (_view: string, request: StudioSessionsRequest) => ({ version: 1, revision: request.revision, type: 'done', outcome: 'accepted' })) };
    const openDocument = vi.fn();
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never, { openDocument, pageSize: () => 100 });
    let originCurrent = true;
    let authorized = true;
    let leaseAlive = true;
    const dispose = vi.fn(() => { leaseAlive = false; });
    const lease = { isCurrentAndAuthorized: () => leaseAlive && authorized, dispose };
    const target: ValidatedSessionOpenTarget = { uri: { fsPath: 'C:\\fixture\\native-source.jsonl', toString: () => 'file:///C:/fixture/native-source.jsonl' } as never,
      intent: { sourceId: 'source', catalogGeneration: 'catalog-1', nativeId: 'session-a', anchorOrdinal: '0',
        presentation: { section: 'sessions', leftPaneWidth: 320, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } } },
      signal: new AbortController().signal, isCurrentAndAuthorized: () => originCurrent && authorized,
      isAuthorized: () => authorized, transferSelection: vi.fn(() => originCurrent && authorized ? lease : undefined) };
    const ready = () => fake.receive(createSessionsWorkbenchRequestMessage(fake.generation()!, 'destination-attention', {
      version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'attention', active: true }));
    return { fake, provider, target, lease, dispose, ready, openDocument,
      hideOrigin: () => { originCurrent = false; }, revoke: () => { authorized = false; } };
  }

  it('mints before reveal, survives origin loss, opens the true URI once after destination attention, and disposes the transferred lease', async () => {
    const f = setup();
    const completed = deferred<typeof shown | undefined>();
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockImplementation(async target => {
      expect(target.uri).toBe(f.target.uri);
      expect(target.isCurrentAndAuthorized()).toBe(true);
      return completed.promise;
    });
    const result = f.provider.openSession(f.target);
    expect(f.target.transferSelection).toHaveBeenCalledOnce();
    f.hideOrigin();
    expect(f.target.isCurrentAndAuthorized()).toBe(false);
    expect(open).not.toHaveBeenCalled();
    f.ready();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(f.fake.sent).toContainEqual(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS', generation: f.fake.generation(),
      payload: { version: 1, presentation: f.target.intent.presentation } }));
    expect(f.fake.panel.webview.html).toContain('data-studio-handoff=');
    expect(f.openDocument).not.toHaveBeenCalled();
    completed.resolve(shown);
    await expect(result).resolves.toEqual(shown);
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(f.target.isAuthorized()).toBe(true);
    f.provider.dispose();
  });

  it('does not capture a pending native handoff as a continuation restore target', async () => {
    const f = setup(); const completed = deferred<typeof shown | undefined>();
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockReturnValue(completed.promise);
    const captured = vi.spyOn(StudioReaderAttachments.prototype, 'captureConfirmedSession');
    const pending = f.provider.openSession(f.target); f.ready();
    try {
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      f.fake.receive(createSessionsWorkbenchRequestMessage(f.fake.generation()!, 'page-while-native-pending', {
        version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'load-more', selected: { sourceId: 'source', generation: 'catalog-1' } }));
      await vi.waitFor(() => expect(f.fake.sent.some(message => isSessionsWorkbenchReplyMessage(message) && message.requestId === 'page-while-native-pending')).toBe(true));
      expect(captured).not.toHaveBeenCalled(); expect(open).toHaveBeenCalledOnce();
    } finally { completed.resolve(undefined); await pending; f.provider.dispose(); }
  });

  it('clears the timer and transferred lease when panel creation is unavailable', async () => {
    vi.useFakeTimers();
    const f = setup();
    host.createWebviewPanel = () => { throw new Error('No destination panel'); };
    await expect(f.provider.openSession(f.target)).resolves.toBeUndefined();
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    f.provider.dispose();
  });

  it.each(['presentation', 'reader'] as const)('settles the exact handoff as unavailable when %s rejects', async phase => {
    vi.useFakeTimers();
    const f = setup();
    const presentation = deferred<boolean>();
    const reader = deferred<typeof shown | undefined>();
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockReturnValue(reader.promise);
    const post = f.fake.panel.webview.postMessage;
    const deliver = post.getMockImplementation()!;
    post.mockImplementation(message => phase === 'presentation' && (message as { type?: string }).type === 'OPEN_EMBEDDED_SESSIONS'
      ? presentation.promise : deliver(message));
    const settled = vi.fn();
    const result = f.provider.openSession(f.target);
    void result.then(settled);
    try {
      f.ready();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).not.toHaveBeenCalled();
      if (phase === 'presentation') {
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS' }));
        expect(open).not.toHaveBeenCalled();
        presentation.reject(new Error('Presentation delivery unavailable'));
      } else {
        expect(open).toHaveBeenCalledOnce();
        expect(open.mock.calls[0]?.[0].uri).toBe(f.target.uri);
        reader.reject(new Error('Reader opening unavailable'));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toHaveBeenCalledExactlyOnceWith(undefined);
      await expect(result).resolves.toBeUndefined();
      expect(f.dispose).toHaveBeenCalledOnce();
      expect(f.openDocument).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { f.provider.dispose(); }
  });

  it.each(['presentation', 'reader'] as const)('continues only the superseding handoff after its predecessor rejects during %s', async phase => {
    vi.useFakeTimers();
    const f = setup();
    const presentation = deferred<boolean>();
    const reader = deferred<typeof shown | undefined>();
    let nextLeaseAlive = true;
    const nextDispose = vi.fn(() => { nextLeaseAlive = false; });
    const nextLease = { isCurrentAndAuthorized: () => nextLeaseAlive, dispose: nextDispose };
    const nextTarget: ValidatedSessionOpenTarget = { ...f.target,
      uri: { fsPath: 'C:\\fixture\\next-source.jsonl', toString: () => 'file:///C:/fixture/next-source.jsonl' } as never,
      intent: { ...f.target.intent, nativeId: 'session-b' }, signal: new AbortController().signal,
      isCurrentAndAuthorized: () => nextLeaseAlive, transferSelection: vi.fn(() => nextLease) };
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockImplementation(target =>
      target.uri === f.target.uri ? reader.promise : Promise.resolve(shown));
    const post = f.fake.panel.webview.postMessage;
    const deliver = post.getMockImplementation()!;
    let firstPresentation = true;
    post.mockImplementation(message => {
      if (phase === 'presentation' && firstPresentation && (message as { type?: string }).type === 'OPEN_EMBEDDED_SESSIONS') {
        firstPresentation = false;
        return presentation.promise;
      }
      return deliver(message);
    });
    const previousSettled = vi.fn();
    const nextSettled = vi.fn();
    const previous = f.provider.openSession(f.target);
    void previous.then(previousSettled);
    try {
      f.ready();
      await vi.advanceTimersByTimeAsync(0);
      expect(previousSettled).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(phase === 'reader' ? 1 : 0);
      const next = f.provider.openSession(nextTarget);
      void next.then(nextSettled);
      await vi.advanceTimersByTimeAsync(0);
      expect(previousSettled).toHaveBeenCalledExactlyOnceWith(undefined);
      expect(nextSettled).not.toHaveBeenCalled();
      expect(nextDispose).not.toHaveBeenCalled();
      if (phase === 'presentation') presentation.reject(new Error('Superseded presentation delivery unavailable'));
      else reader.reject(new Error('Superseded reader opening unavailable'));
      await vi.advanceTimersByTimeAsync(0);
      expect(previousSettled).toHaveBeenCalledExactlyOnceWith(undefined);
      expect(nextSettled).toHaveBeenCalledExactlyOnceWith(shown);
      await expect(next).resolves.toEqual(shown);
      expect(open.mock.calls.map(([target]) => target.uri)).toEqual(phase === 'reader' ? [f.target.uri, nextTarget.uri] : [nextTarget.uri]);
      expect(open.mock.calls.at(-1)?.[0].signal.aborted).toBe(false);
      expect(f.dispose).toHaveBeenCalled();
      expect(nextDispose).toHaveBeenCalledOnce();
      expect(f.openDocument).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { f.provider.dispose(); }
  });

  it('keeps the visible reader inactive until its retirement and source barrier succeeds on a later view-state attempt', async () => {
    const f = setup();
    const barrier = deferred<boolean>();
    const resume = vi.spyOn(StudioReaderAttachments.prototype, 'resume')
      .mockImplementationOnce(() => barrier.promise).mockResolvedValueOnce(true);
    expect(f.provider.open()).toBe('opened');
    f.fake.changeState(false, false);
    const start = f.fake.sent.length;
    f.fake.changeState(true, true);
    await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce());
    expect(f.fake.sent.slice(start)).toEqual([expect.objectContaining({ type: 'SESSIONS_WORKBENCH_STATE', active: false, visible: true })]);
    barrier.resolve(false);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.fake.sent.slice(start).some(value => (value as { active?: boolean }).active === true)).toBe(false);
    f.fake.changeState(false, false);
    f.fake.changeState(true, true);
    await vi.waitFor(() => expect(f.fake.sent.at(-1)).toEqual(expect.objectContaining({
      type: 'SESSIONS_WORKBENCH_STATE', generation: f.fake.generation(), active: true, visible: true,
    })));
    expect(resume).toHaveBeenCalledTimes(2);
    expect(f.openDocument).not.toHaveBeenCalled();
    f.provider.dispose();
  });

  it.each(['false', 'throw'] as const)('does not resume the reader when the inactive view-state post returns %s', async outcome => {
    const f = setup();
    const resume = vi.spyOn(StudioReaderAttachments.prototype, 'resume').mockResolvedValue(true);
    expect(f.provider.open()).toBe('opened');
    f.fake.changeState(false, false);
    const post = f.fake.panel.webview.postMessage;
    const deliver = post.getMockImplementation()!;
    post.mockImplementationOnce(() => {
      if (outcome === 'throw') throw new Error('View-state delivery unavailable');
      return Promise.resolve(false);
    });
    const start = f.fake.sent.length;
    f.fake.changeState(true, true);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(resume).not.toHaveBeenCalled();
    expect(f.fake.sent.slice(start).some(value => (value as { active?: boolean }).active === true)).toBe(false);
    post.mockImplementation(deliver);
    f.fake.changeState(false, false);
    f.fake.changeState(true, true);
    await vi.waitFor(() => expect(f.fake.sent.at(-1)).toEqual(expect.objectContaining({ type: 'SESSIONS_WORKBENCH_STATE', active: true })));
    expect(resume).toHaveBeenCalledOnce();
    f.provider.dispose();
  });

  it.each(['throw', 'reject'] as const)('recovers after a best-effort visibility broadcast fails by %s', async failure => {
    const fixture = setup();
    try {
      const resume = vi.spyOn(StudioReaderAttachments.prototype, 'resume').mockResolvedValue(true);
      expect(fixture.provider.open()).toBe('opened');
      fixture.fake.panel.webview.postMessage.mockImplementationOnce(() => {
        const error = new Error('Synthetic visibility broadcast failure');
        if (failure === 'throw') throw error;
        return Promise.reject(error);
      });
      fixture.fake.changeState(false, false);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(resume).not.toHaveBeenCalled();
      fixture.fake.changeState(true, true);
      await vi.waitFor(() => expect(fixture.fake.sent.at(-1)).toEqual(expect.objectContaining({
        type: 'SESSIONS_WORKBENCH_STATE', active: true, visible: true,
      })));
      expect(resume).toHaveBeenCalledOnce();
    } finally {
      fixture.provider.dispose();
    }
  });

  it.each(['close', 'hide', 'timeout'] as const)('settles a handoff waiting for destination READY on %s and releases its exact lease', async reason => {
    vi.useFakeTimers();
    const f = setup();
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open');
    const result = f.provider.openSession(f.target);
    if (reason === 'close') f.fake.close();
    else if (reason === 'hide') f.fake.changeState(false, false);
    else await vi.advanceTimersByTimeAsync(8000);
    await expect(result).resolves.toBeUndefined();
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    f.provider.dispose();
  });
});

function fakePanel() {
  let receive: ((value: unknown) => void) | undefined;
  let viewState: ((event: { webviewPanel: { active: boolean; visible: boolean } }) => void) | undefined;
  let disposePanel: (() => void) | undefined;
  let disposeCount = 0;
  const sent: unknown[] = [];
  const webview = {
    options: {},
    cspSource: 'vscode-webview:',
    asWebviewUri: (uri: unknown) => uri,
    onDidReceiveMessage: (listener: (value: unknown) => void) => {
      receive = listener;
      return { dispose: () => { receive = undefined; } };
    },
    postMessage: vi.fn(async (message: unknown) => { sent.push(message); return true; }),
    html: '',
  };
  const panel = {
    active: true,
    visible: true,
    viewColumn: 2,
    webview,
    reveal: vi.fn(),
    onDidChangeViewState: (listener: typeof viewState) => { viewState = listener ?? undefined; return { dispose: () => { viewState = undefined; } }; },
    onDidDispose: (listener: () => void) => { disposePanel = listener; return { dispose: () => { disposePanel = undefined; } }; },
    dispose: () => { disposeCount++; disposePanel?.(); },
  };
  return {
    panel,
    sent,
    receive: (value: unknown) => receive?.(value),
    changeState: (active: boolean, visible: boolean) => {
      panel.active = active;
      panel.visible = visible;
      viewState?.({ webviewPanel: { active, visible } });
    },
    close: () => panel.dispose(),
    disposeCount: () => disposeCount,
    generation: () => /data-generation="([a-f0-9]{32})"/u.exec(webview.html)?.[1],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

it('publishes data-free catalog invalidation across visible/hidden/reopened workbenches and releases the owner subscription', async () => {
  const fake = fakePanel(); host.createWebviewPanel = vi.fn(() => fake.panel);
  let changed!: () => void; const dispose = vi.fn();
  const navigator = { onDidChange: (listener: () => void) => { changed = listener; return { dispose }; },
    attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(), handleEmbeddedSessions: vi.fn(async () => page) };
  const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
  expect(provider.open()).toBe('opened');
  changed();
  expect(fake.sent).toContainEqual({ type: 'SESSIONS_WORKBENCH_CHANGED', protocolVersion: 1, generation: fake.generation() });
  fake.changeState(false, false); const count = fake.sent.length;
  changed(); changed(); expect(fake.sent).toHaveLength(count);
  fake.changeState(true, true);
  await vi.waitFor(() => expect(fake.sent.slice(count)).toEqual([
    { type: 'SESSIONS_WORKBENCH_STATE', protocolVersion: 1, generation: fake.generation(), active: true, visible: true },
    { type: 'SESSIONS_WORKBENCH_CHANGED', protocolVersion: 1, generation: fake.generation() },
  ]));
  provider.dispose(); expect(dispose).toHaveBeenCalledOnce();
  const closedCount = fake.sent.length; changed(); expect(fake.sent).toHaveLength(closedCount);
});

function extensionContext() {
  return { extensionUri: { path: '/extension', with: ({ path }: { path: string }) => ({ path }) } } as never;
}

const request: StudioSessionsRequest = {
  version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'list',
};
const page: StudioSessionsReply = {
  version: 1, revision: 1, type: 'page', enabled: true, sources: [], rows: [],
};

function legacyNavigationRegistry(open: () => Promise<void>) {
  const handlers = new Map<string, (...args: unknown[]) => Promise<void>>();
  const disposables: { dispose: () => void }[] = [];
  host.registerCommand.mockImplementation((id: string, handler: (...args: unknown[]) => Promise<void>) => {
    if (handlers.has(id)) throw new Error('Duplicate compatibility command');
    handlers.set(id, handler);
    const disposable = { dispose: vi.fn(() => { handlers.delete(id); }) };
    disposables.push(disposable);
    return disposable;
  });
  return { handlers, disposables, registered: registerSessionsNavigationCommands(open) };
}

describe('direct Sessions navigation commands', () => {
  it('registers both public commands and exactly the hidden compatibility IDs with every lifetime owner', async () => {
    const open = vi.fn(async () => {});
    const registry = legacyNavigationRegistry(open);
    const manifest = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
    const hidden = manifest.contributes.menus.commandPalette
      .filter((entry: { command: string; when: string }) => entry.when === 'false')
      .map((entry: { command: string }) => entry.command);
    expect([...registry.handlers.keys()]).toEqual([...SESSIONS_OPEN_COMMANDS, ...hidden]);
    expect([...registry.handlers.keys()]).toEqual([...SESSIONS_OPEN_COMMANDS, ...LEGACY_SESSIONS_NAVIGATION_COMMANDS]);
    expect(registry.handlers.size).toBe(19);
    expect(registry.registered).toEqual(registry.disposables);
    for (const disposable of registry.registered) disposable.dispose();
    expect(registry.handlers.size).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([...SESSIONS_OPEN_COMMANDS, ...LEGACY_SESSIONS_NAVIGATION_COMMANDS])('%s ignores every argument and performs only direct SPA navigation', async command => {
    const open = vi.fn(async () => {});
    const registry = legacyNavigationRegistry(open);
    const hostile = new Proxy({}, {
      get: () => { throw new Error('Legacy data inspected'); },
      ownKeys: () => { throw new Error('Legacy data enumerated'); },
      getPrototypeOf: () => { throw new Error('Legacy data classified'); },
    });
    await registry.handlers.get(command)!(hostile, 'file:///synthetic/stale.jsonl',
      { sourceId: 'retired-source', generation: -1, grant: 'synthetic-stale-grant', provider: 'codex' }, ['legacy-node']);
    expect(open.mock.calls).toEqual([[]]);
    for (const effect of [host.executeCommand, host.readClipboard, host.showOpenDialog, host.showQuickPick, host.showInputBox, host.updateConfiguration]) {
      expect(effect).not.toHaveBeenCalled();
    }
  });

  it.each([...SESSIONS_OPEN_COMMANDS, ...LEGACY_SESSIONS_NAVIGATION_COMMANDS])('%s preserves active-editor reuse, delivery failure, standalone singleton and close/reopen without native Sidebar commands', async command => {
    const fake = fakePanel();
    host.createWebviewPanel = vi.fn(() => fake.panel);
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn(async () => page), refresh: vi.fn(), setEnabled: vi.fn(), setSort: vi.fn(), authorize: vi.fn(),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    const embedded = vi.fn().mockResolvedValueOnce('opened').mockResolvedValueOnce('delivery-failed').mockResolvedValue('no-active-editor');
    const results: unknown[] = [];
    const registry = legacyNavigationRegistry(async () => {
      results.push(await openSessionsWorkbenchRoute(embedded, () => provider.open()));
    });
    await registry.handlers.get(command)!();
    await registry.handlers.get(command)!();
    expect(host.createWebviewPanel).not.toHaveBeenCalled();
    await registry.handlers.get(command)!();
    fake.changeState(false, false);
    await registry.handlers.get(command)!();
    expect(host.createWebviewPanel).toHaveBeenCalledOnce();
    expect(fake.panel.reveal).toHaveBeenCalledOnce();
    const oldViewId = navigator.attachEmbeddedPanel.mock.calls[0]![0];
    fake.close();
    await registry.handlers.get(command)!();
    expect(host.createWebviewPanel).toHaveBeenCalledTimes(2);
    expect(navigator.attachEmbeddedPanel.mock.calls[1]![0]).not.toBe(oldViewId);
    expect(results).toEqual([
      { route: 'spa', result: 'opened' }, { route: 'spa', result: 'delivery-failed' },
      { route: 'standalone', result: 'opened' }, { route: 'standalone', result: 'revealed' }, { route: 'standalone', result: 'opened' },
    ]);
    for (const effect of [navigator.handleEmbeddedSessions, navigator.refresh, navigator.setEnabled, navigator.setSort, navigator.authorize,
      host.executeCommand, host.readClipboard, host.showOpenDialog, host.showQuickPick, host.showInputBox, host.updateConfiguration]) {
      expect(effect).not.toHaveBeenCalled();
    }
    provider.dispose();
  });

  it('reports a failed route without falling back to any legacy action and permits an explicit retry', async () => {
    const open = vi.fn().mockRejectedValueOnce(new Error('Synthetic delivery failure')).mockResolvedValue(undefined);
    const registry = legacyNavigationRegistry(open);
    const command = registry.handlers.get('jsonlView.sessionNavigator.addSourceFromClipboard')!;
    await expect(command()).rejects.toThrow('Synthetic delivery failure');
    await expect(command()).resolves.toBeUndefined();
    expect(open.mock.calls).toEqual([[], []]);
    expect(host.readClipboard).not.toHaveBeenCalled();
    expect(host.showOpenDialog).not.toHaveBeenCalled();
  });
});

describe('standalone Sessions workbench route', () => {
  it('uses the SPA drawer only when an exact active editor has a live panel', async () => {
    const openEmbedded = vi.fn().mockResolvedValueOnce('opened').mockResolvedValueOnce('delivery-failed').mockResolvedValueOnce('no-active-editor');
    const openStandalone = vi.fn().mockReturnValue('opened');

    expect(await openSessionsWorkbenchRoute(openEmbedded, openStandalone)).toEqual({ route: 'spa', result: 'opened' });
    expect(await openSessionsWorkbenchRoute(openEmbedded, openStandalone)).toEqual({ route: 'spa', result: 'delivery-failed' });
    expect(await openSessionsWorkbenchRoute(openEmbedded, openStandalone)).toEqual({ route: 'standalone', result: 'opened' });
    expect(openStandalone).toHaveBeenCalledOnce();
  });

  it('does not deliver a drawer message or open a fallback after its route is retired', async () => {
    const postMessage = vi.fn();
    const openStandalone = vi.fn(() => 'opened' as const);
    let releaseDelivery!: () => void;
    const deliveryGate = new Promise<void>(resolve => { releaseDelivery = resolve; });
    let currentRoute = true;
    const opening = openSessionsWorkbenchRoute(async current => {
        await deliveryGate;
        if (!current()) return 'delivery-failed';
        postMessage();
        return 'opened';
      }, openStandalone, () => currentRoute);
    currentRoute = false;
    releaseDelivery();

    expect(await opening).toBeUndefined();
    expect(postMessage).not.toHaveBeenCalled();
    expect(openStandalone).not.toHaveBeenCalled();
  });

  it('accepts requests, reuses the standalone panel directly, and detaches only on user close', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = vi.fn(() => fake.panel);
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn(async () => page),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    expect(await openSessionsWorkbenchRoute(async () => 'no-active-editor', () => provider.open()))
      .toEqual({ route: 'standalone', result: 'opened' });
    expect(fake.disposeCount()).toBe(0);
    expect(navigator.detachEmbeddedPanel).not.toHaveBeenCalled();
    expect(navigator.setEmbeddedPanelState).not.toHaveBeenCalled();

    const generation = fake.generation()!;
    fake.receive(createSessionsWorkbenchRequestMessage(generation, 'after-open', request));
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
    expect(navigator.handleEmbeddedSessions).toHaveBeenCalledOnce();

    const explicitCommand = await openSessionsWorkbenchRoute(async () => 'no-active-editor', () => provider.open());
    expect(explicitCommand).toEqual({ route: 'standalone', result: 'revealed' });
    const repeatedExplicitCommand = await openSessionsWorkbenchRoute(async () => 'no-active-editor', () => provider.open());
    expect(repeatedExplicitCommand).toEqual({ route: 'standalone', result: 'revealed' });
    expect(host.createWebviewPanel).toHaveBeenCalledOnce();
    expect(fake.panel.reveal).toHaveBeenCalledTimes(2);
    expect(fake.panel.reveal).toHaveBeenNthCalledWith(1);
    expect(fake.panel.reveal).toHaveBeenNthCalledWith(2);
    expect(fake.disposeCount()).toBe(0);

    fake.changeState(false, false);
    expect(navigator.setEmbeddedPanelState).toHaveBeenCalledWith(expect.any(String), false, false);
    fake.changeState(true, true);
    expect(navigator.setEmbeddedPanelState).toHaveBeenLastCalledWith(expect.any(String), true, true);

    fake.close();
    expect(fake.disposeCount()).toBe(1);
    expect(navigator.detachEmbeddedPanel).toHaveBeenCalledOnce();
    provider.dispose();
  });

  it('reuses the same editor column on repeated direct navigation', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = vi.fn(() => fake.panel);
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn(async () => page),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    const open = () => openSessionsWorkbenchRoute(async () => 'no-active-editor', () => provider.open());
    expect(await open()).toEqual({ route: 'standalone', result: 'opened' });
    expect(await open()).toEqual({ route: 'standalone', result: 'revealed' });
    expect(host.createWebviewPanel).toHaveBeenCalledOnce();
    expect(fake.panel.reveal).toHaveBeenCalledOnce();
    expect(fake.panel.reveal).toHaveBeenCalledWith();
    expect(fake.panel.viewColumn).toBe(2);

    provider.dispose();
  });

  it('does not start an already-retired route', async () => {
    const openEmbedded = vi.fn();
    const openStandalone = vi.fn();
    expect(await openSessionsWorkbenchRoute(openEmbedded, openStandalone, () => false)).toBeUndefined();
    expect(openEmbedded).not.toHaveBeenCalled();
    expect(openStandalone).not.toHaveBeenCalled();
  });

  it('creates a standalone request without document READY, GET_ROWS, or a JSONL identity', () => {
    const message = createSessionsWorkbenchRequestMessage('a'.repeat(32), 'sessions-1', request);
    expect(isSessionsWorkbenchRequestMessage(message)).toBe(true);
    expect(message).not.toHaveProperty('documentId');
    expect(message).not.toHaveProperty('uri');
    expect(message.type).toBe('SESSIONS_WORKBENCH_REQUEST');
    expect(isSessionsWorkbenchRequestMessage({ type: 'READY' })).toBe(false);
    expect(isSessionsWorkbenchRequestMessage({ type: 'GET_ROWS' })).toBe(false);
    expect(JSON.stringify(message)).not.toMatch(/READY|GET_ROWS|jsonl:/u);
  });

  it('creates one panel and reveals it on later opens', () => {
    const fake = fakePanel();
    host.createWebviewPanel = vi.fn(() => fake.panel);
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn(async () => page),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);

    expect(provider.open()).toBe('opened');
    const firstViewId = navigator.attachEmbeddedPanel.mock.calls[0]![0];
    expect(firstViewId).toMatch(/^jsonlView\.sessions-workbench:[a-f0-9-]{36}$/u);
    expect(fake.panel.webview.html).not.toMatch(/data-uri=|jsonlView\.editor|jsonl:|JSONLVIEW_STARTUP_STAGE|GET_ROWS|\bREADY\b/u);
    expect(provider.open()).toBe('revealed');
    expect(host.createWebviewPanel).toHaveBeenCalledOnce();
    expect(fake.panel.reveal).toHaveBeenCalledOnce();
    expect(host.executeCommand).not.toHaveBeenCalled();

    provider.dispose();
    expect(navigator.detachEmbeddedPanel).toHaveBeenCalledWith(firstViewId);
  });

  it('forwards validated requests through the navigator owner and suppresses stale replies on close', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = () => fake.panel;
    const pending = deferred<StudioSessionsReply>();
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn((_viewId: string, _request: StudioSessionsRequest, _signal: AbortSignal, _current: () => boolean) => pending.promise),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    provider.open();
    const generation = fake.generation();
    expect(generation).toBeDefined();
    const message = { type: 'SESSIONS_WORKBENCH_REQUEST', protocolVersion: 1, generation, requestId: 'request-1', payload: request };

    fake.receive(message);
    fake.receive(message);
    expect(navigator.handleEmbeddedSessions).toHaveBeenCalledOnce();
    const signal = navigator.handleEmbeddedSessions.mock.calls[0]![2] as AbortSignal;
    fake.close();
    expect(signal.aborted).toBe(true);
    pending.resolve(page);
    await Promise.resolve();
    await Promise.resolve();

    expect(fake.panel.webview.postMessage).not.toHaveBeenCalled();
    expect(navigator.detachEmbeddedPanel).toHaveBeenCalledOnce();
    provider.dispose();
  });

  it('retires only the addressed request in the live generation', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = () => fake.panel;
    const pending = deferred<StudioSessionsReply>();
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn((_viewId: string, _request: StudioSessionsRequest, _signal: AbortSignal, _current: () => boolean) => pending.promise),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    try {
      provider.open();
      const generation = fake.generation()!;
      const retiring = createSessionsWorkbenchRequestMessage(generation, 'retiring', request);
      fake.receive(retiring);
      fake.receive(createSessionsWorkbenchRequestMessage(generation, 'retained', request));
      const retiredCall = navigator.handleEmbeddedSessions.mock.calls[0]!;
      const retainedCall = navigator.handleEmbeddedSessions.mock.calls[1]!;
      fake.receive(createSessionsWorkbenchCancelMessage((generation[0] === '0' ? '1' : '0') + generation.slice(1), retiring.requestId));
      expect(retiredCall[3]()).toBe(true);
      fake.receive(createSessionsWorkbenchCancelMessage(generation, retiring.requestId));
      expect(retiredCall[2].aborted).toBe(true);
      expect(retiredCall[3]()).toBe(false);
      expect(retainedCall[3]()).toBe(true);
      fake.receive(retiring);
      expect(navigator.handleEmbeddedSessions).toHaveBeenCalledTimes(2);
      pending.resolve(page);
      await vi.waitFor(() => expect(fake.sent).toEqual([expect.objectContaining({ requestId: 'retained' })]));
    } finally { provider.dispose(); }
  });

  it('replies only with the standalone Sessions protocol', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = () => fake.panel;
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn(async (_viewId: string, _request: StudioSessionsRequest) => page),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    provider.open();
    const generation = fake.generation()!;
    fake.receive(createSessionsWorkbenchRequestMessage(generation, 'sessions-4', request));
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));

    expect(fake.sent[0]).toMatchObject({ type: 'SESSIONS_WORKBENCH_REPLY', generation, requestId: 'sessions-4', payload: page });
    expect(JSON.stringify(fake.sent)).not.toMatch(/GET_ROWS|JSONLVIEW_STARTUP_STAGE|\bREADY\b/u);
    provider.dispose();
  });

  it('accepts the first request from a recreated webview context within the same panel generation', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = () => fake.panel;
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn(async (_viewId: string, _request: StudioSessionsRequest) => page),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    provider.open();
    const generation = fake.generation()!;
    const oldContext = new SessionsWorkbenchRequestIdSequence();
    const oldRequestId = oldContext.next();

    fake.receive(createSessionsWorkbenchRequestMessage(generation, oldRequestId, request));
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));

    const recreatedContext = new SessionsWorkbenchRequestIdSequence();
    const newRequestId = recreatedContext.next();
    expect(newRequestId).not.toBe(oldRequestId);
    fake.receive(createSessionsWorkbenchRequestMessage(generation, newRequestId, request));
    await vi.waitFor(() => expect(fake.sent).toHaveLength(2));

    expect(navigator.handleEmbeddedSessions).toHaveBeenCalledTimes(2);
    expect(fake.sent.map(message => (message as { requestId: string }).requestId)).toEqual([oldRequestId, newRequestId]);
    provider.dispose();
  });

  it('aborts work while the panel is inactive and rejects messages for a retired generation', async () => {
    const fake = fakePanel();
    host.createWebviewPanel = () => fake.panel;
    const pending = deferred<StudioSessionsReply>();
    const navigator = {
      onDidChange: vi.fn(() => ({ dispose() {} })),
      attachEmbeddedPanel: vi.fn(), setEmbeddedPanelState: vi.fn(), detachEmbeddedPanel: vi.fn(),
      handleEmbeddedSessions: vi.fn((_viewId: string, _request: StudioSessionsRequest, _signal: AbortSignal, _current: () => boolean) => pending.promise),
    };
    const provider = new SessionsWorkbenchProvider(extensionContext(), navigator as never);
    provider.open();
    const generation = fake.generation();
    fake.receive({ type: 'SESSIONS_WORKBENCH_REQUEST', protocolVersion: 1, generation, requestId: 'request-2', payload: request });
    const signal = navigator.handleEmbeddedSessions.mock.calls[0]![2] as AbortSignal;
    fake.changeState(false, false);
    expect(signal.aborted).toBe(true);
    expect(navigator.setEmbeddedPanelState).toHaveBeenCalledWith(expect.any(String), false, false);
    fake.receive({ type: 'SESSIONS_WORKBENCH_REQUEST', protocolVersion: 1, generation: 'f'.repeat(32), requestId: 'request-3', payload: request });
    expect(navigator.handleEmbeddedSessions).toHaveBeenCalledOnce();
    pending.resolve(page);
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.sent.filter(message => (message as { type?: string }).type === 'SESSIONS_WORKBENCH_REPLY')).toEqual([]);
    provider.dispose();
  });
});
