import React, { type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell, type AppShellProps } from '../../src/webview/features/app-shell/AppShell';
import { SessionsWorkbenchLayout } from '../../src/webview/sessions-workbench';
import { StudioInspectorPanel } from '../../src/webview/features/app-shell/StudioInspectorPanel';
import { clampDetailWidth, isOverlayDetailWorkspace } from '../../src/webview/features/detail-splitter/split-pane';

type Effect = { deps: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const hooks = vi.hoisted(() => ({ cursor: 0, dirty: false, slots: [] as unknown[], effects: [] as Array<() => void> }));

// The Node suite has no layout engine. Keep the real composition, hooks,
// measurement callbacks and width policies; supply only browser scheduling
// and measured geometry at their boundary.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a?: readonly unknown[], b?: readonly unknown[]): boolean =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const useState = <Value,>(initial: Value | (() => Value)) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === 'function' ? (initial as () => Value)() : initial;
    return [hooks.slots[index] as Value, (next: Value | ((value: Value) => Value)) => {
      const previous = hooks.slots[index] as Value;
      const value = typeof next === 'function' ? (next as (value: Value) => Value)(previous) : next;
      if (!Object.is(previous, value)) { hooks.slots[index] = value; hooks.dirty = true; }
    }] as const;
  };
  const useRef = <Value,>(initial: Value) => {
    const index = hooks.cursor++;
    hooks.slots[index] ??= { current: initial };
    return hooks.slots[index] as { current: Value };
  };
  const useMemo = <Value,>(factory: () => Value, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.slots[index] as { deps?: readonly unknown[]; value: Value } | undefined;
    if (!previous || !same(previous.deps, deps)) hooks.slots[index] = { deps, value: factory() };
    return (hooks.slots[index] as { value: Value }).value;
  };
  const useEffect = (setup: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.slots[index] as Effect | undefined;
    if (previous && same(previous.deps, deps)) return;
    const effect: Effect = { deps };
    hooks.slots[index] = effect;
    hooks.effects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const replacements = { useState, useRef, useMemo, useEffect, useLayoutEffect: useEffect,
    useCallback: <Value,>(callback: Value, deps: readonly unknown[]) => useMemo(() => callback, deps) };
  return { ...react, ...replacements, default: { ...react, ...replacements } };
});

function cleanup(): void {
  for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
  hooks.slots = []; hooks.effects = []; hooks.cursor = 0;
  vi.unstubAllGlobals();
}
afterEach(cleanup);

function find(node: ReactNode, predicate: (props: Record<string, unknown>) => boolean): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) { const match = find(child, predicate); if (match) return match; }
  }
  if (!React.isValidElement<Record<string, unknown>>(node)) return undefined;
  if (predicate(node.props)) return node;
  if (node.type === StudioInspectorPanel) return find(StudioInspectorPanel(node.props as React.ComponentProps<typeof StudioInspectorPanel>), predicate);
  return find([node.props.children, node.props.leading, node.props.trailing] as ReactNode[], predicate);
}

