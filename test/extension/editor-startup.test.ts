import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type ExtensionMessage } from '../../src/shared/types';
import { EXECUTION_IDENTITY, UNKNOWN_RUNTIME_IDENTITY } from '../../src/shared/execution-identity';
import { JSONLVIEW_STARTUP_STAGE_PROTOCOL_VERSION } from '../../src/shared/contracts/errors';
import { startStartupHandshake } from '../../src/webview/startup-handshake';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import { RevealIntentRegistry } from '../../src/experimental/session-navigator/reveal-intents';
import { StudioReaderAttachments } from '../../src/extension/views/studio-reader-attachments';
import * as vscode from 'vscode';

const activeTabState = vi.hoisted(() => ({ tab: undefined as unknown, column: 1, listeners: new Set<() => void>() }));
const tabGroups = vi.hoisted(() => [1, 2].map(viewColumn => ({ viewColumn, get activeTab() { return activeTabState.tab; } })));
const cacheHostState = vi.hoisted(() => ({ trusted: false, remote: undefined as string | undefined }));

const executionReceipt = { startupStageProtocolVersion: JSONLVIEW_STARTUP_STAGE_PROTOCOL_VERSION,
  executionIdentity: EXECUTION_IDENTITY, runtimeIdentity: UNKNOWN_RUNTIME_IDENTITY };
const extensionUri = { path: '/extension', with: ({ path }: { path: string }) => `vscode-extension:${path}` };
const webviewResources = { cspSource: 'vscode-webview://fixture', asWebviewUri: (uri: unknown) => uri };

vi.mock('vscode', () => ({
  Uri: { joinPath: () => ({ path: '/extension/dist' }) },
  workspace: { get isTrusted() { return cacheHostState.trusted; }, getConfiguration: () => ({ get: () => 100 }) },
  env: { get remoteName() { return cacheHostState.remote; } },
  window: { tabGroups: { get activeTabGroup() { return tabGroups[activeTabState.column - 1]; },
    onDidChangeTabs: (listener: () => void) => { activeTabState.listeners.add(listener); return { dispose: () => activeTabState.listeners.delete(listener) }; },
    onDidChangeTabGroups: (listener: () => void) => { activeTabState.listeners.add(listener); return { dispose: () => activeTabState.listeners.delete(listener) }; },
  }, showInformationMessage: () => undefined },
  TabInputCustom: class TabInputCustom { constructor(readonly uri: unknown, readonly viewType: string) {} },
}));
import { JsonlViewDocument, JsonlViewProvider } from '../../src/extension/extension';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  activeTabState.tab = undefined;
  activeTabState.column = 1;
  activeTabState.listeners.clear();
  cacheHostState.trusted = false;
  cacheHostState.remote = undefined;
});

function startupFixture(openSessionNavigator: (target?: unknown) => Promise<unknown> | unknown = async () => undefined,
  revealRegistry?: RevealIntentRegistry, exactSnapshotIndex?: { load: () => []; save: () => void },
  readerPorts?: ConstructorParameters<typeof JsonlViewProvider>[9]) {
  const output: string[] = [];
  const snapshot = {
    documentId: 'test-document', generation: 'test-generation', epoch: 2,
    uri: 'file:///fixture.jsonl', scheme: 'file', sizeBytes: '0', mtimeMs: 0,
    prefixFingerprint: 'empty', observedAt: '2026-01-01T00:00:00Z',
  };
  const summary = {
    snapshot, profileId: 'generic', profileSuggestions: [], indexedBytes: '0',
    indexedRecords: '0', indexingComplete: true, validRecords: '0', problemRecords: '0',
  };
  let receive: ((value: unknown) => void) | undefined;
  let disposePanel: (() => void) | undefined;
  let viewState: ((event: { webviewPanel: { active: boolean; visible: boolean } }) => void) | undefined;
  let hasPanel = true;
  const htmlWrites: string[] = [];
  const panel = {
    active: false,
    visible: false,
    viewColumn: 1,
    webview: {
      ...webviewResources,
      options: {},
      onDidReceiveMessage: (listener: (value: unknown) => void) => {
        receive = listener;
        return { dispose() { receive = undefined; } };
      },
      postMessage: vi.fn(async (_message: ExtensionMessage) => true),
      set html(value: string) { htmlWrites.push(value); },
    },
    onDidChangeViewState: (listener: typeof viewState) => { viewState = listener; return { dispose() { viewState = undefined; } }; },
    onDidDispose: (listener: () => void) => { disposePanel = listener; return { dispose() {} }; },
  };
  const document = {
    uri: { path: '/fixture.jsonl', scheme: 'file', toString: () => snapshot.uri },
    session: { getSummary: () => summary, onProgress: () => () => undefined },
    rebuild: vi.fn(async (_isAuthorized?: () => boolean) => {}),
    addPanel: () => ({ dispose() { hasPanel = false; } }),
    get hasPanels() { return hasPanel; },
    publishStudioMcpChanged: vi.fn(async (_change: { version: 1; revision: number }) => true),
    onPendingReveal: (prepare: () => void) => JsonlViewDocument.prototype.onPendingReveal.call(document as never, prepare),
    initialSessionNavigation: () => JsonlViewDocument.prototype.initialSessionNavigation.call(document as never),
    flushPendingReveal: vi.fn(async (..._args: Parameters<JsonlViewDocument['flushPendingReveal']>) => {}),
  };
  const postMessage = vi.fn(async (_message: ExtensionMessage) => true);
  panel.webview.postMessage = postMessage;
  const provider = new JsonlViewProvider(
    { extensionUri, globalState: { get: () => 'asc' }, subscriptions: [] } as never,
    revealRegistry ?? { take: () => undefined } as never,
    openSessionNavigator as never,
    { appendLine: (line: string) => { output.push(line); } },
    undefined, undefined, undefined, undefined, exactSnapshotIndex, readerPorts,
  );
  return { document, panel, provider, output, snapshot, postMessage, htmlWrites,
    realReveal: () => {
      Object.setPrototypeOf(document, JsonlViewDocument.prototype);
      document.flushPendingReveal.mockImplementation((...args) => JsonlViewDocument.prototype.flushPendingReveal.call(document as never, ...args));
    },
    changeState: (active: boolean, visible: boolean) => { panel.active = active; panel.visible = visible; viewState?.({ webviewPanel: panel }); },
    receive: (value: unknown) => receive?.(value), dispose: () => disposePanel?.() };
}

