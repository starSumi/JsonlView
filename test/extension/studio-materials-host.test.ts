import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { NativeMaterialOptions } from '../../src/extension/materials/native-service';
import type { SessionNavigatorService } from '../../src/experimental/session-navigator/session-navigator-service';
import type { StudioIntakeCallbacks } from '../../src/experimental/session-navigator/studio-intake';
import type { MaterialView } from '../../src/shared/contracts/materials';
import { StudioMaterialHost } from '../../src/extension/studio-materials-host';

const host = vi.hoisted(() => ({ env: { remoteName: undefined as string | undefined }, mkdir: vi.fn(), lstat: vi.fn(), probe: vi.fn(),
  create: vi.fn(), execute: vi.fn(), saveDialog: vi.fn() }));
vi.mock('node:fs/promises', () => ({ mkdir: host.mkdir, lstat: host.lstat }));
vi.mock('../../src/extension/materials/lock-capability-probe', () => ({ probeMaterialLockCapability: host.probe }));
vi.mock('../../src/extension/materials/native-service', () => ({ NativeMaterialService: { create: host.create } }));
vi.mock('vscode', () => ({ env: host.env, workspace: { isTrusted: true },
  Uri: { parse: (value: string) => ({ scheme: 'file', fsPath: fileURLToPath(value), toString: () => value }) },
  commands: { executeCommand: host.execute }, window: { showSaveDialog: host.saveDialog } }));

const materialId = '12345678-1234-4234-9234-123456789abc';
const operationId = '12345678-1234-7234-8234-123456789abc';
const binding = { viewId: '22345678-1234-4234-9234-123456789abc', epoch: '32345678-1234-4234-9234-123456789abc' };
const selected = { materialId, expectedRevision: '1' };
const material: MaterialView = { schema: 'jsonlview.material', version: 1, materialId, revision: '1', sizeBytes: null,
  displayName: 'synthetic.jsonl', storage: 'source-reference', origin: 'studio-drop', availability: 'available',
  history: { state: 'durable', receiptId: operationId }, saveAttempt: { state: 'idle' }, verifiedCopyCount: 0, savedCopy: false, copyReceipts: [] };

function localUri(path: string): vscode.Uri {
  return { scheme: 'file', fsPath: path, toString: (skipEncoding?: boolean) => skipEncoding ? `file:///${path}` : pathToFileURL(path).href } as vscode.Uri;
}
function fixture(scheme = 'file') {
  let options!: NativeMaterialOptions;
  const service = { activateView: vi.fn(), retireView: vi.fn(), list: vi.fn(async () => ({ ok: true, value: { items: [], historyRevision: '1' } })),
    view: vi.fn(async () => ({ ok: true, value: material })), importReference: vi.fn(async () => ({ ok: true, value: { material, operationId } })),
    open: vi.fn(async (selection) => options.openFile({ uri: pathToFileURL(originalPath).href, selected: selection }, new AbortController().signal)),
    issueSaveAs: vi.fn(() => ({ ok: true, value: { operationId } })), saveAs: vi.fn(async () => {
      const destination = await options.chooseDestination(selected, new AbortController().signal);
      return { ok: true, value: { receiptId: operationId, destination } };
    }), markDelivered: vi.fn(), acknowledge: vi.fn(async () => ({ ok: true, value: undefined })), dispose: vi.fn(async () => {}) };
  host.create.mockImplementation(async (input: NativeMaterialOptions) => { options = input; return { ok: true, value: service }; });
  const navigator = { setStudioIntakeOwner: vi.fn(), authorizeStudioSource: vi.fn(async () => 'explicit-grant'), studioSourceGrant: vi.fn(() => 'explicit-grant'),
    handleStudioIntake: vi.fn(async (_message, signal: AbortSignal, current: () => boolean, callbacks: StudioIntakeCallbacks) => {
      const outcome = await callbacks.openSourceReference(localUri(originalPath), 'studio-drop', signal, current);
      if (typeof outcome === 'boolean') throw new Error('Expected material outcome.');
      return { intakeProtocolVersion: 1, type: 'status', state: 'success', text: outcome.message, material: outcome.material, operationId: outcome.operationId };
    }), openTemporaryStudioText: vi.fn(async () => true), openTemporaryStudioUri: vi.fn(async () => true) };
  const manager = new StudioMaterialHost({ globalStorageUri: { scheme, fsPath: join(tmpdir(), 'jsonlview-synthetic-storage') } } as vscode.ExtensionContext,
    navigator as unknown as SessionNavigatorService);
  return { manager, service, navigator, options: () => options };
}
const originalPath = join(tmpdir(), 'studio original 界 #% file.jsonl');
const copyPath = join(tmpdir(), 'studio copy 界 #% file.jsonl');

