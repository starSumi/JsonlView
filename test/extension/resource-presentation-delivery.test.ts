import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentController, type JsonlSessionPort } from '../../src/extension/document-controller';
import { RevealIntentRegistry } from '../../src/experimental/session-navigator/reveal-intents';
import type { DocumentSummary, ExtensionMessage } from '../../src/shared/types';

const presentation = { section: 'document', leftPaneWidth: 388, origin: { route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' } } as const;
const cleanup: Array<() => void> = [];
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose(); vi.useRealTimers(); });
function fixture() {
  let authorized = true;
  const identity = { documentId: 'doc', generation: 'g', epoch: 2 };
  const sent: ExtensionMessage[] = [];
  const registry = new RevealIntentRegistry({ ttlMs: 100 });
  const ticket = registry.set('actual-target', { kind: 'presentation-only', presentation }, () => authorized);
  const intent = registry.take('actual-target')!;
  const controller = new DocumentController({ getSummary: () => ({ snapshot: identity }) as DocumentSummary } as JsonlSessionPort,
    { postMessage: async message => { sent.push(message); return true; } });
  const adopted = controller.publishResourceNavigation(presentation, intent);
  void adopted.then(result => intent.complete(result));
  const ack = (overrides: Record<string, unknown> = {}) => ({ protocolVersion: 1, direction: 'webview-to-host', delivery: 'request',
    type: 'STUDIO_PRESENTATION_ACK', ...identity, requestId: 'accept', payload: { intentId: intent.intentId }, ...overrides });
  cleanup.push(() => { controller.dispose(); registry.clearAll(); });
  return { controller, registry, ticket, intent, adopted, identity, sent, ack, revoke: () => { authorized = false; } };
}

describe('target-bound resource presentation adoption', () => {
  it('waits beyond postMessage success for a matching live ACK and never reveals a row', async () => {
    const f = fixture(); const settled = vi.fn(); void f.ticket.result.then(settled);
    await Promise.resolve(); await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(f.sent).toMatchObject([{ type: 'OPEN_EMBEDDED_SESSIONS', documentId: 'doc', generation: 'g', epoch: 2,
      payload: { version: 1, presentation, intentId: f.intent.intentId } }]);
    for (const wrong of [{ documentId: 'foreign' }, { generation: 'foreign' }, { epoch: 3 }, { payload: { intentId: 'foreign' } }]) {
      await f.controller.handleMessage(f.ack(wrong));
      expect(f.intent.isAuthorized()).toBe(true);
    }
    await f.controller.handleMessage(f.ack());
    await expect(f.ticket.result).resolves.toMatchObject({ kind: 'presentation-only', outcome: 'accepted', documentId: 'doc', generation: 'g', epoch: 2 });
    expect(f.sent.some(message => message.type === 'REVEAL')).toBe(false);
  });

  it.each(['expiry', 'superseded', 'grant', 'generation', 'epoch', 'hidden', 'disposed'] as const)('retires %s without accepting a late ACK', async cause => {
    vi.useFakeTimers(); const f = fixture();
    if (cause === 'expiry') await vi.advanceTimersByTimeAsync(100);
    if (cause === 'superseded') f.registry.set('actual-target', { kind: 'presentation-only', presentation });
    if (cause === 'grant') f.revoke();
    if (cause === 'generation') f.identity.generation = 'new-generation';
    if (cause === 'epoch') f.identity.epoch++;
    if (cause === 'hidden') f.controller.cancelActive();
    if (cause === 'disposed') f.controller.dispose();
    await f.controller.handleMessage(f.ack());
    await expect(f.ticket.result).resolves.toMatchObject({ kind: 'presentation-only', outcome: cause === 'expiry' ? 'timeout'
      : cause === 'superseded' ? 'superseded' : cause === 'grant' ? 'unauthorized' : cause === 'generation' || cause === 'epoch' ? 'stale' : 'cancelled' });
    expect(f.sent.some(message => message.type === 'REVEAL')).toBe(false);
  });

  it('rejects malformed acceptance without consuming the valid pending adoption', async () => {
    const f = fixture();
    await f.controller.handleMessage(f.ack({ payload: { intentId: f.intent.intentId, outcome: 'shown' } }));
    expect(f.intent.isAuthorized()).toBe(true);
    await f.controller.handleMessage(f.ack());
    await expect(f.ticket.result).resolves.toMatchObject({ outcome: 'accepted' });
  });
});
