import { describe, expect, it, vi } from 'vitest';
import {
  isStudioReaderEnvelope, sameStudioReaderAddress, STUDIO_READER_VERSION,
  type StudioReaderAttached, type StudioReaderSource,
} from '../../src/shared/contracts/studio-reader';
import type { DocumentSummary, ExtensionMessage, RecordRef } from '../../src/shared/types';
import { createStudioReaderRuntime } from '../../src/webview/features/studio-reader/runtime';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';

const sourceA: StudioReaderSource = {
  uri: 'file:///synthetic/A.jsonl', documentId: 'document-A', generation: 'file-A-generation', epoch: 4, pageSize: 100,
};

it('stops transport requests and publication while Host attention is paused', () => {
  let active = true;
  const events = new EventTarget();
  const sent = vi.fn();
  const attached: StudioReaderAttached = { type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
    generation: 'a'.repeat(32), attachmentId: '11111111-1111-4111-8111-111111111111', navigationRevision: 1, source: sourceA };
  const runtime = createStudioReaderRuntime(attached, sent, events, { sessionsVisible: true,
    leftPaneControls: 'sessions-workbench-left', onToggleSessions() {} }, () => active);
  const receive = vi.fn();
  runtime.subscribe(receive);
  const client = new VsCodeMessageClient(runtime.api, runtime.session);
  client.send('READY', {});
  expect(sent).toHaveBeenCalledOnce();
  active = false;
  client.send('GET_ROWS', { limit: 20 });
  expect(sent).toHaveBeenCalledOnce();
  const payload = { protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast', type: 'ERROR',
    documentId: sourceA.documentId, generation: sourceA.generation, epoch: sourceA.epoch, requestId: '',
    payload: { code: 'PAUSED', message: 'Paused', recoverable: true } };
  const message = { generation: attached.generation, attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision,
    protocolVersion: 1, type: 'STUDIO_READER_MESSAGE', payload };
  expect(isStudioReaderEnvelope(message)).toBe(true);
  events.dispatchEvent(new MessageEvent('message', { data: message }));
  expect(receive).not.toHaveBeenCalled();
  active = true;
  events.dispatchEvent(new MessageEvent('message', { data: message }));
  expect(receive).toHaveBeenCalledOnce();
  client.send('READY', {});
  expect(sent).toHaveBeenCalledTimes(2);
  runtime.dispose();
});
const sourceB: StudioReaderSource = {
  uri: 'file:///synthetic/B.jsonl', documentId: 'document-B', generation: 'file-B-generation', epoch: 4, pageSize: 100,
};

it('admits Operations configuration and exact client cancellation while blocking data, READY and other tools', () => {
  let mode: 'operations' | 'mcp' = 'operations';
  let active = true;
  const events = new EventTarget(); const sent = vi.fn(); const target = attachment(1);
  const runtime = createStudioReaderRuntime(target, sent, events, navigation, () => active, () => mode);
  const client = new VsCodeMessageClient(runtime.api, runtime.session);
  runtime.registerCancellationOwner?.(id => client.ownsCancellation(id));
  const read = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
  expect(sent).toHaveBeenCalledOnce();
  expect(sent.mock.calls[0]![0]).toMatchObject({ type: 'STUDIO_READER_REQUEST', attachmentId: target.attachmentId,
    payload: { type: 'GET_OPERATIONS_CONFIGURATION', documentId: sourceA.documentId } });
  client.send('READY', {}); client.send('GET_ROWS', { limit: 20 });
  client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'refresh' });
  client.send('DIAGNOSE_ERROR', { code: 'TEST', message: 'Synthetic' });
  client.send('CANCEL', { targetRequestId: read.id });
  expect(sent).toHaveBeenCalledOnce();
  expect(client.cancelRequest(read.id)).toBe(true);
  expect(sent).toHaveBeenCalledTimes(2);
  expect(sent.mock.calls[1]![0]).toMatchObject({ payload: { type: 'CANCEL', payload: { targetRequestId: read.id } } });
  mode = 'mcp'; client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
  active = false; mode = 'operations'; client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
  expect(sent).toHaveBeenCalledTimes(2);
  runtime.dispose();
});

