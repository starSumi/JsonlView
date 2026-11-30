import { useLayoutEffect, type DependencyList } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebviewRevealController, hasVisibleRevealTarget } from '@features/record-query/reveal-controller';
import { useRevealDom } from '@features/record-query/use-reveal-dom';
import { PROTOCOL_VERSION, type ExtensionMessage, type RowPage } from '@shared/types';
import type { RevealAckPayload } from '@shared/contracts/reveal';

const domHooks = vi.hoisted(() => ({ cursor: 0, refs: [] as Array<{ current: unknown }> }));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useLayoutEffect: vi.fn(),
  useRef: <Value>(current: Value): { current: Value } => {
    const index = domHooks.cursor++;
    domHooks.refs[index] ??= { current };
    return domHooks.refs[index] as { current: Value };
  },
}));

function domFixture() {
  vi.useFakeTimers();
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('document', { hidden: false });
  domHooks.refs = [];
  const rendered = vi.fn();
  const terminated = vi.fn();
  let visible = false;
  const seek = vi.fn((_resized?: boolean) => true);
  const row = { isConnected: true, getBoundingClientRect: () => ({
    top: visible ? 30 : 120, bottom: visible ? 60 : 150, left: 0, right: 300, width: 300, height: 30,
  }) };
  const container = { current: { clientTop: 0, clientLeft: 0, clientHeight: 90, clientWidth: 300,
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
    querySelector: (selector: string) => selector === '.data-grid-header'
      ? { getBoundingClientRect: () => ({ bottom: 30 }) } : row,
  } as unknown as HTMLDivElement };
  let previousDependencies: DependencyList | undefined;
  let cleanup: (() => void) | undefined;
  const render = (target: Extract<ExtensionMessage, { type: 'REVEAL' }> | undefined, owner: object,
    onRendered = rendered, onTerminated = terminated): void => {
    domHooks.cursor = 0;
    useRevealDom(target, container, seek, onRendered, onTerminated, owner);
    const [effect, dependencies] = vi.mocked(useLayoutEffect).mock.calls.at(-1)!;
    if (previousDependencies && dependencies?.length === previousDependencies.length
      && dependencies.every((value, index) => Object.is(value, previousDependencies?.[index]))) return;
    cleanup?.();
    const result = effect();
    cleanup = typeof result === 'function' ? result : undefined;
    previousDependencies = dependencies;
  };
  return { render, rendered, terminated, seek, show: () => { visible = true; }, dispose: () => cleanup?.() };
}

