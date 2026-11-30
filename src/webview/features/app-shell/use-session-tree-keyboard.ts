import React from 'react';
import { projectSessionTree, reconcileSessionTreeFocus, sessionTreeNavigation, type SessionTreeNode } from './session-tree-keyboard';

const itemSelector = '[data-session-tree-item]';
const controlSelector = 'button, summary, a[href], input, select, textarea, [tabindex]';
function localControls(item: HTMLElement): HTMLElement[] {
  return [...item.querySelectorAll<HTMLElement>(controlSelector)].filter(control =>
    control.closest(itemSelector) === item && !control.matches(':disabled') && !control.closest('[hidden]')
    && !control.closest('details:not([open]) > :not(summary)') && control.getClientRects().length > 0);
}
function primaryControl(item: HTMLElement): HTMLElement | undefined {
  return [...item.querySelectorAll<HTMLElement>('button, summary, a[href]')].find(control => control.closest(itemSelector) === item);
}

export function useSessionTreeKeyboard(nodes: readonly SessionTreeNode[], deferringFocus = false, preferredRow?: string) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const elements = React.useRef(new Map<string, HTMLElement>());
  const previous = React.useRef(projectSessionTree(nodes));
  const [rawFocus, setRawFocus] = React.useState<string>();
  const ownedFocus = React.useRef(false);
  const [actionsId, setActionsId] = React.useState<string>();
  const visible = projectSessionTree(nodes);
  const all = new Map(projectSessionTree(nodes, true).map(node => [node.id, node]));
  const focused = reconcileSessionTreeFocus(rawFocus ?? preferredRow, visible, previous.current);
  const focus = (id: string | undefined): void => {
    if (id === undefined) return;
    setRawFocus(id);
    const element = elements.current.get(id);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'nearest' });
  };
  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || root.closest('[hidden], [inert]')) return;
    const pending = root.hidden;
    // Native row controls remain intact. F2 enters their ordinary Tab order.
    root.querySelectorAll<HTMLElement>(controlSelector).forEach(control => {
      const item = control.closest<HTMLElement>(itemSelector);
      if (control === item && pending) control.tabIndex = -1;
      else if (control !== item) control.tabIndex = !pending && item?.dataset.sessionTreeItem === actionsId ? 0 : -1;
    });
    const active = document.activeElement;
    if (preferredRow !== undefined && rawFocus === undefined) setRawFocus(preferredRow);
    if (!deferringFocus) {
      if (focused !== rawFocus && ownedFocus.current && (active === document.body || root.contains(active))) focus(focused);
      previous.current = visible;
    }
  });
  const leaveActions = (item: HTMLElement): void => {
    item.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(details => {
      if (details.closest(itemSelector) === item) details.open = false;
    });
    setActionsId(undefined);
    focus(item.dataset.sessionTreeItem);
  };
  const enterActions = (item: HTMLElement, menu: boolean): boolean => {
    if (menu) {
      const details = [...item.querySelectorAll<HTMLDetailsElement>('.studio-action-menu')].find(value => value.closest(itemSelector) === item);
      if (!details) return false;
      details.open = true;
      setActionsId(item.dataset.sessionTreeItem);
      details.querySelector<HTMLElement>('button:not(:disabled), [role="menuitem"]')?.focus();
      return true;
    }
    const primary = primaryControl(item);
    const controls = localControls(item).filter(control => control !== primary);
    if (!controls.length) return false;
    setActionsId(item.dataset.sessionTreeItem);
    controls[0]?.focus();
    return true;
  };
  return {
    rootRef,
    getItemProps(id: string): React.HTMLAttributes<HTMLElement> & { 'data-session-tree-item': string; ref: (element: HTMLElement | null) => void } {
      const node = all.get(id);
      return { role: 'treeitem', tabIndex: !deferringFocus && id === focused ? 0 : -1,
        'aria-level': node?.level, 'aria-posinset': node?.posInSet, 'aria-setsize': node?.setSize,
        'aria-expanded': node?.toggle ? node.expanded : undefined, 'aria-disabled': node?.disabled || undefined,
        'data-session-tree-item': id,
        ref: element => { if (element) elements.current.set(id, element); else elements.current.delete(id); },
        onFocus: event => { if (event.target === event.currentTarget) { setRawFocus(id); setActionsId(undefined); } },
      };
    },
    onFocusCapture(event: React.FocusEvent<HTMLDivElement>): void {
      ownedFocus.current = true;
      const target = event.target;
      const item = target.closest<HTMLElement>(itemSelector);
      if (!item) return;
      setRawFocus(item.dataset.sessionTreeItem);
      if (target !== item && target !== primaryControl(item)) setActionsId(item.dataset.sessionTreeItem);
    },
    onClickCapture(event: React.MouseEvent<HTMLDivElement>): void {
      const target = event.target as HTMLElement;
      const item = target.closest<HTMLElement>(itemSelector);
      if (item && primaryControl(item)?.contains(target)) {
        setRawFocus(item.dataset.sessionTreeItem);
        item.focus({ preventScroll: true });
      }
    },
    onBlurCapture(event: React.FocusEvent): void {
      if (event.relatedTarget instanceof Node && !rootRef.current?.contains(event.relatedTarget)) { ownedFocus.current = false; setActionsId(undefined); }
    },
    onContextMenu(event: React.MouseEvent<HTMLDivElement>): void {
      const item = (event.target as Element).closest<HTMLElement>(itemSelector);
      if (item && enterActions(item, true)) event.preventDefault();
    },
    onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const item = target.closest<HTMLElement>(itemSelector);
      if (!item || !rootRef.current?.contains(item)) return;
      if (event.key === 'Escape') {
        const disclosure = target.closest<HTMLDetailsElement>('details[open]') ?? [...item.querySelectorAll<HTMLDetailsElement>('details[open]')].find(value => value.closest(itemSelector) === item);
        if (disclosure || target !== item || actionsId === item.dataset.sessionTreeItem) {
          if (disclosure && disclosure.closest(itemSelector) === item) disclosure.open = false;
          leaveActions(item); event.preventDefault(); event.stopPropagation();
        }
        return;
      }
      if (target !== item) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey) || event.key === 'F2') {
        if (enterActions(item, event.key !== 'F2')) { event.preventDefault(); event.stopPropagation(); }
        return;
      }
      const node = visible.find(value => value.id === item.dataset.sessionTreeItem);
      if (!node) return;
      const next = sessionTreeNavigation(event.key, node, visible);
      if (next) {
        event.preventDefault(); event.stopPropagation();
        if (next.expand !== undefined) node.toggle?.(next.expand);
        if (next.focus !== undefined) focus(next.focus);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation();
        if (!node.disabled) {
          if (event.key === ' ' && node.toggle) node.toggle(!node.expanded);
          else node.activate();
        }
      }
    },
  };
}
