import { mkdir, mkdtemp, open, readFile, readdir, rm, stat, symlink, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type * as vscode from 'vscode';
import type { AuthorizedSourceSetting, SessionNavigatorBudget, SessionNavigatorScanResult } from '../../src/experimental/session-navigator/types';
import { createNativeSessionNavigatorProvider } from '../../src/experimental/session-navigator/native-provider';
import { EXCLUDED_SOURCES_KEY, SOURCES_SETTING, SourceAuthorizationTransactions } from '../../src/experimental/session-navigator/source-authorization-transactions';
import { sourceIdFor } from '../../src/experimental/session-navigator/source-config';
import { CollectionsError } from '../../src/application';
import { STUDIO_SESSION_PROVIDERS, isStudioSessionsReply, isStudioSessionsRequest, type StudioCollectionIdentity, type StudioSessionsReply, type StudioSessionsRequest, type StudioSessionScope } from '../../src/shared/contracts/studio-sessions';
import { createSessionsBrowseFlow, createSessionsBrowseRequest, SessionsBrowseCoordinator, type SessionsBrowseCurrent } from '../../src/webview/features/app-shell/session-browse-coordinator';
import { StudioSessionsTree } from '../../src/webview/features/app-shell/StudioSessionsTree';

const host = vi.hoisted(() => {
  return {
  config: new Map<string, unknown>(), workspaceConfig: new Map<string, unknown>(), state: new Map<string, unknown>(),
  configurationWrites: [] as Array<{ key: string; value: unknown; target: number }>,
  commands: new Map<string, (...args: any[]) => unknown>(),
  trees: new Map<string, unknown>(), input: vi.fn(), nativePicker: vi.fn(), previewUri: vi.fn(), previewText: vi.fn(),
  webviews: new Map<string, vscode.WebviewViewProvider>(),
  panels: [] as Array<any>, createPanel: vi.fn(),
  roots: [] as AuthorizedSourceSetting[], discover: vi.fn(), scan: vi.fn(), scanPage: vi.fn(), picker: vi.fn(), dialog: vi.fn(),
  configuration: undefined as undefined | ((event: { affectsConfiguration: (key: string) => boolean }) => void),
  windowState: { focused: true },
  focus: undefined as undefined | ((event: { focused: boolean }) => void),
  progress: vi.fn(), intake: vi.fn(), probe: vi.fn(), execute: vi.fn(), clipboard: vi.fn(), persist: vi.fn(), info: vi.fn(), warning: vi.fn(), validateSource: vi.fn(), previewCollectionFailure: vi.fn(), updates: vi.fn(), overridden: false,
  };
});

vi.mock('vscode', () => ({
  EventEmitter: class {
    readonly listeners = new Set<(value: unknown) => void>();
    event = (listener: (value: unknown) => void) => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; };
    fire(value: unknown) { for (const listener of this.listeners) listener(value); }
    dispose() { this.listeners.clear(); }
  },
  ThemeIcon: class { constructor(public id: string) {} },
  Uri: {
    joinPath: (base: { fsPath: string }, ...parts: string[]) => ({ fsPath: join(base.fsPath, ...parts) }),
    file: (path: string) => ({ scheme: 'file', authority: '', query: '', fragment: '', fsPath: path, path, with: (parts: { path: string }) => ({ scheme: 'file', fsPath: parts.path, path: parts.path }), toString: () => pathToFileURL(path).toString() }),
    parse: (value: string) => ({ scheme: new URL(value).protocol.replace(':', ''), fsPath: fileURLToPath(value), toString: () => value }),
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  ProgressLocation: { Window: 10 },
  ViewColumn: { Active: -1 },
  window: { state: host.windowState, onDidChangeWindowState: (listener: typeof host.focus) => { host.focus = listener; return { dispose() {} }; }, createTreeView: (id: string, options: unknown) => { host.trees.set(id, options); throw new Error('SPA lifecycle must not create a native TreeView'); }, createWebviewPanel: (...args: unknown[]) => host.createPanel(...args), createQuickPick: host.nativePicker, showInputBox: host.input, registerWebviewViewProvider: (id: string, provider: vscode.WebviewViewProvider) => { host.webviews.set(id, provider); return { dispose() {} }; }, withProgress: host.progress, showQuickPick: host.picker, showOpenDialog: host.dialog, showSaveDialog: host.dialog, showInformationMessage: host.info, showWarningMessage: host.warning, showErrorMessage: vi.fn() },
  workspace: {
    fs: { createDirectory: async ({ fsPath }: { fsPath: string }) => { const { mkdir } = await import('node:fs/promises'); await mkdir(fsPath, { recursive: true }); } },
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) => host.workspaceConfig.has(key) ? host.workspaceConfig.get(key) : host.config.get(key) ?? fallback,
      inspect: (key: string) => ({ key, globalValue: host.config.get(key), workspaceValue: host.workspaceConfig.get(key) }),
      update: async (key: string, value: unknown, target: number) => {
        host.configurationWrites.push({ key, value, target });
        if (target !== 1 && target !== 2) throw new Error('Window configuration requires a Global or Workspace target');
        await host.updates(key, value);
        if (!host.overridden) {
          const values = target === 2 ? host.workspaceConfig : host.config;
          if (value === undefined) values.delete(key); else values.set(key, value);
        }
        host.configuration?.({ affectsConfiguration: (query) => query === 'jsonlView.sessionNavigator' || query === 'jsonlView.' + key });
      },
    }),
    asRelativePath: ({ fsPath }: { fsPath: string }) => fsPath.replaceAll('\\', '/'),
    onDidChangeConfiguration: (listener: typeof host.configuration) => { host.configuration = listener; return { dispose() {} }; },
  },
  commands: { executeCommand: host.execute, registerCommand: (id: string, handler: (...args: any[]) => unknown) => { host.commands.set(id, handler); return { dispose() {} }; } },
  env: { clipboard: { writeText: host.clipboard } },
}));
vi.mock('../../src/experimental/session-navigator/source-config', async (original) => {
  const actual = await original<typeof import('../../src/experimental/session-navigator/source-config')>();
  return { ...actual, discoverDefaultSources: () => { host.discover(); return host.roots; }, mergeSourceSettings: (configured: AuthorizedSourceSetting[], discovered: AuthorizedSourceSetting[] = host.roots) => actual.mergeSourceSettings(configured, discovered) };
});
vi.mock('../../src/experimental/session-navigator/provider-factory', () => ({ createSessionNavigatorProvider: (setting: AuthorizedSourceSetting) => ({
  provider: setting.provider, sourceId: setting.provider, rootUri: setting.rootUri,
  scan: (signal: AbortSignal, budget: unknown, expectedFingerprint?: string) => host.scan(signal, budget, setting.provider, expectedFingerprint),
  scanPage: (signal: AbortSignal, budget: unknown, cursor?: string) => host.scanPage(signal, budget, cursor, setting.provider),
  probe: (signal: AbortSignal) => host.probe(signal, setting.provider),
}) }));
vi.mock('../../src/experimental/session-navigator/source-intake', async (original) => ({
  ...await original<typeof import('../../src/experimental/session-navigator/source-intake')>(),
  SourcePreviewService: class {
    show() { host.intake(); }
    previewUri(uri: vscode.Uri) { return host.previewUri(uri); }
    previewText(text: string, signal: AbortSignal) { return host.previewText(text, signal); }
    offerPreviewSaveAs() {}
    async dispose() {}
  },
  validateLocalSourceUri: (value: string) => host.validateSource(value),
}));
import { SessionNavigatorService, type ConfirmSplitRoot, type ValidatedSessionOpenTarget, type SessionNavigatorValidatedTargetOpener } from '../../src/experimental/session-navigator/session-navigator-service';
import { createSessionNavigator } from '../../src/extension/extension';
import { RevealIntentRegistry } from '../../src/experimental/session-navigator/reveal-intents';
import { validatePastedJsonl } from '../../src/experimental/session-navigator/source-intake';
import { CatalogStore } from '../../src/experimental/session-navigator/catalog-store';
import { CatalogPageCoordinator, type CatalogSourceStatus } from '../../src/experimental/session-navigator/catalog-page-coordinator';
import { SourceControllerRegistry } from '../../src/experimental/session-navigator/source-controller-registry';
import { CollectionsStore } from '../../src/infrastructure/navigator/collections-store';
import { COLLECTIONS_PENDING_PREFIX } from '../../src/experimental/session-navigator/collections-recovery';
import { createRevealProtocolFixture } from '../fixtures/reveal-protocol';
import { openSessionsWorkbenchRoute, SessionsWorkbenchProvider } from '../../src/extension/views/sessions-workbench-provider';
import { IntegratedJsonlSession } from '@extension/integrated-session/integrated-session';
import { VsCodeMessageClient } from '@webview/protocol-client';
import { WebviewRevealController } from '@features/record-query/reveal-controller';
import { isStudioReaderEnvelope, type StudioReaderAttached } from '@shared/contracts/studio-reader';
import { createSessionsWorkbenchRequestMessage } from '@shared/contracts/sessions-workbench';
import type { MessageChannel } from '@extension/document-controller';
import { checkStudioImportText } from '../../src/shared/contracts/studio-import-text';
import { inspectStudioImport } from '../../src/webview/features/app-shell/StudioImportPanel';

let root: string;
let tree: SessionNavigatorService;
let studioRevision = 0;
let studioOperation = 0;
const grantOperations = new Map<string, string>();
const studioViewId = 'test.sessions-workbench';
function collectionsState() {
  return { keys: () => [...host.state.keys()], get: (key: string) => host.state.get(key),
    update: async (key: string, value: unknown) => { await host.persist(); if (value === undefined) host.state.delete(key); else host.state.set(key, structuredClone(value)); } };
}
function pendingCollectionCommands(): number {
  const db = new DatabaseSync(join(root, 'collections', 'metadata.sqlite'), { readOnly: true });
  try { return db.prepare('SELECT count(*) AS n FROM collections_pending_command').get()?.n as number; }
  finally { db.close(); }
}
function createTree(registry = new RevealIntentRegistry(), confirmSplitRoot?: ConfirmSplitRoot | null): SessionNavigatorService {
  const context = {
    globalStorageUri: { fsPath: root },
    globalState: { ...collectionsState(), get: (key: string, fallback: unknown) => host.state.get(key) ?? fallback },
  } as unknown as vscode.ExtensionContext;
  return confirmSplitRoot === undefined ? createSessionNavigator(context, registry)
    : new SessionNavigatorService(context, registry, undefined, undefined, confirmSplitRoot ?? undefined);
}

/** Real document, protocol client, row fetch and render ACK; no VS Code/DOM acceptance is implied. */
async function confirmedWorkbench(selected: { sourceId: string; generation: string; nativeId: string }) {
  const outputs: unknown[] = [];
  const logs: string[] = [];
  const documents: Array<{ session: IntegratedJsonlSession; dispose: ReturnType<typeof vi.fn> }> = [];
  const closes: Promise<void>[] = []; const requests: Promise<unknown>[] = [];
  const peers = new Map<string, { client: VsCodeMessageClient; reveal: WebviewRevealController }>();
  const provider = new SessionsWorkbenchProvider({ extensionUri: { fsPath: root, path: '/synthetic-extension', with: ({ path }: { path: string }) => ({ path }) } } as never, tree, {
    pageSize: () => 100,
    openDocument: async (resource, signal) => {
      const session = await IntegratedJsonlSession.open(resource.fsPath, { uri: resource.toString(), autoDetectProfiles: false, backgroundIndexing: false }, signal);
      const dispose = vi.fn(() => { closes.push(session.dispose()); }); documents.push({ session, dispose });
      return { session, resetRecovery() {}, dispose, addMessageChannel: () => ({ dispose() {} }) };
    },
  }, { appendLine: value => logs.push(value) });
  expect(provider.open()).toBe('opened');
  const panel = host.panels.at(-1)!;
  const coordinator = (provider as unknown as { reader: import('@extension/views/studio-reader-attachments').StudioReaderAttachments }).reader;
  panel.webview.postMessage.mockImplementation(async (message: unknown) => {
    outputs.push(message);
    if (!isStudioReaderEnvelope(message)) return true;
    if (message.type === 'STUDIO_READER_ATTACHED') {
      const client = new VsCodeMessageClient({ postMessage(payload) {
        requests.push(coordinator.handleMessage({ generation: message.generation, attachmentId: message.attachmentId,
          navigationRevision: message.navigationRevision, type: 'STUDIO_READER_REQUEST', protocolVersion: 1, payload }));
      } }, { documentId: message.source.documentId, generation: message.source.generation,
        ...(message.source.epoch === undefined ? {} : { epoch: message.source.epoch }) });
      const reveal = new WebviewRevealController({ getSession: () => client.session, isLocal: () => false,
        load: ordinal => ordinal === '0' ? client.send('GET_ROWS', { limit: 20 }).id : undefined,
        acknowledge: (envelope, payload) => client.acknowledgeReveal(envelope, payload), onChange() {} });
      peers.set(message.attachmentId, { client, reveal }); client.send('READY', {});
    } else if (message.type === 'STUDIO_READER_MESSAGE') {
      const peer = peers.get(message.attachmentId); const accepted = peer?.client.accept(message.payload);
      if (accepted?.type === 'REVEAL') peer!.reveal.begin(accepted);
      else if (accepted?.type === 'ROWS') {
        peer!.reveal.rowsAccepted(accepted.requestId, accepted.payload);
        const target = peer!.reveal.target;
        if (target) peer!.reveal.rendered(target.requestId, target.payload.anchorOrdinal);
      } else if (accepted?.type === 'ERROR') peer!.reveal.requestFailed(accepted.requestId, accepted.payload.code);
    }
    return true;
  });
  let operation = 0;
  const handling = vi.spyOn(provider as unknown as { handleMessage(...args: unknown[]): Promise<void> }, 'handleMessage');
  const dispatch = (body: Record<string, unknown>, revision = 1) => {
    const requestId = `reader-${++operation}`;
    panel.receive(createSessionsWorkbenchRequestMessage((provider as unknown as { generation: string }).generation, requestId,
      { version: 1, revision, scope: { provider: 'all', sourceId: selected.sourceId, sort: 'activity' }, ...body } as StudioSessionsRequest));
    const completion = handling.mock.results.at(-1)!.value as Promise<void>;
    requests.push(completion);
    return { requestId, completion };
  };
  const send = async (body: Record<string, unknown>, revision = 1): Promise<StudioSessionsReply> => {
    const { requestId, completion } = dispatch(body, revision);
    await completion;
    const reply = () => outputs.find((value): value is import('@shared/contracts/sessions-workbench').SessionsWorkbenchReplyMessage =>
      typeof value === 'object' && value !== null && 'type' in value && value.type === 'SESSIONS_WORKBENCH_REPLY'
      && 'requestId' in value && value.requestId === requestId);
    expect(reply()).toBeDefined();
    return reply()!.payload;
  };
  try {
    await send({ type: 'attention', active: true });
    expect(await send({ type: 'open', selected })).toMatchObject({ outcome: 'shown' });
    return { provider, coordinator, panel, outputs, logs, documents, send, dispatch, peers,
      attached: () => outputs.filter((value): value is StudioReaderAttached => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_ATTACHED'),
      shown: () => outputs.filter(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_SHOWN'),
      dispose: async () => { provider.dispose(); await Promise.all([...requests, ...closes]); } };
  } catch (error) { provider.dispose(); await Promise.all([...requests, ...closes]); throw error; }
}

it('C37 retains one physical reader and rendered records on the third and terminal fourth Claude pages', async () => {
  host.roots = [{ ...host.roots[0]!, provider: 'claude' }]; host.config.set('sessionNavigator.sources', host.roots);
  const sourceId = sourceIdFor(host.roots[0]!);
  const page = (nativeId: string, nextCursor?: string): SessionNavigatorScanResult => ({ fingerprint: 'stable',
    ...(nextCursor === undefined ? {} : { nextCursor }), snapshot: { ...snapshot.snapshot, provider: 'claude', truncated: nextCursor !== undefined,
      entities: [{ ...snapshot.snapshot.entities[0]!, nativeId }], locations: [] } });
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot, provider: 'claude' } });
  host.scanPage.mockResolvedValueOnce(page('second', 'page-3'));
  await tree.refresh();
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const entity = store.getEntity(sourceId, 'thread-1')!;
  const f = await confirmedWorkbench({ sourceId, generation: entity.generation, nativeId: entity.nativeId });
  const changes: unknown[] = []; const registration = tree.onDidChange(change => changes.push(change));
  try {
    expect(store.listSources()[0]?.entityCount).toBe(2);
    for (const [nativeId, nextCursor] of [['third', 'page-4'], ['fourth', undefined]] as const) {
      const before = store.listSources()[0]!; const attachments = f.attached().length;
      let finish!: (value: SessionNavigatorScanResult) => void;
      host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }));
      const pending = f.send({ type: 'load-more', selected: { sourceId, generation: before.generation } });
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      expect(f.documents.at(-1)!.dispose).not.toHaveBeenCalled(); expect(f.attached()).toHaveLength(attachments);
      finish(page(nativeId, nextCursor));
      expect(await pending).toMatchObject({ outcome: 'accepted' });
      const after = store.listSources()[0]!;
      expect(after.generation).not.toBe(before.generation); expect(after.nextCursor).toBe(nextCursor);
      expect(f.attached()).toHaveLength(attachments); expect(f.shown()).toHaveLength(attachments);
      expect(await f.coordinator.validateSource()).toBe(true);
      const reader = f.attached()[0]!; const peer = f.peers.get(reader.attachmentId)!;
      const read = peer.client.send('GET_ROWS', { limit: 20 });
      await vi.waitFor(() => expect(f.outputs.some(message => isStudioReaderEnvelope(message)
        && message.type === 'STUDIO_READER_MESSAGE' && message.attachmentId === reader.attachmentId
        && typeof message.payload === 'object' && message.payload !== null && 'type' in message.payload
        && message.payload.type === 'ROWS' && 'requestId' in message.payload && message.payload.requestId === read.id)).toBe(true));
      expect(f.coordinator.captureConfirmedSession()).toMatchObject({ sourceId, catalogGeneration: entity.generation, nativeId: 'thread-1', anchorOrdinal: '0' });
      expect(store.getLocation({ sourceId, generation: before.generation, nativeId: 'thread-1' })).toBeUndefined();
      expect(await f.send({ type: 'open', selected: { sourceId, generation: before.generation, nativeId: 'thread-1' } })).toMatchObject({ outcome: 'stale' });
      expect(await tree.loadMoreSource(before)).toMatchObject({ kind: 'stale' });
    }
    expect(store.listSources()[0]).toMatchObject({ entityCount: 4, truncated: false });
    expect(changes).toEqual([{ reason: 'catalog-page' }, { reason: 'catalog-page' }]);
    expect(f.outputs.some(value => typeof value === 'object' && value !== null && 'type' in value && value.type === 'OPEN_EMBEDDED_SESSIONS')).toBe(false);
    expect(f.documents).toHaveLength(1); expect(f.documents[0]!.dispose).not.toHaveBeenCalled();
    expect(f.logs.filter(line => line.includes('[studio-page-restore]')).map(line => line.slice(line.lastIndexOf(' ') + 1))).toEqual(['accepted', 'accepted']);
    expect(f.logs.every(line => !line.includes(root) && !line.includes('thread-1'))).toBe(true);
  } finally { registration.dispose(); await f.dispose(); }
});

it.each(['unavailable', 'temporary failure', 'source changed', 'different page fingerprint'] as const)(
  'C37 rejects a non-commit without retiring an unchanged physical reader: %s', async scenario => {
  host.scan.mockResolvedValueOnce({ ...snapshot, ...(scenario === 'unavailable' ? {} : { nextCursor: 'page-2' }) });
  const { entity } = await loadedEntity();
  const f = await confirmedWorkbench({ sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId });
  const changes: unknown[] = []; const registration = tree.onDidChange(change => changes.push(change));
  try {
    if (scenario === 'temporary failure') host.scanPage.mockRejectedValueOnce(new Error('Temporary continuation failure'));
    if (scenario === 'source changed') host.scanPage.mockRejectedValueOnce(Object.assign(new Error('Changed'), { code: 'SESSION_SOURCE_CHANGED' }));
    if (scenario === 'different page fingerprint') host.scanPage.mockResolvedValueOnce({ ...snapshot, fingerprint: 'changed' });
    const reply = await f.send({ type: 'load-more', selected: { sourceId: entity.sourceId, generation: entity.generation } });
    expect(reply).toMatchObject({ outcome: scenario === 'unavailable' ? 'unavailable' : scenario === 'temporary failure' ? 'failed' : 'stale' });
    expect(f.attached()).toHaveLength(1); expect(f.shown()).toHaveLength(1);
    expect(await f.coordinator.validateSource()).toBe(true);
    if (scenario === 'source changed' || scenario === 'different page fingerprint') {
      expect(f.documents[0]!.dispose).not.toHaveBeenCalled(); expect(changes).toEqual([{ reason: 'catalog-refresh' }]);
    } else {
      expect(f.documents[0]!.dispose).not.toHaveBeenCalled(); expect(changes).toEqual([]);
      expect(f.coordinator.captureConfirmedSession()).toMatchObject({ catalogGeneration: entity.generation });
      if (scenario === 'temporary failure') expect((await studioPage(entity.sourceId)).sources[0]).toMatchObject({ hasMore: true, status: 'error' });
    }
  } finally { registration.dispose(); await f.dispose(); }
});

it('C37 rejects a stale continuation and retires A only when its actual physical file changed', async () => {
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' }); const { entity } = await loadedEntity();
  const f = await confirmedWorkbench({ sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId });
  host.scanPage.mockImplementationOnce(async () => {
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{"replacement":true}\n');
    throw Object.assign(new Error('Changed inventory'), { code: 'SESSION_SOURCE_CHANGED' });
  });
  try {
    expect(await f.send({ type: 'load-more', selected: { sourceId: entity.sourceId, generation: entity.generation } })).toMatchObject({ outcome: 'stale' });
    expect(await f.coordinator.validateSource()).toBe(false);
    expect(f.documents[0]!.dispose).toHaveBeenCalledOnce(); expect(f.attached()).toHaveLength(1); expect(f.shown()).toHaveLength(1);
  } finally { await f.dispose(); }
});

it('C37 shares a guarded page flight without replacing or retiring the acknowledged reader', async () => {
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' });
  const { entity } = await loadedEntity();
  const f = await confirmedWorkbench({ sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId });
  let finish!: (value: SessionNavigatorScanResult) => void;
  host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }));
  const first = f.dispatch({ type: 'load-more', selected: { sourceId: entity.sourceId, generation: entity.generation } });
  const second = f.dispatch({ type: 'load-more', selected: { sourceId: entity.sourceId, generation: entity.generation } });
  try {
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(host.scanPage).toHaveBeenCalledOnce();
    finish({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'appended' }], locations: [] } });
    await Promise.all([first.completion, second.completion]);
    expect(f.attached()).toHaveLength(1); expect(f.shown()).toHaveLength(1);
    expect(f.documents[0]!.dispose).not.toHaveBeenCalled(); expect(f.coordinator.captureConfirmedSession()).toMatchObject({ nativeId: entity.nativeId });
  } finally { finish?.(snapshot); await Promise.all([first.completion, second.completion]); await f.dispose(); }
});

it.each(['route', 'hide', 'newer user B', 'revocation', 'disable'] as const)('C37 fences late physical validation when %s wins after an append', async scenario => {
  await writeFile(join(root, 'provider', 'sessions', 'b.jsonl'), '{}\n');
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot,
    entities: [...snapshot.snapshot.entities, { ...snapshot.snapshot.entities[0]!, nativeId: 'B' }],
    locations: [...snapshot.snapshot.locations, { nativeId: 'B', relativePath: 'sessions/b.jsonl', rowOrdinal: '0' }] } });
  const { entity } = await loadedEntity();
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const a = store.getEntity(entity.sourceId, 'thread-1')!;
  const f = await confirmedWorkbench({ sourceId: a.sourceId, generation: a.generation, nativeId: a.nativeId });
  const original = f.documents[0]!;
  const validate = original.session.validateObservedSource.bind(original.session);
  let release!: (value: boolean) => void;
  vi.spyOn(original.session, 'validateObservedSource').mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  host.scanPage.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'appended' }], locations: [] } });
  const pending = f.dispatch({ type: 'load-more', selected: { sourceId: a.sourceId, generation: a.generation } });
  try {
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const generation = store.getSourcePageState(a.sourceId)!.generation;
    expect(generation).not.toBe(a.generation);
    if (scenario === 'route') await f.send({ type: 'attention', active: true }, 2);
    else if (scenario === 'hide') f.panel.setViewState(false, false);
    else if (scenario === 'newer user B') expect(await f.send({ type: 'open', selected: { sourceId: a.sourceId, generation, nativeId: 'B' } })).toMatchObject({ outcome: 'shown' });
    else {
      const key = scenario === 'revocation' ? 'sessionNavigator.sources' : 'sessionNavigator.enabled';
      host.config.set(key, scenario === 'revocation' ? [] : false);
      host.configuration?.({ affectsConfiguration: name => name === 'jsonlView.sessionNavigator' || name === 'jsonlView.' + key });
    }
    release(await validate(new AbortController().signal)); await pending.completion;
    expect(f.attached()).toHaveLength(scenario === 'newer user B' ? 2 : 1);
    if (scenario === 'newer user B') {
      expect(f.documents[1]!.dispose).not.toHaveBeenCalled();
      expect(f.coordinator.captureConfirmedSession()).toMatchObject({ nativeId: 'B', catalogGeneration: generation });
      expect(await f.documents[1]!.session.validateObservedSource(new AbortController().signal)).toBe(true);
    } else if (scenario === 'route' || scenario === 'hide') expect(original.dispose).not.toHaveBeenCalled();
    else expect(original.dispose).toHaveBeenCalledOnce();
  } finally { release?.(false); await pending.completion; await f.dispose(); }
});

it('C37 opens a replacement document only for the newer explicit user selection', async () => {
  await writeFile(join(root, 'provider', 'sessions', 'b.jsonl'), '{}\n');
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot,
    entities: [...snapshot.snapshot.entities, { ...snapshot.snapshot.entities[0]!, nativeId: 'B' }],
    locations: [...snapshot.snapshot.locations, { nativeId: 'B', relativePath: 'sessions/b.jsonl', rowOrdinal: '0' }] } });
  const { entity } = await loadedEntity();
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const a = store.getEntity(entity.sourceId, 'thread-1')!;
  const f = await confirmedWorkbench({ sourceId: a.sourceId, generation: a.generation, nativeId: a.nativeId });
  const open = vi.spyOn(IntegratedJsonlSession, 'open');
  host.scanPage.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'appended' }], locations: [] } });
  const restoring = f.dispatch({ type: 'load-more', selected: { sourceId: a.sourceId, generation: a.generation } });
  try {
    await restoring.completion;
    expect(open).not.toHaveBeenCalled();
    const generation = store.getSourcePageState(a.sourceId)!.generation;
    const newer = f.dispatch({ type: 'open', selected: { sourceId: a.sourceId, generation, nativeId: 'B' } });
    await newer.completion;
    expect(f.attached()).toHaveLength(2); expect(f.shown()).toHaveLength(2); expect(f.documents).toHaveLength(2);
    expect(f.documents[0]!.dispose).toHaveBeenCalledOnce(); expect(f.documents[1]!.dispose).not.toHaveBeenCalled();
    expect(f.coordinator.captureConfirmedSession()).toMatchObject({ nativeId: 'B', catalogGeneration: generation });
  } finally { await restoring.completion; await f.dispose(); }
});

it.each(['route', 'newer user B', 'no commit'] as const)('C37 retains the actual current document when %s wins before the page commit', async scenario => {
  await writeFile(join(root, 'provider', 'sessions', 'b.jsonl'), '{}\n');
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot,
    entities: [...snapshot.snapshot.entities, { ...snapshot.snapshot.entities[0]!, nativeId: 'B' }],
    locations: [...snapshot.snapshot.locations, { nativeId: 'B', relativePath: 'sessions/b.jsonl', rowOrdinal: '0' }] } });
  const { entity } = await loadedEntity();
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const a = store.getEntity(entity.sourceId, 'thread-1')!;
  const f = await confirmedWorkbench({ sourceId: a.sourceId, generation: a.generation, nativeId: a.nativeId });
  let finish!: (value: SessionNavigatorScanResult) => void; let fail!: (reason: Error) => void;
  host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>((resolve, reject) => { finish = resolve; fail = reject; }));
  const pending = f.dispatch({ type: 'load-more', selected: { sourceId: a.sourceId, generation: a.generation } });
  try {
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    if (scenario === 'newer user B') expect(await f.send({ type: 'open', selected: { sourceId: a.sourceId, generation: a.generation, nativeId: 'B' } })).toMatchObject({ outcome: 'shown' });
    else await f.send({ type: 'attention', active: true }, 2);
    if (scenario === 'no commit') fail(new Error('Temporary failure after leaving Sessions'));
    else finish({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'appended' }], locations: [] } });
    await pending.completion;
    expect(f.attached()).toHaveLength(scenario === 'newer user B' ? 2 : 1);
    if (scenario === 'route') {
      expect(store.getSourcePageState(a.sourceId)!.generation).not.toBe(a.generation);
      expect(f.documents[0]!.dispose).not.toHaveBeenCalled();
      expect(f.coordinator.captureConfirmedSession()).toMatchObject({ nativeId: a.nativeId, catalogGeneration: a.generation });
    } else if (scenario === 'newer user B') expect(f.documents[1]!.dispose).not.toHaveBeenCalled();
    else {
      expect(store.getSourcePageState(a.sourceId)!.generation).toBe(a.generation);
      expect(f.documents[0]!.dispose).not.toHaveBeenCalled(); expect(f.coordinator.captureConfirmedSession()).toMatchObject({ nativeId: a.nativeId });
    }
  } finally { fail?.(new Error('Test cleanup')); await pending.completion; await f.dispose(); }
});

it.each(['live fingerprint mismatch', 'changed canonical file', 'changed anchor', 'physical source changed'] as const)(
  'C37 keeps metadata changes separate from physical reader invalidation: %s', async scenario => {
  host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' });
  const { entity } = await loadedEntity();
  const f = await confirmedWorkbench({ sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId });
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const previous = await stat(join(root, 'provider', 'sessions', 'thread.jsonl'));
  const replacement = scenario === 'changed canonical file' ? 'sessions/other.jsonl' : 'sessions/thread.jsonl';
  if (scenario === 'changed canonical file') await writeFile(join(root, 'provider', 'sessions', 'other.jsonl'), '{}\n');
  host.scanPage.mockImplementationOnce(async () => {
    if (scenario === 'physical source changed') await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{"changed":true}\n');
    return { ...snapshot, snapshot: { ...snapshot.snapshot,
      locations: scenario === 'changed canonical file' || scenario === 'changed anchor'
        ? [{ nativeId: entity.nativeId, relativePath: replacement, rowOrdinal: scenario === 'changed anchor' ? '1' : '0' }] : [] } };
  });
  if (scenario === 'live fingerprint mismatch') host.probe.mockResolvedValueOnce('other-Claude-file-changed');
  try {
    const reply = await f.send({ type: 'load-more', selected: { sourceId: entity.sourceId, generation: entity.generation } });
    expect(reply).toMatchObject({ outcome: 'accepted' });
    expect(store.getSourcePageState(entity.sourceId)!.generation).not.toBe(entity.generation);
    await f.coordinator.validateSource();
    expect(f.attached()).toHaveLength(1); expect(f.shown()).toHaveLength(1);
    if (scenario === 'physical source changed') expect(f.documents[0]!.dispose).toHaveBeenCalledOnce();
    else expect(f.documents[0]!.dispose).not.toHaveBeenCalled();
    if (scenario === 'live fingerprint mismatch') {
      const after = await stat(join(root, 'provider', 'sessions', 'thread.jsonl'));
      expect(after.size).toBe(previous.size); expect(after.mtimeMs).toBe(previous.mtimeMs);
      expect(store.getFingerprint(entity.sourceId)).toBe('stable');
      expect(await f.send({ type: 'open', selected: { sourceId: entity.sourceId, generation: store.getSourcePageState(entity.sourceId)!.generation, nativeId: entity.nativeId } }))
        .toMatchObject({ outcome: 'shown' });
    }
  } finally { await f.dispose(); }
});

