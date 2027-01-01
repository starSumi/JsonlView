import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { DocumentController } from '../../../src/extension/document-controller';
import { IntegratedJsonlSession } from '../../../src/extension/integrated-session/integrated-session';
import { NativeMaterialService } from '../../../src/extension/materials/native-service';
import { readerActionAuthorized, selectReaderActionTarget, studioReaderViewBinding } from '../../../src/extension/views/reader-action-target';
import type { HostExtensionMessage } from '../../../src/shared/contracts/envelope';
import { PROTOCOL_VERSION } from '../../../src/shared/contracts/identity';
import { UNKNOWN_RUNTIME_IDENTITY } from '../../../src/shared/execution-identity';

// Only native picker/progress UI is replaced. Session, controller, SQLite and export IO are real.
const host = vi.hoisted(() => ({ choose: vi.fn(), pick: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn(),
  nativeGroup: undefined as vscode.TabGroup | undefined, groups: [] as vscode.TabGroup[], alwaysShowEditorActions: false }));
vi.mock('vscode', () => ({
  Uri: {
    file: (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => pathToFileURL(fsPath).href }),
    joinPath: (uri: { path: string }, ...paths: string[]) => ({ path: [uri.path, ...paths].join('/') }),
  },
  TabInputCustom: class { constructor(readonly uri: vscode.Uri, readonly viewType: string) {} },
  RelativePattern: class {},
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) => key === 'workbench.editor.alwaysShowEditorActions' ? host.alwaysShowEditorActions : fallback,
      inspect: (key: string) => key === 'jsonlView.profile.autoDetect' ? { globalValue: false } : undefined,
    }),
    createFileSystemWatcher: () => ({
      dispose() {},
      onDidChange: () => ({ dispose() {} }),
      onDidCreate: () => ({ dispose() {} }),
      onDidDelete: () => ({ dispose() {} }),
    }),
  },
  ProgressLocation: { Notification: 15 },
  window: {
    tabGroups: { get activeTabGroup() { return host.nativeGroup; }, get all() { return host.groups; } },
    showSaveDialog: host.choose, showQuickPick: host.pick,
    showInformationMessage: host.info, showWarningMessage: host.warning, showErrorMessage: host.error,
    withProgress: async (_options: unknown, task: (progress: unknown, token: unknown) => unknown) => task({}, {
      isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }),
    }),
  },
}));
import { JsonlViewDocument, JsonlViewProvider } from '../../../src/extension/extension';
import { TabInputCustom } from 'vscode';

const nativeBytes = '\uFEFF{"owner":"native-A","id":9}\r\n{"owner":"native-A","id":10}\n';
const studioLines = ['{"owner":"studio-B","kind":"match","id":0}\r\n',
  '{"owner":"studio-B","kind":"selected","id":1}\n', '{"owner":"studio-B","kind":"match","id":2}'];
const studioBytes = studioLines.join('');
const signal = () => new AbortController().signal;
const sha256 = (bytes: string | Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function uri(fsPath: string): vscode.Uri {
  return { scheme: 'file', fsPath, toString: () => pathToFileURL(fsPath).href } as vscode.Uri;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let root: string;
const sessions: IntegratedJsonlSession[] = [];
const services: NativeMaterialService[] = [];
const controllers: DocumentController[] = [];
const registrations: { dispose(): void }[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jsonlview-studio-actions-'));
  vi.resetAllMocks();
  host.nativeGroup = undefined; host.groups = []; host.alwaysShowEditorActions = false;
  host.choose.mockResolvedValue(uri(join(root, 'export.jsonl')));
  host.pick.mockImplementation(async (items: { scope: string }[]) => items.find(item => item.scope === 'matching'));
});
afterEach(async () => {
  for (const registration of registrations.splice(0)) registration.dispose();
  for (const controller of controllers.splice(0)) controller.dispose();
  for (const service of services.splice(0)) await service.dispose();
  for (const session of sessions.splice(0)) await session.dispose();
  if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith('jsonlview-studio-actions-')) {
    throw new Error('Invalid test cleanup root.');
  }
  await rm(root, { recursive: true, force: true });
});

