import { describe, expect, it, vi } from 'vitest';
import type { DocumentSummary, RowFilter, WebviewRequest } from '../../src/shared/types';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import { RowQueryController } from '../../src/webview/row-query-controller';
import { createInitialState, workspaceReducer, type WorkspaceAction, type WorkspaceState } from '../../src/webview/state';
import { fallbackColumns } from '../../src/webview/views';
import { addQueryHistory, type QueryDraftOwner } from '../../src/webview/features/record-query';
import { currentQueryWorkbenchOwner, submitQueryWorkbench, type OwnedQueryHistoryDraft } from '../../src/webview/features/app-shell/query-workbench';
import { useQueryWorkbenchDraft } from '../../src/webview/features/app-shell/use-query-workbench-draft';

const hookHost = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
// Reuse the existing controlled-hook pattern; this does not claim mounted DOM behavior.
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useCallback: <T,>(callback: T) => callback,
  useState: <T,>(initial?: T | (() => T)) => {
    const slot = hookHost.cursor++;
    if (!(slot in hookHost.slots)) hookHost.slots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [hookHost.slots[slot] as T, (next: T | ((previous: T) => T)) => {
      const previous = hookHost.slots[slot] as T;
      hookHost.slots[slot] = typeof next === 'function' ? (next as (value: T) => T)(previous) : next;
    }] as const;
  },
  useRef: <T,>(initial: T) => {
    const slot = hookHost.cursor++;
    hookHost.slots[slot] ??= { current: initial };
    return hookHost.slots[slot] as { current: T };
  },
}));

const ownerA: QueryDraftOwner = { startupId: 'attachment-A', documentId: 'document-A', generation: 'generation-A', epoch: 3 };
const ownerB: QueryDraftOwner = { startupId: 'attachment-B', documentId: 'document-B', generation: 'generation-B', epoch: 4 };
const filterA: RowFilter = { columnId: 'actor', source: 'profile', operator: 'eq', value: 'assistant' };
const historyA = addQueryHistory([], 'text("error")', [filterA], 'template')[0]!;
const stagedA: OwnedQueryHistoryDraft = { owner: ownerA, entry: historyA };
const filterB: RowFilter = { ...filterA, value: 'user' };
const historyB = addQueryHistory([], 'text("warning")', [filterB], 'template')[0]!;

function summary(owner: QueryDraftOwner): DocumentSummary {
  return { snapshot: { documentId: owner.documentId, generation: owner.generation,
    ...(owner.epoch === undefined ? {} : { epoch: owner.epoch }),
    uri: 'file:///synthetic.jsonl', scheme: 'file', sizeBytes: '20', mtimeMs: 0,
    prefixFingerprint: 'synthetic', observedAt: '2026-11-21T00:00:00Z' },
  profileId: 'generic', profileSuggestions: [], indexedBytes: '20', indexedRecords: '1',
  validRecords: '1', problemRecords: '0', indexingComplete: true };
}

/** The production submission adapter drives the real row controller, client and reducer. */
function reader() {
  let state: WorkspaceState = { ...createInitialState({ query: 'accepted text', sortOffset: '40', sortPage: '3' }),
    summary: summary(ownerA) };
  let owner: QueryDraftOwner | undefined = ownerA;
  let active = true;
  const sent: WebviewRequest[] = [];
  const actions: WorkspaceAction[] = [];
  const client = new VsCodeMessageClient({ postMessage(message) { sent.push(message); } }, ownerA);
  const controller = new RowQueryController({ client,
    getContext: () => ({ workspace: state, session: client.session, invalidationReason: state.invalidationReason,
      indexingComplete: true, followMode: false, ...(owner === undefined ? {} : { draftOwner: owner }), draftOwnerActive: active }),
    dispatch(action) { actions.push(action); state = workspaceReducer(state, action); },
    cancelReadRequests() {}, onPageInputChange() {}, fallbackColumns,
  }, state, 20);
  const recordHistory = vi.fn();
  const submit = (renderedOwner: QueryDraftOwner | undefined, historyDraft?: OwnedQueryHistoryDraft,
    options: { templateQuery?: string; mode?: 'text' | 'template'; filters?: readonly RowFilter[] } = {}) => submitQueryWorkbench({
    renderedOwner, currentOwner: owner, historyDraft, controller, recordHistory,
    requestRows: query => { controller.requestRows({ query }); }, ...options,
  });
  return { client, controller, sent, actions, recordHistory, submit, get state() { return state; },
    hide() { active = false; }, resume() { active = true; },
    invalidate() { owner = undefined; state = { ...state, invalidationReason: 'replace' }; },
    replace() {
      owner = ownerB;
      client.setSession(ownerB);
      state = { ...state, summary: summary(ownerB), invalidationReason: undefined };
    },
  };
}

