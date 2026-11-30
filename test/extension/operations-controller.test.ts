import { describe, expect, it, vi } from 'vitest';
import { readCurrentOperationsConfiguration } from '../../src/extension/operations-controller';
import { readOperationsConfiguration } from '../../src/extension/operations-configuration';

const snapshot = () => readOperationsConfiguration(() => undefined);
const current = () => true;

describe('Operations current-owner read helper', () => {
  it('returns only the validated typed reply and hides sensitive inspection values', async () => {
    const result = await readCurrentOperationsConfiguration({
      read: signal => readOperationsConfiguration(key => key === 'jsonlView.acp.command'
        ? { globalValue: 'private-executable' } : undefined, signal),
      signal: new AbortController().signal, isCurrent: current,
    });
    expect(result).toMatchObject({ kind: 'reply', payload: { version: 1 } });
    expect(JSON.stringify(result)).not.toContain('private-executable');
  });

  it('distinguishes an absent adapter, invalid projection and fixed adapter failure', async () => {
    const signal = new AbortController().signal;
    expect(await readCurrentOperationsConfiguration({ signal, isCurrent: current }))
      .toEqual({ kind: 'error', code: 'OPERATIONS_UNAVAILABLE' });
    expect(await readCurrentOperationsConfiguration({ signal, isCurrent: current, read: () => ({ secret: 'private-value' }) as never }))
      .toEqual({ kind: 'error', code: 'OPERATIONS_INVALID_RESPONSE' });
    const failed = await readCurrentOperationsConfiguration({ signal, isCurrent: current,
      read: () => { throw new Error('private-host-error'); } });
    expect(failed).toEqual({ kind: 'error', code: 'OPERATIONS_READ_FAILED' });
    expect(JSON.stringify(failed)).not.toContain('private');
  });

  it.each(['cancelled', 'retired'] as const)('does not inspect a %s owner', async reason => {
    const lifetime = new AbortController();
    if (reason === 'cancelled') lifetime.abort();
    const read = vi.fn(snapshot);
    expect(await readCurrentOperationsConfiguration({ signal: lifetime.signal, isCurrent: () => reason !== 'retired', read }))
      .toEqual({ kind: 'suppressed' });
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'retired'] as const)('suppresses late completion after its owner is %s', async reason => {
    const lifetime = new AbortController();
    let active = true;
    let resolveRead: ((value: ReturnType<typeof snapshot>) => void) | undefined;
    const pending = new Promise<ReturnType<typeof snapshot>>(resolve => { resolveRead = resolve; });
    const result = readCurrentOperationsConfiguration({ signal: lifetime.signal, isCurrent: () => active, read: () => pending });
    if (reason === 'cancelled') lifetime.abort();
    else active = false;
    resolveRead?.(snapshot());
    expect(await result).toEqual({ kind: 'suppressed' });
  });

  it('passes a guarded current callback to the adapter and suppresses a late rejection', async () => {
    const lifetime = new AbortController();
    let guardedCurrent: (() => boolean) | undefined;
    let rejectRead: ((reason: Error) => void) | undefined;
    const pending = new Promise<ReturnType<typeof snapshot>>((_resolve, reject) => { rejectRead = reject; });
    const result = readCurrentOperationsConfiguration({ signal: lifetime.signal, isCurrent: current,
      read: (signal, isCurrent) => {
        expect(signal).toBe(lifetime.signal);
        guardedCurrent = isCurrent;
        return pending;
      } });
    expect(guardedCurrent?.()).toBe(true);
    lifetime.abort();
    expect(guardedCurrent?.()).toBe(false);
    rejectRead?.(new Error('private-late-error'));
    expect(await result).toEqual({ kind: 'suppressed' });
  });
});