it.each(['stale-location hint', 'unchanged polling', 'first native handoff', 'changed source', 'revoked source', 'failed probe', 'continuation loading'] as const)(
  'preserves the real reader ownership boundary during %s', async scenario => {
  if (scenario === 'unchanged polling') vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  if (scenario === 'continuation loading') host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'continuation-2' });
  const node = await loadedEntity();
  const sourceId = node.entity.sourceId;
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const f = { sourceId, store, entity: node.entity, generation: store.getSourcePageState(sourceId)?.generation };
  const closes: Promise<void>[] = [];
  const owned: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
  const outputs: unknown[] = [];
  let client: InstanceType<typeof VsCodeMessageClient> | undefined;
  let reveal: InstanceType<typeof WebviewRevealController> | undefined;
  const provider = new SessionsWorkbenchProvider({ extensionUri: { fsPath: root, path: '/synthetic-extension', with: ({ path }: { path: string }) => ({ path }) } } as never, tree, {
    pageSize: () => 100,
    openDocument: async (resource, signal) => {
      const session = await IntegratedJsonlSession.open(resource.fsPath, { uri: resource.toString(), autoDetectProfiles: false, backgroundIndexing: false }, signal);
      const channels = new Set<MessageChannel>();
      const dispose = vi.fn(() => { channels.clear(); closes.push(session.dispose()); });
      owned.push({ dispose });
      return { session, resetRecovery() {}, dispose,
        addMessageChannel(channel) { channels.add(channel); return { dispose: () => channels.delete(channel) }; } };
    },
  });
  try {
    let firstTarget!: ValidatedSessionOpenTarget;
    let opening: ReturnType<SessionNavigatorService['reveal']>;
    if (scenario === 'first native handoff') {
      opening = tree.reveal({ entity: f.entity }, () => true, new AbortController().signal, undefined, undefined,
        target => { firstTarget = target; return provider.openSession(target); });
      await vi.waitFor(() => expect(host.panels).toHaveLength(1));
    } else expect(provider.open()).toBe('opened');
    const panel = host.panels.at(-1)!;
    const coordinator = (provider as unknown as { reader: import('@extension/views/studio-reader-attachments').StudioReaderAttachments }).reader;
    panel.webview.postMessage.mockImplementation(async (message: unknown) => {
      outputs.push(message);
      if (isStudioReaderEnvelope(message) && message.type === 'STUDIO_READER_MESSAGE' && client) {
        const accepted = client.accept(message.payload);
        if (accepted?.type === 'REVEAL') reveal!.begin(accepted);
        else if (accepted?.type === 'ROWS') reveal!.rowsAccepted(accepted.requestId, accepted.payload);
        else if (accepted?.type === 'ERROR') reveal!.requestFailed(accepted.requestId, accepted.payload.code);
      }
      return true;
    });
    if (scenario === 'first native handoff') {
      panel.receive(createSessionsWorkbenchRequestMessage((provider as unknown as { generation: string }).generation,
        'destination-attention', { version: 1, revision: 1, scope: { provider: 'all', sourceId, sort: 'activity' }, type: 'attention', active: true }));
    } else opening = tree.reveal({ entity: f.entity }, () => true, new AbortController().signal, undefined, undefined,
      target => { firstTarget = target; return coordinator.open(target); });
    await vi.waitFor(() => expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_ATTACHED')).toBe(true));
    const attached = outputs.find((value): value is StudioReaderAttached => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_ATTACHED')!;
    if (scenario === 'first native handoff') {
      await probeVisibleSources();
      expect(owned[0]!.dispose, 'an immediate unchanged probe retired the first native handoff before reader READY').not.toHaveBeenCalled();
    }
    const inFlight: Promise<unknown>[] = [];
    client = new VsCodeMessageClient({ postMessage(payload) {
      inFlight.push(coordinator.handleMessage({ generation: attached.generation, attachmentId: attached.attachmentId,
        navigationRevision: attached.navigationRevision, type: 'STUDIO_READER_REQUEST', protocolVersion: 1, payload }));
    } }, { documentId: attached.source.documentId, generation: attached.source.generation,
      ...(attached.source.epoch === undefined ? {} : { epoch: attached.source.epoch }) });
    reveal = new WebviewRevealController({ getSession: () => client!.session, isLocal: () => false,
      load: ordinal => ordinal === '0' ? client!.send('GET_ROWS', { limit: 20 }).id : undefined,
      acknowledge: (message, payload) => client!.acknowledgeReveal(message, payload), onChange() {} });
    client.send('READY', {});
    await vi.waitFor(() => expect(reveal!.target).toBeDefined());
    const physicalReveal = reveal.target!;
    reveal.rendered(physicalReveal.requestId, physicalReveal.payload.anchorOrdinal);
    await expect(opening!).resolves.toMatchObject({ kind: 'session-reveal', outcome: 'shown' });
    await Promise.all(inFlight);
    expect(outputs).toContainEqual(expect.objectContaining({ type: 'STUDIO_READER_SHOWN', generation: attached.generation,
      attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision,
      source: { documentId: attached.source.documentId, generation: attached.source.generation,
        ...(attached.source.epoch === undefined ? {} : { epoch: attached.source.epoch }) } }));
    expect(owned).toHaveLength(1);
    expect(firstTarget.isAuthorized()).toBe(true);
    expect(owned[0]!.dispose).not.toHaveBeenCalled();
    outputs.length = 0;
    const order: string[] = [];
    const changes: unknown[] = [];
    const registration = tree.onDidChange(change => { changes.push(change); order.push('navigator-changed'); });
    if (scenario !== 'stale-location hint') {
      try {
        host.scan.mockClear(); host.probe.mockClear();
        if (scenario === 'unchanged polling') {
          for (let tick = 0; tick < 2; tick++) {
            const before = host.probe.mock.calls.length;
            await vi.advanceTimersByTimeAsync(30_000);
            await vi.waitFor(() => expect(host.probe).toHaveBeenCalledTimes(before + 1));
            await host.probe.mock.results.at(-1)!.value;
            await Promise.resolve();
          }
          expect(host.probe).toHaveBeenCalledTimes(2);
        } else if (scenario === 'changed source') {
          host.probe.mockResolvedValue('changed');
          host.scan.mockResolvedValue({ ...snapshot, fingerprint: 'changed' });
          await probeVisibleSources();
        } else if (scenario === 'revoked source') {
          host.config.set('sessionNavigator.sources', []);
          host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' || key === 'jsonlView.sessionNavigator.sources' });
          await vi.waitFor(() => expect(owned[0]!.dispose).toHaveBeenCalled());
        } else if (scenario === 'continuation loading') {
          let finish!: (result: SessionNavigatorScanResult) => void;
          host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }));
          const source = f.store.listSources().find(value => value.sourceId === sourceId)!;
          const pending = tree.loadMoreSource(source);
          await vi.waitFor(() => expect(host.scanPage).toHaveBeenCalledOnce());
          try {
            expect(owned[0]!.dispose, 'loading a continuation retired the confirmed reader before any guarded append').not.toHaveBeenCalled();
            expect(changes).toEqual([]);
          } finally {
            finish({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'appended' }] } });
            await pending;
          }
          return;
        } else {
          if (scenario === 'failed probe') host.probe.mockRejectedValueOnce(new Error('Synthetic metadata probe failure'));
          await probeVisibleSources();
        }
        if (scenario === 'revoked source') {
          expect(changes).toContain(undefined);
          expect(owned[0]!.dispose).toHaveBeenCalledOnce();
          expect(firstTarget.isAuthorized()).toBe(false);
          client.acknowledgeReveal(physicalReveal, { outcome: 'shown', anchorOrdinal: physicalReveal.payload.anchorOrdinal });
          await Promise.all(inFlight);
          expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_SHOWN')).toBe(false);
        } else if (scenario === 'changed source') {
          expect(changes).toContainEqual({ reason: 'catalog-refresh' });
          expect(await coordinator.validateSource()).toBe(true);
          expect(owned[0]!.dispose).not.toHaveBeenCalled(); expect(firstTarget.isAuthorized()).toBe(true);
          expect(host.scan).toHaveBeenCalled();
          expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED')).toBe(false);
        } else {
          expect(changes).toEqual([]);
          expect(host.scan).not.toHaveBeenCalled();
          expect(f.store.getSourcePageState(f.sourceId)?.generation).toBe(f.generation);
          expect(firstTarget.isAuthorized()).toBe(true);
          expect(owned).toHaveLength(1);
          expect(owned[0]!.dispose).not.toHaveBeenCalled();
          expect(client.session).toEqual({ documentId: attached.source.documentId, generation: attached.source.generation,
            ...(attached.source.epoch === undefined ? {} : { epoch: attached.source.epoch }) });
          expect(outputs.some(value => isStudioReaderEnvelope(value)
            && (value.type === 'STUDIO_READER_RETIRED' || value.type === 'STUDIO_READER_ATTACHED' || value.type === 'STUDIO_READER_SHOWN'))).toBe(false);
        }
      } finally { registration.dispose(); }
      return;
    }
    host.probe.mockResolvedValue('unrelated-codex-index-activity');
    await tree.reveal({ entity: f.entity }, () => true, new AbortController().signal, undefined, undefined, async target => {
      expect(target.isAuthorized()).toBe(true);
      order.push('validated-replacement-opener');
      return undefined;
    });
    registration.dispose();
    expect(order).toEqual(['navigator-changed', 'validated-replacement-opener']);
    expect(changes).toEqual([{ reason: 'catalog-hint' }]);
    expect(firstTarget.isAuthorized()).toBe(true);
    expect(f.store.getSourcePageState(f.sourceId)?.generation).toBe(f.generation);
    expect(outputs).toContainEqual(expect.objectContaining({ type: 'SESSIONS_WORKBENCH_CHANGED', reason: 'catalog-hint' }));
    expect(owned[0]!.dispose, 'actual update-available emitter retired the still-authorized acknowledged reader before any replacement admission').not.toHaveBeenCalled();
  } finally {
    provider.dispose(); await Promise.all(closes);
    if (scenario === 'unchanged polling') { tree.dispose(); vi.useRealTimers(); }
  }
});

it('keeps unchanged background probes silent without refreshing or replacing the catalog generation', async () => {
  const node = await loadedEntity();
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const generation = store.getSourcePageState(node.entity.sourceId)?.generation;
  const changed = vi.fn(); const registration = tree.onDidChange(changed);
  host.scan.mockClear(); host.probe.mockClear();
  try {
    await probeVisibleSources();
    expect(host.probe).toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(store.getSourcePageState(node.entity.sourceId)?.generation).toBe(generation);
  } finally { registration.dispose(); }
});

it.each(['failure', 'cancellation'] as const)('keeps an in-flight probe %s unverified and admits a later retry', async outcome => {
  const node = await loadedEntity();
  await probeVisibleSources();
  const sourceId = node.entity.sourceId;
  const before = (await studioPage(sourceId)).sources.find(source => source.sourceId === sourceId)!;
  const readSource = async () => {
    const page = await tree.handleEmbeddedSessions(studioViewId, { version: 1, revision: studioRevision,
      scope: { provider: 'all', sourceId, sort: 'activity' }, type: 'list' }, new AbortController().signal, () => true);
    if (page.type !== 'page') throw new Error('Expected the current source page without changing consumer attention.');
    return page.sources.find(source => source.sourceId === sourceId)!;
  };
  const changed = vi.fn(); const registration = tree.onDidChange(changed);
  let probeSignal!: AbortSignal;
  let complete!: (fingerprint: string) => void;
  let fail!: (error: Error) => void;
  host.scan.mockClear();
  host.probe.mockReset().mockImplementationOnce((signal: AbortSignal) => {
    probeSignal = signal;
    return new Promise<string>((resolve, reject) => { complete = resolve; fail = reject; });
  }).mockResolvedValue('stable');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
  try {
    const pending = probeVisibleSources();
    await vi.waitFor(() => expect(host.probe).toHaveBeenCalledOnce());
    expect(changed).not.toHaveBeenCalled();
    if (outcome === 'cancellation') {
      host.focus?.({ focused: false });
      expect(probeSignal.aborted).toBe(true);
      complete('late-changed-fingerprint');
    } else fail(new Error('Synthetic in-flight metadata failure'));
    await pending;
    expect(changed).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled();
    const unsettled = await readSource();
    expect(unsettled.checkedAt).toBe(before.checkedAt);
    expect(unsettled.generation).toBe(before.generation);
    const retryAt = new Date().toISOString();
    if (outcome === 'cancellation') host.focus?.({ focused: true });
    await probeVisibleSources();
    expect(host.probe).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled();
    const retried = await readSource();
    expect(retried.checkedAt).toBe(retryAt);
    expect(retried.generation).toBe(before.generation);
  } finally { registration.dispose(); vi.useRealTimers(); }
});

it('does not refresh a retired probe scope or reuse its fingerprint on manual refresh', async () => {
  const { entity } = await loadedEntity();
  await probeVisibleSources();
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const generation = store.getSourcePageState(entity.sourceId)?.generation;
  host.scan.mockClear();
  host.probe.mockResolvedValue('changed');
  const listener = vi.fn(change => {
    if (change?.reason === 'catalog-refresh') host.focus?.({ focused: false });
  });
  const registration = tree.onDidChange(listener);
  try {
    await probeVisibleSources();

    expect(listener.mock.calls).toEqual([[{ reason: 'catalog-refresh' }]]);
    expect(host.scan).not.toHaveBeenCalled();
    expect(store.getSourcePageState(entity.sourceId)?.generation).toBe(generation);
  } finally { registration.dispose(); }

  let finishReplacement!: (fingerprint: string) => void;
  const replacement = new Promise<string>(resolve => { finishReplacement = resolve; });
  host.probe.mockClear().mockResolvedValue('fresh').mockReturnValueOnce(replacement);
  host.focus?.({ focused: true });
  const pending = probeVisibleSources();
  try {
    await vi.waitFor(() => expect(host.probe).toHaveBeenCalledOnce());
    await tree.refresh();
    expect(host.probe).toHaveBeenCalledTimes(2);
    expect(host.scan).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), expect.any(Object), 'codex', 'fresh');
  } finally {
    host.focus?.({ focused: false });
    finishReplacement('fresh');
    await pending;
  }
});

const snapshot: SessionNavigatorScanResult = {
  fingerprint: 'stable', snapshot: {
    schemaVersion: 1, provider: 'codex', sourceId: 'fixture', snapshotId: 'fixture', sourceGeneration: 'scan-1',
    capturedAt: '2026-10-08T00:00:00Z', redaction: 'metadata-only', truncated: false,
    entities: [{ sourceId: 'fixture', nativeId: 'thread-1', kind: 'session', label: 'A real session boundary', confidence: 'source' }], relations: [],
    locations: [{ nativeId: 'thread-1', relativePath: 'sessions/thread.jsonl', rowOrdinal: '0' }],
  },
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jsonlview-navigator-lifecycle-'));
  studioRevision = 0;
  studioOperation = 0;
  grantOperations.clear();
  host.config.clear(); host.workspaceConfig.clear(); host.configurationWrites.length = 0;
  host.state.clear(); host.commands.clear(); host.trees.clear(); host.webviews.clear(); host.panels.length = 0;
  host.createPanel.mockReset().mockImplementation((viewType: string, title: string, column: number, options: unknown) => {
    let receive: ((message: unknown) => void) | undefined;
    let close: (() => void) | undefined;
    const webview = { html: '', options: {}, cspSource: 'vscode-resource:', asWebviewUri: (uri: unknown) => uri, postMessage: vi.fn().mockResolvedValue(true),
      onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return { dispose() {} }; } };
    let viewState: ((event: { webviewPanel: any }) => void) | undefined;
    const panel: any = { viewType, title, column, options, webview, active: true, visible: true, reveal: vi.fn(),
      onDidDispose: (listener: typeof close) => { close = listener; return { dispose() {} }; },
      onDidChangeViewState: (listener: typeof viewState) => { viewState = listener; return { dispose() {} }; },
      dispose: vi.fn(() => close?.()), receive: (message: unknown) => receive?.(message),
      setViewState(active: boolean, visible: boolean) { panel.active = active; panel.visible = visible; viewState?.({ webviewPanel: panel }); } };
    host.panels.push(panel);
    return panel;
  });
  host.input.mockReset(); host.nativePicker.mockReset(); host.previewUri.mockReset().mockResolvedValue(undefined); host.previewText.mockReset().mockResolvedValue(undefined);
  host.config.set('sessionNavigator.enabled', true);
  host.roots = [{ provider: 'codex', rootUri: pathToFileURL(join(root, 'provider')).toString() }];
  await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
  await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
  host.discover.mockReset();
  host.config.set('sessionNavigator.sources', host.roots);
  host.scan.mockReset().mockResolvedValue(snapshot); host.scanPage.mockReset(); host.dialog.mockReset(); host.picker.mockReset(); host.intake.mockReset();
  host.probe.mockReset().mockResolvedValue('stable'); host.execute.mockReset().mockResolvedValue(undefined); host.clipboard.mockReset().mockResolvedValue(undefined);
  host.validateSource.mockReset().mockImplementation(async (value: string) => ({
    scheme: 'file', authority: '', query: '', fragment: '',
    fsPath: fileURLToPath(value),
    toString: (_skipEncoding?: boolean) => value,
  }));
  host.previewCollectionFailure.mockReset();
  host.persist.mockReset().mockResolvedValue(undefined);
  host.info.mockReset().mockResolvedValue(undefined); host.warning.mockReset().mockResolvedValue(undefined); host.updates.mockReset(); host.overridden = false;
  host.windowState.focused = true;
  host.progress.mockReset().mockImplementation(async (_options: unknown, callback: () => Promise<void>) => callback());
  tree = createTree();
  host.previewText.mockImplementation((text: string, signal: AbortSignal) => tree.previews.create(text, validatePastedJsonl(text), signal));
  tree.start();
});
afterEach(async () => { host.validateSource.mockReset(); host.previewCollectionFailure.mockReset(); vi.restoreAllMocks(); tree.dispose(); await rm(root, { recursive: true, force: true }); });



function probeVisibleSources(): Promise<void> {
  return (tree as unknown as { probeVisibleSources: () => Promise<void> }).probeVisibleSources();
}

/** Drive the SPA's versioned request/reply boundary without creating native TreeViews. */
async function studioRequest(body: Record<string, unknown>, options: {
  readonly sourceId?: string;
  readonly provider?: StudioSessionScope['provider'];
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
  readonly openValidatedTarget?: SessionNavigatorValidatedTargetOpener;
} = {}): Promise<StudioSessionsReply> {
  const revision = ++studioRevision;
  const scope: StudioSessionScope = {
    provider: options.provider ?? 'all', sort: 'activity',
    ...(options.sourceId === undefined ? {} : { sourceId: options.sourceId }),
  };
  const signal = options.signal ?? new AbortController().signal;
  const isCurrent = options.isCurrent ?? (() => true);
  const request = { version: 1, revision, scope, ...body } as StudioSessionsRequest;
  tree.attachEmbeddedPanel(studioViewId, true, true);
  const attention: StudioSessionsRequest = { version: 1, revision, scope, type: 'attention', active: true };
  await tree.handleEmbeddedSessions(studioViewId, attention, signal, isCurrent);
  const reply = await tree.handleEmbeddedSessions(studioViewId, request, signal, isCurrent, options.openValidatedTarget);
  if (reply.type === 'source-grant' && 'operationId' in request) grantOperations.set(reply.grant.grantId, request.operationId);
  return reply;
}

async function studioPage(sourceId?: string, parent?: StudioSessionRequestParent): Promise<Extract<StudioSessionsReply, { type: 'page' }>> {
  const reply = await studioRequest({ type: 'list', ...(parent === undefined ? {} : { parent }) }, sourceId === undefined ? {} : { sourceId });
  expect(reply.type).toBe('page');
  if (reply.type !== 'page') throw new Error('Expected SPA sessions page');
  return reply;
}

async function studioCollections(collectionId?: string): Promise<Extract<StudioSessionsReply, { type: 'collections' }>> {
  const reply = await studioRequest({ type: 'collections-list', ...(collectionId === undefined ? {} : { collectionId }) });
  expect(reply.type).toBe('collections');
  if (reply.type !== 'collections') throw new Error('Expected SPA collections page');
  return reply;
}

type StudioSessionRequestParent = Extract<StudioSessionsRequest, { type: 'list' }>['parent'];
type AvailableStudioCollectionEntry = Extract<StudioSessionsReply, { type: 'collections' }>['entries'][number] & { readonly available: true };

function studioOperationId(): string {
  studioOperation++;
  return `00000000-0000-4000-8000-${String(studioOperation).padStart(12, '0')}`;
}

function grantOperation(grantId: string): string {
  const operationId = grantOperations.get(grantId);
  if (operationId === undefined) throw new Error('Expected the SPA to retain its prepared source operation.');
  return operationId;
}

function hostStudioRequest(body: Record<string, unknown>, signal = new AbortController().signal, owner?: string): Promise<StudioSessionsReply> {
  return tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, ...body } as StudioSessionsRequest, signal, () => true, owner);
}

async function holdSourceRemoval(setting: AuthorizedSourceSetting): Promise<() => Promise<StudioSessionsReply>> {
  const controller = new AbortController();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; entered(); }));
  const removal = hostStudioRequest({ type: 'source-remove', selected: { sourceId: sourceIdFor(setting), generation: 'unscanned' } }, controller.signal);
  await Promise.race([started, removal.then(() => { throw new Error('Expected a pending source removal'); })]);
  return () => {
    controller.abort();
    release();
    return removal;
  };
}

async function savedPreviewGrant() {
  host.config.set('sessionNavigator.enabled', false);
  await hostStudioRequest({ type: 'add-source', action: 'paste', text: '{"synthetic":true}\n', operationId: studioOperationId() });
  const preview = tree.previews.list().at(-1)!;
  const savedUri = { scheme: 'file', authority: '', query: '', fragment: '', fsPath: join(root, preview.id + '.jsonl'), toString() { return pathToFileURL(this.fsPath).toString(); } } as vscode.Uri;
  host.dialog.mockResolvedValueOnce(savedUri);
  expect(await hostStudioRequest({ type: 'preview-save-as', previewId: preview.id })).toMatchObject({ outcome: 'accepted' });
  const prepare = async () => {
    const operationId = studioOperationId();
    const reply = await hostStudioRequest({ type: 'preview-add-as-source', previewId: preview.id, operationId });
    if (reply.type !== 'source-grant') throw new Error('Expected a saved-file grant');
    return { grantId: reply.grant.grantId, operationId };
  };
  return { savedUri, prepare, ...await prepare() };
}

function confirmSavedGrant(grant: { readonly grantId: string; readonly operationId: string }, signal?: AbortSignal) {
  return hostStudioRequest({ type: 'source-grant-confirm', providerId: 'generic', grantId: grant.grantId, operationId: grant.operationId }, signal);
}

async function studioMutation(mutation: Extract<StudioSessionsRequest, { type: 'collection-mutate' }>['mutation'], metadataRevision?: string): Promise<StudioSessionsReply> {
  const revision = metadataRevision ?? (await studioCollections()).metadataRevision;
  return studioRequest({ type: 'collection-mutate', mutation, metadataRevision: revision, operationId: studioOperationId() });
}

async function createStudioCollection(displayName: string) {
  const before = await studioCollections();
  const reply = await studioMutation({ action: 'createCollection', displayName }, before.metadataRevision);
  if (reply.type !== 'done' || reply.outcome !== 'accepted') throw new Error('SPA collection creation was not accepted.');
  const collection = (await studioCollections()).collections.find(item => item.displayName === displayName);
  if (collection === undefined) throw new Error('Expected SPA collection after accepted creation.');
  return collection;
}

async function addStudioReference(collectionId: string, identity: StudioCollectionIdentity) {
  const before = await studioCollections();
  const reply = await studioMutation({ action: 'addEntry', collectionId, identity }, before.metadataRevision);
  if (reply.type !== 'done' || reply.outcome !== 'accepted') throw new Error('SPA collection reference was not accepted.');
  const entry = (await studioCollections(collectionId)).entries.find((item): item is AvailableStudioCollectionEntry =>
    item.available && item.nativeId === identity.nativeId && item.sourceId === identity.sourceId);
  if (entry === undefined) throw new Error('Expected SPA collection reference after accepted mutation.');
  return entry;
}

async function studioAttention(sourceId?: string, active = true): Promise<void> {
  const revision = ++studioRevision;
  const scope: StudioSessionScope = { provider: 'all', sort: 'activity', ...(sourceId === undefined ? {} : { sourceId }) };
  const signal = new AbortController().signal;
  tree.attachEmbeddedPanel(studioViewId, true, true);
  await tree.handleEmbeddedSessions(studioViewId, { version: 1, revision, scope, type: 'attention', active }, signal, () => true);
}

async function studioConsumer(sourceId: string, viewId = 'consumer-' + studioOperationId()) {
  let revision = ++studioRevision;
  const scope: StudioSessionScope = { provider: 'all', sourceId, sort: 'activity' };
  const signal = new AbortController().signal;
  tree.attachEmbeddedPanel(viewId, true, true);
  const declare = () => tree.handleEmbeddedSessions(viewId, { version: 1, revision, scope, type: 'attention', active: true }, signal, () => true);
  await declare();
  return { viewId, send: (body: Record<string, unknown>, openPanel?: SessionNavigatorValidatedTargetOpener) => tree.handleEmbeddedSessions(
    viewId, { version: 1, revision, scope, ...body } as StudioSessionsRequest, signal, () => true, openPanel, undefined, openPanel === undefined ? 'shared' : 'panel'),
    redeclare: async () => { revision++; await declare(); } };
}

function configuredSourceId(provider: AuthorizedSourceSetting['provider'] = 'codex'): string | undefined {
  const configured = host.config.get('sessionNavigator.sources') as AuthorizedSourceSetting[] | undefined;
  const setting = configured?.find((item) => item.provider === provider);
  return setting === undefined ? undefined : sourceIdFor(setting);
}

async function loadedEntity() {
  await tree.refresh();
  const setting = (host.config.get('sessionNavigator.sources') as AuthorizedSourceSetting[])[0];
  if (setting === undefined) throw new Error('Expected an authorized source.');
  const sourceId = sourceIdFor(setting);
  const row = (await studioPage(sourceId)).rows[0];
  if (row === undefined) throw new Error('Expected a current session DTO.');
  const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
  const entity = store.getEntity(sourceId, row.nativeId);
  if (entity === undefined) throw new Error('Expected the DTO identity in the headless catalog.');
  return { entity };
}

