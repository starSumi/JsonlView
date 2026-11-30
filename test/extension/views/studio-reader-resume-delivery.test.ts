import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { ValidatedSessionOpenTarget } from '../../../src/experimental/session-navigator/session-navigator-service';
import type { MessageChannel } from '../../../src/extension/document-controller';
import { IntegratedJsonlSession } from '../../../src/extension/integrated-session/integrated-session';
import { StudioReaderAttachments, type StudioReaderDocument } from '../../../src/extension/views/studio-reader-attachments';
import { isStudioReaderEnvelope, sameStudioReaderAddress, STUDIO_READER_VERSION,
  type StudioReaderAddress, type StudioReaderAttached, type StudioReaderRetired } from '../../../src/shared/contracts/studio-reader';
import type { HostExtensionMessage } from '../../../src/shared/contracts/envelope';
import type { ExtensionMessage, WebviewRequest } from '../../../src/shared/types';
import { VsCodeMessageClient } from '../../../src/webview/protocol-client';
import { WebviewRevealController } from '../../../src/webview/features/record-query/reveal-controller';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function uri(path: string): vscode.Uri {
  const fsPath = process.platform === 'win32' ? path.replace(/^[A-Z](?=:)/u, drive => drive.toLowerCase()) : path;
  return { scheme: 'file', fsPath, toString: () => pathToFileURL(fsPath).href } as vscode.Uri;
}
vi.mock('vscode', () => ({ Uri: { file: (path: string) => uri(path) } }));
function envelope(address: StudioReaderAddress, payload: WebviewRequest) {
  return { generation: address.generation, attachmentId: address.attachmentId, navigationRevision: address.navigationRevision,
    type: 'STUDIO_READER_REQUEST', protocolVersion: STUDIO_READER_VERSION, payload };
}
type OwnedDocument = StudioReaderDocument & {
  readonly dispose: ReturnType<typeof vi.fn<() => void>>;
  publish(value: HostExtensionMessage): Promise<boolean[]>;
};
interface Peer {
  readonly client: VsCodeMessageClient;
  readonly accepted: ExtensionMessage[];
  readonly sent: WebviewRequest[];
  readonly reveal: WebviewRevealController;
  receive(value: unknown): void;
  drain(): Promise<boolean[]>;
}

let root: string;
let coordinator: StudioReaderAttachments;
let usable: boolean;
let attempts: unknown[];
let acceptedPosts: unknown[];
let documents: OwnedDocument[];
let closes: Promise<void>[];
let peers: Map<string, Peer>;
let retirementDelivery: (value: StudioReaderRetired) => boolean | Promise<boolean>;
let factory: ReturnType<typeof vi.fn<(resource: vscode.Uri, signal: AbortSignal) => Promise<OwnedDocument>>>;

