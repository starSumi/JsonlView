import { afterEach, describe, expect, it, vi } from 'vitest';
import { RevealIntentRegistry } from '../../src/experimental/session-navigator/reveal-intents';
afterEach(() => vi.useRealTimers());
const intent = { sourceId: 'source', catalogGeneration: 'catalog-1', nativeId: 'event-1', anchorOrdinal: '42' };
describe('one-shot reveal result handoff', () => {
  it('delivers a presentation-only ticket with no synthetic source or row identity', async () => {
    const registry = new RevealIntentRegistry();
    const presentation = { section: 'document', leftPaneWidth: 388,
      origin: { route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' } } as const;
    const ticket = registry.set('resource-uri', { kind: 'presentation-only', presentation });
    expect(registry.take('wrong-uri')).toBeUndefined();
    const pending = registry.take('resource-uri')!;
    expect(pending.kind).toBe('presentation-only');
    for (const key of ['sourceId', 'catalogGeneration', 'nativeId', 'anchorOrdinal']) expect(Object.hasOwn(pending, key)).toBe(false);
    pending.complete({ kind: 'presentation-only', intentId: 'foreign', outcome: 'accepted', documentId: 'doc', generation: 'g', epoch: 2 });
    expect(pending.isAuthorized()).toBe(true);
    pending.complete({ kind: 'presentation-only', intentId: pending.intentId, outcome: 'accepted', documentId: 'doc', generation: 'g', epoch: 2 });
    await expect(ticket.result).resolves.toEqual({ kind: 'presentation-only', intentId: pending.intentId, outcome: 'accepted', documentId: 'doc', generation: 'g', epoch: 2 });
    expect(pending.isAuthorized()).toBe(false);
  });

  it.each(['timeout', 'superseded', 'revoked', 'closed', 'not-taken'] as const)('retires a presentation-only %s without a fabricated reveal result', async cause => {
    vi.useFakeTimers();
    let authorized = true;
    const registry = new RevealIntentRegistry({ ttlMs: 100 });
    const presentation = { section: 'document', leftPaneWidth: 388,
      origin: { route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' } } as const;
    const ticket = registry.set('uri', { kind: 'presentation-only', presentation }, () => authorized);
    const pending = cause === 'not-taken' ? undefined : registry.take('uri')!;
    if (cause === 'timeout' || cause === 'not-taken') await vi.advanceTimersByTimeAsync(100);
    if (cause === 'superseded') { registry.set('uri', { kind: 'presentation-only', presentation }); registry.clearAll(); }
    if (cause === 'closed') registry.clearAll();
    if (cause === 'revoked') authorized = false;
    pending?.complete({ kind: 'presentation-only', intentId: pending.intentId, outcome: 'accepted', documentId: 'doc', generation: 'g' });
    await expect(ticket.result).resolves.toMatchObject({ kind: 'presentation-only', outcome: cause === 'revoked' ? 'unauthorized'
      : cause === 'closed' ? 'cancelled' : cause === 'not-taken' ? 'no-view' : cause });
    expect(pending?.isAuthorized() ?? false).toBe(false);
  });
  it('revokes a consumed presentation when its exact ticket expires or is superseded', async () => {
    vi.useFakeTimers();
    const registry = new RevealIntentRegistry({ ttlMs: 100 });
    const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'title' } } as const;
    const first = registry.set('uri', { ...intent, presentation });
    const old = registry.take('uri')!;
    expect(old.isAuthorized()).toBe(true);
    const second = registry.set('uri', { ...intent, presentation: { ...presentation, leftPaneWidth: 410 } });
    expect(old.isAuthorized()).toBe(false);
    old.complete({ outcome: 'shown', anchorOrdinal: '42', requestId: 'late', documentId: 'doc', generation: 'g' });
    first.clear();
    const current = registry.take('uri')!;
    expect(current.presentation!.leftPaneWidth).toBe(410);
    expect(current.isAuthorized()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(current.isAuthorized()).toBe(false);
    await expect(first.result).resolves.toMatchObject({ outcome: 'superseded' });
    await expect(second.result).resolves.toMatchObject({ outcome: 'timeout' });
  });
  it('consumes once and resolves only on the matching delivery completion', async () => {
    const registry = new RevealIntentRegistry(); const ticket = registry.set('opaque-uri', intent);
    const delivery = registry.take('opaque-uri')!;
    expect(registry.take('opaque-uri')).toBeUndefined(); expect(ticket.taken).toBe(true);
    delivery.complete({ outcome: 'shown', anchorOrdinal: '42', requestId: 'reveal-1', documentId: 'doc', generation: 'g', epoch: 1 });
    await expect(ticket.result).resolves.toMatchObject({ outcome: 'shown', requestId: 'reveal-1' });
  });
  it('supersedes an old consumed ticket and contains its late completion', async () => {
    const registry = new RevealIntentRegistry(); const first = registry.set('uri', intent); const old = registry.take('uri')!;
    const second = registry.set('uri', intent);
    await expect(first.result).resolves.toMatchObject({ outcome: 'superseded' });
    old.complete({ outcome: 'shown', anchorOrdinal: '42', requestId: 'old', documentId: 'doc', generation: 'g' });
    registry.clear('uri'); await expect(second.result).resolves.toMatchObject({ outcome: 'no-view' });
  });
  it('bounds unopened handoffs and settles them when the registry is cleared', async () => {
    vi.useFakeTimers(); const registry = new RevealIntentRegistry({ ttlMs: 5000, maxPending: 1 });
    const first = registry.set('one', intent); const second = registry.set('two', intent);
    await expect(first.result).resolves.toMatchObject({ outcome: 'superseded' });
    await vi.advanceTimersByTimeAsync(5000);
    await expect(second.result).resolves.toMatchObject({ outcome: 'no-view' });
    expect(registry.take('two')).toBeUndefined();
  });
  it('contains observer failures and treats an unavailable grant as revoked', async () => {
    const registry = new RevealIntentRegistry();
    registry.onQueued(() => { throw new Error('observer unavailable'); });
    const ticket = registry.set('uri', intent, () => { throw new Error('grant unavailable'); });
    const delivery = registry.take('uri')!;
    expect(delivery.isAuthorized()).toBe(false);
    delivery.complete({ outcome: 'shown', anchorOrdinal: '42', requestId: 'reveal-1', documentId: 'doc', generation: 'g' });
    await expect(ticket.result).resolves.toMatchObject({ outcome: 'unauthorized' });
    expect(registry.take('uri')).toBeUndefined();
  });
  it('does not let an older opener clear a newer consumed ticket', async () => {
    const registry = new RevealIntentRegistry();
    const first = registry.set('uri', intent);
    const second = registry.set('uri', { ...intent, anchorOrdinal: '43' });
    const current = registry.take('uri')!;
    first.clear();
    await expect(first.result).resolves.toMatchObject({ outcome: 'superseded' });
    current.complete({ outcome: 'shown', anchorOrdinal: '43', requestId: 'reveal-2', documentId: 'doc', generation: 'g' });
    await expect(second.result).resolves.toMatchObject({ outcome: 'shown' });
  });
});