describe('Session Navigator host lifecycle', () => {
  it.each(['workbench', 'shared reveal'] as const)('preserves a pending %s open when a split opens its own reader', async route => {
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const node = await loadedEntity();
    const { sourceId, generation, nativeId } = node.entity;
    const split = await studioConsumer(sourceId, 'split-independent');
    await studioAttention(sourceId);
    const openRequest = { type: 'open', selected: { sourceId, generation, nativeId } } as const;
    const shown = { kind: 'session-reveal', outcome: 'shown', anchorOrdinal: '0', requestId: 'reveal',
      documentId: 'doc', generation: 'document-generation' } as const;
    let target: ValidatedSessionOpenTarget | undefined;
    let finish!: (result: typeof shown) => void;
    const receipt = new Promise<typeof shown>(resolve => { finish = resolve; });
    const openShared: SessionNavigatorValidatedTargetOpener = async candidate => { target = candidate; return receipt; };
    const signal = new AbortController().signal;
    const pending = route === 'workbench'
      ? tree.handleEmbeddedSessions(studioViewId, { ...openRequest, version: 1, revision: studioRevision,
        scope: { provider: 'all', sourceId, sort: 'activity' } }, signal, () => true, openShared)
      : tree.reveal(node, () => true, signal, undefined, undefined, openShared);

    try {
      await vi.waitFor(() => expect(target).toBeDefined());
      await expect(split.send(openRequest, async () => shown)).resolves.toMatchObject({ type: 'done', outcome: 'shown' });
      expect(target?.isCurrentAndAuthorized()).toBe(true);
      expect(target?.transferSelection()).toBeDefined();
      finish(shown);
      await expect(pending).resolves.toMatchObject({ outcome: 'shown' });
      expect(host.execute).not.toHaveBeenCalled();
    } finally {
      finish(shown);
      await pending;
    }
  });

  it('keeps split-panel opens current when an earlier panel settles last', async () => {
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    await tree.refresh();
    const sourceId = sourceIdFor(host.roots[0]!);
    const left = await studioConsumer(sourceId, 'left-race');
    const right = await studioConsumer(sourceId, 'right-race');
    const page = await left.send({ type: 'list' });
    if (page.type !== 'page' || page.rows[0] === undefined) throw new Error('Expected a current SPA session row.');
    const request = { type: 'open', selected: { sourceId, generation: page.rows[0].generation, nativeId: page.rows[0].nativeId } };

    let finishLeft!: (value: Awaited<ReturnType<SessionNavigatorValidatedTargetOpener>>) => void;
    let leftTarget: ValidatedSessionOpenTarget | undefined;
    let rightTarget: ValidatedSessionOpenTarget | undefined;
    const result = (id: string) => ({ kind: 'session-reveal' as const, outcome: 'shown' as const, anchorOrdinal: '0',
      requestId: `split-${id}`, documentId: `document-${id}`, generation: `generation-${id}` });
    const openLeft = vi.fn<SessionNavigatorValidatedTargetOpener>(target => {
      leftTarget = target;
      return new Promise(resolve => { finishLeft = resolve; });
    });
    const openRight = vi.fn<SessionNavigatorValidatedTargetOpener>(async target => {
      rightTarget = target;
      return result('right');
    });

    const leftPending = left.send(request, openLeft);
    try {
      await vi.waitFor(() => expect(leftTarget).toBeDefined());
      await expect(right.send(request, openRight)).resolves.toMatchObject({ type: 'done', outcome: 'shown' });
      expect(rightTarget?.isCurrentAndAuthorized()).toBe(true);
      expect(leftTarget?.isCurrentAndAuthorized()).toBe(true);
      expect(leftTarget?.transferSelection()).toBeDefined();

      finishLeft(result('left'));
      await expect(leftPending).resolves.toMatchObject({ type: 'done', outcome: 'shown' });
      expect(rightTarget?.isCurrentAndAuthorized()).toBe(true);
      expect(openLeft).toHaveBeenCalledOnce();
      expect(openRight).toHaveBeenCalledOnce();
    } finally {
      finishLeft?.(undefined);
      await leftPending;
    }
  });

  it('loads catalog pages and opens panel-local rows in visible splits without waiting for focus', async () => {
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    await tree.refresh();
    const sourceId = sourceIdFor(host.roots[0]!);
    const left = await studioConsumer(sourceId, 'left-split');
    const right = await studioConsumer(sourceId, 'right-split');
    tree.setEmbeddedPanelState(left.viewId, false, true);

    const pages = await Promise.all([left.send({ type: 'list' }), right.send({ type: 'list' })]);
    for (const page of pages) expect(page).toMatchObject({ type: 'page', sources: [expect.objectContaining({ sourceId })] });
    const row = pages[0]?.type === 'page' ? pages[0].rows[0] : undefined;
    if (row === undefined) throw new Error('Expected a SPA session row.');
    const request = { type: 'open', selected: { sourceId, generation: row.generation, nativeId: row.nativeId } };
    const openPanel = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue({ kind: 'session-reveal', outcome: 'shown',
      anchorOrdinal: '0', requestId: 'split-open', documentId: 'split-document', generation: 'split-generation' });
    expect(await left.send(request, openPanel)).toMatchObject({ type: 'done', outcome: 'shown' });
    expect(await left.send(request)).toMatchObject({ type: 'done', outcome: 'stale' });
    expect(await left.send({ type: 'refresh' })).toMatchObject({ type: 'done', outcome: 'stale' });
    tree.setEmbeddedPanelState(right.viewId, false, false);
    expect(await right.send(request, openPanel)).toMatchObject({ type: 'done', outcome: 'stale' });
    expect(openPanel).toHaveBeenCalledOnce();
    expect(await right.send({ type: 'list' })).toMatchObject({ type: 'done', outcome: 'stale' });
    expect(await left.send({ type: 'list' })).toMatchObject({ type: 'page' });
  });

  it.each(['temporary', 'saved-copy', 'save-as'] as const)('queues preview %s origin only for the actual native target after ownership or write checks', async mode => {
    tree.dispose(); const registry = new RevealIntentRegistry(); tree = createTree(registry); tree.start();
    const text = '{"synthetic":"resource-open"}\n';
    const preview = (await tree.previews.create(text, 1, new AbortController().signal))!;
    const savedPath = join(root, 'resource-saved.jsonl');
    const savedUri = { scheme: 'file', authority: '', query: '', fragment: '', fsPath: savedPath,
      toString: () => pathToFileURL(savedPath).toString() } as vscode.Uri;
    if (mode === 'saved-copy') { host.dialog.mockResolvedValueOnce(savedUri); await tree.previews.saveAs(preview.sourceUri); }
    if (mode === 'save-as') host.dialog.mockResolvedValueOnce(savedUri);
    const presentation = { leftPaneWidth: 388, origin: { route: 'previews', previewId: preview.id, anchor: { id: preview.id, offset: -4 } } } as const;
    let taken = false;
    host.execute.mockImplementation(async (command, uri: vscode.Uri) => {
      expect(command).toBe('vscode.openWith'); expect(await readFile(uri.fsPath, 'utf8')).toBe(text);
      expect(registry.take('file:///foreign-target')).toBeUndefined();
      const pending = registry.take(uri.toString())!;
      expect(pending).toMatchObject({ kind: 'presentation-only', presentation: { section: 'document', ...presentation } });
      for (const key of ['sourceId', 'nativeId', 'catalogGeneration', 'anchorOrdinal']) expect(Object.hasOwn(pending, key)).toBe(false);
      taken = true; tree.setEmbeddedPanelState(studioViewId, false, false);
      expect(pending.isAuthorized()).toBe(true);
      pending.complete({ kind: 'presentation-only', intentId: pending.intentId, outcome: 'accepted', documentId: 'target', generation: 'g', epoch: 1 });
    });
    await studioRequest(mode === 'save-as' ? { type: 'preview-save-as', previewId: preview.id, presentation }
      : { type: 'preview-open', previewId: preview.id, target: mode, presentation });
    expect(taken).toBe(true);
    expect(host.execute).toHaveBeenLastCalledWith('vscode.openWith', expect.objectContaining({ fsPath: mode === 'temporary' ? preview.sourceUri.fsPath : savedPath }), 'jsonlView.editor');
    expect(await readFile(preview.sourceUri.fsPath, 'utf8')).toBe(text);
  });

  it.each(['failed-open', 'not-taken', 'disposed'] as const)('retires preview origin on %s and cannot revive it by a later ACK', async cause => {
    tree.dispose(); const registry = new RevealIntentRegistry(); tree = createTree(registry); tree.start();
    const preview = (await tree.previews.create('{}\n', 1, new AbortController().signal))!;
    const set = vi.spyOn(registry, 'set');
    let pending: ReturnType<RevealIntentRegistry['take']>;
    host.execute.mockImplementation(async (_command, uri: vscode.Uri) => {
      if (cause !== 'not-taken') pending = registry.take(uri.toString());
      if (cause === 'failed-open') throw new Error('synthetic native failure');
      if (cause === 'disposed') tree.dispose();
    });
    const presentation = { leftPaneWidth: 388, origin: { route: 'previews', previewId: preview.id } } as const;
    await studioRequest({ type: 'preview-open', previewId: preview.id, target: 'temporary', presentation });
    expect(set).toHaveBeenCalledOnce();
    const ticket = set.mock.results[0]!.value as ReturnType<RevealIntentRegistry['set']>;
    pending?.complete({ kind: 'presentation-only', intentId: pending.intentId, outcome: 'accepted', documentId: 'late', generation: 'g' });
    await expect(ticket.result).resolves.toMatchObject({ kind: 'presentation-only', outcome: cause === 'disposed' ? 'cancelled' : 'no-view' });
    expect(registry.take(preview.sourceUri.toString())).toBeUndefined();
  });

  it('queues no presentation for a missing preview or a failed Save As write', async () => {
    tree.dispose(); const registry = new RevealIntentRegistry(); tree = createTree(registry); tree.start();
    const preview = (await tree.previews.create('{}\n', 1, new AbortController().signal))!;
    const set = vi.spyOn(registry, 'set');
    const presentation = { leftPaneWidth: 388, origin: { route: 'previews', previewId: preview.id } } as const;
    const occupied = join(root, 'occupied.jsonl'); await writeFile(occupied, 'keep existing bytes');
    host.dialog.mockResolvedValueOnce({ scheme: 'file', authority: '', query: '', fragment: '', fsPath: occupied,
      toString: () => pathToFileURL(occupied).toString() });
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id, presentation })).toMatchObject({ outcome: 'failed' });
    expect(await readFile(occupied, 'utf8')).toBe('keep existing bytes');
    await tree.previews.dispose();
    expect(await studioRequest({ type: 'preview-open', previewId: preview.id, target: 'temporary', presentation })).toMatchObject({ outcome: 'unavailable' });
    expect(set).not.toHaveBeenCalled();
  });

  it.each(['file', 'session', 'folder'] as const)('preserves the native Collection %s owner and uses only the applicable typed ticket', async kind => {
    tree.dispose(); const registry = new RevealIntentRegistry(); tree = createTree(registry); tree.start();
    const registered = join(root, 'resource-file.jsonl');
    if (kind === 'file') { await writeFile(registered, '{}\n'); host.roots = [{ provider: 'generic', rootUri: pathToFileURL(registered).toString() }]; host.config.set('sessionNavigator.sources', host.roots); }
    await tree.refresh();
    const source = (await studioPage()).sources[0]!;
    const session = kind !== 'session' ? undefined : (await studioPage(source.sourceId)).rows[0]!;
    const identity = session === undefined ? source.reference : { providerId: session.providerId, sourceId: session.sourceId, nativeId: session.nativeId, referenceKind: 'session' as const };
    const collection = await createStudioCollection('Resource context');
    const entry = await addStudioReference(collection.collectionId, identity);
    const page = await studioCollections(collection.collectionId);
    const presentation = { leftPaneWidth: 388, origin: { route: 'collections', collectionId: collection.collectionId,
      entryId: entry.entryId, metadataRevision: page.metadataRevision, cursors: [null], anchor: { id: entry.entryId, offset: -8 } } } as const;
    const queued = vi.spyOn(registry, 'set');
    let observed: ReturnType<RevealIntentRegistry['take']>;
    host.execute.mockImplementation(async (command, uri: vscode.Uri) => {
      if (kind === 'folder') { expect(command).toBe('revealInExplorer'); return; }
      expect(command).toBe('vscode.openWith'); observed = registry.take(uri.toString())!;
      expect(observed.presentation).toEqual({ section: 'document', ...presentation });
      if (observed.kind === 'presentation-only') {
        expect(kind).toBe('file'); expect(Object.hasOwn(observed, 'sourceId')).toBe(false);
        observed.complete({ kind: 'presentation-only', intentId: observed.intentId, outcome: 'accepted', documentId: 'file', generation: 'g' });
      } else {
        expect(kind).toBe('session'); expect(observed.nativeId).toBe(session!.nativeId);
        expect(observed.sourceId).toBe(session!.sourceId); expect(observed.anchorOrdinal).toBe('0');
        observed.complete({ outcome: 'shown', documentId: 'session', generation: 'g', requestId: 'real-row', anchorOrdinal: '0' });
      }
    });
    expect(await studioRequest({ type: 'collection-open', selected: { collectionId: collection.collectionId, entryId: entry.entryId }, presentation })).toMatchObject({ outcome: 'shown' });
    if (kind === 'folder') { expect(queued).not.toHaveBeenCalled(); expect(observed).toBeUndefined(); }
    else { expect(queued).toHaveBeenCalledOnce(); expect(observed!.kind).toBe(kind === 'session' ? 'session-reveal' : 'presentation-only'); }
  });

  it.each(['file', 'folder'] as const)('opens only the explicit OS picker for SPA Add Source (%s)', async (action) => {
    host.config.set('sessionNavigator.enabled', false);
    expect(await studioRequest({ type: 'add-source', action, operationId: studioOperationId() }))
      .toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(host.dialog).toHaveBeenCalledWith(expect.objectContaining({ canSelectFiles: action === 'file', canSelectFolders: action === 'folder', canSelectMany: action === 'file' }));
    expect(host.createPanel).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
    expect(host.discover).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
  });

  it('authorizes an explicitly selected JSONL file only after SPA provider confirmation', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const path = join(root, 'selected.ndjson'); await writeFile(path, '{"synthetic":true}\n');
    const uri = { fsPath: path, toString: () => pathToFileURL(path).toString() } as vscode.Uri;
    host.dialog.mockResolvedValueOnce([uri]);
    const grant = await studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() });
    expect(grant.type).toBe('source-grant');
    if (grant.type !== 'source-grant') throw new Error('Expected SPA grant');
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'generic', operationId: grantOperation(grant.grant.grantId) }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([{ provider: 'generic', rootUri: uri.toString() }]);
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });

  it('binds a dropped URI grant to its owner and context and commits once', async () => {
    host.config.set('sessionNavigator.enabled', false);
    host.config.set('sessionNavigator.sources', []);
    const path = join(root, 'dropped.ndjson');
    await writeFile(path, '{"synthetic":true}\n');
    const uri = pathToFileURL(path).toString();
    const operationId = studioOperationId();
    const request = { type: 'add-source', action: 'drop-uri', operationId, uris: [uri] };
    const staged = await hostStudioRequest(request);
    if (staged.type !== 'source-grant') throw new Error(`Expected grant, got ${staged.type}`);
    expect(staged.grant).toMatchObject({ providerId: 'generic', sourceKind: 'file' });
    expect(staged.grant).not.toHaveProperty('resumeIntakeId');
    const confirm = { type: 'source-grant-confirm', operationId, providerId: 'generic', grantId: staged.grant.grantId };
    for (const rejected of [await hostStudioRequest(confirm, undefined, 'other-panel'), await hostStudioRequest({ ...confirm, revision: 2 }),
      await hostStudioRequest({ ...confirm, scope: { provider: 'generic', sort: 'activity' } })]) {
      expect(rejected).toMatchObject({ type: 'done', outcome: 'unavailable' });
    }
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled();
    const results = await Promise.all([hostStudioRequest(confirm), hostStudioRequest(confirm)]);
    const accepted = results.find(reply => reply.type === 'done' && reply.outcome === 'accepted');
    expect(accepted).toBeDefined();
    expect(await hostStudioRequest(confirm)).toEqual(accepted);
    expect(await hostStudioRequest({ ...confirm, revision: 2 })).toMatchObject({ outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([{ provider: 'generic', rootUri: uri }]);
    expect(await hostStudioRequest({ ...request, operationId: studioOperationId() })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['exactly 1 MiB', JSON.stringify('界'.repeat(349_524)) + '  ', undefined],
    ['1 MiB plus one valid byte', JSON.stringify('界'.repeat(349_524)) + '   ', { code: 'too-large' }],
    ['exactly 10,000 records', Array(10_000).fill('{}').join('\n'), undefined],
    ['10,001 records', Array(10_001).fill('{}').join('\n'), { code: 'too-many-records' }],
    ['empty', '', { code: 'empty' }],
    ['physical blank line', '{}\r\n \r\n{}\r\n', { code: 'blank-line', line: 2 }],
    ['BOM preserved at line one', '\uFEFF{}\r\n', { code: 'invalid-json', line: 1 }],
    ['invalid Unicode string, not invalid UTF-8 bytes', '{"text":"\uD800"}\n', { code: 'invalid-unicode' }],
    ['physical malformed line', '{}\r\n{"broken":}\r\n', { code: 'invalid-json', line: 2 }],
    ['exact Unicode and CRLF', '{"text":"界🙂"}\r\n{"second":2}\r\n', undefined],
  ] as const)('matches Import preflight and real Studio Host for %s without implicit open', async (_name, text, failure) => {
    const original = new TextEncoder().encode(text);
    const preflight = inspectStudioImport(text, true);
    const check = checkStudioImportText(text);
    const before = tree.previews.list();
    const create = vi.spyOn(tree.previews, 'create');
    try {
      const operationId = studioOperationId();
      const reply = await hostStudioRequest({ type: 'add-source', action: 'create-inline-preview', operationId, text });
      if (failure) {
        expect(check).toEqual({ ok: false, ...failure });
        expect(typeof preflight).toBe('string');
        expect(reply).toEqual({ version: 1, revision: 1, type: 'done', outcome: 'failed', importError: failure });
        expect(create).not.toHaveBeenCalled();
        expect(tree.previews.list()).toEqual(before);
      } else {
        if (typeof preflight === 'string' || !check.ok) throw new Error('Expected accepted preflight');
        expect(preflight.text).toBe(text);
        expect(preflight.result).toEqual(check);
        expect(check.bytes).toBe(original.byteLength);
        expect(reply).toMatchObject({ type: 'inline-preview-created', operationId });
        if (reply.type !== 'inline-preview-created') throw new Error('Expected exact receipt');
        const preview = tree.previews.list().find(item => item.id === reply.previewId)!;
        expect(preview.recordCount).toBe(check.records);
        expect((await readFile(preview.sourceUri.fsPath)).equals(Buffer.from(original))).toBe(true);
        expect(await readFile(preview.sourceUri.fsPath, 'utf8')).toBe(text);
        expect(create).toHaveBeenCalledExactlyOnceWith(text, check.records, expect.any(AbortSignal));
      }
      expect(host.execute).not.toHaveBeenCalled();
      expect(host.scan).not.toHaveBeenCalled();
      expect(host.previewText).not.toHaveBeenCalled();
    } finally { create.mockRestore(); }
  });

  it('reports the physical invalid line and coalesces exact inline-preview receipts without opening', async () => {
    const operationId = studioOperationId();
    const request = { type: 'add-source', action: 'create-inline-preview', operationId, text: '{"message":"界"}\n' };
    expect(await hostStudioRequest({ ...request, text: '{}\nprivate malformed text\n' })).toEqual({
      version: 1, revision: 1, type: 'done', outcome: 'failed', importError: { code: 'invalid-json', line: 2 },
    });
    const [initial, concurrent] = await Promise.all([hostStudioRequest(request), hostStudioRequest(request)]);
    expect(initial).toMatchObject({ type: 'inline-preview-created', operationId });
    expect(concurrent).toEqual(initial);
    expect(await hostStudioRequest(request)).toEqual(initial);
    expect(await hostStudioRequest({ ...request, text: '{"changed":true}\n' })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.execute).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled();
  });

  it('keeps a multi-file selection atomic until explicit confirmation and does not auto-open it', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const paths = [join(root, 'first.jsonl'), join(root, 'second.jsonl')];
    await Promise.all(paths.map(path => writeFile(path, '{}\n')));
    host.dialog.mockResolvedValueOnce(paths.map(path => ({ fsPath: path, toString: () => pathToFileURL(path).toString() })));
    const grant = await studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() });
    expect(grant.type).toBe('source-grant');
    if (grant.type !== 'source-grant') throw new Error('Expected SPA grant');
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'generic', operationId: grantOperation(grant.grant.grantId) }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.sources')).toHaveLength(2);
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.execute).not.toHaveBeenCalled(); expect(host.info).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
  });

  it('rejects source authorization when the effective configuration cannot confirm it', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const path = join(root, 'overridden.jsonl'); await writeFile(path, '{}\n');
    host.dialog.mockResolvedValueOnce([{ fsPath: path, toString: () => pathToFileURL(path).toString() }]);
    const grant = await studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() });
    if (grant.type !== 'source-grant') throw new Error('Expected SPA grant');
    host.overridden = true;
    expect(await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'generic', operationId: grantOperation(grant.grant.grantId) }))
      .toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.execute).not.toHaveBeenCalled();
  });

  it.each(['aborted', 'superseded', 'disposed'] as const)('discards a late OS file selection after its SPA operation is %s', async (reason) => {
    let resolve!: (uris: vscode.Uri[]) => void;
    host.dialog.mockImplementationOnce(() => new Promise<vscode.Uri[]>(done => { resolve = done; }));
    const cancel = new AbortController(); let current = true;
    const pending = studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() }, { signal: cancel.signal, isCurrent: () => current });
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    if (reason === 'aborted') cancel.abort();
    else if (reason === 'disposed') tree.dispose();
    else current = false;
    resolve([{ fsPath: join(root, 'late.jsonl'), toString: () => pathToFileURL(join(root, 'late.jsonl')).toString() } as vscode.Uri]);
    expect(await pending).toMatchObject({ type: 'done', outcome: expect.stringMatching(/cancelled|stale/u) });
    expect(host.validateSource).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled(); expect(host.createPanel).not.toHaveBeenCalled();
  });

  it('uses submitted SPA paste text without opening a native business panel', async () => {
    const text = '{"synthetic":true}\n';
    expect(await studioRequest({ type: 'add-source', action: 'paste', text, operationId: studioOperationId() })).toMatchObject({ type: 'previews' });
    expect(host.previewText).toHaveBeenCalledWith(text, expect.any(AbortSignal));
    expect(host.dialog).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled(); expect(host.createPanel).not.toHaveBeenCalled();
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
  });

  it('keeps Activity Bar route visibility outside the headless Navigator owner', () => {
    const navigatorWithLegacyVisibility = tree as unknown as { onDidChangeVisibility?: unknown };
    expect(navigatorWithLegacyVisibility.onDidChangeVisibility).toBeUndefined();
    expect(host.trees.size).toBe(0);

    expect(host.discover).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled();
    expect(host.probe).not.toHaveBeenCalled();
  });

  it('routes direct Sessions entries to the active SPA or retained standalone workbench without native Sidebar commands', async () => {
    const extensionUri = { fsPath: root, path: root, with: ({ path }: { path: string }) => ({ fsPath: path, path }) };
    const workbench = new SessionsWorkbenchProvider({ extensionUri } as unknown as vscode.ExtensionContext, tree);
    let activeJsonlEditor = true;
    const openSessions = () => openSessionsWorkbenchRoute(
      async () => activeJsonlEditor ? 'opened' : 'no-active-editor',
      () => workbench.open(),
    );
    expect(await openSessions()).toEqual({ route: 'spa', result: 'opened' });
    expect(host.panels).toHaveLength(0);

    activeJsonlEditor = false;
    expect(await openSessions()).toEqual({ route: 'standalone', result: 'opened' });
    const standalone = host.panels.at(-1);
    expect(standalone).toMatchObject({ viewType: 'jsonlView.sessionsWorkbench', title: 'Agent Sessions' });
    expect(standalone?.dispose).not.toHaveBeenCalled();
    expect(standalone?.visible).toBe(true);
    expect(await openSessions()).toEqual({ route: 'standalone', result: 'revealed' });
    expect(standalone?.reveal).toHaveBeenCalledOnce();
    expect(host.execute).not.toHaveBeenCalled();
    expect(host.webviews.size).toBe(0);
    workbench.dispose();
    expect(standalone?.dispose).toHaveBeenCalledOnce();
  });

  it('does not root-refresh Collections when the Sessions projection changes', async () => {
    const before = await studioCollections();
    await tree.refresh();
    const after = await studioCollections();
    expect(after).toMatchObject({ collections: before.collections, metadataRevision: before.metadataRevision });
    expect(host.scan).toHaveBeenCalledOnce();
  });

  it('lists and opens a temporary paste preview through SPA metadata without opening the catalog when disabled', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const opening = vi.spyOn(CatalogStore, 'open');
    expect(await studioRequest({ type: 'add-source', action: 'paste', text: '{"synthetic":true}\n', operationId: studioOperationId() }))
      .toMatchObject({ type: 'previews', previews: [{ recordCount: 1, savedCopy: false }] });
    const listed = await studioRequest({ type: 'previews-list' });
    expect(listed.type).toBe('previews');
    if (listed.type !== 'previews') throw new Error('Expected the SPA preview list.');
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    expect(listed.previews).toMatchObject([{ previewId: preview.id, recordCount: 1, sizeBytes: Buffer.byteLength('{"synthetic":true}\n'), status: 'temporary', savedCopy: false }]);
    expect(listed.previews[0]).not.toHaveProperty('sourceUri');
    expect(listed.previews[0]).not.toHaveProperty('text');
    host.execute.mockClear();
    expect(await studioRequest({ type: 'preview-open', previewId: preview.id, target: 'temporary' })).toMatchObject({ type: 'done', outcome: 'shown' });
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', preview.sourceUri, 'jsonlView.editor');
    host.dialog.mockResolvedValue(undefined);
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id })).toMatchObject({ type: 'done', outcome: 'cancelled' });
    const afterCancel = await studioRequest({ type: 'previews-list' });
    expect(afterCancel).toMatchObject({ type: 'previews', previews: [{ previewId: preview.id, status: 'temporary', savedCopy: false }] });
    expect(host.scan).not.toHaveBeenCalled();
    expect(host.probe).not.toHaveBeenCalled();
    expect(opening).not.toHaveBeenCalled();
  });

  it('saves a temporary preview only after SPA Save As and keeps the original bytes immutable', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const sourceText = '{"synthetic":true}\n';
    const creation = await studioRequest({ type: 'add-source', action: 'paste', text: sourceText, operationId: studioOperationId() });
    expect(creation.type).toBe('previews');
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    const beforeBytes = await readFile(preview.sourceUri.fsPath);
    const savedUri = { scheme: 'file', authority: '', query: '', fragment: '', fsPath: join(root, 'saved-preview.jsonl'), toString: () => pathToFileURL(join(root, 'saved-preview.jsonl')).toString() } as vscode.Uri;
    host.dialog.mockResolvedValue(savedUri);
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id })).toMatchObject({ type: 'done', outcome: 'accepted' });
    const savedCopy = await readFile(savedUri.fsPath);
    expect(savedCopy).toEqual(beforeBytes);
    expect(await readFile(preview.sourceUri.fsPath)).toEqual(beforeBytes);
    expect(await studioRequest({ type: 'previews-list' })).toMatchObject({ type: 'previews', previews: [{ previewId: preview.id, status: 'saved', savedCopy: true }] });
    expect(host.info).not.toHaveBeenCalled(); expect(host.warning).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
    await expect(stat(join(root, 'collections', 'metadata.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(host.scan).not.toHaveBeenCalled();
    expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
  });

  it('keeps a preview and creates no source or Collection state when SPA Save As is cancelled', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const sourceText = '{"kept":true}\n';
    await studioRequest({ type: 'add-source', action: 'paste', text: sourceText, operationId: studioOperationId() });
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    const bytesBefore = await readFile(preview.sourceUri.fsPath);
    host.dialog.mockResolvedValue(undefined);
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id })).toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(await readFile(preview.sourceUri.fsPath)).toEqual(bytesBefore);
    expect(await studioRequest({ type: 'previews-list' })).toMatchObject({ type: 'previews', previews: [{ previewId: preview.id, status: 'temporary', savedCopy: false }] });
    expect(host.warning).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
    expect(host.scan).not.toHaveBeenCalled();
    expect(host.updates).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    await expect(stat(join(root, 'collections', 'metadata.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps direct SPA routing independent from Session enablement and source authorization', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const extensionUri = { fsPath: root, path: root, with: ({ path }: { path: string }) => ({ fsPath: path, path }) };
    const workbench = new SessionsWorkbenchProvider({ extensionUri } as unknown as vscode.ExtensionContext, tree);
    const opening = vi.spyOn(CatalogStore, 'open');
    expect(await openSessionsWorkbenchRoute(async () => 'no-active-editor', () => workbench.open()))
      .toMatchObject({ route: 'standalone', result: 'opened' });
    expect(host.panels).toMatchObject([{ viewType: 'jsonlView.sessionsWorkbench' }]);
    expect(host.info).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
    expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
    expect(host.probe).not.toHaveBeenCalled(); expect(opening).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
    workbench.dispose();
  });

  it.each(STUDIO_SESSION_PROVIDERS.filter(provider => provider !== 'generic'))('reports unavailable %s discovery before consent without writing or reading', async provider => {
    host.roots = [];
    host.config.set('sessionNavigator.sources', []);
    host.config.set('sessionNavigator.enabled', false);
    const reply = await studioRequest({ type: 'connect', providerId: provider, operationId: studioOperationId() }, { provider });
    expect(reply).toMatchObject({ type: 'done', outcome: 'unavailable', reason: 'source-unavailable' });
    expect(host.configurationWrites).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expect(host.dialog).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });

  it.each(STUDIO_SESSION_PROVIDERS)('keeps %s source consent, refusal and exact confirmation separate from content reading', async provider => {
    // Generic is an explicit JSONL file; the named agent cases test source grants,
    // never claim that this fixture is their native history format.
    const selectedPath = join(root, provider === 'generic' ? 'selected.jsonl' : `selected-${provider}`);
    if (provider === 'generic') await writeFile(selectedPath, '{"fixture":"generic-only"}\n');
    else await mkdir(selectedPath);
    const setting: AuthorizedSourceSetting = { provider, rootUri: pathToFileURL(selectedPath).toString() };
    host.roots = provider === 'generic' ? [] : [setting];
    host.config.set('sessionNavigator.sources', []);
    host.config.set('sessionNavigator.enabled', false);
    host.dialog.mockResolvedValue([{ fsPath: selectedPath, toString: () => setting.rootUri }]);
    const operationId = studioOperationId();
    const prepared = await studioRequest(provider === 'generic'
      ? { type: 'add-source', action: 'file', operationId }
      : { type: 'connect', providerId: provider, operationId });
    expect(prepared.type).toBe('source-grant');
    if (prepared.type !== 'source-grant') throw new Error('Expected explicit source consent');
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    const confirmation = { type: 'source-grant-confirm', grantId: prepared.grant.grantId, providerId: provider, operationId };
    const refused = await studioRequest({ ...confirmation, operationId: studioOperationId() });
    expect(refused).toMatchObject({ type: 'done', outcome: 'unavailable', reason: 'grant-invalid' });
    expect(host.configurationWrites).toEqual([]);
    const confirmed = await studioRequest(confirmation);
    expect(confirmed).toMatchObject({ type: 'done', outcome: 'accepted', selectedSourceId: sourceIdFor(setting) });
    expect(host.config.get('sessionNavigator.sources')).toEqual([setting]);
    const writes = host.configurationWrites.length;
    expect(await studioRequest(confirmation)).toMatchObject({ type: 'done', outcome: 'accepted', selectedSourceId: sourceIdFor(setting) });
    expect(host.configurationWrites).toHaveLength(writes);
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['connect', 'add-source'] as const)('authorizes the SPA-selected agent provider through an explicit grant confirmation (%s)', async (route) => {
    host.config.set('sessionNavigator.enabled', false);
    const codex = host.roots[0]!;
    const pi = { provider: 'pi' as const, rootUri: pathToFileURL(join(root, 'pi-home')).toString() };
    const kimi = { provider: 'kimi' as const, rootUri: pathToFileURL(join(root, 'kimi-home')).toString() };
    await mkdir(join(root, 'pi-home')); await mkdir(join(root, 'kimi-home'));
    host.roots = [codex, pi, kimi];
    host.config.set('sessionNavigator.sources', [codex]);

    const before = await studioPage();
    expect(before.sources.map((source) => source.provider)).toEqual(['codex']);
    expect(host.discover).not.toHaveBeenCalled();
    const operationId = studioOperationId();
    const grantReply = await studioRequest(route === 'connect'
      ? { type: 'connect', providerId: 'pi', operationId }
      : { type: 'add-source', action: 'agent', providerId: 'pi', operationId }, { provider: 'pi' });
    expect(grantReply.type).toBe('source-grant');
    if (grantReply.type !== 'source-grant') throw new Error('Expected an explicit SPA source-grant response.');
    expect(grantReply.grant).toMatchObject({ providerId: 'pi', sourceKind: 'agent' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([codex]);
    expect((await studioPage()).sources.map((source) => source.provider)).toEqual(['codex']);

    const confirmation = await studioRequest({ type: 'source-grant-confirm', grantId: grantReply.grant.grantId,
      providerId: 'pi', operationId: grantOperation(grantReply.grant.grantId) }, { provider: 'pi' });
    expect(confirmation).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([codex, pi]);
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect((await studioPage()).sources.map((source) => source.provider)).toEqual(['codex', 'pi']);
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled(); expect(host.dialog).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('keeps polling dormant while the visible Sessions view has no authorized sources', async () => {
    vi.useFakeTimers();
    try {
      host.config.set('sessionNavigator.sources', []);
      await studioAttention();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(host.probe).not.toHaveBeenCalled();
      expect(host.scan).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the clicked SPA session row and collection entry directly, with generation and grant fences', async () => {
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured synthetic source.');
    const page = await studioPage(sourceId);
    const row = page.rows[0];
    expect(row).toMatchObject({ nativeId: 'thread-1', sourceId });
    if (row === undefined) throw new Error('Expected a SPA session row.');
    const nativeOpen = vi.spyOn(tree, 'reveal').mockResolvedValue({ outcome: 'shown' } as never);
    const open = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue({ kind: 'session-reveal', outcome: 'shown',
      anchorOrdinal: '0', requestId: 'studio-open', documentId: 'studio-document', generation: 'studio-generation' });
    expect(await studioRequest({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } }, { sourceId, openValidatedTarget: open }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(open).toHaveBeenCalledOnce();
    expect(host.execute).not.toHaveBeenCalled();

    const empty = await studioCollections();
    expect(await studioMutation({ action: 'createCollection', displayName: 'Work' }, empty.metadataRevision)).toMatchObject({ type: 'done', outcome: 'accepted' });
    const collection = (await studioCollections()).collections[0];
    if (collection === undefined) throw new Error('Expected the SPA collection row.');
    const entries = await studioCollections(collection.collectionId);
    expect(await studioMutation({ action: 'addEntry', collectionId: collection.collectionId, identity: {
      providerId: 'codex', sourceId, nativeId: row.nativeId, referenceKind: 'session',
    } }, entries.metadataRevision)).toMatchObject({ type: 'done', outcome: 'accepted' });
    const entry = (await studioCollections(collection.collectionId)).entries[0];
    if (entry === undefined) throw new Error('Expected the SPA collection entry.');
    expect(await studioRequest({ type: 'collection-open', selected: { collectionId: entry.collectionId, entryId: entry.entryId } }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(nativeOpen).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();

    host.scan.mockResolvedValueOnce({ ...snapshot, fingerprint: 'replacement', snapshot: { ...snapshot.snapshot, snapshotId: 'replacement', sourceGeneration: 'scan-2' } });
    host.probe.mockResolvedValueOnce('replacement');
    await tree.refresh();
    expect(await studioRequest({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } }, { sourceId }))
      .toMatchObject({ type: 'done', outcome: 'stale' });
    expect(open).toHaveBeenCalledOnce();

    host.config.set('sessionNavigator.sources', []);
    expect(await studioRequest({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } }, { sourceId }))
      .toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(open).toHaveBeenCalledOnce();
  });

+  it.each(['codex', 'claude', 'pi', 'kimi'] as const)('opens a current %s transcript despite unrelated provider activity', async (provider) => {
    host.roots = [{ ...host.roots[0]!, provider }];
    host.config.set('sessionNavigator.sources', host.roots);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    host.probe.mockResolvedValue('new-provider-activity');
    await tree.reveal(entity);
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', expect.objectContaining({ fsPath: join(root, 'provider', 'sessions', 'thread.jsonl') }), 'jsonlView.editor');
  });

  describe('validated target opener', () => {
    const shown = { kind: 'session-reveal', outcome: 'shown', anchorOrdinal: '0', requestId: 'validated-reveal',
      documentId: 'logical-document', generation: 'logical-generation' } as const;

    it('keeps canonical alias opens per call and leaves later native dispatch unchanged', async () => {
      tree.dispose();
      const registry = new RevealIntentRegistry();
      const ticket = vi.spyOn(registry, 'set');
      tree = createTree(registry);
      const canonicalDirectory = join(root, 'provider', 'canonical-sessions');
      await mkdir(canonicalDirectory);
      await writeFile(join(canonicalDirectory, 'thread.jsonl'), '{}\n');
      await rm(join(root, 'provider', 'sessions'), { recursive: true });
      await symlink(canonicalDirectory, join(root, 'provider', 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
      const node = await loadedEntity();
      const signal = new AbortController().signal;
      const presentation = { section: 'sessions', leftPaneWidth: 272, scope: { provider: 'codex', sort: 'activity' } } as const;
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>(async target => {
        expect(target.uri.fsPath).toBe(join(canonicalDirectory, 'thread.jsonl'));
        expect(target.intent).toEqual({ sourceId: node.entity.sourceId, catalogGeneration: node.entity.generation,
          nativeId: node.entity.nativeId, anchorOrdinal: '0', presentation });
        expect(target.signal).toBe(signal);
        expect(target.isAuthorized()).toBe(true);
        expect(target.isCurrentAndAuthorized()).toBe(true);
        return shown;
      });
      await expect(tree.reveal(node, () => true, signal, presentation, undefined, open)).resolves.toEqual(shown);
      expect(open).toHaveBeenCalledTimes(1);
      expect(ticket).not.toHaveBeenCalled();
      expect(host.execute).not.toHaveBeenCalled();

      host.execute.mockImplementationOnce(async (_command, uri: vscode.Uri) => {
        registry.take(uri.toString())!.complete({ outcome: 'shown', anchorOrdinal: '0', requestId: 'native-reveal',
          documentId: shown.documentId, generation: shown.generation });
      });
      await expect(tree.reveal(node)).resolves.toMatchObject({ outcome: 'shown', requestId: 'native-reveal' });
      expect(open).toHaveBeenCalledTimes(1);
      expect(ticket).toHaveBeenCalledTimes(1);
      expect(host.execute.mock.calls).toEqual([['vscode.openWith', expect.objectContaining({
        fsPath: join(canonicalDirectory, 'thread.jsonl'),
      }), 'jsonlView.editor']]);
    });

    it.each(['../outside.jsonl', 'C:\\old-home\\thread.jsonl', '\\\\server\\share\\thread.jsonl'])('rejects an unsafe cached path before invoking an opener (%s)', async relativePath => {
      host.scan.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot,
        locations: [{ nativeId: 'thread-1', relativePath, rowOrdinal: '0' }] } });
      const node = await loadedEntity();
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue(shown);
      await expect(tree.reveal(node, () => true, new AbortController().signal, undefined, undefined, open)).resolves.toBeUndefined();
      expect(open).not.toHaveBeenCalled();
      expect(host.execute).not.toHaveBeenCalled();
    });

    it('rejects a junction outside the authorized root before invoking an opener', async () => {
      await mkdir(join(root, 'outside'));
      await writeFile(join(root, 'outside', 'thread.jsonl'), '{}\n');
      await rm(join(root, 'provider', 'sessions'), { recursive: true });
      await symlink(join(root, 'outside'), join(root, 'provider', 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
      const node = await loadedEntity();
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue(shown);
      await tree.reveal(node, () => true, new AbortController().signal, undefined, undefined, open);
      expect(open).not.toHaveBeenCalled();
      expect(host.execute).not.toHaveBeenCalled();
    });

    it('retains the generic fingerprint barrier before invoking an opener', async () => {
      host.roots = [{ ...host.roots[0]!, provider: 'generic' }];
      host.config.set('sessionNavigator.sources', host.roots);
      const node = await loadedEntity();
      host.probe.mockResolvedValue('changed');
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue(shown);
      await tree.reveal(node, () => true, new AbortController().signal, undefined, undefined, open);
      expect(open).not.toHaveBeenCalled();
      expect(host.execute).not.toHaveBeenCalled();
    });

    it.each(['abort', 'view-loss', 'additional-grant', 'source-grant', 'catalog', 'dispose'] as const)('drops a late successful receipt after %s while the opener awaits', async reason => {
      const node = await loadedEntity();
      const cancellation = new AbortController();
      let active = true;
      let authorized = true;
      let target: ValidatedSessionOpenTarget | undefined;
      let finish!: (receipt: typeof shown) => void;
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>(candidate => {
        target = candidate;
        return new Promise(resolve => { finish = resolve; });
      });
      let settled = false;
      const result = tree.reveal(node, () => active, cancellation.signal, undefined, () => authorized, open)
        .then(receipt => { settled = true; return receipt; });
      await vi.waitFor(() => expect(target).toBeDefined());
      expect(settled).toBe(false);
      expect(target!.isCurrentAndAuthorized()).toBe(true);
      if (reason === 'abort') cancellation.abort();
      else if (reason === 'view-loss') active = false;
      else if (reason === 'additional-grant') authorized = false;
      else if (reason === 'source-grant') host.config.set('sessionNavigator.sources', []);
      else if (reason === 'dispose') tree.dispose();
      else {
        const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
        store.replaceSnapshot(node.entity.sourceId, snapshot.snapshot, 'replacement');
        expect(store.getEntity(node.entity.sourceId, node.entity.nativeId)?.generation).not.toBe(node.entity.generation);
      }
      expect(target!.isCurrentAndAuthorized()).toBe(false);
      expect(target!.isAuthorized()).toBe(reason === 'abort' || reason === 'view-loss' || reason === 'catalog');
      finish(shown);
      await expect(result).resolves.toBeUndefined();
      expect(host.execute).not.toHaveBeenCalled();
    });

    it('keeps an old A opener retired across B and a fresh A selection', async () => {
      await writeFile(join(root, 'provider', 'sessions', 'other.jsonl'), '{}\n');
      host.scan.mockResolvedValue({ ...snapshot, snapshot: { ...snapshot.snapshot,
        entities: [...snapshot.snapshot.entities, { ...snapshot.snapshot.entities[0]!, nativeId: 'thread-2', label: 'Other session' }],
        locations: [...snapshot.snapshot.locations, { nativeId: 'thread-2', relativePath: 'sessions/other.jsonl', rowOrdinal: '0' }] } });
      const first = await loadedEntity();
      const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
      const other = store.getEntity(first.entity.sourceId, 'thread-2');
      if (other === undefined) throw new Error('Expected the second session.');
      let target: ValidatedSessionOpenTarget | undefined;
      let finish!: (receipt: typeof shown) => void;
      const pending = tree.reveal(first, () => true, new AbortController().signal, undefined, undefined, candidate => {
        target = candidate;
        return new Promise(resolve => { finish = resolve; });
      });
      await vi.waitFor(() => expect(target).toBeDefined());
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue(shown);
      await expect(tree.reveal({ entity: other }, () => true, new AbortController().signal, undefined, undefined, open)).resolves.toEqual(shown);
      expect(target!.isCurrentAndAuthorized()).toBe(false);
      expect(target!.isAuthorized()).toBe(true);
      await expect(tree.reveal(first, () => true, new AbortController().signal, undefined, undefined, open)).resolves.toEqual(shown);
      expect(open.mock.calls.map(([candidate]) => candidate.intent.nativeId)).toEqual(['thread-2', 'thread-1']);
      expect(target!.isCurrentAndAuthorized()).toBe(false);
      expect(target!.isAuthorized()).toBe(true);
      finish(shown);
      await expect(pending).resolves.toBeUndefined();
      expect(host.execute).not.toHaveBeenCalled();
    });

    it('keeps accepted source authority after request cleanup until the source grant is revoked', async () => {
      const node = await loadedEntity();
      const cancellation = new AbortController();
      let requestOwned = true;
      let target: ValidatedSessionOpenTarget | undefined;
      await expect(tree.reveal(node, () => requestOwned, cancellation.signal, undefined, undefined, async candidate => {
        target = candidate;
        return shown;
      })).resolves.toEqual(shown);
      requestOwned = false;
      cancellation.abort();
      expect(target!.isCurrentAndAuthorized()).toBe(false);
      expect(target!.isAuthorized()).toBe(true);
      host.config.set('sessionNavigator.sources', []);
      expect(target!.isAuthorized()).toBe(false);
    });

    it.each(['undefined', 'throw'] as const)('never falls back to native when the opener returns %s', async failure => {
      const node = await loadedEntity();
      const open = vi.fn<SessionNavigatorValidatedTargetOpener>(async () => {
        if (failure === 'throw') throw new Error('No matching logical reader.');
        return undefined;
      });
      await expect(tree.reveal(node, () => true, new AbortController().signal, undefined, undefined, open)).resolves.toBeUndefined();
      expect(open).toHaveBeenCalledTimes(1);
      expect(host.execute).not.toHaveBeenCalled();
    });

    it.each(['embedded', 'native'] as const)('does not remint an older embedded arrival after a newer %s selection', async later => {
      const node = await loadedEntity();
      await studioAttention(node.entity.sourceId);
      const owner = tree as unknown as { ensureStore(): Promise<CatalogStore> };
      const store = await owner.ensureStore();
      let release!: (value: CatalogStore) => void;
      const waiting = new Promise<CatalogStore>(resolve => { release = resolve; });
      vi.spyOn(owner, 'ensureStore').mockImplementationOnce(() => waiting).mockResolvedValue(store);
      const request: StudioSessionsRequest = { version: 1, revision: studioRevision,
        scope: { provider: 'all', sourceId: node.entity.sourceId, sort: 'activity' }, type: 'open',
        selected: { sourceId: node.entity.sourceId, generation: node.entity.generation, nativeId: node.entity.nativeId } };
      const oldOpen = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue(shown);
      const old = tree.handleEmbeddedSessions(studioViewId, request, new AbortController().signal, () => true, oldOpen);
      const newerOpen = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue(shown);
      if (later === 'embedded') {
        await expect(tree.handleEmbeddedSessions(studioViewId, request, new AbortController().signal, () => true, newerOpen))
          .resolves.toMatchObject({ type: 'done', outcome: 'shown' });
      } else await expect(tree.reveal(node, () => true, new AbortController().signal, undefined, undefined, newerOpen)).resolves.toEqual(shown);
      release(store);
      await expect(old).resolves.toMatchObject({ type: 'done', outcome: 'stale' });
      expect(oldOpen).not.toHaveBeenCalled();
      expect(newerOpen).toHaveBeenCalledOnce();
    });

    it.each(['unknown-view', 'stale-revision', 'unknown-entity'] as const)('does not retire an accepted selection for %s', async invalid => {
      const node = await loadedEntity();
      await studioAttention(node.entity.sourceId);
      let finish!: (result: typeof shown) => void;
      let accepted!: ValidatedSessionOpenTarget;
      const receipt = new Promise<typeof shown>(resolve => { finish = resolve; });
      const pending = tree.reveal(node, () => true, new AbortController().signal, undefined, undefined, async target => {
        accepted = target;
        return receipt;
      });
      await vi.waitFor(() => expect(accepted).toBeDefined());
      const request: StudioSessionsRequest = { version: 1, revision: studioRevision - (invalid === 'stale-revision' ? 1 : 0),
        scope: { provider: 'all', sourceId: node.entity.sourceId, sort: 'activity' }, type: 'open', selected: {
          sourceId: node.entity.sourceId, generation: node.entity.generation, nativeId: invalid === 'unknown-entity' ? 'missing' : node.entity.nativeId } };
      const rejected = vi.fn<SessionNavigatorValidatedTargetOpener>();
      await tree.handleEmbeddedSessions(invalid === 'unknown-view' ? 'missing-view' : studioViewId, request,
        new AbortController().signal, () => true, rejected);
      expect(accepted.isCurrentAndAuthorized()).toBe(true);
      expect(rejected).not.toHaveBeenCalled();
      finish(shown);
      await expect(pending).resolves.toEqual(shown);
    });

    it('transfers a selection once before origin loss and retires only the transferred selection lifetime', async () => {
      const node = await loadedEntity();
      const origin = new AbortController();
      let originCurrent = true;
      let target!: ValidatedSessionOpenTarget;
      let lease!: NonNullable<ReturnType<ValidatedSessionOpenTarget['transferSelection']>>;
      await tree.reveal(node, () => originCurrent, origin.signal, undefined, undefined, async value => {
        target = value;
        lease = value.transferSelection()!;
        expect(lease).toBeDefined();
        expect(value.transferSelection()).toBeUndefined();
        return shown;
      });
      originCurrent = false;
      origin.abort();
      expect(target.isCurrentAndAuthorized()).toBe(false);
      expect(lease.isCurrentAndAuthorized()).toBe(true);
      expect(target.isAuthorized()).toBe(true);
      lease.dispose();
      expect(lease.isCurrentAndAuthorized()).toBe(false);
      expect(target.isAuthorized()).toBe(true);
    });
  });

  it('retains fingerprint protection for generic record anchors', async () => {
    host.roots = [{ ...host.roots[0]!, provider: 'generic' }];
    host.config.set('sessionNavigator.sources', host.roots);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n{}\n');
    host.scan.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, locations: [{ nativeId: 'thread-1', relativePath: 'sessions/thread.jsonl', rowOrdinal: '1' }] } });
    const entity = await loadedEntity();
    host.probe.mockResolvedValue('changed');
    await tree.reveal(entity);
    expect(host.execute).not.toHaveBeenCalled();
  });

  it.each(['C:\\old-home\\session.jsonl', '/old-home/session.jsonl', '..\\outside\\session.jsonl', '../outside/session.jsonl', 'C:session.jsonl', '\\\\server\\share\\session.jsonl'])('rejects malformed cached location %s before probing or joining', async (relativePath) => {
    host.scan.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, locations: [{ nativeId: 'thread-1', relativePath, rowOrdinal: '0' }] } });
    const entity = await loadedEntity();
    await probeVisibleSources(); host.probe.mockClear();
    await tree.reveal(entity);
    expect(host.probe).not.toHaveBeenCalled();
    expect(host.execute).not.toHaveBeenCalled();
  });

  it('still opens a stable generic nested record after location validation', async () => {
    host.roots = [{ ...host.roots[0]!, provider: 'generic' }];
    host.config.set('sessionNavigator.sources', host.roots);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n{}\n');
    host.scan.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, locations: [{ nativeId: 'thread-1', relativePath: 'sessions/thread.jsonl', rowOrdinal: '1' }] } });
    const entity = await loadedEntity();
    await tree.reveal(entity);
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', expect.objectContaining({ fsPath: join(root, 'provider', 'sessions', 'thread.jsonl') }), 'jsonlView.editor');
  });

  it.each(['resolve', 'reject'] as const)('isolates a superseded opener that later %ss', async (settlement) => {
    tree.dispose();
    const registry = new RevealIntentRegistry();
    tree = createTree(registry);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    let release!: () => void;
    let oldOpenStarted = false;
    host.execute.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      oldOpenStarted = true;
      release = () => settlement === 'resolve' ? resolve() : reject(new Error('late open failure'));
    }));
    const first = tree.reveal(entity);
    await vi.waitFor(() => expect(oldOpenStarted).toBe(true));
    let current: ReturnType<RevealIntentRegistry['take']>;
    host.execute.mockImplementationOnce(async (_command, uri: { toString(): string }) => {
      current = registry.take(uri.toString());
    });
    const second = tree.reveal(entity);
    await vi.waitFor(() => expect(current).toBeDefined());
    release();
    await expect(first).resolves.toMatchObject({ outcome: 'superseded' });
    current!.complete({ outcome: 'shown', anchorOrdinal: '0', requestId: 'reveal-2', documentId: 'doc', generation: 'g' });
    await expect(second).resolves.toMatchObject({ outcome: 'shown' });
  });

  it('rejects a transcript reached through a junction outside its authorized root', async () => {
    await mkdir(join(root, 'outside'));
    await writeFile(join(root, 'outside', 'thread.jsonl'), '{}\n');
    await rm(join(root, 'provider', 'sessions'), { recursive: true, force: true });
    await symlink(join(root, 'outside'), join(root, 'provider', 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
    const entity = await loadedEntity();
    await tree.reveal(entity);
    expect(host.execute).not.toHaveBeenCalled();
  });

  it('discards reveal when disposed during the provider probe', async () => {
    const entity = await loadedEntity();
    let complete!: (value: string) => void;
    host.probe.mockImplementation(() => new Promise<string>((resolve) => { complete = resolve; }));
    const reveal = tree.reveal(entity);
    await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
    tree.dispose(); complete('changed'); await reveal;
    expect(host.execute).not.toHaveBeenCalled();
  });
  it('does not reopen an older click whose provider probe finished last', async () => {
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    let finish!: (fingerprint: string) => void;
    host.probe.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    const older = tree.reveal(entity);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await tree.reveal(entity);
    finish('stable'); await older;
    expect(host.execute).toHaveBeenCalledTimes(1);
  });
  it.each(['stale', 'not-found'] as const)('returns the current reveal receipt when its target is %s', async (outcome) => {
    tree.dispose();
    const registry = new RevealIntentRegistry();
    tree = createTree(registry);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    host.execute.mockImplementationOnce(async (_command, uri: { toString(): string }) => {
      registry.take(uri.toString())!.complete({ outcome, anchorOrdinal: '0', requestId: 'reveal-1', documentId: 'doc', generation: 'g' });
    });
    await expect(tree.reveal(entity)).resolves.toMatchObject({ outcome });
  });

  it('keeps an expired reveal failed when the Webview later acknowledges the exact target', async () => {
    tree.dispose();
    const registry = new RevealIntentRegistry();
    tree = createTree(registry);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    const protocol = createRevealProtocolFixture();
    host.execute.mockImplementationOnce(async (_command, uri: { toString(): string }) => {
      const intent = registry.take(uri.toString())!;
      void protocol.deliver(intent);
    });
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const result = tree.reveal(entity);
      await vi.waitFor(() => expect(protocol.reveals).toHaveLength(1));
      expect(protocol.acknowledgements).toEqual([]);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(result).resolves.toMatchObject({ outcome: 'timeout', anchorOrdinal: '0' });
        await protocol.render();
      expect(protocol.acknowledgements).toHaveLength(1);
      expect(protocol.acknowledgements[0]).toMatchObject({
        requestId: protocol.reveals[0]!.requestId,
        documentId: 'synthetic-document', generation: 'synthetic-generation', epoch: 1,
        payload: { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' },
      });
      expect(protocol.receipts).toMatchObject([{ outcome: 'timeout' }]);
      await expect(result).resolves.toMatchObject({ outcome: 'timeout' });
      expect(protocol.receipts).toHaveLength(1);
    } finally { protocol.dispose(); vi.useRealTimers(); }
  });

  it('rejects a real Webview visibility ACK after source authorization is revoked', async () => {
    tree.dispose();
    const registry = new RevealIntentRegistry();
    tree = createTree(registry);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    const protocol = createRevealProtocolFixture();
    host.execute.mockImplementationOnce(async (_command, uri: { toString(): string }) => {
      void protocol.deliver(registry.take(uri.toString())!);
    });
    try {
      const result = tree.reveal(entity);
      await vi.waitFor(() => expect(protocol.reveals).toHaveLength(1));
      expect(protocol.acknowledgements).toEqual([]);
      host.config.set('sessionNavigator.sources', []);
      await protocol.render();
      await expect(result).resolves.toMatchObject({ outcome: 'unauthorized', anchorOrdinal: '0' });
      expect(protocol.receipts).toMatchObject([{ outcome: 'unauthorized' }]);
      expect(protocol.acknowledgements[0]).toMatchObject({
        type: 'REVEAL_ACK', requestId: protocol.reveals[0]!.requestId,
        documentId: 'synthetic-document', generation: 'synthetic-generation', epoch: 1,
        payload: { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' },
      });
      await protocol.render();
      expect(protocol.acknowledgements).toHaveLength(1);
    } finally { protocol.dispose(); }
  });

  it('settles the same protocol handoff shown only after the Webview acknowledges visibility', async () => {
    tree.dispose();
    const registry = new RevealIntentRegistry();
    tree = createTree(registry);
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    const entity = await loadedEntity();
    const protocol = createRevealProtocolFixture();
    host.execute.mockImplementationOnce(async (_command, uri: { toString(): string }) => {
      void protocol.deliver(registry.take(uri.toString())!);
    });
    try {
      const result = tree.reveal(entity);
      await vi.waitFor(() => expect(protocol.reveals).toHaveLength(1));
      expect(protocol.acknowledgements).toEqual([]);
      expect(protocol.receipts).toEqual([]);
      await protocol.render();
      await expect(result).resolves.toMatchObject({ outcome: 'shown', anchorOrdinal: '0' });
      expect(protocol.receipts).toMatchObject([{ outcome: 'shown' }]);
      expect(protocol.acknowledgements).toHaveLength(1);
      expect(host.warning).not.toHaveBeenCalled();
    } finally { protocol.dispose(); }
  });

  it('serves SPA browsing and direct session open without registering native TreeViews', async () => {
    tree.dispose(); host.trees.clear(); host.webviews.clear(); host.commands.clear();
    tree = createTree();
    expect(host.trees.size).toBe(0);
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured synthetic source.');
    const page = await studioPage(sourceId);
    expect(page.rows).toMatchObject([{ nativeId: 'thread-1' }]);
    const row = page.rows[0];
    if (row === undefined) throw new Error('Expected a current session DTO.');
    const open = vi.fn<SessionNavigatorValidatedTargetOpener>().mockResolvedValue({ kind: 'session-reveal', outcome: 'shown',
      anchorOrdinal: '0', requestId: 'studio-open', documentId: 'studio-document', generation: 'studio-generation' });
    expect(await studioRequest({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } }, { sourceId, openValidatedTarget: open }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(open).toHaveBeenCalledOnce();
    expect(host.trees.size).toBe(0); expect(host.webviews.size).toBe(0);
    expect(host.scan).toHaveBeenCalledTimes(1);
  });

  it.each([
    { entry: 'connect', state: 'unregistered' }, { entry: 'agent-add', state: 'unregistered' },
    { entry: 'connect', state: 'stale-source' }, { entry: 'agent-add', state: 'stale-source' },
    { entry: 'connect', state: 'registered-disabled' }, { entry: 'agent-add', state: 'registered-disabled' },
    { entry: 'connect', state: 'registered-enabled' }, { entry: 'agent-add', state: 'registered-enabled' },
    { entry: 'connect', state: 'workspace-codex' }, { entry: 'agent-add', state: 'workspace-codex' },
    { entry: 'connect', state: 'workspace-empty' }, { entry: 'agent-add', state: 'workspace-empty' },
    { entry: 'connect', state: 'workspace-disabled' }, { entry: 'agent-add', state: 'workspace-disabled' },
  ] as const)('lists real Claude adapter rows after $entry from $state', async ({ entry, state }) => {
    const claudePath = join(root, 'claude-current');
    const project = join(claudePath, 'projects', 'synthetic-project');
    await mkdir(project, { recursive: true });
    await writeFile(join(project, 'claude-first.jsonl'), JSON.stringify({ type: 'user', sessionId: 'claude-first',
      message: { role: 'user', content: 'Synthetic first session' }, timestamp: '2026-11-20T00:00:00Z' }) + '\n');
    const claude = { provider: 'claude' as const, rootUri: pathToFileURL(claudePath).toString() };
    const old = { ...claude, rootUri: pathToFileURL(join(root, 'unavailable-claude')).toString() };
    const layered = state.startsWith('workspace-');
    const codex = host.roots[0]!;
    const configured = layered ? [codex, claude] : state === 'unregistered' ? [] : [state === 'stale-source' ? old : claude];
    const workspaceBefore = state === 'workspace-empty' ? [] : [codex];
    const expected = layered ? [...workspaceBefore, claude] : state === 'stale-source' ? [old, claude] : [claude];
    const enabled = state === 'registered-enabled' || (layered && state !== 'workspace-disabled');
    host.roots = [claude]; host.config.set('sessionNavigator.sources', configured);
    host.config.set('sessionNavigator.enabled', layered ? true : enabled);
    if (layered) {
      host.workspaceConfig.set('sessionNavigator.sources', workspaceBefore);
      host.workspaceConfig.set('sessionNavigator.enabled', enabled);
    }
    const expectSourceSettings = () => {
      expect((layered ? host.workspaceConfig : host.config).get('sessionNavigator.sources')).toEqual(expected);
      if (layered) {
        expect(host.config.get('sessionNavigator.sources')).toEqual(configured);
        expect(host.config.get('sessionNavigator.enabled')).toBe(true);
        expect(host.configurationWrites.filter(write => write.key === 'sessionNavigator.sources').every(write => write.target === 2)).toBe(true);
      }
    };
    const adapter = createNativeSessionNavigatorProvider(claude);
    host.scan.mockImplementation((signal: AbortSignal, budget: SessionNavigatorBudget, provider: string) => {
      expect(provider).toBe('claude'); return adapter.scan(signal, budget);
    });
    host.probe.mockImplementation((signal: AbortSignal, provider: string) => {
      expect(provider).toBe('claude'); return adapter.probe(signal);
    });
    expect((await studioPage()).rows).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    const grant = await studioRequest(entry === 'connect' ? { type: 'connect', providerId: 'claude', operationId: studioOperationId() }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId: studioOperationId() });
    if (grant.type !== 'source-grant') throw new Error('Expected explicit Claude consent');
    const confirmed = await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'claude',
      operationId: grantOperation(grant.grant.grantId) });
    expect(confirmed).toMatchObject({ type: 'done', outcome: 'accepted', selectedSourceId: sourceIdFor(claude) });
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expectSourceSettings();
    if (confirmed.type !== 'done' || confirmed.selectedSourceId === undefined) throw new Error('Expected confirmed source identity');
    const sourceId = confirmed.selectedSourceId;
    if (!enabled) expect(await studioRequest({ type: 'enable' }, { sourceId })).toMatchObject({ type: 'done', outcome: 'accepted' });
    if (layered) expect(host.workspaceConfig.get('sessionNavigator.enabled')).toBe(true);
    expect(await studioRequest({ type: 'refresh' }, { sourceId })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioPage(sourceId)).rows).toMatchObject([{ providerId: 'claude', sourceId, nativeId: 'claude-first', label: 'Synthetic first session' }]);
    await writeFile(join(project, 'claude-next.jsonl'), JSON.stringify({ type: 'user', sessionId: 'claude-next',
      message: { role: 'user', content: 'Synthetic next session' }, timestamp: '2026-11-20T00:01:00Z' }) + '\n');
    expect(await studioRequest({ type: 'refresh' }, { sourceId })).toMatchObject({ type: 'done', outcome: 'accepted' });
    const page = await studioPage(sourceId);
    expect(page.rows.map(row => row.nativeId)).toEqual(['claude-next', 'claude-first']);
    expect(page.sources.find(source => source.sourceId === sourceId)).toMatchObject({ count: 2, status: 'cached' });
    expectSourceSettings();
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });

  it.each((['connect', 'agent-add'] as const).flatMap(entry => [false, true].map(workspace => ({ entry, workspace }))))('rejects $entry consent when Workspace ownership changes from $workspace before confirmation', async ({ entry, workspace }) => {
    const claude = { ...host.roots[0]!, provider: 'claude' as const };
    host.roots = [claude];
    host.config.delete('sessionNavigator.sources');
    if (workspace) host.workspaceConfig.set('sessionNavigator.sources', []);
    const grant = await studioRequest(entry === 'connect'
      ? { type: 'connect', providerId: 'claude', operationId: studioOperationId() }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId: studioOperationId() });
    if (grant.type !== 'source-grant') throw new Error('Expected explicit consent');
    expect(grant.grant.settingsScope).toBe(workspace ? 'workspace' : 'user');
    if (workspace) host.workspaceConfig.delete('sessionNavigator.sources');
    else host.workspaceConfig.set('sessionNavigator.sources', []);
    expect(await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'claude',
      operationId: grantOperation(grant.grant.grantId) })).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(host.config.has('sessionNavigator.sources')).toBe(false);
    expect(host.workspaceConfig.get('sessionNavigator.sources')).toEqual(workspace ? undefined : []);
    expect(host.configurationWrites).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each((['connect', 'agent-add'] as const).flatMap(entry => [false, true].flatMap(workspace =>
    (['cancelled', 'rejected', 'lost-response', 'other-layer', 'same-layer'] as const).map(mode => ({ entry, workspace, mode })),
  )))('preserves raw settings for $entry, Workspace=$workspace, $mode', async ({ entry, workspace, mode }) => {
    const claude = { ...host.roots[0]!, provider: 'claude' as const };
    const unrelated = { provider: 'generic' as const, rootUri: pathToFileURL(join(root, 'unrelated.jsonl')).toString() };
    host.roots = [claude];
    host.config.delete('sessionNavigator.sources');
    if (workspace) host.workspaceConfig.set('sessionNavigator.sources', []);
    const target = workspace ? host.workspaceConfig : host.config;
    const other = workspace ? host.config : host.workspaceConfig;
    const prior = structuredClone(target.get('sessionNavigator.sources'));
    const grant = await studioRequest(entry === 'connect'
      ? { type: 'connect', providerId: 'claude', operationId: studioOperationId() }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId: studioOperationId() });
    if (grant.type !== 'source-grant') throw new Error('Expected explicit consent');
    expect(grant.grant.settingsScope).toBe(workspace ? 'workspace' : 'user');
    const controller = new AbortController();
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      expect(key).toBe('sessionNavigator.sources');
      if (mode === 'rejected') throw new Error('Synthetic scope is read-only');
      target.set(key, mode === 'same-layer' ? [...value as AuthorizedSourceSetting[], unrelated] : value);
      if (mode === 'other-layer') other.set(key, [unrelated]);
      if (mode === 'same-layer') host.overridden = true;
      if (mode === 'cancelled' || mode === 'same-layer') controller.abort();
      else throw new Error('Synthetic lost write response');
    });
    const reply = await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'claude',
      operationId: grantOperation(grant.grant.grantId) }, { signal: controller.signal });
    expect(reply).toMatchObject({ type: 'done' });
    expect(reply.type === 'done' && ['cancelled', 'failed', 'unavailable'].includes(reply.outcome)).toBe(true);
    expect(target.get('sessionNavigator.sources')).toEqual(mode === 'same-layer' ? [claude, unrelated] : prior);
    expect(target.has('sessionNavigator.sources')).toBe(mode === 'same-layer' || workspace);
    expect(other.get('sessionNavigator.sources')).toEqual(mode === 'other-layer' ? [unrelated] : undefined);
    expect(host.configurationWrites.every(write => write.target === (workspace ? 2 : 1))).toBe(true);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each([false, true])('rejects a queued grant after Workspace owner presence changes from %s', async workspace => {
    const claude = { ...host.roots[0]!, provider: 'claude' as const };
    host.roots = [claude]; host.config.delete('sessionNavigator.sources');
    const blocker: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(join(root, 'blocking.jsonl')).href };
    const initialLayer = workspace ? host.workspaceConfig : host.config;
    initialLayer.set(SOURCES_SETTING, [blocker]);
    const grant = await studioRequest({ type: 'connect', providerId: 'claude', operationId: studioOperationId() });
    if (grant.type !== 'source-grant') throw new Error('Expected explicit consent');
    const release = await holdSourceRemoval(blocker);
    const enqueue = vi.spyOn(SourceAuthorizationTransactions.prototype, 'authorizeSourceSettings');
    const confirming = studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'claude',
      operationId: grantOperation(grant.grant.grantId) });
    try {
      await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
      if (workspace) host.workspaceConfig.delete(SOURCES_SETTING);
      else host.workspaceConfig.set(SOURCES_SETTING, []);
    } finally {
      expect(await release()).toMatchObject({ outcome: 'cancelled' });
    }
    expect(await confirming).toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(host.config.get(SOURCES_SETTING)).toEqual(workspace ? undefined : [blocker]);
    expect(host.workspaceConfig.get(SOURCES_SETTING)).toEqual(workspace ? undefined : []);
    expect(host.configurationWrites).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'cancelled', 'lost-response', 'owner-removed'] as const)('keeps Workspace last-source removal isolated when %s', async mode => {
    const claude = { ...host.roots[0]!, provider: 'claude' as const };
    host.roots = [claude];
    host.config.set('sessionNavigator.sources', [claude]);
    host.workspaceConfig.set('sessionNavigator.sources', [claude]);
    await studioPage();
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    const generation = store.getSourcePageState(sourceIdFor(claude))?.generation ?? 'unscanned';
    const controller = new AbortController();
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      host.workspaceConfig.set(key, value);
      if (mode === 'cancelled') controller.abort();
      if (mode === 'lost-response') throw new Error('Synthetic lost removal response');
      if (mode === 'owner-removed') { host.workspaceConfig.delete(key); host.overridden = true; }
    }).mockImplementationOnce(() => { host.overridden = false; });
    const reply = await studioRequest({ type: 'source-remove', selected: { sourceId: sourceIdFor(claude), generation } }, { signal: controller.signal });
    expect(host.configurationWrites.length).toBeGreaterThan(0);
    expect(reply).toMatchObject({ type: 'done', outcome: mode === 'accepted' ? 'accepted' : mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([claude]);
    expect(host.workspaceConfig.has('sessionNavigator.sources')).toBe(mode !== 'owner-removed');
    expect(host.workspaceConfig.get('sessionNavigator.sources')).toEqual(mode === 'owner-removed' ? undefined : mode === 'accepted' ? [] : [claude]);
    expect(host.configurationWrites.every(write => write.target === 2)).toBe(true);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each([false, true])('chooses enablement independently of Workspace source ownership=%s', async workspaceSources => {
    if (workspaceSources) host.workspaceConfig.set('sessionNavigator.sources', host.roots);
    host.config.set('sessionNavigator.enabled', false);
    if (!workspaceSources) host.workspaceConfig.set('sessionNavigator.enabled', false);
    expect(await studioRequest({ type: 'enable' }, { sourceId: sourceIdFor(host.roots[0]!) })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.configurationWrites).toEqual([{ key: 'sessionNavigator.enabled', value: true, target: workspaceSources ? 1 : 2 }]);
    expect((workspaceSources ? host.config : host.workspaceConfig).get('sessionNavigator.enabled')).toBe(true);
    expect(host.config.get('sessionNavigator.enabled')).toBe(workspaceSources);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each([
    { workspace: false, mode: 'lost-response' },
    { workspace: true, mode: 'rejected' },
    { workspace: true, mode: 'lost-response' },
    { workspace: false, mode: 'owner-added' },
    { workspace: true, mode: 'other-layer' },
  ] as const)('keeps enablement compensation in its own scope, Workspace=$workspace, $mode', async ({ workspace, mode }) => {
    host.config.delete('sessionNavigator.enabled');
    if (workspace) host.workspaceConfig.set('sessionNavigator.enabled', false);
    const target = workspace ? host.workspaceConfig : host.config;
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      expect(key).toBe('sessionNavigator.enabled');
      if (mode === 'rejected') throw new Error('Synthetic policy rejection');
      target.set(key, value);
      if (mode === 'owner-added') host.workspaceConfig.set(key, false);
      else {
        if (mode === 'other-layer') host.config.set(key, true);
        throw new Error('Synthetic lost enablement response');
      }
    });
    const enabling = studioRequest({ type: 'enable' }, { sourceId: sourceIdFor(host.roots[0]!) });
    if (mode === 'owner-added') await expect(enabling).resolves.toMatchObject({ type: 'done', outcome: 'failed' });
    else await expect(enabling).rejects.toThrow(/Synthetic (policy rejection|lost enablement response)/u);
    expect(target.get('sessionNavigator.enabled')).toBe(workspace ? false : undefined);
    expect(host.config.get('sessionNavigator.enabled')).toBe(mode === 'other-layer' ? true : undefined);
    expect(host.workspaceConfig.get('sessionNavigator.enabled')).toBe(workspace || mode === 'owner-added' ? false : undefined);
    expect(host.configurationWrites.every(write => write.target === (workspace ? 2 : 1))).toBe(true);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each([
    { provider: 'claude', alreadyGranted: false }, { provider: 'claude', alreadyGranted: true },
    { provider: 'codex', alreadyGranted: false }, { provider: 'pi', alreadyGranted: false },
    { provider: 'kimi', alreadyGranted: false },
  ] as const)('composes the production browse owner with real $provider catalog rows, alreadyGranted=$alreadyGranted', async ({ provider, alreadyGranted }) => {
    tree.dispose();
    const registry = new RevealIntentRegistry();
    tree = createTree(registry);
    tree.start();
    const homeDirectory = join(root, 'synthetic-home');
    const sessionId = 'synthetic-visible';
    const label = 'Synthetic visible session';
    const timestamp = '2026-01-02T00:00:00.000Z';
    const fixtures = {
      claude: { path: ['.claude', 'projects', 'synthetic-project', 'visible.jsonl'], rows: [
        { type: 'user', sessionId, message: { role: 'user', content: label } },
      ] },
      codex: { path: ['.codex', 'sessions', 'rollout-2026-01-02T00-00-00-synthetic.jsonl'], rows: [
        { type: 'session_meta', payload: { id: sessionId, timestamp } },
        { type: 'event_msg', payload: { type: 'user_message', message: label } },
      ] },
      pi: { path: ['.pi', 'agent', 'sessions', 'visible.jsonl'], rows: [
        { type: 'session', version: 3, id: sessionId, timestamp, cwd: homeDirectory },
        { type: 'session_info', id: 'info', parentId: sessionId, timestamp, name: label },
      ] },
      kimi: { path: ['.kimi-code', 'sessions', 'wd_synthetic_0123456789ab', sessionId, 'agents', 'main', 'wire.jsonl'], rows: [
        { type: 'message', role: 'user', content: label },
      ] },
    };
    const fixture = fixtures[provider];
    const transcriptPath = join(homeDirectory, ...fixture.path);
    await mkdir(dirname(transcriptPath), { recursive: true });
    await writeFile(transcriptPath, fixture.rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    if (provider === 'codex') {
      const db = new DatabaseSync(join(homeDirectory, '.codex', 'state_5.sqlite'));
      try {
        db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, recency_at INTEGER NOT NULL, title TEXT NOT NULL, preview TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0)');
        db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(sessionId, transcriptPath, 1000, 1000, 1000, label, label, 0);
      } finally { db.close(); }
    }
    if (provider === 'kimi') {
      await writeFile(join(dirname(transcriptPath), '..', '..', 'state.json'), JSON.stringify({ id: sessionId, title: label, isCustomTitle: true }));
    }
    const { discoverDefaultSources } = await vi.importActual<typeof import('../../src/experimental/session-navigator/source-config')>('../../src/experimental/session-navigator/source-config');
    const [setting] = discoverDefaultSources({ env: {}, homeDirectory });
    if (setting?.provider !== provider) throw new Error(`Expected synthetic ${provider} home discovery`);
    host.roots = [setting]; host.config.set('sessionNavigator.sources', alreadyGranted ? [setting] : []);
    host.config.set('sessionNavigator.enabled', alreadyGranted);
    const { createSessionNavigatorProvider } = await vi.importActual<typeof import('../../src/experimental/session-navigator/provider-factory')>('../../src/experimental/session-navigator/provider-factory');
    const adapter = createSessionNavigatorProvider(setting);
    host.scan.mockImplementation((signal: AbortSignal, budget: SessionNavigatorBudget) => adapter.scan(signal, budget));
    host.probe.mockImplementation((signal: AbortSignal) => adapter.probe(signal));
    const sourceId = sourceIdFor(setting);
    let current: SessionsBrowseCurrent = { generation: 'synthetic-workbench', revision: 1,
      scope: { provider: 'all', sort: 'activity' }, enabled: alreadyGranted, active: true };
    const queue: StudioSessionsRequest[] = [];
    const actions: StudioSessionsRequest['type'][] = [];
    let page: Extract<StudioSessionsReply, { type: 'page' }> | undefined;
    const coordinator = new SessionsBrowseCoordinator({
      current: () => current,
      send: (type, flow) => { queue.push(createSessionsBrowseRequest(type, flow)); },
      selectScope: (scope, revision) => { current = { ...current, scope, revision }; },
      list: (scope, revision) => { queue.push({ version: 1, revision, scope, type: 'list' }); },
      fail: (_flow, phase) => { throw new Error(`Unexpected browse failure at ${phase}`); },
    });
    tree.attachEmbeddedPanel(studioViewId, true, true);
    const signal = new AbortController().signal;
    coordinator.begin(createSessionsBrowseFlow(1, 'connect', current.generation, current.revision, current.scope, provider, studioOperationId()));
    while (queue.length) {
      if (actions.length > 20) throw new Error('Production browse owner did not settle');
      const request = queue.shift()!; actions.push(request.type);
      expect(isStudioSessionsRequest(request)).toBe(true);
      const reply = await tree.handleEmbeddedSessions(studioViewId, request, signal, () => true);
      expect(isStudioSessionsReply(reply)).toBe(true);
      if (reply.type === 'source-grant') {
        expect(request.type).toBe('connect');
        if (request.type !== 'connect') throw new Error('Expected production Connect request');
        expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
        const confirmation: StudioSessionsRequest = { version: 1, revision: request.revision, scope: request.scope,
          type: 'source-grant-confirm', grantId: reply.grant.grantId, providerId: provider, operationId: request.operationId };
        actions.push(confirmation.type);
        const confirmed = await tree.handleEmbeddedSessions(studioViewId, confirmation, signal, () => true);
        expect(isStudioSessionsReply(confirmed)).toBe(true);
        expect(confirmed).toMatchObject({ type: 'done', outcome: 'accepted', selectedSourceId: sourceId });
        expect(host.config.get('sessionNavigator.sources')).toEqual([setting]);
        expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
        if (confirmed.type !== 'done') throw new Error('Expected source registration readback');
        coordinator.receive(1, 'connect', confirmed);
      } else if (reply.type === 'page') page = reply;
      else {
        if (reply.type !== 'done' || !['attention', 'enable', 'refresh'].includes(request.type)) throw new Error('Unexpected browse reply');
        if (request.type === 'enable') current = { ...current, enabled: host.config.get('sessionNavigator.enabled') === true };
        if (request.type === 'attention' || request.type === 'enable' || request.type === 'refresh') coordinator.receive(1, request.type, reply);
      }
    }
    expect(actions).toEqual(['attention', 'connect', 'source-grant-confirm', 'attention', ...(alreadyGranted ? [] : ['enable']), 'refresh', 'list']);
    expect(current.scope.sourceId).toBe(sourceId);
    if (!page) throw new Error('Expected real catalog page');
    expect(page.rows).toMatchObject([{ providerId: provider, sourceId, label }]);
    const [row] = page.rows;
    if (row === undefined) throw new Error('Expected the catalog session row');
    host.execute.mockImplementationOnce(async (_command, uri: vscode.Uri) => {
      const ticket = registry.take(uri.toString());
      if (ticket === undefined) throw new Error('Expected the editor reveal intent');
      ticket.complete({ outcome: 'shown', anchorOrdinal: '0', requestId: 'synthetic-reveal', documentId: 'synthetic-document', generation: 'synthetic-generation' });
    });
    const opened = await tree.handleEmbeddedSessions(studioViewId, {
      version: 1, revision: current.revision, scope: current.scope, type: 'open',
      selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId },
    }, signal, () => true);
    expect(opened).toMatchObject({ type: 'done', outcome: 'shown' });
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', expect.objectContaining({ fsPath: transcriptPath }), 'jsonlView.editor');
    const html = renderToStaticMarkup(createElement(StudioSessionsTree, {
      state: {
        scope: current.scope,
        enabled: page.enabled,
        busy: false,
        sources: page.sources,
        rows: page.rows,
        hasNext: false,
        hasPrevious: false,
        onNext: () => {},
        onPrevious: () => {},
        onScope: () => {},
        onAction: () => {},
      },
      providers: [{ id: provider, label: provider }],
      onConnect: () => {},
      renderSourceActions: () => null,
      renderSession: row => createElement('button', { type: 'button' }, row.label),
    }));
    expect(html).toContain(label);
    expect(html).not.toContain('No session snapshot yet');
    expect(host.config.get('sessionNavigator.sources')).toEqual([setting]);
    expect(coordinator.currentFlow).toBeUndefined();
  });

  it('routes Connect, Enable and Refresh from SPA provider selection without native pickers', async () => {
    const codex = host.roots[0]!;
    const claudePath = join(root, 'claude-provider'); await mkdir(claudePath);
    const claude = { provider: 'claude' as const, rootUri: pathToFileURL(claudePath).toString() };
    host.roots = [codex, claude];
    host.config.set('sessionNavigator.sources', [codex]);
    host.config.set('sessionNavigator.enabled', false);
    const before = await studioPage();
    expect(before.sources.map(source => source.provider)).toEqual(['codex']);
    const grant = await studioRequest({ type: 'connect', providerId: 'claude', operationId: studioOperationId() });
    expect(grant.type).toBe('source-grant');
    if (grant.type !== 'source-grant') throw new Error('Expected SPA Connect to return an explicit grant.');
    expect(host.config.get('sessionNavigator.sources')).toEqual([codex]);
    expect(host.scan).not.toHaveBeenCalled();
    expect(await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'claude', operationId: grantOperation(grant.grant.grantId) }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    const claudeId = sourceIdFor(claude);
    expect(host.config.get('sessionNavigator.sources')).toEqual([codex, claude]);
    expect(await studioRequest({ type: 'enable' }, { sourceId: claudeId })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.enabled')).toBe(true);
    host.scan.mockClear(); host.probe.mockClear();
    expect(await studioRequest({ type: 'refresh' }, { sourceId: claudeId })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.scan.mock.calls.map(call => call[2])).toEqual(['claude']);
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled();
  });

  it('keeps an unconfirmed Connect grant bound to its SPA consumer while another view refreshes', async () => {
    const codex = host.roots[0]!;
    const claudePath = join(root, 'claude-provider'); const piPath = join(root, 'pi-provider');
    await mkdir(claudePath); await mkdir(piPath);
    const claude = { provider: 'claude' as const, rootUri: pathToFileURL(claudePath).toString() };
    const pi = { provider: 'pi' as const, rootUri: pathToFileURL(piPath).toString() };
    host.roots = [codex, claude, pi]; host.config.set('sessionNavigator.sources', [codex, claude]);
    await tree.refresh();
    const codexId = sourceIdFor(codex); const claudeId = sourceIdFor(claude);
    const signal = new AbortController().signal;
    const codexScope = { provider: 'all', sourceId: codexId, sort: 'activity' } as const;
    const claudeScope = { provider: 'all', sourceId: claudeId, sort: 'activity' } as const;
    tree.attachEmbeddedPanel('spa-connect-a', true, true); tree.attachEmbeddedPanel('spa-connect-b', true, true);
    await tree.handleEmbeddedSessions('spa-connect-a', { version: 1, revision: 1, scope: codexScope, type: 'attention', active: true }, signal, () => true);
    await tree.handleEmbeddedSessions('spa-connect-b', { version: 1, revision: 1, scope: claudeScope, type: 'attention', active: true }, signal, () => true);
    const operationId = studioOperationId();
    const grant = await tree.handleEmbeddedSessions('spa-connect-a', { version: 1, revision: 1, scope: codexScope,
      type: 'connect', providerId: 'pi', operationId }, signal, () => true);
    expect(grant.type).toBe('source-grant');
    if (grant.type !== 'source-grant') throw new Error('Expected a pending provider grant.');
    expect(host.config.get('sessionNavigator.sources')).toEqual([codex, claude]);
    expect(await tree.handleEmbeddedSessions('spa-connect-b', { version: 1, revision: 1, scope: claudeScope, type: 'refresh' }, signal, () => true))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    await tree.handleEmbeddedSessions('spa-connect-a', { version: 1, revision: 2, scope: codexScope, type: 'attention', active: true }, signal, () => true);
    expect(await tree.handleEmbeddedSessions('spa-connect-a', { version: 1, revision: 1, scope: codexScope,
      type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'pi', operationId }, signal, () => true))
      .toMatchObject({ type: 'done', outcome: 'stale' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([codex, claude]);
    expect(host.scan.mock.calls.map(call => call[2])).toEqual(['codex', 'claude']);
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    tree.detachEmbeddedPanel('spa-connect-a'); tree.detachEmbeddedPanel('spa-connect-b');
  });
  it('reports a failed explicit refresh when the selected provider scan throws, then retries successfully', async () => {
    const sourceId = sourceIdFor(host.roots[0]!);
    const signal = new AbortController().signal;
    const scope = { provider: 'all', sourceId, sort: 'activity' } as const;
    await tree.refresh();
    tree.attachEmbeddedPanel('spa-refresh-error', true, true);
    await tree.handleEmbeddedSessions('spa-refresh-error', { version: 1, revision: 1, scope, type: 'attention', active: true }, signal, () => true);
    await probeVisibleSources();
    host.scan.mockReset().mockRejectedValueOnce(new Error('temporary source read failure')).mockResolvedValue(snapshot);
    host.probe.mockReset().mockResolvedValue('changed');

    expect(await tree.handleEmbeddedSessions('spa-refresh-error', { version: 1, revision: 1, scope, type: 'refresh' }, signal, () => true))
      .toMatchObject({ type: 'done', outcome: 'failed' });
    const failedPage = await tree.handleEmbeddedSessions('spa-refresh-error', { version: 1, revision: 1, scope, type: 'list' }, signal, () => true);
    expect(failedPage).toMatchObject({ type: 'page', sources: [{ sourceId, status: 'error' }], rows: [{ nativeId: 'thread-1' }] });

    expect(await tree.handleEmbeddedSessions('spa-refresh-error', { version: 1, revision: 1, scope, type: 'refresh' }, signal, () => true))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    const recoveredPage = await tree.handleEmbeddedSessions('spa-refresh-error', { version: 1, revision: 1, scope, type: 'list' }, signal, () => true);
    expect(recoveredPage).toMatchObject({ type: 'page', sources: [{ sourceId, status: 'cached' }] });
    expect(host.scan).toHaveBeenCalledTimes(2);
    tree.detachEmbeddedPanel('spa-refresh-error');
  });

  it('routes Add Source file, folder and paste actions from the SPA without opening native business UI', async () => {
    host.dialog.mockResolvedValue(undefined);
    const settingsBefore = JSON.stringify(host.config.get('sessionNavigator.sources'));
    for (const action of ['file', 'folder'] as const) {
      expect(await studioRequest({ type: 'add-source', action, operationId: studioOperationId() }))
        .toMatchObject({ type: 'done', outcome: 'cancelled' });
    }
    expect(host.dialog).toHaveBeenCalledTimes(2);
    expect(await studioRequest({ type: 'add-source', action: 'paste', text: '{"synthetic":true}\n', operationId: studioOperationId() }))
      .toMatchObject({ type: 'previews', previews: [{ status: 'temporary', recordCount: 1, savedCopy: false }] });
    const previews = await studioRequest({ type: 'previews-list' });
    expect(previews).toMatchObject({ type: 'previews', previews: [{ status: 'temporary', sizeBytes: Buffer.byteLength('{"synthetic":true}\n') }] });
    if (previews.type === 'previews') expect(previews.previews[0]).not.toHaveProperty('text');
    expect(JSON.stringify(host.config.get('sessionNavigator.sources'))).toBe(settingsBefore);
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
    expect(host.intake).not.toHaveBeenCalled(); expect(host.previewText).toHaveBeenCalledOnce(); expect(host.previewUri).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('keeps Collections CRUD/membership/refresh separate from lower rows, sorting, authorization and scans', async () => {
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured source.');
    const lowerBefore = await studioPage(sourceId);
    host.focus?.({ focused: false });
    const settingsBefore = JSON.stringify([...host.config]);
    host.scan.mockClear(); host.probe.mockClear(); host.updates.mockClear(); host.execute.mockClear();
    host.input.mockClear(); host.picker.mockClear(); host.nativePicker.mockClear();
    const collection = await createStudioCollection('Work');
    const session = (await studioPage(sourceId)).rows[0];
    if (session === undefined) throw new Error('Expected an authorized SPA session row.');
    const entry = await addStudioReference(collection.collectionId, { providerId: 'codex', sourceId, nativeId: session.nativeId, referenceKind: 'session' });
    expect(entry).toMatchObject({ available: true, generation: session.generation, label: 'A real session boundary' });
    expect(await studioMutation({ action: 'renameCollection', collectionId: collection.collectionId, displayName: 'Renamed' })).toMatchObject({ type: 'done', outcome: 'accepted' });
    const renamed = await studioCollections(collection.collectionId);
    expect(await studioMutation({ action: 'removeEntry', collectionId: collection.collectionId, entryId: entry.entryId }, renamed.metadataRevision))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioCollections(collection.collectionId)).entries).toEqual([]);
    const current = await studioCollections();
    expect(await studioMutation({ action: 'deleteCollection', collectionId: collection.collectionId }, current.metadataRevision))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioPage(sourceId)).rows).toEqual(lowerBefore.rows);
    expect(JSON.stringify([...host.config])).toBe(settingsBefore);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.execute).not.toHaveBeenCalled(); expect(host.previewUri).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
  });

  it('links an existing collection member into another collection and keeps duplicate/unavailable cases metadata-only', async () => {
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured source.');
    const session = (await studioPage(sourceId)).rows[0];
    if (session === undefined) throw new Error('Expected an authorized SPA session row.');
    host.scan.mockClear(); host.probe.mockClear(); host.updates.mockClear();
    const work = await createStudioCollection('Work');
    const review = await createStudioCollection('Review');
    const offline = await createStudioCollection('Offline');
    const identity: StudioCollectionIdentity = { providerId: 'codex', sourceId, nativeId: session.nativeId, referenceKind: 'session' };
    const first = await addStudioReference(work.collectionId, identity);
    const duplicate = await studioMutation({ action: 'addEntry', collectionId: work.collectionId, identity });
    expect(duplicate).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioCollections(work.collectionId)).entries).toHaveLength(1);
    expect(await studioMutation({ action: 'addEntry', collectionId: review.collectionId, identity })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioCollections(review.collectionId)).entries).toMatchObject([{ nativeId: session.nativeId, available: true }]);
    host.config.set('sessionNavigator.sources', []);
    const unavailable = await studioCollections(work.collectionId);
    expect(unavailable.entries[0]).toMatchObject({ entryId: first.entryId, available: false });
    expect(unavailable.entries[0]).not.toHaveProperty('label');
    expect(await studioRequest({ type: 'collection-open', selected: { collectionId: work.collectionId, entryId: first.entryId } }))
      .toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(await studioMutation({ action: 'addEntry', collectionId: offline.collectionId, identity }, unavailable.metadataRevision))
      .toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect((await studioCollections(offline.collectionId)).entries).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });

  it('rebinds a selected SPA Collection reference through exact identity and generation CAS', async () => {
    host.scan.mockResolvedValue({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [...snapshot.snapshot.entities,
      { ...snapshot.snapshot.entities[0]!, nativeId: 'thread-2', label: 'Replacement session' }] } });
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured source.');
    const page = await studioPage(sourceId);
    const original = page.rows.find((row) => row.nativeId === 'thread-1');
    const replacement = page.rows.find((row) => row.nativeId === 'thread-2');
    if (original === undefined || replacement === undefined) throw new Error('Expected both SPA session identities.');
    const before = await studioPage(sourceId);
    host.focus?.({ focused: false }); await probeVisibleSources(); host.probe.mockClear();
    const collection = await createStudioCollection('Work');
    const oldEntry = await addStudioReference(collection.collectionId, { providerId: 'codex', sourceId, nativeId: original.nativeId, referenceKind: 'session' });
    const metadata = await studioCollections(collection.collectionId);
    expect(await studioRequest({ type: 'collection-select-reference', purpose: 'rebind', collectionId: collection.collectionId,
      entryId: oldEntry.entryId, identity: { providerId: 'codex', sourceId, nativeId: replacement.nativeId, referenceKind: 'session' },
      expectedGeneration: replacement.generation, expectedOriginalGeneration: original.generation,
      metadataRevision: metadata.metadataRevision, operationId: studioOperationId() }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    const rebound = await studioCollections(collection.collectionId);
    expect(rebound.entries).toMatchObject([{ entryId: oldEntry.entryId, available: true, nativeId: 'thread-2', generation: replacement.generation }]);
    expect((await studioPage(sourceId)).rows).toEqual(before.rows);
    expect(host.scan).toHaveBeenCalledTimes(1); expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
  });

  it('opens a SPA Collection exact-file identity only while its authorized path remains a file', async () => {
    const registered = join(root, 'registered.jsonl'); await writeFile(registered, '{}\n');
    host.roots = [{ provider: 'generic', rootUri: pathToFileURL(registered).toString() }]; host.config.set('sessionNavigator.sources', host.roots);
    await tree.refresh();
    const sources = (await studioPage()).sources;
    const exactFile = sources.find((source) => source.reference.referenceKind === 'file');
    if (exactFile === undefined) throw new Error('Expected an authorized exact-file source DTO.');
    const collection = await createStudioCollection('Files');
    const entry = await addStudioReference(collection.collectionId, exactFile.reference);
    host.execute.mockClear();
    expect(await studioRequest({ type: 'collection-open', selected: { collectionId: collection.collectionId, entryId: entry.entryId } }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', expect.objectContaining({ fsPath: registered }), 'jsonlView.editor');
    await rm(registered); await mkdir(registered); host.execute.mockClear();
    expect(await studioRequest({ type: 'collection-open', selected: { collectionId: collection.collectionId, entryId: entry.entryId } }))
      .toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(host.execute).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
  });

  it('keeps the upper board usable while Sessions is disabled and cancelled creation leaves no database', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const catalogOpen = vi.spyOn(CollectionsStore, 'open');
    const cancelled = new AbortController(); cancelled.abort();
    expect(await studioRequest({ type: 'collection-mutate', mutation: { action: 'createCollection', displayName: 'Cancelled' },
      metadataRevision: '0', operationId: studioOperationId() }, { signal: cancelled.signal })).toMatchObject({ type: 'done', outcome: 'cancelled' });
    await expect(stat(join(root, 'collections', 'metadata.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await createStudioCollection('Offline collection')).toMatchObject({ displayName: 'Offline collection' });
    expect(catalogOpen).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
    expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });

  it('recovers a committed UI command before accepting new intent after host recreation', async () => {
    const apply = CollectionsStore.prototype.applyMutation;
    const response = vi.spyOn(CollectionsStore.prototype, 'applyMutation').mockImplementationOnce(function (this: CollectionsStore, command) {
      apply.call(this, command); throw new Error('simulated lost result');
    });
    expect(await studioMutation({ action: 'createCollection', displayName: 'Once' })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(pendingCollectionCommands()).toBe(1);
    response.mockRestore(); tree.dispose(); tree = createTree(); tree.start();
    expect((await studioCollections()).collections).toMatchObject([{ displayName: 'Once' }]);
    expect(pendingCollectionCommands()).toBe(0); expect(host.persist).not.toHaveBeenCalled();
    await createStudioCollection('Once');
    expect((await studioCollections()).collections).toHaveLength(2);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
  });

  it('does not mutate collection metadata if the accepted command cannot be persisted', async () => {
    const apply = vi.spyOn(CollectionsStore.prototype, 'applyMutation');
    vi.spyOn(CollectionsStore.prototype, 'acceptPendingMutation').mockImplementationOnce(() => { throw new Error('persistence unavailable'); });
    expect(await studioMutation({ action: 'createCollection', displayName: 'Unsaved' })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(apply).not.toHaveBeenCalled();
    expect((await studioCollections()).collections).toEqual([]);
  });

  it.each(['before', 'after'] as const)('does not report a successful collection command as retryable when cleanup fails %s COMMIT', async (stage) => {
    const complete = CollectionsStore.prototype.completePendingMutation;
    const cleanup = vi.spyOn(CollectionsStore.prototype, 'completePendingMutation').mockImplementationOnce(function (this: CollectionsStore, command) {
      if (stage === 'before') throw new Error('cleanup unavailable');
      const original = DatabaseSync.prototype.exec;
      const exec = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
        original.call(this, sql);
        if (sql === 'COMMIT') throw new Error('lost cleanup COMMIT response');
      });
      try { complete.call(this, command); } finally { exec.mockRestore(); }
    });
    expect(await studioMutation({ action: 'createCollection', displayName: 'Once' })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.warning).not.toHaveBeenCalled();
    expect(pendingCollectionCommands()).toBe(stage === 'before' ? 1 : 0);
    expect((await studioCollections()).collections).toMatchObject([{ displayName: 'Once' }]);
    cleanup.mockRestore();
    expect(await studioRequest({ type: 'collections-retry' })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioCollections()).collections).toMatchObject([{ displayName: 'Once' }]);
    expect(pendingCollectionCommands()).toBe(0); expect(host.warning).not.toHaveBeenCalled();
  });

  it('retains pending commands and refuses to recreate a missing metadata database', async () => {
    host.state.set(COLLECTIONS_PENDING_PREFIX + 'retained', { version: 1, command: {} });
    expect(await studioRequest({ type: 'collections-retry' })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(await studioMutation({ action: 'createCollection', displayName: 'Must not recreate' }, '0')).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.input).not.toHaveBeenCalled();
    await expect(stat(join(root, 'collections', 'metadata.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(host.state.has(COLLECTIONS_PENDING_PREFIX + 'retained')).toBe(true);
  });

  it('keeps metadata readable when a pending command conflicts after restart and pauses new changes', async () => {
    expect(await studioMutation({ action: 'createCollection', displayName: 'Retained' })).toMatchObject({ type: 'done', outcome: 'accepted' });
    const interrupted = vi.spyOn(CollectionsStore.prototype, 'applyMutation').mockImplementationOnce(() => { throw new CollectionsError('STORE_BUSY'); });
    expect(await studioMutation({ action: 'createCollection', displayName: 'Pending' })).toMatchObject({ type: 'done', outcome: 'failed' });
    interrupted.mockRestore(); tree.dispose();
    const independent = await CollectionsStore.open(join(root, 'collections', 'metadata.sqlite'));
    try { independent.createCollection('Independent', '1'); } finally { independent.close(); }
    tree = createTree(); tree.start();
    expect((await studioCollections()).collections).toHaveLength(2);
    expect(pendingCollectionCommands()).toBe(1);
    host.input.mockClear();
    expect(await studioMutation({ action: 'createCollection', displayName: 'Must wait' })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.input).not.toHaveBeenCalled();
    expect(await studioRequest({ type: 'collections-retry' })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect((await studioCollections()).collections).toHaveLength(2);
    expect(pendingCollectionCommands()).toBe(1); expect(host.persist).not.toHaveBeenCalled();
  });

  it('does not write after disposal during pending persistence and replays the accepted intent on recreation', async () => {
    let release!: () => void;
    const accept = CollectionsStore.prototype.acceptPendingMutation;
    vi.spyOn(CollectionsStore.prototype, 'acceptPendingMutation').mockImplementationOnce(async function (this: CollectionsStore, command) {
      accept.call(this, command); await new Promise<void>((resolve) => { release = resolve; });
    });
    const command = studioMutation({ action: 'createCollection', displayName: 'Accepted before disposal' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    tree.dispose(); release(); await command;
    const disk = new DatabaseSync(join(root, 'collections', 'metadata.sqlite'), { readOnly: true });
    try { expect(disk.prepare('SELECT count(*) AS n FROM user_collection').get()?.n).toBe(0); } finally { disk.close(); }
    expect(pendingCollectionCommands()).toBe(1);
    tree = createTree(); tree.start();
    expect((await studioCollections()).collections).toMatchObject([{ displayName: 'Accepted before disposal' }]);
    expect(pendingCollectionCommands()).toBe(0); expect(host.persist).not.toHaveBeenCalled();
  });

  it('rejects a stale SPA metadata revision without changing Collection state', async () => {
    const before = await studioCollections();
    const collection = await createStudioCollection('Fresh');
    const current = await studioCollections();
    expect(current.metadataRevision).not.toBe(before.metadataRevision);
    const stale = await studioRequest({ type: 'collection-mutate', mutation: { action: 'createCollection', displayName: 'Stale' },
      metadataRevision: before.metadataRevision, operationId: studioOperationId() });
    expect(stale).toMatchObject({ type: 'done', outcome: 'failed' });
    expect((await studioCollections()).collections).toEqual([collection]);
    expect(pendingCollectionCommands()).toBe(0);
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });
  it('discards a late collection prompt after disposal without creating metadata or authorizing sources', async () => {
    const signal = new AbortController();
    const pending = studioRequest({ type: 'collection-mutate', mutation: { action: 'createCollection', displayName: 'Too late' },
      metadataRevision: '0', operationId: studioOperationId() }, { signal: signal.signal, isCurrent: () => false });
    signal.abort();
    expect(await pending).toMatchObject({ type: 'done', outcome: 'cancelled' });
    await expect(stat(join(root, 'collections', 'metadata.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(host.scan).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
  });

  it('opens a collection session directly in JsonlView and rejects revocation during its probe', async () => {
    await mkdir(join(root, 'provider', 'sessions'), { recursive: true });
    await writeFile(join(root, 'provider', 'sessions', 'thread.jsonl'), '{}\n');
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured source.');
    const session = (await studioPage(sourceId)).rows[0];
    if (session === undefined) throw new Error('Expected an SPA session row.');
    const collection = await createStudioCollection('Work');
    const entry = await addStudioReference(collection.collectionId, { providerId: 'codex', sourceId, nativeId: session.nativeId, referenceKind: 'session' });
    const open = vi.spyOn(tree, 'reveal').mockResolvedValueOnce({ outcome: 'shown' } as never);
    expect(await studioRequest({ type: 'collection-open', selected: { collectionId: collection.collectionId, entryId: entry.entryId } }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(open).toHaveBeenCalledOnce();
    host.focus?.({ focused: false }); await probeVisibleSources();
    let complete!: (value: string) => void;
    host.probe.mockImplementationOnce(() => new Promise<string>((resolve) => { complete = resolve; }));
    const pending = studioRequest({ type: 'collection-open', selected: { collectionId: collection.collectionId, entryId: entry.entryId } });
    await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
    host.config.set('sessionNavigator.sources', []); complete('stable');
    expect(await pending).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('opens temporary and saved preview targets through URI-free SPA metadata', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const sourceText = '{"preview":"synthetic"}\n';
    await studioRequest({ type: 'add-source', action: 'paste', text: sourceText, operationId: studioOperationId() });
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    let listed = await studioRequest({ type: 'previews-list' });
    expect(listed).toMatchObject({ type: 'previews', previews: [{ previewId: preview.id, savedCopy: false }] });
    if (listed.type === 'previews') {
      expect(listed.previews[0]).not.toHaveProperty('sourceUri');
      expect(listed.previews[0]).not.toHaveProperty('savedUri');
      expect(listed.previews[0]).not.toHaveProperty('text');
    }
    expect(await studioRequest({ type: 'preview-open', previewId: preview.id, target: 'saved-copy' }))
      .toMatchObject({ type: 'done', outcome: 'unavailable' });
    host.execute.mockClear();
    expect(await studioRequest({ type: 'preview-open', previewId: preview.id, target: 'temporary' }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', preview.sourceUri, 'jsonlView.editor');

    const savedPath = join(root, 'saved-preview-target.jsonl');
    const savedUri = { scheme: 'file', authority: '', query: '', fragment: '', fsPath: savedPath,
      toString: () => pathToFileURL(savedPath).toString() } as vscode.Uri;
    host.dialog.mockResolvedValueOnce(savedUri);
    const bytesBefore = await readFile(preview.sourceUri.fsPath);
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(await readFile(savedPath)).toEqual(bytesBefore);
    expect(await readFile(preview.sourceUri.fsPath)).toEqual(bytesBefore);
    listed = await studioRequest({ type: 'previews-list' });
    expect(listed).toMatchObject({ type: 'previews', previews: [{ previewId: preview.id, savedCopy: true, status: 'saved' }] });
    if (listed.type === 'previews') expect(listed.previews[0]).not.toHaveProperty('savedUri');
    host.execute.mockClear();
    expect(await studioRequest({ type: 'preview-open', previewId: preview.id, target: 'saved-copy' }))
      .toMatchObject({ type: 'done', outcome: 'shown' });
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', expect.objectContaining({ fsPath: savedUri.fsPath }), 'jsonlView.editor');
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
  });

  it('keeps a temporary preview intact and creates no source or Collection state when SPA Save As is cancelled', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const sourceText = '{"kept":true}\n';
    await studioRequest({ type: 'add-source', action: 'paste', text: sourceText, operationId: studioOperationId() });
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    const bytesBefore = await readFile(preview.sourceUri.fsPath);
    host.dialog.mockResolvedValueOnce(undefined);
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id }))
      .toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(await readFile(preview.sourceUri.fsPath)).toEqual(bytesBefore);
    expect(await studioRequest({ type: 'previews-list' }))
      .toMatchObject({ type: 'previews', previews: [{ previewId: preview.id, status: 'temporary', savedCopy: false }] });
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expect(host.updates).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
    await expect(stat(join(root, 'collections', 'metadata.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('adds a saved preview as an exact-file source only after SPA grant confirmation', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const sourceText = '{"savedSource":true}\n';
    await studioRequest({ type: 'add-source', action: 'paste', text: sourceText, operationId: studioOperationId() });
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    const savedPath = join(root, 'saved-source-preview.jsonl');
    const savedUri = { scheme: 'file', authority: '', query: '', fragment: '', fsPath: savedPath,
      toString: () => pathToFileURL(savedPath).toString() } as vscode.Uri;
    host.dialog.mockResolvedValueOnce(savedUri);
    expect(await studioRequest({ type: 'preview-save-as', previewId: preview.id }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    const beforeSources = [...host.roots];
    const grant = await studioRequest({ type: 'preview-add-as-source', previewId: preview.id, operationId: studioOperationId() });
    expect(grant.type).toBe('source-grant');
    if (grant.type !== 'source-grant') throw new Error('Expected a typed SPA source grant.');
    expect(grant.grant).toMatchObject({ providerId: 'generic', sourceKind: 'file' });
    expect(host.config.get('sessionNavigator.sources')).toEqual(beforeSources);
    expect(host.scan).not.toHaveBeenCalled();
    const confirm = await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId,
      providerId: 'generic', operationId: grantOperation(grant.grant.grantId) });
    expect(confirm).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.sources')).toContainEqual({ provider: 'generic', rootUri: savedUri.toString() });
    expect(await readFile(savedPath, 'utf8')).toBe(sourceText);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled();
  });

  it('files a saved preview into an explicitly selected SPA Collection with exact-file identity and no scan', async () => {
    host.config.set('sessionNavigator.enabled', false);
    const sourceText = '{"fileInto":true}\n';
    await studioRequest({ type: 'add-source', action: 'paste', text: sourceText, operationId: studioOperationId() });
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    const savedPath = join(root, 'saved-collection-preview.jsonl');
    const savedUri = { scheme: 'file', authority: '', query: '', fragment: '', fsPath: savedPath,
      toString: () => pathToFileURL(savedPath).toString() } as vscode.Uri;
    host.dialog.mockResolvedValueOnce(savedUri);
    await studioRequest({ type: 'preview-save-as', previewId: preview.id });
    const collection = await createStudioCollection('Saved previews');
    const metadata = await studioCollections(collection.collectionId);
    expect(await studioRequest({ type: 'preview-file-into', previewId: preview.id, collectionId: collection.collectionId,
      metadataRevision: metadata.metadataRevision, operationId: studioOperationId() }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    const filed = await studioCollections(collection.collectionId);
    expect(filed.entries).toMatchObject([{ providerId: 'generic', nativeId: '@file', referenceKind: 'file', available: true }]);
    expect(host.config.get('sessionNavigator.sources')).toContainEqual({ provider: 'generic', rootUri: savedUri.toString() });
    expect(await readFile(savedPath, 'utf8')).toBe(sourceText);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    expect(host.input).not.toHaveBeenCalled();
  });

  it.each(['temporary-missing', 'cancelled'] as const)('rejects unavailable or cancelled saved-preview filing (%s)', async (caseName) => {
    host.config.set('sessionNavigator.enabled', false);
    await studioRequest({ type: 'add-source', action: 'paste', text: '{"safe":true}\n', operationId: studioOperationId() });
    const preview = tree.previews.list()[0];
    if (preview === undefined) throw new Error('Expected an owned temporary preview.');
    const collection = await createStudioCollection('Saved previews');
    const metadata = await studioCollections(collection.collectionId);
    if (caseName === 'temporary-missing') {
      expect(await studioRequest({ type: 'preview-file-into', previewId: preview.id, collectionId: collection.collectionId,
        metadataRevision: metadata.metadataRevision, operationId: studioOperationId() }))
        .toMatchObject({ type: 'done', outcome: 'unavailable' });
    } else {
      const signal = new AbortController(); signal.abort();
      expect(await studioRequest({ type: 'preview-file-into', previewId: preview.id, collectionId: collection.collectionId,
        metadataRevision: metadata.metadataRevision, operationId: studioOperationId() }, { signal: signal.signal }))
        .toMatchObject({ type: 'done', outcome: 'cancelled' });
    }
    expect((await studioCollections(collection.collectionId)).entries).toEqual([]);
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
  });
  it('adds existing authorized session and exact-file references from the SPA with explicit identity selection', async () => {
    await tree.refresh();
    const codexSourceId = configuredSourceId();
    if (codexSourceId === undefined) throw new Error('Expected the configured Codex source.');
    const session = (await studioPage(codexSourceId)).rows[0];
    if (session === undefined) throw new Error('Expected an authorized SPA session.');
    const registered = join(root, 'registered.jsonl'); await writeFile(registered, '{}\n');
    const fileSource = { provider: 'generic' as const, rootUri: pathToFileURL(registered).toString() };
    host.roots = [...host.roots, fileSource];
    host.config.set('sessionNavigator.sources', [...host.roots]);
    await tree.refresh();
    const source = (await studioPage()).sources.find((candidate) => candidate.provider === 'generic' && candidate.reference.referenceKind === 'file');
    if (source === undefined) throw new Error('Expected an authorized exact-file source DTO.');
    const lowerRows = (await studioPage(codexSourceId)).rows;
    host.focus?.({ focused: false }); await probeVisibleSources();
    const collection = await createStudioCollection('Work');
    host.scan.mockClear(); host.probe.mockClear(); host.updates.mockClear(); host.discover.mockClear();
    for (const identity of [
      { providerId: 'codex' as const, sourceId: codexSourceId, nativeId: session.nativeId, referenceKind: 'session' as const, generation: session.generation },
      { ...source.reference, generation: source.generation },
    ]) {
      const metadata = await studioCollections(collection.collectionId);
      expect(await studioRequest({ type: 'collection-select-reference', purpose: 'add', collectionId: collection.collectionId,
        identity: { providerId: identity.providerId, sourceId: identity.sourceId, nativeId: identity.nativeId, referenceKind: identity.referenceKind },
        ...(identity.referenceKind === 'file' ? {} : { expectedGeneration: identity.generation }), metadataRevision: metadata.metadataRevision, operationId: studioOperationId() }))
        .toMatchObject({ type: 'done', outcome: 'accepted' });
    }
    expect((await studioCollections(collection.collectionId)).entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ available: true, referenceKind: 'session', nativeId: session.nativeId }),
      expect.objectContaining({ available: true, referenceKind: 'file', nativeId: '@file' }),
    ]));
    expect((await studioPage(codexSourceId)).rows).toEqual(lowerRows);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.dialog).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    expect(host.intake).not.toHaveBeenCalled(); expect(host.previewUri).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'stale-generation', 'cancelled'] as const)('does not commit SPA collection selection when it is %s', async (failure) => {
    const session = await loadedEntity();
    const sourceId = session.entity.sourceId;
    const collection = await createStudioCollection('Work');
    let generation = session.entity.generation;
    if (failure === 'revoked') host.config.set('sessionNavigator.sources', []);
    if (failure === 'stale-generation') {
      host.scan.mockResolvedValueOnce({ ...snapshot, fingerprint: 'replacement', snapshot: { ...snapshot.snapshot,
        snapshotId: 'replacement', sourceGeneration: 'scan-2' } });
      host.probe.mockResolvedValueOnce('replacement');
      await tree.refresh();
    }
    const metadata = await studioCollections(collection.collectionId);
    const abort = new AbortController(); if (failure === 'cancelled') abort.abort();
    const reply = await studioRequest({ type: 'collection-select-reference', purpose: 'add', collectionId: collection.collectionId,
      identity: { providerId: 'codex', sourceId, nativeId: session.entity.nativeId, referenceKind: 'session' },
      expectedGeneration: generation, metadataRevision: metadata.metadataRevision, operationId: studioOperationId() },
    { ...(failure === 'cancelled' ? { signal: abort.signal } : {}) });
    expect(reply).toMatchObject({ type: 'done' });
    if (reply.type !== 'done') throw new Error('Expected a terminal result for rejected collection selection.');
    expect(reply.outcome).not.toBe('accepted');
    expect((await studioCollections(collection.collectionId)).entries).toEqual([]);
    expect(pendingCollectionCommands()).toBe(0);
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
  });

  it.each(['session', 'source'] as const)('files a %s into an explicitly selected SPA Collection without a host picker', async (kind) => {
    await tree.refresh();
    const sourceId = configuredSourceId();
    if (sourceId === undefined) throw new Error('Expected the configured source.');
    const page = await studioPage(sourceId);
    host.focus?.({ focused: false }); await probeVisibleSources(); host.probe.mockClear();
    const collection = await createStudioCollection('Work');
    const metadata = await studioCollections(collection.collectionId);
    const selection = kind === 'session' ? page.rows[0] : page.sources[0];
    if (selection === undefined) throw new Error('Expected a selected SPA reference.');
    const request = kind === 'session'
      ? { type: 'session-action', selected: { sourceId, generation: selection.generation, nativeId: (selection as (typeof page.rows)[number]).nativeId }, action: 'file-into', collectionId: collection.collectionId }
      : { type: 'source-action', selected: { sourceId, generation: selection.generation }, action: 'file-into', collectionId: collection.collectionId };
    expect(await studioRequest({ ...request, metadataRevision: metadata.metadataRevision, operationId: studioOperationId() }))
      .toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioCollections(collection.collectionId)).entries).toHaveLength(1);
    expect(host.input).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
    expect(host.scan).toHaveBeenCalledTimes(1); expect(host.probe).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
  });

  it('lists retained authorized Collection references after host recreation without scanning or synchronizing Sessions', async () => {
    const session = await loadedEntity();
    const store = await CollectionsStore.open(join(root, 'collections', 'metadata.sqlite'));
    const collection = store.createCollection('Persisted', store.listCollections().metadataRevision);
    store.addEntry(collection.collectionId, { providerId: 'codex', sourceId: session.entity.sourceId, nativeId: session.entity.nativeId, referenceKind: 'session' }, store.listCollections().metadataRevision);
    store.close();
    tree.dispose(); tree = createTree(); tree.start();
    const sync = vi.spyOn(CatalogStore.prototype, 'syncSources');
    host.scan.mockClear(); host.probe.mockClear(); host.discover.mockClear(); host.updates.mockClear();
    const page = await studioCollections(collection.collectionId);
    expect(page.entries).toMatchObject([{ available: true, sourceId: session.entity.sourceId, nativeId: session.entity.nativeId }]);
    expect(sync).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    expect(host.discover).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
  });

  it('returns an empty SPA Collections view without enabling or scanning when no references are authorized', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []); host.roots = [];
    expect(await studioCollections()).toMatchObject({ collections: [], entries: [] });
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled(); expect(host.discover).not.toHaveBeenCalled();
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.dialog).not.toHaveBeenCalled();
  });

+  it.each(['restore', 'unfile'] as const)('keeps archive intent local by default and restores SPA visibility after %s', async (action) => {
    const { entity } = await loadedEntity();
    const collection = await createStudioCollection('Archive');
    const entry = await addStudioReference(collection.collectionId, { providerId: entity.provider, sourceId: entity.sourceId, nativeId: entity.nativeId, referenceKind: 'session' });
    expect(await studioMutation({ action: 'setLocalArchive', collectionId: collection.collectionId, entryId: entry.entryId, archived: true })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioPage(entity.sourceId)).rows).toHaveLength(1);
    host.config.set('sessionNavigator.hideArchivedCollectionSessions', true);
    expect((await studioPage(entity.sourceId)).rows).toEqual([]);
    const mutation = action === 'restore'
      ? { action: 'setLocalArchive' as const, collectionId: collection.collectionId, entryId: entry.entryId, archived: false }
      : { action: 'removeEntry' as const, collectionId: collection.collectionId, entryId: entry.entryId };
    expect(await studioMutation(mutation)).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioPage(entity.sourceId)).rows).toMatchObject([{ nativeId: entity.nativeId }]);
    expect(host.nativePicker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
  });

  it.each(['absent', 'corrupt'] as const)('keeps SPA sessions visible when archive metadata is %s', async (state) => {
    const path = join(root, 'collections', 'metadata.sqlite');
    if (state === 'corrupt') { await mkdir(join(root, 'collections')); await writeFile(path, 'not a database'); }
    host.config.set('sessionNavigator.hideArchivedCollectionSessions', true);
    const { entity } = await loadedEntity();
    expect((await studioPage(entity.sourceId)).rows).toMatchObject([{ nativeId: entity.nativeId }]);
    if (state === 'absent') await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    else expect(await readFile(path, 'utf8')).toBe('not a database');
  });

  it('keeps a SPA catalog cursor even when every entity on its page is hidden', async () => {
    const { entity } = await loadedEntity();
    const collection = await createStudioCollection('Archive');
    const entry = await addStudioReference(collection.collectionId, { providerId: entity.provider, sourceId: entity.sourceId, nativeId: entity.nativeId, referenceKind: 'session' });
    await studioMutation({ action: 'setLocalArchive', collectionId: collection.collectionId, entryId: entry.entryId, archived: true });
    host.config.set('sessionNavigator.hideArchivedCollectionSessions', true);
    vi.spyOn(CatalogStore.prototype, 'getChildrenPage').mockReturnValue({ entities: [entity], generation: entity.generation, nextCursor: 'bounded-next-page' });
    expect(await studioPage(entity.sourceId)).toMatchObject({ rows: [], nextCursor: 'bounded-next-page' });
  });

  it('serves every root and nested session through bounded SPA catalog cursors', async () => {
    host.focus?.({ focused: false });
    const roots = Array.from({ length: 205 }, (_, i) => ({ sourceId: 'fixture', nativeId: 'root-' + String(i).padStart(3, '0'), kind: 'session' as const, label: 'Root ' + String(i), confidence: 'source' as const }));
    const children = Array.from({ length: 205 }, (_, i) => ({ sourceId: 'fixture', nativeId: 'child-' + String(i).padStart(3, '0'), parentNativeId: 'root-000', kind: 'subagent' as const, label: 'Child ' + String(i), confidence: 'source' as const }));
    host.scan.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [...roots, ...children], relations: children.map(child => ({ sourceId: 'fixture', fromNativeId: child.nativeId, toNativeId: roots[0]!.nativeId, kind: 'parent' as const })) } });
    await tree.refresh();
    const sourceId = sourceIdFor(host.roots[0]!);
    const first = await studioPage(sourceId);
    expect(first.rows).toHaveLength(200); expect(first.nextCursor).toBeTypeOf('string');
    const second = await studioRequest({ type: 'list', cursor: first.nextCursor }, { sourceId });
    expect(second).toMatchObject({ type: 'page', rows: expect.any(Array) });
    if (second.type !== 'page') throw new Error('Expected bounded continuation');
    expect(new Set([...first.rows, ...second.rows].map(row => row.nativeId)).size).toBe(205);
    const parent = { sourceId, generation: first.rows[0]!.generation, nativeId: roots[0]!.nativeId };
    const nested = await studioPage(sourceId, parent);
    expect(nested.rows).toHaveLength(200); expect(nested.nextCursor).toBeTypeOf('string');
    const nextNested = await studioRequest({ type: 'list', parent, cursor: nested.nextCursor }, { sourceId });
    if (nextNested.type !== 'page') throw new Error('Expected nested continuation');
    expect(new Set([...nested.rows, ...nextNested.rows].map(row => row.nativeId)).size).toBe(205);
    expect(host.scan).toHaveBeenCalledOnce();
  });

  it('rejects a child listing from a retired source generation', async () => {
    const { entity } = await loadedEntity();
    host.probe.mockResolvedValue('new-generation');
    host.scan.mockResolvedValue({ ...snapshot, fingerprint: 'new-generation' });
    await tree.refresh();
    expect(await studioRequest({ type: 'list', parent: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId } }, { sourceId: entity.sourceId }))
      .toMatchObject({ type: 'done', outcome: 'stale' });
  });

  it('rejects a catalog page if a new generation commits before its DTO is published', async () => {
    const { entity } = await loadedEntity();
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    const get = CatalogStore.prototype.getChildrenPage;
    vi.spyOn(CatalogStore.prototype, 'getChildrenPage').mockImplementationOnce(function (this: CatalogStore, ...args: Parameters<CatalogStore['getChildrenPage']>) {
      const page = get.apply(this, args);
      store.replaceSnapshot(entity.sourceId, snapshot.snapshot, 'replacement');
      return page;
    });
    expect(await studioRequest({ type: 'list' }, { sourceId: entity.sourceId })).toMatchObject({ type: 'done', outcome: 'stale' });
  });

  it('reopens the durable catalog and avoids a full scan for an unchanged source', async () => {
    const { entity } = await loadedEntity();
    tree.dispose(); tree = createTree(); tree.start();
    host.scan.mockClear(); host.probe.mockClear();
    await tree.refresh();
    expect((await studioPage(entity.sourceId)).rows).toMatchObject([{ nativeId: entity.nativeId }]);
    expect(host.probe).toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
  });

  it('keeps cached SPA rows visible while replacement scan is pending', async () => {
    const { entity } = await loadedEntity();
    host.focus?.({ focused: false });
    let finish!: (value: SessionNavigatorScanResult) => void;
    host.probe.mockResolvedValue('replacement');
    host.scan.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }));
    const pending = tree.refresh();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const during = await studioPage(entity.sourceId);
    expect(during).toMatchObject({ rows: [{ nativeId: entity.nativeId }], sources: [{ status: 'loading' }] });
    finish({ ...snapshot, fingerprint: 'replacement' }); await pending;
    expect((await studioPage(entity.sourceId)).sources[0]?.status).toBe('cached');
  });

  it('coalesces refreshes and discards a late scan after disabling without deleting the catalog', async () => {
    let finish!: (value: SessionNavigatorScanResult) => void; let signal!: AbortSignal;
    host.scan.mockImplementationOnce((value: AbortSignal) => { signal = value; return new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }); });
    await studioConsumer(sourceIdFor(host.roots[0]!));
    const first = tree.refresh(); const second = tree.refresh();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(host.scan).toHaveBeenCalledOnce();
    host.config.set('sessionNavigator.enabled', false);
    host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' || key === 'jsonlView.sessionNavigator.enabled' });
    expect(signal.aborted).toBe(true);
    finish(snapshot); await Promise.all([first, second]);
    expect(await studioPage()).toMatchObject({ enabled: false, rows: [] });
    expect(await stat(join(root, 'session-navigator', 'catalog.sqlite'))).toBeDefined();
    host.config.set('sessionNavigator.enabled', true);
    host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' || key === 'jsonlView.sessionNavigator.enabled' });
    await tree.refresh();
    expect((await studioPage(sourceIdFor(host.roots[0]!))).rows).toHaveLength(1);
  });

  it('coalesces a refresh requested synchronously by its start notification', async () => {
    let finishScan!: (result: SessionNavigatorScanResult) => void;
    const scan = new Promise<SessionNavigatorScanResult>(resolve => { finishScan = resolve; });
    host.scan.mockReturnValue(scan);
    let reentrant: Promise<void> | undefined;
    const listener = tree.onDidChange(change => {
      if (change?.reason !== 'catalog-refresh') return;
      listener.dispose();
      reentrant = tree.refresh();
    });

    const first = tree.refresh();
    const settled = vi.fn();
    const both = Promise.all([first, reentrant]).then(settled);
    try {
      expect(reentrant).toBeDefined();
      await vi.waitFor(() => expect(host.scan).toHaveBeenCalled());
      expect(settled).not.toHaveBeenCalled();
    } finally {
      listener.dispose();
      finishScan(snapshot);
      await both;
    }
    expect(host.scan).toHaveBeenCalledOnce();
  });

  it('skips opening the catalog when refresh preparation disposes the Navigator', async () => {
    const listener = tree.onDidChange(change => {
      if (change?.reason === 'catalog-refresh') tree.dispose();
    });

    try {
      await tree.refresh();
    } finally {
      listener.dispose();
    }

    expect(host.scan).not.toHaveBeenCalled();
    await expect(stat(join(root, 'session-navigator'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('scans only the remaining source when refresh preparation narrows attention', async () => {
    const codex = host.roots[0]!;
    const claudePath = join(root, 'claude-provider');
    await mkdir(claudePath);
    const claude = { provider: 'claude' as const, rootUri: pathToFileURL(claudePath).toString() };
    host.config.set('sessionNavigator.sources', [codex, claude]);
    await studioConsumer(sourceIdFor(codex));
    const hidden = await studioConsumer(sourceIdFor(claude));
    const listener = tree.onDidChange(change => {
      if (change?.reason !== 'catalog-refresh') return;
      listener.dispose();
      tree.setEmbeddedPanelState(hidden.viewId, false, false);
    });

    try {
      await tree.refresh();
    } finally {
      listener.dispose();
    }

    expect(host.scan.mock.calls.map(call => call[2])).toEqual(['codex']);
  });

  it('returns the same guarded page receipt to joiners after cleaning its loading owner', async () => {
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' });
    const { entity } = await loadedEntity();
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    const source = store.listSources().find(value => value.sourceId === entity.sourceId)!;
    let finish!: (value: SessionNavigatorScanResult) => void;
    host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }));
    const changed = vi.fn(); const registration = tree.onDidChange(changed);
    try {
      const first = tree.loadMoreSource(source); const second = tree.loadMoreSource(source);
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      expect(changed).not.toHaveBeenCalled();
      finish({ ...snapshot, nextCursor: 'page-3', snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'appended' }] } });
      const [a, b] = await Promise.all([first, second]);
      expect(a).toBe(b); expect(a).toMatchObject({ kind: 'committed', receipt: {
        sourceId: entity.sourceId, fromGeneration: entity.generation, expectedCursor: 'page-2', nextCursor: 'page-3', fingerprint: 'stable',
      } });
      if (a.kind !== 'committed') throw new Error('Expected a guarded commit.');
      expect(a.receipt.toGeneration).toBe(store.getSourcePageState(entity.sourceId)?.generation);
      expect(a.receipt.toGeneration).not.toBe(entity.generation); expect(a.receipt.isCurrent()).toBe(true);
      expect(changed.mock.calls).toEqual([[{ reason: 'catalog-page' }]]);
      expect((await studioPage(entity.sourceId)).sources[0]?.status).toBe('cached');
      store.markUpdateAvailable(entity.sourceId, true);
      expect(a.receipt.isCurrent(), 'a live mismatch can invalidate a receipt without changing its stored fingerprint').toBe(false);
    } finally { registration.dispose(); }
  });

  it('releases the manual page registration before notifying a listener that starts the next page', async () => {
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' });
    const { entity } = await loadedEntity();
    const sourceId = entity.sourceId;
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    const sourceControllers = new SourceControllerRegistry();
    const sourceStatus = new Map<string, CatalogSourceStatus>();
    const scanPage = vi.fn(async () => ({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [], locations: [] } }))
      .mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-3', snapshot: { ...snapshot.snapshot, entities: [], locations: [] } });
    const provider = {
      provider: 'codex' as const,
      sourceId,
      rootUri: 'file:///synthetic',
      scan: scanPage,
      scanPage,
      probe: async () => 'stable',
      readSnapshot: async () => snapshot.snapshot,
    };
    let next: ReturnType<CatalogPageCoordinator['load']> | undefined;
    const onChange = vi.fn((reason: string) => {
      expect(reason).toBe('catalog-page');
      expect(sourceControllers.sourceIds()).toEqual([]);
      expect(sourceStatus.has(sourceId)).toBe(false);
      if (next === undefined) next = loadPage();
    });
    const coordinator = new CatalogPageCoordinator({ sourceControllers, sourceStatus, isDisposed: () => false, onChange });
    function loadPage() {
      const state = store.getSourcePageState(sourceId)!;
      return coordinator.load(store, {
        sourceId, sourceEpoch: 0, generation: state.generation, fingerprint: state.fingerprint!, cursor: state.nextCursor!,
        isSourceCurrent: () => true,
      }, () => provider);
    }

    expect(await loadPage()).toMatchObject({ kind: 'committed', receipt: { expectedCursor: 'page-2', nextCursor: 'page-3' } });
    expect(await next).toMatchObject({ kind: 'committed', receipt: { expectedCursor: 'page-3', nextCursor: null } });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer refresh status when an aborted old page completes late', async () => {
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' });
    const { entity } = await loadedEntity();
    host.focus?.({ focused: false });
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    let finishPage!: (value: SessionNavigatorScanResult) => void;
    host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finishPage = resolve; }));
    const old = tree.loadMoreSource(store.listSources().find(value => value.sourceId === entity.sourceId)!);
    await vi.waitFor(() => expect(finishPage).toBeTypeOf('function'));
    let finishRefresh!: (value: SessionNavigatorScanResult) => void;
    host.probe.mockResolvedValue('replacement');
    host.scan.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finishRefresh = resolve; }));
    const refresh = tree.refresh();
    await vi.waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
    try {
      finishPage(snapshot); expect(await old).toMatchObject({ kind: 'cancelled' });
      expect((await studioPage(entity.sourceId)).sources[0]?.status).toBe('loading');
    } finally { finishRefresh({ ...snapshot, fingerprint: 'replacement' }); await refresh; }
  });

  it('keeps a different-cursor page loading owner when an unaborted old page finally runs', async () => {
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2' });
    const { entity } = await loadedEntity();
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    const sourceId = entity.sourceId;
    const consumer = await studioConsumer(sourceId, 'page-status-owner');
    let finishOld!: (value: SessionNavigatorScanResult) => void; let finishNew!: (value: SessionNavigatorScanResult) => void;
    host.scanPage.mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise<SessionNavigatorScanResult>(resolve => { finishNew = resolve; }));
    const old = tree.loadMoreSource(store.listSources().find(value => value.sourceId === sourceId)!);
    await vi.waitFor(() => expect(finishOld).toBeTypeOf('function'));
    store.appendSnapshot(sourceId, { ...snapshot.snapshot, entities: [], locations: [], nextCursor: 'page-3' }, 'stable',
      { expectedGeneration: entity.generation, expectedCursor: 'page-2', expectedFingerprint: 'stable' });
    const newer = tree.loadMoreSource(store.listSources().find(value => value.sourceId === sourceId)!);
    await vi.waitFor(() => expect(finishNew).toBeTypeOf('function'));
    try {
      finishOld(snapshot); expect(await old).toMatchObject({ kind: 'stale' });
      expect(await consumer.send({ type: 'list' })).toMatchObject({ type: 'page', sources: [{ status: 'loading' }] });
    } finally { finishNew(snapshot); expect(await newer).toMatchObject({ kind: 'committed' }); }
  });

  it('coalesces same-cursor provider continuations and fences a revoked source before append', async () => {
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'provider-page-2' });
    const { entity } = await loadedEntity();
    let finish!: (value: SessionNavigatorScanResult) => void; let signal!: AbortSignal;
    host.scanPage.mockImplementationOnce((value: AbortSignal) => { signal = value; return new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; }); });
    const consumer = await studioConsumer(entity.sourceId);
    const selected = { sourceId: entity.sourceId, generation: entity.generation };
    const first = consumer.send({ type: 'load-more', selected }); const second = consumer.send({ type: 'load-more', selected });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(host.scanPage).toHaveBeenCalledOnce();
    host.config.set('sessionNavigator.sources', []);
    host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' || key === 'jsonlView.sessionNavigator.sources' });
    expect(signal.aborted).toBe(true);
    finish({ ...snapshot, snapshot: { ...snapshot.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'late-page' }] } });
    await Promise.all([first, second]);
    expect((await studioPage(entity.sourceId)).rows).toEqual([]);
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    expect(store.getEntity(entity.sourceId, 'late-page')).toBeUndefined();
  });

  it('shares one selected-source polling flight across active SPA consumers and stops after attention is lost', async () => {
    const { entity } = await loadedEntity();
    const a = await studioConsumer(entity.sourceId, 'polling-a');
    const b = await studioConsumer(entity.sourceId, 'polling-b');
    await a.send({ type: 'refresh' }); await probeVisibleSources();
    let finish!: (fingerprint: string) => void; let signal!: AbortSignal;
    host.probe.mockReset().mockImplementationOnce((value: AbortSignal) => { signal = value; return new Promise<string>(resolve => { finish = resolve; }); }).mockResolvedValue('stable');
    const first = probeVisibleSources(); const second = probeVisibleSources();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(host.probe).toHaveBeenCalledOnce();
    tree.setEmbeddedPanelState(a.viewId, false, false);
    expect(signal.aborted).toBe(false);
    tree.setEmbeddedPanelState(b.viewId, false, false);
    tree.setEmbeddedPanelState(studioViewId, false, false);
    expect(signal.aborted).toBe(true);
    finish('changed'); await Promise.all([first, second]);
    const scans = host.scan.mock.calls.length;
    await probeVisibleSources(); expect(host.scan).toHaveBeenCalledTimes(scans);
  });

  it('binds background polling to window focus and source authorization', async () => {
    const { entity } = await loadedEntity(); const consumer = await studioConsumer(entity.sourceId);
    await consumer.send({ type: 'refresh' }); await probeVisibleSources();
    host.focus?.({ focused: false }); host.probe.mockClear(); host.scan.mockClear();
    await probeVisibleSources(); expect(host.probe).not.toHaveBeenCalled();
    host.focus?.({ focused: true }); await probeVisibleSources(); expect(host.probe).toHaveBeenCalled();
    host.config.set('sessionNavigator.sources', []); host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator.sources' });
    host.probe.mockClear(); await probeVisibleSources(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('rejects a SPA request completed after its declaration revision changes', async () => {
    const { entity } = await loadedEntity(); const consumer = await studioConsumer(entity.sourceId);
    let finish!: (value: string) => void;
    host.probe.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    const opening = consumer.send({ type: 'open', selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId } });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await consumer.redeclare(); finish('stable');
    expect(await opening).toMatchObject({ type: 'done', outcome: expect.stringMatching(/failed|stale/u) });
    expect(host.execute).not.toHaveBeenCalled();
  });

+  it.each(['', 'not-json\n', '{}\n\n', '{"broken":\n'] as const)('rejects invalid SPA paste without creating recovery metadata (%j)', async (text) => {
    const sources = host.config.get('sessionNavigator.sources');
    expect(await studioRequest({ type: 'add-source', action: 'paste', text, operationId: studioOperationId() })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(tree.previews.list()).toEqual([]); expect(host.config.get('sessionNavigator.sources')).toEqual(sources);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled(); expect(host.createPanel).not.toHaveBeenCalled();
  });

  it('requires the prepared operation for a source grant and makes cancellation idempotent', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const operationId = studioOperationId();
    const grant = await studioRequest({ type: 'connect', providerId: 'codex', operationId });
    if (grant.type !== 'source-grant') throw new Error('Expected SPA grant');
    const confirmation = { type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'codex', operationId: studioOperationId() };
    expect(await studioRequest(confirmation)).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(await studioRequest({ type: 'source-grant-cancel', grantId: grant.grant.grantId, operationId: studioOperationId() })).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(await studioRequest({ type: 'source-grant-cancel', grantId: grant.grant.grantId, operationId })).toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(await studioRequest({ type: 'source-grant-cancel', grantId: grant.grant.grantId, operationId })).toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(await studioRequest({ ...confirmation, operationId })).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([]); expect(host.updates).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled(); expect(host.nativePicker).not.toHaveBeenCalled();
  });

  it('stops a source grant persistence after disposal without publishing authorization', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const operationId = studioOperationId(); const grant = await studioRequest({ type: 'connect', providerId: 'codex', operationId });
    if (grant.type !== 'source-grant') throw new Error('Expected SPA grant');
    let finish!: () => void;
    host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'codex', operationId });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    tree.dispose(); finish();
    expect(await pending).toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([]); expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
  });

  it('cancels a queued source grant after disposal without starting its publication', async () => {
    host.config.set('sessionNavigator.enabled', false); host.config.set('sessionNavigator.sources', []);
    const active = await savedPreviewGrant(); const queued = await savedPreviewGrant();
    host.persist.mockClear();
    let finish!: () => void;
    host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const activeConfirmation = confirmSavedGrant(active);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const enqueue = vi.spyOn(SourceAuthorizationTransactions.prototype, 'authorizeSourceSettings');
    const queuedConfirmation = confirmSavedGrant(queued);

    try {
      await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
      expect(host.persist).toHaveBeenCalledOnce();
    } finally {
      tree.dispose();
      finish();
      await Promise.all([activeConfirmation, queuedConfirmation]);
    }

    expect(await activeConfirmation).toMatchObject({ outcome: 'cancelled' });
    expect(await queuedConfirmation).toMatchObject({ outcome: 'cancelled' });
    expect(host.persist).toHaveBeenCalledOnce();
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.updates).not.toHaveBeenCalled();
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('keeps a removed default agent excluded across refresh and authorizes it only after a new SPA grant', async () => {
    const { entity } = await loadedEntity();
    expect(await studioRequest({ type: 'source-remove', selected: { sourceId: entity.sourceId, generation: entity.generation } })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioPage()).sources).toEqual([]);
    await tree.refresh(); expect((await studioPage()).sources).toEqual([]);
    const operationId = studioOperationId(); const grant = await studioRequest({ type: 'connect', providerId: 'codex', operationId });
    if (grant.type !== 'source-grant') throw new Error('Expected a fresh SPA grant');
    expect((await studioPage()).sources).toEqual([]);
    expect(await studioRequest({ type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'codex', operationId })).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioPage()).sources.map(source => source.provider)).toEqual(['codex']);
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
  });

  it('replays an accepted Collection operation once even after its metadata revision has advanced', async () => {
    const before = await studioCollections(); const operationId = studioOperationId();
    const request = { type: 'collection-mutate', mutation: { action: 'createCollection', displayName: 'Replay once' }, metadataRevision: before.metadataRevision, operationId };
    expect(await studioRequest(request)).toMatchObject({ type: 'done', outcome: 'accepted' });
    await createStudioCollection('Concurrent intent');
    expect(await studioRequest(request)).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect((await studioCollections()).collections.map(collection => collection.displayName).sort()).toEqual(['Concurrent intent', 'Replay once']);
    expect(pendingCollectionCommands()).toBe(0);
    expect(await studioRequest({ ...request, mutation: { action: 'createCollection', displayName: 'ID conflict' } })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect((await studioCollections()).collections).toHaveLength(2);
  });

  it('eagerly reconciles a Claude child when its parent arrives on the continuation page', async () => {
    host.focus?.({ focused: false });
    host.roots = [{ ...host.roots[0]!, provider: 'claude' }]; host.config.set('sessionNavigator.sources', host.roots);
    const sourceId = sourceIdFor(host.roots[0]!);
    const child = { sourceId: 'fixture', nativeId: 'child', kind: 'subagent' as const, label: 'Child worker', relationship: 'orphan' as const, confidence: 'source' as const };
    const parent = { sourceId: 'fixture', nativeId: 'parent', kind: 'session' as const, label: 'Parent', relationship: 'root' as const, confidence: 'source' as const };
    host.scan.mockResolvedValueOnce({ fingerprint: 'page-1', nextCursor: 'page-2', snapshot: { ...snapshot.snapshot, provider: 'claude', truncated: true, entities: [child], relations: [{ sourceId: 'fixture', fromNativeId: 'child', toNativeId: 'parent', kind: 'parent' }], locations: [] } });
    host.scanPage.mockResolvedValueOnce({ fingerprint: 'page-1', snapshot: { ...snapshot.snapshot, provider: 'claude', truncated: false, entities: [parent], relations: [], locations: [] } });
    await tree.refresh(); const page = await studioPage(sourceId);
    expect(page.rows.map(row => row.nativeId)).toEqual(['parent']); expect(page.rows[0]?.hasChildren).toBe(true);
    expect((await studioPage(sourceId, { sourceId, generation: page.rows[0]!.generation, nativeId: 'parent' })).rows.map(row => row.nativeId)).toEqual(['child']);
    expect(host.scanPage).toHaveBeenCalledWith(expect.any(AbortSignal), expect.any(Object), 'page-2', 'claude');
  });

  it.each([
    { provider: 'claude', returnsMismatch: false },
    { provider: 'claude', returnsMismatch: true },
    { provider: 'generic', returnsMismatch: false },
    { provider: 'kimi', returnsMismatch: false },
  ] as const)('invalidates a changed $provider continuation while retaining committed sessions (returns mismatch: $returnsMismatch)', async ({ provider, returnsMismatch }) => {
    host.focus?.({ focused: false });
    host.roots = [{ ...host.roots[0]!, provider }]; host.config.set('sessionNavigator.sources', host.roots);
    host.scan.mockResolvedValueOnce({ ...snapshot, fingerprint: 'page-1', nextCursor: 'page-2', snapshot: { ...snapshot.snapshot, provider } });
    if (returnsMismatch) host.scanPage.mockResolvedValueOnce({ ...snapshot, fingerprint: 'different', snapshot: {
      ...snapshot.snapshot, provider, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'wrong-fingerprint' }], locations: [],
    } });
    else host.scanPage.mockRejectedValueOnce(Object.assign(new Error('Source changed'), { code: 'SESSION_SOURCE_CHANGED' }));
    await tree.refresh(); const sourceId = sourceIdFor(host.roots[0]!);
    const page = await studioPage(sourceId);
    if (provider !== 'claude') expect(await studioRequest({ type: 'load-more', selected: { sourceId, generation: page.sources[0]!.generation } }, { sourceId })).toMatchObject({ type: 'done', outcome: 'stale' });
    const after = await studioPage(sourceId);
    expect(after.rows).toMatchObject([{ nativeId: 'thread-1' }]); expect(after.sources[0]).toMatchObject({ hasMore: false, status: 'cached' });
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    expect(store.listSources()[0]).toMatchObject({ entityCount: 1, truncated: true, updateAvailable: true });
    expect(store.getFingerprint(sourceId)).toBe('page-1');
  });

  it.each(['automatic', 'manual'] as const)('stops a repeated %s continuation without claiming a complete source', async mode => {
    host.focus?.({ focused: false });
    const provider = mode === 'automatic' ? 'claude' : 'codex';
    host.roots = [{ ...host.roots[0]!, provider }];
    host.config.set('sessionNavigator.sources', host.roots);
    const sourceId = sourceIdFor(host.roots[0]!);
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot, provider } });
    host.scanPage.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, provider, nextCursor: 'page-2',
      entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'second' }], locations: [],
    } });
    await tree.refresh();
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    if (mode === 'manual') expect(await tree.loadMoreSource(store.listSources()[0]!)).toMatchObject({ kind: 'committed', receipt: { nextCursor: null } });
    const source = store.listSources()[0]!;
    expect(source).toMatchObject({ entityCount: 2, truncated: true, updateAvailable: false });
    expect(source.nextCursor).toBeUndefined();
    expect(store.getChildren(sourceId).map(entity => entity.nativeId).sort()).toEqual(['second', 'thread-1']);
    expect(await tree.loadMoreSource(source)).toEqual({ kind: 'unavailable' });
    expect(host.scanPage).toHaveBeenCalledOnce();
  });

  it.each(['disabled', 'revoked without a delivered configuration event'] as const)(
    'discards a late automatic continuation when the source is %s', async scenario => {
    host.focus?.({ focused: false });
    host.roots = [{ ...host.roots[0]!, provider: 'claude' }];
    host.config.set('sessionNavigator.sources', host.roots);
    const sourceId = sourceIdFor(host.roots[0]!);
    const firstPage = { ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot, provider: 'claude' as const } };
    host.scan.mockResolvedValueOnce(firstPage);
    let finish!: (value: SessionNavigatorScanResult) => void;
    let signal!: AbortSignal;
    host.scanPage.mockImplementationOnce((current: AbortSignal) => {
      signal = current;
      return new Promise<SessionNavigatorScanResult>(resolve => { finish = resolve; });
    });
    const pending = tree.refresh();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    try {
      if (scenario === 'disabled') {
        host.config.set('sessionNavigator.enabled', false);
        host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' || key === 'jsonlView.sessionNavigator.enabled' });
        expect(signal.aborted).toBe(true);
      } else {
        host.config.set('sessionNavigator.sources', []);
        expect(signal.aborted).toBe(false);
      }
    } finally {
      finish({ ...snapshot, snapshot: { ...firstPage.snapshot, entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'late' }], locations: [] } });
      await pending;
    }
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    expect(store.getChildren(sourceId).map(entity => entity.nativeId)).toEqual(['thread-1']);
    expect(store.getSourcePageState(sourceId)).toMatchObject({ fingerprint: 'stable', nextCursor: 'page-2' });
  });

  it('retains an appended Claude continuation through the next unchanged polling tick', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      host.roots = [{ ...host.roots[0]!, provider: 'claude' }]; host.config.set('sessionNavigator.sources', host.roots);
      const sourceId = sourceIdFor(host.roots[0]!);
      const page = (nativeId: string, nextCursor: string): SessionNavigatorScanResult => ({
        fingerprint: 'stable', nextCursor, snapshot: { ...snapshot.snapshot, provider: 'claude', truncated: true,
          entities: [{ ...snapshot.snapshot.entities[0]!, nativeId }], locations: [] },
      });
      host.scan.mockResolvedValueOnce(page('initial', 'page-2'));
      host.scanPage.mockResolvedValueOnce(page('automatic', 'page-3')).mockResolvedValueOnce(page('appended', 'page-4'));
      await tree.refresh();
      const consumer = await studioConsumer(sourceId);
      await probeVisibleSources();
      const before = await consumer.send({ type: 'list' });
      if (before.type !== 'page') throw new Error('Expected the two initial Claude pages.');
      expect(before.sources[0]).toMatchObject({ count: 2, hasMore: true });
      expect(await consumer.send({ type: 'load-more', selected: { sourceId, generation: before.sources[0]!.generation } }))
        .toMatchObject({ type: 'done', outcome: 'accepted' });
      const appended = await consumer.send({ type: 'list' });
      if (appended.type !== 'page') throw new Error('Expected the appended Claude page.');
      expect(appended.sources[0]).toMatchObject({ count: 3, hasMore: true });
      expect(appended.sources[0]!.generation).not.toBe(before.sources[0]!.generation);
      expect(appended.rows.map(row => row.nativeId).sort()).toEqual(['appended', 'automatic', 'initial']);
      const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
      const continued = store.getSourcePageState(sourceId);
      expect(continued).toMatchObject({ generation: appended.sources[0]!.generation, nextCursor: 'page-4', fingerprint: 'stable' });
      const changed = vi.fn(); const registration = tree.onDidChange(changed);
      host.scan.mockClear(); host.scanPage.mockClear(); host.probe.mockClear();
      try {
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.waitFor(() => expect(host.probe).toHaveBeenCalledOnce());
        await host.probe.mock.results[0]!.value;
        await Promise.resolve();
        expect(changed).not.toHaveBeenCalled();
        expect(host.scan).not.toHaveBeenCalled(); expect(host.scanPage).not.toHaveBeenCalled();
        expect(store.getSourcePageState(sourceId)).toEqual(continued);
        const retained = await consumer.send({ type: 'list' });
        if (retained.type !== 'page') throw new Error('Expected the current continuation after the unchanged check.');
        expect(retained.rows).toEqual(appended.rows);
        expect(retained.sources[0]).toMatchObject({ count: 3, hasMore: true, generation: appended.sources[0]!.generation });
        expect(retained.nextCursor).toBe(appended.nextCursor);
      } finally { registration.dispose(); }
    } finally { tree.dispose(); vi.useRealTimers(); }
  });

  it.each(['automatic', 'manual'] as const)('retains a retryable cursor after a temporary %s continuation failure', async mode => {
    host.focus?.({ focused: false });
    const provider = mode === 'automatic' ? 'claude' : 'codex';
    host.roots = [{ ...host.roots[0]!, provider }];
    host.config.set('sessionNavigator.sources', host.roots);
    const sourceId = sourceIdFor(host.roots[0]!);
    host.scan.mockResolvedValueOnce({ ...snapshot, nextCursor: 'page-2', snapshot: { ...snapshot.snapshot, provider } });
    host.scanPage.mockRejectedValueOnce(new Error('Temporary page read failure'));
    await tree.refresh();
    const store = await (tree as unknown as { ensureStore(): Promise<CatalogStore> }).ensureStore();
    const source = store.listSources()[0]!;
    if (mode === 'manual') expect(await tree.loadMoreSource(source)).toEqual({ kind: 'failed' });
    expect(await studioPage(sourceId)).toMatchObject({ rows: [{ nativeId: 'thread-1' }], sources: [{ hasMore: true, status: 'error' }] });
    expect(store.getSourcePageState(sourceId)).toMatchObject({ generation: source.generation, nextCursor: 'page-2', fingerprint: 'stable' });
    host.scanPage.mockResolvedValueOnce({ ...snapshot, snapshot: { ...snapshot.snapshot, provider, truncated: true,
      entities: [{ ...snapshot.snapshot.entities[0]!, nativeId: 'second' }], locations: [],
    } });
    expect(await tree.loadMoreSource(source)).toMatchObject({ kind: 'committed', receipt: { fromGeneration: source.generation, nextCursor: null } });
    expect(store.listSources()[0]).toMatchObject({ entityCount: 2, truncated: true });
  });

  it('starts Kimi within the bounded three-provider scan window even when listed last', async () => {
    host.roots = (['codex', 'claude', 'pi', 'kimi'] as const).map(provider => ({ provider, rootUri: pathToFileURL(join(root, provider)).toString() }));
    host.config.set('sessionNavigator.sources', host.roots);
    let active = 0; let maximumActive = 0;
    const completions = new Map<string, (value: SessionNavigatorScanResult) => void>();
    host.scan.mockImplementation((_signal: AbortSignal, _budget: unknown, provider: string) => new Promise<SessionNavigatorScanResult>(resolve => {
      active++; maximumActive = Math.max(maximumActive, active); completions.set(provider, value => { active--; resolve(value); });
    }));
    const refreshing = tree.refresh();
    await vi.waitFor(() => expect(host.scan).toHaveBeenCalledTimes(3));
    expect(host.scan.mock.calls.map(call => call[2])).toEqual(['kimi', 'codex', 'claude']);
    completions.get('claude')?.(snapshot); await vi.waitFor(() => expect(host.scan).toHaveBeenCalledTimes(4));
    expect(maximumActive).toBe(3);
    for (const provider of ['kimi', 'codex', 'pi']) completions.get(provider)?.(snapshot);
    await refreshing;
  });

  it('rejects a Files selection over 32 before validating or authorizing any source', async () => {
    host.dialog.mockResolvedValue(Array.from({ length: 33 }, (_, index) => ({ toString: () => pathToFileURL(join(root, String(index) + '.jsonl')).toString() })) as vscode.Uri[]);
    expect(await studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.validateSource).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled(); expect(host.warning).not.toHaveBeenCalled();
  });

  it('validates the whole deduplicated Files selection before returning a SPA authorization grant', async () => {
    const paths = [join(root, 'first.jsonl'), join(root, 'second.jsonl')];
    await Promise.all(paths.map(path => writeFile(path, '{}\n')));
    const [first, second] = paths.map(path => pathToFileURL(path).toString());
    host.dialog.mockResolvedValue([first!, first!, second!].map(value => ({ toString: () => value })) as vscode.Uri[]);
    const result = await studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() });
    expect(result.type).toBe('source-grant');
    expect(host.validateSource.mock.calls.map(([value]) => value)).toEqual([first, first, second]);
    if (result.type === 'source-grant') expect(result.grant.displayName).toBe('2 files selected');
    expect(host.updates).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled(); expect(host.warning).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
  });

  it('authorizes none of a Files selection when any selected source fails validation', async () => {
    const firstPath = join(root, 'first.jsonl'); await writeFile(firstPath, '{}\n');
    const first = pathToFileURL(firstPath).toString(); const invalid = pathToFileURL(join(root, 'invalid.jsonl')).toString();
    host.dialog.mockResolvedValue([first, invalid].map(value => ({ toString: () => value })) as vscode.Uri[]);
    host.validateSource.mockResolvedValueOnce({ fsPath: firstPath, toString: () => first }).mockRejectedValueOnce(new Error('Choose a local file or folder.'));
    expect(await studioRequest({ type: 'add-source', action: 'file', operationId: studioOperationId() })).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.validateSource.mock.calls.map(([value]) => value)).toEqual([first, invalid]);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.warning).not.toHaveBeenCalled(); expect(host.picker).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
  });

  it('serializes parallel SPA source confirmations without losing either effective grant', async () => {
    host.config.set('sessionNavigator.sources', []); host.config.set('sessionNavigator.enabled', false);
    const paths = [join(root, 'parallel-a.jsonl'), join(root, 'parallel-b.jsonl')];
    await Promise.all(paths.map(path => writeFile(path, '{}\n')));
    const grants = [];
    for (const path of paths) {
      host.dialog.mockResolvedValueOnce([{ toString: () => pathToFileURL(path).toString() }]);
      const operationId = studioOperationId();
      const reply = await tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'add-source', action: 'file', operationId }, new AbortController().signal, () => true);
      if (reply.type !== 'source-grant') throw new Error('Expected prepared file grant');
      grants.push({ grantId: reply.grant.grantId, operationId });
    }
    const results = await Promise.all(grants.map(grant => tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'source-grant-confirm', providerId: 'generic', ...grant }, new AbortController().signal, () => true)));
    expect(results).toEqual([expect.objectContaining({ outcome: 'accepted' }), expect.objectContaining({ outcome: 'accepted' })]);
    expect((host.config.get('sessionNavigator.sources') as AuthorizedSourceSetting[]).map(source => source.rootUri).sort()).toEqual(paths.map(path => pathToFileURL(path).toString()).sort());
    expect(host.picker).not.toHaveBeenCalled(); expect(host.input).not.toHaveBeenCalled();
  });

  it('finishes compensating a failed transaction before starting a queued removal and subsequent authorization', async () => {
    const original = host.roots[0]!;
    const rejected: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(join(root, 'rejected.jsonl')).href };
    const accepted: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(join(root, 'accepted.jsonl')).href };
    const sources = () => host.config.get(SOURCES_SETTING) as readonly AuthorizedSourceSetting[];
    let failPublication!: () => void;
    let completeCompensation!: () => void;
    const publication = new Promise<void>(resolve => { failPublication = resolve; });
    const compensation = new Promise<void>(resolve => { completeCompensation = resolve; });
    const publish = vi.fn(async (value: unknown) => { host.config.set(SOURCES_SETTING, value); })
      .mockImplementationOnce(async value => {
        host.config.set(SOURCES_SETTING, value);
        await publication;
        throw new Error('Synthetic lost publication response');
      })
      .mockImplementationOnce(async value => {
        await compensation;
        host.config.set(SOURCES_SETTING, value);
      });
    const invalidate = vi.fn();
    const sameSettings = (left: readonly AuthorizedSourceSetting[], right: readonly AuthorizedSourceSetting[]) =>
      JSON.stringify(left.map(sourceIdFor).sort()) === JSON.stringify(right.map(sourceIdFor).sort());
    const owner = new SourceAuthorizationTransactions({
      context: { globalState: { ...collectionsState(), get: (key: string, fallback: unknown) => host.state.get(key) ?? fallback } } as unknown as vscode.ExtensionContext,
      isDisposed: () => false, configuredSources: sources, registeredSettings: sources,
      configurationMutation: () => ({
        previous: sources(), read: sources, current: () => true,
        matches: value => JSON.stringify(sources()) === JSON.stringify(value), update: publish,
      }),
      sameSourceSettings: sameSettings, sameLocalPath: (left, right) => left === right,
      validateSetting: async () => undefined, abortAndInvalidate: invalidate, afterRemovalCommitted: () => undefined,
      registerSavedFileMetadata: async () => undefined, fireChanged: () => undefined, isEnabled: () => false, refresh: async () => undefined,
    });
    const failed = expect(owner.authorizeSourceSetting(rejected)).rejects.toThrow('Synthetic lost publication response');
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    const removal = owner.removeSource(sourceIdFor(original), () => false);
    const next = owner.authorizeSourceSettings([accepted], () => false, false, false);
    try {
      expect(invalidate).not.toHaveBeenCalled();
      failPublication();
      await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
      expect(invalidate).not.toHaveBeenCalled();
      expect(sources()).toEqual([original, rejected]);
    } finally {
      failPublication();
      completeCompensation();
      await Promise.allSettled([failed, removal, next]);
    }
    await failed;
    await expect(removal).resolves.toBe(true);
    await expect(next).resolves.toBe(true);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(sourceIdFor(original));
    expect(sources()).toEqual([accepted]);
    expect(host.state.get(EXCLUDED_SOURCES_KEY)).toEqual([sourceIdFor(original)]);
  });

  it('expires a prepared grant during pending canonical validation without publishing authorization', async () => {
    const selectedPath = join(root, 'expired-grant.jsonl'); await writeFile(selectedPath, '{}\n');
    const selectedUri = pathToFileURL(selectedPath).toString();
    host.dialog.mockResolvedValueOnce([{ toString: () => selectedUri }]);
    const operationId = studioOperationId();
    const grant = await tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'add-source', action: 'file', operationId }, new AbortController().signal, () => true);
    if (grant.type !== 'source-grant') throw new Error('Expected prepared grant');
    let release!: () => void;
    host.validateSource.mockImplementationOnce(async (value: string) => {
      await new Promise<void>(resolve => { release = resolve; });
      return { scheme: 'file', fsPath: fileURLToPath(value), toString: () => value };
    });
    const pending = tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'source-grant-confirm', grantId: grant.grant.grantId, providerId: 'generic', operationId }, new AbortController().signal, () => true);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1); release();
    expect(await pending).toMatchObject({ type: 'done', outcome: 'unavailable', reason: 'grant-expired' });
    expect(host.config.get('sessionNavigator.sources')).toEqual(host.roots);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.persist).not.toHaveBeenCalled();
  });

  it('preserves a source when its removal is cancelled behind an in-flight grant mutation', async () => {
    const { entity } = await loadedEntity();
    const addedPath = join(root, 'queued-grant.jsonl'); await writeFile(addedPath, '{}\n');
    host.dialog.mockResolvedValueOnce([{ toString: () => pathToFileURL(addedPath).toString() }]);
    const operationId = studioOperationId();
    const prepared = await tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'add-source', action: 'file', operationId }, new AbortController().signal, () => true);
    if (prepared.type !== 'source-grant') throw new Error('Expected prepared source');
    let release!: () => void;
    host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const granting = tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'source-grant-confirm', grantId: prepared.grant.grantId, providerId: 'generic', operationId }, new AbortController().signal, () => true);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const controller = new AbortController();
    const removing = tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'source-remove', selected: { sourceId: entity.sourceId, generation: entity.generation } }, controller.signal, () => true);
    controller.abort(); release();
    expect(await granting).toMatchObject({ type: 'done', outcome: 'accepted' });
    expect(await removing).toMatchObject({ type: 'done', outcome: 'cancelled' });
    expect((host.config.get('sessionNavigator.sources') as AuthorizedSourceSetting[]).some(source => sourceIdFor(source) === entity.sourceId)).toBe(true);
    for (const [key, value] of host.updates.mock.calls) {
      if (key === 'sessionNavigator.sources') expect((value as AuthorizedSourceSetting[]).some(source => sourceIdFor(source) === entity.sourceId)).toBe(true);
    }
  });

  it.each(['unchanged', 'concurrent'] as const)('rolls back a rejected queued removal without losing %s registrations or exclusions', async mode => {
    const saved = await savedPreviewGrant();
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: saved.savedUri.toString() };
    let release!: () => void;
    host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const granting = confirmSavedGrant(saved);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const removing = hostStudioRequest({ type: 'source-remove', selected: { sourceId: sourceIdFor(host.roots[0]!), generation: 'unscanned' } });
    host.updates.mockImplementationOnce(() => undefined).mockImplementationOnce(() => {
      if (mode === 'concurrent') {
        host.config.set('sessionNavigator.sources', [...host.roots, setting, { provider: 'generic', rootUri: pathToFileURL(join(root, 'concurrent.jsonl')).toString() }]);
        host.state.set('sessionNavigator.excludedDefaultSources', [...host.state.get('sessionNavigator.excludedDefaultSources') as string[], 'concurrent-exclusion']);
      }
      throw new Error('configuration rejected');
    });
    release();
    expect(await granting).toMatchObject({ outcome: 'accepted' });
    expect(await removing).toMatchObject({ outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([...host.roots, setting, ...(mode === 'concurrent' ? [{ provider: 'generic', rootUri: pathToFileURL(join(root, 'concurrent.jsonl')).toString() }] : [])]);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(mode === 'concurrent' ? ['concurrent-exclusion'] : []);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'cancelled'] as const)('restores its removed exclusion alongside unrelated edits when a saved-file grant is %s', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant();
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: saved.savedUri.toString() };
    const sourceId = sourceIdFor(setting);
    host.config.set('sessionNavigator.sources', [setting]);
    host.state.set('sessionNavigator.excludedDefaultSources', [sourceId, 'old-unrelated-exclusion']);
    const controller = new AbortController(); let release!: () => void;
    host.updates.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      if (mode === 'cancelled') controller.abort(); else throw new Error('synthetic configuration rejection');
    });
    const pending = confirmSavedGrant(saved, controller.signal);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    host.state.set('sessionNavigator.excludedDefaultSources', ['new-unrelated-exclusion']);
    release();
    expect(await pending).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(['new-unrelated-exclusion', sourceId]);
    expect((await studioPage()).sources).toEqual([]);
    host.config.set('sessionNavigator.enabled', true);
    await tree.refresh(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'cancelled'] as const)('lets a newer queued grant supersede exclusion compensation after a %s grant', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); const newer = await saved.prepare();
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: saved.savedUri.toString() };
    const sourceId = sourceIdFor(setting);
    host.config.set('sessionNavigator.sources', [setting]);
    host.state.set('sessionNavigator.excludedDefaultSources', [sourceId]);
    const controller = new AbortController(); let release!: () => void;
    host.updates.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      if (mode === 'cancelled') controller.abort(); else throw new Error('synthetic configuration rejection');
    });
    const olderResult = confirmSavedGrant(saved, controller.signal);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    host.state.set('sessionNavigator.excludedDefaultSources', ['unrelated-exclusion']);
    const newerResult = confirmSavedGrant(newer);
    release();
    expect(await olderResult).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(await newerResult).toMatchObject({ outcome: 'accepted', selectedSourceId: sourceId });
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(['unrelated-exclusion']);
    expect((await studioPage()).sources).toMatchObject([{ sourceId }]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('keeps a successful saved-file grant unexcluded alongside an unrelated concurrent exclusion', async () => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant();
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: saved.savedUri.toString() };
    const sourceId = sourceIdFor(setting);
    host.config.set('sessionNavigator.sources', [setting]);
    host.state.set('sessionNavigator.excludedDefaultSources', [sourceId]);
    host.updates.mockImplementationOnce(() => { host.state.set('sessionNavigator.excludedDefaultSources', ['unrelated-exclusion']); });
    expect(await confirmSavedGrant(saved)).toMatchObject({ outcome: 'accepted', selectedSourceId: sourceId });
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(['unrelated-exclusion']);
    expect((await studioPage()).sources).toMatchObject([{ sourceId }]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'cancelled'] as const)('reconciles retained metadata-only permission after a %s grant and rejected compensation', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant();
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: saved.savedUri.toString() };
    const sourceId = sourceIdFor(setting); const controller = new AbortController();
    const changed = vi.fn(); const listener = tree.onDidChange(changed);
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      host.config.set(key, value);
      if (mode === 'cancelled') controller.abort(); else throw new Error('synthetic lost write response');
    }).mockImplementation(() => { throw new Error('synthetic compensation rejection'); });
    expect(await confirmSavedGrant(saved, controller.signal)).toEqual({ version: 1, revision: 1, type: 'done', outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([setting]);
    const store = await (tree as unknown as { ensureStore(sync: boolean): Promise<CatalogStore> }).ensureStore(false);
    expect(store.getSourceMetadata(sourceId)).toMatchObject({ sourceId, authorizationState: 'authorized', availabilityState: 'unknown', canonicalUri: setting.rootUri });
    expect(changed).toHaveBeenCalled(); listener.dispose();
    expect((await studioPage()).sources).toMatchObject([{ sourceId }]);
    expect((await studioCollections()).collections).toEqual([]);
    host.config.set('sessionNavigator.enabled', true);
    await tree.refresh(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    await tree.refresh();
    expect(host.scan).toHaveBeenCalledOnce();
    expect(tree.previews.list().at(-1)?.savedUri?.toString()).toBe(saved.savedUri.toString());
  });

  it.each(['cancelled', 'rejected'] as const)('removes only its new metadata marker when a saved-file grant is %s', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); const controller = new AbortController();
    host.updates.mockImplementationOnce(() => { if (mode === 'cancelled') controller.abort(); else throw new Error('configuration rejected'); });
    expect(await confirmSavedGrant(saved, controller.signal)).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    host.config.set('sessionNavigator.sources', [{ provider: 'generic', rootUri: saved.savedUri.toString() }]);
    host.config.set('sessionNavigator.enabled', true);
    await tree.refresh(false);
    expect(host.scan).toHaveBeenCalledOnce();
  });

  it.each(['rejected', 'cancelled'] as const)('uses effective removal to retire suppression even when compensation rejects after a %s grant', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); const controller = new AbortController();
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      host.config.set(key, value);
      if (mode === 'cancelled') controller.abort(); else throw new Error('synthetic lost write response');
    }).mockImplementationOnce((key: string, value: unknown) => { host.config.set(key, value); throw new Error('synthetic lost compensation response'); });
    expect(await confirmSavedGrant(saved, controller.signal)).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.updates).toHaveBeenCalledTimes(2);
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    host.config.set('sessionNavigator.sources', [{ provider: 'generic', rootUri: saved.savedUri.toString() }]);
    host.config.set('sessionNavigator.enabled', true);
    await tree.refresh(false);
    expect(host.scan).toHaveBeenCalledOnce();
  });

  it.each(['rejected', 'cancelled'] as const)('preserves newer settings and residual suppression after a %s saved-file grant', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); const controller = new AbortController();
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: saved.savedUri.toString() };
    const concurrent = [setting, ...host.roots];
    host.updates.mockImplementationOnce((key: string) => {
      host.config.set(key, concurrent); host.overridden = true;
      host.state.set('sessionNavigator.excludedDefaultSources', ['unrelated-exclusion']);
      if (mode === 'cancelled') controller.abort(); else throw new Error('synthetic lost write response');
    });
    expect(await confirmSavedGrant(saved, controller.signal)).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.updates).toHaveBeenCalledOnce();
    expect(host.config.get('sessionNavigator.sources')).toEqual(concurrent);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(['unrelated-exclusion']);
    const store = await (tree as unknown as { ensureStore(sync: boolean): Promise<CatalogStore> }).ensureStore(false);
    expect(store.getSourceMetadata(sourceIdFor(setting))).toMatchObject({ authorizationState: 'authorized' });
    host.config.set('sessionNavigator.enabled', true);
    await tree.refresh(false);
    expect(host.scan).toHaveBeenCalledOnce(); expect(host.scan.mock.calls[0]?.[2]).toBe('codex');
  });

  it.each(['rejected', 'cancelled'] as const)('does not rearm residual suppression retired by explicit refresh during a %s grant compensation', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); const controller = new AbortController();
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      host.config.set(key, value);
      if (mode === 'cancelled') controller.abort(); else throw new Error('synthetic lost write response');
    }).mockImplementation(async () => {
      host.config.set('sessionNavigator.enabled', true);
      await tree.refresh();
      throw new Error('synthetic compensation rejection');
    });
    expect(await confirmSavedGrant(saved, controller.signal)).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.updates).toHaveBeenCalledTimes(2);
    expect(host.config.get('sessionNavigator.sources')).toEqual([{ provider: 'generic', rootUri: saved.savedUri.toString() }]);
    expect(host.scan).toHaveBeenCalledOnce();
    host.probe.mockResolvedValueOnce('synthetic-change-after-explicit-refresh');
    await tree.refresh(false);
    expect(host.scan).toHaveBeenCalledTimes(2);
  });

  it.each(['cancelled', 'rejected'] as const)('retains a pre-existing metadata marker when another saved-file grant is %s', async mode => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); expect(await confirmSavedGrant(saved)).toMatchObject({ outcome: 'accepted' });
    const second = await saved.prepare(); const controller = new AbortController();
    host.updates.mockImplementationOnce(() => { if (mode === 'cancelled') controller.abort(); else throw new Error('configuration rejected'); });
    expect(await confirmSavedGrant(second, controller.signal)).toMatchObject({ outcome: mode === 'cancelled' ? 'cancelled' : 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([{ provider: 'generic', rootUri: saved.savedUri.toString() }]);
    host.config.set('sessionNavigator.enabled', true);
    await tree.refresh(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['grant', 'removal'] as const)('rolls back the exact effective %s write when configuration persistence reports rejection', async action => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant();
    if (action === 'removal') expect(await confirmSavedGrant(saved)).toMatchObject({ outcome: 'accepted' });
    const before = host.config.get('sessionNavigator.sources');
    host.updates.mockImplementationOnce((key: string, value: unknown) => { host.config.set(key, value); throw new Error('lost configuration response'); });
    const result = action === 'grant' ? await confirmSavedGrant(saved)
      : await hostStudioRequest({ type: 'source-remove', selected: { sourceId: sourceIdFor({ provider: 'generic', rootUri: saved.savedUri.toString() }), generation: 'unscanned' } });
    expect(result).toMatchObject({ outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual(before);
    expect(host.state.get('sessionNavigator.excludedDefaultSources') ?? []).toEqual([]);
  });

  it('does not restore a metadata snapshot retired by an explicit refresh during cancellation rollback', async () => {
    host.config.set('sessionNavigator.sources', []);
    const saved = await savedPreviewGrant(); expect(await confirmSavedGrant(saved)).toMatchObject({ outcome: 'accepted' });
    const second = await saved.prepare(); const controller = new AbortController();
    host.config.set('sessionNavigator.enabled', true);
    host.updates.mockImplementationOnce(() => controller.abort()).mockImplementationOnce(async () => { await tree.refresh(); });
    expect(await confirmSavedGrant(second, controller.signal)).toMatchObject({ outcome: 'cancelled' });
    const changed = vi.fn(); const listener = tree.onDidChange(changed);
    host.configuration?.({ affectsConfiguration: key => key === 'jsonlView.sessionNavigator' || key === 'jsonlView.sessionNavigator.sources' });
    expect(changed).toHaveBeenCalled(); listener.dispose();
  });

  it.each(['enqueue', 'start', 'commit'] as const)('revalidates grant expiry at the %s mutation boundary', async boundary => {
    const initial = boundary === 'start' ? host.roots : [];
    host.config.set(SOURCES_SETTING, initial); host.config.set('sessionNavigator.enabled', false);
    const path = join(root, 'ttl.jsonl'); await writeFile(path, '{}\n');
    host.dialog.mockResolvedValueOnce([{ toString: () => pathToFileURL(path).toString() }]);
    const operationId = studioOperationId();
    const grant = await hostStudioRequest({ type: 'add-source', action: 'file', operationId });
    if (grant.type !== 'source-grant') throw new Error('Expected file grant');
    const expire = () => { vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1); };
    let release!: () => void;
    if (boundary === 'enqueue') expire();
    const cancelRemoval = boundary === 'start' ? await holdSourceRemoval(host.roots[0]!) : undefined;
    if (boundary === 'commit') host.updates.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const enqueue = vi.spyOn(SourceAuthorizationTransactions.prototype, 'authorizeSourceSettings');
    const pending = hostStudioRequest({ type: 'source-grant-confirm', providerId: 'generic', grantId: grant.grant.grantId, operationId });
    if (cancelRemoval !== undefined) {
      try {
        await vi.waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
        expire();
      } finally {
        expect(await cancelRemoval()).toMatchObject({ outcome: 'cancelled' });
      }
    }
    if (boundary === 'commit') { await vi.waitFor(() => expect(release).toBeTypeOf('function')); expire(); release(); }
    expect(await pending).toMatchObject({ outcome: 'unavailable', reason: 'grant-expired' });
    expect(host.config.get(SOURCES_SETTING)).toEqual(initial);
    expect(host.updates).toHaveBeenCalledTimes(boundary === 'commit' ? 2 : 0);
    expect(host.state.get('sessionNavigator.excludedDefaultSources') ?? []).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['session-reveal', 'session-copy-path', 'session-copy-id', 'source-reveal'] as const)('rejects %s after Sessions is disabled without platform dispatch', async action => {
    const { entity } = await loadedEntity(); host.config.set('sessionNavigator.enabled', false);
    host.execute.mockClear(); host.clipboard.mockClear();
    const request = action === 'source-reveal'
      ? { type: 'source-action', selected: { sourceId: entity.sourceId, generation: entity.generation }, action: 'reveal' }
      : { type: 'session-action', selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId }, action: action.slice('session-'.length) };
    expect(await studioRequest(request)).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(host.execute).not.toHaveBeenCalled(); expect(host.clipboard).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'superseded'] as const)('does not report shown when a platform session action is %s during dispatch', async mode => {
    const { entity } = await loadedEntity(); const controller = new AbortController();
    let current = true;
    host.execute.mockClear().mockImplementationOnce(async () => { if (mode === 'cancelled') controller.abort(); else current = false; });
    expect(await studioRequest({ type: 'session-action', selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId }, action: 'reveal' }, { signal: controller.signal, isCurrent: () => current })).toMatchObject({ type: 'done', outcome: mode === 'cancelled' ? 'cancelled' : 'stale' });
    expect(host.execute).toHaveBeenCalledTimes(1);
  });

  it.each(['revoked', 'old-generation'] as const)('rejects source and session platform actions for a %s selection', async mode => {
    const { entity } = await loadedEntity();
    if (mode === 'revoked') host.config.set('sessionNavigator.sources', []);
    const selected = { sourceId: entity.sourceId, generation: mode === 'old-generation' ? 'previous-generation' : entity.generation };
    host.execute.mockClear(); host.clipboard.mockClear();
    for (const request of [{ type: 'source-action', selected, action: 'reveal' }, { type: 'session-action', selected: { ...selected, nativeId: entity.nativeId }, action: 'copy-path' }]) {
      expect(await studioRequest(request)).toMatchObject({ type: 'done', outcome: mode === 'revoked' ? 'unavailable' : 'stale' });
    }
    expect(host.execute).not.toHaveBeenCalled(); expect(host.clipboard).not.toHaveBeenCalled();
  });

  it('returns unavailable for a missing session URI before any platform dispatch', async () => {
    const { entity } = await loadedEntity(); await rm(join(root, 'provider', 'sessions', 'thread.jsonl'));
    host.execute.mockClear(); host.clipboard.mockClear();
    expect(await studioRequest({ type: 'session-action', selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId }, action: 'reveal' })).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(host.execute).not.toHaveBeenCalled(); expect(host.clipboard).not.toHaveBeenCalled();
  });

  async function prepareDroppedSource(viewId = 'drop-view', epoch = 'epoch-1') {
    const path = join(root, 'drop.jsonl'); await writeFile(path, '{"synthetic":true}\r\n');
    const binding = { viewId, epoch }; tree.setStudioIntakeOwner(viewId, epoch);
    const original = new AbortController();
    const callbacks = { openSourceReference: vi.fn().mockResolvedValue(true), importText: vi.fn().mockResolvedValue(true) };
    const result = await tree.handleStudioIntake({ intakeProtocolVersion: 1, type: 'preview-uris', uris: [pathToFileURL(path).toString()] }, original.signal, () => true, callbacks, binding);
    if (result.sourceGrant === undefined || result.sourceGrantOperationId === undefined) throw new Error('Expected explicit SPA drop grant');
    expect(callbacks.openSourceReference).not.toHaveBeenCalled();
    const grant = { grantId: result.sourceGrant.grantId, operationId: result.sourceGrantOperationId };
    const confirm = () => tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'source-grant-confirm', providerId: 'generic', ...grant }, new AbortController().signal, () => true, viewId);
    return { path, binding, original, callbacks, grant, confirm };
  }

  it('resumes a confirmed drop once through a fresh request without re-entering its cancelled origin', async () => {
    const prepared = await prepareDroppedSource(); prepared.original.abort();
    const confirmation = await prepared.confirm();
    if (confirmation.type !== 'done' || confirmation.resumeIntakeId === undefined) throw new Error('Expected resume identity');
    const callbacks = { openSourceReference: vi.fn().mockResolvedValue(true), importText: vi.fn().mockResolvedValue(true) };
    const request = { intakeProtocolVersion: 1 as const, type: 'resume-intake' as const, intakeId: confirmation.resumeIntakeId };
    const resumed = await tree.handleStudioIntake(request, new AbortController().signal, () => true, callbacks, prepared.binding);
    expect(resumed.state, resumed.text).toBe('success');
    expect(callbacks.openSourceReference).toHaveBeenCalledWith(expect.objectContaining({ fsPath: prepared.path }), 'studio-drop', expect.any(AbortSignal), expect.any(Function));
    expect(prepared.callbacks.openSourceReference).not.toHaveBeenCalled();
    expect(await tree.handleStudioIntake(request, new AbortController().signal, () => true, callbacks, prepared.binding)).toMatchObject({ state: 'idle' });
    expect(callbacks.openSourceReference).toHaveBeenCalledTimes(1);
    expect(await readFile(prepared.path, 'utf8')).toBe('{"synthetic":true}\r\n');
  });

  it.each(['unknown', 'cross-view', 'old-epoch', 'expired', 'cancelled-request'] as const)('rejects a %s drop resume before material callbacks', async mode => {
    const prepared = await prepareDroppedSource(); const confirmation = await prepared.confirm();
    if (confirmation.type !== 'done' || confirmation.resumeIntakeId === undefined) throw new Error('Expected resume identity');
    let binding = prepared.binding; const controller = new AbortController();
    if (mode === 'cross-view') { binding = { viewId: 'other-view', epoch: 'epoch-1' }; tree.setStudioIntakeOwner(binding.viewId, binding.epoch); }
    if (mode === 'old-epoch') tree.setStudioIntakeOwner(binding.viewId, 'epoch-2');
    if (mode === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1);
    if (mode === 'cancelled-request') controller.abort();
    const callbacks = { openSourceReference: vi.fn().mockResolvedValue(true), importText: vi.fn().mockResolvedValue(true) };
    expect(await tree.handleStudioIntake({ intakeProtocolVersion: 1, type: 'resume-intake', intakeId: mode === 'unknown' ? studioOperationId() : confirmation.resumeIntakeId }, controller.signal, () => true, callbacks, binding)).toMatchObject({ state: 'idle' });
    expect(callbacks.openSourceReference).not.toHaveBeenCalled(); expect(callbacks.importText).not.toHaveBeenCalled();
  });

  it('cancels a pending drop grant without authorizing or invoking its original import callback', async () => {
    const prepared = await prepareDroppedSource();
    expect(await tree.handleStudioCollections({ version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'source-grant-cancel', ...prepared.grant }, new AbortController().signal, () => true, prepared.binding.viewId)).toMatchObject({ outcome: 'cancelled' });
    expect(await prepared.confirm()).toMatchObject({ outcome: 'unavailable' });
    expect(prepared.callbacks.openSourceReference).not.toHaveBeenCalled();
    expect((host.config.get('sessionNavigator.sources') as AuthorizedSourceSetting[]).some(source => source.rootUri === pathToFileURL(prepared.path).toString())).toBe(false);
  });

});