async function realDocument(name: string, bytes: string, hasPanels: boolean) {
  const resource = uri(join(root, name + '.jsonl'));
  await writeFile(resource.fsPath, bytes);
  const session = await IntegratedJsonlSession.open(resource.fsPath, {
    uri: resource.toString(), autoDetectProfiles: false, backgroundIndexing: false,
  });
  sessions.push(session);
  return { uri: resource, session, hasPanels, rebuild: vi.fn(async () => { await session.rebuild(signal()); }) };
}
type TestDocument = Awaited<ReturnType<typeof realDocument>>;
type ProviderDocument = Parameters<JsonlViewProvider['registerStudioReaderSource']>[0];
function providerDocument(document: TestDocument): ProviderDocument {
  // Match the existing jsonl-command fixture's document adapter; never activate the extension.
  return document as unknown as ProviderDocument;
}
async function fixture(withOtherStudioReader = false) {
  const a = await realDocument('native-A', nativeBytes, true);
  const b = await realDocument('studio-B', studioBytes, false);
  const provider = new JsonlViewProvider({ globalStorageUri: uri(join(root, 'exports')) } as never,
    {} as never, () => undefined, undefined, UNKNOWN_RUNTIME_IDENTITY);
  // Existing two-field fixture seam preserves A as the last resolved native editor.
  const native = provider as unknown as { resolvedDocuments: Set<ProviderDocument>; lastResolvedDocument: ProviderDocument };
  native.resolvedDocuments.add(providerDocument(a));
  native.lastResolvedDocument = providerDocument(a);
  const state = { studioActive: true, allowed: true };
  provider.setStudioReaderOwner(() => state.studioActive,
    () => state.allowed ? { document: b, current: () => state.studioActive && state.allowed } : false);
  if (withOtherStudioReader) {
    const other = await realDocument('other-inline', '{"owner":"other-inline"}\n', false);
    registrations.push(provider.registerStudioReaderSource(providerDocument(other), () => true));
  }
  const binding = provider.registerStudioReaderSource(providerDocument(b), () => state.allowed);
  registrations.push(binding);
  return { provider, a, b, state, binding };
}
function request(session: IntegratedJsonlSession, type: string, payload: Record<string, unknown>) {
  const snapshot = session.getSummary().snapshot;
  return { protocolVersion: PROTOCOL_VERSION, direction: 'webview-to-host', delivery: 'request', type,
    documentId: snapshot.documentId, generation: snapshot.generation, epoch: snapshot.epoch, requestId: randomUUID(), payload };
}
async function acceptStudioIntents(f: Awaited<ReturnType<typeof fixture>>, delivered = true) {
  const messages: HostExtensionMessage[] = [];
  const controller = new DocumentController(f.b.session, { postMessage: async message => { messages.push(message); return delivered; } }, {
    onAcceptedRawQuery: f.binding.acceptQuery, onAcceptedRawSelection: f.binding.acceptSelection,
  });
  controllers.push(controller);
  const page = await f.b.session.getRows({ limit: 3 }, signal());
  expect(page.rows).toHaveLength(3);
  await controller.handleMessage(request(f.b.session, 'GET_ROWS', {
    limit: 3, predicate: { op: 'text_search', value: '"kind":"match"', caseSensitive: true },
  }));
  await controller.handleMessage(request(f.b.session, 'GET_DETAIL', { ref: page.rows[1]!.ref }));
  const rows = messages.find(message => message.type === 'ROWS');
  expect(rows?.payload.rows.map(row => row.ref.ordinal)).toEqual(['0', '2']);
  expect(messages.find(message => message.type === 'DETAIL')?.payload.ref.ordinal).toBe('1');
}
async function expectAbsent(path: string) {
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
}

