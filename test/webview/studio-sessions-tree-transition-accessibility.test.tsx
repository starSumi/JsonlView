import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StudioSessionRow, StudioSessionSource } from '../../src/shared/contracts/studio-sessions';
import { StudioSessionsTree } from '../../src/webview/features/app-shell/StudioSessionsTree';
import { sessionTreePageKey } from '../../src/webview/features/app-shell/session-tree-pages';

type Effect = { deps?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const host = vi.hoisted(() => ({ cursor: 0, dirty: false, slots: [] as unknown[], effects: [] as Array<() => void> }));
// The production tree and keyboard hook run together; only React's Node host is replaced.
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const useState = <T,>(initial?: T | (() => T)) => {
    const slot = host.cursor++;
    if (!(slot in host.slots)) host.slots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [host.slots[slot], (next: T | ((previous: T) => T)) => {
      const previous = host.slots[slot] as T;
      const value = typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
      if (!Object.is(previous, value)) { host.slots[slot] = value; host.dirty = true; }
    }] as const;
  };
  const useRef = <T,>(initial: T) => {
    const slot = host.cursor++; host.slots[slot] ??= { current: initial };
    return host.slots[slot] as { current: T };
  };
  const useEffect = (setup: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const slot = host.cursor++; const previous = host.slots[slot] as Effect | undefined;
    if (previous?.deps && deps && previous.deps.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps![i]))) return;
    const effect: Effect = { deps }; host.slots[slot] = effect;
    host.effects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const hooks = { useState, useRef, useEffect, useLayoutEffect: useEffect };
  return { ...react, ...hooks, default: { ...react, ...hooks } };
});

type Element = ReactElement<{ children?: ReactNode; [key: string]: unknown }>;
function find(node: ReactNode, predicate: (element: Element) => boolean): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) { const result = find(child, predicate); if (result) return result; }
  } else if (node && typeof node === 'object' && 'props' in node) {
    const element = node as Element;
    return predicate(element) ? element : find(element.props.children, predicate);
  }
  return undefined;
}
function pathTo(node: ReactNode, target: Element): Element[] {
  if (Array.isArray(node)) {
    for (const child of node) { const path = pathTo(child, target); if (path.length) return path; }
  } else if (node && typeof node === 'object' && 'props' in node) {
    const element = node as Element;
    if (element === target) return [element];
    const path = pathTo(element.props.children, target);
    if (path.length) return [element, ...path];
  }
  return [];
}
class TreeElement {
  readonly hidden = false;
  readonly dataset: { sessionTreeItem?: string | undefined };
  constructor(id?: string) { this.dataset = { sessionTreeItem: id }; }
  closest(selector: string) { return selector === '[data-session-tree-item]' && this.dataset.sessionTreeItem ? this : null; }
  contains(value: unknown) { return value instanceof TreeElement; }
  querySelectorAll() { return []; }
  focus() {}
  scrollIntoView() {}
}
const rowId = (row: StudioSessionRow) => JSON.stringify(['session', row.providerId, row.sourceId, row.nativeId]);
function source(id: string): StudioSessionSource {
  return { provider: 'codex', sourceId: id, label: `Source ${id}`, generation: `generation-${id}`, status: 'cached', count: 1, hasMore: false,
    reference: { providerId: 'codex', sourceId: id, nativeId: '@source', referenceKind: 'source' } };
}
function row(owner: StudioSessionSource, nativeId: string, hasChildren = false): StudioSessionRow {
  return { providerId: owner.provider, sourceId: owner.sourceId, generation: owner.generation, nativeId, label: nativeId, kind: 'session', hasChildren };
}
function fixture() {
  const a = source('a'); const b = source('b'); const parent = row(a, 'parent-a', true);
  const leaf = row(a, 'session-a'); const child = row(a, 'child a'); const other = row(b, 'session-b');
  const target = { ...parent, sort: 'activity' as const }; const onMenu = vi.fn();
  let state: Parameters<typeof StudioSessionsTree>[0]['state'] = {
    scope: { provider: 'all', sort: 'activity' }, sources: [a, b], rows: [parent, leaf, other], enabled: true, busy: false,
    hasNext: false, hasPrevious: false, onScope: vi.fn(), onAction: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn(), onBranch: vi.fn(), onBranchCollapse: vi.fn(),
    branchPages: { [sessionTreePageKey(target)]: { target, token: 1, open: true, busy: false, rows: [child], cursors: [undefined] } },
  };
  let view: ReactNode;
  const commit = () => {
    let renders = 0;
    do {
      if (++renders > 20) throw new Error('Tree did not settle');
      host.cursor = 0; host.dirty = false;
      view = StudioSessionsTree({ state, providers: [{ id: 'codex', label: 'Codex' }], onConnect: vi.fn(), renderSourceActions: () => null,
        renderSession: (item, open, disclosure) => <>{disclosure}<button type="button" aria-label={`Open ${item.label}`} onClick={open}>{item.label}</button>
          <button type="button" aria-label={`Actions for ${item.label}`} onClick={() => onMenu(item.nativeId)}>Actions</button></> });
      const tree = find(view, element => element.props.role === 'tree')!;
      (tree.props.ref as { current: TreeElement }).current = new TreeElement();
      for (const effect of host.effects.splice(0)) effect();
    } while (host.dirty);
  };
  const item = (value: StudioSessionRow) => find(view, element => element.props['data-session-tree-item'] === rowId(value))!;
  const key = (value: StudioSessionRow, pressed: string) => {
    const tree = find(view, element => element.props.role === 'tree')!;
    (tree.props.onKeyDown as (event: unknown) => void)({ target: new TreeElement(rowId(value)), key: pressed,
      nativeEvent: { isComposing: false, keyCode: 0 }, preventDefault() {}, stopPropagation() {} });
    commit();
  };
  const control = (value: StudioSessionRow, label: string) => find(item(value).props.children, element => element.props['aria-label'] === label)!;
  const click = (value: StudioSessionRow, label = `Open ${value.label}`) => {
    const button = control(value, label);
    (button.props.onClick as () => void)(); commit();
  };
  const expectOperable = (button: Element) => {
    const path = pathTo(view, button); expect(path.length).toBeGreaterThan(0);
    // WAI-ARIA 1.2: aria-disabled applies to every focusable descendant.
    expect(path.filter(element => element.props['aria-disabled'] === true || element.props['aria-disabled'] === 'true')).toEqual([]);
    expect(button.props.disabled).not.toBe(true);
  };
  const description = (value: StudioSessionRow) => {
    const id = item(value).props['aria-describedby']; expect(id).toEqual(expect.any(String));
    return find(view, element => element.props.id === id)!;
  };
  const update = (patch: Partial<typeof state>) => { state = { ...state, ...patch }; commit(); };
  commit();
  return { a, b, parent, leaf, child, other, item, key, click, control, expectOperable, description, onMenu, update, state: () => state };
}
beforeEach(() => {
  host.cursor = 0; host.dirty = false; host.slots = []; host.effects = [];
  vi.stubGlobal('HTMLElement', TreeElement); vi.stubGlobal('document', { activeElement: undefined, body: {} });
});
afterEach(() => {
  for (const slot of host.slots) (slot as Effect | undefined)?.cleanup?.();
  vi.unstubAllGlobals();
});