it('admits only the selected reader tool and owned cancellation while retaining current replies', () => {
  let mode: 'reader' | 'mcp' | 'diagnostics' | 'paused' = 'reader';
  let active = true;
  const events = new EventTarget(); const sent = vi.fn(); const target = attachment(1);
  const runtime = createStudioReaderRuntime(target, sent, events, navigation, () => active, () => mode);
  const client = new VsCodeMessageClient(runtime.api, runtime.session); const receive = vi.fn();
  runtime.registerCancellationOwner?.(requestId => client.ownsCancellation(requestId));
  runtime.subscribe(receive);
  const rows = client.send('GET_ROWS', { limit: 20 });
  mode = 'mcp';
  for (const type of ['READY', 'GET_SCHEMA', 'SET_FOLLOW_MODE'] as const) {
    runtime.api.postMessage({ type });
  }
  runtime.api.postMessage({ protocolVersion: 1, direction: 'webview-to-host', delivery: 'request', type: 'GET_ROWS',
    documentId: sourceA.documentId, generation: sourceA.generation, epoch: sourceA.epoch, requestId: 'blocked-rows', payload: { limit: 20 } });
  client.send('DIAGNOSE_ERROR', { code: 'SYNTHETIC', message: 'Synthetic error', action: 'copy' });
  client.send('CANCEL', { targetRequestId: 'unowned-request' });
  expect(sent).toHaveBeenCalledTimes(1);
  expect(client.cancel('rows')).toEqual([rows.id]);
  expect(sent).toHaveBeenCalledTimes(2);
  const request = client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'refresh' });
  expect(sent).toHaveBeenCalledTimes(3);
  dispatch(events, packet(target, hostMessage(sourceA, 'ERROR',
    { code: 'SYNTHETIC', message: 'Synthetic refusal', recoverable: true }, request.id)));
  expect(receive).toHaveBeenCalledOnce();
  mode = 'diagnostics';
  client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'refresh' });
  client.send('DIAGNOSE_ERROR', { code: 'SYNTHETIC', message: 'Synthetic error', action: 'copy' });
  expect(sent).toHaveBeenCalledTimes(4);
  mode = 'paused';
  client.send('DIAGNOSE_ERROR', { code: 'SYNTHETIC', message: 'Synthetic error', action: 'copy' });
  expect(sent).toHaveBeenCalledTimes(4);
  active = false; mode = 'mcp';
  client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'refresh' });
  dispatch(events, packet(target, hostMessage(sourceA, 'ERROR',
    { code: 'SYNTHETIC', message: 'Synthetic refusal', recoverable: true }, request.id)));
  expect(receive).toHaveBeenCalledOnce(); expect(sent).toHaveBeenCalledTimes(4);
  runtime.dispose();
});

