import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CatalogEntity, SessionCatalogPort } from '../../src/application';
import { CatalogStore } from '../../src/experimental/session-navigator/catalog-store';
import { EmbeddedSessions, type EmbeddedSessionsPort } from '../../src/experimental/session-navigator/embedded-sessions';
import { sourceIdFor } from '../../src/experimental/session-navigator/source-config';
import type { AuthorizedSourceSetting, CatalogPageCommit } from '../../src/experimental/session-navigator/types';
import { isStudioSessionOpenPresentation, isStudioSessionsNavigationPresentation,
  type StudioSessionScope, type StudioSessionsRequest } from '../../src/shared/contracts/studio-sessions';

const setting: AuthorizedSourceSetting = { provider: 'codex', rootUri: 'file:///synthetic-codex' };
const sourceId = sourceIdFor(setting);
const scope = { provider: 'codex', sourceId, sort: 'activity' } as const;
function fixture() {
  let settings: readonly AuthorizedSourceSetting[] = [setting];
  let enabled = true;
  let disposed = false;
  let current = true;
  let generation: string | undefined = 'catalog-1';
  const entity = { sourceId, generation: 'catalog-1', nativeId: 'thread-1', kind: 'session', label: 'Synthetic session', provider: 'codex' } as CatalogEntity;
  const store = { listSources: () => [{ sourceId, generation: 'catalog-1', entityCount: 1, label: 'Synthetic source', capturedAt: '2026-11-14T00:00:00Z' }],
    getSourcePageState: () => generation === undefined ? undefined : ({ generation }), getEntity: vi.fn(() => entity),
    getChildrenPage: vi.fn(() => ({ generation: 'catalog-1', entities: [entity] })), hasChildren: () => false } as unknown as SessionCatalogPort;
  const port: EmbeddedSessionsPort = { isDisposed: () => disposed, isEnabled: () => enabled, settings: () => enabled ? settings : [], registeredSettings: () => settings,
    store: vi.fn(async () => store), status: () => undefined, checkedAt: () => undefined,
    visibleEntities: vi.fn(async rows => rows), refresh: vi.fn(async () => 'accepted' as const), loadMore: vi.fn(async () => ({ kind: 'unavailable' as const })),
    open: vi.fn(async () => 'shown'), collections: vi.fn(async (_viewId, request, _signal, current) => ({ version: 1 as const, revision: request.revision, type: 'done' as const, outcome: current() ? 'accepted' as const : 'cancelled' as const, selectedSourceId: sourceId })), enable: vi.fn(async () => { enabled = true; return true; }), attentionChanged: vi.fn() };
  const sessions = new EmbeddedSessions(port);
  sessions.attach('panel', true, true);
  const send = (request: Omit<StudioSessionsRequest, 'version' | 'revision' | 'scope'> & { type: StudioSessionsRequest['type'] }, revision = 1, requestScope: StudioSessionScope = scope) =>
    sessions.handle('panel', { version: 1, revision, scope: requestScope, ...request } as StudioSessionsRequest, new AbortController().signal, () => current);
  const attention = (revision = 1, requestScope: StudioSessionScope = scope) => send({ type: 'attention', active: true } as StudioSessionsRequest, revision, requestScope);
  return { sessions, port, store, entity, send, attention, withoutCatalogGeneration: () => { generation = undefined; },
    disable: () => { enabled = false; }, revoke: () => { settings = []; },
    configure: (next: readonly AuthorizedSourceSetting[]) => { settings = next; }, stale: () => { current = false; },
    dispose: () => { disposed = true; } };
}