describe('Query workbench submission ownership', () => {
  it('rejects the render-to-client identity gap and synchronous retirement before React commits', () => {
    const context = { startupId: ownerA.startupId, summary: summary(ownerA), session: ownerA, readable: true, current: true };
    expect(currentQueryWorkbenchOwner(context)).toEqual(ownerA);
    expect(currentQueryWorkbenchOwner({ ...context, session: ownerB })).toBeUndefined();
    expect(currentQueryWorkbenchOwner({ ...context, readable: false })).toBeUndefined();
    expect(currentQueryWorkbenchOwner({ ...context, current: false })).toBeUndefined();
    expect(currentQueryWorkbenchOwner({ ...context, summary: undefined })).toBeUndefined();
  });

  it('rejects A history after invalidation and replacement before touching B state or requests', () => {
    const h = reader();
    h.invalidate();
    const invalidated = h.state;
    expect(h.submit(ownerA, stagedA)).toBe(false);
    expect(h.state).toBe(invalidated);
    h.replace();
    const replacement = h.state;
    expect(h.submit(ownerA, stagedA)).toBe(false);
    expect(h.submit(ownerB, stagedA)).toBe(false);
    expect(h.state).toBe(replacement);
    expect(h.controller.query).toBe('accepted text');
    expect(h.controller.queryMode).toBe('text');
    expect(h.controller.filters).toEqual([]);
    expect(h.actions).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(h.recordHistory).not.toHaveBeenCalled();
  });

  it('keeps a same-owner staged entry while hidden and applies it only on one explicit active Run', () => {
    const h = reader();
    h.hide();
    const retained = h.state;
    expect(h.submit(ownerA, stagedA)).toBe(false);
    expect(h.state).toBe(retained);
    expect(h.sent).toEqual([]);
    expect(h.recordHistory).not.toHaveBeenCalled();
    h.resume();
    expect(h.sent).toEqual([]);
    expect(h.submit(ownerA, stagedA)).toBe(true);
    expect(h.controller.queryMode).toBe('template');
    expect(h.controller.filters).toEqual([filterA]);
    expect(h.recordHistory).toHaveBeenCalledOnce();
    expect(h.sent.filter(message => message.type === 'GET_ROWS')).toHaveLength(1);
    expect(h.sent.filter(message => message.type === 'CANCEL')).toEqual([]);
    expect(h.submit(ownerA, stagedA)).toBe(false);
    expect(h.recordHistory).toHaveBeenCalledOnce();
    expect(h.sent.filter(message => message.type === 'GET_ROWS')).toHaveLength(1);
  });

  it('preserves accepted paging, filters and history when template validation fails', () => {
    const h = reader();
    const accepted = h.state;
    expect(h.submit(ownerA, undefined, { templateQuery: 'text("")', mode: 'template', filters: [filterA] })).toBe(false);
    expect(h.state).toBe(accepted);
    expect(h.controller.filters).toEqual([]);
    expect(h.controller.queryMode).toBe('text');
    expect(h.actions).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(h.recordHistory).not.toHaveBeenCalled();
  });

  it('submits an edited literal text draft and its current filter selection instead of hidden history values', () => {
    const h = reader();
    const selected: OwnedQueryHistoryDraft = { owner: ownerA, entry: historyA };
    expect(h.sent).toEqual([]);
    expect(h.submit(ownerA, selected, { templateQuery: 'text("literal")', mode: 'text', filters: [] })).toBe(true);
    expect(h.controller.query).toBe('text("literal")');
    expect(h.controller.queryMode).toBe('text');
    expect(h.controller.filters).toEqual([]);
    expect(h.sent.find(message => message.type === 'GET_ROWS')?.payload).toMatchObject({
      predicate: { op: 'text_search', value: 'text("literal")', caseSensitive: false },
    });
  });
});

