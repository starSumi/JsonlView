import { describe, expect, it } from 'vitest';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import { createProtocolEnvelope } from '../../src/shared/transport';
import { readOperationsConfiguration } from '../../src/extension/operations-configuration';
import type { WebviewRequest } from '../../src/shared/types';

const identity = { documentId: 'operations-document', generation: 'operations-generation', epoch: 4 };
const reply = (requestId: string) => createProtocolEnvelope({ ...identity, requestId, direction: 'host-to-webview', delivery: 'reply',
  type: 'OPERATIONS_CONFIGURATION', payload: { version: 1, snapshot: readOperationsConfiguration(() => undefined) } });

describe('Operations exact client ownership', () => {
  it('requires current document, generation, epoch, request ID and Operations lane before settlement', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, identity);
    const rows = client.send('GET_ROWS', { limit: 20 });
    const read = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
    for (const patch of [{ requestId: rows.id }, { requestId: 'unissued' }, { documentId: 'another-document' },
      { generation: 'another-generation' }, { epoch: 3 }, { epoch: undefined }, { delivery: 'broadcast' }]) {
      expect(client.accept({ ...reply(read.id), ...patch })).toBeUndefined();
      expect(client.hasPending('operations')).toBe(true);
    }
    expect(client.accept(reply(read.id))?.type).toBe('OPERATIONS_CONFIGURATION');
    expect(client.hasPending('operations')).toBe(false);
    expect(client.hasPending('rows')).toBe(true);
    expect(client.accept(reply(read.id))).toBeUndefined();
  });

  it('cancels only the exact owned ID and preserves a newer read and unrelated rows', () => {
    const sent: WebviewRequest[] = [];
    let client!: VsCodeMessageClient;
    client = new VsCodeMessageClient({ postMessage(message) {
      sent.push(message);
      if (message.type === 'CANCEL') expect(client.ownsCancellation(message.payload.targetRequestId)).toBe(true);
    } }, identity);
    const first = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
    const second = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
    client.send('GET_ROWS', { limit: 20 });
    expect(client.cancelRequest(first.id)).toBe(true);
    expect(sent.at(-1)).toMatchObject({ type: 'CANCEL', payload: { targetRequestId: first.id } });
    expect(client.ownsCancellation(first.id)).toBe(false);
    expect(client.accept(reply(first.id))).toBeUndefined();
    expect(client.hasPending('operations')).toBe(true);
    expect(client.hasPending('rows')).toBe(true);
    const before = sent.length;
    expect(client.cancelRequest(first.id)).toBe(false);
    expect(client.cancelRequest('unissued')).toBe(false);
    expect(sent).toHaveLength(before);
    expect(client.accept(reply(second.id))?.type).toBe('OPERATIONS_CONFIGURATION');
  });

  it('rejects prior-reader replies after identity replacement', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, identity);
    const read = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
    client.setSession({ documentId: 'next-document', generation: 'next-generation', epoch: 5 });
    expect(client.accept(reply(read.id))).toBeUndefined();
    expect(client.hasPending('operations')).toBe(false);
  });
});
