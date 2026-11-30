import React from 'react';
import { ChevronDown, Ellipsis, Pin, X } from 'lucide-react';
import { useManualTabs } from '@webview/shared/hooks/use-manual-tabs';
import { studioWorkspaceLabels, type StudioWorkspaceRoute, type StudioWorkspaceTabAction } from './studio-workspace-state';
import { StudioWorkspaceTabMenu, type WorkspaceTabMenuTarget } from './StudioWorkspaceTabMenu';
import { receiveStudioImportDrag } from './studio-drop';

export const workspaceTabId = (route: StudioWorkspaceRoute): string => `studio-workspace-tab-${route}`;
export const workspacePanelId = (route: StudioWorkspaceRoute): string => `studio-workspace-panel-${route}`;
export const workspacePanelProps = (route: StudioWorkspaceRoute): React.HTMLAttributes<HTMLElement> => ({
  id: workspacePanelId(route), role: 'tabpanel', 'aria-labelledby': workspaceTabId(route), tabIndex: 0,
});

/** Manual activation keeps arrow-key exploration from starting Host observations. */
export function StudioWorkspaceTabs({ routes, active, onActivate, documentTitle, pinned = [], canReopen = false, onAction, leading, trailing, onImportDrop }: {
  readonly routes: readonly StudioWorkspaceRoute[];
  readonly active: StudioWorkspaceRoute | null;
  readonly onActivate: (route: StudioWorkspaceRoute) => void;
  readonly documentTitle?: string | undefined;
  readonly pinned?: readonly StudioWorkspaceRoute[];
  readonly canReopen?: boolean;
  readonly onAction?: ((action: StudioWorkspaceTabAction) => void) | undefined;
  readonly leading?: React.ReactNode;
  readonly trailing?: React.ReactNode;
  readonly onImportDrop?: ((transfer: DataTransfer) => void) | undefined;
}): React.JSX.Element {
  const tabs = useManualTabs({ ids: routes, activeId: active ?? 'sessions', onActivate, idPrefix: 'studio-workspace' });
  const ref = React.useRef<HTMLDivElement>(null);
  const previous = React.useRef({ routes, active });
  const pendingFocus = React.useRef(false);
  const dragged = React.useRef<StudioWorkspaceRoute | undefined>(undefined);
  const menuInvoker = React.useRef<HTMLElement | null>(null);
  const [menu, setMenu] = React.useState<WorkspaceTabMenuTarget>();
  const dismiss = React.useCallback((restoreFocus = false): void => {
    setMenu(undefined);
    const invoker = menuInvoker.current;
    if (restoreFocus && invoker?.isConnected && !invoker.closest('[hidden], [inert]')) invoker.focus({ preventScroll: true });
  }, []);
  const action = (value: StudioWorkspaceTabAction): void => { pendingFocus.current = true; setMenu(undefined); onAction?.(value); };
  React.useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { routes, active };
    const removedActive = old.active !== null && old.routes.includes(old.active) && !routes.includes(old.active);
    if (pendingFocus.current || removedActive) {
      pendingFocus.current = false;
      const shell = ref.current?.parentElement;
      const target = active === null ? shell?.querySelector<HTMLElement>('.studio-rail-action')
        : ref.current?.querySelector<HTMLElement>(`#${workspaceTabId(active)}`);
      target?.focus({ preventScroll: true });
    }
    if (active !== null) ref.current?.querySelector<HTMLElement>(`#${workspaceTabId(active)}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active, routes]);
  const openMenu = (kind: WorkspaceTabMenuTarget['kind'], route: StudioWorkspaceRoute | null, invoker: HTMLElement, x?: number, y?: number): void => {
    const bounds = invoker.getBoundingClientRect();
    menuInvoker.current = invoker;
    setMenu({ kind, route, invoker, x: x ?? bounds.left, y: y ?? bounds.bottom });
  };
  return <div className="studio-workspace-tabs" ref={ref}>
    {leading}
    <nav {...tabs.tabListProps} className="studio-workspace-tab-list jv-scroll-hover" aria-label="Studio workspaces">
      {routes.map(route => {
        const props = tabs.getTabProps(route);
        const isPinned = pinned.includes(route);
        return <div key={route} className="studio-workspace-tab-item" data-active={active === route}>
          <button type="button" {...props} className="studio-workspace-tab"
          draggable={onAction !== undefined} onDragStart={event => {
            dragged.current = route; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-jsonlview-workspace-tab', route);
          }} onDragEnd={() => { dragged.current = undefined; }} onDragOver={event => {
            if (route === 'import' && onImportDrop && receiveStudioImportDrag(event)) return;
            if (dragged.current !== undefined && event.dataTransfer.types.includes('application/x-jsonlview-workspace-tab')
              && pinned.includes(dragged.current) === isPinned) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; }
          }} onDrop={event => {
            if (route === 'import' && onImportDrop && receiveStudioImportDrag(event)) { onImportDrop(event.dataTransfer); return; }
            const moving = dragged.current; dragged.current = undefined;
            if (moving === undefined || !event.dataTransfer.types.includes('application/x-jsonlview-workspace-tab')
              || event.dataTransfer.getData('application/x-jsonlview-workspace-tab') !== moving) return;
            event.preventDefault(); event.stopPropagation();
            if (pinned.includes(moving) !== isPinned) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (event.clientX < bounds.left + bounds.width / 2) action({ type: 'move', route: moving, before: route });
            else {
              const next = routes[routes.indexOf(route) + 1];
              if (next !== undefined && pinned.includes(next) === isPinned) action({ type: 'move', route: moving, before: next });
              else action({ type: 'moveBy', route: moving, delta: routes.indexOf(route) - routes.indexOf(moving) });
            }
          }} onContextMenu={onAction === undefined ? undefined : event => {
            event.preventDefault();
            openMenu('context', route, event.currentTarget, event.clientX, event.clientY);
          }}
            title={route === 'document' ? documentTitle ?? 'Current document' : studioWorkspaceLabels[route]}
            onKeyDown={event => {
              props.onKeyDown?.(event);
              if (event.altKey || event.ctrlKey || event.metaKey || !onAction) return;
              if (event.key === 'Delete' && !isPinned) { event.preventDefault(); action({ type: 'close', route, mode: 'current' }); }
              if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') { event.preventDefault(); openMenu('context', route, event.currentTarget); }
            }}>
            {isPinned ? <Pin size={11} aria-hidden="true" /> : null}
            <span>{route === 'document' ? documentTitle ?? 'Document' : studioWorkspaceLabels[route]}</span>
          </button>
          {onAction !== undefined && !isPinned ? <button type="button" className="studio-workspace-tab-close" tabIndex={-1}
            aria-label={`Close ${studioWorkspaceLabels[route]} workspace`} title={`Close ${studioWorkspaceLabels[route]} workspace`}
            onClick={() => action({ type: 'close', route, mode: 'current' })}><X size={13} aria-hidden="true" /></button> : null}
        </div>;
      })}
    </nav>
    {onAction !== undefined ? <div className="studio-workspace-tab-tools">
      <button type="button" className="icon-button" aria-label="List open workspaces" aria-haspopup="menu" aria-expanded={menu?.kind === 'overflow'}
        onClick={event => openMenu('overflow', active, event.currentTarget)}><ChevronDown size={15} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label="Workspace tab actions" aria-haspopup="menu" aria-expanded={menu?.kind === 'context'}
        onClick={event => openMenu('context', active, event.currentTarget)}><Ellipsis size={16} aria-hidden="true" /></button>
    </div> : null}
    {trailing}
    {menu !== undefined && onAction !== undefined ? <StudioWorkspaceTabMenu target={menu} routes={routes} pinned={pinned} canReopen={canReopen}
      onAction={action} onDismiss={dismiss} onActivate={route => {
        if (route === active) {
          const tab = ref.current?.querySelector<HTMLElement>(`#${workspaceTabId(route)}`);
          tab?.focus({ preventScroll: true });
          tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }
        else pendingFocus.current = true;
        onActivate(route);
      }} /> : null}
  </div>;
}
