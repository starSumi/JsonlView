import { describe, expect, it, vi } from 'vitest';
import {
  CatalogRefreshCoordinator,
  type SourceRefreshOutcome,
} from '../../src/experimental/session-navigator/catalog-refresh-coordinator';

describe('CatalogRefreshCoordinator', () => {
  it('delivers a synchronous preparation cancellation to the first pass', async () => {
    const runPass = vi.fn(async (signal: AbortSignal) => new Map<string, SourceRefreshOutcome>([
      ['source', signal.aborted ? 'cancelled' : 'accepted'],
    ]));
    const coordinator = new CatalogRefreshCoordinator({
      runPass,
      canRepeat: () => false,
      onSettled: vi.fn(),
    });

    const result = await coordinator.start(null, () => coordinator.abortScan());

    expect(result.get('source')).toBe('cancelled');
    expect(runPass).toHaveBeenCalledOnce();
    expect(coordinator.active).toBeUndefined();
    expect(coordinator.scanSignal).toBeUndefined();
  });

  it('keeps one shared flight when preparation narrows its scope', async () => {
    const selected = new Set(['selected']);
    const runPass = vi.fn(async (signal: AbortSignal, scope: ReadonlySet<string> | null) =>
      new Map<string, SourceRefreshOutcome>([...(scope ?? ['selected', 'other'])]
        .map(source => [source, signal.aborted ? 'cancelled' : 'accepted'])));
    const onSettled = vi.fn();
    const coordinator = new CatalogRefreshCoordinator({
      runPass,
      canRepeat: () => true,
      onSettled,
    });
    let reentrant: ReturnType<CatalogRefreshCoordinator['start']> | undefined;

    const active = coordinator.start(null, () => {
      coordinator.abortScan();
      coordinator.requestAnotherPass(selected);
      reentrant = coordinator.start(selected);
    });

    expect(reentrant).toBe(active);
    expect(await active).toEqual(new Map([['selected', 'accepted'], ['other', 'cancelled']]));
    expect(runPass).toHaveBeenCalledTimes(2);
    const [first, second] = runPass.mock.calls;
    expect(first?.[0].aborted).toBe(true);
    expect(first?.[1]).toBeNull();
    expect(second?.[0].aborted).toBe(false);
    expect(second?.[1]).toBe(selected);
    expect(onSettled).toHaveBeenCalledOnce();
  });
});
