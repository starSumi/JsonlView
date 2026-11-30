import { describe, expect, it, vi } from 'vitest';
import { getWaterfallPreferenceOwner, WaterfallPreferenceOwner, WATERFALL_PREFERENCE_KEY } from '../../src/extension/waterfall-preference';
import { DEFAULT_WATERFALL_PREFERENCE, isWaterfallPreferenceSnapshot, isWaterfallViewPreference,
  readWaterfallPreferenceBootstrap } from '../../src/shared/contracts/waterfall-preference';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('global page-waterfall explicit view preference', () => {
  it.each([undefined, null, true, {}, { version: 2, expanded: true }, { version: 1, expanded: 'yes' },
    { version: 1, expanded: true, extra: 1 }])('uses collapsed first use for malformed or unsupported storage %#', initial => {
    const update = vi.fn();
    const owner = new WaterfallPreferenceOwner({ get: () => initial, update } as never);
    expect(owner.read()).toEqual(DEFAULT_WATERFALL_PREFERENCE);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([false, true])('restores an explicit saved %s without writing', expanded => {
    const update = vi.fn();
    const owner = new WaterfallPreferenceOwner({ get: () => ({ version: 1, expanded }), update } as never);
    expect(owner.read()).toEqual({ preference: { version: 1, expanded }, revision: 0, persistence: 'saved' });
    expect(update).not.toHaveBeenCalled();
  });

  it('serializes two panels and only broadcasts the newest queued explicit choice', async () => {
    const first = deferred(); const second = deferred();
    const update = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const owner = new WaterfallPreferenceOwner({ get: () => undefined, update } as never);
    const broadcast = vi.fn(); owner.subscribe(broadcast);
    const a = owner.set({ version: 1, expanded: true });
    const b = owner.set({ version: 1, expanded: false });
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);
    first.resolve();
    expect(await a).toMatchObject({ preference: { expanded: true }, revision: 1, persistence: 'saved' });
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(2);
    expect(broadcast).not.toHaveBeenCalled();
    second.resolve();
    expect(await b).toMatchObject({ preference: { expanded: false }, revision: 2, persistence: 'saved' });
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(owner.read());
    expect(update.mock.calls).toEqual([[WATERFALL_PREFERENCE_KEY, { version: 1, expanded: true }],
      [WATERFALL_PREFERENCE_KEY, { version: 1, expanded: false }]]);
  });

  it('keeps the last saved choice after failure and admits a later explicit retry', async () => {
    const update = vi.fn().mockRejectedValueOnce(new Error('private storage failure')).mockResolvedValueOnce(undefined);
    const owner = new WaterfallPreferenceOwner({ get: () => ({ version: 1, expanded: false }), update } as never);
    const broadcast = vi.fn(); const unsubscribe = owner.subscribe(broadcast);
    expect(await owner.set({ version: 1, expanded: true })).toMatchObject({ preference: { expanded: true }, persistence: 'failed' });
    expect(owner.read().preference.expanded).toBe(false);
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(owner.read());
    broadcast.mockClear();
    unsubscribe();
    expect(await owner.set({ version: 1, expanded: true })).toMatchObject({ revision: 2, persistence: 'saved' });
    expect(owner.read().preference.expanded).toBe(true);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('broadcasts the saved predecessor when the newest queued choice fails', async () => {
    const a = deferred(); const b = deferred();
    const update = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const owner = new WaterfallPreferenceOwner({ get: () => undefined, update } as never);
    const otherPanel = vi.fn(); owner.subscribe(otherPanel);
    const first = owner.set({ version: 1, expanded: true });
    const newest = owner.set({ version: 1, expanded: false });
    await Promise.resolve(); a.resolve(); await first; await Promise.resolve();
    expect(otherPanel).not.toHaveBeenCalled();
    b.reject(new Error('synthetic failure'));
    expect(await newest).toMatchObject({ preference: { expanded: false }, revision: 2, persistence: 'failed' });
    expect(owner.read()).toMatchObject({ preference: { expanded: true }, revision: 1, persistence: 'saved' });
    expect(otherPanel).toHaveBeenCalledExactlyOnceWith(owner.read());
  });

  it('composes one owner for native and Studio and bootstraps without any source open', () => {
    const update = vi.fn();
    const context = { globalState: { get: () => ({ version: 1, expanded: true }), update }, subscriptions: [] };
    const native = getWaterfallPreferenceOwner(context as never);
    const studio = getWaterfallPreferenceOwner(context as never);
    expect(native).toBe(studio);
    expect(context.subscriptions).toHaveLength(1);
    expect(readWaterfallPreferenceBootstrap(JSON.stringify(studio.read()))).toEqual(native.read());
    expect(update).not.toHaveBeenCalled();
  });

  it('fails closed for wire extras, invalid versions, oversized or broken bootstrap', () => {
    expect(isWaterfallViewPreference({ version: 1, expanded: true })).toBe(true);
    expect(isWaterfallViewPreference({ version: 3, expanded: true })).toBe(false);
    expect(isWaterfallPreferenceSnapshot({ ...DEFAULT_WATERFALL_PREFERENCE, revision: -1 })).toBe(false);
    expect(isWaterfallPreferenceSnapshot({ ...DEFAULT_WATERFALL_PREFERENCE, private: 'value' })).toBe(false);
    for (const input of ['{', ' '.repeat(257), JSON.stringify({ preference: { version: 2, expanded: true } })]) {
      expect(readWaterfallPreferenceBootstrap(input)).toEqual(DEFAULT_WATERFALL_PREFERENCE);
    }
  });
});