describe('embedded Sessions catalog projection', () => {
  it.each(['unavailable', 'stale', 'cancelled', 'failed'] as const)('does not report a non-committed %s continuation as accepted', async outcome => {
    const f = fixture(); await f.attention();
    vi.mocked(f.port.loadMore).mockResolvedValueOnce({ kind: outcome });
    expect(await f.send({ type: 'load-more', selected: { sourceId, generation: 'catalog-1' } } as StudioSessionsRequest))
      .toMatchObject({ type: 'done', outcome });
    expect(f.port.open).not.toHaveBeenCalled();
  });

  it.each(['not-needed', 'shown', 'cancelled', 'stale', 'failed'] as const)('observes only a current committed page and truthfully maps restore %s', async outcome => {
    const f = fixture(); await f.attention();
    const receipt: CatalogPageCommit = { flightOwner: {}, sourceId, sourceEpoch: 0, fromGeneration: 'catalog-1', toGeneration: 'catalog-2',
      expectedCursor: 'page-2', nextCursor: null, fingerprint: 'stable', isCurrent: () => true };
    vi.mocked(f.port.loadMore).mockResolvedValueOnce({ kind: 'committed', receipt });
    const observed = vi.fn(async (actual: CatalogPageCommit) => { expect(actual).toBe(receipt); return outcome; });
    const reply = await f.sessions.handle('panel', { version: 1, revision: 1, scope, type: 'load-more', selected: { sourceId, generation: 'catalog-1' } },
      new AbortController().signal, () => true, undefined, current => {
        expect(current()).toBe(true); return observed;
      });
    expect(reply).toMatchObject({ outcome: outcome === 'not-needed' ? 'accepted' : outcome }); expect(observed).toHaveBeenCalledOnce();
    expect(f.port.open).not.toHaveBeenCalled();
  });

  it.each(['source-changed', 'receipt-stale', 'attention-stale'] as const)('never accepts a %s fact and exposes only actual commits for cleanup', async scenario => {
    const f = fixture(); await f.attention();
    const observed = vi.fn(async () => 'shown' as const);
    const receipt: CatalogPageCommit = { flightOwner: {}, sourceId, sourceEpoch: 0, fromGeneration: 'catalog-1', toGeneration: 'catalog-2',
      expectedCursor: 'page-2', nextCursor: null, fingerprint: 'stable', isCurrent: () => scenario !== 'receipt-stale' };
    vi.mocked(f.port.loadMore).mockImplementationOnce(async () => {
      if (scenario === 'attention-stale') await f.attention(2);
      return scenario === 'source-changed' ? { kind: 'source-changed' } : { kind: 'committed', receipt };
    });
    expect(await f.sessions.handle('panel', { version: 1, revision: 1, scope, type: 'load-more', selected: { sourceId, generation: 'catalog-1' } },
      new AbortController().signal, () => true, undefined, () => observed)).toMatchObject({ outcome: 'stale' });
    if (scenario === 'source-changed') expect(observed).not.toHaveBeenCalled();
    else expect(observed).toHaveBeenCalledExactlyOnceWith(receipt);
  });

  it('admits authorized source branch lists under a root declaration without changing exact action scopes', async () => {
    const f = fixture();
    const root = { provider: 'codex', sort: 'activity' } as const;
    await f.attention(1, root);
    expect(await f.send({ type: 'list' })).toMatchObject({ type: 'page', rows: [{ nativeId: 'thread-1' }] });
    expect(f.sessions.declaration('panel')?.scope).toEqual(root);
    expect(f.sessions.sourceIds()).toEqual(new Set());
    for (const type of ['refresh', 'enable', 'source-remove'] as const) {
      expect(await f.send({ type })).toMatchObject({ type: 'done', outcome: 'stale' });
    }
    expect(await f.send({ type: 'open', selected: { sourceId, generation: 'catalog-1', nativeId: 'thread-1' } } as StudioSessionsRequest))
      .toMatchObject({ type: 'done', outcome: 'stale' });
    expect(f.port.open).not.toHaveBeenCalled(); expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.port.collections).not.toHaveBeenCalled();
  });

  it('rejects branch pages with wrong provider, sort, revision or parent generation', async () => {
    const f = fixture(); await f.attention(1, { provider: 'codex', sort: 'activity' });
    expect(await f.send({ type: 'list' }, 1, { ...scope, provider: 'claude' })).toMatchObject({ outcome: 'stale' });
    expect(await f.send({ type: 'list' }, 1, { ...scope, sort: 'title' })).toMatchObject({ outcome: 'stale' });
    expect(await f.send({ type: 'list' }, 2)).toMatchObject({ outcome: 'stale' });
    expect(await f.send({ type: 'list', parent: { sourceId, generation: 'old', nativeId: 'thread-1' } } as StudioSessionsRequest))
      .toMatchObject({ outcome: 'stale' });
    expect(f.store.getChildrenPage).not.toHaveBeenCalled();
  });

  it('C37 admits an authorized sibling branch while retaining the selected root and exact action scope', async () => {
    const f = fixture();
    const otherSetting: AuthorizedSourceSetting = { provider: 'codex', rootUri: 'file:///synthetic-codex-other' };
    const otherId = sourceIdFor(otherSetting); const other = { ...scope, sourceId: otherId };
    f.configure([setting, otherSetting]);
    const cached = f.store.listSources()[0]!;
    vi.spyOn(f.store, 'listSources').mockReturnValue([cached, { ...cached, sourceId: otherId, label: 'Other cached source' }]);
    expect(otherId).not.toBe(sourceId);
    await f.attention(2, other);
    expect(await f.send({ type: 'list' }, 2)).toMatchObject({ type: 'page', enabled: true,
      sources: [{ sourceId }, { sourceId: otherId }],
      rows: [{ sourceId, providerId: 'codex', generation: 'catalog-1', nativeId: 'thread-1' }] });
    expect(f.store.getChildrenPage).toHaveBeenCalledExactlyOnceWith(sourceId, undefined, 'activity',
      expect.objectContaining({ limit: 200, signal: expect.any(AbortSignal) }));
    expect(f.sessions.declaration('panel')?.scope).toEqual(other);
    expect(f.sessions.sourceIds()).toEqual(new Set([otherId]));
    for (const type of ['refresh', 'enable', 'source-remove'] as const) {
      expect(await f.send({ type }, 2)).toMatchObject({ type: 'done', outcome: 'stale' });
    }
    expect(await f.send({ type: 'open', selected: { sourceId, generation: 'catalog-1', nativeId: 'thread-1' } } as StudioSessionsRequest, 2))
      .toMatchObject({ type: 'done', outcome: 'stale' });
    expect(f.port.open).not.toHaveBeenCalled(); expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.port.loadMore).not.toHaveBeenCalled(); expect(f.port.enable).not.toHaveBeenCalled(); expect(f.port.collections).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'revoked'] as const)('C37 exposes no branch rows or catalog read for %s targets', async change => {
    const f = fixture();
    const otherSetting: AuthorizedSourceSetting = { provider: 'codex', rootUri: 'file:///synthetic-codex-other' };
    const otherId = sourceIdFor(otherSetting); const other = { ...scope, sourceId: otherId };
    f.configure([setting, otherSetting]); await f.attention(2, other);
    if (change === 'revoked') f.configure([otherSetting]);
    const target = change === 'unknown' ? 'unknown-source' : sourceId;
    expect(await f.send({ type: 'list' }, 2, { ...scope, sourceId: target })).toMatchObject({ type: 'page', enabled: true, rows: [] });
    expect(f.store.getChildrenPage).not.toHaveBeenCalled(); expect(f.port.visibleEntities).not.toHaveBeenCalled();
    expect(f.sessions.declaration('panel')?.scope).toEqual(other);
    expect(f.sessions.sourceIds()).toEqual(new Set([otherId]));
    expect(f.port.open).not.toHaveBeenCalled(); expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'unregistered', 'hidden', 'disposed'] as const)('rechecks branch authorization after deferred visibility on %s', async change => {
    const f = fixture(); await f.attention(1, { provider: 'all', sort: 'activity' });
    let release!: (rows: readonly CatalogEntity[]) => void;
    vi.mocked(f.port.visibleEntities).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const read = f.send({ type: 'list' }, 1, { ...scope, provider: 'all' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    if (change === 'revoked') f.revoke();
    if (change === 'unregistered') f.port.registeredSettings = () => [];
    if (change === 'hidden') f.sessions.setPanelState('panel', true, false);
    if (change === 'disposed') f.dispose();
    release([f.entity]);
    const reply = await read;
    expect(reply).toMatchObject({ type: 'done', outcome: change === 'revoked' || change === 'unregistered' ? 'unavailable' : 'stale' });
    expect(reply).not.toHaveProperty('rows');
  });

  it('rejects a source outside the declared provider even when the source remains registered', async () => {
    const f = fixture(); await f.attention(1, { provider: 'claude', sort: 'activity' });
    expect(await f.send({ type: 'list' }, 1, { ...scope, provider: 'claude' })).toMatchObject({ type: 'page', rows: [] });
    expect(f.store.getChildrenPage).not.toHaveBeenCalled();
  });

  it('hands off a real Codex catalog cursor and reads its later page without a scan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-codex-continuity-'));
    const store = await CatalogStore.open(join(root, 'catalog.sqlite'));
    try {
      store.syncSources([setting]);
      store.replaceSnapshot(sourceId, { schemaVersion: 1, provider: 'codex', sourceId, sourceGeneration: 'scan-1',
        snapshotId: 'scan-1', capturedAt: '2026-11-18T00:00:00.000Z', redaction: 'metadata-only', truncated: false,
        entities: Array.from({ length: 205 }, (_, index) => ({
          sourceId, nativeId: 'codex-' + String(index).padStart(3, '0'), kind: 'session' as const,
          label: 'Codex session ' + String(index).padStart(3, '0'), confidence: 'source' as const,
        })), relations: [], locations: [] }, 'synthetic-codex-1');
      const first = store.getChildrenPage(sourceId, undefined, 'title', { limit: 200 });
      const cursor = first.nextCursor!;
      const second = store.getChildrenPage(sourceId, undefined, 'title', { limit: 200, cursor });
      expect(second.entities).toHaveLength(5);
      const selected = second.entities[2]!;
      const f = fixture();
      vi.mocked(f.port.store).mockResolvedValue(store);
      const viewScope = { provider: 'all', sourceId, sort: 'title' } as const;
      await f.attention(1, viewScope);
      const tree = { cursors: [null, cursor], branches: { 'provider:claude': false },
        anchor: { id: JSON.stringify(['session', 'codex', sourceId, selected.nativeId]), offset: -7 } };
      const selection = { sourceId, generation: selected.generation, nativeId: selected.nativeId };
      const request = { type: 'open', selected: selection, presentation: { leftPaneWidth: 388, tree } } as const;
      expect(isStudioSessionOpenPresentation(request.presentation)).toBe(true);
      expect(await f.send(request, 1, viewScope)).toMatchObject({ outcome: 'shown' });
      const presentation = vi.mocked(f.port.open).mock.calls[0]![3]!;
      expect(presentation).toEqual({ section: 'sessions', leftPaneWidth: 388, scope: viewScope, tree: { ...tree, selected: selection } });
      expect(isStudioSessionsNavigationPresentation(presentation)).toBe(true);
      await f.attention(2, { provider: 'all', sort: 'title' });
      const page = await f.send({ type: 'list', cursor } as StudioSessionsRequest, 2, viewScope);
      expect(page).toMatchObject({ type: 'page', rows: second.entities.map(entity => ({ nativeId: entity.nativeId })) });
      expect(f.port.refresh).not.toHaveBeenCalled();
      store.replaceSnapshot(sourceId, { schemaVersion: 1, provider: 'codex', sourceId, sourceGeneration: 'scan-2',
        snapshotId: 'scan-2', capturedAt: '2026-11-18T00:00:01.000Z', redaction: 'metadata-only', truncated: false,
        entities: [], relations: [], locations: [] }, 'synthetic-codex-2');
      expect(() => store.getChildrenPage(sourceId, undefined, 'title', { limit: 200, cursor })).toThrow('stale');
      await expect(f.send({ type: 'list', cursor } as StudioSessionsRequest, 2, viewScope)).rejects.toThrow('stale');
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects excessive or foreign continuity hints and never uses them as authorization', async () => {
    const tree = { cursors: [null], branches: {}, anchor: { id: 'row', offset: 8 } };
    expect(isStudioSessionOpenPresentation({ leftPaneWidth: 388, tree })).toBe(true);
    expect(isStudioSessionOpenPresentation({ leftPaneWidth: 388, tree: { ...tree, cursors: Array(9).fill('cursor') } })).toBe(false);
    expect(isStudioSessionOpenPresentation({ leftPaneWidth: 388, tree: { ...tree, anchor: { id: 'row', offset: Infinity } } })).toBe(false);
    expect(isStudioSessionOpenPresentation({ leftPaneWidth: 388, tree: { ...tree, labels: ['private'] } })).toBe(false);
    const f = fixture(); await f.attention();
    const selected = { sourceId, generation: 'catalog-1', nativeId: 'thread-1' };
    f.revoke();
    const request = { type: 'open', selected, presentation: { leftPaneWidth: 388, tree } } as const;
    expect(await f.send(request)).toMatchObject({ outcome: 'unavailable' });
    expect(f.port.open).not.toHaveBeenCalled();
  });

  it('renders cached pages without a scan and opens the exact catalog entity through its owner', async () => {
    const f = fixture(); await f.attention();
    expect(f.sessions.sourceIds()).toEqual(new Set([sourceId]));
    const page = await f.send({ type: 'list' });
    expect(page).toMatchObject({ type: 'page', rows: [{ nativeId: 'thread-1', label: 'Synthetic session' }] });
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(await f.send({ type: 'open', selected: { sourceId, generation: 'catalog-1', nativeId: 'thread-1' } } as StudioSessionsRequest)).toMatchObject({ outcome: 'shown' });
    expect(f.port.open).toHaveBeenCalledWith(f.entity, expect.any(Function), expect.any(AbortSignal),
      { section: 'sessions', leftPaneWidth: 272, scope: { provider: 'codex', sourceId, sort: 'activity' } });
    expect(await f.send({ type: 'open', selected: { sourceId, generation: 'old', nativeId: 'thread-1' } } as StudioSessionsRequest)).toMatchObject({ outcome: 'stale' });
    expect(f.port.open).toHaveBeenCalledTimes(1);
  });

  it.each(['inactive', 'hidden', 'detached', 'revoked', 'disposed'] as const)('stops the selected scope on %s', async change => {
    const f = fixture(); await f.attention();
    if (change === 'inactive') f.sessions.setPanelState('panel', false, true);
    if (change === 'hidden') f.sessions.setPanelState('panel', true, false);
    if (change === 'detached') f.sessions.detach('panel');
    if (change === 'revoked') f.revoke();
    if (change === 'disposed') f.dispose();
    if (change !== 'disposed') expect(f.sessions.sourceIds().size).toBe(0);
    await f.send({ type: 'refresh' });
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('rejects old revisions and a late page after a provider/source change', async () => {
    const f = fixture(); await f.attention();
    let resolveRows!: (rows: readonly CatalogEntity[]) => void;
    vi.mocked(f.port.visibleEntities).mockImplementation(() => new Promise(resolve => { resolveRows = resolve; }));
    const pending = f.send({ type: 'list' });
    await vi.waitFor(() => expect(resolveRows).toBeTypeOf('function'));
    const next = { version: 1, revision: 2, scope: { provider: 'claude', sort: 'title' }, type: 'attention', active: true } as const;
    await f.sessions.handle('panel', next, new AbortController().signal, () => true);
    resolveRows([f.entity]);
    expect(await pending).toMatchObject({ outcome: 'stale' });
    expect(await f.attention()).toMatchObject({ outcome: 'stale' });
    expect(f.sessions.sourceIds().size).toBe(0);
  });

  it('retires a hidden Consumer and its delayed page before a replacement declares revision one', async () => {
    const f = fixture(); await f.attention(7);
    let resolveRows!: (rows: readonly CatalogEntity[]) => void;
    vi.mocked(f.port.visibleEntities).mockImplementationOnce(() => new Promise(resolve => { resolveRows = resolve; }));
    const pending = f.send({ type: 'list' }, 7);
    await vi.waitFor(() => expect(resolveRows).toBeTypeOf('function'));
    f.sessions.setPanelState('panel', false, false);
    expect(f.sessions.sourceIds().size).toBe(0);
    const retired = new AbortController(); retired.abort();
    const oldAttention = { version: 1, revision: 8, scope, type: 'attention', active: true } as const;
    expect(await f.sessions.handle('panel', oldAttention, retired.signal, () => true)).toMatchObject({ outcome: 'cancelled' });
    expect(await f.sessions.handle('panel', oldAttention, new AbortController().signal, () => false)).toMatchObject({ outcome: 'cancelled' });
    // Even attention received while hidden must not restore an old polling intent on return.
    await f.attention(100);
    f.sessions.setPanelState('panel', true, true);
    expect(f.sessions.sourceIds().size).toBe(0);
    expect(await f.send({ type: 'refresh' }, 7)).toMatchObject({ outcome: 'stale' });
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(await f.attention()).toMatchObject({ outcome: 'accepted' });
    resolveRows([f.entity]);
    expect(await pending).toMatchObject({ outcome: 'stale' });
    expect(f.sessions.sourceIds()).toEqual(new Set([sourceId]));
    expect(await f.attention(0)).toMatchObject({ outcome: 'stale' });
    expect(await f.sessions.handle('panel', { ...oldAttention, revision: 1, scope: { ...scope, sort: 'title' } },
      new AbortController().signal, () => true)).toMatchObject({ outcome: 'stale' });
    expect(await f.send({ type: 'list' })).toMatchObject({ type: 'page', rows: [{ nativeId: 'thread-1' }] });
  });

  it('invalidates a delayed open guard across replacement without retiring active-only or repeated state', async () => {
    const f = fixture(); await f.attention(7);
    let settleOpen!: () => void;
    let oldCurrent!: () => boolean;
    const shown = vi.fn();
    vi.mocked(f.port.open).mockImplementationOnce(async (_entity, current) => {
      oldCurrent = current;
      await new Promise<void>(resolve => { settleOpen = resolve; });
      if (!current()) return 'stale';
      shown(); return 'shown';
    });
    const pending = f.send({ type: 'open', selected: { sourceId, generation: 'catalog-1', nativeId: 'thread-1' } } as StudioSessionsRequest, 7);
    await vi.waitFor(() => expect(settleOpen).toBeTypeOf('function'));
    f.sessions.setPanelState('panel', false, true);
    expect(oldCurrent()).toBe(false);
    f.sessions.setPanelState('panel', true, true);
    f.sessions.setPanelState('panel', true, true);
    expect(oldCurrent()).toBe(true);
    expect(f.sessions.sourceIds()).toEqual(new Set([sourceId]));
    f.sessions.setPanelState('panel', false, false);
    f.sessions.setPanelState('panel', true, true);
    expect(f.sessions.sourceIds().size).toBe(0);
    await f.attention();
    expect(oldCurrent()).toBe(false);
    settleOpen();
    expect(await pending).toMatchObject({ outcome: 'stale' });
    expect(shown).not.toHaveBeenCalled();
    expect(await f.send({ type: 'open', selected: { sourceId, generation: 'catalog-1', nativeId: 'thread-1' } } as StudioSessionsRequest)).toMatchObject({ outcome: 'shown' });
  });

  it('routes refresh, load more, connect and sorting to existing owners', async () => {
    const f = fixture(); await f.attention();
    await f.send({ type: 'refresh' });
    await f.send({ type: 'load-more', selected: { sourceId, generation: 'catalog-1' } } as StudioSessionsRequest);
    await f.send({ type: 'connect', providerId: 'codex', operationId: 'op-1' } as StudioSessionsRequest);
    expect(f.port.refresh).toHaveBeenCalledWith('panel', sourceId);
    expect(f.port.loadMore).toHaveBeenCalledWith(expect.objectContaining({ sourceId, generation: 'catalog-1' }));
    expect(f.port.collections).toHaveBeenCalledWith('panel', expect.objectContaining({ type: 'connect', providerId: 'codex', operationId: 'op-1' }), expect.any(AbortSignal), expect.any(Function));
    await f.send({ type: 'list' });
    expect(f.store.getChildrenPage).toHaveBeenCalledWith(sourceId, undefined, 'activity', expect.objectContaining({ limit: 200 }));
  });

  it('shows only registered source metadata while disabled without opening or scanning the catalog', async () => {
    const f = fixture(); f.disable(); await f.attention();
    const page = await f.send({ type: 'list' });
    expect(page).toMatchObject({ type: 'page', enabled: false, sources: [{ sourceId, provider: 'codex', status: 'unscanned' }], rows: [] });
    expect(f.port.store).not.toHaveBeenCalled();
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.sessions.sourceIds()).toEqual(new Set([sourceId]));
  });

  it('does not return detected providers when the selected authorized source has no catalog generation yet', async () => {
    const f = fixture(); f.withoutCatalogGeneration();
    const selectedScope: StudioSessionScope = { provider: 'all', sourceId, sort: 'activity' };
    await f.attention(1, selectedScope);

    expect(await f.send({ type: 'list' }, 1, selectedScope)).toMatchObject({
      type: 'page', enabled: true, rows: [],
    });
    expect(await f.send({ type: 'list' }, 1, selectedScope)).not.toHaveProperty('detectedProviders');
    expect(f.port.store).toHaveBeenCalled();
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('returns the confirmed source identity from explicit connect without scanning while disabled', async () => {
    const f = fixture(); f.disable(); await f.attention();
    expect(await f.send({ type: 'connect', providerId: 'codex', operationId: 'op-1' } as StudioSessionsRequest)).toMatchObject({ type: 'done', outcome: 'accepted', selectedSourceId: sourceId });
    expect(f.port.collections).toHaveBeenCalledWith('panel', expect.objectContaining({ type: 'connect', providerId: 'codex', operationId: 'op-1' }), expect.any(AbortSignal), expect.any(Function));
    expect(f.port.store).not.toHaveBeenCalled();
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('rejects a stale revision Connect until the new revision declares active attention', async () => {
    const f = fixture();
    const scope: StudioSessionScope = { provider: 'all', sort: 'activity' };
    await f.attention(1, scope);
    const claude = { provider: 'claude' as const, rootUri: 'file:///synthetic-claude' };
    f.configure([setting, claude]);
    const claudeSourceId = sourceIdFor(claude);

    expect(await f.send({ type: 'connect', providerId: 'codex', operationId: 'op-1' } as StudioSessionsRequest, 2, scope)).toMatchObject({
      type: 'done', outcome: 'stale',
    });
    expect(f.port.collections).not.toHaveBeenCalled();

    expect(await f.attention(2, scope)).toMatchObject({ type: 'done', outcome: 'accepted' });
    vi.mocked(f.port.collections!).mockResolvedValueOnce({ version: 1, revision: 2, type: 'done', outcome: 'accepted', selectedSourceId: claudeSourceId });
    expect(await f.send({ type: 'connect', providerId: 'codex', operationId: 'op-1' } as StudioSessionsRequest, 2, scope)).toMatchObject({
      type: 'done', outcome: 'accepted', selectedSourceId: claudeSourceId,
    });
    expect(f.port.collections).toHaveBeenCalledOnce();
    expect(f.port.store).not.toHaveBeenCalled();
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('does not list after authorization completes for a stale consumer', async () => {
    const f = fixture();
    const scope: StudioSessionScope = { provider: 'all', sort: 'activity' };
    await f.attention(1, scope);
    const claude = { provider: 'claude' as const, rootUri: 'file:///synthetic-claude' };
    f.configure([setting, claude]);
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_viewId, request, _signal, current) => { f.stale(); return { version: 1, revision: request.revision, type: 'done', outcome: current() ? 'accepted' : 'cancelled' }; });

    expect(await f.send({ type: 'connect', providerId: 'codex', operationId: 'op-1' } as StudioSessionsRequest, 1, scope)).toMatchObject({
      type: 'done', outcome: 'cancelled',
    });
    expect(f.port.store).not.toHaveBeenCalled();
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('keeps the selected source visible inside the bounded 200-source metadata window', async () => {
    const f = fixture();
    const settings = Array.from({ length: 201 }, (_, index) => ({ provider: 'codex' as const, rootUri: `file:///synthetic-codex-${index}` }));
    f.configure(settings); f.disable();
    const selectedSourceId = sourceIdFor(settings.at(-1)!);
    const targetScope = { provider: 'all', sourceId: selectedSourceId, sort: 'activity' } as const;
    await f.sessions.handle('panel', { version: 1, revision: 2, scope: targetScope, type: 'attention', active: true },
      new AbortController().signal, () => true);
    const page = await f.sessions.handle('panel', { version: 1, revision: 2, scope: targetScope, type: 'list' },
      new AbortController().signal, () => true);
    expect(page).toMatchObject({ type: 'page', enabled: false, rows: [] });
    if (page.type !== 'page') throw new Error('Expected disabled source metadata.');
    expect(page.sources).toHaveLength(200);
    expect(page.sources[0]?.sourceId).toBe(selectedSourceId);
    expect(f.port.store).not.toHaveBeenCalled();
  });
});