async function sharedNativeSplits() {
  const resource = uri(join(root, 'native-split.jsonl'));
  await writeFile(resource.fsPath, studioBytes);
  const document = await JsonlViewDocument.create(resource, {
    isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }),
  });
  sessions.push(document.session);
  registrations.push({ dispose: () => document.dispose() });
  const provider = new JsonlViewProvider({
    globalStorageUri: uri(join(root, 'exports')),
    extensionUri: { path: '/extension', with: ({ path }: { path: string }) => path },
    globalState: { get: () => undefined },
    subscriptions: registrations,
  } as never, { take: () => undefined } as never, () => undefined, undefined, UNKNOWN_RUNTIME_IDENTITY);
  const splits = [1, 2].map(viewColumn => {
    const group = { viewColumn, activeTab: { input: new TabInputCustom(resource, 'jsonlView.editor') } } as vscode.TabGroup;
    const post = vi.fn(async (_message: HostExtensionMessage) => true);
    let receive!: (message: unknown) => void;
    let dispose!: () => void;
    const close = () => { const release = dispose; dispose = () => {}; release(); };
    const panel = {
      viewColumn,
      get active() { return host.nativeGroup === group; },
      visible: true,
      webview: {
        asWebviewUri: (value: unknown) => value,
        cspSource: 'vscode-webview://fixture',
        postMessage: post,
        onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return { dispose() {} }; },
      },
      onDidDispose: (listener: typeof dispose) => { dispose = listener; return { dispose() {} }; },
      onDidChangeViewState: () => ({ dispose() {} }),
    } as unknown as vscode.WebviewPanel;
    provider.resolveCustomEditor(document, panel);
    registrations.unshift({ dispose: close });
    return { group, close, async deliver(type: 'GET_ROWS' | 'GET_DETAIL', payload: Record<string, unknown>) {
      const message = request(document.session, type, payload);
      receive(message);
      await vi.waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
        type: type === 'GET_ROWS' ? 'ROWS' : 'DETAIL', requestId: message.requestId,
      })));
    } };
  });
  host.groups = splits.map(split => split.group);
  const [left, right] = splits;
  const page = await document.session.getRows({ limit: 3 }, signal());
  return { provider, document, left: left!, right: right!, page };
}
async function expectSourcesPreserved(f: Awaited<ReturnType<typeof fixture>>) {
  expect(await readFile(f.a.uri.fsPath)).toEqual(Buffer.from(nativeBytes));
  expect(await readFile(f.b.uri.fsPath)).toEqual(Buffer.from(studioBytes));
}
async function materialFixture() {
  const storageRoot = join(root, 'materials');
  await mkdir(storageRoot);
  let destination = join(root, 'studio-material-copy.jsonl');
  const created = await NativeMaterialService.create({
    storageRoot, lockCapability: 'verified', authorize: async () => 'workspace-trust-v1',
    chooseDestination: async () => pathToFileURL(destination).href,
    openFile: async () => ({ ok: true, value: { state: 'opened', closed: Promise.resolve() } }),
  }, signal());
  if (!created.ok) throw new Error('Real material service failed: ' + created.code);
  services.push(created.value);
  return { service: created.value, destination: () => destination, setDestination: (path: string) => { destination = path; } };
}