function fixture(initialContainer = 1100, preferred = 272, standalone = false, preferredDetail = 480) {
  cleanup();
  type Layout = 'overlay' | 'docked';
  let containerWidth = initialContainer;
  let drawer: AppShellProps['activeDrawer'] = 'none';
  let widthRevision = 0;
  let rightOpen = true;
  let forcedLayout: Layout | undefined;
  let visualOverride: number | undefined;
  let layout: Layout = 'docked';
  let visualWidth = 0;
  let position = 'static';
  let tree: ReactElement<Record<string, unknown>>;
  const persisted: number[] = [];
  const resizes = new Set<{ targets: Set<unknown>; emit: () => void }>();
  const mutations = new Set<{ options: MutationObserverInit; emit: () => void }>();
  class FixtureElement { constructor(readonly selector: string, readonly ancestors: readonly string[] = []) {}
    closest(selectors: string) { return selectors.split(/,\s*/u).some(selector => selector === this.selector || this.ancestors.includes(selector)) ? this : null; } }
  const focusInspectorToggle = vi.fn();
  const right = { hidden: false, contains: () => false, getBoundingClientRect: () => ({ width: visualWidth }) };
  const container = { get clientWidth() { return containerWidth; }, contains: (target: unknown) => target instanceof FixtureElement,
    querySelector: (selector: string) => {
    if (selector === '[data-studio-inspector-toggle]') return { focus: focusInspectorToggle };
    if (standalone) return selector === '.sessions-workbench-detail' ? right : null;
    // Model browser selector matching against the current workspace marker.
    if (selector.includes('[data-detail-layout=') && layout !== 'docked') return null;
    return selector.includes('.detail-drawer') && rightOpen ? right : null;
  } } as unknown as HTMLDivElement;
  const browser = new EventTarget();
  const browserDocument = Object.assign(new EventTarget(), { body: { classList: { add() {}, remove() {} } }, activeElement: undefined });
  const documentAdd = vi.spyOn(browserDocument, 'addEventListener'), documentRemove = vi.spyOn(browserDocument, 'removeEventListener');
  const removeDocumentListener = EventTarget.prototype.removeEventListener.bind(browserDocument);
  // Match browser capture cleanup: this Node EventTarget ignores boolean true
  // on removal, while the equivalent capture-options object removes it.
  documentRemove.mockImplementation((type, listener, options) => removeDocumentListener(type, listener,
    typeof options === 'boolean' ? { capture: options } : options));
  const windowAdd = vi.spyOn(browser, 'addEventListener'), windowRemove = vi.spyOn(browser, 'removeEventListener');
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', browserDocument);
  vi.stubGlobal('Element', FixtureElement);
  vi.stubGlobal('HTMLElement', FixtureElement);
  vi.stubGlobal('getComputedStyle', () => ({ position }));
  vi.stubGlobal('ResizeObserver', class {
    readonly targets = new Set<unknown>();
    constructor(readonly emit: () => void) { resizes.add(this); }
    observe(target: unknown): void { this.targets.add(target); }
    unobserve(target: unknown): void { this.targets.delete(target); }
    disconnect(): void { resizes.delete(this); }
  });
  vi.stubGlobal('MutationObserver', class {
    options: MutationObserverInit = {};
    constructor(readonly emit: () => void) {}
    observe(_target: unknown, options: MutationObserverInit): void { this.options = options; mutations.add(this); }
    disconnect(): void { mutations.delete(this); }
  });
  const notifyAttribute = (attribute: string): void => {
    for (const observer of mutations) if (observer.options.attributes
      && (!observer.options.attributeFilter || observer.options.attributeFilter.includes(attribute))) observer.emit();
  };
  let measuredContainer = 0;
  let measuredVisual = 0;
  let measuredLayout: Layout | undefined;
  let measuredHidden = false;
  function settle() {
    const frames: Array<{ left: number; workspace: number; layout: Layout }> = [];
    for (let turn = 0; turn < 16; turn++) {
      hooks.cursor = 0; hooks.dirty = false;
      tree = (standalone ? SessionsWorkbenchLayout({ leftOpen: drawer !== 'none', rightOpen,
        onToggleLeft: () => { drawer = drawer === 'none' ? 'sessions' : 'none'; hooks.dirty = true; },
        onToggleRight: () => { rightOpen = !rightOpen; hooks.dirty = true; },
        initialLeftPaneWidth: preferred, onLeftPaneWidthChange: width => persisted.push(width),
        sessions: null, center: null, detail: null }) : AppShell({ activeDrawer: drawer,
        initialLeftPaneWidth: preferred, leftPaneWidthRevision: widthRevision, onLeftPaneWidthChange: width => { preferred = width; persisted.push(width); },
        onToggleDrawer: next => { drawer = drawer === next ? 'none' : next; }, onCloseDrawer: () => { drawer = 'none'; },
        onOpenQuery: () => {}, children: null })) as ReactElement<Record<string, unknown>>;
      const ref = tree.props.ref as React.Ref<HTMLDivElement>;
      if (typeof ref === 'function') ref(container);
      else if (ref) ref.current = container;
      const styles = tree.props.style as Record<string, string>;
      const left = Number.parseInt(styles['--studio-left-pane-width']!, 10);
      const leftInFlow = standalone ? tree.props['data-left-open'] === 'true' && !tree.props['data-left-overlay'] : drawer !== 'none';
      const workspace = containerWidth - 40 - (leftInFlow ? left : 0);
      layout = forcedLayout ?? ((standalone ? tree.props['data-right-overlay'] : isOverlayDetailWorkspace(workspace)) ? 'overlay' : 'docked');
      // CSS supplies overlay visual geometry; the production split-width
      // policy supplies docked geometry. Neither is an expected test result.
      visualWidth = visualOverride ?? (standalone ? Number.parseFloat(styles['--studio-inspector-width']!)
        : layout === 'overlay' ? Math.min(520, workspace * 0.92) : clampDetailWidth(preferredDetail, workspace));
      position = layout === 'overlay' ? 'absolute' : 'static';
      right.hidden = standalone ? tree.props['data-right-open'] !== 'true' : !rightOpen;
      frames.push({ left, workspace, layout });
      for (const run of hooks.effects.splice(0)) run();
      if (measuredLayout !== layout) notifyAttribute('data-detail-layout');
      if (measuredHidden !== right.hidden) notifyAttribute('hidden');
      for (const observer of resizes) if ((measuredContainer !== containerWidth && observer.targets.has(container))
        || (measuredVisual !== visualWidth && observer.targets.has(right))) observer.emit();
      measuredContainer = containerWidth; measuredVisual = visualWidth; measuredLayout = layout; measuredHidden = right.hidden;
      if (!hooks.dirty) return { converged: true, frames, last: frames.at(-1)! };
    }
    return { converged: false, frames, last: frames.at(-1)! };
  }
  return { settle, persisted, focusInspectorToggle,
    listeners: () => ({ pointer: documentAdd.mock.calls.filter(([type]) => type === 'pointerdown').length
      - documentRemove.mock.calls.filter(([type]) => type === 'pointerdown').length,
      key: windowAdd.mock.calls.filter(([type]) => type === 'keydown').length - windowRemove.mock.calls.filter(([type]) => type === 'keydown').length }),
    dismiss(type: 'pointerdown' | 'keydown', selector: string, prevented = false, ancestors: readonly string[] = []) {
      const event = Object.assign(new Event(type, { cancelable: true }), { key: 'Escape', isComposing: false });
      Object.defineProperty(event, 'target', { value: new FixtureElement(selector, ancestors) });
      if (prevented) event.preventDefault();
      (type === 'pointerdown' ? browserDocument : browser).dispatchEvent(event);
      return event;
    },
    dispose: cleanup,
    pointer(type: string, clientX: number) {
      window.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, clientX }));
    },
    startDrag() {
      const separator = find(tree, props => props.controls === (standalone ? 'sessions-workbench-left' : 'studio-drawer'))!;
      const layout = separator.props.layout as { resize: { onPointerDown(event: unknown): void } };
      layout.resize.onPointerDown({ button: 0, pointerId: 1, clientX: 100,
        currentTarget: { setPointerCapture() {}, releasePointerCapture() {}, focus() {} }, preventDefault() {} });
    },
    navigateWidth(value: number) { preferred = value; widthRevision++; },
    clickRail(label: string) { (find(tree, props => props['aria-label'] === label)!.props.onClick as () => void)(); },
    togglePane(side: 'left' | 'right') {
      const id = side === 'left' ? 'sessions-workbench-left' : 'sessions-workbench-detail';
      (find(tree, props => props['aria-controls'] === id && props['aria-expanded'] !== undefined)!.props.onClick as () => void)();
    },
    closePane(side: 'left' | 'right') {
      const label = side === 'left' ? 'Close Agent Sessions pane' : 'Close Inspector';
      (find(tree, props => props['aria-label'] === label && props.className === 'icon-button')!.props.onClick as () => void)();
    },
    left(value: boolean) { drawer = value ? 'sessions' : 'none'; },
    panes() {
      const left = find(tree, props => props.id === 'sessions-workbench-left')!.props;
      const rightPane = find(tree, props => props.id === 'sessions-workbench-detail')!.props;
      const leftToggle = find(tree, props => props['aria-controls'] === 'sessions-workbench-left' && props['aria-expanded'] !== undefined)!.props;
      const rightToggle = find(tree, props => props['aria-controls'] === 'sessions-workbench-detail' && props['aria-expanded'] !== undefined)!.props;
      return { leftVisible: !left.hidden, rightVisible: !rightPane.hidden, leftInert: left.inert, rightInert: rightPane.inert,
        leftExpanded: leftToggle['aria-expanded'], rightExpanded: rightToggle['aria-expanded'],
        separator: find(tree, props => props.controls === 'sessions-workbench-left') !== undefined };
    },
    width(value: number) { containerWidth = value; },
    right(value: boolean) { rightOpen = value; },
    layout(value: Layout, visual: number) { forcedLayout = value; visualOverride = visual; },
    preferred: () => tree.props['data-left-preferred-width'],
    rightObserved: () => [...resizes].some(observer => observer.targets.has(right)),
    inspectorWidth: () => Number.parseFloat((tree.props.style as Record<string, string>)['--studio-inspector-width']!),
    inspectorPreferred: () => tree.props['data-inspector-preferred-width'],
  };
}