describe('bounded physical reveal DOM observation', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it('terminates without shown after the shared budget even when same-owner callbacks change', () => {
    const test = domFixture(), target = wire(), owner = {};
    test.render(target, owner);
    vi.advanceTimersByTime(1500);
    const updatedRendered = vi.fn(), updatedTerminated = vi.fn();
    test.render(target, owner, updatedRendered, updatedTerminated);
    vi.advanceTimersByTime(1500);
    expect(updatedTerminated).toHaveBeenCalledOnce();
    expect(test.terminated).not.toHaveBeenCalled();
    expect(test.rendered).not.toHaveBeenCalled();
    expect(updatedRendered).not.toHaveBeenCalled();
    const seeks = test.seek.mock.calls.length;
    test.show();
    test.render(target, owner, updatedRendered, updatedTerminated);
    vi.advanceTimersByTime(5000);
    expect(test.seek).toHaveBeenCalledTimes(seeks);
    expect(updatedRendered).not.toHaveBeenCalled();
    expect(updatedTerminated).toHaveBeenCalledOnce();
    test.dispose();
  });

  it('acknowledges an initially visible target only after stable physical geometry, once', () => {
    const test = domFixture(), target = wire();
    test.show();
    test.render(target, {});
    vi.advanceTimersByTime(0);
    expect(test.rendered).not.toHaveBeenCalled();
    vi.advanceTimersByTime(25);
    expect(test.rendered).toHaveBeenCalledExactlyOnceWith(target.requestId, '42');
    vi.runAllTimers();
    expect(test.rendered).toHaveBeenCalledOnce();
    expect(test.terminated).not.toHaveBeenCalled();
    test.dispose();
  });

  it('recovers geometry inside the original budget and requires two stable visible observations', () => {
    const test = domFixture(), target = wire();
    test.render(target, {});
    vi.advanceTimersByTime(100);
    expect(test.rendered).not.toHaveBeenCalled();
    test.show();
    vi.advanceTimersByTime(25);
    expect(test.rendered).not.toHaveBeenCalled();
    vi.advanceTimersByTime(25);
    expect(test.rendered).toHaveBeenCalledExactlyOnceWith(target.requestId, '42');
    expect(test.terminated).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(test.rendered).toHaveBeenCalledOnce();
    test.dispose();
  });

  it('expires a delayed observation against its original deadline before seeking or acknowledging', () => {
    const test = domFixture(), target = wire(), owner = {};
    const timers = vi.spyOn(globalThis, 'setTimeout');
    test.render(target, owner);
    const delayed = timers.mock.calls.at(-1)![0] as () => void;
    const seeks = test.seek.mock.calls.length;
    vi.setSystemTime(Date.now() + 3001);
    test.show();
    delayed();
    expect(test.terminated).toHaveBeenCalledOnce();
    expect(test.rendered).not.toHaveBeenCalled();
    expect(test.seek).toHaveBeenCalledTimes(seeks);
    test.render(target, owner);
    vi.runAllTimers();
    expect(test.seek).toHaveBeenCalledTimes(seeks);
    expect(test.terminated).toHaveBeenCalledOnce();
    test.dispose();
    timers.mockRestore();
  });

  it('releases a cancelled seek once without shown and does not rearm the same owner', () => {
    const test = domFixture(), target = wire(), owner = {};
    test.render(target, owner);
    test.seek.mockReturnValue(false);
    vi.advanceTimersByTime(25);
    expect(test.terminated).toHaveBeenCalledOnce();
    expect(test.rendered).not.toHaveBeenCalled();
    const seeks = test.seek.mock.calls.length;
    test.seek.mockReturnValue(true);
    test.show();
    test.render(target, owner);
    vi.runAllTimers();
    expect(test.seek).toHaveBeenCalledTimes(seeks);
    expect(test.terminated).toHaveBeenCalledOnce();
    expect(test.rendered).not.toHaveBeenCalled();
    test.dispose();
  });

  it.each(['request', 'accepted-page', 'session'] as const)('fences retained callbacks after %s owner replacement', (change) => {
    const test = domFixture(), target = wire();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    test.render(target, {});
    const retained = timers.mock.calls.at(-1)![0] as () => void;
    const next = change === 'request' ? wire('newer-reveal') : target;
    test.render(next, { change });
    retained();
    expect(test.rendered).not.toHaveBeenCalled();
    expect(test.terminated).not.toHaveBeenCalled();
    test.show();
    vi.advanceTimersByTime(25);
    expect(test.rendered).toHaveBeenCalledExactlyOnceWith(next.requestId, '42');
    expect(test.terminated).not.toHaveBeenCalled();
    test.dispose();
    timers.mockRestore();
  });

  it('cancels retired and unmounted observations without any shown or terminal callback', () => {
    const test = domFixture(), target = wire(), owner = {};
    test.render(target, owner);
    test.render(undefined, owner);
    test.show();
    vi.runAllTimers();
    expect(test.rendered).not.toHaveBeenCalled();
    expect(test.terminated).not.toHaveBeenCalled();
    test.render(wire('next'), {});
    test.dispose();
    vi.runAllTimers();
    expect(test.rendered).not.toHaveBeenCalled();
    expect(test.terminated).not.toHaveBeenCalled();
  });
});