it('uses only the real client cancellation owner across wrong replies, completion, late cleanup and disposal', () => {
  let mode: 'reader' | 'mcp' = 'reader'; const events = new EventTarget(); const sent = vi.fn(); const target = attachment(1);
  const runtime = createStudioReaderRuntime(target, sent, events, navigation, () => true, () => mode);
  const client = new VsCodeMessageClient(runtime.api, runtime.session);
  const lateCleanup = runtime.registerCancellationOwner?.(() => false);
  runtime.registerCancellationOwner?.(requestId => client.ownsCancellation(requestId)); lateCleanup?.();
  runtime.subscribe(event => client.accept(event.data));
  const rows = client.send('GET_ROWS', { limit: 20 }); mode = 'mcp';
  dispatch(events, packet(target, hostMessage(sourceA, 'DETAIL', { ref: ref(), rawPreview: '{}', rawComplete: true, problems: [] }, rows.id)));
  dispatch(events, packet(target, hostMessage(sourceB, 'ERROR', { code: 'FOREIGN', message: 'Foreign identity', recoverable: true }, rows.id)));
  dispatch(events, packet(target, hostMessage(sourceA, 'INDEX_PROGRESS', { ...summary(sourceA), indexingComplete: false }, '', 'broadcast')));
  expect(client.hasPending('rows')).toBe(true);
  expect(client.cancel('rows')).toEqual([rows.id]);
  expect(sent.mock.calls.at(-1)![0]).toMatchObject({ payload: { type: 'CANCEL', payload: { targetRequestId: rows.id } } });
  expect(client.ownsCancellation(rows.id)).toBe(false);
  mode = 'reader'; const complete = client.send('GET_ROWS', { limit: 20 });
  const { delivery: _delivery, ...legacy } = hostMessage(sourceA, 'ROWS', page, complete.id);
  dispatch(events, packet(target, legacy)); mode = 'mcp';
  expect(client.cancel('rows')).toEqual([]);
  const before = sent.mock.calls.length;
  client.send('CANCEL', { targetRequestId: complete.id }); expect(sent).toHaveBeenCalledTimes(before);
  runtime.dispose();
  client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'refresh' }); expect(sent).toHaveBeenCalledTimes(before);
});

it('clears the exact cancellation permission when a transport throws', () => {
  let client!: VsCodeMessageClient;
  let rowsId = ''; let schemaId = '';
  const postMessage = vi.fn((message: unknown) => {
    const request = message as { type: string; payload: { targetRequestId?: string } };
    if (request.type === 'CANCEL') {
      expect(client.ownsCancellation(request.payload.targetRequestId!)).toBe(true);
      if (request.payload.targetRequestId === schemaId) {
        expect(client.ownsCancellation(rowsId)).toBe(true);
        return;
      }
      client.cancel('schema');
      expect(client.ownsCancellation(rowsId)).toBe(true);
      expect(client.ownsCancellation(schemaId)).toBe(false);
      throw new Error('Synthetic transport refusal');
    }
  });
  client = new VsCodeMessageClient({ postMessage }, sourceA);
  const request = client.send('GET_ROWS', { limit: 20 });
  rowsId = request.id; schemaId = client.send('GET_SCHEMA', { offset: 0, limit: 20 }).id;
  expect(() => client.cancel('rows')).toThrow('Synthetic transport refusal');
  expect(client.hasPending('rows')).toBe(false);
  expect(client.ownsCancellation(request.id)).toBe(false);
  expect(client.ownsCancellation(schemaId)).toBe(false);
});
const navigation = { sessionsVisible: true, leftPaneControls: 'sessions-workbench-left' as const, onToggleSessions() {} };
const page = { rows: [], columns: [], anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '1' };

