import { describe, expect, it } from 'vitest';
import {
  createStudioWorkspaceTabState, persistStudioWorkspaceTabs, reduceStudioWorkspaceTabs,
  STANDALONE_DEFAULT_WORKSPACES, STANDALONE_WORKSPACE_ROUTES, STUDIO_WORKSPACE_ROUTES,
  type StudioWorkspaceRoute, type StudioWorkspaceTabAction, type StudioWorkspaceTabConfig,
  type StudioWorkspaceTabState,
} from '../../src/webview/features/app-shell/studio-workspace-state';

const workbench: StudioWorkspaceTabConfig = Object.freeze({
  available: STANDALONE_WORKSPACE_ROUTES, defaults: STANDALONE_DEFAULT_WORKSPACES, initial: 'sessions',
});
const native: StudioWorkspaceTabConfig = Object.freeze({
  available: STUDIO_WORKSPACE_ROUTES,
  defaults: Object.freeze(['sessions', 'collections', 'previews', 'document'] as const), initial: 'document',
});
const configurations = [{ name: 'native ten', config: native }, { name: 'workbench six with four defaults', config: workbench }];

function state(opened: readonly StudioWorkspaceRoute[] = STANDALONE_DEFAULT_WORKSPACES,
  active: StudioWorkspaceRoute | null = 'collections', pinned: readonly StudioWorkspaceRoute[] = []) {
  return createStudioWorkspaceTabState(workbench, { version: 1, opened, active, pinned });
}

function act(current: StudioWorkspaceTabState, action: StudioWorkspaceTabAction, config = workbench) {
  const frozen = Object.freeze({ ...current, opened: Object.freeze([...current.opened]),
    pinned: Object.freeze([...current.pinned]), closed: Object.freeze([...current.closed]) });
  const result = reduceStudioWorkspaceTabs(frozen, Object.freeze({ ...action }), config);
  expect(frozen).toEqual(current);
  return result;
}

function assertInvariants(value: StudioWorkspaceTabState, config: StudioWorkspaceTabConfig) {
  expect(Object.keys(value).sort()).toEqual(['active', 'closed', 'opened', 'pinned', 'version']);
  expect(value.version).toBe(1);
  for (const routes of [value.opened, value.pinned, value.closed]) {
    expect(new Set(routes).size).toBe(routes.length);
    expect(routes.length).toBeLessThanOrEqual(config.available.length);
    expect(routes.every(route => config.available.includes(route))).toBe(true);
  }
  expect(value.opened.slice(0, value.pinned.length)).toEqual(value.pinned);
  expect(value.active === null || value.opened.includes(value.active)).toBe(true);
  expect(value.closed.some(route => value.opened.includes(route))).toBe(false);
}