beforeEach(() => {
  vi.clearAllMocks(); host.env.remoteName = undefined;
  host.mkdir.mockResolvedValue(undefined); host.lstat.mockResolvedValue({ isDirectory: () => true, isSymbolicLink: () => false });
  host.probe.mockResolvedValue({ ok: true, value: 'verified' }); host.execute.mockResolvedValue(undefined);
  host.saveDialog.mockResolvedValue(localUri(copyPath));
});

describe('native Studio material composition', () => {
  it('probes once before service creation and preserves canonical spaces, Unicode, hash and percent paths for original open and Save As', async () => {
    const f = fixture(); f.manager.activateView(binding.viewId, binding.epoch);
    await Promise.all([f.manager.start(), f.manager.start()]);
    expect(host.probe).toHaveBeenCalledTimes(1); expect(host.create).toHaveBeenCalledTimes(1);
    expect(host.mkdir.mock.invocationCallOrder[0]).toBeLessThan(host.probe.mock.invocationCallOrder[0]!);
    expect(host.probe.mock.invocationCallOrder[0]).toBeLessThan(host.create.mock.invocationCallOrder[0]!);
    expect(f.options().lockCapability).toBe('verified');
    let close!: () => void; const closed = new Promise<void>(resolve => { close = resolve; });
    f.manager.registerDocument({ uri: localUri(originalPath), whenDisposed: () => closed });
    const reply = await f.manager.intake({ intakeProtocolVersion: 1, type: 'preview-uris', uris: [pathToFileURL(originalPath).href] }, binding, new AbortController().signal, () => true);
    expect(reply).toMatchObject({ operationId, material });
    expect(f.service.importReference).toHaveBeenCalledWith(expect.objectContaining({ uri: pathToFileURL(originalPath).href }), expect.any(AbortSignal));
    expect(host.execute).toHaveBeenCalledWith('vscode.openWith', expect.objectContaining({ fsPath: originalPath }), 'jsonlView.editor');
    expect(await f.options().openFile({ uri: pathToFileURL(originalPath).href, selected }, new AbortController().signal)).toMatchObject({ ok: true, value: { state: 'opened', closed } });
    await f.manager.handleMaterial({ materialProtocolVersion: 1, type: 'save-as', selected }, binding, new AbortController().signal);
    expect(await f.options().chooseDestination(selected, new AbortController().signal)).toBe(pathToFileURL(copyPath).href);
    f.manager.activateView(binding.viewId, binding.epoch);
    expect(f.service.activateView).toHaveBeenCalledTimes(1);
    close(); await f.manager.shutdown(); expect(f.service.dispose).toHaveBeenCalledTimes(1);
  });

  it.each(['remote', 'virtual', 'probe-failed'] as const)('uses temporary preview fallback when %s prevents verified durable startup', async reason => {
    if (reason === 'remote') host.env.remoteName = 'ssh-remote';
    if (reason === 'probe-failed') host.probe.mockResolvedValue({ ok: false, code: 'unsupported' });
    const f = fixture(reason === 'virtual' ? 'vscode-userdata' : 'file');
    await f.manager.start();
    const reply = await f.manager.intake({ intakeProtocolVersion: 1, type: 'import-jsonl', text: '{"synthetic":true}\n' }, binding, new AbortController().signal, () => true);
    expect(host.create).not.toHaveBeenCalled(); expect(f.manager.enabled).toBe(false);
    expect(reply.text).toContain('Temporary preview'); expect(f.navigator.openTemporaryStudioText).toHaveBeenCalledTimes(1);
    if (reason !== 'probe-failed') { expect(host.mkdir).not.toHaveBeenCalled(); expect(host.probe).not.toHaveBeenCalled(); }
    await f.manager.shutdown();
  });

  it('keeps terminal delivery proof explicit and exact to the live binding', async () => {
    const f = fixture(); await f.manager.start();
    const reply = await f.manager.handleMaterial({ materialProtocolVersion: 1, type: 'save-as', selected }, binding, new AbortController().signal);
    expect(f.service.markDelivered).not.toHaveBeenCalled();
    f.manager.markDelivered(reply, binding);
    expect(f.service.markDelivered).toHaveBeenCalledWith({ ...binding, operationId });
    await f.manager.handleMaterial({ materialProtocolVersion: 1, type: 'ack', operationId }, binding, new AbortController().signal);
    expect(f.service.acknowledge).toHaveBeenCalledWith({ ...binding, operationId }, expect.any(AbortSignal));
    f.manager.retireView(binding.viewId); expect(f.service.retireView).toHaveBeenCalledWith(binding.viewId);
    await f.manager.shutdown();
  });

  it('binds import context to the opened document and leaves normal same-URI reopen without context', async () => {
    const f = fixture(); await f.manager.start();
    const uri = localUri(originalPath);
    const publish = vi.fn(); f.manager.setContextPublisher(publish);
    let close!: () => void;
    const closed = new Promise<void>(resolve => { close = resolve; });
    const document = { uri, whenDisposed: () => closed };
    host.execute.mockImplementationOnce(async () => {
      f.manager.registerDocument(document);
      expect(f.manager.currentSelection(document)).toBeUndefined();
    });
    await f.manager.intake({ intakeProtocolVersion: 1, type: 'preview-uris', uris: [uri.toString()] }, binding,
      new AbortController().signal, () => true);
    expect(f.manager.currentSelection(document)).toEqual(selected);
    expect(await f.manager.contextFor(document, new AbortController().signal)).toEqual(material);
    close(); await closed; await Promise.resolve();
    const reopened = { uri, whenDisposed: () => new Promise<void>(() => {}) };
    f.manager.registerDocument(reopened);
    expect(f.manager.currentSelection(reopened)).toBeUndefined();
    expect(await f.manager.contextFor(reopened, new AbortController().signal)).toBeUndefined();
    const opened = await f.manager.handleMaterial({ materialProtocolVersion: 1, type: 'open', selected }, binding, new AbortController().signal);
    expect(opened.type).toBe('opened');
    expect(f.manager.currentSelection(reopened)).toEqual(selected);
    expect(publish).toHaveBeenLastCalledWith(reopened, selected);
    await f.manager.shutdown();
  });

  it('does not retain a failed open selection or replace an existing document context on failure or cancellation', async () => {
    const f = fixture(); await f.manager.start();
    const uri = localUri(originalPath);
    host.execute.mockRejectedValueOnce(new Error('synthetic open failure'));
    expect(await f.options().openFile({ uri: uri.toString(), selected }, new AbortController().signal)).toMatchObject({ ok: false, code: 'unavailable' });
    const document = { uri, whenDisposed: () => new Promise<void>(() => {}) };
    f.manager.registerDocument(document);
    expect(f.manager.currentSelection(document)).toBeUndefined();
    await f.options().openFile({ uri: uri.toString(), selected }, new AbortController().signal);
    const other = { materialId: '42345678-1234-4234-9234-123456789abc', expectedRevision: '1' };
    host.execute.mockRejectedValueOnce(new Error('synthetic history failure'));
    await f.options().openFile({ uri: uri.toString(), selected: other }, new AbortController().signal);
    expect(f.manager.currentSelection(document)).toEqual(selected);
    const cancelled = new AbortController();
    host.execute.mockImplementationOnce(async () => { cancelled.abort(); });
    expect(await f.options().openFile({ uri: uri.toString(), selected: other }, cancelled.signal)).toMatchObject({ ok: false, code: 'cancelled' });
    expect(f.manager.currentSelection(document)).toEqual(selected);
    await f.manager.shutdown();
  });

  it('does not let a late old-document close erase a newer explicit open binding', async () => {
    const f = fixture(); await f.manager.start();
    const uri = localUri(originalPath);
    let close!: () => void; const closed = new Promise<void>(resolve => { close = resolve; });
    const document = { uri, whenDisposed: () => closed };
    f.manager.registerDocument(document);
    await f.options().openFile({ uri: uri.toString(), selected }, new AbortController().signal);
    const newerDocument = { uri, whenDisposed: () => new Promise<void>(() => {}) };
    f.manager.registerDocument(newerDocument);
    const newer = { ...selected, expectedRevision: '2' };
    await f.options().openFile({ uri: uri.toString(), selected: newer }, new AbortController().signal);
    close(); await closed; await Promise.resolve();
    expect(f.manager.currentSelection(newerDocument)).toEqual(newer);
    await f.manager.shutdown();
  });
});
