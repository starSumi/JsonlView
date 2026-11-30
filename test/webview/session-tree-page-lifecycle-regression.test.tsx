import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StudioSessionRow, StudioSessionSource } from '../../src/shared/contracts/studio-sessions';
import { useSessionTreePages, type SessionTreePageRequest } from '../../src/webview/features/app-shell/use-session-tree-pages';
import { sessionTreePageKey } from '../../src/webview/features/app-shell/session-tree-pages';

const host = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock('react', () => {
  const react = {
    useState: <T,>(initial?: T) => {
      const slot = host.cursor++;
      if (!(slot in host.slots)) host.slots[slot] = initial;
      return [host.slots[slot], (value: T) => { host.slots[slot] = value; }] as const;
    },
    useRef: <T,>(initial: T) => {
      const slot = host.cursor++; host.slots[slot] ??= { current: initial };
      return host.slots[slot] as { current: T };
    },
    useMemo: <T,>(create: () => T) => create(),
  };
  return { ...react, default: react };
});

function fixture() {
  const source: StudioSessionSource = { provider: 'codex', sourceId: 'tree-source', label: 'Synthetic source', generation: 'g1',
    status: 'cached', count: 33, hasMore: false,
    reference: { providerId: 'codex', sourceId: 'tree-source', nativeId: '@source', referenceKind: 'source' } };
  const row = (nativeId: string): StudioSessionRow => ({ sourceId: source.sourceId, providerId: source.provider,
    generation: source.generation, nativeId, label: nativeId, kind: 'session', hasChildren: true });
  let context: Parameters<typeof useSessionTreePages>[0] = {
    scope: { provider: 'all', sort: 'activity' }, enabled: true, sources: [source], rows: Array.from({ length: 33 }, (_, i) => row(`parent-${i}`)),
  };
  const sent: SessionTreePageRequest[] = []; const cancel = vi.fn();
  let pages: ReturnType<typeof useSessionTreePages>;
  const commit = () => { host.cursor = 0; pages = useSessionTreePages(context, request => sent.push(request), cancel); };
  const receive = (owner: SessionTreePageRequest, rows: readonly StudioSessionRow[] = []) => {
    const accepted = pages.finish(owner, { version: 1, revision: 1, type: 'page', enabled: true,
      sources: context.sources, rows, sort: 'activity' }); commit(); return accepted;
  };
  const target = (item: StudioSessionRow) => ({ ...item, sort: 'activity' as const });
  commit();
  return { source, row, target, sent, cancel, commit, receive, pages: () => pages, context: () => context,
    update: (next: typeof context) => { context = next; commit(); } };
}
beforeEach(() => { host.cursor = 0; host.slots = []; });
afterEach(() => { vi.useRealTimers(); });

it('C37 reads a separately authorized source branch while retaining an explicitly selected root', () => {
  const f = fixture(); const sibling = { ...f.source, sourceId: 'second-source', label: f.source.label };
  const context = { ...f.context(), scope: { ...f.context().scope, sourceId: f.source.sourceId }, sources: [f.source, sibling] };
  f.update(context);
  const target = { providerId: sibling.provider, sourceId: sibling.sourceId, generation: sibling.generation, sort: 'activity' as const };
  f.pages().request(target); f.commit();
  expect(f.sent).toHaveLength(1); expect(f.sent[0]!.target).toEqual(target);
  const row = { ...f.row('same-native-id'), sourceId: sibling.sourceId };
  expect(f.receive(f.sent[0]!, [row])).toBe(true);
  expect(f.context().rows).toEqual(context.rows); expect(f.context().scope.sourceId).toBe(f.source.sourceId);
  expect(f.pages().pages[sessionTreePageKey(target)]?.rows).toEqual([row]);
  const absent = { ...target, sourceId: 'not-authorized' };
  f.pages().request(absent); f.commit(); expect(f.sent).toHaveLength(1);
});

it('retires nested collapsed work, retains cached rows and reclaims a closed branch at the cache bound', () => {
  const f = fixture(); const parent = f.target(f.context().rows[0]!);
  f.pages().request(parent); f.commit();
  const child = f.row('nested-child'); f.receive(f.sent.at(-1)!, [child]);
  const nested = f.target(child); f.pages().request(nested); f.commit();
  const late = f.sent.at(-1)!;
  f.pages().collapse(parent); f.commit();
  expect(f.cancel).toHaveBeenCalledOnce();
  expect(f.pages().pages[sessionTreePageKey(parent)]).toMatchObject({ open: false, busy: false, rows: [child] });
  expect(f.pages().pages[sessionTreePageKey(nested)]).toMatchObject({ open: false, busy: false });
  expect(f.receive(late, [f.row('late-grandchild')])).toBe(false);
  f.pages().rootBegin(); f.commit(); f.pages().rootPage(f.context()); f.commit();
  expect(f.sent).toHaveLength(2);
  for (const item of f.context().rows.slice(1, 31)) {
    f.pages().request(f.target(item)); f.commit(); f.receive(f.sent.at(-1)!);
  }
  const another = f.target(f.context().rows[32]!);
  f.pages().request(another); f.commit();
  expect(f.sent.at(-1)?.target).toEqual(another);
  expect(Object.keys(f.pages().pages)).toHaveLength(32);
});

it('keeps a delayed continuation token fenced and settles it through its real terminal owner', () => {
  vi.useFakeTimers();
  const f = fixture(); const parent = f.context().rows[0]!;
  f.pages().request(f.target(parent)); f.commit(); f.receive(f.sent.at(-1)!, [f.row('child')]);
  f.pages().rootBegin(true); f.commit();
  const next = { ...f.source, generation: 'g2' };
  f.update({ ...f.context(), sources: [next], rows: [{ ...parent, generation: next.generation }] });
  f.pages().rootPage(f.context()); f.commit();
  const owner = f.sent.at(-1)!;
  expect(owner.target.generation).toBe('g2');
  vi.advanceTimersByTime(60_000); f.commit();
  expect(f.pages().rebuilding).toBe(true);
  expect(f.pages().pages[sessionTreePageKey(owner.target)]?.busy).toBe(true);
  f.pages().finish(owner, undefined, 'Synthetic transport terminal failure.'); f.commit();
  expect(f.pages().rebuilding).toBe(false);
  expect(f.pages().pages[sessionTreePageKey(owner.target)]).toMatchObject({ busy: false, status: 'Synthetic transport terminal failure.' });
  expect(f.receive(owner, [{ ...parent, generation: 'g1' }])).toBe(false);
});