describe('shared Studio tab state: restoration and presentation boundary', () => {
  it.each(configurations)('distinguishes first-run defaults from intentional empty $name state', ({ config }) => {
    expect(createStudioWorkspaceTabState(config)).toEqual({ version: 1,
      opened: config.defaults, pinned: [], active: config.initial, closed: [] });
    expect(createStudioWorkspaceTabState(config, { version: 1, opened: [], active: null, pinned: [] }))
      .toEqual({ version: 1, opened: [], pinned: [], active: null, closed: [] });
  });

  it.each([undefined, null, false, 1, 'sessions', [], { version: 2, opened: [] },
    { version: 1, opened: 'sessions' }, { opened: [] }])('uses defaults for invalid saved shape %j', saved => {
    expect(createStudioWorkspaceTabState(native, saved)).toEqual(createStudioWorkspaceTabState(native));
  });

  it('filters unknown IDs, duplicates and authority-shaped fields while preserving valid visual order', () => {
    const restored = createStudioWorkspaceTabState(native, { version: 1,
      opened: ['query', null, 'collections', 'query', { route: 'document' }, 4, 'unknown', 'mcp'],
      pinned: ['mcp', 'query', 'document', 'unknown'], active: 'collections',
      closed: ['document'], sourceId: 'synthetic-source', grant: true, draft: 'synthetic-draft' });
    expect(restored).toEqual({ version: 1, opened: ['query', 'mcp', 'collections'],
      pinned: ['query', 'mcp'], active: 'collections', closed: [] });
    assertInvariants(restored, native);
  });

  it.each(['query', 'document', 'history'] as const)
    ('excludes native-only %s from every restored workbench field and activation', route => {
      const restored = createStudioWorkspaceTabState(workbench, { version: 1,
        opened: [route, 'previews', 'collections', route], pinned: [route], active: route, closed: [route] });
      expect(restored).toEqual({ version: 1, opened: ['previews', 'collections'],
        pinned: [], active: 'previews', closed: [] });
      expect(act(restored, { type: 'activate', route })).toEqual(restored);
    });

  it.each(['mcp', 'diagnostics'] as const)('restores and activates the shared %s resource in standalone Studio', route => {
    const restored = createStudioWorkspaceTabState(workbench, { version: 1,
      opened: ['sessions', route], pinned: [route], active: route, closed: [] });
    expect(restored.active).toBe(route);
    expect(restored.opened).toContain(route);
    expect(restored.pinned).toContain(route);
    expect(act(createStudioWorkspaceTabState(workbench), { type: 'activate', route }).active).toBe(route);
  });

  it('keeps a valid closed subset instead of restoring the four first-run tabs', () => {
    expect(createStudioWorkspaceTabState(native, { version: 1, opened: ['query'],
      pinned: 'query', active: { route: 'query' } }))
      .toEqual({ version: 1, opened: ['query'], pinned: [], active: 'query', closed: [] });
  });

  it.each(configurations)('round-trips reordered pins and excludes close history in $name persistence', ({ config }) => {
    let current = createStudioWorkspaceTabState(config, { version: 1,
      opened: ['import', 'previews', 'sessions', 'collections'], pinned: ['previews'], active: 'collections' });
    current = act(current, { type: 'close', route: 'import', mode: 'current' }, config);
    expect(current.closed).toEqual(['import']);
    const saved = persistStudioWorkspaceTabs(current);
    expect(saved).toEqual({ version: 1, opened: ['previews', 'sessions', 'collections'],
      pinned: ['previews'], active: 'collections' });
    expect(Object.keys(saved).sort()).toEqual(['active', 'opened', 'pinned', 'version']);
    const restored = createStudioWorkspaceTabState(config, JSON.parse(JSON.stringify(saved)));
    expect(restored).toEqual({ ...saved, closed: [] });
    expect(createStudioWorkspaceTabState(config, persistStudioWorkspaceTabs(restored))).toEqual(restored);
  });
});

describe('shared Studio tab state: close eligibility and active successors', () => {
  it.each([
    { active: 'sessions', closing: 'sessions', next: 'collections' },
    { active: 'collections', closing: 'collections', next: 'previews' },
    { active: 'import', closing: 'import', next: 'previews' },
    { active: 'collections', closing: 'previews', next: 'collections' },
  ] as const)('closing $closing while $active is active selects $next', ({ active, closing, next }) => {
    const result = act(state(undefined, active), { type: 'close', route: closing, mode: 'current' });
    expect(result.opened).toEqual(STANDALONE_DEFAULT_WORKSPACES.filter(route => route !== closing));
    expect(result.active).toBe(next);
    expect(result.closed).toEqual([closing]);
  });

  it('closes the last ordinary page into a persistable empty workspace', () => {
    const empty = act(state(['import'], 'import'), { type: 'close', route: 'import', mode: 'current' });
    expect(empty).toEqual({ version: 1, opened: [], pinned: [], active: null, closed: ['import'] });
    expect(createStudioWorkspaceTabState(workbench, persistStudioWorkspaceTabs(empty)))
      .toEqual({ ...empty, closed: [] });
  });

  it.each([
    { mode: 'others', target: 'sessions', active: 'import', pins: ['sessions', 'collections'],
      opened: ['sessions', 'collections'], next: 'sessions' },
    { mode: 'left', target: 'previews', active: 'collections', pins: ['sessions'],
      opened: ['sessions', 'previews', 'import'], next: 'previews' },
    { mode: 'left', target: 'previews', active: 'import', pins: ['sessions'],
      opened: ['sessions', 'previews', 'import'], next: 'import' },
    { mode: 'right', target: 'collections', active: 'previews', pins: ['sessions'],
      opened: ['sessions', 'collections'], next: 'collections' },
  ] as const)('close $mode uses inactive context $target while active is $active', row => {
    const result = act(state(undefined, row.active, row.pins), { type: 'close', route: row.target, mode: row.mode });
    expect(result.opened).toEqual(row.opened);
    expect(result.active).toBe(row.next);
    expect(result.pinned).toEqual(row.pins);
  });

  it('uses reordered visual positions for left and right close ranges', () => {
    const reordered = state(['import', 'previews', 'collections', 'sessions'], 'collections');
    expect(act(reordered, { type: 'close', route: 'previews', mode: 'left' }).opened)
      .toEqual(['previews', 'collections', 'sessions']);
    expect(act(reordered, { type: 'close', route: 'previews', mode: 'right' }))
      .toMatchObject({ opened: ['import', 'previews'], active: 'previews' });
  });

  it.each([
    { type: 'close', route: 'sessions', mode: 'left' },
    { type: 'close', route: 'import', mode: 'right' },
    { type: 'close', route: 'document', mode: 'others' },
    { type: 'close', route: null, mode: 'left' },
  ] as const)('leaves boundary and stale close targets harmless: %j', action => {
    const current = state();
    expect(act(current, action)).toEqual(current);
  });

  it('protects pins for direct close, bulk close and repeated close-all', () => {
    const current = state(undefined, 'import', ['sessions', 'collections']);
    expect(act(current, { type: 'close', route: 'sessions', mode: 'current' })).toEqual(current);
    const remaining = act(current, { type: 'close', route: null, mode: 'all' });
    expect(remaining).toMatchObject({ opened: ['sessions', 'collections'],
      pinned: ['sessions', 'collections'], active: 'collections' });
    expect(act(remaining, { type: 'close', route: null, mode: 'all' })).toEqual(remaining);
    const allPinned = state(undefined, 'import', STANDALONE_WORKSPACE_ROUTES);
    expect(act(allPinned, { type: 'close', route: null, mode: 'all' })).toEqual(allPinned);
  });
});