it('describes retained stale opens as unavailable while B opens and fresh A recovers', () => {
  const f = fixture();
  f.key(f.parent, ' '); expect(f.item(f.parent).props['aria-expanded']).toBe(true);
  f.update({ busy: true, sources: [{ ...f.a, status: 'loading' }, f.b] });
  expect(f.item(f.leaf).props['aria-disabled']).toBeUndefined();
  expect(f.description(f.leaf).props).toMatchObject({ role: 'status', children: expect.stringContaining('Opening is unavailable') });
  const statusIds = [f.parent, f.child, f.leaf].map(value => String(f.description(value).props.id));
  expect(new Set(statusIds).size).toBe(statusIds.length);
  expect(statusIds.every(id => !/\s/u.test(id))).toBe(true);
  expect(f.item(f.other).props['aria-disabled']).toBeUndefined();
  expect(f.item(f.other).props['aria-describedby']).toBeUndefined();
  f.key(f.leaf, 'Enter'); f.click(f.leaf); expect(f.state().onAction).not.toHaveBeenCalled();
  f.key(f.other, 'Enter'); f.click(f.other);
  expect(f.state().onAction).toHaveBeenCalledTimes(2);
  expect(f.state().onAction).toHaveBeenLastCalledWith({ type: 'open', selected: {
    sourceId: f.b.sourceId, generation: f.b.generation, nativeId: f.other.nativeId,
  } }, expect.anything());
  f.key(f.parent, ' '); expect(f.item(f.parent).props['aria-expanded']).toBe(false);
  expect(f.state().onBranchCollapse).toHaveBeenCalledWith(expect.objectContaining({ nativeId: f.parent.nativeId }));
  const fresh = { ...f.a, generation: 'fresh-generation-a' };
  f.update({ busy: false, sources: [fresh, f.b], rows: [row(fresh, f.parent.nativeId, true), row(fresh, f.leaf.nativeId), f.other] });
  expect(f.item(f.leaf).props['aria-disabled']).toBeUndefined();
  expect(f.item(f.leaf).props['aria-describedby']).toBeUndefined();
  expect(find(f.item(f.leaf).props.children, element => element.props.role === 'status')).toBeUndefined();
  f.key(f.leaf, 'Enter');
  expect(f.state().onAction).toHaveBeenLastCalledWith({ type: 'open', selected: {
    sourceId: fresh.sourceId, generation: fresh.generation, nativeId: f.leaf.nativeId,
  } }, expect.anything());
});

it('keeps stale disclosure and nested row actions operable without a disabled ancestor', () => {
  const f = fixture(); f.key(f.parent, ' ');
  f.update({ busy: true, sources: [{ ...f.a, status: 'loading' }, f.b] });
  for (const value of [f.parent, f.child, f.other]) {
    const label = `Actions for ${value.label}`;
    f.expectOperable(f.control(value, label)); f.click(value, label);
    expect(f.onMenu).toHaveBeenLastCalledWith(value.nativeId);
  }
  const disclosure = `Collapse children of ${f.parent.label}`;
  f.expectOperable(f.control(f.parent, disclosure));
  f.click(f.parent, disclosure); expect(f.item(f.parent).props['aria-expanded']).toBe(false);
  expect(f.state().onBranchCollapse).toHaveBeenCalledWith(expect.objectContaining({ nativeId: f.parent.nativeId }));
  f.key(f.parent, ' '); expect(f.item(f.parent).props['aria-expanded']).toBe(true);
  f.expectOperable(f.control(f.child, `Actions for ${f.child.label}`));
  f.key(f.child, 'Enter'); f.click(f.child); expect(f.state().onAction).not.toHaveBeenCalled();
});
