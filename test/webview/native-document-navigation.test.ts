import { describe, expect, it } from 'vitest';
import { isNativeDocumentActivation } from '../../src/shared/contracts/native-document-navigation';
import { isExtensionMessage } from '../../src/shared/contracts/extension-message';
import { PROTOCOL_VERSION } from '../../src/shared/types';
import { nativeDocumentActivationSeed, newerNativeDocumentActivation } from '../../src/webview/features/app-shell/native-document-navigation';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';

const activation = { version: 1, viewId: 'ad640cbd-7fd7-4d68-83d7-c434572eb771', revision: 2 } as const;

describe('native document activation contract', () => {
  it('parses a bounded optional HTML seed and rejects unsupported or expanded payloads', () => {
    expect(nativeDocumentActivationSeed()).toBeUndefined();
    expect(nativeDocumentActivationSeed({})).toBeUndefined();
    expect(nativeDocumentActivationSeed({ nativeDocumentActivation: JSON.stringify(activation) })).toEqual(activation);
    for (const value of [null, [], {}, { ...activation, version: 2 }, { ...activation, revision: 0 },
      { ...activation, revision: 1.5 }, { ...activation, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...activation, viewId: 'path-or-session' }, { ...activation, uri: 'file:///private.jsonl' }]) {
      expect(isNativeDocumentActivation(value)).toBe(false);
      expect(nativeDocumentActivationSeed({ nativeDocumentActivation: JSON.stringify(value) })).toBeUndefined();
    }
    expect(nativeDocumentActivationSeed({ nativeDocumentActivation: '{' })).toBeUndefined();
    expect(nativeDocumentActivationSeed({ nativeDocumentActivation: ' '.repeat(257) })).toBeUndefined();
  });

  it('compares each view monotonic revision while recognizing a newly resolved view', () => {
    expect(newerNativeDocumentActivation(activation, undefined)).toBe(true);
    expect(newerNativeDocumentActivation(activation, { ...activation, revision: 1 })).toBe(true);
    expect(newerNativeDocumentActivation(activation, activation)).toBe(false);
    expect(newerNativeDocumentActivation(activation, { ...activation, revision: 3 })).toBe(false);
    expect(newerNativeDocumentActivation(activation, { ...activation, viewId: 'bd640cbd-7fd7-4d68-83d7-c434572eb772', revision: 9 })).toBe(true);
  });

  it('accepts only a strict Host broadcast with exact document, generation and epoch and does not own requests', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    client.send('GET_ROWS', { limit: 20 });
    const message = { protocolVersion: PROTOCOL_VERSION, direction: 'host-to-webview', delivery: 'broadcast',
      type: 'OPEN_NATIVE_DOCUMENT', documentId: 'doc', generation: 'g2', epoch: 3, requestId: '', payload: activation };
    for (const invalid of [{ ...message, epoch: 2 }, { ...message, epoch: undefined }, { ...message, generation: 'old' },
      { ...message, documentId: 'other' }, { ...message, direction: undefined }, { ...message, direction: 'webview-to-host' },
      { ...message, delivery: 'reply' }, { ...message, requestId: 'fake' }, { ...message, path: 'private' },
      { ...message, payload: { ...activation, sourceId: 'source' } }]) {
      expect(client.accept(invalid)).toBeUndefined();
    }
    expect(isExtensionMessage(message)).toBe(true);
    expect(client.accept(message)).toEqual(message);
    expect(client.accept(message)).toEqual(message); // presentation owner deduplicates; no protocol request is retired
    expect(client.hasPending('rows')).toBe(true);
  });

  it('retains the existing protocol compatibility when both sides have no epoch', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2' });
    const message = { protocolVersion: PROTOCOL_VERSION, direction: 'host-to-webview', delivery: 'broadcast',
      type: 'OPEN_NATIVE_DOCUMENT', documentId: 'doc', generation: 'g2', requestId: '', payload: activation };
    expect(client.accept(message)).toEqual(message);
    expect(client.accept({ ...message, epoch: 1 })).toBeUndefined();
  });
});