function attachment(revision: number, source = sourceA): StudioReaderAttached {
  return { type: 'STUDIO_READER_ATTACHED', protocolVersion: STUDIO_READER_VERSION, generation: 'a'.repeat(32),
    attachmentId: '00000000-0000-4000-8000-' + String(revision).padStart(12, '0'), navigationRevision: revision, source };
}
function packet(target: StudioReaderAttached, payload: unknown) {
  return { type: 'STUDIO_READER_MESSAGE', protocolVersion: STUDIO_READER_VERSION, generation: target.generation,
    attachmentId: target.attachmentId, navigationRevision: target.navigationRevision, payload };
}
function hostMessage<T extends ExtensionMessage['type']>(source: StudioReaderSource, type: T,
  payload: Extract<ExtensionMessage, { type: T }>['payload'], requestId = '', delivery: 'request' | 'reply' | 'broadcast' = 'reply') {
  return { protocolVersion: 1, direction: 'host-to-webview', type, documentId: source.documentId, generation: source.generation,
    epoch: source.epoch, requestId, delivery, payload } as Extract<ExtensionMessage, { type: T }>;
}
function summary(source: StudioReaderSource): DocumentSummary {
  return { snapshot: { documentId: source.documentId, generation: source.generation,
    ...(source.epoch === undefined ? {} : { epoch: source.epoch }),
    uri: source.uri, scheme: 'file', sizeBytes: '3', mtimeMs: 1, prefixFingerprint: 'synthetic', observedAt: '2026-11-18T00:00:00Z' },
  profileId: 'generic', profileVersion: '1', profileSuggestions: [], indexedBytes: '3', indexedRecords: '1',
  indexingComplete: true, validRecords: '1', problemRecords: '0' };
}
function ref(source = sourceA): RecordRef {
  return { generation: source.generation, ordinal: '0', byteStart: '0', byteEndExclusive: '3',
    contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' };
}
function dispatch(events: EventTarget, value: unknown): void {
  events.dispatchEvent(new MessageEvent('message', { data: value }));
}
function mount(target: StudioReaderAttached, events: EventTarget) {
  const sent = vi.fn<(value: unknown) => void>();
  const runtime = createStudioReaderRuntime(target, sent, events, navigation);
  const client = new VsCodeMessageClient(runtime.api, runtime.session);
  const accepted: ExtensionMessage[] = [];
  const receive = vi.fn((event: MessageEvent<unknown>) => {
    const message = client.accept(event.data);
    if (message !== undefined) accepted.push(message);
  });
  const unsubscribe = runtime.subscribe(receive);
  return { runtime, client, sent, accepted, receive, unsubscribe };
}

describe('Studio reader attachment runtime', () => {
  it('stamps the current attachment separately from its file identity and keeps state per instance', () => {
    const events = new EventTarget();
    const target = attachment(1);
    const reader = mount(target, events);
    const pending = reader.client.send('GET_ROWS', { limit: 20 });
    expect(reader.runtime.session).toEqual({ documentId: sourceA.documentId, generation: sourceA.generation, epoch: sourceA.epoch });
    expect(reader.runtime.startupId).toBe(target.attachmentId);
    expect(reader.runtime.pageSize).toBe(sourceA.pageSize);
    expect(reader.runtime.navigation).toBe(navigation);
    const outgoing = reader.sent.mock.calls[0]![0];
    expect(isStudioReaderEnvelope(outgoing)).toBe(true);
    expect(outgoing).toEqual({ type: 'STUDIO_READER_REQUEST', protocolVersion: STUDIO_READER_VERSION,
      generation: target.generation, attachmentId: target.attachmentId, navigationRevision: 1,
      payload: expect.objectContaining({ type: 'GET_ROWS', documentId: sourceA.documentId, generation: sourceA.generation,
        epoch: sourceA.epoch, requestId: pending.id, direction: 'webview-to-host' }) });
    reader.runtime.api.setState({ query: 'A only' });
    const fresh = mount(attachment(3), events);
    expect(reader.runtime.api.getState()).toEqual({ query: 'A only' });
    expect(fresh.runtime.api.getState()).toBeUndefined();
    fresh.runtime.api.setState({ query: 'fresh A' });
    expect(reader.runtime.api.getState()).toEqual({ query: 'A only' });
    reader.runtime.dispose();
    fresh.runtime.dispose();
  });

  it('rejects peer, retired, malformed and native messages before invoking the document subscriber', () => {
    const events = new EventTarget();
    const target = attachment(3);
    const reader = mount(target, events);
    const error = hostMessage(sourceA, 'ERROR', { code: 'SYNTHETIC', message: 'Synthetic observation.', recoverable: true }, '', 'broadcast');
    const valid = packet(target, error);
    for (const value of [
      packet(attachment(1), error), { ...valid, generation: 'b'.repeat(32) }, { ...valid, navigationRevision: 2 },
      { ...valid, protocolVersion: 2 }, { ...valid, extra: true }, { ...valid, payload: { ...error, payload: {} } },
      { type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION, generation: target.generation,
        attachmentId: target.attachmentId, navigationRevision: target.navigationRevision }, target, error,
      { ...valid, type: 'STUDIO_READER_REQUEST' },
    ]) dispatch(events, value);
    expect(reader.receive).not.toHaveBeenCalled();
    dispatch(events, valid);
    expect(reader.receive).toHaveBeenCalledTimes(1);
    expect(reader.accepted).toEqual([error]);
    reader.runtime.dispose();
  });

  it('retains the inner document, generation, epoch and request correlation fences inside a matching wrapper', () => {
    const events = new EventTarget();
    const target = attachment(1);
    const reader = mount(target, events);
    const pending = reader.client.send('GET_ROWS', { limit: 20 });
    const rows = hostMessage(sourceA, 'ROWS', page, pending.id);
    for (const patch of [
      { documentId: sourceB.documentId }, { generation: sourceB.generation }, { epoch: 3 }, { requestId: 'unowned-request' },
    ]) dispatch(events, packet(target, { ...rows, ...patch }));
    expect(reader.receive).toHaveBeenCalledTimes(4);
    expect(reader.accepted).toEqual([]);
    expect(reader.client.hasPending('rows')).toBe(true);
    dispatch(events, packet(target, rows));
    expect(reader.accepted).toEqual([rows]);
    expect(reader.client.hasPending('rows')).toBe(false);
    dispatch(events, packet(target, rows));
    expect(reader.accepted).toEqual([rows]);
    reader.runtime.dispose();
  });

  it('opens A-B-A with identical A file identity while rejecting delayed A replies and reveal acknowledgements', () => {
    const events = new EventTarget();
    const firstAddress = attachment(1);
    const first = mount(firstAddress, events);
    const firstReady = first.client.send('READY', {});
    dispatch(events, packet(firstAddress, hostMessage(sourceA, 'OPENED', summary(sourceA), firstReady.id)));
    const oldRows = first.client.send('GET_ROWS', { limit: 20 });
    const oldRequest = first.sent.mock.calls.at(-1)![0];
    const oldReveal = hostMessage(sourceA, 'REVEAL', { sourceId: 'catalog-source', generation: sourceA.generation,
      nativeId: 'session-A', anchorOrdinal: '0' }, 'old-A-reveal', 'request');
    dispatch(events, packet(firstAddress, oldReveal));
    expect(first.accepted.map(message => message.type)).toEqual(['OPENED', 'REVEAL']);
    first.runtime.dispose();

    const middleAddress = attachment(2, sourceB);
    const middle = mount(middleAddress, events);
    const middleReady = middle.client.send('READY', {});
    dispatch(events, packet(middleAddress, hostMessage(sourceB, 'OPENED', summary(sourceB), middleReady.id)));
    expect(middle.accepted.map(message => message.type)).toEqual(['OPENED']);
    middle.runtime.dispose();

    const freshAddress = attachment(3, { ...sourceA });
    expect(freshAddress.source).toEqual(firstAddress.source);
    const fresh = mount(freshAddress, events);
    expect(fresh.client).not.toBe(first.client);
    const ready = fresh.client.send('READY', {});
    const rows = fresh.client.send('GET_ROWS', { limit: 20 });
    const detail = fresh.client.send('GET_DETAIL', { ref: ref() });
    const openedReply = hostMessage(sourceA, 'OPENED', summary(sourceA), ready.id);
    const rowsReply = hostMessage(sourceA, 'ROWS', page, rows.id);
    const detailReply = hostMessage(sourceA, 'DETAIL', { ref: ref(), rawPreview: '{}', rawComplete: true, problems: [] }, detail.id);
    // Even collisions with fresh pending IDs cannot cross the retired attachment address.
    for (const payload of [openedReply, rowsReply, detailReply, oldReveal]) dispatch(events, packet(firstAddress, payload));
    dispatch(events, packet(middleAddress, openedReply));
    dispatch(events, openedReply);
    dispatch(events, rowsReply);
    expect(fresh.receive).not.toHaveBeenCalled();
    expect(fresh.client.hasPending('ready')).toBe(true);
    expect(fresh.client.hasPending('rows')).toBe(true);
    expect(fresh.client.hasPending('detail')).toBe(true);
    expect(isStudioReaderEnvelope(oldRequest)).toBe(true);
    if (!isStudioReaderEnvelope(oldRequest)) throw new Error('Expected a well-formed old request.');
    expect(sameStudioReaderAddress(oldRequest, freshAddress)).toBe(false);
    const oldSent = first.sent.mock.calls.length;
    first.client.acknowledgeReveal(oldReveal, { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' });
    first.runtime.api.postMessage({ type: 'late old request' });
    expect(first.sent).toHaveBeenCalledTimes(oldSent);
    const freshSent = fresh.sent.mock.calls.length;
    fresh.client.acknowledgeReveal(oldReveal, { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' });
    expect(fresh.sent).toHaveBeenCalledTimes(freshSent);

    dispatch(events, packet(freshAddress, hostMessage(sourceA, 'ROWS', page, oldRows.id)));
    expect(fresh.client.hasPending('rows')).toBe(true);
    dispatch(events, packet(freshAddress, openedReply));
    dispatch(events, packet(freshAddress, rowsReply));
    dispatch(events, packet(freshAddress, detailReply));
    expect(fresh.accepted.map(message => message.type)).toEqual(['OPENED', 'ROWS', 'DETAIL']);
    expect(fresh.client.hasPending('ready')).toBe(false);
    expect(fresh.client.hasPending('rows')).toBe(false);
    expect(fresh.client.hasPending('detail')).toBe(false);

    const reveal = hostMessage(sourceA, 'REVEAL', { ...oldReveal.payload }, 'fresh-A-reveal', 'request');
    dispatch(events, packet(freshAddress, reveal));
    fresh.client.acknowledgeReveal(reveal, { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' });
    const outgoing = fresh.sent.mock.calls.at(-1)![0];
    expect(isStudioReaderEnvelope(outgoing)).toBe(true);
    expect(outgoing).toMatchObject({ type: 'STUDIO_READER_REQUEST', generation: freshAddress.generation,
      attachmentId: freshAddress.attachmentId, navigationRevision: 3, payload: {
        type: 'REVEAL_ACK', requestId: 'fresh-A-reveal', documentId: sourceA.documentId,
        generation: sourceA.generation, epoch: sourceA.epoch, delivery: 'reply',
      } });
    fresh.runtime.dispose();
  });

  it('unsubscribes and disposes only its own listeners and blocks later output and state writes', () => {
    const events = new EventTarget();
    const removed = vi.spyOn(events, 'removeEventListener');
    const target = attachment(1);
    const reader = mount(target, events);
    const detached = vi.fn();
    const close = reader.runtime.subscribe(detached);
    const peerAddress = attachment(2, sourceB);
    const peer = mount(peerAddress, events);
    close();
    expect(removed).toHaveBeenCalledTimes(1);
    const error = hostMessage(sourceA, 'ERROR', { code: 'SYNTHETIC', message: 'Synthetic observation.', recoverable: true }, '', 'broadcast');
    dispatch(events, packet(target, error));
    expect(detached).not.toHaveBeenCalled();
    expect(reader.receive).toHaveBeenCalledTimes(1);
    reader.runtime.api.setState({ query: 'before disposal' });
    reader.runtime.dispose();
    reader.runtime.dispose();
    expect(removed).toHaveBeenCalledTimes(2);
    reader.runtime.api.postMessage({ type: 'late output' });
    reader.runtime.api.setState({ query: 'after disposal' });
    dispatch(events, packet(target, error));
    dispatch(events, packet(peerAddress, hostMessage(sourceB, 'ERROR', error.payload, '', 'broadcast')));
    expect(reader.receive).toHaveBeenCalledTimes(1);
    expect(reader.sent).not.toHaveBeenCalled();
    expect(reader.runtime.api.getState()).toEqual({ query: 'before disposal' });
    expect(peer.receive).toHaveBeenCalledTimes(1);
    peer.runtime.dispose();
    expect(removed).toHaveBeenCalledTimes(3);
  });
});
