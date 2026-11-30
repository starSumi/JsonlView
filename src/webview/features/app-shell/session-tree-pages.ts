import { STUDIO_SESSION_TREE_BRANCH_LIMIT, STUDIO_SESSION_TREE_CURSOR_LIMIT,
  type StudioSessionRow, type StudioSessionSelection, type StudioSessionSource, type StudioSessionSort, type StudioSessionsReply } from '@shared/contracts/studio-sessions';

/** A page belongs to a source root or one concrete parent, never to the whole tree. */
export interface SessionTreePageTarget {
  readonly providerId: StudioSessionSource['provider'];
  readonly sourceId: string;
  readonly generation: string;
  readonly sort: StudioSessionSort;
  readonly nativeId?: string;
}
export interface SessionTreeBranchPage {
  readonly target: SessionTreePageTarget;
  readonly token: number;
  readonly open: boolean;
  readonly rows: readonly StudioSessionRow[];
  readonly cursors: readonly (string | undefined)[];
  readonly nextCursor?: string | undefined;
  readonly busy: boolean;
  readonly status?: string | undefined;
  /** Presentation-only continuation owner; never permits a command or generation rebind. */
  readonly continuing?: boolean;
}
export type SessionTreeBranchPages = Readonly<Record<string, SessionTreeBranchPage>>;
export const sessionTreePageKey = (target: SessionTreePageTarget): string => JSON.stringify([
  target.providerId, target.sourceId, target.generation, target.nativeId ?? null, target.sort,
]);
export const sessionTreeSourceTarget = (source: StudioSessionSource, sort: StudioSessionSort): SessionTreePageTarget => ({
  providerId: source.provider, sourceId: source.sourceId, generation: source.generation, sort,
});
export const sessionTreeParent = (target: SessionTreePageTarget): StudioSessionSelection | undefined => target.nativeId === undefined
  ? undefined : { sourceId: target.sourceId, generation: target.generation, nativeId: target.nativeId };

export function authorizedSessionTreeRows(rows: readonly StudioSessionRow[], sources: readonly StudioSessionSource[]): readonly StudioSessionRow[] {
  const authorized = rows.filter(row => sources.some(source => source.sourceId === row.sourceId && source.provider === row.providerId && source.generation === row.generation));
  return authorized.length === rows.length ? rows : authorized;
}

/** A source-scoped read may prioritize its metadata; it cannot reorder the root cohort. */
export function reconcileSessionTreeSources(previous: readonly StudioSessionSource[], next: readonly StudioSessionSource[]): readonly StudioSessionSource[] {
  const key = (source: StudioSessionSource): string => JSON.stringify([source.provider, source.sourceId]);
  const incoming = new Map(next.map(source => [key(source), source]));
  const retained = previous.flatMap(source => { const current = incoming.get(key(source)); incoming.delete(key(source)); return current ? [current] : []; });
  return [...retained, ...incoming.values()];
}

/** Retain only authorized pages reachable from this root cohort, with a fixed cache budget. */
export function pruneSessionTreePages(pages: SessionTreeBranchPages, sources: readonly StudioSessionSource[], roots: readonly StudioSessionRow[]): SessionTreeBranchPages {
  const pending = Object.entries(pages).slice(-STUDIO_SESSION_TREE_BRANCH_LIMIT).filter(([, page]) => sources.some(source =>
    source.sourceId === page.target.sourceId && source.provider === page.target.providerId && source.generation === page.target.generation));
  const reachable = new Set<string>();
  for (const row of authorizedSessionTreeRows(roots, sources)) for (const sort of ['activity', 'created', 'title'] as const) reachable.add(sessionTreePageKey({ ...row, sort }));
  const result: Record<string, SessionTreeBranchPage> = {};
  for (let pass = 0; pass < STUDIO_SESSION_TREE_BRANCH_LIMIT && pending.length > 0; pass++) {
    let added = false;
    for (let index = pending.length - 1; index >= 0; index--) {
      const [key, page] = pending[index]!;
      if (page.target.nativeId !== undefined && !reachable.has(key)) continue;
      result[key] = { ...page, rows: authorizedSessionTreeRows(page.rows, sources) };
      for (const row of result[key]!.rows) reachable.add(sessionTreePageKey({ ...row, sort: page.target.sort }));
      pending.splice(index, 1); added = true;
    }
    if (!added) break;
  }
  return Object.fromEntries(Object.keys(pages).filter(key => result[key] !== undefined).map(key => [key, result[key]!]));
}

export function beginSessionTreePage(pages: SessionTreeBranchPages, target: SessionTreePageTarget, token: number,
  cursors: readonly (string | undefined)[] = pages[sessionTreePageKey(target)]?.cursors ?? [undefined]): SessionTreeBranchPages {
  const key = sessionTreePageKey(target);
  const previous = pages[key];
  // Reinsert the addressed page at the end so bounded retention follows actual use.
  const retained = Object.fromEntries(Object.entries(pages).filter(([id]) => id !== key).slice(-(STUDIO_SESSION_TREE_BRANCH_LIMIT - 1)));
  return { ...retained, [key]: { target, token, open: true, rows: previous?.rows ?? [], nextCursor: previous?.nextCursor,
    cursors: cursors.slice(-STUDIO_SESSION_TREE_CURSOR_LIMIT), busy: true } };
}

export function settleSessionTreePage(pages: SessionTreeBranchPages, target: SessionTreePageTarget,
  token: number, reply: Extract<StudioSessionsReply, { type: 'page' }>, roots: readonly StudioSessionRow[]): SessionTreeBranchPages {
  if (!reply.enabled) return {};
  const key = sessionTreePageKey(target);
  const current = pages[key];
  if (current === undefined || current.token !== token) return pages;
  return pruneSessionTreePages({ ...pages, [key]: { ...current, busy: false, nextCursor: reply.nextCursor,
    rows: reply.rows.filter(row => row.sourceId === target.sourceId && row.providerId === target.providerId && row.generation === target.generation
      && row.nativeId !== target.nativeId) } }, reply.sources, roots);
}

export function failSessionTreePage(pages: SessionTreeBranchPages, target: SessionTreePageTarget, status: string): SessionTreeBranchPages {
  const key = sessionTreePageKey(target);
  return pages[key] === undefined ? pages : { ...pages, [key]: { ...pages[key]!, busy: false, status } };
}

export function sessionTreeRows(roots: readonly StudioSessionRow[], pages: SessionTreeBranchPages): readonly StudioSessionRow[] {
  return [...roots, ...Object.values(pages).flatMap(page => page.rows)];
}
