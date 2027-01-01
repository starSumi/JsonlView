import { mkdir, mkdtemp, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import {
  StudioReaderAttachments, type StudioReaderAttachmentPorts, type StudioReaderDocument,
} from '../../../src/extension/views/studio-reader-attachments';
import { IntegratedJsonlSession } from '../../../src/extension/integrated-session/integrated-session';
import type { MessageChannel } from '../../../src/extension/document-controller';
import type { ValidatedSessionOpenTarget } from '../../../src/experimental/session-navigator/session-navigator-service';
import {
  isStudioReaderEnvelope, sameStudioReaderAddress, STUDIO_READER_VERSION,
  type StudioReaderAddress, type StudioReaderAttached,
} from '../../../src/shared/contracts/studio-reader';
import type { ExtensionMessage, WebviewRequest } from '../../../src/shared/types';
import type { HostExtensionMessage } from '../../../src/shared/contracts/envelope';
import { VsCodeMessageClient } from '../../../src/webview/protocol-client';
import { WebviewRevealController } from '../../../src/webview/features/record-query/reveal-controller';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}
function uri(path: string): vscode.Uri {
  const fsPath = process.platform === 'win32' ? path.replace(/^[A-Z](?=:)/u, drive => drive.toLowerCase()) : path;
  return { fsPath, scheme: 'file', toString: () => pathToFileURL(fsPath).toString() } as vscode.Uri;
}
vi.mock('vscode', () => ({ Uri: { file: (path: string) => uri(path) } }));
type SourceTarget = ValidatedSessionOpenTarget & {
  readonly cancellation: AbortController;
  readonly authority: { source: boolean; request: boolean };
};
type OwnedDocument = StudioReaderDocument & {
  readonly dispose: ReturnType<typeof vi.fn<() => void>>;
  readonly channelDisposed: ReturnType<typeof vi.fn<() => void>>;
  publish(message: HostExtensionMessage): Promise<boolean[]>;
};
interface Peer {
  readonly accepted: ExtensionMessage[];
  readonly sent: WebviewRequest[];
  readonly client: VsCodeMessageClient;
  readonly reveal: WebviewRevealController;
  receive(value: unknown): void;
  ready(): void;
  render(): void;
  drain(): Promise<boolean[]>;
}

let root: string;
let coordinator: StudioReaderAttachments;
let usable: boolean;
let outputs: unknown[];
let documents: OwnedDocument[];
let closes: Promise<void>[];
let peers: Map<string, Peer>;
let post: ReturnType<typeof vi.fn<StudioReaderAttachmentPorts['postMessage']>>;
let factory: ReturnType<typeof vi.fn<StudioReaderAttachmentPorts['openDocument']>>;
let retired: ReturnType<typeof vi.fn<() => void>>;