describe('shared Studio tab state: pin partitions, moves and recent close history', () => {
  it('pins and unpins by stable partition without changing active or duplicating routes', () => {
    let current = act(state(undefined, 'collections'), { type: 'pin', route: 'previews' });
    expect(current).toMatchObject({ opened: ['previews', 'sessions', 'collections', 'import'],
      pinned: ['previews'], active: 'collections' });
    current = act(current, { type: 'pin', route: 'import' });
    expect(current.opened).toEqual(['previews', 'import', 'sessions', 'collections']);
    current = act(current, { type: 'pin', route: 'previews' });
    expect(current).toMatchObject({ opened: ['import', 'previews', 'sessions', 'collections'],
      pinned: ['import'], active: 'collections' });
    expect(act(current, { type: 'close', route: 'previews', mode: 'current' }).opened)
      .toEqual(['import', 'sessions', 'collections']);
  });

  it('moves before a route within each partition and preserves active', () => {
    const current = state(undefined, 'import', ['sessions', 'collections']);
    expect(act(current, { type: 'move', route: 'collections', before: 'sessions' }))
      .toMatchObject({ opened: ['collections', 'sessions', 'previews', 'import'],
        pinned: ['collections', 'sessions'], active: 'import' });
    const moved = act(current, { type: 'move', route: 'import', before: 'previews' });
    expect(moved.opened).toEqual(['sessions', 'collections', 'import', 'previews']);
    expect(act(moved, { type: 'moveBy', route: 'import', delta: 1 })).toEqual(current);
  });

  it('moves a source before a later target without placing it after that target', () => {
    expect(act(state(), { type: 'move', route: 'sessions', before: 'import' }).opened)
      .toEqual(['collections', 'previews', 'sessions', 'import']);
  });

  it.each([
    { type: 'move', route: 'sessions', before: 'previews' },
    { type: 'moveBy', route: 'collections', delta: 1 },
    { type: 'moveBy', route: 'previews', delta: -1 },
    { type: 'move', route: 'previews', before: 'previews' },
    { type: 'move', route: 'import', before: 'document' },
    { type: 'moveBy', route: 'document', delta: 1 },
    { type: 'moveBy', route: 'sessions', delta: -1 },
    { type: 'moveBy', route: 'import', delta: 1 },
    { type: 'moveBy', route: 'import', delta: 0.5 },
    { type: 'moveBy', route: 'import', delta: Number.NaN },
    { type: 'moveBy', route: 'import', delta: Number.POSITIVE_INFINITY },
    { type: 'pin', route: 'document' },
  ] as const)('rejects cross-partition, stale and invalid moves without mutation: %j', action => {
    const current = state(undefined, 'import', ['sessions', 'collections']);
    expect(act(current, action)).toEqual(current);
  });

  it('reopens the removed active first, then reverse-recorded bulk targets in visual order', () => {
    let current = act(state(), { type: 'close', route: null, mode: 'all' });
    expect(current).toMatchObject({ opened: [], active: null,
      closed: ['import', 'previews', 'sessions', 'collections'] });
    const reopened: StudioWorkspaceRoute[] = [];
    for (const expected of ['collections', 'sessions', 'previews', 'import'] as const) {
      current = act(current, { type: 'reopen' });
      reopened.push(expected);
      expect(current).toMatchObject({ opened: reopened, active: expected, pinned: [] });
    }
    expect(current.closed).toEqual([]);
    expect(act(current, { type: 'reopen' })).toEqual(current);
  });

  it('reopens direct closes in LIFO order, appending instead of restoring an original position', () => {
    let current = act(state(), { type: 'close', route: 'collections', mode: 'current' });
    current = act(current, { type: 'close', route: 'sessions', mode: 'current' });
    expect(current.closed).toEqual(['collections', 'sessions']);
    current = act(current, { type: 'reopen' });
    expect(current).toMatchObject({ opened: ['previews', 'import', 'sessions'], active: 'sessions', pinned: [] });
    current = act(current, { type: 'reopen' });
    expect(current.opened).toEqual(['previews', 'import', 'sessions', 'collections']);
  });

  it('opens a recently closed route once and removes its obsolete reopen eligibility', () => {
    const closed = act(state(), { type: 'close', route: 'collections', mode: 'current' });
    const opened = act(closed, { type: 'activate', route: 'collections' });
    expect(opened).toMatchObject({ opened: ['sessions', 'previews', 'import', 'collections'],
      active: 'collections', closed: [] });
    expect(act(opened, { type: 'activate', route: 'collections' })).toEqual(opened);
    expect(act(opened, { type: 'reopen' })).toEqual(opened);
  });

  it('deduplicates an already-open pinned route when a stale close-history entry is reopened', () => {
    const current = { ...state(undefined, 'import', ['sessions']), closed: ['sessions'] as const };
    expect(act(current, { type: 'reopen' })).toEqual({ ...current, active: 'sessions', closed: [] });
  });

  it('reopens an unpinned page after its former pin was explicitly removed and closed', () => {
    let current = state(undefined, 'collections', ['sessions']);
    current = act(current, { type: 'pin', route: 'sessions' });
    current = act(current, { type: 'close', route: 'sessions', mode: 'current' });
    expect(act(current, { type: 'reopen' }))
      .toMatchObject({ opened: ['collections', 'previews', 'import', 'sessions'], pinned: [], active: 'sessions' });
  });
});