describe('native document activation through the provider and READY lifecycle', () => {
  const ready = (f: ReturnType<typeof startupFixture>, requestId: string) => f.receive({ protocolVersion: PROTOCOL_VERSION, type: 'READY',
    documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, requestId, payload: {} });
  const drain = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); };
  const select = (tab: unknown) => { activeTabState.tab = tab; for (const listener of activeTabState.listeners) listener(); };
  const native = (f: ReturnType<typeof startupFixture>) => ({ input: new vscode.TabInputCustom(f.document.uri as vscode.Uri, 'jsonlView.editor') });
  const activations = (f: ReturnType<typeof startupFixture>) => f.postMessage.mock.calls
    .map(([message]) => message).filter(message => message.type === 'OPEN_NATIVE_DOCUMENT');
  const seed = (f: ReturnType<typeof startupFixture>) => JSON.parse(f.htmlWrites.at(-1)!
    .match(/data-native-document-activation="([^"]+)"/u)![1]!.replaceAll('&quot;', '"'));

  it('uses the acknowledged attached reader for rebuild and Rust queries and refuses an unsettled target', async () => {
    const f = startupFixture(undefined, undefined, undefined, { openDocument: vi.fn(), pageSize: () => 100 });
    const attached = startupFixture();
    const b = { ...attached.document, uri: { ...attached.document.uri, toString: () => 'file:///attached.jsonl' } };
    const binding = f.provider.registerStudioReaderSource(b as never, () => true);
    const capture = vi.spyOn(StudioReaderAttachments.prototype, 'captureActionDocument');
    try {
      f.changeState(true, true); select(native(f));
      f.provider.resolveCustomEditor(f.document as never, f.panel as never);
      capture.mockReturnValue({ document: b as never, current: () => true });
      expect(f.provider.activeQueryResource()).toBe(b.uri);
      await f.provider.rebuildActiveDocument();
      expect(b.rebuild).toHaveBeenCalledOnce();
      expect(f.document.rebuild).not.toHaveBeenCalled();

      capture.mockReturnValue(false);
      expect(f.provider.activeQueryResource()).toBeUndefined();
      await f.provider.rebuildActiveDocument();
      expect(b.rebuild).toHaveBeenCalledOnce();
      expect(f.document.rebuild).not.toHaveBeenCalled();

      capture.mockReturnValue(undefined);
      expect(f.provider.activeQueryResource()).toBe(f.document.uri);
      await f.provider.rebuildActiveDocument();
      expect(f.document.rebuild).toHaveBeenCalledOnce();
    } finally {
      f.dispose(); binding.dispose(); capture.mockRestore();
    }
  });

  it('runs the attachment resume barrier when the native Webview becomes ready again', async () => {
    const f = startupFixture(undefined, undefined, undefined, { openDocument: vi.fn(), pageSize: () => 100 });
    const resume = vi.spyOn(StudioReaderAttachments.prototype, 'resume');
    const capture = vi.spyOn(StudioReaderAttachments.prototype, 'captureActionDocument');
    const hide = vi.spyOn(StudioReaderAttachments.prototype, 'invalidateAuthority');
    hide.mockImplementation(() => { capture.mockReturnValue(false); });
    resume.mockImplementation(async () => { capture.mockReturnValue(undefined); return true; });
    try {
      const tab = native(f);
      f.changeState(true, true); select(tab);
      f.provider.resolveCustomEditor(f.document as never, f.panel as never);
      ready(f, 'initial-native-reader'); await drain();
      expect(resume).toHaveBeenCalledOnce();
      expect(f.provider.activeQueryResource()).toBe(f.document.uri);

      f.changeState(false, false); select({ input: {} });
      expect(hide).toHaveBeenCalledOnce();
      select(tab); f.changeState(true, true);
      expect(f.provider.activeQueryResource()).toBeUndefined();
      resume.mockResolvedValueOnce(false);
      ready(f, 'restored-native-reader'); await drain();
      expect(resume).toHaveBeenCalledTimes(2);
      expect(f.provider.activeQueryResource()).toBeUndefined();

      ready(f, 'retry-native-ready'); await drain();
      expect(resume).toHaveBeenCalledTimes(3);
      expect(f.provider.activeQueryResource()).toBe(f.document.uri);

      ready(f, 'duplicate-native-ready'); await drain();
      expect(resume).toHaveBeenCalledTimes(3);
    } finally {
      f.dispose(); hide.mockRestore(); capture.mockRestore(); resume.mockRestore();
    }
  });

  it('sends a view seed and resends the same intent on READY without treating refocus or retries as navigation', async () => {
    const f = startupFixture(); const tab = native(f);
    f.changeState(true, true); select(tab);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    const initial = seed(f);
    expect(initial).toMatchObject({ version: 1, revision: 1 });
    expect(activations(f)).toHaveLength(0);
    ready(f, 'native-ready'); await drain();
    expect(activations(f)).toHaveLength(1);
    expect(activations(f)[0]).toMatchObject({ direction: 'host-to-webview', delivery: 'broadcast',
      documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: 2, requestId: '', payload: initial });
    const client = new VsCodeMessageClient({ postMessage() {} }, f.snapshot);
    expect(client.accept(activations(f)[0])).toEqual(activations(f)[0]);
    f.changeState(false, true); select(tab); f.changeState(true, true); select(undefined); select(tab);
    expect(activations(f)).toHaveLength(1);
    ready(f, 'native-retry'); await drain();
    expect(activations(f)).toHaveLength(2);
    expect(activations(f).map(message => message.payload)).toEqual([initial, initial]);
    f.dispose();
  });

  it('increments only a selected native tab transition and resumes a hidden target on its fresh READY', async () => {
    const f = startupFixture(); const tab = native(f);
    f.changeState(true, true); select(tab);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    ready(f, 'first'); await drain();
    f.postMessage.mockClear();
    select({ input: new vscode.TabInputCustom(f.document.uri as vscode.Uri, 'other.editor') });
    expect(activations(f)).toHaveLength(0);
    select(tab);
    expect(activations(f).map(message => message.payload.revision)).toEqual([2]);
    f.changeState(false, false); select({ input: {} });
    select(tab); f.changeState(true, true);
    expect(activations(f).map(message => message.payload.revision)).toEqual([2]);
    ready(f, 'after-hidden'); await drain();
    expect(activations(f).map(message => message.payload.revision)).toEqual([2, 3]);
    f.dispose(); select({ input: {} }); select(tab);
    expect(activations(f).map(message => message.payload.revision)).toEqual([2, 3]);
  });

  it('assigns independent view identities to split panels and ignores an inactive same-URI panel', async () => {
    const f = startupFixture(); const other = startupFixture(); const tab = native(f);
    f.changeState(true, true); select(tab);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    f.provider.resolveCustomEditor(other.document as never, other.panel as never);
    expect(seed(f).viewId).not.toBe(seed(other).viewId);
    ready(f, 'active'); ready(other, 'inactive'); await drain();
    expect(activations(f)).toHaveLength(1);
    expect(activations(other)).toHaveLength(0);
    select({ input: {} }); select(tab);
    expect(activations(f).map(message => message.payload.revision)).toEqual([1, 2]);
    expect(activations(other)).toHaveLength(0);
    f.dispose(); other.dispose();
  });

  it.each(['group-first', 'panel-first'] as const)('pairs same-URI split panels with the selected group when updates arrive %s', async order => {
    const a = startupFixture(); const b = startupFixture();
    b.panel.viewColumn = 2;
    const tabA = native(a); const tabB = native(b);
    a.changeState(true, true); select(tabA);
    a.provider.resolveCustomEditor(a.document as never, a.panel as never);
    a.provider.resolveCustomEditor(a.document as never, b.panel as never);
    ready(a, 'split-a'); ready(b, 'split-b'); await drain();
    const groupB = () => { activeTabState.column = 2; select(tabB); };
    const panelsB = () => { a.changeState(false, true); b.changeState(true, true); };
    if (order === 'group-first') { groupB(); panelsB(); } else { panelsB(); groupB(); }
    expect(activations(a).map(message => message.payload.revision)).toEqual([1]);
    expect(activations(b).map(message => message.payload.revision)).toEqual([1]);
    expect(await a.provider.openEmbeddedSessionsFromNavigator()).toBe('opened');
    expect(b.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS', delivery: 'broadcast' }));
    expect(a.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS' }));
    const groupA = () => { activeTabState.column = 1; select(tabA); };
    const panelsA = () => { b.changeState(false, true); a.changeState(true, true); };
    if (order === 'group-first') { panelsA(); groupA(); } else { groupA(); panelsA(); }
    expect(activations(a).map(message => message.payload.revision)).toEqual([1]);
    expect(activations(b).map(message => message.payload.revision)).toEqual([1]);
    expect(await a.provider.openStudioDrawer('mcp')).toBe('opened');
    expect(a.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_STUDIO_MCP', delivery: 'broadcast' }));
    expect(b.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_STUDIO_MCP' }));
    a.dispose(); b.dispose();
  });
});

describe('Sessions navigation into the actual target editor handoff', () => {
  const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'title' } } as const;
  const intent = { sourceId: 'source', catalogGeneration: 'catalog-1', nativeId: 'session', anchorOrdinal: '0', presentation };
  const ready = (f: ReturnType<typeof startupFixture>, requestId: string) => f.receive({ protocolVersion: PROTOCOL_VERSION, type: 'READY',
    documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, requestId, payload: {} });
  const seed = (f: ReturnType<typeof startupFixture>) => {
    const raw = f.htmlWrites.at(-1)?.match(/data-session-navigation="([^"]+)"/u)?.[1];
    return raw === undefined ? undefined : JSON.parse(raw.replaceAll('&quot;', '"')) as {
      intentId: string; expiresAt: number; documentId: string; generation: string; epoch: number; presentation: typeof presentation;
    };
  };
  const drain = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
  it.each(['new', 'hidden'] as const)('adopts resource locators in a %s target only after its exact live ACK without revealing a row', async mode => {
    const registry = new RevealIntentRegistry();
    const resource = { section: 'document', leftPaneWidth: 388,
      origin: { route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' } } as const;
    const f = startupFixture(undefined, registry); f.realReveal();
    if (mode === 'hidden') { f.provider.resolveCustomEditor(f.document as never, f.panel as never); f.changeState(false, false); }
    const ticket = registry.set(f.snapshot.uri, { kind: 'presentation-only', presentation: resource });
    if (mode === 'new') f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    const raw = f.htmlWrites.at(-1)!.match(/data-session-navigation="([^"]+)"/u)![1]!;
    const bootstrap = JSON.parse(raw.replaceAll('&quot;', '"'));
    expect(bootstrap).toMatchObject({ resourcePending: true, presentation: { section: 'document', leftPaneWidth: 388 } });
    expect(JSON.stringify(bootstrap)).not.toContain(resource.origin.previewId);
    f.changeState(true, true); ready(f, 'resource-ready'); await drain();
    expect(f.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS',
      payload: { version: 1, presentation: resource, intentId: bootstrap.intentId } }));
    const settled = vi.fn(); void ticket.result.then(settled); await drain(); expect(settled).not.toHaveBeenCalled();
    f.receive({ protocolVersion: PROTOCOL_VERSION, direction: 'webview-to-host', delivery: 'request', type: 'STUDIO_PRESENTATION_ACK',
      documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, requestId: 'resource-ack', payload: { intentId: bootstrap.intentId } });
    await expect(ticket.result).resolves.toMatchObject({ kind: 'presentation-only', outcome: 'accepted' });
    expect(f.postMessage.mock.calls.some(([message]) => message.type === 'REVEAL')).toBe(false);
    f.dispose(); registry.clearAll();
  });

  it.each(['session-reveal', 'presentation-only'] as const)('rejects a %s resource adoption in an inactive but visible target', async kind => {
    const registry = new RevealIntentRegistry();
    const resource = { section: 'document', leftPaneWidth: 388,
      origin: { route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' } } as const;
    const f = startupFixture(undefined, registry); f.realReveal(); f.changeState(true, true);
    Object.assign(f.document.session.getSummary(), { indexedRecords: '1', indexingComplete: true });
    const ticket = registry.set(f.snapshot.uri, kind === 'session-reveal' ? { ...intent, presentation: resource }
      : { kind: 'presentation-only', presentation: resource });
    try {
      f.provider.resolveCustomEditor(f.document as never, f.panel as never);
      const bootstrap = seed(f)!;
      ready(f, 'active-resource-ready'); await drain();
      expect(f.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS' }));
      f.changeState(false, true);
      f.receive({ protocolVersion: PROTOCOL_VERSION, direction: 'webview-to-host', delivery: 'request', type: 'STUDIO_PRESENTATION_ACK',
        documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, requestId: 'inactive-ack', payload: { intentId: bootstrap.intentId } });
      await drain();
      expect(f.postMessage.mock.calls.some(([message]) => message.type === 'REVEAL')).toBe(false);
      await expect(ticket.result).resolves.toMatchObject({ kind, outcome: 'unauthorized' });
    } finally { f.dispose(); registry.clearAll(); }
  });

  it('rechecks the active resource target before accepting the following rendered-row ACK', async () => {
    const registry = new RevealIntentRegistry();
    const resource = { section: 'document', leftPaneWidth: 388,
      origin: { route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' } } as const;
    const f = startupFixture(undefined, registry); f.realReveal(); f.changeState(true, true);
    Object.assign(f.document.session.getSummary(), { indexedRecords: '1', indexingComplete: true });
    const ticket = registry.set(f.snapshot.uri, { ...intent, presentation: resource });
    try {
      f.provider.resolveCustomEditor(f.document as never, f.panel as never);
      const bootstrap = seed(f)!;
      ready(f, 'resource-row-ready'); await drain();
      f.receive({ protocolVersion: PROTOCOL_VERSION, direction: 'webview-to-host', delivery: 'request', type: 'STUDIO_PRESENTATION_ACK',
        documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, requestId: 'resource-adopted', payload: { intentId: bootstrap.intentId } });
      await drain();
      const reveal = f.postMessage.mock.calls.find(([message]) => message.type === 'REVEAL')?.[0];
      if (reveal?.type !== 'REVEAL') throw new Error('Expected the real session-row reveal after locator adoption.');
      f.changeState(false, true);
      f.receive({ protocolVersion: PROTOCOL_VERSION, direction: 'webview-to-host', delivery: 'reply', type: 'REVEAL_ACK',
        documentId: reveal.documentId, generation: reveal.generation, epoch: reveal.epoch, requestId: reveal.requestId,
        payload: { anchorOrdinal: reveal.payload.anchorOrdinal, renderedOrdinal: reveal.payload.anchorOrdinal, outcome: 'shown' } });
      await expect(ticket.result).resolves.toMatchObject({ kind: 'session-reveal', outcome: 'unauthorized' });
    } finally { f.dispose(); registry.clearAll(); }
  });

  it('hydrates a newly created target once from its exact queued ticket', async () => {
    const registry = new RevealIntentRegistry();
    const ticket = registry.set('file:///fixture.jsonl', intent);
    const f = startupFixture(undefined, registry); f.realReveal(); f.changeState(true, true);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    expect(ticket.taken).toBe(true); expect(f.postMessage).not.toHaveBeenCalled();
    const bootstrap = seed(f);
    expect(bootstrap).toMatchObject({ documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, presentation });
    ready(f, 'new-ready'); await drain(); ready(f, 'retry-ready'); await drain();
    expect(f.postMessage.mock.calls.filter(([message]) => message.type === 'OPEN_EMBEDDED_SESSIONS')).toHaveLength(1);
    expect(f.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS',
      payload: { version: 1, presentation, intentId: bootstrap?.intentId } }));
    f.dispose(); registry.clearAll();
  });
  it('retires an old READY completion after hide instead of marking a recreated view ready', async () => {
    const registry = new RevealIntentRegistry();
    const f = startupFixture(undefined, registry); f.realReveal(); f.changeState(true, true);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    let accept!: (value: boolean) => void;
    f.postMessage.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    ready(f, 'old-ready'); f.changeState(false, false);
    registry.set(f.snapshot.uri, intent); f.changeState(true, true);
    accept(true); await drain();
    expect(f.postMessage.mock.calls.filter(([message]) => message.type === 'OPEN_EMBEDDED_SESSIONS')).toEqual([]);
    ready(f, 'fresh-ready'); await drain();
    expect(f.postMessage.mock.calls.filter(([message]) => message.type === 'OPEN_EMBEDDED_SESSIONS')).toHaveLength(1);
    f.dispose(); registry.clearAll();
  });
  it('holds an existing hidden target until its fresh READY, then delivers only that panel', async () => {
    const registry = new RevealIntentRegistry();
    const f = startupFixture(undefined, registry); f.realReveal();
    const other = startupFixture();
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    f.provider.resolveCustomEditor(other.document as never, other.panel as never);
    f.changeState(true, true); ready(f, 'first-ready'); await drain();
    f.changeState(false, false); f.postMessage.mockClear(); other.postMessage.mockClear();
    const ticket = registry.set(f.snapshot.uri, intent);
    expect(ticket.taken).toBe(true);
    const bootstrap = seed(f);
    expect(bootstrap).toMatchObject({ documentId: f.snapshot.documentId, generation: f.snapshot.generation, epoch: f.snapshot.epoch, presentation });
    expect(f.htmlWrites).toHaveLength(2);
    expect(other.htmlWrites).toHaveLength(1);
    await drain(); expect(f.postMessage).not.toHaveBeenCalled();
    f.changeState(true, true); await drain(); expect(f.postMessage).not.toHaveBeenCalled();
    ready(f, 'fresh-ready'); await drain();
    expect(f.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS',
      payload: { version: 1, presentation, intentId: bootstrap?.intentId } }));
    expect(other.postMessage).not.toHaveBeenCalled();
    f.dispose(); other.dispose(); registry.clearAll();
  });
  it.each([true, false])('applies a visible target intent (initially active=%s) with no HTML replacement', async initiallyActive => {
    const registry = new RevealIntentRegistry();
    const f = startupFixture(undefined, registry); f.realReveal(); f.changeState(initiallyActive, true);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    expect(seed(f)).toBeUndefined();
    ready(f, 'first-ready'); await drain();
    f.postMessage.mockClear();
    registry.set(f.snapshot.uri, intent);
    if (!initiallyActive) {
      expect(f.postMessage).not.toHaveBeenCalled();
      f.changeState(true, true);
    }
    await drain();
    expect(f.htmlWrites).toHaveLength(1);
    expect(f.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS' }));
    f.dispose(); registry.clearAll();
  });
  it('releases a consumed seed while hidden so a later ordinary reveal cannot replay it', async () => {
    const registry = new RevealIntentRegistry();
    const f = startupFixture(undefined, registry); f.realReveal();
    registry.set(f.snapshot.uri, intent);
    f.changeState(true, true);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    expect(seed(f)?.presentation).toEqual(presentation);
    ready(f, 'navigation-ready'); await drain();
    f.changeState(false, false);
    expect(seed(f)).toBeUndefined();
    f.changeState(true, true);
    f.postMessage.mockClear();
    ready(f, 'ordinary-ready'); await drain();
    expect(f.postMessage.mock.calls.filter(([message]) => message.type === 'OPEN_EMBEDDED_SESSIONS')).toEqual([]);
    f.dispose(); registry.clearAll();
  });
  it('settles no-view when navigation presentation is rejected instead of silently revealing without its shell', async () => {
    const registry = new RevealIntentRegistry();
    const f = startupFixture(undefined, registry); f.realReveal(); f.changeState(true, true);
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    ready(f, 'ready'); await drain();
    f.postMessage.mockClear();
    f.postMessage.mockImplementation(async message => message.type !== 'OPEN_EMBEDDED_SESSIONS');
    const ticket = registry.set(f.snapshot.uri, intent);
    await drain();
    await expect(ticket.result).resolves.toMatchObject({ outcome: 'no-view' });
    expect(f.postMessage.mock.calls.map(([message]) => message.type)).toEqual(['OPEN_EMBEDDED_SESSIONS']);
    ready(f, 'late-ready'); await drain();
    expect(f.postMessage.mock.calls.filter(([message]) => message.type === 'OPEN_EMBEDDED_SESSIONS')).toHaveLength(1);
    f.dispose(); registry.clearAll();
  });
  it.each(['expired', 'superseded', 'revoked', 'failed-open', 'closed'] as const)('does not restore a %s hidden-target presentation after late READY', async kind => {
    vi.useFakeTimers();
    const registry = new RevealIntentRegistry({ ttlMs: 100 });
    const f = startupFixture(undefined, registry); f.realReveal();
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    let authorized = true;
    const first = registry.set(f.snapshot.uri, intent, () => authorized);
    expect(seed(f)?.presentation).toEqual(presentation);
    if (kind === 'expired') await vi.advanceTimersByTimeAsync(100);
    if (kind === 'revoked') { authorized = false; registry.retireUnauthorized('cancelled'); }
    if (kind === 'failed-open') first.clear();
    if (kind === 'closed') f.dispose();
    if (kind === 'superseded') registry.set(f.snapshot.uri, { ...intent, presentation: { ...presentation, leftPaneWidth: 410 } });
    if (kind !== 'closed') expect(seed(f)?.presentation.leftPaneWidth).toBe(kind === 'superseded' ? 410 : undefined);
    f.changeState(true, true); ready(f, 'late-ready'); await drain();
    const opens = f.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === 'OPEN_EMBEDDED_SESSIONS');
    expect(opens).toEqual(kind === 'superseded' ? [expect.objectContaining({ payload: expect.objectContaining({
      version: 1, presentation: { ...presentation, leftPaneWidth: 410 }, intentId: seed(f)?.intentId }) })] : []);
    if (kind === 'expired') await expect(first.result).resolves.toMatchObject({ outcome: 'timeout' });
    if (kind === 'superseded') await expect(first.result).resolves.toMatchObject({ outcome: 'superseded' });
    f.dispose(); registry.clearAll();
  });
});

