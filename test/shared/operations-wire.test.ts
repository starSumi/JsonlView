import { describe, expect, it } from 'vitest';
import { createProtocolEnvelope } from '../../src/shared/transport';
import { validateWebviewRequest } from '../../src/shared/contracts/webview-request';
import { isExtensionMessage } from '../../src/shared/contracts/extension-message';
import { readOperationsConfiguration } from '../../src/extension/operations-configuration';

const identity = { documentId: 'operations-document', generation: 'operations-generation', epoch: 4, requestId: 'configuration-1' };
const request = () => createProtocolEnvelope({ ...identity, direction: 'webview-to-host', delivery: 'request',
  type: 'GET_OPERATIONS_CONFIGURATION', payload: { version: 1 } });
const reply = () => createProtocolEnvelope({ ...identity, direction: 'host-to-webview', delivery: 'reply',
  type: 'OPERATIONS_CONFIGURATION', payload: { version: 1, snapshot: readOperationsConfiguration(() => undefined) } });

describe('Operations configuration wire boundary', () => {
  it('admits only the fixed explicit request payload and request direction', () => {
    expect(validateWebviewRequest(request()).ok).toBe(true);
    for (const patch of [{ payload: { version: 2 } }, { payload: { version: 1, key: 'private.setting' } },
      { direction: 'host-to-webview' }, { delivery: 'broadcast' }, { extra: 'unexpected' }]) {
      expect(validateWebviewRequest({ ...request(), ...patch }).ok).toBe(false);
    }
  });

  it('accepts a safe correlated reply and rejects extra, malformed or broadcast projections', () => {
    const valid = reply();
    expect(isExtensionMessage(valid)).toBe(true);
    for (const patch of [{ direction: 'webview-to-host' }, { delivery: 'broadcast' }, { requestId: '' },
      { extra: 'unexpected' }, { payload: { ...valid.payload, rawConfiguration: 'private-value' } },
      { payload: { ...valid.payload, snapshot: { ...valid.payload.snapshot, rawPath: 'private-path' } } }]) {
      expect(isExtensionMessage({ ...valid, ...patch })).toBe(false);
    }
  });
});
