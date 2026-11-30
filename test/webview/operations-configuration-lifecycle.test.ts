import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOperationsConfiguration } from '../../src/extension/operations-configuration';
import { isOperationsConfigurationReply, isOperationsConfigurationRequest } from '../../src/shared/contracts/operations';
import { configurationForContext, OperationsConfigurationController, type OperationsConfigurationIdentity, type OperationsConfigurationTransport } from '../../src/webview/features/operations-console/use-operations-configuration';
import type { OperationsConfigurationReadState } from '../../src/webview/features/operations-console/operations-console-model';

const identity = { documentId: 'doc', generation: 'generation', epoch: 1 };
const snapshot = () => readOperationsConfiguration(() => undefined);

function harness(options: { active?: boolean; owner?: OperationsConfigurationIdentity | undefined; timeoutMs?: number } = {}) {
  const active = options.active ?? true;
  const owner = Object.hasOwn(options, 'owner') ? options.owner : identity;
  const timeoutMs = options.timeoutMs ?? 5_000;
  let liveIdentity = owner;
  let sequence = 0;
  const states: OperationsConfigurationReadState[] = [];
  const transport: OperationsConfigurationTransport = {
    getIdentity: () => liveIdentity,
    read: vi.fn(() => ({ id: `operations-${++sequence}` })),
    cancel: vi.fn(),
  };
  const controller = new OperationsConfigurationController(transport, state => { states.push(state); }, owner, active, timeoutMs);
  return { states, transport, controller, setLiveIdentity: (next: OperationsConfigurationIdentity | undefined) => { liveIdentity = next; } };
}

function reply(requestId = 'operations-1', owner = identity) {
  return { ...owner, type: 'OPERATIONS_CONFIGURATION', direction: 'host-to-webview', delivery: 'reply', requestId,
    payload: { version: 1, snapshot: snapshot() } };
}

afterEach(() => { vi.useRealTimers(); });