function cancellationFixture(initiallyCancelled = false) {
  const listeners = new Set<() => void>();
  const token = {
    isCancellationRequested: initiallyCancelled,
    onCancellationRequested: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
  };
  return { token, listeners, cancel: () => {
    token.isCancellationRequested = true;
    for (const listener of [...listeners]) listener();
  } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

it('delivers document MCP invalidation through the strict Webview client', async () => {
  const fixture = startupFixture();
  const client = new VsCodeMessageClient({ postMessage() {} }, fixture.snapshot);
  const received: unknown[] = [];
  const document = Object.assign(Object.create(JsonlViewDocument.prototype), {
    session: fixture.document.session, panels: new Set(), readerChannels: new Set(), disposed: false,
  }) as JsonlViewDocument;
  const panel = { webview: { postMessage: async (message: unknown) => { received.push(client.accept(message)); return true; } } };
  const registration = document.addPanel(panel as never);
  try {
    expect(await document.publishStudioMcpChanged({ version: 1, revision: 4 })).toBe(true);
    expect(received).toMatchObject([
      { type: 'STUDIO_MCP_CHANGED', direction: 'host-to-webview', delivery: 'broadcast', epoch: 2, payload: { version: 1, revision: 4 } },
    ]);
  } finally { registration.dispose(); }
});

describe('panel-local GET_ROWS output correlation', () => {
  it('publishes fixed MCP invalidations through current document owners and tolerates closed delivery', async () => {
    const fixture = startupFixture();
    fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
    const change = { version: 1, revision: 10 } as const;
    fixture.document.publishStudioMcpChanged.mockRejectedValueOnce(new Error('synthetic delivery rejection'));
    fixture.provider.publishStudioMcpChanged(change);
    await Promise.resolve();
    expect(fixture.document.publishStudioMcpChanged).toHaveBeenCalledWith(change);
    const broadcast = vi.fn(async () => true);
    const current = { documentId: 'current-doc', generation: 'current-generation', epoch: 4 };
    await JsonlViewDocument.prototype.publishStudioMcpChanged.call({ session: { getSummary: () => ({ snapshot: current }) }, broadcast } as never, change);
    expect(broadcast).toHaveBeenCalledWith(current, 'STUDIO_MCP_CHANGED', change);
    fixture.dispose(); fixture.provider.publishStudioMcpChanged({ version: 1, revision: 11 });
    expect(fixture.document.publishStudioMcpChanged).toHaveBeenCalledOnce();
  });
  it('routes MCP Operations only into the active SPA document without a native Navigator dependency', async () => {
    const fixture = startupFixture();
    fixture.changeState(true, true);
    fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
    expect(await fixture.provider.openStudioDrawer('mcp')).toBe('no-active-editor');
    activeTabState.tab = { input: new vscode.TabInputCustom({ toString: () => 'file:///other.jsonl' } as vscode.Uri, 'jsonlView.editor') };
    expect(await fixture.provider.openStudioDrawer('mcp')).toBe('no-active-editor');
    activeTabState.tab = { input: new vscode.TabInputCustom(fixture.document.uri as vscode.Uri, 'jsonlView.editor') };
    expect(await fixture.provider.openStudioDrawer('mcp')).toBe('opened');
    const client = new VsCodeMessageClient({ postMessage() {} }, fixture.snapshot);
    expect(client.accept(fixture.postMessage.mock.lastCall?.[0])).toMatchObject({
      type: 'OPEN_STUDIO_MCP', delivery: 'broadcast', payload: { version: 1 },
    });
    fixture.postMessage.mockResolvedValueOnce(false);
    expect(await fixture.provider.openStudioDrawer('mcp')).toBe('delivery-failed');
    fixture.dispose(); expect(await fixture.provider.openStudioDrawer('mcp')).toBe('no-active-editor');
  });
  it('routes the direct Agent Sessions entry only to the active JsonlView editor', async () => {
    const fixture = startupFixture();
    fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
    const route = (fixture.provider as unknown as { openEmbeddedSessionsFromNavigator: () => Promise<string> })
      .openEmbeddedSessionsFromNavigator;

    fixture.changeState(true, true);
    expect(await route.call(fixture.provider)).toBe('no-active-editor');
    activeTabState.tab = { input: new vscode.TabInputCustom({ toString: () => 'file:///other.jsonl' } as vscode.Uri, 'jsonlView.editor') };
    expect(await route.call(fixture.provider)).toBe('no-active-editor');
    activeTabState.tab = { input: new vscode.TabInputCustom(fixture.document.uri as vscode.Uri, 'textEditor') };
    expect(await route.call(fixture.provider)).toBe('no-active-editor');
    activeTabState.tab = { input: new vscode.TabInputCustom(fixture.document.uri as vscode.Uri, 'jsonlView.editor') };
    expect(await route.call(fixture.provider)).toBe('opened');
    expect(fixture.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'OPEN_EMBEDDED_SESSIONS', delivery: 'broadcast' }));
    fixture.postMessage.mockResolvedValueOnce(false);
    expect(await route.call(fixture.provider)).toBe('delivery-failed');
    fixture.dispose();
    expect(await route.call(fixture.provider)).toBe('no-active-editor');
  });

  it('separates two panels of one document without retaining raw request identities', async () => {
    const first = startupFixture();
    const second = startupFixture();
    Object.assign(first.document.session, { getRows: async () => ({ rows: [], columns: [],
      anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '0', totalRecords: '0' }) });
    try {
      first.provider.resolveCustomEditor(first.document as never, first.panel as never);
      first.provider.resolveCustomEditor(first.document as never, second.panel as never);
      const request = { protocolVersion: PROTOCOL_VERSION, documentId: first.snapshot.documentId,
        generation: first.snapshot.generation, epoch: first.snapshot.epoch, requestId: 'private-same-request',
        type: 'GET_ROWS', payload: { limit: 10 } };
      first.receive(request);
      second.receive(request);
      await vi.waitFor(() => expect(first.output.filter((line) => line.includes('[jsonlview.query.'))).toHaveLength(4));
      const queryLines = first.output.filter((line) => line.includes('[jsonlview.query.'));
      for (const startup of [1, 2]) {
        const panelLines = queryLines.filter((line) => line.endsWith('trace=1 startup=' + startup));
        expect(panelLines).toHaveLength(2);
        expect(panelLines.every((line) => line.includes('request_seq=1 '))).toBe(true);
        expect(panelLines[1]).toContain('[jsonlview.query.settled]');
      }
      expect(queryLines.join(' ')).not.toMatch(/private|test-document|test-generation|epoch=/u);
    } finally {
      first.dispose(); second.dispose();
    }
  });

  it('adds only host-generated counters to the two bounded event lines', async () => {
    const f = startupFixture();
    Object.assign(f.document.session, { getRows: async () => ({ rows: [], columns: [],
      anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '0', totalRecords: '0' }) });
    f.provider.resolveCustomEditor(f.document as never, f.panel as never);
    f.receive({ protocolVersion: PROTOCOL_VERSION, documentId: f.snapshot.documentId,
      generation: f.snapshot.generation, epoch: f.snapshot.epoch, requestId: 'private-request',
      type: 'GET_ROWS', payload: { limit: 10 } });
    await vi.waitFor(() => expect(f.output.filter((line) => line.includes('[jsonlview.query.'))).toHaveLength(2));
    const queryLines = f.output.filter((line) => line.includes('[jsonlview.query.'));
    expect(queryLines[0]).toMatch(/\[jsonlview.query.started\] stage=get_rows request_seq=1 trace=1 startup=1$/u);
    expect(queryLines[1]).toMatch(/\[jsonlview.query.settled\] stage=get_rows request_seq=1 outcome=completed delivery=accepted abort_observed=false duration_ms=\d+ rows=0 trace=1 startup=1$/u);
    expect(queryLines.join(' ')).not.toMatch(/private|test-document|test-generation|fixture.jsonl|epoch=/u);
    f.dispose();
  });
});