function draftHook() {
  hookHost.cursor = 0;
  hookHost.slots = [];
  let currentOwner: QueryDraftOwner | undefined = ownerA;
  let active = true;
  let query = 'accepted text';
  let queryMode: 'text' | 'template' = 'text';
  let filters: readonly RowFilter[] = [];
  const stage = vi.fn((nextQuery: string, nextFilters: readonly RowFilter[] | undefined,
    nextMode: 'text' | 'template', _owner: QueryDraftOwner | undefined) => {
    query = nextQuery; queryMode = nextMode; filters = nextFilters ?? filters;
    return true;
  });
  const controller = { get query() { return query; }, get queryMode() { return queryMode; },
    get filters() { return filters; }, stageQueryDraft: stage, clearQuery: vi.fn(() => undefined) };
  const requestRows = vi.fn<(query: string) => void>();
  const render = () => {
    hookHost.cursor = 0;
    return useQueryWorkbenchDraft({ owner: currentOwner, active, currentOwner: () => currentOwner,
      controller, requestRows, showTable: () => undefined });
  };
  return { render, stage, requestRows, controller,
    replace: (owner: QueryDraftOwner | undefined) => { currentOwner = owner; return render(); },
    setLiveOwner: (owner: QueryDraftOwner | undefined) => { currentOwner = owner; },
    setActive: (next: boolean) => { active = next; return render(); },
  };
}

describe('shared Query draft hook callback ownership', () => {
  it('clears generation history through its owner while retaining a newer reader draft without execution', () => {
    const f = draftHook();
    f.render().selectHistory(historyA);
    f.render().run();
    expect(f.render().history).toHaveLength(1);
    f.replace(ownerB).selectHistory(historyB);
    f.stage.mockClear(); f.requestRows.mockClear();
    f.render().clearHistory();
    const b = f.render();
    expect(b.history).toEqual([]);
    expect(b.filters).toEqual([filterB]);
    expect(f.stage).not.toHaveBeenCalled();
    expect(f.requestRows).not.toHaveBeenCalled();
    b.run();
    expect(f.stage).toHaveBeenLastCalledWith(historyB.query, [filterB], 'template', ownerB);
    expect(f.render().history[0]).toMatchObject({ query: historyB.query });
  });

  it.each(['selection', 'run', 'edit', 'retire'] as const)('keeps B staged after a delayed A %s callback', action => {
    const f = draftHook();
    const a = f.render();
    a.selectHistory(historyA);
    let b = f.replace(ownerB);
    b.selectHistory(historyB);
    b = f.render();
    if (action === 'selection') a.selectHistory(historyA, ownerA);
    else if (action === 'run') a.run(undefined, undefined, ownerA);
    else if (action === 'edit') a.draftChanged();
    else a.retire();
    expect(f.stage).not.toHaveBeenCalled();
    expect(f.requestRows).not.toHaveBeenCalled();
    expect(f.controller.query).toBe('accepted text');
    b = f.render();
    expect(b.filters).toEqual([filterB]);
    b.run();
    expect(f.stage).toHaveBeenCalledOnce();
    expect(f.stage).toHaveBeenLastCalledWith(historyB.query, [filterB], 'template', ownerB);
    expect(f.requestRows).toHaveBeenCalledOnce();
    expect(f.requestRows).toHaveBeenLastCalledWith(historyB.query);
    expect(f.render().history[0]).toMatchObject({ query: historyB.query, queryMode: 'template', filters: [filterB] });
  });

  it('preserves a newer B stage installed while an admitted A request returns', () => {
    const f = draftHook();
    let a = f.render();
    a.selectHistory(historyA);
    a = f.render();
    f.requestRows.mockImplementationOnce(() => {
      const b = f.replace(ownerB);
      b.selectHistory(historyB);
    });
    a.run();
    const b = f.render();
    expect(b.filters).toEqual([filterB]);
    b.run();
    expect(f.stage).toHaveBeenCalledTimes(2);
    expect(f.stage).toHaveBeenLastCalledWith(historyB.query, [filterB], 'template', ownerB);
    expect(f.requestRows.mock.calls).toEqual([[historyA.query], [historyB.query]]);
  });

  it('retires its own stage after synchronous invalidation without requiring a readable live owner', () => {
    const f = draftHook();
    let a = f.render();
    a.selectHistory(historyA);
    a = f.render();
    f.setLiveOwner(undefined);
    a.retire();
    f.setLiveOwner(ownerA);
    a = f.render();
    expect(a.filters).toEqual([]);
    a.run();
    expect(f.stage).toHaveBeenLastCalledWith('accepted text', undefined, 'text', ownerA);
  });

  it('retains a same-owner history draft while inactive and submits only after explicit active Run', () => {
    const f = draftHook();
    f.render().selectHistory(historyA);
    f.setActive(false).run();
    expect(f.stage).not.toHaveBeenCalled();
    expect(f.requestRows).not.toHaveBeenCalled();
    f.setActive(true).run();
    expect(f.stage).toHaveBeenLastCalledWith(historyA.query, [filterA], 'template', ownerA);
    expect(f.requestRows).toHaveBeenCalledOnce();
  });
});
