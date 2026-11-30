import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionsWorkbenchProvider } from '../../../src/extension/views/sessions-workbench-provider';
import { StudioReaderAttachments } from '../../../src/extension/views/studio-reader-attachments';
import { createSessionsWorkbenchRequestMessage } from '../../../src/shared/contracts/sessions-workbench';
import type { ValidatedSessionOpenTarget } from '../../../src/experimental/session-navigator/session-navigator-service';
import type { StudioSessionsRequest } from '../../../src/shared/contracts/studio-sessions';

const host = vi.hoisted(() => ({ createPanel: vi.fn() }));
vi.mock('vscode', () => ({ ViewColumn: { One: 1 },
  Uri: { joinPath: (base: { path: string }, ...parts: string[]) => ({ path: [base.path, ...parts].join('/') }) },
  window: { createWebviewPanel: (...args: unknown[]) => host.createPanel(...args) },
}));
const providers: SessionsWorkbenchProvider[] = [];
afterEach(() => { for (const provider of providers.splice(0)) provider.dispose(); vi.restoreAllMocks(); });
const hint = { reason: 'catalog-hint' } as const;
const page = { reason: 'catalog-page' } as const;
const refresh = { reason: 'catalog-refresh' } as const;
const authorityPairs = [[undefined, hint], [hint, undefined], [undefined, page], [page, undefined], [undefined, refresh], [refresh, undefined]] as const;
function deferred() {
  let resolve!: (value: boolean) => void; let reject!: (reason: Error) => void;
  const promise = new Promise<boolean>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
function fixture() {
  let listener!: (value?: unknown) => void;
  let receive!: (value: unknown) => void;
  let changeState!: (value: { webviewPanel: { active: boolean; visible: boolean } }) => void;
  let closed!: () => void;
  const sent: Array<Record<string, unknown>> = [];
  const changedPost = vi.fn<() => Promise<boolean>>(async () => true);
  const webview = { html: '', options: {}, cspSource: 'synthetic-resource:', asWebviewUri: (value: unknown) => value,
    onDidReceiveMessage: (callback: typeof receive) => { receive = callback; return { dispose() {} }; },
    postMessage: async (message: Record<string, unknown>) => { sent.push(message); return message.type === 'SESSIONS_WORKBENCH_CHANGED' ? changedPost() : true; } };
  const panel = { active: true, visible: true, webview, reveal() {},
    onDidChangeViewState: (callback: typeof changeState) => { changeState = callback; return { dispose() {} }; },
    onDidDispose: (callback: typeof closed) => { closed = callback; return { dispose() {} }; }, dispose: () => closed?.() };
  host.createPanel.mockReturnValue(panel);
  const target: ValidatedSessionOpenTarget = { uri: { fsPath: '/synthetic/a.jsonl', toString: () => 'file:///synthetic/a.jsonl' } as never,
    intent: { sourceId: 'source', catalogGeneration: 'catalog-1', nativeId: 'a', anchorOrdinal: '0' }, signal: new AbortController().signal,
    isAuthorized: () => true, isCurrentAndAuthorized: () => true, transferSelection: () => undefined };
  const navigator = { onDidChange: (callback: typeof listener) => { listener = callback; return { dispose() {} }; },
    attachEmbeddedPanel() {}, setEmbeddedPanelState() {}, detachEmbeddedPanel() {},
    handleEmbeddedSessions: vi.fn(async (_view: string, request: StudioSessionsRequest, _signal: AbortSignal, _current: () => boolean,
      open?: (target: ValidatedSessionOpenTarget) => ReturnType<StudioReaderAttachments['open']>) => {
      const result = request.type === 'open' ? await open?.(target) : undefined;
      return { version: 1, revision: request.revision, type: 'done', outcome: request.type === 'open' ? result?.outcome ?? 'failed' : 'accepted' };
    }) };
  const provider = new SessionsWorkbenchProvider({ extensionUri: { path: '/synthetic-extension', with: ({ path }: { path: string }) => ({ path }) } } as never,
    navigator as never, { openDocument: vi.fn(), pageSize: () => 100 });
  providers.push(provider); expect(provider.open()).toBe('opened');
  const generation = () => /data-generation="([a-f0-9]{32})"/u.exec(webview.html)![1]!;
  const changes = () => sent.filter(message => message.type === 'SESSIONS_WORKBENCH_CHANGED');
  const state = (visible: boolean) => { panel.active = visible; panel.visible = visible; changeState({ webviewPanel: panel }); };
  return { provider, changedPost, sent, changes, change: (value?: unknown) => listener(value), state, panel, generation,
    deliverySettled: () => (provider as unknown as { changeFlight: Promise<void> | undefined }).changeFlight,
    open: () => receive(createSessionsWorkbenchRequestMessage(generation(), 'open', {
      version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'open',
      selected: { sourceId: 'source', generation: 'catalog-1', nativeId: 'a' } })),
    close: () => closed(), reopen: () => provider.open() };
}
describe('standalone Sessions change delivery ordering', () => {
  it.each(authorityPairs)('keeps authority strongest in hidden state: %j', async (first, second) => {
    const f = fixture(); f.state(false); f.change(first); f.change(second);
    expect(f.changes()).toHaveLength(0);
    f.state(true);
    await vi.waitFor(() => expect(f.changes()).toHaveLength(1));
    expect(f.changes()[0]).not.toHaveProperty('reason');
  });
  it.each(authorityPairs)('does not downgrade authority after a newer event and failed post: %j', async (first, second) => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    f.change(first); f.change(second);
    expect(f.changes()).toHaveLength(1);
    const settled = f.deliverySettled(); gate.resolve(false); await settled;
    f.change(hint);
    await vi.waitFor(() => expect(f.changes().length).toBeGreaterThan(1));
    expect(f.changes().at(-1)).not.toHaveProperty('reason');
  });
  it.each([[page, hint], [hint, page]] as const)('retains page above hint in hidden and failed delivery: %j', async (first, second) => {
    const f = fixture(); f.state(false); f.change(first); f.change(second); f.state(true);
    await vi.waitFor(() => expect(f.changes()).toHaveLength(1));
    expect(f.changes()[0]?.reason).toBe('catalog-page');
    const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    f.change(first); f.change(second); const settled = f.deliverySettled(); gate.resolve(false); await settled;
    f.change(hint);
    await vi.waitFor(() => expect(f.changes()).toHaveLength(3));
    expect(f.changes().at(-1)?.reason).toBe('catalog-page');
  });
  it.each([page, refresh])('C37 forwards metadata %j and reobserves the physical reader without an admission barrier', async change => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const invalidated = vi.spyOn(StudioReaderAttachments.prototype, 'invalidateAuthority');
    const validate = vi.spyOn(StudioReaderAttachments.prototype, 'validateSource');
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockResolvedValue(undefined);
    f.change(change); f.open();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(invalidated).not.toHaveBeenCalled(); expect(validate).toHaveBeenCalledOnce(); expect(f.changes()[0]?.reason).toBe(change.reason);
    gate.resolve(true);
  });
  it('retains authority after a rejected post races a newer hint', async () => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    f.change(); f.change(hint); const settled = f.deliverySettled();
    gate.reject(new Error('synthetic post rejection')); await settled;
    f.change(hint);
    await vi.waitFor(() => expect(f.changes().length).toBeGreaterThan(1));
    expect(f.changes().at(-1)).not.toHaveProperty('reason');
  });
  it.each([false, true])('ignores an old-panel delivery result after replacement: %s', async accepted => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    f.change(); const oldGeneration = f.generation(); f.close(); expect(f.reopen()).toBe('opened');
    expect(f.generation()).not.toBe(oldGeneration);
    f.change(hint); gate.resolve(accepted);
    await vi.waitFor(() => expect(f.changes().some(message => message.generation === f.generation())).toBe(true));
    expect(f.changes().filter(message => message.generation === f.generation()).every(message => message.reason === 'catalog-hint')).toBe(true);
  });
  it('does not create a reader admission barrier for a pending hint', async () => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockResolvedValue(undefined);
    f.change(hint); f.open();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    gate.resolve(true);
  });
  it('releases reader admission after authority while the following hint post remains unsettled', async () => {
    const f = fixture(); const authorityGate = deferred(); const hintGate = deferred();
    f.changedPost.mockReturnValueOnce(authorityGate.promise).mockReturnValueOnce(hintGate.promise);
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockResolvedValue(undefined);
    f.change(); f.change(hint); f.open();
    authorityGate.resolve(true);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(f.changes()).toHaveLength(2); expect(f.changes().at(-1)?.reason).toBe('catalog-hint');
    hintGate.resolve(true);
  });
  it.each([false, true, 'reject'] as const)('does not admit a newer reader before authority queue admission resolves %s', async accepted => {
    const f = fixture(); const gate = deferred(); f.changedPost.mockReturnValueOnce(gate.promise);
    const open = vi.spyOn(StudioReaderAttachments.prototype, 'open').mockResolvedValue(undefined);
    f.change(); f.open(); await Promise.resolve();
    expect(open).not.toHaveBeenCalled();
    if (accepted === 'reject') gate.reject(new Error('authority delivery rejection'));
    else gate.resolve(accepted);
    await vi.waitFor(() => expect(f.sent.some(message => message.type === 'SESSIONS_WORKBENCH_REPLY')).toBe(true));
    expect(open).toHaveBeenCalledTimes(accepted === true ? 1 : 0);
    if (accepted === true) {
      const authorityIndex = f.sent.findIndex(message => message.type === 'SESSIONS_WORKBENCH_CHANGED');
      const replyIndex = f.sent.findIndex(message => message.type === 'SESSIONS_WORKBENCH_REPLY');
      expect(authorityIndex).toBeLessThan(replyIndex);
    }
  });
});
