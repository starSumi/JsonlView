import { describe, expect, it, vi } from 'vitest';
import { DocumentController, type JsonlSessionPort, type MessageChannel } from '../../src/extension/document-controller';
import { WaterfallPreferenceOwner } from '../../src/extension/waterfall-preference';
import type { DocumentSummary, HostExtensionMessage } from '../../src/shared/types';
import { validateWebviewRequest } from '../../src/shared/contracts/webview-request';
import { isExtensionMessage } from '../../src/shared/contracts/extension-message';

function fixture() {
  let summary: DocumentSummary = { snapshot: { documentId: 'document', generation: 'g1', epoch: 1,
    uri: 'file:///synthetic.jsonl', scheme: 'file', sizeBytes: '0', mtimeMs: 0, prefixFingerprint: '', observedAt: '' },
    profileId: 'generic', profileVersion: '1', profileSuggestions: [], indexedBytes: '0', indexedRecords: '0',
    indexingComplete: true, validRecords: '0', problemRecords: '0' };
  const reads = vi.fn();
  const session = { getSummary: () => summary, getRows: reads, getDetail: reads } as unknown as JsonlSessionPort;
  const messages: HostExtensionMessage[] = [];
  const channel: MessageChannel = { postMessage: async value => { messages.push(value); return true; } };
  const request = (id: string, expanded = true) => ({ protocolVersion: 1, direction: 'webview-to-host', delivery: 'request',
    type: 'SET_WATERFALL_PREFERENCE', documentId: 'document', generation: 'g1', epoch: 1, requestId: id,
    payload: { version: 1, expanded } });
  return { session, channel, messages, request, reads,
    retire: () => { summary = { ...summary, snapshot: { ...summary.snapshot, generation: 'g2', epoch: 2 } }; } };
}

describe('DocumentController waterfall preference admission', () => {
  it('validates the closed new request/reply/broadcast contract', () => {
    const { request } = fixture();
    expect(validateWebviewRequest(request('a')).ok).toBe(true);
    expect(validateWebviewRequest({ ...request('a'), payload: { version: 2, expanded: true } }).ok).toBe(false);
    expect(validateWebviewRequest({ ...request('a'), delivery: 'reply' }).ok).toBe(false);
    expect(validateWebviewRequest({ ...request('a'), private: 'path' }).ok).toBe(false);
    const message = { ...request('a'), direction: 'host-to-webview', delivery: 'reply', type: 'WATERFALL_PREFERENCE',
      payload: { preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved' } };
    expect(isExtensionMessage(message)).toBe(true);
    const { epoch: _epoch, ...withoutEpoch } = message;
    expect(isExtensionMessage(withoutEpoch)).toBe(true);
    expect(isExtensionMessage({ ...message, requestId: '', delivery: 'broadcast' })).toBe(true);
    expect(isExtensionMessage({ ...message, private: 'path' })).toBe(false);
  });

  it('shares explicit preference broadcasts between two shells with no record reads and rejects replay', async () => {
    const a = fixture(); const b = fixture();
    const update = vi.fn().mockResolvedValue(undefined);
    const owner = new WaterfallPreferenceOwner({ get: () => undefined, update } as never);
    const native = new DocumentController(a.session, a.channel, { waterfallPreference: owner });
    const studio = new DocumentController(b.session, b.channel, { waterfallPreference: owner });
    await native.handleMessage(a.request('one'));
    expect(a.messages.filter(value => value.type === 'WATERFALL_PREFERENCE')).toHaveLength(2);
    expect(b.messages).toHaveLength(1);
    expect(b.messages[0]).toMatchObject({ type: 'WATERFALL_PREFERENCE', delivery: 'broadcast', requestId: '',
      payload: { preference: { expanded: true }, persistence: 'saved' } });
    await native.handleMessage(a.request('one', false));
    expect(update).toHaveBeenCalledTimes(1);
    expect(a.reads).not.toHaveBeenCalled(); expect(b.reads).not.toHaveBeenCalled();
    native.dispose(); studio.dispose();
    await owner.set({ version: 1, expanded: false });
    expect(b.messages).toHaveLength(1);
  });

  it('blocks stale identity/epoch before writing and reports absent storage honestly', async () => {
    const f = fixture(); const set = vi.fn();
    const controller = new DocumentController(f.session, f.channel, { waterfallPreference: { read: vi.fn(), set, subscribe: () => () => {} } });
    await controller.handleMessage({ ...f.request('wrong'), epoch: 0 });
    f.retire(); await controller.handleMessage(f.request('old'));
    expect(set).not.toHaveBeenCalled(); controller.dispose();
    const fresh = fixture(); const missing = new DocumentController(fresh.session, fresh.channel);
    await missing.handleMessage(fresh.request('no-storage'));
    expect(fresh.messages.at(-1)).toMatchObject({ type: 'WATERFALL_PREFERENCE', payload: { persistence: 'failed' } });
    missing.dispose();
  });

  it('retains an admitted global choice but suppresses the stale reader reply after retirement', async () => {
    const f = fixture(); let finish!: () => void;
    const update = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const owner = new WaterfallPreferenceOwner({ get: () => undefined, update } as never);
    const controller = new DocumentController(f.session, f.channel, { waterfallPreference: owner });
    const pending = controller.handleMessage(f.request('admitted'));
    await Promise.resolve(); f.retire(); controller.dispose(); finish(); await pending;
    expect(owner.read()).toMatchObject({ preference: { expanded: true }, persistence: 'saved' });
    expect(f.messages).toEqual([]); expect(f.reads).not.toHaveBeenCalled();
  });
});