async function source(name: string): Promise<ValidatedSessionOpenTarget> {
  const path = join(root, name + '.jsonl');
  await writeFile(path, JSON.stringify({ syntheticOwner: name, value: 1 }) + '\n');
  return { uri: uri(await realpath(path)), signal: new AbortController().signal,
    intent: { sourceId: 'catalog-' + name, catalogGeneration: 'catalog-1', nativeId: name, anchorOrdinal: '0' },
    isAuthorized: () => true, isCurrentAndAuthorized: () => true, transferSelection: () => undefined };
}
async function openDocument(resource: vscode.Uri, signal: AbortSignal): Promise<OwnedDocument> {
  const session = await IntegratedJsonlSession.open(resource.fsPath, {
    uri: resource.toString(), autoDetectProfiles: false, backgroundIndexing: false,
  }, signal);
  const channels = new Set<MessageChannel>();
  let closing: Promise<void> | undefined;
  const document: OwnedDocument = {
    session, resetRecovery() {},
    addMessageChannel(channel) { channels.add(channel); return { dispose() { channels.delete(channel); } }; },
    publish: value => Promise.all([...channels].map(channel => channel.postMessage(value))),
    dispose: vi.fn(() => {
      if (closing) return;
      channels.clear(); closing = session.dispose(); closes.push(closing);
    }),
  };
  documents.push(document);
  return document;
}
function connect(attached: StudioReaderAttached): Peer {
  const accepted: ExtensionMessage[] = [];
  const sent: WebviewRequest[] = [];
  const inFlight: Promise<boolean>[] = [];
  const client = new VsCodeMessageClient({ postMessage(value) {
    sent.push(value); inFlight.push(coordinator.handleMessage(envelope(attached, value)));
  } }, { documentId: attached.source.documentId, generation: attached.source.generation,
    ...(attached.source.epoch === undefined ? {} : { epoch: attached.source.epoch }) });
  const reveal = new WebviewRevealController({ getSession: () => client.session, isLocal: () => false,
    load: ordinal => ordinal === '0' ? client.send('GET_ROWS', { limit: 20 }).id : undefined,
    acknowledge: (message, payload) => client.acknowledgeReveal(message, payload), onChange() {} });
  const peer: Peer = {
    client, accepted, sent, reveal, drain: () => Promise.all(inFlight),
    receive(value) {
      const message = client.accept(value);
      if (!message) return;
      accepted.push(message);
      if (message.type === 'REVEAL') reveal.begin(message);
      if (message.type === 'ROWS') reveal.rowsAccepted(message.requestId, message.payload);
    },
  };
  peers.set(attached.attachmentId, peer);
  return peer;
}
async function accept(target: ValidatedSessionOpenTarget) {
  const opening = coordinator.open(target);
  let attached: StudioReaderAttached | undefined;
  await vi.waitFor(() => {
    attached = acceptedPosts.find((value): value is StudioReaderAttached => isStudioReaderEnvelope(value)
      && value.type === 'STUDIO_READER_ATTACHED' && value.source.uri === target.uri.toString());
    expect(attached).toBeDefined();
  });
  const peer = connect(attached!);
  peer.client.send('READY', {});
  await vi.waitFor(() => expect(peer.reveal.target).toBeDefined());
  expect(peer.accepted.find(value => value.type === 'ROWS')?.payload.rows[0]?.ref.ordinal).toBe('0');
  const reveal = peer.reveal.target!;
  // The peer acknowledges only after the real controller delivered its real row page.
  // This is a render signal fixture, not a DOM/physical paint observation.
  peer.reveal.rendered(reveal.requestId, reveal.payload.anchorOrdinal);
  await expect(opening).resolves.toMatchObject({ kind: 'session-reveal', outcome: 'shown' });
  await peer.drain();
  return { attached: attached!, peer, document: documents.at(-1)! };
}
function retirements(address: StudioReaderAddress): StudioReaderRetired[] {
  return attempts.filter((value): value is StudioReaderRetired => isStudioReaderEnvelope(value)
    && value.type === 'STUDIO_READER_RETIRED' && sameStudioReaderAddress(value, address));
}
function progress(document: OwnedDocument): HostExtensionMessage {
  const summary = document.session.getSummary();
  return { protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast', type: 'INDEX_PROGRESS', requestId: '',
    documentId: summary.snapshot.documentId, generation: summary.snapshot.generation,
    ...(summary.snapshot.epoch === undefined ? {} : { epoch: summary.snapshot.epoch }), payload: summary };
}
function hideAndReturn() {
  usable = false; coordinator.suspend(); usable = true;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jsonlview-resume-delivery-'));
  usable = true; attempts = []; acceptedPosts = []; documents = []; closes = []; peers = new Map();
  retirementDelivery = () => true;
  factory = vi.fn(openDocument);
  coordinator = new StudioReaderAttachments({ generation: 'a'.repeat(32), canUse: () => usable, openDocument: factory,
    pageSize: () => 20, postMessage: value => {
      attempts.push(value);
      const delivered = (accepted: boolean) => {
        if (accepted) {
          acceptedPosts.push(value);
          if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_MESSAGE') peers.get(value.attachmentId)?.receive(value.payload);
        }
        return accepted;
      };
      if (isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_RETIRED') {
        // Preserve a synchronous throw as well as promise rejection at the actual transport port.
        return Promise.resolve(retirementDelivery(value)).then(delivered);
      }
      return Promise.resolve(delivered(true));
    } });
});
afterEach(async () => {
  retirementDelivery = () => true;
  coordinator.dispose();
  await Promise.all(closes);
  if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith('jsonlview-resume-delivery-')) {
    throw new Error('Invalid test cleanup root.');
  }
  await rm(root, { recursive: true, force: true });
});

