import { useEffect, type RefObject } from 'react';

interface MenuRegistration {
  order: number;
  readonly restoreFocus: (() => void) | undefined;
}
const menus = new Map<HTMLDetailsElement, MenuRegistration>();
let openSequence = 0;

function dismissOutside(event: Event): void {
  const target = event.target;
  if (!(target instanceof Node)) {
    return;
  }

  for (const menu of menus.keys()) {
    if (menu.open && !menu.contains(target)) {
      menu.open = false;
    }
  }
}

function dismissOnEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return;
  }
  if (typeof Element !== 'undefined'
    && event.target instanceof Element
    && event.target.closest('[data-query-studio]') !== null) {
    return;
  }

  const openMenus = [...menus.entries()].filter(([menu]) => menu.open);
  if (openMenus.length === 0) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  let focusMenu = openMenus.find(([menu]) => menu.contains(document.activeElement))?.[0]
    ?? openMenus.sort((left, right) => right[1].order - left[1].order)[0]?.[0];
  for (const [menu] of openMenus) {
    // The outer summary remains visible after the entire nested chain closes.
    if (focusMenu && menu.contains(focusMenu)) {
      focusMenu = menu;
    }
    menu.open = false;
  }
  const restoreFocus = focusMenu && menus.get(focusMenu)?.restoreFocus;
  if (restoreFocus) restoreFocus();
  else focusMenu?.querySelector<HTMLElement>(':scope > summary')?.focus();
}

function registerMenu(menu: HTMLDetailsElement, restoreFocus: (() => void) | undefined): () => void {
  const registration = { order: menu.open ? ++openSequence : 0, restoreFocus };
  const onToggle = (): void => {
    if (menu.open) {
      registration.order = ++openSequence;
      for (const other of menus.keys()) {
        if (other.open && !menu.contains(other) && !other.contains(menu)) {
          other.open = false;
        }
      }
    }
  };

  if (menus.size === 0) {
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside, true);
    document.addEventListener('keydown', dismissOnEscape, true);
  }
  menus.set(menu, registration);
  menu.addEventListener('toggle', onToggle);

  return () => {
    menu.removeEventListener('toggle', onToggle);
    menus.delete(menu);
    if (menus.size === 0) {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside, true);
      document.removeEventListener('keydown', dismissOnEscape, true);
    }
  };
}

export function useLightDismiss(ref: RefObject<HTMLDetailsElement | null>, restoreFocus?: () => void): void {
  useEffect(() => {
    const menu = ref.current;
    return menu ? registerMenu(menu, restoreFocus) : undefined;
  }, [ref, restoreFocus]);
}
