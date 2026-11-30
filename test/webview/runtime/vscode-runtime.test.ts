import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVsCodeRuntime } from '../../../src/webview/runtime/vscode-runtime';
import type { RuntimeDiagnosticCode, VsCodeRuntimeApi } from '../../../src/webview/runtime/types';
import type { WebviewOutboundRequest } from '../../../src/shared/types';

const request: WebviewOutboundRequest = {
  type: 'READY', protocolVersion: 1, documentId: 'document-a', generation: 'generation-a', epoch: 7,
  delivery: 'request', requestId: 'request-a', payload: {},
};

function channel(): EventTarget { return new EventTarget(); }
function emit(target: EventTarget, data: unknown): void { target.dispatchEvent(new MessageEvent('message', { data })); }
function api(overrides: Partial<VsCodeRuntimeApi> = {}): VsCodeRuntimeApi {
  return { postMessage: () => undefined, getState: () => ({}), setState: (state) => state, ...overrides };
}

afterEach(() => vi.unstubAllGlobals());

describe('VS Code runtime dispatch', () => {
  it('imports without an API and acquires lazily once when no cached API exists', async () => {
    vi.stubGlobal('acquireVsCodeApi', undefined);
    const acquireApi = vi.fn(() => api());
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, acquireApi });
    expect(acquireApi).not.toHaveBeenCalled();
    expect(runtime.state.getState()).toEqual({});
    expect(await runtime.transport.postMessage(request)).toEqual({ status: 'queued-locally' });
    runtime.state.getState();
    expect(acquireApi).toHaveBeenCalledTimes(1);
    runtime.dispose();
  });

  it('uses cached API without acquiring and passes the exact unchanged envelope', async () => {
    let observed: unknown;
    const acquireApi = vi.fn(() => api());
    const runtime = createVsCodeRuntime({
      eventTarget: channel(), dataset: {}, acquireApi,
      getCachedApi: () => api({ postMessage: (value) => { observed = value; } }),
    });
    expect(await runtime.transport.postMessage(request)).toEqual({ status: 'queued-locally' });
    expect(observed).toBe(request);
    expect(request).toMatchObject({ protocolVersion: 1, requestId: 'request-a', epoch: 7, delivery: 'request' });
    expect(acquireApi).not.toHaveBeenCalled();
    runtime.dispose();
  });

  it.each([
    [(): unknown => false, 'send-rejected'],
    [(): unknown => { throw new Error('private host error'); }, 'send-failed'],
    [(): unknown => Promise.reject(new Error('private rejected error')), 'send-failed'],
    [(): unknown => Promise.resolve(false), 'send-rejected'],
  ] as const)('settles failed dispatch without throwing or fabricating an ACK', async (postMessage, code) => {
    const diagnostics: RuntimeDiagnosticCode[] = [];
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ postMessage }), diagnostic: (value) => diagnostics.push(value) });
    expect(await runtime.transport.postMessage(request)).toEqual({ status: 'rejected', code });
    expect(diagnostics).toContain(code);
    runtime.dispose();
  });

  it('settles a pending native dispatch on disposal and contains its late rejection', async () => {
    let rejectDispatch: ((reason: Error) => void) | undefined;
    const nativeDispatch = new Promise<void>((_resolve, reject) => { rejectDispatch = reject; });
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ postMessage: () => nativeDispatch }) });
    const pending = runtime.transport.postMessage(request);
    runtime.dispose();
    runtime.dispose();
    expect(await pending).toEqual({ status: 'rejected', code: 'disposed' });
    rejectDispatch?.(new Error('late native failure'));
    await Promise.resolve();
    expect(await runtime.transport.postMessage(request)).toEqual({ status: 'rejected', code: 'disposed' });
  });

  it('reports unavailable capability without repeated acquisition or a server fallback', async () => {
    const acquireApi = vi.fn(() => undefined);
    const diagnostics: RuntimeDiagnosticCode[] = [];
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, acquireApi, diagnostic: (code) => diagnostics.push(code) });
    expect(await runtime.transport.postMessage(request)).toEqual({ status: 'rejected', code: 'send-rejected' });
    expect(runtime.state.getState()).toBeUndefined();
    expect(runtime.state.setState({ query: 'query' })).toEqual({ status: 'unavailable' });
    expect(acquireApi).toHaveBeenCalledTimes(1);
    expect(diagnostics).toContain('api-unavailable');
    runtime.dispose();
  });
});