describe('Operations explicit configuration read lifecycle', () => {
  it('masks retained settings during the render before a changed or hidden context is applied', () => {
    const { transport, controller } = harness();
    const ready: OperationsConfigurationReadState = { status: 'ready', snapshot: snapshot() };
    const applied = { transport, identity, active: true };
    expect(configurationForContext(ready, applied, { ...applied, identity: { ...identity } })).toBe(ready);
    for (const current of [
      { ...applied, identity: { ...identity, documentId: 'B' } },
      { ...applied, identity: { ...identity, generation: 'B' } },
      { ...applied, identity: { ...identity, epoch: 2 } },
      { ...applied, active: false },
      { ...applied, transport: { ...transport } },
    ]) expect(configurationForContext(ready, applied, current)).toEqual({ status: 'initial' });
    expect(configurationForContext(ready, applied, { ...applied, identity: undefined })).toEqual({ status: 'unavailable', reason: 'unsupported-host' });
    expect(configurationForContext(ready, { ...applied, active: false }, applied)).toEqual({ status: 'initial' });
    controller.dispose();
  });

  it('keeps exact standalone payload guards without admitting arbitrary settings', () => {
    expect(isOperationsConfigurationRequest({ version: 1 })).toBe(true);
    expect(isOperationsConfigurationRequest({ version: 1, key: 'arbitrary.setting' })).toBe(false);
    expect(isOperationsConfigurationRequest({ version: 2 })).toBe(false);
    expect(isOperationsConfigurationReply(reply().payload)).toBe(true);
    expect(isOperationsConfigurationReply({ ...reply().payload, endpoint: 'private-endpoint' })).toBe(false);
  });

  it('does not read on construction and accepts only an exact current correlated reply', () => {
    const { states, transport, controller } = harness();
    expect(transport.read).not.toHaveBeenCalled();
    controller.refresh();
    expect(transport.read).toHaveBeenCalledWith({ version: 1 });
    expect(states).toEqual([{ status: 'loading' }]);
    expect(controller.receive({ ...reply(), requestId: 'other' })).toBe(false);
    expect(controller.receive({ ...reply(), documentId: 'other' })).toBe(false);
    expect(controller.receive({ ...reply(), generation: 'old' })).toBe(false);
    expect(controller.receive({ ...reply(), epoch: 2 })).toBe(false);
    expect(controller.receive({ ...reply(), delivery: 'broadcast' })).toBe(false);
    expect(controller.receive({ ...reply(), direction: 'webview-to-host' })).toBe(false);
    expect(controller.receive(reply())).toBe(true);
    expect(states.at(-1)).toEqual({ status: 'ready', snapshot: snapshot() });
    expect(controller.receive(reply())).toBe(false);
    expect(transport.cancel).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('cancels only its exact owned ID on replacement, explicit cancel and disposal', () => {
    const { states, transport, controller } = harness();
    controller.refresh();
    controller.refresh();
    expect(transport.cancel).toHaveBeenCalledExactlyOnceWith('operations-1');
    expect(controller.receive(reply())).toBe(false);
    controller.cancel();
    expect(transport.cancel).toHaveBeenLastCalledWith('operations-2');
    expect(states.at(-1)).toEqual({ status: 'cancelled' });
    expect(controller.receive(reply('operations-2'))).toBe(false);
    controller.refresh();
    controller.dispose();
    expect(transport.cancel).toHaveBeenLastCalledWith('operations-3');
    expect(transport.cancel).toHaveBeenCalledTimes(3);
    controller.refresh();
    expect(transport.read).toHaveBeenCalledTimes(3);
  });

  it('cancels hidden work and does not read on resume or same-context updates', () => {
    const { states, transport, controller } = harness();
    controller.refresh();
    controller.setContext(identity, false);
    expect(transport.cancel).toHaveBeenCalledExactlyOnceWith('operations-1');
    expect(states.at(-1)).toEqual({ status: 'initial' });
    expect(controller.receive(reply())).toBe(false);
    controller.setContext(identity, true);
    controller.setContext({ ...identity }, true);
    expect(transport.read).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('clears completed settings on hide and waits for an explicit refresh after resume', () => {
    const { states, transport, controller } = harness();
    controller.refresh();
    const accepted = reply();
    expect(controller.receive(accepted)).toBe(true);
    expect(states.at(-1)).toEqual({ status: 'ready', snapshot: snapshot() });
    const acceptedStateCount = states.length;

    controller.setContext(identity, false);
    expect(states.at(-1)).toEqual({ status: 'initial' });
    expect(transport.cancel).not.toHaveBeenCalled();
    expect(controller.receive(accepted)).toBe(false);
    controller.setContext({ ...identity }, false);
    expect(states).toHaveLength(acceptedStateCount + 1);

    controller.setContext(identity, true);
    controller.setContext({ ...identity }, true);
    expect(states.at(-1)).toEqual({ status: 'initial' });
    expect(transport.read).toHaveBeenCalledTimes(1);
    expect(controller.receive(accepted)).toBe(false);

    controller.refresh();
    expect(transport.read).toHaveBeenCalledTimes(2);
    expect(controller.receive(accepted)).toBe(false);
    expect(controller.receive(reply('operations-2'))).toBe(true);
    expect(states.at(-1)).toEqual({ status: 'ready', snapshot: snapshot() });
    controller.dispose();
  });

  it('clears accepted A settings when the attachment identity becomes B or unavailable', () => {
    const { states, transport, controller, setLiveIdentity } = harness();
    controller.refresh();
    expect(controller.receive(reply())).toBe(true);
    const next = { ...identity, generation: 'new-generation', epoch: 2 };
    setLiveIdentity(next);
    controller.setContext(next, true);
    expect(states.at(-1)).toEqual({ status: 'initial' });
    expect(transport.read).toHaveBeenCalledTimes(1);
    controller.refresh();
    expect(controller.receive(reply('operations-2'))).toBe(false);
    expect(controller.receive(reply('operations-2', next))).toBe(true);
    setLiveIdentity(undefined);
    controller.setContext(undefined, false);
    expect(states.at(-1)).toEqual({ status: 'unavailable', reason: 'unsupported-host' });
    controller.refresh();
    expect(transport.read).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it('refuses reads without a reader, while hidden, or with a different transport identity', () => {
    const absent = harness({ owner: undefined });
    absent.controller.refresh();
    expect(absent.transport.read).not.toHaveBeenCalled();
    expect(absent.states.at(-1)?.status).toBe('unavailable');
    absent.controller.dispose();
    const hidden = harness({ active: false });
    hidden.controller.refresh();
    expect(hidden.transport.read).not.toHaveBeenCalled();
    hidden.controller.dispose();
    const stale = harness();
    stale.setLiveIdentity({ ...identity, epoch: 2 });
    stale.controller.refresh();
    expect(stale.transport.read).not.toHaveBeenCalled();
    stale.controller.dispose();
  });

  it('bounds timeout, cancels its ID, and ignores a late response', () => {
    vi.useFakeTimers();
    const { states, transport, controller } = harness({ timeoutMs: 1 });
    controller.refresh();
    vi.advanceTimersByTime(999);
    expect(states.at(-1)).toEqual({ status: 'loading' });
    vi.advanceTimersByTime(1);
    expect(transport.cancel).toHaveBeenCalledExactlyOnceWith('operations-1');
    expect(states.at(-1)).toEqual({ status: 'error', code: 'request-failed' });
    expect(controller.receive(reply())).toBe(false);
    controller.dispose();
  });

  it('rejects invalid projections and keeps raw Host errors out of state', () => {
    const { states, transport, controller } = harness();
    controller.refresh();
    expect(controller.receive({ ...reply(), payload: { version: 1, snapshot: { secret: 'private-value' } } })).toBe(true);
    expect(states.at(-1)).toEqual({ status: 'error', code: 'invalid-response' });
    expect(transport.cancel).toHaveBeenCalledExactlyOnceWith('operations-1');
    controller.refresh();
    expect(controller.receive({ ...reply('operations-2'), type: 'ERROR',
      payload: { code: 'OPERATIONS_READ_FAILED', message: 'private-host-error' } })).toBe(true);
    expect(states.at(-1)).toEqual({ status: 'error', code: 'request-failed' });
    expect(JSON.stringify(states)).not.toContain('private');
    controller.refresh();
    expect(controller.receive({ ...reply('operations-3'), type: 'ERROR', payload: { code: 'OPERATIONS_UNAVAILABLE' } })).toBe(true);
    expect(states.at(-1)).toEqual({ status: 'unavailable', reason: 'host-inspection-not-connected' });
    controller.dispose();
  });
});
