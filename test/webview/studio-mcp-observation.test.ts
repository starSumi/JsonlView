import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpsStore } from '../../src/extension/mcp/ops-store';
import { StudioMcpObservation } from '../../src/webview/features/app-shell/studio-mcp-observation';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import type { WebviewRequest } from '../../src/shared/types';

afterEach(() => vi.useRealTimers());
function fixture() {
  const messages: WebviewRequest[] = [];
  const client = new VsCodeMessageClient({ postMessage: message => { messages.push(message); } }, { documentId: 'doc', generation: 'g1', epoch: 1 });
  const observation = new StudioMcpObservation(() => { client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'snapshot' }); },
    () => { client.cancel('mcp-observation'); });
  const snapshots = () => messages.filter(message => message.type === 'STUDIO_MCP_REQUEST');
  return { observation, messages, snapshots };
}
function knownSnapshot() {
  const store = new OpsStore();
  store.observeRuntime({ lifecycleOwner: 'extension-host', runtimeState: 'ready', transport: 'none', protocolVersions: [], toolNames: [],
    limits: { maxConcurrency: 2, maxQueuedRequests: 8, budgetMs: 3000, maxInputLineBytes: 1048576, maxResponseBytes: 4194304, maxToolArgumentBytes: 32768 },
    sourceGrants: { count: 0, contentEnabledCount: 0, pathDisclosure: 'never' }, active: 0, queued: 0 });
  return store.snapshot();
}

describe('event-driven Studio MCP observation owner', () => {
  it('does not fetch while collapsed and never issues query or grant work on open or invalidation', () => {
    const f = fixture();
    f.observation.setContext('doc:g1:1', false);
    f.observation.invalidate({ version: 1, revision: 20 });
    expect(f.messages).toHaveLength(0);
    f.observation.setContext('doc:g1:1', true);
    f.observation.acceptSnapshot(new OpsStore().snapshot());
    for (const malformed of [{ version: 2, revision: 2 }, { version: 1, revision: -1 }, { version: 1, revision: 2, event: {} }]) f.observation.invalidate(malformed as never);
    expect(f.snapshots()).toHaveLength(1);
    f.observation.invalidate({ version: 1, revision: 3 });
    expect(f.snapshots()).toHaveLength(2);
    expect(f.snapshots().every(message => message.type === 'STUDIO_MCP_REQUEST' && message.payload.action === 'snapshot')).toBe(true);
    expect(f.messages.some(message => message.type === 'GET_ROWS' || message.type === 'SESSIONS_REQUEST')).toBe(false);
    f.observation.dispose();
  });

  it('coalesces invalidation bursts and resynchronizes revision gaps only with full snapshots', () => {
    const f = fixture(); const snapshot = new OpsStore().snapshot();
    f.observation.setContext('doc:g1:1', true); f.observation.acceptSnapshot(snapshot);
    f.observation.invalidate({ version: 1, revision: 4 });
    f.observation.invalidate({ version: 1, revision: 6 });
    expect(f.snapshots()).toHaveLength(2);
    f.observation.acceptSnapshot({ ...snapshot, revision: 4 });
    expect(f.snapshots()).toHaveLength(3);
    f.observation.acceptSnapshot({ ...snapshot, revision: 6 });
    f.observation.invalidate({ version: 1, revision: 5 });
    expect(f.snapshots()).toHaveLength(3);
    // A broken producer announcing a future revision cannot create a retry loop.
    f.observation.invalidate({ version: 1, revision: 100 });
    f.observation.acceptSnapshot({ ...snapshot, revision: 6 });
    f.observation.acceptSnapshot({ ...snapshot, revision: 6 });
    expect(f.snapshots()).toHaveLength(4);
    f.observation.dispose();
  });

  it('uses one timeout at observedAt plus 15 seconds and never polls even if a producer repeats a known snapshot', async () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 15));
    const f = fixture(); const snapshot = knownSnapshot();
    f.observation.setContext('doc:g1:1', true); f.observation.acceptSnapshot(snapshot);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000); expect(f.snapshots()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); expect(f.snapshots()).toHaveLength(2);
    f.observation.acceptSnapshot(snapshot);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(f.snapshots()).toHaveLength(2); expect(vi.getTimerCount()).toBe(0);
    f.observation.dispose();
  });

  it.each(['collapse', 'identity', 'dispose'] as const)('clears freshness work on %s and ignores closed invalidations', async change => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 15));
    const f = fixture(); const snapshot = knownSnapshot();
    f.observation.setContext('doc:g1:1', true); f.observation.acceptSnapshot(snapshot);
    if (change === 'collapse') f.observation.setContext('doc:g1:1', false);
    if (change === 'identity') f.observation.setContext('doc:g2:2', false);
    if (change === 'dispose') f.observation.dispose();
    expect(vi.getTimerCount()).toBe(0);
    f.observation.invalidate({ version: 1, revision: 30 });
    f.observation.acceptSnapshot(snapshot);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.snapshots()).toHaveLength(1); expect(vi.getTimerCount()).toBe(0);
    f.observation.dispose();
  });
});
