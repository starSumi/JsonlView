import React from 'react';
import { createPortal } from 'react-dom';
import { studioWorkspaceLabels, type StudioWorkspaceRoute, type StudioWorkspaceTabAction } from './studio-workspace-state';

export interface WorkspaceTabMenuTarget {
  readonly route: StudioWorkspaceRoute | null;
  readonly kind: 'context' | 'overflow';
  readonly x: number;
  readonly y: number;
  readonly invoker: HTMLElement;
}

export function StudioWorkspaceTabMenu({ target, routes, pinned, canReopen, onAction, onActivate, onDismiss }: {
  readonly target: WorkspaceTabMenuTarget;
  readonly routes: readonly StudioWorkspaceRoute[];
  readonly pinned: readonly StudioWorkspaceRoute[];
  readonly canReopen: boolean;
  readonly onAction: (action: StudioWorkspaceTabAction) => void;
  readonly onActivate: (route: StudioWorkspaceRoute) => void;
  readonly onDismiss: (restoreFocus?: boolean) => void;
}): React.JSX.Element {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(6, Math.min(target.x, window.innerWidth - bounds.width - 6))}px`;
    menu.style.top = `${Math.max(6, Math.min(target.y, window.innerHeight - bounds.height - 6))}px`;
    menu.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }, [target]);
  React.useEffect(() => {
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) onDismiss(false);
    };
    const resized = (): void => onDismiss(false);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', resized);
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('resize', resized); };
  }, [onDismiss]);
  const button = (label: string, callback: () => void, disabled = false, current = false): React.JSX.Element => <button
    key={label} type="button" role="menuitem" tabIndex={-1} disabled={disabled}
    aria-current={current ? 'page' : undefined}
    onClick={() => { onDismiss(false); callback(); }}>{label}</button>;
  const { route } = target;
  const at = route === null ? -1 : routes.indexOf(route);
  const isPinned = route !== null && pinned.includes(route);
  const close = (mode: 'current' | 'others' | 'left' | 'right' | 'all'): void => onAction({ type: 'close', route, mode });
  const movable = (offset: number): boolean => at >= 0 && routes[at + offset] !== undefined
    && pinned.includes(routes[at + offset]!) === isPinned;
  const closable = (candidate: StudioWorkspaceRoute): boolean => !pinned.includes(candidate);
  return createPortal(<div ref={ref} className="studio-workspace-tab-menu jv-scroll-popover" role="menu"
    aria-label={target.kind === 'overflow' ? 'Open workspaces' : 'Workspace tab actions'}
    style={{ left: target.x, top: target.y }} onKeyDown={event => {
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'ArrowDown' ? buttons[(index + 1) % buttons.length]
        : event.key === 'ArrowUp' ? buttons[(index - 1 + buttons.length) % buttons.length]
          : event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons.at(-1) : undefined;
      if (next) { event.preventDefault(); next.focus(); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDismiss(true); }
      if (event.key === 'Tab') onDismiss(false);
    }}>
    {target.kind === 'overflow' ? <>
      {routes.map(candidate => button(`${candidate === target.route ? '✓ ' : ''}${pinned.includes(candidate) ? '⌖ ' : ''}${studioWorkspaceLabels[candidate]}`, () => onActivate(candidate), false, candidate === target.route))}
      {routes.length === 0 ? <p>No open workspaces</p> : null}
    </> : <>
      {route !== null ? <>
        {button(isPinned ? 'Unpin workspace' : 'Pin workspace', () => onAction({ type: 'pin', route }))}
        {button('Move workspace left', () => onAction({ type: 'moveBy', route, delta: -1 }), !movable(-1))}
        {button('Move workspace right', () => onAction({ type: 'moveBy', route, delta: 1 }), !movable(1))}
        <hr />
        {button('Close workspace', () => close('current'), isPinned)}
        {button('Close other workspaces', () => close('others'), !routes.some(candidate => candidate !== route && closable(candidate)))}
        {button('Close workspaces to the left', () => close('left'), !routes.slice(0, at).some(closable))}
        {button('Close workspaces to the right', () => close('right'), !routes.slice(at + 1).some(closable))}
      </> : null}
      {button('Close all workspaces', () => close('all'), !routes.some(closable))}
      <hr />
      {button('Reopen closed workspace', () => onAction({ type: 'reopen' }), !canReopen)}
      {pinned.length > 0 ? <p>Pinned workspaces stay open. Unpin to close.</p> : null}
    </>}
  </div>, document.body);
}