describe('Studio material view lease admission', () => {
  it('admits the production UUID binding through real import and Save As, retires B and preserves the independent native A lease', async () => {
    const f = await materialFixture();
    const attachmentId = randomUUID();
    const studio = studioReaderViewBinding(attachmentId);
    const native = { viewId: randomUUID(), epoch: randomUUID() };
    f.service.activateView(native.viewId, native.epoch);
    f.service.activateView(studio.viewId, studio.epoch);
    const exact = '\uFEFF{"synthetic":"材料😀"}\r\nnull\n';
    const imported = await f.service.importPaste({ ...studio, text: exact, displayName: 'studio-paste.jsonl' }, signal());
    if (!imported.ok) throw new Error('Studio material admission failed: ' + imported.code);
    const selected = { materialId: imported.value.material.materialId, expectedRevision: imported.value.material.revision };
    const ticket = f.service.issueSaveAs(selected, studio);
    if (!ticket.ok) throw new Error('Studio Save As admission failed: ' + ticket.code);
    expect((await f.service.saveAs({ ...studio, selected, operationId: ticket.value.operationId }, signal())).ok).toBe(true);
    expect(await readFile(f.destination())).toEqual(Buffer.from(exact));
    const pending = f.service.issueSaveAs(selected, studio);
    if (!pending.ok) throw new Error('Second Studio ticket failed: ' + pending.code);
    f.service.retireView(studio.viewId);
    expect(f.service.issueSaveAs(selected, studio)).toEqual({ ok: false, code: 'invalid-input' });
    f.setDestination(join(root, 'retired-studio-copy.jsonl'));
    expect((await f.service.saveAs({ ...studio, selected, operationId: pending.value.operationId }, signal())).ok).toBe(false);
    await expectAbsent(f.destination());
    const nativeTicket = f.service.issueSaveAs(selected, native);
    if (!nativeTicket.ok) throw new Error('Independent native lease was lost: ' + nativeTicket.code);
    f.setDestination(join(root, 'native-material-copy.jsonl'));
    expect((await f.service.saveAs({ ...native, selected, operationId: nativeTicket.value.operationId }, signal())).ok).toBe(true);
    expect(await readFile(f.destination())).toEqual(Buffer.from(exact));
    expect(studio).toEqual({ viewId: attachmentId, epoch: attachmentId });
  });

  it('rejects a prefixed attachment identity at actual material admission', async () => {
    const { service } = await materialFixture();
    const attachmentId = randomUUID();
    const invalid = { viewId: 'studio-reader:' + attachmentId, epoch: attachmentId };
    service.activateView(invalid.viewId, invalid.epoch);
    expect(await service.importPaste({ ...invalid, text: '{}\n', displayName: 'rejected.jsonl' }, signal()))
      .toEqual({ ok: false, code: 'invalid-input' });
    const page = await service.list({ limit: 10 }, signal());
    expect(page.ok && page.value.items).toEqual([]);
  });
});

describe('scoped export with two native panels sharing a file and session', () => {
  it('uses only each panel’s delivered query and selected record', async () => {
    const { provider, left, right, page } = await sharedNativeSplits();
    const deliver = async (split: typeof left, kind: string, selected: number) => {
      await split.deliver('GET_ROWS', { limit: 3, predicate: { op: 'text_search', value: '"kind":"' + kind + '"', caseSensitive: true } });
      await split.deliver('GET_DETAIL', { ref: page.rows[selected]!.ref });
    };
    host.nativeGroup = left.group;
    await deliver(left, 'match', 0);
    host.nativeGroup = right.group;
    host.pick.mockResolvedValueOnce(undefined);
    await provider.exportRawRecords();
    expect(host.pick.mock.calls[0]![0]).toEqual([expect.objectContaining({ scope: 'ordinal-range' })]);
    expect(host.choose).not.toHaveBeenCalled();

    await deliver(right, 'selected', 2);
    for (const [split, matching, selected] of [
      [left, studioLines[0]! + studioLines[2]!, studioLines[0]!],
      [right, studioLines[1]!, studioLines[2]!],
    ] as const) {
      host.nativeGroup = split.group;
      for (const [scope, expected] of [['matching', matching], ['selected-records', selected]] as const) {
        const destination = join(root, split.group.viewColumn + '-' + scope + '.jsonl');
        host.pick.mockImplementationOnce(async (items: { scope: string }[]) => items.find(item => item.scope === scope));
        host.choose.mockResolvedValueOnce(uri(destination));
        await provider.exportRawRecords();
        expect(await readFile(destination)).toEqual(Buffer.from(expected));
      }
    }
  });

  it('keeps the captured query when the other panel delivers a different query while the save picker is open', async () => {
    const { provider, left, right } = await sharedNativeSplits();
    host.nativeGroup = left.group;
    await left.deliver('GET_ROWS', { limit: 3, predicate: { op: 'text_search', value: '"kind":"match"', caseSensitive: true } });
    const started = deferred<void>();
    const picker = deferred<vscode.Uri>();
    host.choose.mockImplementationOnce(async () => { started.resolve(); return picker.promise; });
    const operation = provider.exportRawRecords();
    await started.promise;
    await right.deliver('GET_ROWS', { limit: 3, predicate: { op: 'text_search', value: '"kind":"selected"', caseSensitive: true } });
    const destination = join(root, 'pending-left.jsonl');
    picker.resolve(uri(destination));
    await operation;
    expect(await readFile(destination)).toEqual(Buffer.from(studioLines[0]! + studioLines[2]!));
  });

  it.each(['focus change', 'panel close'] as const)('refuses the captured selection after a %s while its save picker is open', async retirement => {
    const { provider, left, right, page } = await sharedNativeSplits();
    host.nativeGroup = left.group;
    await left.deliver('GET_DETAIL', { ref: page.rows[0]!.ref });
    host.pick.mockImplementationOnce(async (items: { scope: string }[]) => items.find(item => item.scope === 'selected-records'));
    const started = deferred<void>();
    const picker = deferred<vscode.Uri>();
    host.choose.mockImplementationOnce(async () => { started.resolve(); return picker.promise; });
    const operation = provider.exportRawRecords();
    await started.promise;
    if (retirement === 'focus change') host.nativeGroup = right.group;
    else left.close();
    const destination = join(root, 'retired-left.jsonl');
    picker.resolve(uri(destination));
    await operation;
    await expectAbsent(destination);
    expect(host.warning).toHaveBeenCalledTimes(1);
  });
});