describe('AppShell measured left/right layout feedback', () => {
  it('leaves attached record activation to its click owner while blank grid and header input still dismiss', () => {
    const view = fixture(1400, 272, true); view.settle();
    for (const target of ['.data-grid-row', '.cell-text']) {
      view.dismiss('pointerdown', target, false, ['.studio-attached-reader [role="row"][data-row-ordinal]']); view.settle();
      expect(view.panes().rightVisible).toBe(true);
      expect(view.listeners()).toEqual({ pointer: 1, key: 1 });
    }
    for (const target of ['.virtual-space', '.data-grid-header', '[role="row"][data-row-ordinal]']) {
      view.dismiss('pointerdown', target); view.settle();
      expect(view.panes().rightVisible, target).toBe(false);
      expect(view.listeners()).toEqual({ pointer: 0, key: 0 });
      view.togglePane('right'); view.settle();
    }
    expect(view.persisted).toEqual([]);
  });

  it('owns one dismiss listener pair, preserves pane and resize input, and releases handlers on close and unmount', () => {
    const view = fixture(1400, 272, true); view.settle();
    expect(view.listeners()).toEqual({ pointer: 1, key: 1 });
    for (const scope of ['.detail-splitter', '.studio-left-splitter', '.sessions-workbench-sessions', '.studio-workspace-tabs']) {
      view.dismiss('pointerdown', scope); view.settle();
      expect(view.panes().rightVisible).toBe(true);
    }
    view.dismiss('pointerdown', '.sessions-workbench-center'); view.settle();
    expect(view.panes().rightVisible).toBe(false);
    expect(view.listeners()).toEqual({ pointer: 0, key: 0 });
    view.togglePane('right'); view.settle();
    expect(view.listeners()).toEqual({ pointer: 1, key: 1 });
    view.dismiss('keydown', '.sessions-workbench-detail', true); view.settle();
    expect(view.panes().rightVisible).toBe(true);
    expect(view.dismiss('keydown', '.sessions-workbench-detail').defaultPrevented).toBe(true);
    view.settle();
    expect(view.panes().rightVisible).toBe(false);
    expect(view.focusInspectorToggle).toHaveBeenCalledWith({ preventScroll: true });
    expect(view.listeners()).toEqual({ pointer: 0, key: 0 });
    view.togglePane('right'); view.settle();
    expect(view.listeners()).toEqual({ pointer: 1, key: 1 });
    view.dispose();
    expect(view.listeners()).toEqual({ pointer: 0, key: 0 });
  });

  it('activates Sessions repeatedly without closing navigation or the independent Inspector', () => {
    const view = fixture(1400, 340, true); view.settle();
    view.clickRail('Agent Sessions'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: true });
    view.clickRail('Agent Sessions'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: true });
    view.togglePane('left'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: false, rightVisible: true });
    expect(view.preferred()).toBe(340);
    expect(view.persisted).toEqual([]);
  });
  it('shows the Sessions tree for initial narrow standalone state with both panes requested', () => {
    const view = fixture(360, 500, true);
    view.left(true);
    expect(view.settle().converged).toBe(true);
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: false, leftInert: false, rightInert: true,
      leftExpanded: true, rightExpanded: false, separator: true });
    expect(view.preferred()).toBe(500);
    expect(view.persisted).toEqual([]);
  });

  it('gives the last explicit standalone pane open exclusive narrow visibility and keeps explicit closes closed', () => {
    const view = fixture(360, 272, true);
    view.settle();
    view.togglePane('left'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: false, leftExpanded: true, rightExpanded: false, separator: true });
    view.togglePane('right'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: false, rightVisible: true, leftInert: true, rightInert: false,
      leftExpanded: false, rightExpanded: true, separator: false });
    view.closePane('right'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: false, rightVisible: false, separator: false });
    expect(view.persisted).toEqual([]);
  });

  it('keeps standalone panes independent wide and honors the last open when becoming narrow without saving clamped width', () => {
    const view = fixture(1400, 500, true);
    view.settle(); view.togglePane('left'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: true, separator: true });
    view.togglePane('right'); view.settle(); view.togglePane('right'); view.settle();
    view.width(360); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: false, rightVisible: true, separator: false });
    view.togglePane('left'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: false, separator: true });
    expect(view.preferred()).toBe(500);
    view.width(1400);
    expect(view.settle().last.left).toBe(500);
    view.togglePane('right'); view.settle();
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: true, separator: true });
    expect(view.persisted).toEqual([]);
  });

  it('keeps multiple drag moves alive through local preference updates, then retires the gesture on navigation', () => {
    const view = fixture(1400, 272); view.settle(); view.clickRail('Agent Sessions'); view.settle();
    view.startDrag();
    view.pointer('pointermove', 120); view.settle();
    view.pointer('pointermove', 140); view.settle();
    expect(view.persisted).toEqual([292, 312]);
    view.navigateWidth(410); view.settle();
    view.pointer('pointermove', 160); view.settle();
    expect(view.preferred()).toBe(410);
    expect(view.persisted).toEqual([292, 312]);
    view.pointer('pointerup', 160);
  });
  it('applies navigation width to an existing mounted pane and keeps its preference across clamping', () => {
    const view = fixture(1100, 272);
    view.settle(); view.clickRail('Agent Sessions'); view.settle();
    view.navigateWidth(500);
    expect(view.settle().converged).toBe(true);
    expect(view.preferred()).toBe(500);
    view.width(700); view.settle();
    expect(view.preferred()).toBe(500);
    view.width(1400);
    expect(view.settle().last.left).toBe(500);
    expect(view.persisted).toEqual([]);
  });
  it('settles with a widened docked Inspector while opening and closing the left pane', () => {
    const view = fixture(1138.4, 272, false, 633);
    const closed = view.settle();
    expect(closed.converged).toBe(true);
    expect(closed.last.workspace).toBeCloseTo(1098.4);
    view.clickRail('Agent Sessions');
    const opened = view.settle();
    expect(opened.converged, JSON.stringify(opened.frames)).toBe(true);
    expect(opened.last.left).toBe(272);
    expect(opened.last.layout).toBe('docked');
    expect(opened.last.workspace).toBeCloseTo(826.4);
    expect(clampDetailWidth(633, opened.last.workspace)).toBe(361);
    expect(opened.last.workspace - 361 - 5).toBeCloseTo(460.4);
    view.clickRail('Agent Sessions');
    expect(view.settle().converged).toBe(true);
    view.clickRail('Agent Sessions');
    expect(view.settle().last).toEqual(opened.last);
    expect(view.preferred()).toBe(272);
    expect(view.persisted).toEqual([]);
  });

  it.each(['History and Collections', 'Agent Sessions', 'Import and Paste'])('settles after opening %s with a non-modal overlay Inspector', label => {
    const view = fixture();
    expect(view.settle().converged).toBe(true);
    view.clickRail(label);
    const result = view.settle();
    expect(result.converged, JSON.stringify(result.frames)).toBe(true);
    expect(result.last).toEqual({ left: 272, workspace: 788, layout: 'overlay' });
    expect(view.settle().frames).toEqual([result.last]);
    expect(view.persisted).toEqual([]);
  });

  it.each([1039, 1040, 1112, 1113])('converges across Inspector layout boundary at shell width %i', width => {
    const view = fixture(width);
    view.settle(); view.clickRail('Agent Sessions');
    expect(view.settle().converged).toBe(true);
    expect(view.settle().frames).toHaveLength(1);
    view.clickRail('Agent Sessions');
    expect(view.settle().converged).toBe(true);
    view.clickRail('Agent Sessions');
    expect(view.settle().converged).toBe(true);
    expect(view.preferred()).toBe(272);
    expect(view.persisted).toEqual([]);
  });

  it('remeasures layout-only transitions, reattaches the docked observer and retains the preferred width', () => {
    const view = fixture(1100, 500);
    view.layout('overlay', 400); view.settle(); view.clickRail('Agent Sessions');
    expect(view.settle().last.left).toBe(500);
    view.layout('docked', 400);
    expect(view.settle().last.left).toBe(340);
    expect(view.rightObserved()).toBe(true);
    view.layout('overlay', 400);
    expect(view.settle().last.left).toBe(500);
    expect(view.rightObserved()).toBe(false);
    expect(view.preferred()).toBe(500);
    expect(view.persisted).toEqual([]);
  });

  it('preserves standalone width when the measured Inspector overlays and reserves it only when docked', () => {
    const view = fixture(1100, 500, true);
    view.settle(); view.clickRail('Agent Sessions');
    expect(view.settle().last).toEqual({ left: 500, workspace: 560, layout: 'overlay' });
    view.right(false);
    expect(view.settle().last.left).toBe(500);
    view.right(true);
    expect(view.settle().last.left).toBe(500);
    view.width(1040);
    expect(view.settle().last).toEqual({ left: 500, workspace: 500, layout: 'overlay' });
    view.width(1100);
    expect(view.settle().last.left).toBe(500);
    view.width(1400);
    expect(view.settle().last).toEqual({ left: 500, workspace: 860, layout: 'docked' });
    expect(view.inspectorWidth()).toBe(395);
    expect(view.preferred()).toBe(500);
    expect(view.persisted).toEqual([]);
  });

  it('keeps large standalone preferences while clamping the overlaid Inspector to its measured workspace at 800', () => {
    const view = fixture(1280, 492, true);
    view.settle(); view.togglePane('left');
    expect(view.settle().last.left).toBe(492);
    view.width(800);
    const compact = view.settle();
    expect(compact.converged).toBe(true);
    expect(compact.last).toEqual({ left: 492, workspace: 268, layout: 'overlay' });
    expect(view.panes()).toMatchObject({ leftVisible: true, rightVisible: true, separator: true });
    expect(view.preferred()).toBe(492);
    expect(view.inspectorWidth()).toBe(256);
    expect(view.inspectorPreferred()).toBe(480);
    view.width(1280);
    expect(view.settle().last.left).toBe(492);
    expect(view.persisted).toEqual([]);
  });
});
