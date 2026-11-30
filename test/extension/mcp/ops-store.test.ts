import { describe, expect, it } from 'vitest';
import { OpsStore } from '../../../src/extension/mcp/ops-store';
import { isOpsSnapshot, type OpsEventInput, type OpsRuntimeObservation } from '../../../src/shared/contracts/mcp-ops';

const observation = (): OpsRuntimeObservation => ({
  lifecycleOwner: 'extension-host', runtimeState: 'ready', transport: 'stdio',
  protocolVersions: ['2026-07-28'], toolNames: ['jsonlview_query_records'],
  limits: { maxConcurrency: 2, maxQueuedRequests: 4, budgetMs: 3000, maxInputLineBytes: 1048576, maxResponseBytes: 524288, maxToolArgumentBytes: 65536 },
  sourceGrants: { count: 2, contentEnabledCount: 1, pathDisclosure: 'never' }, active: 0, queued: 0,
});
const event = (): OpsEventInput => ({ toolName: 'jsonlview_query_records', status: 'complete', durationMs: 20, bytesReturned: 12, errorCode: null });

describe('bounded memory-only Ops observation', () => {
  it('starts not-owned unknown without fabricating process health or metrics', () => {
    const store = new OpsStore();
    expect(store.snapshot()).toMatchObject({ availability: 'not-owned', runtimeState: 'unknown', lifecycleOwner: 'stdio-client', observedAt: null, recentEvents: [], activity: { p95DurationMs: null } });
    expect(isOpsSnapshot(store.snapshot())).toBe(true);
    expect(store.recordEvent(event())).toBe(false);
  });

  it('rejects unknown/private fields and free text instead of collecting or forwarding them', () => {
    const store = new OpsStore();
    expect(store.observeRuntime({ ...observation(), pid: 123 })).toBe(false);
    expect(store.observeRuntime({ ...observation(), sourceGrants: { ...observation().sourceGrants, path: 'private' } })).toBe(false);
    expect(store.observeRuntime({ ...observation(), protocolVersions: ['token=secret'] })).toBe(false);
    expect(store.observeRuntime({ ...observation(), toolNames: ['private-tool'] })).toBe(false);
    expect(store.observeRuntime(observation())).toBe(true);
    for (const key of ['arguments', 'result', 'stderr', 'nativeId', 'path', 'token', 'errorBody']) {
      expect(store.recordEvent({ ...event(), [key]: 'private' })).toBe(false);
    }
    expect(store.recordEvent({ ...event(), toolName: 'private-tool' })).toBe(false);
    expect(store.recordEvent({ ...event(), errorCode: 'private error' })).toBe(false);
    expect(store.recordEvent({ ...event(), durationMs: Number.NaN })).toBe(false);
    expect(store.recordEvent({ ...event(), bytesReturned: 16_777_217 })).toBe(false);
    expect(store.diagnostics()).not.toContain('private');
    expect(store.snapshot().recentEvents).toHaveLength(0);
  });

  it('only lifecycle-owner observations establish ready, stale remains distinct from not-owned', () => {
    let now = 1700000000000;
    const store = new OpsStore({ now: () => now });
    store.observeRuntime({ ...observation(), lifecycleOwner: 'stdio-client' });
    expect(store.snapshot()).toMatchObject({ availability: 'not-owned', runtimeState: 'unknown', observedAt: null });
    store.observeRuntime(observation());
    expect(store.snapshot()).toMatchObject({ availability: 'known', runtimeState: 'ready' });
    now += 15_001;
    expect(store.snapshot()).toMatchObject({ availability: 'stale', runtimeState: 'ready' });
    // Reading/refreshing a snapshot is not a new runtime observation.
    expect(store.snapshot().observedAt).toBe('2023-11-14T22:13:20.000Z');
    store.markUnknown();
    expect(store.snapshot()).toMatchObject({ availability: 'unknown', runtimeState: 'unknown' });
    store.observeRuntime({ ...observation(), runtimeState: 'stopped' });
    expect(store.snapshot()).toMatchObject({ availability: 'known', runtimeState: 'stopped' });
  });

  it('evicts the oldest event at 500 and pages at 100 without retaining caller aliases', () => {
    const store = new OpsStore(); store.observeRuntime(observation());
    for (let index = 0; index < 501; index++) store.recordEvent(event());
    expect(store.snapshot().recentEvents).toHaveLength(100);
    expect(store.snapshot().recentEvents[0]?.localEventId).toBe('event-501');
    expect(store.snapshot().recentEvents[99]?.localEventId).toBe('event-402');
    expect(store.eventDetail('event-1')).toBeNull();
    expect(store.eventDetail('event-2')).toMatchObject({ localEventId: 'event-2' });
    expect(store.snapshot().activity.completed).toBe(501);
    expect(store.snapshot().activity.p95DurationMs).toBe(20);
  });

  it('returns detached data and contains observer exceptions', () => {
    const store = new OpsStore(); const runtime = observation();
    store.observeRuntime(runtime); runtime.toolNames.length = 0;
    store.subscribe(() => { throw new Error('private'); });
    expect(store.recordEvent(event())).toBe(true);
    const snapshot = store.snapshot(); snapshot.toolNames.length = 0; snapshot.recentEvents[0]!.durationMs = 999;
    expect(store.snapshot().toolNames).toEqual(['jsonlview_query_records']);
    expect(store.eventDetail('event-1')?.durationMs).toBe(20);
  });

  it('copies valid schema JSON within 64KiB and clears memory on disposal', () => {
    const store = new OpsStore(); store.observeRuntime(observation());
    for (let index = 0; index < 500; index++) store.recordEvent({ ...event(), toolName: 'jsonlview_query_trajectory_slice', errorCode: 'SOURCE_NOT_AUTHORIZED' });
    const diagnostics = store.diagnostics();
    expect(Buffer.byteLength(diagnostics, 'utf8')).toBeLessThanOrEqual(65536);
    expect(isOpsSnapshot(JSON.parse(diagnostics))).toBe(true);
    store.dispose();
    expect(store.eventDetail('event-500')).toBeNull();
    expect(store.snapshot().recentEvents).toEqual([]);
    expect(store.observeRuntime(observation())).toBe(false);
    expect(store.recordEvent(event())).toBe(false);
  });
});