describe('real Studio coordinator retirement delivery barrier', () => {
  it.each(['false', 'rejection', 'synchronous throw'] as const)('keeps accepted B suspended when queued A retirement returns %s, then retries that exact retirement', async failure => {
    const a = await accept(await source('A'));
    retirementDelivery = value => {
      expect(sameStudioReaderAddress(value, a.attached)).toBe(true);
      if (failure === 'false') return false;
      if (failure === 'rejection') return Promise.reject(new Error('Synthetic queue rejection.'));
      throw new Error('Synthetic synchronous queue failure.');
    };
    const b = await accept(await source('B'));
    expect(a.document.dispose).toHaveBeenCalledTimes(1);
    const old = retirements(a.attached)[0]!;
    expect(old.reason).toBe('superseded');
    const readB = vi.spyOn(b.document.session, 'getRows');
    const validateB = vi.spyOn(b.document.session, 'validateObservedSource');
    hideAndReturn();
    await expect(coordinator.resume()).resolves.toBe(false);
    expect(retirements(a.attached)).toHaveLength(2);
    expect(retirements(a.attached)[1]).toBe(old);
    const beforeReplies = b.peer.accepted.length;
    const blockedReady = b.peer.client.send('READY', {});
    const blockedRows = b.peer.client.send('GET_ROWS', { limit: 20 });
    await b.peer.drain();
    await expect(b.document.publish(progress(b.document))).resolves.toEqual([false]);
    expect(b.peer.accepted).toHaveLength(beforeReplies);
    expect(readB).not.toHaveBeenCalled();
    expect(validateB).not.toHaveBeenCalled();
    expect(b.document.dispose).not.toHaveBeenCalled();
    expect(retirements(b.attached)).toEqual([]);

    retirementDelivery = value => { expect(value).toBe(old); return true; };
    await expect(coordinator.resume()).resolves.toBe(true);
    expect(retirements(a.attached)).toHaveLength(3);
    expect(retirements(a.attached)[2]).toBe(old);
    expect(validateB).toHaveBeenCalledTimes(1);
    const freshReady = b.peer.client.send('READY', {});
    await b.peer.drain();
    expect(freshReady.id).not.toBe(blockedReady.id);
    expect(b.peer.accepted.some(value => value.type === 'OPENED' && value.requestId === freshReady.id)).toBe(true);
    const previousRows = b.peer.accepted.filter(value => value.type === 'ROWS').length;
    const freshRows = b.peer.client.send('GET_ROWS', { limit: 20 });
    await b.peer.drain();
    expect(freshRows.id).not.toBe(blockedRows.id);
    const rows = b.peer.accepted.filter(value => value.type === 'ROWS');
    expect(rows).toHaveLength(previousRows + 1);
    expect(rows.at(-1)?.requestId).toBe(freshRows.id);
    expect(rows.at(-1)?.payload.rows[0]?.ref.ordinal).toBe('0');
    await expect(b.document.publish(progress(b.document))).resolves.toEqual([true]);
    expect(b.document.dispose).not.toHaveBeenCalled();
    expect(factory).toHaveBeenCalledTimes(2);
    const attachments = acceptedPosts.filter(value => isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_ATTACHED');
    expect(attachments).toHaveLength(2);
    expect(attachments.at(-1)).toBe(b.attached);
  });

  it.each(['changed source', 'validation throw'] as const)('keeps the barrier closed when %s creates an undelivered unavailable retirement', async failure => {
    const target = await source('B');
    const b = await accept(target);
    if (failure === 'changed source') await writeFile(target.uri.fsPath, '{"replacement":"different physical source bytes"}\n');
    else {
      const validate = b.document.session.validateObservedSource.bind(b.document.session);
      vi.spyOn(b.document.session, 'validateObservedSource').mockImplementationOnce(async signal => {
        expect(await validate(signal)).toBe(true);
        throw new Error('Synthetic failure after real source observation.');
      });
    }
    retirementDelivery = () => failure === 'changed source' ? false : Promise.reject(new Error('Synthetic unavailable retirement rejection.'));
    const readB = vi.spyOn(b.document.session, 'getRows');
    hideAndReturn();
    await expect(coordinator.resume()).resolves.toBe(false);
    const retired = retirements(b.attached)[0]!;
    expect(retired.reason).toBe('unavailable');
    expect(retirements(b.attached)).toHaveLength(1);
    expect(b.document.dispose).toHaveBeenCalledTimes(1);
    const beforeReplies = b.peer.accepted.length;
    b.peer.client.send('GET_ROWS', { limit: 20 });
    await b.peer.drain();
    expect(readB).not.toHaveBeenCalled();
    expect(b.peer.accepted).toHaveLength(beforeReplies);
    await expect(b.document.publish(progress(b.document))).resolves.toEqual([]);
    retirementDelivery = value => { expect(value).toBe(retired); return true; };
    await expect(coordinator.resume()).resolves.toBe(true);
    expect(retirements(b.attached)).toHaveLength(2);
    expect(retirements(b.attached)[1]).toBe(retired);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(b.document.dispose).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('shares an in-flight unavailable retirement with its resume barrier: accepted=%s', async accepted => {
    const target = await source('deferred-retirement');
    const reader = await accept(target);
    await writeFile(target.uri.fsPath, '{"replacement":"changed observed source"}\n');
    const delivery = deferred<boolean>();
    retirementDelivery = () => delivery.promise;
    hideAndReturn();
    const resumed = coordinator.resume();
    try {
      await vi.waitFor(() => expect(reader.document.dispose).toHaveBeenCalledTimes(1));
      const retired = retirements(reader.attached)[0]!;
      expect(retirements(reader.attached)).toHaveLength(1);
      const beforeReplies = reader.peer.accepted.length;
      reader.peer.client.send('GET_ROWS', { limit: 20 });
      await reader.peer.drain();
      expect(reader.peer.accepted).toHaveLength(beforeReplies);
      delivery.resolve(accepted);
      await expect(resumed).resolves.toBe(accepted);
      if (!accepted) {
        retirementDelivery = value => { expect(value).toBe(retired); return true; };
        await expect(coordinator.resume()).resolves.toBe(true);
        expect(retirements(reader.attached)).toEqual([retired, retired]);
      }
      expect(reader.document.dispose).toHaveBeenCalledTimes(1);
    } finally {
      delivery.resolve(false);
      await resumed;
    }
  });

  it('does not let late acceptance of immediate A retirement clear a newer pending B retirement', async () => {
    const a = await accept(await source('A'));
    const lateA = deferred<boolean>();
    retirementDelivery = value => sameStudioReaderAddress(value, a.attached) ? lateA.promise : false;
    const b = await accept(await source('B'));
    const retiredA = retirements(a.attached)[0]!;
    coordinator.invalidateAuthority();
    const retiredB = retirements(b.attached)[0]!;
    expect(retiredB.reason).toBe('unavailable');
    lateA.resolve(true);
    await vi.waitFor(() => expect(acceptedPosts).toContain(retiredA));
    await expect(coordinator.resume()).resolves.toBe(false);
    expect(retirements(b.attached)).toHaveLength(2);
    expect(retirements(b.attached)[1]).toBe(retiredB);
    expect(acceptedPosts).not.toContain(retiredB);
    retirementDelivery = value => { expect(value).toBe(retiredB); return true; };
    await expect(coordinator.resume()).resolves.toBe(true);
    expect(retirements(b.attached)[2]).toBe(retiredB);
    expect(acceptedPosts).toContain(retiredB);
    expect(a.document.dispose).toHaveBeenCalledTimes(1);
    expect(b.document.dispose).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(2);
  });
});