describe('Host consent for a detected Codex split state root', () => {
  async function splitRootGrant(split = true, legacy = false) {
    const codexHome = join(root, 'split-codex');
    const stateHome = join(root, 'split-state');
    await mkdir(join(codexHome, 'sessions'), { recursive: true });
    await mkdir(stateHome);
    const rollout = join(codexHome, 'sessions', 'synthetic.jsonl');
    await writeFile(rollout, JSON.stringify({ type: 'session_meta', payload: { id: 'split-thread' } }) + '\n');
    const db = new DatabaseSync(join(stateHome, 'state_5.sqlite'));
    try {
      db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, recency_at INTEGER NOT NULL, title TEXT NOT NULL, preview TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0)');
      db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('split-thread', rollout, 1000, 1000, 1000, 'Synthetic split root', 'synthetic', 0);
      if (legacy) for (const id of ['split-child', 'split-old']) {
        const path = join(codexHome, 'sessions', id + '.jsonl');
        await writeFile(path, JSON.stringify({ type: 'session_meta', payload: { id } }) + '\n');
        db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, path, 900, 900, 900, id, 'synthetic', 0);
      }
    } finally { db.close(); }
    const setting: AuthorizedSourceSetting = { provider: 'codex', rootUri: pathToFileURL(codexHome).toString(), stateRootUri: pathToFileURL(split ? stateHome : codexHome).toString() };
    host.roots = [setting];
    const legacySetting: AuthorizedSourceSetting = { provider: 'codex', rootUri: setting.rootUri };
    host.config.set('sessionNavigator.sources', legacy ? [legacySetting] : []);
    host.config.set('sessionNavigator.enabled', false);
    const operationId = studioOperationId();
    const reply = await studioRequest({ type: 'connect', providerId: 'codex', operationId });
    if (reply.type !== 'source-grant') throw new Error('Expected a detected Host grant');
    const request = { version: 1 as const, revision: 1, scope: { provider: 'all' as const, sort: 'activity' as const }, type: 'source-grant-confirm' as const, grantId: reply.grant.grantId, providerId: 'codex' as const, operationId };
    const confirm = (signal = new AbortController().signal, current = () => true) => tree.handleStudioCollections(request, signal, current, studioViewId);
    return { setting, legacySetting, request, confirm, codexHome, stateHome };
  }

  it('persists both Host-selected roots and gives the actual provider a readable metadata root after native consent', async () => {
    const grant = await splitRootGrant();
    const { createNativeSessionNavigatorProvider } = await import('../../src/experimental/session-navigator/native-provider');
    const signal = new AbortController().signal;
    await expect(createNativeSessionNavigatorProvider({ provider: 'codex', rootUri: grant.setting.rootUri }).probe(signal))
      .rejects.toThrow('Codex state database was not found');
    host.warning.mockResolvedValueOnce('Authorize source');
    expect(await grant.confirm()).toMatchObject({ outcome: 'accepted', selectedSourceId: sourceIdFor(grant.setting) });
    expect(host.warning).toHaveBeenCalledWith('Authorize read-only Codex source access?', expect.objectContaining({ modal: true, detail: expect.stringContaining(grant.codexHome) }), 'Authorize source');
    expect(host.warning.mock.calls[0]?.[1].detail).toContain(grant.stateHome);
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.setting]);
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
    const [effective] = (tree as unknown as { registeredSettings(): readonly AuthorizedSourceSetting[] }).registeredSettings();
    expect(effective).toEqual(grant.setting);
    const provider = createNativeSessionNavigatorProvider(effective!);
    await expect(provider.probe(signal)).resolves.toBeTypeOf('string');
    const result = await provider.scan(signal, { maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000 });
    expect(result.snapshot.entities).toEqual(expect.arrayContaining([expect.objectContaining({ nativeId: 'split-thread' })]));
  });

  it('denies split-root permission without a Host confirmation capability', async () => {
    tree.dispose(); tree = createTree(new RevealIntentRegistry(), null); tree.start();
    const grant = await splitRootGrant();
    expect(await grant.confirm()).toMatchObject({ outcome: 'cancelled' });
    expect(await grant.confirm()).toMatchObject({ outcome: 'unavailable' });
    expect(host.warning).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('denies permission when the production Host confirmation rejects', async () => {
    const grant = await splitRootGrant(); host.warning.mockRejectedValueOnce(new Error('synthetic native dialog rejection'));
    expect(await grant.confirm()).toMatchObject({ outcome: 'failed' });
    expect(host.warning).toHaveBeenCalledOnce(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('denies permission when an injected Host confirmation throws synchronously', async () => {
    const confirm = vi.fn(() => { throw new Error('synthetic Host callback throw'); });
    tree.dispose(); tree = createTree(new RevealIntentRegistry(), confirm); tree.start();
    const grant = await splitRootGrant();
    expect(await grant.confirm()).toMatchObject({ outcome: 'failed' });
    expect(confirm).toHaveBeenCalledWith({ rootUri: grant.setting.rootUri, stateRootUri: grant.setting.stateRootUri });
    expect(host.warning).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('preserves a nonsplit grant without a Host confirmation capability', async () => {
    tree.dispose(); tree = createTree(new RevealIntentRegistry(), null); tree.start();
    const grant = await splitRootGrant(false);
    expect(await grant.confirm()).toMatchObject({ outcome: 'accepted', selectedSourceId: sourceIdFor(grant.setting) });
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.setting]);
    expect(host.warning).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('reconnects an old root-only grant through disclosed production consent to one readable three-session source', async () => {
    const grant = await splitRootGrant(true, true);
    const { createNativeSessionNavigatorProvider } = await import('../../src/experimental/session-navigator/native-provider');
    const signal = new AbortController().signal;
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.legacySetting]);
    await expect(createNativeSessionNavigatorProvider(grant.legacySetting).probe(signal)).rejects.toThrow('Codex state database was not found');
    host.warning.mockResolvedValueOnce('Authorize source');
    expect(await grant.confirm()).toMatchObject({ outcome: 'accepted', selectedSourceId: sourceIdFor(grant.setting) });
    expect(host.warning.mock.calls[0]?.[1].detail).toContain(grant.codexHome);
    expect(host.warning.mock.calls[0]?.[1].detail).toContain(grant.stateHome);
    expect(host.warning.mock.calls[0]?.[1].detail).toContain('This replaces the existing Codex configuration for this sessions folder.');
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.setting]);
    const settings = (tree as unknown as { registeredSettings(): readonly AuthorizedSourceSetting[] }).registeredSettings();
    expect(settings).toEqual([grant.setting]); expect(sourceIdFor(grant.legacySetting)).not.toBe(sourceIdFor(grant.setting));
    const provider = createNativeSessionNavigatorProvider(settings[0]!);
    await expect(provider.probe(signal)).resolves.toBeTypeOf('string');
    const result = await provider.scan(signal, { maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000 });
    expect(result.snapshot.entities.map(entity => entity.nativeId).sort()).toEqual(['split-child', 'split-old', 'split-thread']);
    expect(host.config.get('sessionNavigator.enabled')).toBe(false);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['missing', 'dismissed', 'cancelled', 'throw'] as const)('preserves the exact old setting when replacement consent is %s', async mode => {
    if (mode === 'missing') { tree.dispose(); tree = createTree(new RevealIntentRegistry(), null); tree.start(); }
    const grant = await splitRootGrant(true, true);
    const before = JSON.stringify(host.config.get('sessionNavigator.sources'));
    host.state.set('sessionNavigator.excludedDefaultSources', [sourceIdFor(grant.legacySetting), sourceIdFor(grant.setting)]);
    if (mode === 'throw') host.warning.mockRejectedValueOnce(new Error('synthetic consent failure'));
    else host.warning.mockResolvedValueOnce(mode === 'cancelled' ? 'Cancel' : undefined);
    expect(await grant.confirm()).toMatchObject({ outcome: mode === 'throw' ? 'failed' : 'cancelled' });
    expect(JSON.stringify(host.config.get('sessionNavigator.sources'))).toBe(before);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual([sourceIdFor(grant.legacySetting), sourceIdFor(grant.setting)]);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('preserves explicit split settings, other providers and custom JSONL roots during legacy replacement', async () => {
    const grant = await splitRootGrant(true, true);
    const explicit: AuthorizedSourceSetting = { ...grant.setting, stateRootUri: pathToFileURL(root).toString() };
    const custom: AuthorizedSourceSetting = { provider: 'codex', rootUri: pathToFileURL(root).toString() };
    const other: AuthorizedSourceSetting = { provider: 'claude', rootUri: grant.setting.rootUri };
    host.config.set('sessionNavigator.sources', [grant.legacySetting, grant.setting, explicit, custom, other]);
    host.warning.mockResolvedValueOnce('Authorize source');
    expect(await grant.confirm()).toMatchObject({ outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.setting, explicit, custom, other]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('preserves an explicit same-folder metadata tuple with a colliding legacy runtime ID', async () => {
    const grant = await splitRootGrant(true, true);
    const explicit: AuthorizedSourceSetting = { ...grant.legacySetting, stateRootUri: grant.legacySetting.rootUri };
    expect(sourceIdFor(explicit)).toBe(sourceIdFor(grant.legacySetting));
    host.config.set('sessionNavigator.sources', [grant.legacySetting, explicit]);
    host.warning.mockResolvedValueOnce('Authorize source');
    expect(await grant.confirm()).toMatchObject({ outcome: 'accepted' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([explicit, grant.setting]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('rejects a colliding explicit replacement of the consent-time legacy tuple', async () => {
    const grant = await splitRootGrant(true, true);
    const explicit: AuthorizedSourceSetting = { ...grant.legacySetting, stateRootUri: grant.legacySetting.rootUri };
    let allow!: () => void;
    host.warning.mockImplementationOnce(() => new Promise<string>(resolve => { allow = () => resolve('Authorize source'); }));
    const pending = grant.confirm();
    await vi.waitFor(() => expect(allow).toBeTypeOf('function'));
    host.config.set('sessionNavigator.sources', [explicit]); allow();
    expect(await pending).toMatchObject({ outcome: 'unavailable' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([explicit]);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
  });

  it('compensates only its operation-added tuple while preserving an explicit metadata alias with the same runtime ID', async () => {
    const grant = await splitRootGrant(true, true);
    const explicit: AuthorizedSourceSetting = { ...grant.setting, stateRootUri: grant.setting.stateRootUri!.replace('file:///', 'file:/') };
    const unrelated: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(join(root, 'concurrent.jsonl')).toString() };
    expect(explicit.stateRootUri).not.toBe(grant.setting.stateRootUri);
    expect(sourceIdFor(explicit)).toBe(sourceIdFor(grant.setting));
    host.config.set('sessionNavigator.sources', [grant.legacySetting, explicit]);
    host.warning.mockResolvedValueOnce('Authorize source');
    host.updates.mockImplementationOnce((key: string, value: AuthorizedSourceSetting[]) => {
      host.config.set(key, [...value, unrelated]); host.overridden = true; throw new Error('synthetic lost response');
    }).mockImplementationOnce((key: string, value: unknown) => { host.config.set(key, value); });
    expect(await grant.confirm()).toMatchObject({ outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([explicit, unrelated, grant.legacySetting]);
    expect(host.updates).toHaveBeenCalledTimes(2); expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['consent', 'queue', 'exclusion'] as const)('rejects same-root configuration drift at the %s replacement boundary', async boundary => {
    const grant = await splitRootGrant(true, true);
    const competitor: AuthorizedSourceSetting = { ...grant.setting, stateRootUri: pathToFileURL(root).toString() };
    host.state.set('sessionNavigator.excludedDefaultSources', [sourceIdFor(grant.setting)]);
    let release!: () => void;
    if (boundary === 'consent') host.warning.mockImplementationOnce(() => new Promise<string>(resolve => { release = () => resolve('Authorize source'); }));
    else host.warning.mockResolvedValueOnce('Authorize source');
    const cancelRemoval = boundary === 'queue' ? await holdSourceRemoval(grant.legacySetting) : undefined;
    const enqueue = vi.spyOn(SourceAuthorizationTransactions.prototype, 'authorizeSourceSettings');
    if (boundary === 'exclusion') host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = grant.confirm();
    try {
      await vi.waitFor(() => {
        expect(host.warning).toHaveBeenCalledOnce();
        if (cancelRemoval === undefined) expect(release).toBeTypeOf('function');
        else expect(enqueue).toHaveBeenCalledOnce();
      });
      host.config.set(SOURCES_SETTING, [grant.legacySetting, competitor]);
    } finally {
      if (cancelRemoval !== undefined) expect(await cancelRemoval()).toMatchObject({ outcome: 'cancelled' });
      else release?.();
    }
    expect(await pending).toMatchObject({ outcome: boundary === 'consent' ? 'unavailable' : 'cancelled' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.legacySetting, competitor]);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual([sourceIdFor(grant.setting)]);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it.each(['rejected-add', 'rejected-delete', 'cancelled-add', 'cancelled-delete'] as const)('restores only its removed legacy entry after %s with unrelated concurrent intent', async mode => {
    const grant = await splitRootGrant(true, true); const controller = new AbortController();
    const unrelated: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(join(root, 'unrelated.jsonl')).toString() };
    const deleting = mode.endsWith('delete');
    host.config.set('sessionNavigator.sources', [grant.legacySetting, ...(deleting ? [unrelated] : [])]);
    host.state.set('sessionNavigator.excludedDefaultSources', [sourceIdFor(grant.setting)]);
    host.warning.mockResolvedValueOnce('Authorize source');
    host.updates.mockImplementationOnce((key: string, value: AuthorizedSourceSetting[]) => {
      host.config.set(key, deleting ? value.filter(source => sourceIdFor(source) !== sourceIdFor(unrelated)) : [...value, unrelated]);
      host.state.set('sessionNavigator.excludedDefaultSources', ['concurrent-exclusion']); host.overridden = true;
      if (mode.startsWith('cancelled')) controller.abort(); else throw new Error('synthetic lost settings response');
    }).mockImplementationOnce((key: string, value: unknown) => { host.config.set(key, value); });
    expect(await grant.confirm(controller.signal)).toMatchObject({ outcome: mode.startsWith('cancelled') ? 'cancelled' : 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([...(deleting ? [] : [unrelated]), grant.legacySetting]);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(['concurrent-exclusion', sourceIdFor(grant.setting)]);
    expect(host.updates).toHaveBeenCalledTimes(2); expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('preserves a preexisting explicit split grant while restoring its owned legacy removal', async () => {
    const grant = await splitRootGrant(true, true);
    const unrelated: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(join(root, 'concurrent.jsonl')).toString() };
    host.config.set('sessionNavigator.sources', [grant.legacySetting, grant.setting]);
    host.warning.mockResolvedValueOnce('Authorize source');
    host.updates.mockImplementationOnce((key: string, value: AuthorizedSourceSetting[]) => {
      host.config.set(key, [...value, unrelated]); host.overridden = true; throw new Error('synthetic lost response');
    }).mockImplementationOnce((key: string, value: unknown) => { host.config.set(key, value); });
    expect(await grant.confirm()).toMatchObject({ outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.setting, unrelated, grant.legacySetting]);
    expect(host.updates).toHaveBeenCalledTimes(2); expect(host.scan).not.toHaveBeenCalled();
  });

  it.each(['compensation-rejected', 'same-root-competitor'] as const)('reports residual permission without accepted ACK or scan after %s', async mode => {
    const grant = await splitRootGrant(true, true);
    const extra: AuthorizedSourceSetting = mode === 'same-root-competitor' ? { ...grant.setting, stateRootUri: pathToFileURL(root).toString() }
      : { provider: 'generic', rootUri: pathToFileURL(join(root, 'concurrent.jsonl')).toString() };
    host.warning.mockResolvedValueOnce('Authorize source');
    host.updates.mockImplementationOnce((key: string, value: AuthorizedSourceSetting[]) => {
      host.config.set(key, [...value, extra]); host.overridden = true;
      if (mode === 'compensation-rejected') throw new Error('synthetic lost response');
    }).mockImplementation(() => { throw new Error('synthetic compensation rejection'); });
    expect(await grant.confirm()).toMatchObject({ type: 'done', outcome: 'failed' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([grant.setting, extra]);
    const effective = (tree as unknown as { registeredSettings(): readonly AuthorizedSourceSetting[] }).registeredSettings();
    expect(effective).toContainEqual(grant.setting); expect(effective).not.toContainEqual(grant.legacySetting);
    expect(host.updates).toHaveBeenCalledTimes(mode === 'compensation-rejected' ? 2 : 1);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });

  it('rejects forged Webview roots and unknown grants before consent or writes', async () => {
    const grant = await splitRootGrant();
    expect(isStudioSessionsRequest({ ...grant.request, stateRootUri: pathToFileURL(join(root, 'forged-state')).toString() })).toBe(false);
    expect(isStudioSessionsRequest({ ...grant.request, rootUri: grant.setting.rootUri })).toBe(false);
    expect(await tree.handleStudioCollections({ ...grant.request, grantId: studioOperationId() }, new AbortController().signal, () => true, studioViewId)).toMatchObject({ outcome: 'unavailable' });
    expect(await tree.handleStudioCollections(grant.request, new AbortController().signal, () => true, 'other-consumer')).toMatchObject({ outcome: 'unavailable' });
    expect(host.warning).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
  });

  it.each(['file', 'canonical-change'] as const)('rejects an unsafe Host metadata root before consent (%s)', async mode => {
    const grant = await splitRootGrant();
    if (mode === 'file') {
      await rm(grant.stateHome, { recursive: true }); await writeFile(grant.stateHome, 'synthetic non-directory');
    } else {
      host.validateSource.mockImplementation(async (value: string) => ({ fsPath: value === grant.setting.stateRootUri ? root : fileURLToPath(value), toString: () => value }));
    }
    expect(await grant.confirm()).toMatchObject({ outcome: 'unavailable' });
    expect(host.warning).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
  });

  it.each(['state-root', 'jsonl-root', 'removed'] as const)('rejects a detected candidate changed before confirmation (%s)', async mode => {
    const grant = await splitRootGrant();
    host.roots = mode === 'removed' ? [] : [{ ...grant.setting, ...(mode === 'state-root' ? { stateRootUri: pathToFileURL(root).toString() } : { rootUri: pathToFileURL(root).toString() }) }];
    expect(await grant.confirm()).toMatchObject({ outcome: 'unavailable' });
    expect(host.warning).not.toHaveBeenCalled(); expect(host.updates).not.toHaveBeenCalled();
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
  });

  it.each([undefined, 'Cancel'])('leaves both roots unauthorized when native consent is %s', async answer => {
    const grant = await splitRootGrant(); host.warning.mockResolvedValueOnce(answer);
    expect(await grant.confirm()).toMatchObject({ outcome: 'cancelled' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.updates).not.toHaveBeenCalled(); expect(host.scan).not.toHaveBeenCalled();
    expect(await grant.confirm()).toMatchObject({ outcome: 'unavailable' });
  });

  it.each(['abort', 'stale', 'candidate-change', 'grant-cancel', 'owner-change', 'expired'] as const)('revokes pending native consent on %s', async mode => {
    const grant = await splitRootGrant(); const controller = new AbortController(); let current = true;
    let allow!: () => void;
    host.warning.mockImplementationOnce(() => new Promise<string>(resolve => { allow = () => resolve('Authorize source'); }));
    const pending = grant.confirm(controller.signal, () => current);
    await vi.waitFor(() => expect(allow).toBeTypeOf('function'));
    if (mode === 'abort') controller.abort();
    if (mode === 'stale') current = false;
    if (mode === 'candidate-change') host.roots = [{ ...grant.setting, stateRootUri: pathToFileURL(root).toString() }];
    if (mode === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1);
    if (mode === 'grant-cancel') await tree.handleStudioCollections({ ...grant.request, type: 'source-grant-cancel' }, new AbortController().signal, () => true, studioViewId);
    if (mode === 'owner-change') tree.setStudioIntakeOwner(studioViewId, 'replacement-owner-epoch');
    allow();
    expect(await pending).toMatchObject({ outcome: mode === 'expired' ? 'unavailable' : 'cancelled' });
    expect(host.updates).not.toHaveBeenCalled(); expect(host.config.get('sessionNavigator.sources')).toEqual([]);
  });

  it.each(['candidate-change', 'abort'] as const)('revalidates split-root consent after the exclusion write (%s)', async mode => {
    const grant = await splitRootGrant(); const controller = new AbortController();
    const sourceId = sourceIdFor(grant.setting); host.state.set('sessionNavigator.excludedDefaultSources', [sourceId]);
    host.warning.mockResolvedValueOnce('Authorize source'); let release!: () => void;
    host.persist.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = grant.confirm(controller.signal);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    if (mode === 'abort') controller.abort(); else host.roots = [{ ...grant.setting, stateRootUri: pathToFileURL(root).toString() }];
    release();
    expect(await pending).toMatchObject({ outcome: 'cancelled' });
    expect(host.updates).not.toHaveBeenCalled(); expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual([sourceId]);
  });

  it.each(['rejected', 'cancelled', 'candidate-change'] as const)('compensates a split-root settings write and exclusions after %s', async mode => {
    const grant = await splitRootGrant(); const controller = new AbortController();
    const sourceId = sourceIdFor(grant.setting); host.state.set('sessionNavigator.excludedDefaultSources', [sourceId]);
    host.warning.mockResolvedValueOnce('Authorize source');
    host.updates.mockImplementationOnce((key: string, value: unknown) => {
      host.config.set(key, value); host.state.set('sessionNavigator.excludedDefaultSources', ['concurrent-exclusion']);
      if (mode === 'cancelled') controller.abort();
      else if (mode === 'candidate-change') host.roots = [{ ...grant.setting, stateRootUri: pathToFileURL(root).toString() }];
      else throw new Error('synthetic write response lost');
    });
    expect(await grant.confirm(controller.signal)).toMatchObject({ outcome: mode === 'rejected' ? 'failed' : 'cancelled' });
    expect(host.config.get('sessionNavigator.sources')).toEqual([]);
    expect(host.state.get('sessionNavigator.excludedDefaultSources')).toEqual(['concurrent-exclusion', sourceId]);
    expect(host.scan).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled();
  });
});

describe('V07 inline Service recovery', () => {
  it('removes a partially written inline preview before reporting failure and safely retries the same operation', async () => {
    const text = '{"recovery":"partial-inline-write"}\n';
    const request = { type: 'add-source', action: 'create-inline-preview', operationId: studioOperationId(), text };
    const probe = await open(join(root, 'write-fault-probe'), 'wx');
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    const originalWrite = prototype.writeFile;
    await probe.close();
    let failedPath: string | undefined;
    let partialBytes: Buffer | undefined;
    let intendedFaultReached = false;
    const create = vi.spyOn(tree.previews, 'create');
    // Keep the real Service, store, file handle, partial write and cleanup. Inject only the write fault.
    const fault = vi.spyOn(prototype, 'writeFile').mockImplementation(async function (this: FileHandle, ...args: Parameters<FileHandle['writeFile']>) {
      if (args[0] === text && failedPath === undefined) {
        failedPath = tree.previews.list()[0]!.sourceUri.fsPath;
        await originalWrite.call(this, '{', { encoding: 'utf8' });
        partialBytes = await readFile(failedPath);
        intendedFaultReached = true;
        throw Object.assign(new Error('Synthetic inline write failure after one physical byte'), { code: 'EIO' });
      }
      return originalWrite.apply(this, args);
    });
    try {
      expect(await hostStudioRequest(request)).toMatchObject({ type: 'done', outcome: 'failed' });
      expect(partialBytes).toEqual(Buffer.from('{', 'utf8'));
      expect(intendedFaultReached).toBe(true);
      expect(failedPath).toBeDefined();
      expect(tree.previews.list()).toEqual([]);
      expect(await hostStudioRequest({ type: 'previews-list' })).toMatchObject({ type: 'previews', previews: [] });
      await expect(stat(failedPath!)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readdir(dirname(failedPath!))).toEqual([]);
      expect(host.execute).not.toHaveBeenCalled();

      const receipt = await hostStudioRequest(request);
      expect(receipt).toMatchObject({ type: 'inline-preview-created', operationId: request.operationId });
      if (receipt.type !== 'inline-preview-created') throw new Error('Expected a successful explicit retry');
      const preview = tree.previews.list()[0]!;
      expect(tree.previews.list()).toHaveLength(1);
      expect(preview.id).toBe(receipt.previewId);
      expect(await readFile(preview.sourceUri.fsPath, 'utf8')).toBe(text);
      expect(await hostStudioRequest({ type: 'previews-list' })).toMatchObject({ type: 'previews', previews: [{ previewId: receipt.previewId }] });
      expect(await hostStudioRequest(request)).toEqual(receipt);
      expect(create).toHaveBeenCalledTimes(2);
      expect(host.execute).not.toHaveBeenCalled();
    } finally { fault.mockRestore(); }
  });

  it('retains two sequential distinct operations as distinct previews and reopens each exact identity', async () => {
    const create = vi.spyOn(tree.previews, 'create');
    const requests = ['first', 'second'].map(value => ({ type: 'add-source', action: 'create-inline-preview',
      operationId: studioOperationId(), text: JSON.stringify({ recovery: value }) + '\n' }));
    const first = await hostStudioRequest(requests[0]!);
    const second = await hostStudioRequest(requests[1]!);
    if (first.type !== 'inline-preview-created' || second.type !== 'inline-preview-created') throw new Error('Expected two creation receipts');
    expect(first.operationId).toBe(requests[0]!.operationId);
    expect(second.operationId).toBe(requests[1]!.operationId);
    expect(first.operationId).not.toBe(second.operationId);
    expect(first.previewId).not.toBe(second.previewId);
    const previews = tree.previews.list();
    expect(previews.map(preview => preview.id)).toEqual([first.previewId, second.previewId]);
    expect(previews[0]!.sourceUri.toString()).not.toBe(previews[1]!.sourceUri.toString());
    expect(await hostStudioRequest({ type: 'previews-list' })).toMatchObject({ type: 'previews',
      previews: [{ previewId: second.previewId }, { previewId: first.previewId }] });
    expect(host.execute).not.toHaveBeenCalled();
    for (const [index, preview] of previews.entries()) {
      expect(await readFile(preview.sourceUri.fsPath, 'utf8')).toBe(requests[index]!.text);
      expect(await hostStudioRequest({ type: 'preview-open', previewId: preview.id, target: 'temporary' })).toMatchObject({ type: 'done', outcome: 'shown' });
      expect(host.execute).toHaveBeenLastCalledWith('vscode.openWith', preview.sourceUri, 'jsonlView.editor');
    }
    expect(await hostStudioRequest(requests[0]!)).toEqual(first);
    expect(await hostStudioRequest(requests[1]!)).toEqual(second);
    expect(create).toHaveBeenCalledTimes(2);
    expect(tree.previews.list().map(preview => preview.id)).toEqual([first.previewId, second.previewId]);
  });

  it('keeps the inline-created preview after an open failure and reopens it without a second create', async () => {
    const create = vi.spyOn(tree.previews, 'create');
    const text = '{"recovery":"same-preview-open"}\n';
    const receipt = await hostStudioRequest({ type: 'add-source', action: 'create-inline-preview', operationId: studioOperationId(), text });
    if (receipt.type !== 'inline-preview-created') throw new Error('Expected a creation receipt');
    const preview = tree.previews.list()[0]!;
    const before = await stat(preview.sourceUri.fsPath);
    const request = { type: 'preview-open', previewId: receipt.previewId, target: 'temporary' };
    host.execute.mockRejectedValueOnce(new Error('Synthetic editor open failure'));
    expect(await hostStudioRequest(request)).toMatchObject({ type: 'done', outcome: 'unavailable' });
    expect(await hostStudioRequest({ type: 'previews-list' })).toMatchObject({ type: 'previews', previews: [{ previewId: receipt.previewId }] });
    expect(await readFile(preview.sourceUri.fsPath, 'utf8')).toBe(text);
    expect(await hostStudioRequest(request)).toMatchObject({ type: 'done', outcome: 'shown' });
    expect(host.execute.mock.calls).toEqual([
      ['vscode.openWith', preview.sourceUri, 'jsonlView.editor'],
      ['vscode.openWith', preview.sourceUri, 'jsonlView.editor'],
    ]);
    expect(tree.previews.list()).toEqual([preview]);
    expect(await stat(preview.sourceUri.fsPath)).toMatchObject({ ino: before.ino, size: before.size, mtimeMs: before.mtimeMs });
    expect(await readFile(preview.sourceUri.fsPath, 'utf8')).toBe(text);
    expect(create).toHaveBeenCalledOnce();
  });
});