describe('VS Code runtime listeners and state', () => {
  it('isolates channels, deduplicates a listener and suppresses stale callbacks', () => {
    const firstChannel = channel();
    const secondChannel = channel();
    const addFirst = vi.spyOn(firstChannel, 'addEventListener');
    const removeFirst = vi.spyOn(firstChannel, 'removeEventListener');
    const removeSecond = vi.spyOn(secondChannel, 'removeEventListener');
    const first = createVsCodeRuntime({ eventTarget: firstChannel, dataset: {}, api: api() });
    const second = createVsCodeRuntime({ eventTarget: secondChannel, dataset: {}, api: api() });
    const firstValues: unknown[] = [];
    const secondValues: unknown[] = [];
    const receiveFirst = (value: unknown): void => { firstValues.push(value); };
    const unsubscribe = first.transport.onMessage(receiveFirst);
    first.transport.onMessage(receiveFirst);
    expect(addFirst).toHaveBeenCalledTimes(1);
    second.transport.onMessage((value) => secondValues.push(value));
    const malformed = { malformed: true };
    emit(firstChannel, malformed);
    expect(firstValues).toEqual([malformed]);
    expect(firstValues[0]).toBe(malformed);
    expect(secondValues).toEqual([]);
    unsubscribe();
    unsubscribe();
    expect(removeFirst).toHaveBeenCalledTimes(1);
    emit(firstChannel, 'late');
    emit(secondChannel, 'second');
    expect(firstValues).toEqual([malformed]);
    expect(secondValues).toEqual(['second']);
    first.dispose();
    second.dispose();
    expect(removeSecond).toHaveBeenCalledTimes(1);
    second.transport.onMessage(() => { throw new Error('closed listener'); });
    emit(secondChannel, 'after-dispose');
    expect(secondValues).toEqual(['second']);
  });

  it('keeps a new registration owned when an old unsubscribe runs again', () => {
    const target = channel();
    const add = vi.spyOn(target, 'addEventListener');
    const remove = vi.spyOn(target, 'removeEventListener');
    const runtime = createVsCodeRuntime({ eventTarget: target, dataset: {}, api: api() });
    const received: unknown[] = [];
    const listener = (value: unknown): void => { received.push(value); };
    const oldUnsubscribe = runtime.transport.onMessage(listener);
    oldUnsubscribe();
    const newUnsubscribe = runtime.transport.onMessage(listener);
    const newReceive = add.mock.calls[1]?.[1];
    oldUnsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
    emit(target, 'new-registration');
    expect(received).toEqual(['new-registration']);
    runtime.dispose();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenLastCalledWith('message', newReceive);
    newUnsubscribe();
    oldUnsubscribe();
    expect(remove).toHaveBeenCalledTimes(2);
    emit(target, 'after-dispose');
    expect(received).toEqual(['new-registration']);
  });

  it('delegates UI state once, preserves metadata and refuses writes after dispose', () => {
    const restored = { query: 'restored', sortDirection: 'desc' as const, studioLeftPaneWidth: 416 };
    const getState = vi.fn(() => restored);
    const setState = vi.fn((value) => value);
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ getState, setState }) });
    expect(runtime.state.getState()).toBe(restored);
    expect(getState).toHaveBeenCalledTimes(1);
    const update = { query: 'new', studioLeftPaneWidth: 432, filters: [{ columnId: 'actor', source: 'profile' as const, operator: 'eq' as const, value: 'assistant' }] };
    expect(runtime.state.setState(update)).toEqual({ status: 'stored' });
    expect(setState).toHaveBeenCalledExactlyOnceWith(update);
    runtime.dispose();
    expect(runtime.state.getState()).toBeUndefined();
    expect(runtime.state.setState(update)).toEqual({ status: 'unavailable' });
    expect(setState).toHaveBeenCalledTimes(1);
  });

  it('keeps view-local shell state with its own document draft and rejects catalog authority fields', () => {
    const state = { studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388, query: 'this view' } as const;
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ getState: () => state }) });
    expect(runtime.state.getState()).toEqual(state);
    expect(runtime.state.setState(state)).toEqual({ status: 'stored' });
    expect(runtime.state.setState({ ...state, catalog: [], grants: ['source'] } as never)).toEqual({ status: 'invalid' });
  });

  it('round-trips bounded workspace presentation including an intentional empty set', () => {
    const state = { studioWorkspaceTabState: { version: 1, opened: [], pinned: [], active: null } } as const;
    const setState = vi.fn();
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ getState: () => state, setState }) });
    expect(runtime.state.getState()).toEqual(state);
    expect(runtime.state.setState(state)).toEqual({ status: 'stored' });
    expect(setState).toHaveBeenCalledExactlyOnceWith(state);
    expect(runtime.state.setState({ ...state, studioWorkspaceClosed: ['query'] } as never)).toEqual({ status: 'invalid' });
  });

  it.each([undefined, [], new Date(), { query: 'x'.repeat(262145) }, { sourceBytes: 'private' }, { query: 'x', toJSON: () => ({}) }])(
    'does not restore malformed, private or oversized state', (value) => {
      const diagnostics: RuntimeDiagnosticCode[] = [];
      const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ getState: () => value }), diagnostic: (code) => diagnostics.push(code) });
      expect(runtime.state.getState()).toBeUndefined();
      expect(diagnostics.length).toBeGreaterThan(0);
      runtime.dispose();
    },
  );

  it('uses UTF-8 serialized bounds and rejects accessors/cycles before delegation', () => {
    const setState = vi.fn((value) => value);
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ setState }) });
    expect(runtime.state.setState({ query: 'a'.repeat(262132) })).toEqual({ status: 'stored' });
    expect(runtime.state.setState({ query: 'a'.repeat(262133) })).toEqual({ status: 'invalid' });
    expect(runtime.state.setState({ query: '界'.repeat(87378) })).toEqual({ status: 'invalid' });
    expect(runtime.state.setState({ columnOrder: Array<string>(200000) })).toEqual({ status: 'invalid' });
    let getterCalled = false;
    const accessor = Object.defineProperty({}, 'query', { enumerable: true, get: () => { getterCalled = true; return 'secret'; } });
    expect(runtime.state.setState(accessor)).toEqual({ status: 'invalid' });
    const cyclic: Record<string, unknown> = {};
    cyclic.query = cyclic;
    expect(runtime.state.setState(cyclic)).toEqual({ status: 'invalid' });
    expect(getterCalled).toBe(false);
    expect(setState).toHaveBeenCalledTimes(1);
    runtime.dispose();
  });

  it('preserves a legitimate shared filter object without treating it as a cycle', () => {
    const filter = { columnId: 'actor', source: 'profile' as const, operator: 'eq' as const, value: 'assistant' };
    const restored = { filter, filters: [filter] };
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api({ getState: () => restored }) });
    expect(runtime.state.getState()).toBe(restored);
    expect(runtime.state.setState(restored)).toEqual({ status: 'stored' });
    runtime.dispose();
  });

  it('applies the serialized state budget without charging array index text', () => {
    const runtime = createVsCodeRuntime({ eventTarget: channel(), dataset: {}, api: api() });
    expect(runtime.state.setState({ columnOrder: Array.from({ length: 50000 }, () => '') })).toEqual({ status: 'stored' });
    runtime.dispose();
  });

  it('contains API and diagnostic failures without reporting persistence success', () => {
    const runtime = createVsCodeRuntime({
      eventTarget: channel(), dataset: {},
      api: api({ getState: () => { throw new Error('private state'); }, setState: () => { throw new Error('private write'); } }),
      diagnostic: () => { throw new Error('observer failure'); },
    });
    expect(runtime.state.getState()).toBeUndefined();
    expect(runtime.state.setState({ query: 'value' })).toEqual({ status: 'failed' });
    runtime.dispose();
  });
});
