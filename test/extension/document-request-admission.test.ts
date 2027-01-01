import { describe, expect, it } from 'vitest';
import { DocumentRequestAdmission } from '../../src/extension/document-request-admission';
import { RequestRegistry } from '../../src/extension/request-registry';

describe('view request admission', () => {
  it.each([
    ['studio', 1024],
    ['material', 1024],
    ['sessions', 4096],
    ['mcp', 4096],
    ['operations', 4096],
    ['waterfall', 4096],
  ] as const)('keeps the %s cap at %d after requests settle', (family, cap) => {
    const requests = new RequestRegistry();
    const admission = new DocumentRequestAdmission(requests);
    for (let i = 0; i < cap; i++) {
      const id = String(i);
      const signal = admission.start(family, id);
      if (signal === undefined) throw new Error(`${family} refused request ${i + 1} before reaching its cap`);
      requests.finish(id, signal);
    }

    expect(requests.size).toBe(0);
    expect(admission.start(family, 'overflow')).toBeUndefined();
    expect(admission.start(family, '0')).toBeUndefined();
  });

  it('retains a canceled claim while allowing the same ID in another family after settlement', () => {
    const requests = new RequestRegistry();
    const admission = new DocumentRequestAdmission(requests);
    const studio = admission.start('studio', 'shared');
    expect(() => admission.start('material', 'shared')).toThrow('Duplicate request id: shared');

    requests.cancelAll();
    expect(studio?.aborted).toBe(true);
    expect(admission.start('studio', 'shared')).toBeUndefined();
    expect(admission.start('material', 'shared')?.aborted).toBe(false);
    expect(new DocumentRequestAdmission(new RequestRegistry()).start('studio', 'shared')?.aborted).toBe(false);
  });

  it('reserves the last ID before notifying the previous request of cancellation', () => {
    const requests = new RequestRegistry();
    const admission = new DocumentRequestAdmission(requests);
    const predecessor = admission.start('studio', 'predecessor', 'studio')!;
    for (let i = 1; i < 1023; i++) {
      const id = String(i);
      requests.finish(id, admission.start('studio', id)!);
    }
    const reentrant: (AbortSignal | undefined)[] = [];
    predecessor.addEventListener('abort', () => {
      reentrant.push(admission.start('studio', 'last', 'studio'));
      reentrant.push(admission.start('studio', 'overflow', 'studio'));
    }, { once: true });

    const last = admission.start('studio', 'last', 'studio');
    expect(predecessor.aborted).toBe(true);
    expect(reentrant).toEqual([undefined, undefined]);
    expect(last?.aborted).toBe(false);
    expect(requests.size).toBe(1);
  });
});
