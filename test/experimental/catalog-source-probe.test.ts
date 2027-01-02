import { describe, expect, it, vi } from 'vitest';
import { CatalogSourceProbe } from '../../src/experimental/session-navigator/catalog-source-probe';

function deferredFingerprint() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  return { promise, resolve };
}

function createPort() {
  const store = {
    getFingerprint: vi.fn(() => 'cached'),
    markUpdateAvailable: vi.fn(),
  };
  const scope = new Set(['source']);
  const probe = vi.fn(async (_signal: AbortSignal) => 'changed');
  return {
    scope,
    store,
    probe,
    port: {
      isEligible: () => true,
      openStore: vi.fn(async () => store),
      scope: () => scope,
      targets: function* () { yield { sourceId: 'source', getProvider: () => ({ probe }) }; },
      refresh: vi.fn(async (_scope: ReadonlySet<string>, _signal: AbortSignal) => {}),
    },
  };
}

describe('CatalogSourceProbe', () => {
  it('publishes the flight before opening the store and consumes its observation once', async () => {
    const { port, scope, store } = createPort();
    const sourceProbe = new CatalogSourceProbe(port);
    let reentrant: Promise<void> | undefined;
    port.openStore.mockImplementationOnce(async () => {
      reentrant = sourceProbe.start();
      return store;
    });

    const flight = sourceProbe.start();
    expect(reentrant).toBe(flight);
    await flight;

    expect(port.openStore).toHaveBeenCalledOnce();
    expect(store.markUpdateAvailable).toHaveBeenCalledExactlyOnceWith('source', true);
    expect(port.refresh).toHaveBeenCalledExactlyOnceWith(scope, expect.any(AbortSignal));
    expect(sourceProbe.checkedAt('source')).toEqual(expect.any(String));
    expect(sourceProbe.takeObservedFingerprint('source', 'cached')).toBe('changed');
    expect(sourceProbe.takeObservedFingerprint('source', 'cached')).toBeUndefined();
  });

  it('lets an aborted flight settle without touching its replacement', async () => {
    const { port, probe, store } = createPort();
    const oldResult = deferredFingerprint();
    const newResult = deferredFingerprint();
    probe.mockReturnValueOnce(oldResult.promise).mockReturnValueOnce(newResult.promise);
    const sourceProbe = new CatalogSourceProbe(port);
    const oldFlight = sourceProbe.start();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    const oldSignal = probe.mock.calls[0]?.[0];

    sourceProbe.abort();
    const newFlight = sourceProbe.start();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    expect(oldSignal?.aborted).toBe(true);
    oldResult.resolve('obsolete');
    await oldFlight;

    expect(sourceProbe.start()).toBe(newFlight);
    expect(sourceProbe.checkedAt('source')).toBeUndefined();
    expect(store.markUpdateAvailable).not.toHaveBeenCalled();
    expect(port.refresh).not.toHaveBeenCalled();
    newResult.resolve('new');
    await newFlight;
    expect(sourceProbe.takeObservedFingerprint('source', 'new-baseline')).toBeUndefined();
    expect(sourceProbe.takeObservedFingerprint('source', 'cached')).toBeUndefined();
    expect(port.refresh).toHaveBeenCalledOnce();
  });

  it('drops the retired observation before abort listeners run without dropping its replacement', async () => {
    const { port, probe, store } = createPort();
    const sourceProbe = new CatalogSourceProbe(port);
    let replacement: Promise<void> | undefined;
    let observationDuringAbort: string | undefined;
    port.refresh.mockImplementationOnce(async (_scope, signal) => {
      signal.addEventListener('abort', () => {
        observationDuringAbort = sourceProbe.takeObservedFingerprint('source', 'cached');
        replacement = sourceProbe.start();
      }, { once: true });
      probe.mockResolvedValueOnce('replacement');
      sourceProbe.abort();
    });

    await sourceProbe.start();
    expect(replacement).toBeDefined();
    await replacement;

    expect(observationDuringAbort).toBeUndefined();
    expect(sourceProbe.checkedAt('source')).toEqual(expect.any(String));
    expect(store.markUpdateAvailable).toHaveBeenCalledTimes(2);
    expect(sourceProbe.takeObservedFingerprint('source', 'cached')).toBe('replacement');
  });
});
