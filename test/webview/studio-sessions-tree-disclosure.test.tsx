import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioSessionRow, StudioSessionSource } from '../../src/shared/contracts/studio-sessions';
import { StudioSessionsTree } from '../../src/webview/features/app-shell/StudioSessionsTree';
import { beginSessionTreePage, sessionTreePageKey, sessionTreeSourceTarget, settleSessionTreePage } from '../../src/webview/features/app-shell/session-tree-pages';

type Effect = { deps?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const hooks = vi.hoisted(() => ({ cursor: 0, dirty: false, slots: [] as unknown[], effects: [] as Array<() => void> }));

// Run the real tree and keyboard hook in the same bounded Node hook host used by the other workbench tests.
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => a !== undefined && b !== undefined
    && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const useState = <T,>(initial?: T | (() => T)) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [hooks.slots[index], (next: T | ((previous: T) => T)) => {
      const previous = hooks.slots[index] as T;
      const value = typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
      if (!Object.is(previous, value)) { hooks.slots[index] = value; hooks.dirty = true; }
    }] as const;
  };
  const useRef = <T,>(initial: T) => {
    const index = hooks.cursor++;
    hooks.slots[index] ??= { current: initial };
    return hooks.slots[index] as { current: T };
  };
  const useEffect = (setup: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.slots[index] as Effect | undefined;
    if (previous !== undefined && same(previous.deps, deps)) return;
    const effect: Effect = { deps };
    hooks.slots[index] = effect;
    hooks.effects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const replacements = { useState, useRef, useEffect, useLayoutEffect: useEffect };
  return { ...react, ...replacements, default: { ...react, ...replacements } };
});

type NodeProps = { children?: ReactNode; [key: string]: unknown };
type NodeElement = ReactElement<NodeProps>;
function find(node: ReactNode, predicate: (element: NodeElement) => boolean): NodeElement | undefined {
  if (Array.isArray(node)) {
    for (const child of node) { const result = find(child, predicate); if (result) return result; }
  } else if (node !== null && typeof node === 'object' && 'props' in node) {
    const element = node as NodeElement;
    return predicate(element) ? element : find(element.props.children, predicate);
  }
  return undefined;
}
function all(node: ReactNode): NodeElement[] {
  if (Array.isArray(node)) return node.flatMap(all);
  if (node === null || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as NodeElement;
  return [element, ...all(element.props.children)];
}

const viewport = Object.assign(new EventTarget(), { clientHeight: 300, scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 300 }) });
const anchorGeometry = { id: undefined as string | undefined, top: 0 };
class TreeHostElement {
  readonly dataset: { sessionTreeItem?: string | undefined };
  readonly hidden = false;
  constructor(id?: string) { this.dataset = { sessionTreeItem: id }; }
  closest(selector: string) {
    if (selector === '[data-session-tree-item]') return this.dataset.sessionTreeItem ? this : null;
    return selector === '[data-session-tree-viewport]' ? viewport : null;
  }
  contains(target: unknown) { return target instanceof TreeHostElement; }
  querySelectorAll(selector?: string) {
    return selector === '[data-session-tree-item] > .studio-tree-content' && anchorGeometry.id !== undefined ? [{
      parentElement: { dataset: { sessionTreeItem: anchorGeometry.id } }, getClientRects: () => [{}],
      getBoundingClientRect: () => ({ top: anchorGeometry.top, bottom: anchorGeometry.top + 24, height: 24 }),
    }] : [];
  }
  getBoundingClientRect() { return { width: 280 }; }
  focus() { Object.assign(document, { activeElement: this }); }
  scrollIntoView() {}
}

