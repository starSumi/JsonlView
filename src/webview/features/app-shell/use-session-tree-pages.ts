import React from 'react';
import { STUDIO_SESSION_TREE_BRANCH_LIMIT, type StudioSessionRow, type StudioSessionScope, type StudioSessionSource, type StudioSessionsReply } from '@shared/contracts/studio-sessions';
import { beginSessionTreePage, failSessionTreePage, pruneSessionTreePages, sessionTreePageKey, sessionTreeRows,
  sessionTreeSourceTarget, settleSessionTreePage, type SessionTreeBranchPages, type SessionTreePageTarget } from './session-tree-pages';

export interface SessionTreePageRequest { readonly target: SessionTreePageTarget; readonly token: number }
interface TreeContext {
  readonly scope: StudioSessionScope;
  readonly sources: readonly StudioSessionSource[];
  readonly rows: readonly StudioSessionRow[];
  readonly enabled: boolean;
}

/** Serialize branch reads through the existing single Sessions read lane. */
export function useSessionTreePages(context: TreeContext, send: (request: SessionTreePageRequest, cursor?: string) => void, cancel: () => void) {
  const [pages, setPages] = React.useState<SessionTreeBranchPages>({});
  const current = React.useRef(pages);
  const latest = React.useRef(context); latest.current = context;
  const sender = React.useRef(send); sender.current = send;
  const sequence = React.useRef(0);
  const queue = React.useRef<SessionTreePageRequest[]>([]);
  const pending = React.useRef<SessionTreePageRequest | undefined>(undefined);
  const rootPending = React.useRef(false);
  const pageRefresh = React.useRef(false);
  const locators = React.useRef<readonly Omit<SessionTreePageTarget, 'generation'>[]>([]);
  const [rebuilding, setRebuilding] = React.useState(false);
  const [notice, setNotice] = React.useState<string>();
  const change = (next: SessionTreeBranchPages): void => { current.current = next; setPages(next); };
  const reset = (): void => {
    queue.current = []; pending.current = undefined; rootPending.current = false;
    pageRefresh.current = false; locators.current = []; setRebuilding(false); setNotice(undefined); change({});
  };
  const allowed = (target: SessionTreePageTarget): boolean => {
    const state = latest.current;
    return state.enabled && target.sort === state.scope.sort
      && (state.scope.provider === 'all' || state.scope.provider === target.providerId)
      && state.sources.some(source => source.sourceId === target.sourceId && source.provider === target.providerId
        && source.generation === target.generation && source.status !== 'loading')
      && (target.nativeId === undefined || sessionTreeRows(state.rows, current.current).some(row => row.sourceId === target.sourceId
        && row.providerId === target.providerId && row.generation === target.generation && row.nativeId === target.nativeId));
  };
  const pump = (): void => {
    if (rootPending.current || pending.current !== undefined) return;
    while (queue.current.length > 0) {
      const request = queue.current.shift()!;
      const page = current.current[sessionTreePageKey(request.target)];
      if (page?.token !== request.token || !allowed(request.target)) continue;
      pending.current = request;
      sender.current(request, page.cursors.at(-1));
      return;
    }
  };
  const request = (target: SessionTreePageTarget, cursors?: readonly (string | undefined)[]): void => {
    if (!allowed(target)) return;
    const key = sessionTreePageKey(target);
    if (current.current[key]?.busy) return;
    if (Object.keys(current.current).length >= STUDIO_SESSION_TREE_BRANCH_LIMIT && current.current[key] === undefined) {
      const evict = Object.entries(current.current).find(([, page]) => !page.open);
      if (evict === undefined) return;
      change(Object.fromEntries(Object.entries(current.current).filter(([id]) => id !== evict[0])));
    }
    const token = ++sequence.current;
    const begun = beginSessionTreePage(current.current, target, token, cursors);
    change(pageRefresh.current ? { ...begun, [key]: { ...begun[key]!, continuing: true } } : begun);
    queue.current.push({ target, token }); pump();
  };
  const rootBegin = (catalogPage = false): void => {
    pageRefresh.current = catalogPage || locators.current.length > 0;
    if (catalogPage) locators.current = [];
    setNotice(undefined);
    setRebuilding(catalogPage);
    rootPending.current = true;
    pending.current = undefined; queue.current = [];
    change(Object.fromEntries(Object.entries(current.current).map(([key, page]) => [key, { ...page, token: -1, busy: false, continuing: catalogPage }])));
  };
  const rebuildReachable = (): void => {
    const state = latest.current;
    for (const locator of [...locators.current]) {
      const source = state.sources.find(source => source.provider === locator.providerId && source.sourceId === locator.sourceId);
      const row = locator.nativeId === undefined ? undefined : sessionTreeRows(state.rows, current.current).find(row =>
        row.providerId === locator.providerId && row.sourceId === locator.sourceId && row.nativeId === locator.nativeId && row.generation === source?.generation);
      if (!source || (locator.nativeId !== undefined && !row)) continue;
      locators.current = locators.current.filter(candidate => candidate !== locator);
      // A fresh source or a row actually reached in the new cohort supplies generation.
      request(row === undefined ? sessionTreeSourceTarget(source, locator.sort) : { ...row, sort: locator.sort }, [undefined]);
    }
    if (!rootPending.current && pending.current === undefined && queue.current.length === 0) {
      pageRefresh.current = locators.current.length > 0;
      setNotice(locators.current.length === 0 ? undefined : 'Some expanded branches are outside this page. Browse another page or expand a current parent to retry.');
      setRebuilding(false);
    }
  };
  const rootEnd = (): void => { rootPending.current = false; pageRefresh.current = false; locators.current = []; setRebuilding(false); pump(); };
  const rootPage = (next: TreeContext): void => {
    const previous = current.current;
    latest.current = next; rootPending.current = false;
    const retained = next.enabled ? pruneSessionTreePages(Object.fromEntries(Object.entries(current.current).filter(([, page]) => page.target.sort === next.scope.sort)), next.sources, next.rows) : {};
    change(retained);
    if (pageRefresh.current) {
      const added = Object.values(previous).filter(page => page.open && next.sources.some(source =>
        source.provider === page.target.providerId && source.sourceId === page.target.sourceId && source.generation !== page.target.generation))
        .map(({ target: { generation: _generation, ...locator } }) => locator);
      locators.current = [...locators.current, ...added].filter((locator, index, all) => all.findIndex(other =>
        other.providerId === locator.providerId && other.sourceId === locator.sourceId && other.nativeId === locator.nativeId && other.sort === locator.sort) === index)
        .filter(locator => locator.sort === next.scope.sort && next.sources.some(source => source.sourceId === locator.sourceId && source.provider === locator.providerId))
        .slice(-STUDIO_SESSION_TREE_BRANCH_LIMIT);
      rebuildReachable();
    } else for (const page of Object.values(retained)) if (page.open) request(page.target, page.cursors);
    if (next.enabled && next.rows.length === 0 && Object.keys(retained).length === 0 && next.scope.sourceId === undefined && next.sources[0]) {
      request(sessionTreeSourceTarget(next.sources[0], next.scope.sort));
    }
    pump();
  };
  const finish = (owner: SessionTreePageRequest, reply?: Extract<StudioSessionsReply, { type: 'page' }>, status?: string): boolean => {
    if (pending.current?.token !== owner.token) return false;
    pending.current = undefined;
    const key = sessionTreePageKey(owner.target);
    const owns = current.current[key]?.token === owner.token;
    const accepted = owns && allowed(owner.target) && (reply?.sort === undefined || reply.sort === owner.target.sort);
    if (accepted) {
      if (reply) change(settleSessionTreePage(current.current, owner.target, owner.token, reply, latest.current.rows));
      else change(failSessionTreePage(current.current, owner.target, status ?? 'Could not load this branch. Retry expansion.'));
    } else if (owns) change(failSessionTreePage(current.current, owner.target, 'This branch page is no longer current. Retry expansion.'));
    if (pageRefresh.current) rebuildReachable();
    pump();
    return accepted;
  };
  const collapse = (target: SessionTreePageTarget): void => {
    locators.current = locators.current.filter(locator => locator.sourceId !== target.sourceId || locator.providerId !== target.providerId);
    const retired = new Set([sessionTreePageKey(target)]);
    const visit = (parent: SessionTreePageTarget): void => {
      for (const row of current.current[sessionTreePageKey(parent)]?.rows ?? []) {
        const child = { ...row, sort: parent.sort }; const key = sessionTreePageKey(child);
        if (!retired.has(key)) { retired.add(key); visit(child); }
      }
    };
    visit(target);
    // A retained old visual row may retire current work by identity, never start it.
    for (const page of Object.values(current.current)) if (page.target.sourceId === target.sourceId && page.target.providerId === target.providerId
      && page.target.nativeId === target.nativeId) { retired.add(sessionTreePageKey(page.target)); visit(page.target); }
    const removed = Object.fromEntries(Object.entries(current.current).map(([key, page]) => [key,
      (target.nativeId === undefined ? page.target.sourceId === target.sourceId && page.target.providerId === target.providerId : retired.has(key))
        ? { ...page, open: false, token: -1, busy: false } : page]));
    change(pruneSessionTreePages(removed, latest.current.sources, latest.current.rows));
    queue.current = queue.current.filter(owner => current.current[sessionTreePageKey(owner.target)]?.token === owner.token);
    if (pending.current !== undefined && current.current[sessionTreePageKey(pending.current.target)]?.token !== pending.current.token) {
      cancel(); pending.current = undefined; pump();
    }
    if (pageRefresh.current) rebuildReachable();
  };
  const handlers = React.useRef({ request, collapse, rootBegin, rootEnd, rootPage, reset, finish });
  handlers.current = { request, collapse, rootBegin, rootEnd, rootPage, reset, finish };
  const actions = React.useMemo(() => ({
    request: (...args: Parameters<typeof request>) => handlers.current.request(...args),
    collapse: (...args: Parameters<typeof collapse>) => handlers.current.collapse(...args),
    rootBegin: (catalogPage = false) => handlers.current.rootBegin(catalogPage), rootEnd: () => handlers.current.rootEnd(),
    rootPage: (...args: Parameters<typeof rootPage>) => handlers.current.rootPage(...args),
    reset: () => handlers.current.reset(), finish: (...args: Parameters<typeof finish>) => handlers.current.finish(...args),
  }), []);
  return { pages, rebuilding, notice, ...actions };
}