function wire(requestId = 'reveal-1'): Extract<ExtensionMessage, { type: 'REVEAL' }> {
  return { protocolVersion: PROTOCOL_VERSION, type: 'REVEAL', documentId: 'doc', generation: 'g', epoch: 1,
    requestId, payload: { sourceId: 'src', generation: 'g', nativeId: 'event', anchorOrdinal: '42' } };
}
function fixture(local = false) {
  const acks: { requestId: string; payload: RevealAckPayload }[] = [];
  let loads = 0;
  let session = { documentId: 'doc', generation: 'g', epoch: 1 };
  const controller = new WebviewRevealController({
    getSession: () => session,
    isLocal: () => local,
    load: () => `rows-${++loads}`,
    acknowledge: (message, payload) => { acks.push({ requestId: message.requestId, payload }); },
    onChange: () => undefined,
  });
  return { controller, acks, get loads() { return loads; }, changeEpoch: () => { session = { ...session, epoch: session.epoch + 1 }; } };
}
const page = (ordinals: string[], scan?: RowPage['scan']): RowPage => ({ rows: ordinals.map((ordinal) => ({
  ref: { generation: 'g', ordinal, byteStart: '0', byteEndExclusive: '2', contentByteLength: '1', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: '' })),
  columns: [], anchorOrdinal: '42', hasBefore: true, hasAfter: false, indexedRecords: '100', totalRecords: '100', ...(scan === undefined ? {} : { scan }) });

describe('virtual reveal lifecycle', () => {
  it('keeps a reveal alive through unrelated request failures but retires its failed page', () => {
    const test = fixture(); test.controller.begin(wire());
    test.controller.requestFailed('detail-1', 'DETAIL_FAILED');
    expect(test.acks).toEqual([]);
    test.controller.requestFailed('rows-1', 'PAGE_FAILED');
    expect(test.acks[0]?.payload.outcome).toBe('stale');
    const local = fixture(true); local.controller.begin(wire());
    local.controller.requestFailed('detail-2', 'DETAIL_FAILED');
    local.controller.rendered('reveal-1', '42');
    expect(local.acks[0]?.payload.outcome).toBe('shown');
  });
  it('fetches a missing page and waits for a matching DOM observation', () => {
    const test = fixture(); test.controller.begin(wire());
    expect(test.loads).toBe(1); expect(test.acks).toEqual([]);
    test.controller.rowsAccepted('unrelated', page(['42']));
    expect(test.controller.target).toBeUndefined();
    test.controller.rowsAccepted('rows-1', page(['42']));
    expect(test.controller.target?.requestId).toBe('reveal-1');
    test.controller.rendered('reveal-other', '42'); expect(test.acks).toEqual([]);
    test.controller.rendered('reveal-1', '42');
    expect(test.acks).toEqual([{ requestId: 'reveal-1', payload: { outcome: 'shown', anchorOrdinal: '42', renderedOrdinal: '42' } }]);
    expect(test.controller.target).toBeUndefined();
  });

  it('does not label an unexamined or uninspectable missing row filtered-out', () => {
    const test = fixture(); test.controller.begin(wire());
    test.controller.rowsAccepted('rows-1', page([], { examinedRecords: '0', examinedBytes: '0', truncatedReason: 'byte_limit' }));
    expect(test.acks).toEqual([{ requestId: 'reveal-1', payload: { anchorOrdinal: '42', outcome: 'not-found' } }]);
  });

  it('reports filtered-out only when the physical target was examined and skipped', () => {
    const test = fixture(); test.controller.begin(wire());
    test.controller.rowsAccepted('rows-1', page(['43']));
    expect(test.acks[0]?.payload).toEqual({ anchorOrdinal: '42', outcome: 'filtered-out' });
  });

  it('ignores old fetches and DOM observations after a newer reveal', () => {
    const test = fixture(); test.controller.begin(wire()); test.controller.begin(wire('reveal-2'));
    test.controller.rowsAccepted('rows-1', page(['42'])); test.controller.rendered('reveal-1', '42');
    expect(test.acks).toEqual([]);
    test.controller.rowsAccepted('rows-2', page(['42'])); test.controller.rendered('reveal-2', '42');
    expect(test.acks.map((item) => item.requestId)).toEqual(['reveal-2']);
  });

  it('uses the current loaded row without issuing another fetch and retires on invalidation', () => {
    const test = fixture(true); test.controller.begin(wire());
    expect(test.loads).toBe(0); expect(test.controller.target).toBeDefined();
    test.controller.invalidate(); test.controller.rendered('reveal-1', '42');
    expect(test.acks[0]?.payload.outcome).toBe('stale'); expect(test.acks).toHaveLength(1);
  });

  it('reowns a projection with one fresh page and fences the old row and DOM owners', () => {
    const test = fixture(); test.controller.begin(wire());
    test.controller.rowsAccepted('rows-1', page(['42']));
    const oldRender = test.controller.target!;
    expect(test.controller.prepareProjection()).toBe(true);
    expect(test.controller.target).toBeUndefined();
    test.controller.rendered(oldRender.requestId, '42');
    expect(test.acks).toEqual([]);
    test.controller.resumeProjection(); test.controller.resumeProjection();
    expect(test.loads).toBe(2);
    test.controller.rowsAccepted('rows-1', page(['42']));
    test.controller.requestFailed('rows-1', 'PAGE_FAILED');
    expect(test.controller.target).toBeUndefined();
    test.controller.rowsAccepted('rows-2', page(['42']));
    const currentRender = test.controller.target!;
    expect(currentRender.requestId).not.toBe(oldRender.requestId);
    test.controller.rendered(oldRender.requestId, '42');
    expect(test.acks).toEqual([]);
    test.controller.rendered(currentRender.requestId, '42');
    test.controller.rendered(currentRender.requestId, '42');
    expect(test.acks).toEqual([{ requestId: 'reveal-1', payload: { outcome: 'shown', anchorOrdinal: '42', renderedOrdinal: '42' } }]);
  });

  it('coalesces repeated projection preparation and never reuses the loaded predecessor page', () => {
    const test = fixture(true); test.controller.begin(wire());
    expect(test.loads).toBe(0);
    test.controller.prepareProjection(); test.controller.prepareProjection();
    test.controller.resumeProjection();
    expect(test.loads).toBe(1); expect(test.controller.target).toBeUndefined();
    test.controller.rowsAccepted('rows-1', page(['42']));
    const firstProjection = test.controller.target!;
    test.controller.prepareProjection(); test.controller.resumeProjection();
    test.controller.rowsAccepted('rows-2', page(['42']));
    expect(test.controller.target!.requestId).not.toBe(firstProjection.requestId);
    test.controller.rendered(firstProjection.requestId, '42');
    expect(test.acks).toEqual([]);
    test.controller.rendered(test.controller.target!.requestId, '42');
    expect(test.acks).toHaveLength(1);
  });

  it.each(['cancel', 'epoch', 'source-error', 'supersede'] as const)('retires a detached projection owner on %s before replay', reason => {
    const test = fixture(); test.controller.begin(wire()); test.controller.prepareProjection();
    if (reason === 'cancel') test.controller.cancel();
    else if (reason === 'epoch') test.changeEpoch();
    else if (reason === 'source-error') test.controller.requestFailed('source-change', 'SOURCE_CHANGED');
    else test.controller.begin(wire('new-reveal'));
    test.controller.resumeProjection();
    test.controller.rowsAccepted('rows-1', page(['42']));
    test.controller.rendered('reveal-1', '42');
    expect(test.acks.some(ack => ack.payload.outcome === 'shown')).toBe(false);
    if (reason === 'epoch' || reason === 'source-error') expect(test.acks).toEqual([{ requestId: 'reveal-1', payload: { anchorOrdinal: '42', outcome: 'stale' } }]);
    if (reason === 'supersede') {
      test.controller.rowsAccepted('rows-2', page(['42'])); test.controller.rendered('new-reveal', '42');
      expect(test.acks.map(ack => ack.requestId)).toEqual(['new-reveal']);
    } else expect(test.loads).toBe(1);
  });
});

describe('DOM visibility evidence', () => {
  const bounds = { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 };
  it('requires a mounted nonzero target intersecting the visible content viewport', () => {
    expect(hasVisibleRevealTarget(bounds, { ...bounds, top: 120, bottom: 150, height: 30 }, false)).toBe(false);
    expect(hasVisibleRevealTarget(bounds, { ...bounds, top: 10, bottom: 30, height: 20 }, false)).toBe(true);
    expect(hasVisibleRevealTarget(bounds, { ...bounds, top: 10, bottom: 30, height: 20 }, true)).toBe(false);
    expect(hasVisibleRevealTarget(bounds, { ...bounds, height: 0 }, false)).toBe(false);
    expect(hasVisibleRevealTarget(bounds, { ...bounds, left: 100, right: 120 }, false)).toBe(false);
  });
});
