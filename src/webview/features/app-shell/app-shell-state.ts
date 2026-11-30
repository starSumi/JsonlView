export type AppDrawer = 'history' | 'sessions' | 'import' | 'diagnostics' | 'collections' | 'previews' | 'mcp' | 'operations';
export type ActiveAppDrawer = 'none' | AppDrawer;

export function restoreAppDrawer(value: unknown): ActiveAppDrawer {
  return value === 'history' || value === 'sessions' || value === 'import' || value === 'diagnostics'
    || value === 'collections' || value === 'previews' || value === 'mcp' || value === 'operations' ? value : 'none';
}

export function isAppLeftPaneOpen(drawer: ActiveAppDrawer, queryOpen = false, queryDocked = false): boolean {
  return drawer !== 'none' || (queryOpen && queryDocked);
}

export function toggleAppDrawer(current: ActiveAppDrawer, requested: AppDrawer): ActiveAppDrawer {
  return current === requested ? 'none' : requested;
}

export function shouldCloseAppDrawer(event: {
  key: string;
  defaultPrevented: boolean;
  isComposing: boolean;
}, activeDrawer: ActiveAppDrawer, higherOverlayOpen: boolean): boolean {
  return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing
    && activeDrawer !== 'none' && !higherOverlayOpen;
}

export function canRestoreAppShellFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  return element?.isConnected === true
    && !element.matches(':disabled') && !element.closest('[hidden], [inert]')
    && element.getClientRects().length > 0;
}