const sourceId = (source: StudioSessionSource): string => JSON.stringify(['source', source.provider, source.sourceId]);
const rowId = (row: StudioSessionRow): string => JSON.stringify(['session', row.providerId, row.sourceId, row.nativeId]);
function source(provider: 'codex' | 'claude' | 'pi', id: string): StudioSessionSource {
  return { provider, sourceId: id, label: 'Same source name', generation: `generation-${provider}-${id}`,
    reference: { providerId: provider, sourceId: id, nativeId: '@source', referenceKind: 'source' },
    status: 'cached', count: 2, hasMore: false };
}
function rows(source: StudioSessionSource): StudioSessionRow[] {
  return ['date', 'session'].map(kind => ({ providerId: source.provider, sourceId: source.sourceId,
    generation: source.generation, nativeId: kind === 'date' ? '2026-11-18' : 'same-session-id', label: 'Same row name',
    kind: kind as 'date' | 'session', hasChildren: kind === 'date' }));
}

beforeEach(() => {
  anchorGeometry.id = undefined; anchorGeometry.top = 0; viewport.scrollTop = 0;
  hooks.cursor = 0; hooks.dirty = false; hooks.slots = []; hooks.effects = [];
  vi.stubGlobal('HTMLElement', TreeHostElement);
  vi.stubGlobal('document', { activeElement: undefined, body: {} });
});
afterEach(() => {
  for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
  vi.unstubAllGlobals();
});

function fixture(twoPiSources = false) {
  const a = source(twoPiSources ? 'pi' : 'codex', 'same-id');
  const b = source(twoPiSources ? 'pi' : 'claude', twoPiSources ? 'second-pi-id' : 'same-id');
  if (twoPiSources) { Object.assign(a, { label: 'pi: agent' }); Object.assign(b, { label: 'pi: agent' }); }
  const c = source('codex', 'third-source');
  let state: Parameters<typeof StudioSessionsTree>[0]['state'] = {
    scope: { provider: 'all', sort: 'activity' }, sources: [a, b, c], rows: [...rows(a), ...rows(b)],
    enabled: true, busy: false, hasNext: false, hasPrevious: false,
    onScope: vi.fn(), onAction: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onBranch: vi.fn(), onBranchCollapse: vi.fn(),
  };
  let view: ReactNode;
  let navigationRevision: number | undefined;
  const root = new TreeHostElement();
  let prior: NodeElement[] = [];
  const renderedBranches: Array<Readonly<Record<string, unknown>>> = [];
  const commit = () => {
    let renders = 0;
    do {
      if (++renders > 20) throw new Error('Tree did not settle');
      hooks.cursor = 0; hooks.dirty = false;
      view = StudioSessionsTree({ state, navigationRevision, providers: [{ id: 'codex', label: 'Same provider name' }, { id: 'claude', label: 'Same provider name' }, { id: 'pi', label: 'Pi' }],
        onConnect: vi.fn(), renderSourceActions: () => null, renderSession: (row, open, disclosure) => <>{disclosure}<button type="button" onClick={open}>{row.label}</button></> });
      for (const element of prior) (element.props.ref as (value: null) => void)(null);
      prior = all(view).filter(element => element.props['data-session-tree-item'] !== undefined);
      renderedBranches.push(Object.fromEntries(prior.map(element => [String(element.props['data-session-tree-item']), element.props['aria-expanded']])));
      for (const element of prior) (element.props.ref as (value: TreeHostElement) => void)(new TreeHostElement(element.props['data-session-tree-item'] as string));
      const tree = find(view, element => element.props.role === 'tree')!;
      (tree.props.ref as { current: TreeHostElement }).current = root;
      for (const effect of hooks.effects.splice(0)) effect();
    } while (hooks.dirty);
  };
  const item = (id: string) => find(view, element => element.props['data-session-tree-item'] === id);
  const expanded = (id: string) => item(id)?.props['aria-expanded'];
  const click = (id: string) => {
    const target = item(id);
    if (!target) throw new Error(`Missing tree item ${id}`);
    const button = find(target.props.children, element => element.type === 'button');
    if (!button || typeof button.props.onClick !== 'function') throw new Error(`Missing disclosure ${id}`);
    button.props.onClick();
    commit();
  };
  const key = (id: string, value: string) => {
    const tree = find(view, element => element.props.role === 'tree')!;
    (tree.props.onKeyDown as (event: unknown) => void)({ target: new TreeHostElement(id), key: value,
      nativeEvent: { isComposing: false, keyCode: 0 }, preventDefault() {}, stopPropagation() {} });
    commit();
  };
  const update = (patch: Partial<typeof state>) => { state = { ...state, ...patch }; commit(); };
  const navigate = (revision: number) => { navigationRevision = revision; commit(); };
  commit();
  return { a, b, c, commit, click, key, item, expanded, update, navigate, renderedBranches, state: () => state };
}