describe('shared Studio tab state: bounded deterministic action sequences', () => {
  it.each(configurations)('preserves invariants and inputs through repeated $name close/reopen cycles', ({ config }) => {
    let current = createStudioWorkspaceTabState(config, { version: 1, opened: [], active: null });
    const actions: StudioWorkspaceTabAction[] = [
      ...config.available.map(route => ({ type: 'activate' as const, route })),
      { type: 'pin', route: 'sessions' }, { type: 'pin', route: 'previews' },
      { type: 'moveBy', route: 'previews', delta: -1 },
      { type: 'close', route: 'collections', mode: 'others' }, { type: 'reopen' },
      { type: 'activate', route: 'import' }, { type: 'close', route: 'collections', mode: 'right' },
      { type: 'reopen' }, { type: 'pin', route: 'sessions' },
      { type: 'close', route: null, mode: 'all' },
      ...config.available.map(() => ({ type: 'reopen' as const })),
    ];
    for (let cycle = 0; cycle < 3; cycle++) {
      for (const action of actions) {
        current = act(current, action, config);
        assertInvariants(current, config);
        const saved = persistStudioWorkspaceTabs(current);
        expect(createStudioWorkspaceTabState(config, saved)).toEqual({ ...current, closed: [] });
      }
    }
  });
});