describe('document creation watchdog', () => {
  it.each([
    { trusted: true, remote: undefined, scheme: 'file', cache: true },
    { trusted: false, remote: undefined, scheme: 'file', cache: false },
    { trusted: true, remote: 'ssh-remote', scheme: 'file', cache: false },
    { trusted: true, remote: undefined, scheme: 'untitled', cache: false },
  ])('passes a cache only for trusted local files: $trusted/$remote/$scheme', async ({ trusted, remote, scheme, cache }) => {
    cacheHostState.trusted = trusted;
    cacheHostState.remote = remote;
    const fixture = startupFixture(undefined, undefined, { load: () => [], save: () => undefined });
    const cancellation = cancellationFixture();
    const create = vi.spyOn(JsonlViewDocument, 'create').mockResolvedValue(fixture.document as never);
    const target = { ...fixture.document.uri, scheme };
    await fixture.provider.openCustomDocument(target as never, {} as never, cancellation.token as never);
    expect(create.mock.calls[0]?.[4]).toEqual(cache
      ? { load: expect.any(Function), save: expect.any(Function) } : undefined);
  });

  it.each(['complete', 'failed'] as const)('observes a hung create once and preserves its late %s result', async (outcome) => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    const cancellation = cancellationFixture();
    const creation = deferred<JsonlViewDocument>();
    const create = vi.spyOn(JsonlViewDocument, 'create').mockReturnValue(creation.promise);
    const opening = fixture.provider.openCustomDocument(fixture.document.uri as never, {} as never, cancellation.token as never);
    const result = opening.then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fixture.output.some((line) => line.includes('stage=stalled'))).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.output.filter((line) => line.includes('stage=stalled phase=create lastStage=create-begin'))).toHaveLength(1);
    expect(fixture.output.find((line) => line.includes('stage=stalled'))).toContain('elapsedMs=10000');
    expect(fixture.output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fixture.output.filter((line) => line.includes('stage=stalled'))).toHaveLength(1);
    expect(create).toHaveBeenCalledOnce();
    const error = new Error('private source path must not be logged');
    if (outcome === 'complete') creation.resolve(fixture.document as never);
    else creation.reject(error);
    expect(await result).toEqual(outcome === 'complete' ? { value: fixture.document } : { error });
    expect(fixture.output.some((line) => line.includes('stage=' + outcome) && line.includes('afterStall=true'))).toBe(true);
    expect(fixture.output.join(' ')).not.toContain(error.message);
    expect(fixture.output.join(' ')).not.toContain('/fixture.jsonl');
    expect(cancellation.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    if (outcome === 'complete') {
      fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
      expect(fixture.output.some((line) => line.includes('[resolve-editor] trace=1 startup=1 stage=begin'))).toBe(true);
      fixture.dispose();
    }
  });

  it.each(['complete', 'failed'] as const)('cleans up a prompt creation %s', async (outcome) => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    const cancellation = cancellationFixture();
    const error = new Error('original failure');
    const create = vi.spyOn(JsonlViewDocument, 'create');
    if (outcome === 'complete') create.mockResolvedValue(fixture.document as never);
    else create.mockRejectedValue(error);
    const opening = fixture.provider.openCustomDocument(fixture.document.uri as never, {} as never, cancellation.token as never);
    if (outcome === 'complete') expect(await opening).toBe(fixture.document);
    else await expect(opening).rejects.toBe(error);
    expect(cancellation.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    cancellation.cancel();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fixture.output.some((line) => line.includes('stage=stalled') || line.includes('stage=cancelled'))).toBe(false);
  });

  it.each(['before-open', 'pending', 'after-stall'] as const)('retires observation when cancellation occurs %s', async (when) => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    const cancellation = cancellationFixture(when === 'before-open');
    const creation = deferred<JsonlViewDocument>();
    vi.spyOn(JsonlViewDocument, 'create').mockReturnValue(creation.promise);
    const opening = fixture.provider.openCustomDocument(fixture.document.uri as never, {} as never, cancellation.token as never);
    if (when === 'after-stall') await vi.advanceTimersByTimeAsync(10_000);
    cancellation.cancel();
    cancellation.cancel();
    expect(cancellation.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fixture.output.filter((line) => line.includes('stage=cancelled phase=create'))).toHaveLength(1);
    expect(fixture.output.filter((line) => line.includes('stage=stalled'))).toHaveLength(when === 'after-stall' ? 1 : 0);
    creation.resolve(fixture.document as never);
    expect(await opening).toBe(fixture.document);
    expect(fixture.output.some((line) => line.includes('stage=complete') && line.includes('cancelled=true'))).toBe(true);
    expect(fixture.output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
  });

  it('keeps concurrent opening observations independent', async () => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    const firstCancellation = cancellationFixture();
    const secondCancellation = cancellationFixture();
    const first = deferred<JsonlViewDocument>();
    const second = deferred<JsonlViewDocument>();
    vi.spyOn(JsonlViewDocument, 'create').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const firstOpening = fixture.provider.openCustomDocument(fixture.document.uri as never, {} as never, firstCancellation.token as never);
    const secondOpening = fixture.provider.openCustomDocument(fixture.document.uri as never, {} as never, secondCancellation.token as never);
    firstCancellation.cancel();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fixture.output.some((line) => line.includes('trace=1 stage=stalled'))).toBe(false);
    expect(fixture.output.filter((line) => line.includes('trace=2 stage=stalled'))).toHaveLength(1);
    first.resolve(fixture.document as never);
    second.resolve({ ...fixture.document } as never);
    await Promise.all([firstOpening, secondOpening]);
    expect(firstCancellation.listeners.size + secondCancellation.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves the original rejection after cancellation of a stalled creation', async () => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    const cancellation = cancellationFixture();
    const creation = deferred<JsonlViewDocument>();
    vi.spyOn(JsonlViewDocument, 'create').mockReturnValue(creation.promise);
    const opening = fixture.provider.openCustomDocument(fixture.document.uri as never, {} as never, cancellation.token as never);
    const rejection = expect(opening).rejects;
    await vi.advanceTimersByTimeAsync(10_000);
    cancellation.cancel();
    const error = new Error('original cancellation failure');
    creation.reject(error);
    await rejection.toBe(error);
    expect(fixture.output.some((line) => line.includes('stage=failed reason=Error cancelled=true') && line.includes('afterStall=true'))).toBe(true);
    expect(cancellation.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('editor startup', () => {
  it('opens Sessions without forwarding the current document as an authorization target', async () => {
    const openSessionNavigator = vi.fn(async () => ({
      version: 1,
      status: 'opened',
      enabled: 'enabled',
      authorization: 'granted',
      authorizationReadback: 'confirmed',
      action: 'focus-sessions',
      targetDocumentId: 'test-document',
      sourceId: 'codex-source',
    }));
    const fixture = startupFixture(openSessionNavigator);

    fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
    fixture.receive({ protocolVersion: PROTOCOL_VERSION, type: 'READY', documentId: fixture.snapshot.documentId,
      generation: fixture.snapshot.generation, epoch: fixture.snapshot.epoch, requestId: 'ready-1', payload: {} });
    fixture.receive({ protocolVersion: PROTOCOL_VERSION, type: 'OPEN_SESSION_NAVIGATOR', documentId: fixture.snapshot.documentId,
      generation: fixture.snapshot.generation, epoch: fixture.snapshot.epoch, requestId: 'navigator-1', payload: {} });

    await vi.waitFor(() => expect(openSessionNavigator).toHaveBeenCalledOnce());
    expect(openSessionNavigator).toHaveBeenCalledWith();
    expect(fixture.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'NAVIGATOR_STATUS' }));
    fixture.dispose();
  });

  it('recovers a dropped READY and rejected OPENED through the bounded handshake', async () => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    let opened = false;
    fixture.postMessage.mockResolvedValueOnce(false).mockImplementation(async () => { opened = true; return true; });
    fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
    let attempts = 0;
    const timeout = vi.fn();
    const stop = startStartupHandshake(() => {
      attempts += 1;
      if (attempts === 1) return;
      fixture.receive({ protocolVersion: PROTOCOL_VERSION, type: 'READY', documentId: fixture.snapshot.documentId,
        generation: fixture.snapshot.generation, epoch: fixture.snapshot.epoch, requestId: 'ready-' + attempts, payload: {} });
    }, () => opened, timeout);
    expect(fixture.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(fixture.output.some((line) => line.includes('type=OPENED delivered=false'))).toBe(true);
    expect(fixture.document.flushPendingReveal).not.toHaveBeenCalled();
    expect(fixture.output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(fixture.postMessage.mock.calls.map(([message]) => message.type))
      .toEqual(['OPENED', 'OPENED', 'WATERFALL_PREFERENCE', 'NAVIGATOR_VISIBILITY']);
    expect(fixture.document.flushPendingReveal).toHaveBeenCalledOnce();
    expect(fixture.output.some((line) => line.includes('type=OPENED delivered=true'))).toBe(true);
    // Host acceptance remains separate from a Webview commit receipt.
    expect(fixture.output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
    fixture.receive({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed', startupId: '1',
      documentId: fixture.snapshot.documentId, generation: fixture.snapshot.generation, epoch: fixture.snapshot.epoch, rows: 0 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(attempts).toBe(3);
    expect(timeout).not.toHaveBeenCalled();
    expect(fixture.output.filter((line) => line.includes('[startup-outcome]'))).toHaveLength(1);
    expect(fixture.output.some((line) => line.includes('status=page-committed'))).toBe(true);
    stop();
    fixture.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores every retired receipt identity before accepting a late current page', async () => {
    vi.useFakeTimers();
    const fixture = startupFixture();
    fixture.provider.resolveCustomEditor(fixture.document as never, fixture.panel as never);
    const current = { ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed', startupId: '1',
      documentId: fixture.snapshot.documentId, generation: fixture.snapshot.generation, epoch: fixture.snapshot.epoch, rows: 0 };
    const stale = [
      { documentId: 'retired-document' },
      { generation: 'retired-generation' },
      { epoch: fixture.snapshot.epoch - 1 },
      { startupId: 'retired-startup' },
      { startupStageProtocolVersion: 0 },
      { executionIdentity: { ...EXECUTION_IDENTITY, manifestSha256: 'f'.repeat(64) } },
      { runtimeIdentity: { ...UNKNOWN_RUNTIME_IDENTITY, extensionMode: 'development' } },
    ];
    for (const identity of stale) fixture.receive({ ...current, ...identity });
    fixture.receive(Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'startupStageProtocolVersion')));
    expect(fixture.output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    for (const identity of stale) fixture.receive({ ...current, ...identity });
    expect(fixture.output.some((line) => line.includes('[startup-recovered]'))).toBe(false);
    fixture.receive(current);
    expect(fixture.output.filter((line) => line.includes('[startup-outcome]'))).toHaveLength(1);
    expect(fixture.output.filter((line) => line.includes('[startup-recovered] trace=1 after=stalled rows=0'))).toHaveLength(1);
    fixture.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('records a terminal stalled outcome and a valid late page receipt', async () => {
    vi.useFakeTimers();
    try {
      const output: string[] = [];
      const snapshot = {
        documentId: 'test-document', generation: 'test-generation', epoch: 2,
        uri: 'file:///fixture.jsonl', scheme: 'file', sizeBytes: '0', mtimeMs: 0,
        prefixFingerprint: 'empty', observedAt: '2026-01-01T00:00:00Z',
      };
      const summary = {
        snapshot, profileId: 'generic', profileSuggestions: [], indexedBytes: '0',
        indexedRecords: '0', indexingComplete: true, validRecords: '0', problemRecords: '0',
      };
      let receive: ((value: unknown) => void) | undefined;
      let disposePanel: (() => void) | undefined;
      const document = {
        uri: { path: '/fixture.jsonl', toString: () => snapshot.uri },
        session: { getSummary: () => summary, onProgress: () => () => undefined },
        addPanel: () => ({ dispose() {} }),
        get hasPanels() { return false; },
        initialSessionNavigation: () => undefined,
        onPendingReveal: () => ({ dispose() {} }),
      };
      const webview = {
        ...webviewResources,
        options: {},
        onDidReceiveMessage: (listener: (value: unknown) => void) => {
          receive = listener;
          return { dispose() { receive = undefined; } };
        },
        postMessage: async () => true,
        set html(_value: string) {},
      };
      const panel = {
        webview,
        onDidChangeViewState: () => ({ dispose() {} }),
        onDidDispose: (listener: () => void) => { disposePanel = listener; return { dispose() {} }; },
      };
      const provider = new JsonlViewProvider(
        { extensionUri, globalState: { get: () => 'asc' }, subscriptions: [] } as never,
        { take: () => undefined } as never,
        async () => undefined,
        { appendLine: (line: string) => { output.push(line); } },
      );

      provider.resolveCustomEditor(document as never, panel as never);
      expect(output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(output.some((line) => line.includes('[startup-outcome] trace=1 status=stalled lastStage=html-assigned'))).toBe(true);

      receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed',
        startupId: '1', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 1, rows: 0 });
      receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed',
        startupId: 'old', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 2, rows: 0 });
      expect(output.some((line) => line.includes('[startup-recovered]'))).toBe(false);
      receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed',
        startupId: '1', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 2, rows: 0 });
      expect(output.some((line) => line.includes('[startup-recovered] trace=1 after=stalled rows=0'))).toBe(true);
      disposePanel?.();
      expect(output.some((line) => line.includes('[startup-outcome] trace=1 status=disposed'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['normal', 'recovery'] as const)('receives READY during HTML assignment and records %s startup', async (scenario) => {
    const events: string[] = [];
    const messages: Array<{ type: string }> = [];
    const output: string[] = [];
    const snapshot = {
      documentId: 'test-document',
      generation: 'test-generation',
      epoch: 2,
      uri: 'file:///fixture.jsonl',
      scheme: 'file',
      sizeBytes: '0',
      mtimeMs: 0,
      prefixFingerprint: 'empty',
      observedAt: '2026-01-01T00:00:00Z',
    };
    const summary = {
      snapshot,
      profileId: 'generic',
      profileSuggestions: [],
      indexedBytes: '0',
      indexedRecords: '0',
      indexingComplete: true,
      validRecords: '0',
      problemRecords: '0',
    };
    let receive: ((value: unknown) => void) | undefined;
    let disposePanel: (() => void) | undefined;
    let panels = 0;
    const document = {
      uri: { path: '/fixture.jsonl', toString: () => snapshot.uri },
      session: { getSummary: () => summary, onProgress: () => () => undefined },
      addPanel: () => { panels += 1; return { dispose: () => { panels -= 1; } }; },
      get hasPanels() { return panels > 0; },
      flushPendingReveal: vi.fn(),
      initialSessionNavigation: () => undefined,
      onPendingReveal: () => ({ dispose() {} }),
    };
    const webview = {
      ...webviewResources,
      options: {},
      onDidReceiveMessage: (listener: (value: unknown) => void) => {
        events.push('receiver-installed');
        receive = listener;
        return { dispose() { receive = undefined; } };
      },
      postMessage: async (message: { type: string }) => { messages.push(message); return true; },
      set html(_value: string) {
        events.push('html-assigned');
        receive?.({
          protocolVersion: PROTOCOL_VERSION,
          type: 'READY',
          documentId: snapshot.documentId,
          generation: snapshot.generation,
          requestId: 'ready-1',
          payload: {},
        });
      },
    };
    const panel = {
      webview,
      onDidChangeViewState: () => ({ dispose() {} }),
      onDidDispose: (listener: () => void) => { disposePanel = listener; return { dispose() {} }; },
    };
    const context = { extensionUri, globalState: { get: () => 'asc' }, subscriptions: [] };
    const provider = new JsonlViewProvider(
      context as never,
      { take: () => undefined } as never,
      async () => undefined,
      { appendLine: (line: string) => { output.push(line); } },
    );

    provider.resolveCustomEditor(document as never, panel as never);
    await vi.waitFor(() => expect(messages.some((message) => message.type === 'OPENED')).toBe(true));
    await vi.waitFor(() => expect(output.some((line) => line.includes('type=OPENED delivered=true'))).toBe(true));

    expect(events).toEqual(['receiver-installed', 'html-assigned']);
    expect(output.some((line) => line.includes('[webview-ready] trace=1 received=true'))).toBe(true);
    expect(output.some((line) => line.includes('[webview-delivery] trace=1 type=OPENED delivered=true'))).toBe(true);
    receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed',
      startupId: '1', documentId: snapshot.documentId, generation: 'stale-generation', epoch: 2, rows: 10 });
    receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed',
      startupId: '1', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 1, rows: 10 });
    expect(output.some((line) => line.includes('[startup-outcome]'))).toBe(false);
    receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'opened-accepted',
      startupId: '1', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 2 });
    if (scenario === 'recovery') {
      receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'startup-error',
        startupId: '1', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 2 });
      expect(output.some((line) => line.includes('[startup-outcome] trace=1 status=startup-error'))).toBe(true);
    }
    receive?.({ ...executionReceipt, type: 'JSONLVIEW_STARTUP_STAGE', stage: 'page-committed',
      startupId: '1', documentId: snapshot.documentId, generation: snapshot.generation, epoch: 2, rows: 0 });
    expect(output.some((line) => line.includes('[webview-receipt] trace=1 stage=opened-accepted'))).toBe(true);
    if (scenario === 'recovery') {
      expect(output.some((line) => line.includes('[startup-recovered] trace=1 after=startup-error rows=0'))).toBe(true);
    } else {
      expect(output.some((line) => line.includes('[startup-outcome] trace=1 status=page-committed'))).toBe(true);
    }
    disposePanel?.();
    expect(output.some((line) => line.includes('[startup-outcome] trace=1 status=disposed'))).toBe(false);
    expect(receive).toBeUndefined();
    expect(panels).toBe(0);
  });
});
