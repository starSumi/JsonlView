import { describe, expect, it } from 'vitest';
import {
  isStudioReaderEnvelope, sameStudioReaderAddress, STUDIO_READER_VERSION,
  type StudioReaderAttached,
} from '../../src/shared/contracts/studio-reader';
import { UNKNOWN_RUNTIME_IDENTITY } from '../../src/shared/execution-identity';
import { createStartupStageReceipt } from '../../src/webview/startup-handshake';

const address = { generation: 'a'.repeat(32), attachmentId: '00000000-0000-4000-8000-000000000001', navigationRevision: 1 };
const attached: StudioReaderAttached = {
  ...address, type: 'STUDIO_READER_ATTACHED', protocolVersion: STUDIO_READER_VERSION,
  source: { uri: 'file:///synthetic/session.jsonl', documentId: 'document-A', generation: 'file-generation', epoch: 4, pageSize: 100 },
};
const ready = { protocolVersion: 1, direction: 'webview-to-host', delivery: 'request', type: 'READY',
  documentId: attached.source.documentId, generation: attached.source.generation, epoch: 4, requestId: 'ready-1', payload: {} } as const;
const error = { protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast', type: 'ERROR',
  documentId: attached.source.documentId, generation: attached.source.generation, epoch: 4, requestId: '',
  payload: { code: 'SYNTHETIC', message: 'Synthetic source is unavailable.', recoverable: true } } as const;
const request = { ...address, type: 'STUDIO_READER_REQUEST', protocolVersion: STUDIO_READER_VERSION, payload: ready };
const message = { ...address, type: 'STUDIO_READER_MESSAGE', protocolVersion: STUDIO_READER_VERSION, payload: error };

describe('Studio reader envelope boundary', () => {
  it('admits only bounded physical SHOWN confirmations with catalog selection and inner source identity', () => {
    const shown = { ...address, type: 'STUDIO_READER_SHOWN', protocolVersion: 1,
      selected: { sourceId: 'catalog', generation: 'catalog-generation', nativeId: 'session' },
      source: { documentId: attached.source.documentId, generation: attached.source.generation, epoch: 4 } };
    expect(isStudioReaderEnvelope(shown)).toBe(true);
    for (const patch of [
      { selected: { ...shown.selected, nativeId: '' } },
      { selected: { ...shown.selected, generation: 'x'.repeat(257) } },
      { selected: { ...shown.selected, uri: 'file:///not-a-capability' } },
      { source: { ...shown.source, documentId: '' } },
      { source: { ...shown.source, epoch: -1 } },
      { source: { ...shown.source, uri: attached.source.uri } },
      { payload: { type: 'REVEAL_ACK', outcome: 'shown' } },
      { protocolVersion: 2 },
    ]) expect(isStudioReaderEnvelope({ ...shown, ...patch })).toBe(false);
  });

  it('admits the bounded attachment, retirement and directional message variants', () => {
    const retired = { ...address, type: 'STUDIO_READER_RETIRED', protocolVersion: STUDIO_READER_VERSION };
    for (const value of [attached, retired, request, message]) expect(isStudioReaderEnvelope(value)).toBe(true);
    expect(isStudioReaderEnvelope({ ...retired, reason: 'superseded' })).toBe(true);
    expect(isStudioReaderEnvelope({ ...retired, reason: 'unavailable' })).toBe(true);
    expect(isStudioReaderEnvelope({ ...retired, reason: 'unknown' })).toBe(false);
    expect(isStudioReaderEnvelope({ ...retired, reason: 'superseded', grant: true })).toBe(false);
    expect(isStudioReaderEnvelope({ ...attached, source: { ...attached.source, epoch: undefined } })).toBe(true);
  });

  it('wraps a real bounded startup receipt without accepting an arbitrary startup object', () => {
    const receipt = createStartupStageReceipt('page-committed', {
      documentId: attached.source.documentId, generation: attached.source.generation,
      ...(attached.source.epoch === undefined ? {} : { epoch: attached.source.epoch }), startupId: address.attachmentId,
    }, 1, UNKNOWN_RUNTIME_IDENTITY);
    expect(receipt).toBeDefined();
    expect(isStudioReaderEnvelope({ ...request, payload: receipt })).toBe(true);
    expect(isStudioReaderEnvelope({ ...request, payload: { type: 'JSONLVIEW_STARTUP_STAGE' } })).toBe(false);
  });

  it.each([
    ['surface generation', { generation: 'other' }],
    ['attachment token', { attachmentId: 'other' }],
    ['revision zero', { navigationRevision: 0 }],
    ['revision fraction', { navigationRevision: 1.5 }],
    ['revision overflow', { navigationRevision: Number.MAX_SAFE_INTEGER + 1 }],
    ['protocol version', { protocolVersion: 2 }],
    ['unknown discriminator', { type: 'STUDIO_READER_OTHER' }],
    ['extra top-level source path', { path: 'file:///synthetic/other.jsonl' }],
  ])('rejects malformed or ambiguous attachment envelopes: %s', (_label, patch) => {
    expect(isStudioReaderEnvelope({ ...attached, ...patch })).toBe(false);
  });

  it.each([
    ['non-file locator', { uri: 'https://example.invalid/session.jsonl' }],
    ['unbounded locator', { uri: 'file:' + 'x'.repeat(16_384) }],
    ['missing document identity', { documentId: '' }],
    ['unbounded document identity', { documentId: 'x'.repeat(257) }],
    ['unbounded file generation', { generation: 'x'.repeat(257) }],
    ['negative epoch', { epoch: -1 }],
    ['unsafe epoch', { epoch: Number.MAX_SAFE_INTEGER + 1 }],
    ['page underflow', { pageSize: 19 }],
    ['page overflow', { pageSize: 501 }],
    ['fractional page', { pageSize: 20.5 }],
    ['unexpected source field', { authorized: true }],
  ])('rejects unbounded or unsupported source metadata: %s', (_label, patch) => {
    expect(isStudioReaderEnvelope({ ...attached, source: { ...attached.source, ...patch } })).toBe(false);
  });

  it('keeps payload admission directional and rejects raw or opaque payloads', () => {
    for (const value of [
      ready, error, null, [], { ...request, payload: error }, { ...message, payload: ready },
      { ...request, payload: { ...ready, direction: 'host-to-webview' } },
      { ...message, payload: { ...error, direction: 'webview-to-host' } },
      { ...request, payload: { type: 'GET_ROWS', path: 'file:///synthetic/untrusted.jsonl' } },
      { ...message, payload: { ...error, payload: { code: 'SYNTHETIC' } } },
      { ...request, extra: true }, { ...message, extra: true },
    ]) expect(isStudioReaderEnvelope(value)).toBe(false);
  });

  it('separates a well-formed peer address from the selected attachment', () => {
    expect(sameStudioReaderAddress(attached, { ...attached })).toBe(true);
    for (const patch of [
      { generation: 'b'.repeat(32) }, { attachmentId: '00000000-0000-4000-8000-000000000002' }, { navigationRevision: 2 },
    ]) {
      const peer = { ...attached, ...patch };
      expect(isStudioReaderEnvelope(peer)).toBe(true);
      expect(sameStudioReaderAddress(attached, peer)).toBe(false);
    }
    // Inner file identity can remain identical across two accepted attachments.
    const freshA = { ...attached, attachmentId: '00000000-0000-4000-8000-000000000003', navigationRevision: 3 };
    expect(freshA.source).toBe(attached.source);
    expect(sameStudioReaderAddress(attached, freshA)).toBe(false);
  });
});
