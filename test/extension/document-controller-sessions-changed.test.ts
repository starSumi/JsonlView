import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentController, type JsonlSessionPort } from '../../src/extension/document-controller';
import { NativeDocumentNavigation } from '../../src/extension/views/native-document-navigation';
import type { DocumentSummary, HostExtensionMessage } from '../../src/shared/types';
import { createProtocolEnvelope } from '../../src/shared/transport';

const controllers: DocumentController[] = [];
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose(); });
const hint = { reason: 'catalog-hint' } as const;
const page = { reason: 'catalog-page' } as const;
const authorityPairs = [[undefined, hint], [hint, undefined], [undefined, page], [page, undefined]] as const;
function deferred() {
  let resolve!: (value: boolean) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<boolean>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
function fixture() {
  let summary = { snapshot: { documentId: 'doc', generation: 'physical-1', epoch: 1 }, indexedRecords: '1', indexingComplete: true } as DocumentSummary;
  const sent: HostExtensionMessage[] = [];
  const changedPost = vi.fn<() => Promise<boolean>>(async () => true);
  const sessions = vi.fn(async () => ({ version: 1 as const, revision: 1, type: 'done' as const, outcome: 'shown' as const }));
  const onReady = vi.fn();
  const navigation = new NativeDocumentNavigation();
  const uri = 'file:///synthetic.jsonl';
  const nativeTab = {};
  const native = navigation.register('native-view', uri, () => true, () => {});
  navigation.observe(nativeTab, uri);
  const sessionHooks = { onSessionsRequest: sessions, onReady, getSessionsOpenActivationRevision: () => native.activation().revision };
  const controller = new DocumentController({ getSummary: () => summary } as JsonlSessionPort, { postMessage: async message => {
    sent.push(message); return message.type === 'SESSIONS_CHANGED' ? changedPost() : true;
  } }, sessionHooks);
  controllers.push(controller);
  const open = (requestId = 'open') => controller.handleMessage(createProtocolEnvelope({ type: 'SESSIONS_REQUEST', direction: 'webview-to-host', delivery: 'request',
    ...summary.snapshot, requestId,
    payload: { version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'open',
      selected: { sourceId: 'synthetic-source', generation: 'catalog-1', nativeId: 'a' } } }));
  const changes = () => sent.filter(message => message.type === 'SESSIONS_CHANGED');
  const ready = () => controller.handleMessage(createProtocolEnvelope({ type: 'READY', direction: 'webview-to-host', delivery: 'request',
    ...summary.snapshot, requestId: 'ready', payload: {} }));
  return { controller, sent, changedPost, sessions, open, ready, onReady, changes,
    reselectNative: () => { navigation.observe({}); navigation.observe(nativeTab, uri); },
    replace: (field: 'documentId' | 'generation' | 'epoch' = 'epoch') => {
      summary = { ...summary, snapshot: { ...summary.snapshot, [field]: field === 'epoch' ? 2 : `${field}-2` } };
    } };
}
describe('native Sessions notification delivery', () => {
  it('retires an open waiting on authority when the native tab is reselected', async () => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const notification = f.controller.publishSessionsChanged();
    const opening = f.open();
    expect(f.sessions).not.toHaveBeenCalled();
    f.reselectNative();
    gate.resolve(true);
    await Promise.all([notification, opening]);
    expect(f.sessions).not.toHaveBeenCalled();
    expect(f.sent).toContainEqual(expect.objectContaining({ type: 'SESSIONS_RESULT', requestId: 'open',
      payload: { version: 1, revision: 1, type: 'done', outcome: 'stale' } }));
    await f.open('fresh-open');
    expect(f.sessions).toHaveBeenCalledOnce();
    expect(f.sent).toContainEqual(expect.objectContaining({ type: 'SESSIONS_RESULT', requestId: 'fresh-open',
      payload: { version: 1, revision: 1, type: 'done', outcome: 'shown' } }));
  });
  it.each(authorityPairs)('keeps authority strongest across failed hidden delivery: %j', async (first, second) => {
    const f = fixture(); f.changedPost.mockResolvedValue(false);
    await f.controller.publishSessionsChanged(first);
    await f.controller.publishSessionsChanged(second);
    f.changedPost.mockResolvedValue(true);
    await f.controller.publishSessionsChanged(hint);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1 });
    await f.controller.publishSessionsChanged(hint);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1, reason: 'catalog-hint' });
  });
  it.each(authorityPairs)('joins an in-flight failed reason without downgrading a newer authority: %j', async (first, second) => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const a = f.controller.publishSessionsChanged(first); const b = f.controller.publishSessionsChanged(second);
    expect(f.changes()).toHaveLength(1);
    gate.resolve(false); await Promise.all([a, b]);
    await f.controller.publishSessionsChanged(hint);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1 });
  });
  it.each([[page, hint], [hint, page]] as const)('retains page above hint on failed delivery: %j', async (first, second) => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const a = f.controller.publishSessionsChanged(first); const b = f.controller.publishSessionsChanged(second);
    gate.resolve(false); await Promise.all([a, b]);
    await f.controller.publishSessionsChanged(hint);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1, reason: 'catalog-page' });
  });
  it('forwards a page without creating an open or READY authority barrier', async () => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const notification = f.controller.publishSessionsChanged(page);
    const opening = f.open(); const ready = f.ready();
    await vi.waitFor(() => { expect(f.sessions).toHaveBeenCalledOnce(); expect(f.onReady).toHaveBeenCalledOnce(); });
    expect(f.changes()[0]?.payload).toEqual({ version: 1, reason: 'catalog-page' });
    gate.resolve(true); await Promise.all([notification, opening, ready]);
  });
  it('retains authority on rejection when a newer hint arrived', async () => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const a = f.controller.publishSessionsChanged(); const b = f.controller.publishSessionsChanged(hint);
    const settled = Promise.allSettled([a, b]); gate.reject(new Error('synthetic delivery rejection')); await settled;
    await f.controller.publishSessionsChanged(hint);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1 });
  });
  it.each(['documentId', 'generation', 'epoch'] as const)('admits a replacement %s while old authority success, false or rejection remains unsettled', async field => {
    for (const accepted of [false, true, 'reject'] as const) {
      const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
      let oldFinished = false;
      const old = f.controller.publishSessionsChanged().then(() => { oldFinished = true; }, () => { oldFinished = true; });
      f.replace(field);
      const hintDelivery = f.controller.publishSessionsChanged(hint);
      const open = f.open();
      await vi.waitFor(() => expect(f.sessions).toHaveBeenCalledOnce());
      await Promise.all([hintDelivery, open]);
      expect(oldFinished).toBe(false);
      expect(f.changes().at(-1)?.payload).toEqual({ version: 1, reason: 'catalog-hint' });
      if (accepted === 'reject') gate.reject(new Error('retired owner'));
      else gate.resolve(accepted);
      await old;
      await f.controller.publishSessionsChanged(hint);
      expect(f.changes().at(-1)?.payload).toEqual({ version: 1, reason: 'catalog-hint' });
    }
  });
  it.each([false, true, 'reject'] as const)('cannot clear or downgrade a replacement owner after old completion %s', async accepted => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const old = Promise.allSettled([f.controller.publishSessionsChanged()]); f.replace();
    const currentGate = deferred(); f.changedPost.mockReturnValueOnce(currentGate.promise);
    const authority = f.controller.publishSessionsChanged();
    const queuedHint = f.controller.publishSessionsChanged(hint);
    if (accepted === 'reject') gate.reject(new Error('retired owner'));
    else gate.resolve(accepted);
    await old;
    const anotherHint = f.controller.publishSessionsChanged(hint);
    expect(f.changes()).toHaveLength(2);
    currentGate.resolve(false); await Promise.all([authority, queuedHint, anotherHint]);
    await f.controller.publishSessionsChanged(hint);
    expect(f.changes().at(-1)).toMatchObject({ epoch: 2, payload: { version: 1 } });
    expect(f.changes().at(-1)?.payload).not.toHaveProperty('reason');
  });
  it('retries pending authority after READY using the current address', async () => {
    const f = fixture(); f.changedPost.mockResolvedValue(false);
    await f.controller.publishSessionsChanged(); f.changedPost.mockResolvedValue(true);
    await f.controller.handleMessage(createProtocolEnvelope({ type: 'READY', direction: 'webview-to-host', delivery: 'request',
      documentId: 'doc', generation: 'physical-1', epoch: 1, requestId: 'ready', payload: {} }));
    expect(f.sent.some(message => message.type === 'OPENED')).toBe(true);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1 });
  });
  it('does not create an open admission barrier for an in-flight hint', async () => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const notification = f.controller.publishSessionsChanged(hint);
    const open = f.open(); await Promise.resolve();
    expect(f.sessions).toHaveBeenCalledOnce();
    gate.resolve(true); await Promise.all([notification, open]);
  });
  it.each([false, true, 'reject'] as const)('does not block READY reveal hooks on hint delivery %s', async accepted => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const notification = Promise.allSettled([f.controller.publishSessionsChanged(hint)]);
    const ready = f.ready();
    await vi.waitFor(() => expect(f.onReady).toHaveBeenCalledOnce());
    expect(f.sent.some(message => message.type === 'OPENED')).toBe(true);
    if (accepted === 'reject') gate.reject(new Error('hint delivery rejection'));
    else gate.resolve(accepted);
    await Promise.all([notification, ready]);
  });
  it.each([false, true, 'reject'] as const)('gates READY reveal hooks on current authority queue admission %s', async accepted => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const notification = Promise.allSettled([f.controller.publishSessionsChanged()]);
    const ready = f.ready();
    await vi.waitFor(() => expect(f.sent.some(message => message.type === 'OPENED')).toBe(true));
    expect(f.onReady).not.toHaveBeenCalled();
    if (accepted === 'reject') gate.reject(new Error('authority delivery rejection'));
    else gate.resolve(accepted);
    await Promise.all([notification, ready]);
    expect(f.onReady).toHaveBeenCalledTimes(accepted === true ? 1 : 0);
  });
  it.each(['open', 'ready'] as const)('releases %s after authority admission while the following hint remains unsettled', async action => {
    const f = fixture(); const authorityGate = deferred(); const hintGate = deferred();
    f.changedPost.mockReturnValueOnce(authorityGate.promise).mockReturnValueOnce(hintGate.promise);
    const authority = f.controller.publishSessionsChanged();
    const hintDelivery = f.controller.publishSessionsChanged(hint);
    const request = action === 'open' ? f.open() : f.ready();
    authorityGate.resolve(true);
    await vi.waitFor(() => expect(action === 'open' ? f.sessions : f.onReady).toHaveBeenCalledOnce());
    expect(f.changes()).toHaveLength(2);
    expect(f.changes().at(-1)?.payload).toEqual({ version: 1, reason: 'catalog-hint' });
    await request;
    hintGate.resolve(true); await Promise.all([authority, hintDelivery]);
  });
  it.each([false, true, 'reject'] as const)('holds a newer open until authority queue admission resolves %s', async accepted => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const notification = Promise.allSettled([f.controller.publishSessionsChanged()]);
    const open = f.open(); await Promise.resolve();
    expect(f.sessions).not.toHaveBeenCalled();
    if (accepted === 'reject') gate.reject(new Error('authority delivery rejection'));
    else gate.resolve(accepted);
    await Promise.all([notification, open]);
    expect(f.sessions).toHaveBeenCalledTimes(accepted === true ? 1 : 0);
  });
});