describe('independent Sessions tree disclosure', () => {
  it('C37 browses an empty second Pi branch by identity without replacing the selected root or its sibling', () => {
    const f = fixture(true); const target = sessionTreeSourceTarget(f.b, 'activity');
    f.update({ scope: { provider: 'all', sourceId: f.a.sourceId, sort: 'activity' }, rows: rows(f.a) });
    f.click(sourceId(f.b));
    const browse = find(f.item(sourceId(f.b))?.props.children, node => node.type === 'button' && node.props['aria-label'] === 'Browse cached sessions')!;
    (browse.props.onClick as () => void)(); f.commit();
    expect(f.state().onBranch).toHaveBeenLastCalledWith(target);
    expect(f.state().onScope).not.toHaveBeenCalled(); expect(f.state().onAction).not.toHaveBeenCalled();
    const page = settleSessionTreePage(beginSessionTreePage({}, target, 1), target, 1,
      { version: 1, revision: 1, type: 'page', enabled: true, sources: [f.a, f.b, f.c], rows: rows(f.b) }, f.state().rows);
    f.update({ branchPages: page });
    expect(f.item(rowId(rows(f.a)[1]!))).toBeDefined(); expect(f.item(rowId(rows(f.b)[1]!))).toBeDefined();
    expect(f.expanded(sourceId(f.a))).toBe(true); expect(f.expanded(sourceId(f.b))).toBe(true);
    expect(f.state().scope.sourceId).toBe(f.a.sourceId);
    f.click(sourceId(f.b));
    expect(f.expanded(sourceId(f.b))).toBe(false); expect(f.expanded(sourceId(f.a))).toBe(true);
  });

  it('C37 keeps glyph, ARIA and child visibility aligned through pointer, keyboard and restoration', () => {
    const f = fixture(true); const parent = rows(f.a)[0]!; const leaf = rows(f.a)[1]!;
    const assertDisclosure = (id: string, expanded: boolean) => {
      const item = f.item(id)!;
      const button = find(item.props.children, node => node.type === 'button' && node.props['aria-expanded'] !== undefined)!;
      const glyph = find(button.props.children, node => node.props.className === 'studio-tree-chevron')!;
      const group = all(item.props.children).find(node => node.props.role === 'group')!;
      expect(item.props['aria-expanded']).toBe(expanded); expect(button.props['aria-expanded']).toBe(expanded);
      expect(glyph.props.children).toBe(expanded ? '▾' : '▸'); expect(group.props.hidden).toBe(!expanded);
    };
    assertDisclosure('provider:pi', true); assertDisclosure(sourceId(f.a), true); assertDisclosure(rowId(parent), false);
    f.click(rowId(parent)); assertDisclosure(rowId(parent), true);
    f.key(rowId(parent), 'ArrowLeft'); assertDisclosure(rowId(parent), false);
    f.key(rowId(parent), 'ArrowRight'); assertDisclosure(rowId(parent), true);
    f.key(rowId(parent), 'Enter');
    expect(f.state().onAction).toHaveBeenCalledExactlyOnceWith({ type: 'open', selected: {
      sourceId: parent.sourceId, generation: parent.generation, nativeId: parent.nativeId,
    } }, expect.anything());
    assertDisclosure(rowId(parent), true);
    f.key(rowId(parent), ' '); assertDisclosure(rowId(parent), false);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    expect(f.item(rowId(leaf))?.props['aria-expanded']).toBeUndefined();
    expect(find(f.item(rowId(leaf))?.props.children, node => node.props.className === 'studio-tree-chevron')).toBeUndefined();
    f.update({ treeRestoration: { key: 'C37-restored', tree: { branches: {
      'provider:pi': true, [sourceId(f.a)]: true, [sourceId(f.b)]: false, [rowId(parent)]: true,
    } } } });
    assertDisclosure(rowId(parent), true); assertDisclosure(sourceId(f.b), false);
  });

  it('removes revoked source labels from a busy presentation immediately', () => {
    const f = fixture(); f.update({ busy: true });
    f.update({ sources: [f.b], rows: rows(f.b) });
    expect(f.item(sourceId(f.a))).toBeUndefined(); expect(f.item(rowId(rows(f.a)[1]!))).toBeUndefined();
    expect(f.item(sourceId(f.b))).toBeDefined();
    f.update({ sources: [], rows: [], catalogState: 'loading' });
    expect(f.item(sourceId(f.b))).toBeUndefined();
  });

  it.each([false, true])('preserves a synthetic continuation viewport anchor unless user input retires it: %s', moved => {
    const f = fixture();
    anchorGeometry.id = rowId(rows(f.a)[1]!); anchorGeometry.top = 25; viewport.scrollTop = 120;
    f.update({ busy: true });
    if (moved) viewport.dispatchEvent(new Event('wheel'));
    const next = { ...f.a, generation: 'current-g2' };
    anchorGeometry.top = 85;
    f.update({ sources: [next, f.b, f.c], rows: [...rows(next), ...rows(f.b)], busy: false });
    expect(viewport.scrollTop).toBe(moved ? 120 : 180);
  });

  it('holds a busy continuation cohort and blocks old-generation row input until its coherent replacement', () => {
    const f = fixture();
    const originalRows = rows(f.a); const parent = originalRows[0]!; const session = originalRows[1]!;
    f.click(rowId(parent)); expect(f.expanded(rowId(parent))).toBe(true);
    f.update({ sources: [{ ...f.a, status: 'loading' }, f.b, f.c],
      currentSession: { sourceId: session.sourceId, generation: session.generation, nativeId: session.nativeId }, busy: true });
    f.key(rowId(session), 'Enter');
    const open = find(f.item(rowId(session))!.props.children, element => element.type === 'button')!;
    (open.props.onClick as () => void)(); f.commit();
    expect(f.state().onAction).not.toHaveBeenCalled();
    const nextSource = { ...f.a, generation: 'next-generation' };
    const nextRows = originalRows.map(row => ({ ...row, generation: nextSource.generation, label: 'Fresh row' }));
    const target = { ...parent, generation: nextSource.generation, sort: 'activity' as const };
    const branch = beginSessionTreePage({}, target, 1);
    f.update({ sources: [nextSource, f.b, f.c], rows: [...nextRows, ...rows(f.b)],
      branchPages: { ...branch, [sessionTreePageKey(target)]: { ...branch[sessionTreePageKey(target)]!, continuing: true } } });
    expect(f.item(rowId(session))?.props['aria-label']).toBe(session.label);
    expect(f.expanded(rowId(parent))).toBe(true);
    const b = rows(f.b)[1]!;
    f.key(rowId(b), 'Enter');
    expect(f.state().onAction).toHaveBeenCalledWith({ type: 'open', selected: {
      sourceId: b.sourceId, generation: b.generation, nativeId: b.nativeId,
    } }, expect.anything());
    f.update({ busy: false });
    expect(f.item(rowId(session))?.props['aria-label']).toBe('Fresh row');
    expect(f.item(rowId(session))?.props['aria-current']).toBeUndefined();
    expect(f.expanded(rowId(parent))).toBe(true);
    f.key(rowId(session), 'Enter');
    expect(f.state().onAction).toHaveBeenCalledWith({ type: 'open', selected: {
      sourceId: nextSource.sourceId, generation: nextSource.generation, nativeId: session.nativeId,
    } }, expect.anything());
  });

  it('keeps same-name provider and source disclosures independent, including shared native row IDs', () => {
    const f = fixture();
    expect(f.expanded(sourceId(f.a))).toBe(true);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    expect(f.item(rowId(rows(f.a)[1]!))).toBeDefined();
    expect(f.item(rowId(rows(f.b)[1]!))).toBeDefined();
    f.click(sourceId(f.a));
    expect(f.expanded(sourceId(f.a))).toBe(false);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    f.click('provider:codex');
    expect(f.expanded('provider:codex')).toBe(false);
    expect(f.expanded('provider:claude')).toBe(true);
    expect(f.expanded(sourceId(f.b))).toBe(true);
  });

  it('keeps all root rows and source disclosures when one lazy source receives its own page', () => {
    const f = fixture();
    expect(f.expanded(sourceId(f.c))).toBe(false);
    f.click(sourceId(f.c));
    const target = sessionTreeSourceTarget(f.c, 'activity');
    expect(f.state().onBranch).toHaveBeenCalledExactlyOnceWith(target);
    expect(f.state().onScope).not.toHaveBeenCalled();
    const start = f.renderedBranches.length;
    const pending = beginSessionTreePage({}, target, 1);
    f.update({ branchPages: pending });
    expect(f.expanded(sourceId(f.a))).toBe(true);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    expect(f.expanded(sourceId(f.c))).toBe(true);
    expect(f.item(rowId(rows(f.a)[1]!))).toBeDefined();
    expect(f.item(rowId(rows(f.b)[1]!))).toBeDefined();
    f.update({ branchPages: settleSessionTreePage(pending, target, 1, { version: 1, revision: 1, type: 'page',
      enabled: true, sources: [f.a, f.b, f.c], rows: rows(f.c) }, f.state().rows) });
    expect(f.expanded(sourceId(f.a))).toBe(true);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    expect(f.expanded(sourceId(f.c))).toBe(true);
    expect(f.item(rowId(rows(f.c)[1]!))).toBeDefined();
    expect(f.renderedBranches.slice(start).every(branches => branches[sourceId(f.a)] === true && branches[sourceId(f.b)] === true)).toBe(true);
    expect(f.state().onAction).not.toHaveBeenCalled();
  });

  it('inserts nested children in the addressed branch while preserving sibling disclosure and roving ancestry', () => {
    const f = fixture();
    const parent = rows(f.a)[0]!;
    const sibling = { ...parent, nativeId: 'sibling-parent' };
    const child = { ...parent, nativeId: 'child', label: 'Child', hasChildren: true };
    const grandchild = { ...child, nativeId: 'grandchild', hasChildren: false };
    f.update({ rows: [parent, sibling, ...rows(f.b)] });
    f.click(rowId(parent));
    expect(f.expanded(rowId(parent))).toBe(true);
    expect(f.expanded(rowId(sibling))).toBe(false);
    const target = { ...parent, sort: 'activity' as const };
    const pages = settleSessionTreePage(beginSessionTreePage({}, target, 1), target, 1, { version: 1, revision: 1,
      type: 'page', enabled: true, sources: [f.a, f.b, f.c], rows: [child] }, f.state().rows);
    f.update({ branchPages: pages });
    expect(find(f.item(rowId(parent))?.props.children, node => node.props['data-session-tree-item'] === rowId(child))).toBeDefined();
    f.click(rowId(sibling));
    f.click(rowId(child));
    const nested = { ...child, sort: 'activity' as const };
    f.update({ branchPages: settleSessionTreePage(beginSessionTreePage(pages, nested, 2), nested, 2,
      { version: 1, revision: 1, type: 'page', enabled: true, sources: [f.a, f.b, f.c], rows: [grandchild] }, f.state().rows) });
    expect(f.item(rowId(grandchild))?.props['aria-level']).toBe(5);
    f.key(rowId(parent), 'ArrowRight');
    expect(f.item(rowId(child))?.props.tabIndex).toBe(0);
    f.click(rowId(parent));
    expect(f.expanded(rowId(parent))).toBe(false);
    expect(f.expanded(rowId(sibling))).toBe(true);
    expect(f.expanded(rowId(child))).toBe(true);
    expect(f.state().onBranchCollapse).toHaveBeenCalledWith(target);
    expect(f.state().scope).toEqual({ provider: 'all', sort: 'activity' });
    expect(Object.keys(f.state().branchPages ?? {})).toContain(sessionTreePageKey(nested));
  });

  it('keeps keyboard disclosure and focus on the addressed branch without toggling same-name siblings', () => {
    const f = fixture();
    f.key(sourceId(f.a), 'ArrowLeft');
    expect(f.expanded(sourceId(f.a))).toBe(false);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    f.key(sourceId(f.a), 'ArrowRight');
    expect(f.expanded(sourceId(f.a))).toBe(true);
    f.key(sourceId(f.a), 'ArrowRight');
    expect(f.item(rowId(rows(f.a)[0]!))?.props.tabIndex).toBe(0);
    f.key(rowId(rows(f.a)[0]!), 'ArrowLeft');
    expect(f.item(sourceId(f.a))?.props.tabIndex).toBe(0);
    expect(f.expanded(sourceId(f.b))).toBe(true);
    expect(f.state().onScope).not.toHaveBeenCalled();
    expect(f.state().onAction).not.toHaveBeenCalled();
  });

  it('preserves explicit choices across current-page changes and never renders a removed source or its orphan rows', () => {
    const f = fixture();
    f.click(sourceId(f.b));
    f.update({ scope: { provider: 'all', sourceId: f.b.sourceId, sort: 'activity' }, rows: rows(f.b) });
    expect(f.expanded(sourceId(f.b))).toBe(false);
    expect(f.expanded(sourceId(f.a))).toBe(true);
    f.update({ sources: [f.a, f.c] });
    expect(f.item(sourceId(f.b))).toBeUndefined();
    expect(f.item(rowId(rows(f.b)[1]!))).toBeUndefined();
    f.update({ sources: [f.a, { ...f.b, generation: 'new-authorization' }, f.c], rows: [] });
    expect(f.expanded(sourceId(f.b))).toBe(false);
    expect(f.item(rowId(rows(f.b)[1]!))).toBeUndefined();
  });

  it('applies a restored branch map and explicit navigation only to their intended sources', () => {
    const f = fixture();
    f.update({ treeRestoration: { key: 'restored-page', tree: {
      branches: { 'provider:codex': false, 'provider:claude': true, [sourceId(f.a)]: true, [sourceId(f.b)]: false } } } });
    expect(f.expanded('provider:codex')).toBe(false);
    expect(f.expanded(sourceId(f.a))).toBe(true);
    expect(f.expanded(sourceId(f.b))).toBe(false);
    f.update({ treeRestoration: undefined, scope: { provider: 'codex', sourceId: f.c.sourceId, sort: 'activity' } });
    expect(f.expanded(sourceId(f.b))).toBe(false);
    expect(f.expanded(sourceId(f.c))).toBe(false);
    f.navigate(1);
    expect(f.expanded('provider:codex')).toBe(true);
    expect(f.expanded(sourceId(f.a))).toBe(true);
    expect(f.expanded(sourceId(f.b))).toBe(false);
    expect(f.expanded(sourceId(f.c))).toBe(true);
  });
});