describe('actual provider commands with native A and Studio B owners', () => {
  it('binds each split export to its shown reader, blocks transitions, and retains explicit native export', async () => {
    const f = await fixture();
    const c = await realDocument('studio-C', '{"owner":"studio-C"}\n', false);
    f.state.studioActive = false;
    const group = (viewColumn: number) => ({ viewColumn, activeTab: {
      input: new TabInputCustom(f.a.uri, 'jsonlView.editor'),
    } }) as vscode.TabGroup;
    const left = group(1); const right = group(2);
    const panels = [1, 2].map(viewColumn => ({ viewColumn, visible: true,
      get active() { return host.nativeGroup?.viewColumn === viewColumn; } }) as vscode.WebviewPanel);
    const state = { opening: false, current: true };
    const provider = f.provider as unknown as {
      readerAttachments: Map<vscode.WebviewPanel, { captureActionDocument(): false | undefined | { document: ProviderDocument; current: () => boolean } }>;
      controllersByDocument: Map<ProviderDocument, Map<vscode.WebviewPanel, DocumentController>>;
    };
    for (const [i, document] of [f.b, c].entries()) {
      provider.readerAttachments.set(panels[i]!, { captureActionDocument: () => state.opening ? false
        : { document: providerDocument(document), current: () => state.current } });
    }
    provider.controllersByDocument.set(providerDocument(f.a), new Map(panels.map(panel => [panel, {} as DocumentController])));
    host.groups = [left, right];
    for (const [group, document] of [[left, f.b], [right, c]] as const) {
      host.nativeGroup = group;
      const destination = join(root, 'split-' + group.viewColumn + '.jsonl');
      host.choose.mockResolvedValueOnce(uri(destination));
      expect((await f.provider.exportRawSource())?.status).toBe('committed');
      expect(await readFile(destination)).toEqual(await readFile(document.uri.fsPath));
    }
    host.nativeGroup = left;
    await acceptStudioIntents(f);
    const recordsDestination = join(root, 'split-records.jsonl');
    host.choose.mockResolvedValueOnce(uri(recordsDestination));
    await f.provider.exportRawRecords();
    expect(await readFile(recordsDestination)).toEqual(Buffer.from(studioLines[0]! + studioLines[2]!));

    host.choose.mockClear();
    host.pick.mockClear();
    state.opening = true;
    await f.provider.exportRawSource();
    await f.provider.exportRawRecords();
    expect(host.choose).not.toHaveBeenCalled();
    expect(host.pick).not.toHaveBeenCalled();

    state.opening = false;
    host.nativeGroup = right;
    for (const alwaysShowEditorActions of [false, true]) {
      host.alwaysShowEditorActions = alwaysShowEditorActions;
      host.info.mockClear();
      await f.provider.exportRawSource(f.a.uri, { groupId: 17 });
      await f.provider.exportRawRecords(f.a.uri, { groupId: 17 });
      expect(host.choose).not.toHaveBeenCalled();
      expect(host.pick).not.toHaveBeenCalled();
      expect(host.info).toHaveBeenCalledTimes(2);
      expect(host.info).toHaveBeenCalledWith(expect.stringContaining('Command Palette'));
    }
    host.groups = [right];
    const titleDestination = join(root, 'title.jsonl');
    host.choose.mockResolvedValueOnce(uri(titleDestination));
    expect((await f.provider.exportRawSource(f.a.uri, { groupId: 17 }))?.status).toBe('committed');
    expect(await readFile(titleDestination)).toEqual(await readFile(c.uri.fsPath));
    expect((await f.provider.exportRawSource(f.a.uri))?.status).toBe('committed');
    expect(await readFile(join(root, 'export.jsonl'))).toEqual(Buffer.from(nativeBytes));
  });
  it('exports the entire active Studio B source and verifies its bytes, SHA and identity while native A remains open', async () => {
    const f = await fixture(true);
    const result = await f.provider.exportRawSource();
    if (result?.status !== 'committed') throw new Error('Expected a committed Studio export.');
    expect(await readFile(join(root, 'export.jsonl'))).toEqual(Buffer.from(studioBytes));
    expect(result.receipt).toMatchObject({ sha256: sha256(studioBytes), byteLength: String(Buffer.byteLength(studioBytes)),
      documentId: f.b.session.getSummary().snapshot.documentId, generation: f.b.session.getSummary().snapshot.generation });
    expect(result.receipt.documentId).not.toBe(f.a.session.getSummary().snapshot.documentId);
    expect(f.a.hasPanels).toBe(true);
    expect(f.b.hasPanels).toBe(false);
    await expectSourcesPreserved(f);
  });

  it.each(['matching', 'selected-records'] as const)('exports B %s using only real delivered query/detail authority', async scope => {
    const f = await fixture();
    await acceptStudioIntents(f);
    host.pick.mockImplementation(async (items: { scope: string }[]) => items.find(item => item.scope === scope));
    await f.provider.exportRawRecords();
    const expected = scope === 'matching' ? studioLines[0]! + studioLines[2]! : studioLines[1]!;
    const output = await readFile(join(root, 'export.jsonl'));
    expect(output).toEqual(Buffer.from(expected));
    expect(sha256(output)).toBe(sha256(expected));
    expect(output).not.toEqual(Buffer.from(nativeBytes));
    expect(host.error).not.toHaveBeenCalled();
    await expectSourcesPreserved(f);
  });

  it('rebuilds real B into a new generation without rebuilding native A', async () => {
    const f = await fixture();
    const aGeneration = f.a.session.getSummary().snapshot.generation;
    const bGeneration = f.b.session.getSummary().snapshot.generation;
    await f.provider.rebuildActiveDocument();
    expect(f.b.rebuild).toHaveBeenCalledTimes(1);
    expect(f.b.session.getSummary().snapshot.generation).not.toBe(bGeneration);
    expect(f.a.rebuild).not.toHaveBeenCalled();
    expect(f.a.session.getSummary().snapshot.generation).toBe(aGeneration);
    await expectSourcesPreserved(f);
  });

  it.each(['revoked', 'unregistered'] as const)('refuses export and rebuild for %s Studio B without falling back to A', async reason => {
    const f = await fixture();
    if (reason === 'revoked') f.state.allowed = false;
    else f.binding.dispose();
    const aValidation = vi.spyOn(f.a.session, 'validateObservedSource');
    await f.provider.exportRawSource();
    await f.provider.exportRawRecords();
    await f.provider.rebuildActiveDocument();
    expect(host.choose).not.toHaveBeenCalled();
    expect(host.pick).not.toHaveBeenCalled();
    expect(aValidation).not.toHaveBeenCalled();
    expect(f.a.rebuild).not.toHaveBeenCalled();
    expect(f.b.rebuild).not.toHaveBeenCalled();
    await expectAbsent(join(root, 'export.jsonl'));
    await expectSourcesPreserved(f);
  });

  it.each(['source', 'records'] as const)('rejects revoked B after the %s save picker opens, without any A fallback', async command => {
    const f = await fixture();
    if (command === 'records') await acceptStudioIntents(f);
    const aValidation = vi.spyOn(f.a.session, 'validateObservedSource');
    const started = deferred<void>();
    const picker = deferred<vscode.Uri>();
    host.choose.mockImplementation(async () => { started.resolve(); return picker.promise; });
    const operation = command === 'source' ? f.provider.exportRawSource() : f.provider.exportRawRecords();
    await started.promise;
    f.state.allowed = false;
    picker.resolve(uri(join(root, 'export.jsonl')));
    await operation;
    await expectAbsent(join(root, 'export.jsonl'));
    expect(host.choose).toHaveBeenCalledTimes(1);
    expect(aValidation).not.toHaveBeenCalled();
    expect(f.a.rebuild).not.toHaveBeenCalled();
    await expectSourcesPreserved(f);
  });

  it('keeps Studio B usable when native A loses its last panel', async () => {
    const f = await fixture();
    f.a.hasPanels = false;
    const result = await f.provider.exportRawSource();
    expect(result?.status).toBe('committed');
    expect(await readFile(join(root, 'export.jsonl'))).toEqual(Buffer.from(studioBytes));
    await f.provider.rebuildActiveDocument();
    expect(f.b.rebuild).toHaveBeenCalledTimes(1);
    expect(f.a.rebuild).not.toHaveBeenCalled();
  });

  it('honors an explicit native A URI while Studio B is active and revoked', async () => {
    const f = await fixture();
    f.state.allowed = false;
    const result = await f.provider.exportRawSource(f.a.uri);
    expect(result?.status).toBe('committed');
    expect(await readFile(join(root, 'export.jsonl'))).toEqual(Buffer.from(nativeBytes));
    if (result?.status === 'committed') expect(result.receipt.documentId).toBe(f.a.session.getSummary().snapshot.documentId);
    await expectSourcesPreserved(f);
  });

  it('retains explicit native ownership when native and Studio documents share a URI', async () => {
    const f = await fixture();
    const studio = { ...f.b, uri: f.a.uri };
    const owners = { nativeDocuments: [f.a], lastNative: f.a, studioActive: true,
      studioDocuments: [{ document: studio, current: () => f.state.allowed }] };
    expect(selectReaderActionTarget(owners)).toBe(studio);
    expect(selectReaderActionTarget(owners, f.a.uri.toString())).toBe(f.a);
    expect(readerActionAuthorized(studio, owners)).toBe(true);
    f.state.allowed = false;
    expect(selectReaderActionTarget(owners)).toBeUndefined();
    expect(selectReaderActionTarget(owners, f.a.uri.toString())).toBe(f.a);
    expect(readerActionAuthorized(studio, owners)).toBe(false);
  });

  it('does not turn an undelivered Studio query/detail into scoped export authority or export A', async () => {
    const f = await fixture();
    await acceptStudioIntents(f, false);
    host.pick.mockImplementation(async (items: { scope: string }[]) => {
      expect(items.map(item => item.scope)).toEqual(['ordinal-range']);
      return undefined;
    });
    const aValidation = vi.spyOn(f.a.session, 'validateObservedSource');
    await f.provider.exportRawRecords();
    expect(host.pick).toHaveBeenCalledTimes(1);
    expect(host.choose).not.toHaveBeenCalled();
    expect(aValidation).not.toHaveBeenCalled();
    await expectAbsent(join(root, 'export.jsonl'));
  });

  it('preserves the existing last-native target when Studio is inactive', async () => {
    const f = await fixture();
    f.state.studioActive = false;
    const result = await f.provider.exportRawSource();
    expect(result?.status).toBe('committed');
    expect(await readFile(join(root, 'export.jsonl'))).toEqual(Buffer.from(nativeBytes));
    expect(f.b.rebuild).not.toHaveBeenCalled();
  });
});