async function source(name: string): Promise<SourceTarget> {
  const path = join(root, name + '.jsonl');
  await writeFile(path, JSON.stringify({ source: name, value: 1 }) + '\n');
  const cancellation = new AbortController();
  const authority = { source: true, request: true };
  const target = {
    uri: uri(await realpath(path)), intent: { sourceId: 'catalog-' + name, catalogGeneration: 'catalog-1', nativeId: name, anchorOrdinal: '0' },
    signal: cancellation.signal, cancellation, authority,
    isAuthorized: () => authority.source,
    isCurrentAndAuthorized: () => authority.source && authority.request && !cancellation.signal.aborted,
    transferSelection: () => undefined,
  };
  return target;
}
async function openRealDocument(resource: vscode.Uri, signal: AbortSignal): Promise<OwnedDocument> {
  const session = await IntegratedJsonlSession.open(resource.fsPath, {
    uri: resource.toString(), autoDetectProfiles: false, backgroundIndexing: false,
  }, signal);
  const channels = new Set<MessageChannel>();
  const channelDisposed = vi.fn<() => void>();
  let closing: Promise<void> | undefined;
  const document: OwnedDocument = {
    session, channelDisposed,
    addMessageChannel(channel) {
      channels.add(channel);
      return { dispose() { channels.delete(channel); channelDisposed(); } };
    },
    publish: message => Promise.all([...channels].map(channel => channel.postMessage(message))),
    resetRecovery() {},
    dispose: vi.fn(() => {
      if (closing !== undefined) return;
      channels.clear();
      closing = session.dispose();
      closes.push(closing);
    }),
  };
  documents.push(document);
  return document;
}
function createCoordinator(retryVisibleRetirement = false) {
  return new StudioReaderAttachments({
    generation: 'a'.repeat(32), canUse: () => usable, openDocument: factory, postMessage: post, pageSize: () => 100,
    hooks: () => ({ onReaderRetired: retired }), retryVisibleRetirement,
  });
}
function attachedFor(target: SourceTarget, afterRevision = 0): StudioReaderAttached | undefined {
  return outputs.find((value): value is StudioReaderAttached => isStudioReaderEnvelope(value)
    && value.type === 'STUDIO_READER_ATTACHED' && value.navigationRevision > afterRevision && value.source.uri === target.uri.toString());
}
async function waitAttached(target: SourceTarget, afterRevision?: number): Promise<StudioReaderAttached> {
  await vi.waitFor(() => expect(attachedFor(target, afterRevision)).toBeDefined());
  return attachedFor(target, afterRevision)!;
}
function outbound(address: StudioReaderAddress, payload: WebviewRequest) {
  return { generation: address.generation, attachmentId: address.attachmentId, navigationRevision: address.navigationRevision,
    type: 'STUDIO_READER_REQUEST', protocolVersion: STUDIO_READER_VERSION, payload };
}
function connect(attached: StudioReaderAttached): Peer {
  const accepted: ExtensionMessage[] = [];
  const sent: WebviewRequest[] = [];
  const inFlight: Promise<boolean>[] = [];
  const client = new VsCodeMessageClient({ postMessage(message) {
    sent.push(message);
    inFlight.push(coordinator.handleMessage(outbound(attached, message)));
  } }, { documentId: attached.source.documentId, generation: attached.source.generation,
    ...(attached.source.epoch === undefined ? {} : { epoch: attached.source.epoch }) });
  const reveal = new WebviewRevealController({
    getSession: () => client.session, isLocal: () => false,
    load: ordinal => ordinal === '0' ? client.send('GET_ROWS', { limit: 20 }).id : undefined,
    acknowledge: (message, payload) => client.acknowledgeReveal(message, payload),
    onChange() {},
  });
  const peer = {
    accepted, sent, client, reveal,
    receive(value: unknown) {
      const message = client.accept(value);
      if (message === undefined) return;
      accepted.push(message);
      if (message.type === 'REVEAL') reveal.begin(message);
      else if (message.type === 'PROFILE_CHANGED' && message.delivery === 'broadcast') {
        if (reveal.prepareProjection()) reveal.resumeProjection();
      }
      else if (message.type === 'ROWS') reveal.rowsAccepted(message.requestId, message.payload);
      else if (message.type === 'ERROR') reveal.requestFailed(message.requestId, message.payload.code);
    },
    ready: () => client.send('READY', {}),
    render() {
      const target = reveal.target;
      if (target === undefined) throw new Error('Expected a real row-page target before rendering.');
      reveal.rendered(target.requestId, target.payload.anchorOrdinal);
    },
    drain: () => Promise.all(inFlight),
  };
  peers.set(attached.attachmentId, peer);
  return peer;
}
async function readyForRender(target: SourceTarget, afterRevision?: number) {
  const attached = await waitAttached(target, afterRevision);
  const peer = connect(attached);
  peer.ready();
  await vi.waitFor(() => expect(peer.reveal.target).toBeDefined());
  const page = peer.accepted.find(message => message.type === 'ROWS');
  expect(page).toMatchObject({ type: 'ROWS', payload: { rows: [expect.objectContaining({ ref: expect.objectContaining({ ordinal: '0' }) })] } });
  return { attached, peer };
}
async function accept(target: SourceTarget, afterRevision?: number) {
  const result = coordinator.open(target);
  const { attached, peer } = await readyForRender(target, afterRevision);
  peer.render();
  await expect(result).resolves.toMatchObject({ kind: 'session-reveal', outcome: 'shown', anchorOrdinal: '0' });
  await peer.drain();
  return { attached, peer };
}
function publication(document: OwnedDocument): Extract<HostExtensionMessage, { type: 'INDEX_PROGRESS' }> {
  const summary = document.session.getSummary();
  return { protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast', type: 'INDEX_PROGRESS',
    documentId: summary.snapshot.documentId, generation: summary.snapshot.generation,
    ...(summary.snapshot.epoch === undefined ? {} : { epoch: summary.snapshot.epoch }), requestId: '', payload: summary };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jsonlview-studio-attachments-'));
  usable = true;
  outputs = [];
  documents = [];
  closes = [];
  peers = new Map();
  retired = vi.fn();
  factory = vi.fn(openRealDocument);
  post = vi.fn(async value => {
    outputs.push(value);
    if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_MESSAGE') peers.get(value.attachmentId)?.receive(value.payload);
    return true;
  });
  coordinator = createCoordinator();
});
afterEach(async () => {
  coordinator.dispose();
  for (const document of documents) {
    if (document.dispose.mock.calls.length === 0) document.dispose();
  }
  await Promise.all(closes);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('Studio reader attachment owner', () => {
  it('captures an export lease only for the acknowledged and currently authorized attachment', async () => {
    expect(coordinator.captureActionDocument()).toBeUndefined();
    const first = await source('export-first');
    const opening = coordinator.open(first);
    const { peer } = await readyForRender(first);
    expect(coordinator.captureActionDocument()).toBe(false);
    peer.render();
    await opening;
    await peer.drain();

    const captured = coordinator.captureActionDocument();
    if (!captured) throw new Error('Expected the shown reader to own the export.');
    expect(captured.document.uri).toBe(first.uri);
    expect(captured.current()).toBe(true);

    const second = await source('export-second');
    const replacement = coordinator.open(second);
    const next = await readyForRender(second);
    expect(captured.current()).toBe(false);
    expect(coordinator.captureActionDocument()).toBe(false);
    next.peer.render();
    await replacement;
    await next.peer.drain();
    const shown = coordinator.captureActionDocument();
    if (!shown) throw new Error('Expected the replacement reader to own the export.');
    expect(shown.document.uri).toBe(second.uri);
    expect(captured.current()).toBe(false);
    second.authority.source = false;
    expect(shown.current()).toBe(false);
    expect(coordinator.captureActionDocument()).toBe(false);
  });

  it.each(['false', 'throw'] as const)('C37 keeps resumed A when its older catalog validation settles with %s', async failure => {
    const target = await source('same-A-resume'); const { attached } = await accept(target); const document = documents[0]!;
    const observation = deferred<boolean>();
    vi.spyOn(document.session, 'validateObservedSource').mockReturnValueOnce(observation.promise);
    const older = coordinator.validateSource(); await Promise.resolve();
    coordinator.suspend(); usable = false; usable = true;
    expect(await coordinator.resume()).toBe(true);
    if (failure === 'throw') observation.resolve(Promise.reject(new Error('Older observation failed')));
    else observation.resolve(false);
    expect(await older).toBe(false);
    expect(document.dispose).not.toHaveBeenCalled(); expect(documents).toHaveLength(1);
    expect(coordinator.captureConfirmedSession()?.address.attachmentId).toBe(attached.attachmentId);
    expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED')).toBe(false);
  });

  it('C37 joins metadata validation without recreating a reader and fences a late failed observation from newer B', async () => {
    const target = await source('catalog-A'); const accepted = await accept(target);
    target.authority.request = false; target.cancellation.abort();
    const document = documents[0]!; const observation = deferred<boolean>();
    const validate = vi.spyOn(document.session, 'validateObservedSource').mockReturnValueOnce(observation.promise);
    const first = coordinator.validateSource(); const joined = coordinator.validateSource();
    expect(first).toBe(joined); await Promise.resolve(); expect(validate).toHaveBeenCalledOnce();
    expect(documents).toHaveLength(1); expect(document.dispose).not.toHaveBeenCalled();
    expect(coordinator.captureConfirmedSession()?.address).toEqual(accepted.attached && {
      generation: accepted.attached.generation, attachmentId: accepted.attached.attachmentId, navigationRevision: accepted.attached.navigationRevision,
    });
    const next = await source('explicit-B'); await accept(next);
    observation.resolve(false); expect(await first).toBe(false);
    expect(documents).toHaveLength(2); expect(documents[1]!.dispose).not.toHaveBeenCalled();
    expect(coordinator.captureConfirmedSession()?.nativeId).toBe('explicit-B');
  });

  it.each(['physical replacement', 'source revocation'] as const)('C37 retires only an actually invalid reader on %s', async failure => {
    const target = await source('validation'); await accept(target);
    if (failure === 'physical replacement') {
      await rename(target.uri.fsPath, target.uri.fsPath + '.old'); await writeFile(target.uri.fsPath, '{"replacement":true}\n');
    } else target.authority.source = false;
    expect(await coordinator.validateSource()).toBe(false);
    expect(documents[0]!.dispose).toHaveBeenCalledOnce(); expect(coordinator.captureConfirmedSession()).toBeUndefined();
  });

  it('records only the fixed retirement cause through the existing output logger', async () => {
    const lines: string[] = [];
    coordinator.dispose();
    coordinator = new StudioReaderAttachments({ generation: 'b'.repeat(32), canUse: () => usable, openDocument: factory,
      postMessage: post, pageSize: () => 100, output: { appendLine: value => lines.push(value) } });
    const target = await source('synthetic-private-title'); await accept(target);
    coordinator.invalidateAuthority();
    expect(lines).toHaveLength(1); expect(lines[0]).toMatch(/\[studio-reader-retired\] authority$/u);
    expect(lines[0]).not.toContain(root); expect(lines[0]).not.toContain(target.uri.toString()); expect(lines[0]).not.toContain('synthetic-private-title');
  });

  it('captures only a confirmed reader and retains identity without renewing old catalog authority', async () => {
    const target = await source('capture');
    expect(coordinator.captureConfirmedSession()).toBeUndefined();
    const opening = coordinator.open(target);
    const { attached, peer } = await readyForRender(target);
    expect(coordinator.captureConfirmedSession()).toBeUndefined();
    peer.render(); await opening;
    const captured = coordinator.captureConfirmedSession();
    expect(captured).toMatchObject({ address: { attachmentId: attached.attachmentId }, sourceId: target.intent.sourceId,
      catalogGeneration: 'catalog-1', nativeId: 'capture', anchorOrdinal: '0', canonicalUri: target.uri.toString() });
    if (!captured) throw new Error('Expected a confirmed reader.');
    target.authority.source = false;
    expect(captured.ownerCurrent()).toBe(true);
    expect(coordinator.captureConfirmedSession()).toBeUndefined();
    expect(await captured.validateObservedSource(new AbortController().signal)).toBe(true);
    const newer = await source('B'); await accept(newer);
    expect(captured.ownerCurrent()).toBe(false);
    coordinator.retireConfirmed(captured.address);
    expect(documents.at(-1)!.dispose).not.toHaveBeenCalled();
  });

  it.each(['shown', 'source-replaced', 'revoked'] as const)('keeps a nonzero reader through projection handoff and revalidates %s before SHOWN', async outcome => {
    const target = await source('A');
    const opening = coordinator.open(target);
    const { attached, peer } = await readyForRender(target);
    const oldRender = peer.reveal.target!;
    const rowsBefore = peer.accepted.filter(message => message.type === 'ROWS').length;
    expect(rowsBefore).toBeGreaterThan(0);
    const document = documents[0]!;
    const summary = await document.session.setProfile('generic', new AbortController().signal);
    await document.publish({ protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast', type: 'PROFILE_CHANGED',
      documentId: summary.snapshot.documentId, generation: summary.snapshot.generation,
      ...(summary.snapshot.epoch === undefined ? {} : { epoch: summary.snapshot.epoch }), requestId: '',
      payload: { profileId: summary.profileId,
        ...(summary.profileVersion === undefined ? {} : { profileVersion: summary.profileVersion }),
        ...(summary.profileEpoch === undefined ? {} : { profileEpoch: summary.profileEpoch }),
        columns: [...document.session.getProfileColumns()] } });
    await vi.waitFor(() => expect(peer.reveal.target?.requestId).not.toBe(oldRender.requestId));
    await vi.waitFor(() => expect(peer.accepted.filter(message => message.type === 'ROWS').length).toBe(rowsBefore + 1));
    const refreshed = peer.reveal.target!;
    expect(refreshed).toBeDefined();
    peer.reveal.rendered(oldRender.requestId, '0');
    expect(outputs.some(value => isStudioReaderEnvelope(value) && (value.type === 'STUDIO_READER_SHOWN' || value.type === 'STUDIO_READER_RETIRED'))).toBe(false);
    if (outcome === 'source-replaced') {
      await rename(target.uri.fsPath, target.uri.fsPath + '.old');
      await writeFile(target.uri.fsPath, '{"replacement":true}\n');
    } else if (outcome === 'revoked') {
      target.authority.source = false;
      coordinator.invalidateAuthority();
    }
    peer.reveal.rendered(refreshed.requestId, '0');
    if (outcome === 'shown') {
      await expect(opening).resolves.toMatchObject({ outcome: 'shown' });
      expect(outputs.filter(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_SHOWN')).toHaveLength(1);
      expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED')).toBe(false);
      expect(attachedFor(target)).toEqual(attached);
    } else {
      if (outcome === 'revoked') await expect(opening).resolves.toBeUndefined();
      else await expect(opening).resolves.toMatchObject({ outcome: 'stale' });
      expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_SHOWN')).toBe(false);
      expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED' && sameStudioReaderAddress(value, attached))).toBe(true);
    }
    await peer.drain();
  });

  it('reads real A and B and settles only after physical render ACK while the accepted source survives request cleanup', async () => {
    const first = await source('A');
    let settled = false;
    const result = coordinator.open(first).then(value => { settled = true; return value; });
    const a = await readyForRender(first);
    expect(settled).toBe(false);
    expect(a.peer.sent.some(message => message.type === 'REVEAL_ACK')).toBe(false);
    expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_SHOWN')).toBe(false);
    a.peer.render();
    await expect(result).resolves.toMatchObject({ outcome: 'shown', documentId: a.attached.source.documentId });
    await a.peer.drain();
    const { source: attachedSource, type: attachedType, ...address } = a.attached;
    expect(outputs.filter(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_SHOWN')).toEqual([{
      ...address, type: 'STUDIO_READER_SHOWN',
      source: { documentId: attachedSource.documentId, generation: attachedSource.generation, epoch: attachedSource.epoch },
      selected: { sourceId: first.intent.sourceId, generation: first.intent.catalogGeneration, nativeId: first.intent.nativeId },
    }]);
    first.authority.request = false;
    first.cancellation.abort();
    const priorRows = a.peer.accepted.filter(message => message.type === 'ROWS').length;
    a.peer.client.send('GET_ROWS', { limit: 20 });
    await a.peer.drain();
    expect(a.peer.accepted.filter(message => message.type === 'ROWS')).toHaveLength(priorRows + 1);

    const b = await accept(await source('B'));
    expect(b.attached.source.uri).not.toBe(a.attached.source.uri);
    expect(b.attached.source.documentId).not.toBe(a.attached.source.documentId);
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(documents[0]!.channelDisposed).toHaveBeenCalledTimes(1);
    expect(retired).toHaveBeenCalledTimes(1);
    expect(outputs).toContainEqual({ generation: a.attached.generation, attachmentId: a.attached.attachmentId,
      navigationRevision: a.attached.navigationRevision, type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, reason: 'superseded' });
  });

  it('serializes factories to one and disposes the superseded document before accepting the newest source', async () => {
    const a = await source('A');
    const b = await source('B');
    const c = await source('C');
    const hold = deferred<void>();
    let running = 0;
    let maximum = 0;
    factory.mockImplementation(async (resource, signal) => {
      running++;
      maximum = Math.max(maximum, running);
      try {
        const document = await openRealDocument(resource, signal);
        if (resource.fsPath === a.uri.fsPath) await hold.promise;
        return document;
      } finally { running--; }
    });
    const old = coordinator.open(a);
    await vi.waitFor(() => expect(documents).toHaveLength(1));
    const skipped = coordinator.open(b);
    const latest = coordinator.open(c);
    expect(factory).toHaveBeenCalledTimes(1);
    hold.resolve();
    await expect(old).resolves.toBeUndefined();
    await expect(skipped).resolves.toBeUndefined();
    const current = await readyForRender(c);
    current.peer.render();
    await expect(latest).resolves.toMatchObject({ outcome: 'shown' });
    expect(maximum).toBe(1);
    expect(factory.mock.calls.map(([resource]) => resource.fsPath)).toEqual([a.uri.fsPath, c.uri.fsPath]);
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    await current.peer.drain();
  });

  it('ignores a late false B attachment delivery after C has been physically acknowledged', async () => {
    const b = await source('B');
    const c = await source('C');
    const late = deferred<boolean>();
    const original = post.getMockImplementation()!;
    post.mockImplementation(value => {
      if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_ATTACHED' && value.source.uri === b.uri.toString()) {
        outputs.push(value);
        return late.promise;
      }
      return original(value);
    });
    const older = coordinator.open(b);
    await waitAttached(b);
    const current = await accept(c);
    late.resolve(false);
    await expect(older).resolves.toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(documents[1]!.dispose).not.toHaveBeenCalled();
    const rows = current.peer.accepted.filter(message => message.type === 'ROWS').length;
    current.peer.client.send('GET_ROWS', { limit: 20 });
    await current.peer.drain();
    expect(current.peer.accepted.filter(message => message.type === 'ROWS')).toHaveLength(rows + 1);
    expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED'
      && sameStudioReaderAddress(value, current.attached))).toBe(false);
  });

  it('retires an attachment whose reader never becomes ready at the bounded deadline', async () => {
    const a = await source('A');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = coordinator.open(a);
    const attached = await waitAttached(a);
    await vi.advanceTimersByTimeAsync(7000);
    await expect(result).resolves.toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(outputs).toContainEqual({ type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, reason: 'unavailable',
      generation: attached.generation, attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision });
  });

  it('does not report shown when a real row page is loaded without a physical ACK', async () => {
    const a = await source('A');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = coordinator.open(a);
    const { peer } = await readyForRender(a);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toMatchObject({ kind: 'session-reveal', outcome: 'timeout' });
    expect(peer.sent.some(message => message.type === 'REVEAL_ACK')).toBe(false);
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    await peer.drain();
  });

  it('requires the exact attachment address and current reveal identity before acknowledging a render', async () => {
    const a = await source('A');
    let settled = false;
    const result = coordinator.open(a).then(value => { settled = true; return value; });
    const { attached, peer } = await readyForRender(a);
    const reveal = peer.reveal.target!;
    const ack: WebviewRequest = { protocolVersion: 1, direction: 'webview-to-host', delivery: 'reply', type: 'REVEAL_ACK',
      documentId: reveal.documentId, generation: reveal.generation, ...(reveal.epoch === undefined ? {} : { epoch: reveal.epoch }),
      requestId: reveal.requestId, payload: { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' } };
    expect(await coordinator.handleMessage(ack)).toBe(false);
    for (const patch of [
      { generation: 'b'.repeat(32) }, { attachmentId: '00000000-0000-4000-8000-000000000099' }, { navigationRevision: 99 },
    ]) expect(await coordinator.handleMessage(outbound({ ...attached, ...patch }, ack))).toBe(true);
    expect(await coordinator.handleMessage(outbound(attached, { ...ack, requestId: 'unowned-reveal' }))).toBe(true);
    expect(settled).toBe(false);
    peer.render();
    await expect(result).resolves.toMatchObject({ outcome: 'shown' });
    await peer.drain();
  });

  it('stops accepted reads immediately on source revocation and retires the exact source owner', async () => {
    const a = await source('A');
    const { peer } = await accept(a);
    a.authority.source = false;
    const count = outputs.length;
    peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    expect(outputs).toHaveLength(count);
    coordinator.invalidateAuthority();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(documents[0]!.channelDisposed).toHaveBeenCalledTimes(1);
    expect(retired).toHaveBeenCalledTimes(1);
  });

  it('retires an unacknowledged reader when its panel is hidden', async () => {
    const a = await source('A');
    const result = coordinator.open(a);
    await readyForRender(a);
    usable = false;
    coordinator.suspend();
    await expect(result).resolves.toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    await expect(coordinator.open(await source('B'))).resolves.toBeUndefined();
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('retires an accepted reader and cancels a pending reader on native reselection while allowing another open', async () => {
    const target = await source('native-reselection');
    const first = await accept(target);
    coordinator.returnToNativeDocument();
    expect(coordinator.captureConfirmedSession()).toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledOnce();

    const next = await source('pending-reselection');
    const opening = coordinator.open(next);
    const pending = await readyForRender(next);
    coordinator.returnToNativeDocument();
    pending.peer.render();
    await pending.peer.drain();
    await expect(opening).resolves.toBeUndefined();
    expect(documents[1]!.dispose).toHaveBeenCalledOnce();

    const reopened = await accept(target, pending.attached.navigationRevision);
    expect(reopened.attached.navigationRevision).toBeGreaterThan(pending.attached.navigationRevision);
    expect(reopened.attached.attachmentId).not.toBe(first.attached.attachmentId);
  });

  it.each(['native reselection', 'authority change'] as const)('restores native command capture after a failed visible retirement on %s', async cause => {
    coordinator.dispose();
    coordinator = createCoordinator(true);
    const { attached } = await accept(await source('current'));
    const current = coordinator.captureActionDocument();
    if (!current) throw new Error('Expected the shown attachment to own commands.');
    const recorded = post.getMockImplementation()!;
    const attempts: unknown[] = [];
    const firstDelivery = deferred<boolean>();
    post.mockImplementation(value => {
      if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED') {
        attempts.push(value);
        if (attempts.length === 1) return firstDelivery.promise;
      }
      return recorded(value);
    });

    if (cause === 'native reselection') coordinator.returnToNativeDocument();
    else coordinator.invalidateAuthority();
    expect(current.current()).toBe(false);
    expect(coordinator.captureActionDocument()).toBe(false);
    firstDelivery.resolve(false);

    await vi.waitFor(() => expect(coordinator.captureActionDocument()).toBeUndefined());
    expect(attempts).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
      type: 'STUDIO_READER_RETIRED', attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision, reason: 'unavailable',
    })));
    expect(documents[0]!.dispose).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledOnce();
  });

  it('recovers the acknowledged replacement after its predecessor retirement rejects late', async () => {
    coordinator.dispose();
    coordinator = createCoordinator(true);
    const { attached: previous } = await accept(await source('previous'));
    const original = post.getMockImplementation()!;
    const rejected = deferred<boolean>();
    const attempts: unknown[] = [];
    post.mockImplementation(value => {
      if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED' && sameStudioReaderAddress(value, previous)) {
        attempts.push(value);
        if (attempts.length === 1) return rejected.promise;
      }
      return original(value);
    });
    const next = await source('next');
    const { attached, peer } = await accept(next);
    expect(coordinator.captureActionDocument()).toBe(false);
    rejected.resolve(false);

    await vi.waitFor(() => expect(coordinator.captureActionDocument()).toMatchObject({ document: { uri: next.uri } }));
    expect(attempts).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
      attachmentId: previous.attachmentId, navigationRevision: previous.navigationRevision, reason: 'superseded',
    })));
    expect(coordinator.captureConfirmedSession()?.address).toMatchObject({ attachmentId: attached.attachmentId });
    expect(documents[1]!.dispose).not.toHaveBeenCalled();
    const lease = coordinator.captureActionDocument();
    expect(lease && lease.current()).toBe(true);
    const request = peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    expect(peer.accepted).toContainEqual(expect.objectContaining({ type: 'ROWS', requestId: request.id }));
  });

  it('leaves commands fenced if both visible retirement posts fail', async () => {
    coordinator.dispose();
    coordinator = createCoordinator(true);
    await accept(await source('current'));
    post.mockRejectedValue(new Error('Delivery failed'));
    coordinator.returnToNativeDocument();

    const count = post.mock.calls.length;
    await new Promise(resolve => setImmediate(resolve));
    expect(post).toHaveBeenCalledTimes(count + 1);
    expect(coordinator.captureActionDocument()).toBe(false);
  });

  it('defers recovery to READY after the native panel hides before the first retirement rejection', async () => {
    coordinator.dispose();
    coordinator = createCoordinator(true);
    await accept(await source('current'));
    const firstDelivery = deferred<boolean>();
    post.mockReturnValueOnce(firstDelivery.promise);
    coordinator.returnToNativeDocument();

    const count = post.mock.calls.length;
    usable = false;
    coordinator.invalidateAuthority();
    firstDelivery.resolve(false);
    await new Promise(resolve => setImmediate(resolve));
    expect(post).toHaveBeenCalledTimes(count);
    expect(coordinator.captureActionDocument()).toBe(false);

    usable = true;
    expect(await coordinator.resume({ retryNativeRetirement: true })).toBe(true);
    expect(coordinator.captureActionDocument()).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(count + 1);
  });

  it('suspends accepted work while hidden and reuses the same accepted source after visibility returns', async () => {
    const a = await source('A');
    const { peer, attached } = await accept(a);
    usable = false;
    coordinator.suspend();
    const count = outputs.length;
    peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    expect(outputs).toHaveLength(count);
    expect(documents[0]!.dispose).not.toHaveBeenCalled();
    const rowsBeforeResume = peer.accepted.filter(message => message.type === 'ROWS').length;
    usable = true;
    await coordinator.resume();
    const resumed = peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    const resumedRows = peer.accepted.filter(message => message.type === 'ROWS');
    expect(resumedRows).toHaveLength(rowsBeforeResume + 1);
    expect(resumedRows.at(-1)?.requestId).toBe(resumed.id);
    expect(attachedFor(a)).toBe(attached);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('holds READY, row reads and document publications until resumed source validation completes', async () => {
    const a = await source('A');
    const { peer, attached } = await accept(a);
    const document = documents[0]!;
    const realValidation = document.session.validateObservedSource.bind(document.session);
    const entered = deferred<void>();
    const release = deferred<void>();
    const validate = vi.spyOn(document.session, 'validateObservedSource').mockImplementationOnce(async signal => {
      entered.resolve();
      await release.promise;
      return realValidation(signal);
    });
    const read = vi.spyOn(document.session, 'getRows');
    usable = false;
    coordinator.suspend();
    usable = true;
    const resumption = coordinator.resume();
    await entered.promise;
    const before = outputs.length;
    const blockedReady = peer.client.send('READY', {});
    const blockedRows = peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    const progress = publication(document);
    await expect(document.publish(progress)).resolves.toEqual([false]);
    expect(read).not.toHaveBeenCalled();
    expect(outputs).toHaveLength(before);
    expect(peer.accepted.some(message => message.requestId === blockedReady.id || message.requestId === blockedRows.id)).toBe(false);
    expect(validate).toHaveBeenCalledTimes(1);
    release.resolve();
    await resumption;
    const priorRows = peer.accepted.filter(message => message.type === 'ROWS').length;
    const resumed = peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    const rows = peer.accepted.filter(message => message.type === 'ROWS');
    expect(rows).toHaveLength(priorRows + 1);
    expect(rows.at(-1)?.requestId).toBe(resumed.id);
    expect(read).toHaveBeenCalledTimes(1);
    await expect(document.publish(progress)).resolves.toEqual([true]);
    expect(peer.accepted.at(-1)).toEqual(progress);
    expect(attachedFor(a)).toBe(attached);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('publishes unavailable retirement when resumed source validation fails without a catalog change', async () => {
    const target = await source('A');
    const { attached, peer } = await accept(target);
    const document = documents[0]!;
    usable = false;
    coordinator.suspend();
    await rename(target.uri.fsPath, join(root, 'moved.jsonl'));
    usable = true;
    await coordinator.resume();
    expect(outputs).toContainEqual({ generation: attached.generation, attachmentId: attached.attachmentId,
      navigationRevision: attached.navigationRevision, type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, reason: 'unavailable' });
    const count = outputs.length;
    peer.ready();
    peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    expect(outputs).toHaveLength(count);
    expect(document.dispose).toHaveBeenCalledTimes(1);
  });

  it('replays the exact retirement after hidden source revocation without validating or reading the retired source', async () => {
    const a = await source('A');
    const { attached, peer } = await accept(a);
    const document = documents[0]!;
    const validate = vi.spyOn(document.session, 'validateObservedSource');
    const read = vi.spyOn(document.session, 'getRows');
    const originalPost = post.getMockImplementation()!;
    post.mockImplementation(value => {
      if (!usable && isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED') {
        outputs.push(value);
        return Promise.resolve(false);
      }
      return originalPost(value);
    });
    usable = false;
    coordinator.suspend();
    a.authority.source = false;
    coordinator.invalidateAuthority();
    const retirement = { type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, reason: 'unavailable',
      generation: attached.generation, attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision };
    expect(outputs.at(-1)).toEqual(retirement);
    const beforeReplay = outputs.length;
    usable = true;
    await coordinator.resume();
    expect(outputs.slice(beforeReplay)).toEqual([retirement]);
    const afterReplay = outputs.length;
    peer.ready();
    peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    expect(outputs).toHaveLength(afterReplay);
    expect(validate).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(document.dispose).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('retries a fresh retirement delivery rejected during the only resumed handshake', async () => {
    const a = await source('A');
    const { attached } = await accept(a);
    const document = documents[0]!;
    const originalPost = post.getMockImplementation()!;
    const retirement = { type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, reason: 'unavailable',
      generation: attached.generation, attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision };
    const rejected = deferred<void>();
    const attempts: unknown[] = [];
    post.mockImplementation(value => {
      if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED') {
        attempts.push(value);
        if (attempts.length < 3) {
          if (!usable) rejected.resolve();
          return Promise.resolve(false);
        }
      }
      return originalPost(value);
    });
    usable = false;
    coordinator.invalidateAuthority();
    await rejected.promise;
    await new Promise(resolve => setImmediate(resolve));
    expect(coordinator.captureActionDocument()).toBe(false);

    usable = true;
    expect(await coordinator.resume({ retryNativeRetirement: true })).toBe(true);
    expect(attempts).toEqual([retirement, retirement, retirement]);
    expect(coordinator.captureActionDocument()).toBeUndefined();
    expect(document.dispose).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('does not let late A validation (%s) unlock or retire B while B awaits its own resume barrier', async valid => {
    const a = await source('A');
    await accept(a);
    const documentA = documents[0]!;
    const realAValidation = documentA.session.validateObservedSource.bind(documentA.session);
    const enteredA = deferred<void>();
    const releaseA = deferred<boolean>();
    const validateA = vi.spyOn(documentA.session, 'validateObservedSource').mockImplementationOnce(async signal => {
      const observed = await realAValidation(signal);
      enteredA.resolve();
      return (await releaseA.promise) && observed;
    });
    usable = false;
    coordinator.suspend();
    usable = true;
    const resumptionA = coordinator.resume();
    await enteredA.promise;

    const b = await source('B');
    const { attached, peer } = await accept(b);
    expect(validateA.mock.calls[0]?.[0]?.aborted).toBe(true);
    expect(documentA.dispose).toHaveBeenCalledTimes(1);
    const documentB = documents[1]!;
    const realBValidation = documentB.session.validateObservedSource.bind(documentB.session);
    const enteredB = deferred<void>();
    const releaseB = deferred<void>();
    const validateB = vi.spyOn(documentB.session, 'validateObservedSource').mockImplementationOnce(async signal => {
      const observed = await realBValidation(signal);
      enteredB.resolve();
      await releaseB.promise;
      return observed;
    });
    const readB = vi.spyOn(documentB.session, 'getRows');
    usable = false;
    coordinator.suspend();
    usable = true;
    const resumptionB = coordinator.resume();
    await enteredB.promise;
    const progressB = publication(documentB);
    const beforeLateA = outputs.length;
    releaseA.resolve(valid);
    await resumptionA;
    const blocked = peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    await expect(documentB.publish(progressB)).resolves.toEqual([false]);
    expect(readB).not.toHaveBeenCalled();
    expect(outputs).toHaveLength(beforeLateA);
    expect(peer.accepted.some(message => message.requestId === blocked.id)).toBe(false);
    expect(documentB.dispose).not.toHaveBeenCalled();
    expect(validateB).toHaveBeenCalledTimes(1);

    releaseB.resolve();
    await resumptionB;
    const count = peer.accepted.filter(message => message.type === 'ROWS').length;
    const resumed = peer.client.send('GET_ROWS', { limit: 20 });
    await peer.drain();
    const rows = peer.accepted.filter(message => message.type === 'ROWS');
    expect(rows).toHaveLength(count + 1);
    expect(rows.at(-1)?.requestId).toBe(resumed.id);
    await expect(documentB.publish(progressB)).resolves.toEqual([true]);
    expect(outputs.some(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED'
      && sameStudioReaderAddress(value, attached))).toBe(false);
    expect(documentB.dispose).not.toHaveBeenCalled();
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('disposes a late factory result after the owner closes and never admits another open', async () => {
    const a = await source('A');
    const hold = deferred<void>();
    factory.mockImplementationOnce(async (resource, signal) => {
      const document = await openRealDocument(resource, signal);
      await hold.promise;
      return document;
    });
    const result = coordinator.open(a);
    await vi.waitFor(() => expect(documents).toHaveLength(1));
    coordinator.dispose();
    hold.resolve();
    await expect(result).resolves.toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(attachedFor(a)).toBeUndefined();
    await expect(coordinator.open(await source('B'))).resolves.toBeUndefined();
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('rejects a real file replaced while its factory is opening and cleans the old reader', async () => {
    const a = await source('A');
    factory.mockImplementationOnce(async (resource, signal) => {
      const document = await openRealDocument(resource, signal);
      await rename(resource.fsPath, resource.fsPath + '.old');
      await writeFile(resource.fsPath, '{"replacement":true}\n');
      return document;
    });
    await expect(coordinator.open(a)).resolves.toBeUndefined();
    expect(attachedFor(a)).toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects a canonical alias into a different directory before invoking a factory', async () => {
    const a = await source('A');
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'A.jsonl'), '{"synthetic":"outside"}\n');
    const alias = join(root, 'alias');
    await symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(coordinator.open({ ...a, uri: uri(join(alias, 'A.jsonl')) })).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(outputs).toEqual([]);
  });

  it.runIf(process.platform === 'win32')('rejects a changed path-segment spelling even when Windows resolves the same file', async () => {
    const a = await source('MixedCase');
    const variant = uri(a.uri.fsPath.replace('MixedCase.jsonl', 'mixedcase.jsonl'));
    expect((await stat(variant.fsPath)).isFile()).toBe(true);
    await expect(coordinator.open({ ...a, uri: variant })).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(outputs).toEqual([]);
  });

  it.each(['source', 'request'] as const)('rejects %s authority lost while the document factory is opening', async authority => {
    const a = await source('A');
    factory.mockImplementationOnce(async (resource, signal) => {
      const document = await openRealDocument(resource, signal);
      a.authority[authority] = false;
      return document;
    });
    await expect(coordinator.open(a)).resolves.toBeUndefined();
    expect(attachedFor(a)).toBeUndefined();
    expect(documents[0]!.dispose).toHaveBeenCalledTimes(1);
  });

  it('refuses unavailable or unauthorized admission and non-file targets before invoking a factory', async () => {
    const a = await source('A');
    a.authority.source = false;
    await expect(coordinator.open(a)).resolves.toBeUndefined();
    a.authority.source = true;
    a.authority.request = false;
    await expect(coordinator.open(a)).resolves.toBeUndefined();
    a.authority.request = true;
    usable = false;
    await expect(coordinator.open(a)).resolves.toBeUndefined();
    usable = true;
    const directory = join(root, 'directory');
    await mkdir(directory);
    await expect(coordinator.open({ ...a, uri: uri(await realpath(directory)) })).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(outputs).toEqual([]);
  });
});
