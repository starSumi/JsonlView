import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Settings, X } from 'lucide-react';
import { canRestoreAppShellFocus, isAppLeftPaneOpen, shouldCloseAppDrawer, type ActiveAppDrawer, type AppDrawer } from './app-shell-state';
import { LeftPaneSeparator, useLeftPaneResize } from './use-left-pane-resize';
import type { StudioWorkspaceController } from './use-studio-workspace';
import { StudioWorkspaceTabs, workspacePanelId, workspacePanelProps } from './StudioWorkspaceTabs';
import { StudioWorkspaceContext } from './StudioWorkspaceContext';
import { StudioWorkspacePanels } from './StudioWorkspacePanels';
import { studioWorkspaceLabels, type StudioResourceRoute, type StudioWorkspaceRoute } from './studio-workspace-state';
import { StudioRailAction } from './StudioRailAction';

export interface AppShellProps {
  readerOnly?: boolean;
  initialLeftPaneWidth?: number | undefined;
  leftPaneWidthRevision?: number | undefined;
  onLeftPaneWidthChange?: ((width: number) => void) | undefined;
  activeDrawer: ActiveAppDrawer;
  onToggleDrawer: (drawer: AppDrawer) => void;
  onCloseDrawer: () => void;
  onOpenQuery: () => void;
  onToggleQuery?: () => void;
  higherOverlayOpen?: boolean;
  queryOpen?: boolean;
  queryDocked?: boolean;
  queryContent?: ReactNode;
  queryCanvasRef?: React.RefObject<HTMLElement | null> | undefined;
  onQueryCanvas?: React.RefCallback<HTMLElement> | undefined;
  onFocusCapture?: React.FocusEventHandler<HTMLDivElement>;
  drawerContent?: ReactNode;
  sessionsContent?: ReactNode;
  sessionsNavigationRevision?: number | undefined;
  dropFeedback?: ReactNode;
  children: ReactNode;
  workspace?: StudioWorkspaceController;
  workspacePages?: Partial<Record<StudioResourceRoute, ReactNode>>;
  workspaceContexts?: Partial<Record<StudioResourceRoute, ReactNode>> | undefined;
  onOpenOperationsConfiguration?: (() => void) | undefined;
  sessionsOverview?: ReactNode;
}

const drawerLabels: Record<AppDrawer, string> = {
  history: 'History and Collections',
  sessions: 'Agent Sessions',
  import: 'Import and Paste',
  diagnostics: 'MCP & diagnostics',
  collections: 'Collections', previews: 'Previews', mcp: 'MCP Operations', operations: 'Operations',
};

const sourceActions = ['history', 'sessions', 'import'] as const;

/** UI composition only. Drawer changes never invoke Host or reader operations. */
export function AppShell({ readerOnly = false, activeDrawer, onToggleDrawer, onCloseDrawer, onOpenQuery, onToggleQuery = onOpenQuery,
  higherOverlayOpen = false, queryOpen = false, queryDocked = false, queryContent, queryCanvasRef, onQueryCanvas,
  onFocusCapture, drawerContent, sessionsContent, sessionsNavigationRevision, dropFeedback, children,
  initialLeftPaneWidth, leftPaneWidthRevision, onLeftPaneWidthChange, workspace, workspacePages, workspaceContexts, sessionsOverview, onOpenOperationsConfiguration }: AppShellProps): React.JSX.Element {
  const drawerRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRefs = useRef<Partial<Record<AppDrawer, HTMLButtonElement | null>>>({});
  const invokerRef = useRef<HTMLElement | null>(null);
  const previousDrawerRef = useRef<ActiveAppDrawer>('none');
  const previousNavigation = useRef<number | undefined>(undefined);
  const [sessionsMounted, setSessionsMounted] = useState(activeDrawer === 'sessions');
  const showSessions = activeDrawer === 'sessions';
  const dockedQueryVisible = queryOpen && queryDocked;
  const queryControls = workspace ? workspacePanelId('query') : 'query-studio';
  const leftOpen = isAppLeftPaneOpen(activeDrawer, queryOpen, queryDocked);
  const layout = useLeftPaneResize({ open: leftOpen, initialWidth: initialLeftPaneWidth, onWidthChange: onLeftPaneWidthChange,
    widthRevision: leftPaneWidthRevision,
    rightSelector: '.studio-reader:not([hidden]) .workspace[data-detail-layout="docked"] .detail-drawer',
    lifetimeKey: dockedQueryVisible ? 'query' : activeDrawer });
  const paneVisible = activeDrawer !== 'none' && !dockedQueryVisible;

  useLayoutEffect(() => {
    const previous = previousDrawerRef.current;
    const navigated = sessionsNavigationRevision !== undefined && sessionsNavigationRevision !== previousNavigation.current;
    previousNavigation.current = sessionsNavigationRevision;
    previousDrawerRef.current = activeDrawer;
    if (showSessions) setSessionsMounted(true);
    if (previous === activeDrawer) return;
    if (activeDrawer !== 'none') {
      if ((showSessions && navigated) || workspace !== undefined) return;
      const active = document.activeElement;
      // Also captures a reader-header Navigator invoker. A programmatic switch
      // from inside the drawer retains the last external invoker.
      if (active instanceof HTMLElement && active !== document.body && !drawerRef.current?.contains(active)) {
        invokerRef.current = active;
      }
      closeRef.current?.focus({ preventScroll: true });
    } else if (previous !== 'none') {
      const invoker = invokerRef.current;
      const fallback = triggerRefs.current[previous];
      const target = canRestoreAppShellFocus(invoker) ? invoker : fallback;
      if ((!queryOpen || !queryDocked) && canRestoreAppShellFocus(target)) target.focus({ preventScroll: true });
      invokerRef.current = null;
    }
  }, [activeDrawer, queryDocked, queryOpen, sessionsNavigationRevision, showSessions, workspace]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (!(event.target instanceof Node) || !shellRef.current?.contains(event.target)
        || !drawerRef.current?.contains(event.target)
        || !shouldCloseAppDrawer(event, activeDrawer, higherOverlayOpen)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseDrawer();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [activeDrawer, higherOverlayOpen, onCloseDrawer]);

  const action = (drawer: AppDrawer): React.JSX.Element => (
    <StudioRailAction route={drawer} key={drawer}
      ref={(element) => { triggerRefs.current[drawer] = element; }}
      aria-label={drawerLabels[drawer]} aria-controls="studio-drawer" aria-expanded={activeDrawer === drawer}
      title={`${activeDrawer === drawer ? 'Close' : 'Open'} ${drawerLabels[drawer]}`}
      onClick={() => onToggleDrawer(drawer)} />
  );

  const workspaceAction = (route: StudioWorkspaceRoute): React.JSX.Element => (
    <StudioRailAction route={route} key={route} aria-label={studioWorkspaceLabels[route]}
      title={studioWorkspaceLabels[route]} aria-controls={workspacePanelId(route)}
      data-studio-query-trigger={route === 'query' ? true : undefined}
      aria-expanded={route === 'query' ? queryOpen : undefined}
      aria-current={workspace?.active === route || (route === 'sessions' && workspace?.active === 'document') ? 'page' : undefined}
      onClick={() => {
        if (route === 'query') { onToggleQuery(); return; }
        if (route === 'operations' && activeDrawer !== 'operations') { onToggleDrawer('operations'); return; }
        workspace?.activate(route);
        if (route === 'sessions' && activeDrawer !== 'sessions') onToggleDrawer('sessions');
      }} />
  );

  if (readerOnly) return <div className="studio-embedded-reader" onFocusCapture={onFocusCapture}>
    <div hidden={workspace?.active === 'query'} inert={workspace?.active === 'query'}>{children}</div>
    <div ref={element => { if (queryCanvasRef) queryCanvasRef.current = element; }} hidden={workspace?.active !== 'query'} inert={workspace?.active !== 'query'}>{queryContent}</div>
  </div>;
  return (
    <div className="studio-shell" ref={element => { shellRef.current = element; layout.containerRef.current = element; }} data-active-drawer={activeDrawer}
      style={layout.style} data-left-overlay={layout.bounds.overlay} data-left-preferred-width={layout.preferred}
      data-drawer-open={leftOpen} data-workspace-tabs={workspace !== undefined} onFocusCapture={onFocusCapture}>
      {workspace ? <StudioWorkspaceTabs routes={workspace.routes} active={workspace.active}
        pinned={workspace.tabState.pinned} canReopen={workspace.tabState.closed.length > 0} onAction={workspace.dispatchTab}
        onActivate={route => { if (route === 'query') onOpenQuery(); else workspace.activate(route); }} /> : null}
      <nav className={workspace ? 'studio-rail studio-workspace-rail jv-scroll-hover' : 'studio-rail jv-scroll-hover'} aria-label="Studio commands">
        {workspace ? <>{workspaceAction('sessions')}{workspaceAction('collections')}{workspaceAction('previews')}
          {workspaceAction('document')}{workspaceAction('history')}{workspaceAction('import')}</> : sourceActions.map(drawer => action(drawer))}
        <span className="studio-rail-separator" aria-hidden="true" />
        {workspace ? workspaceAction('query') : <StudioRailAction route="query" aria-label="Query" title="Open Query Studio"
          data-studio-query-trigger
          aria-controls={queryControls} aria-expanded={queryOpen} onClick={onToggleQuery} />}
        <span className="studio-rail-spacer" />
        {workspace ? <>{workspaceAction('operations')}{onOpenOperationsConfiguration ? <StudioRailAction route="operations" icon={Settings} aria-label="Configuration" title="Configuration" onClick={onOpenOperationsConfiguration} /> : null}{workspaceAction('mcp')}{workspaceAction('diagnostics')}</> : <>{action('operations')}{action('diagnostics')}</>}
      </nav>
      <aside id="studio-drawer" className="studio-drawer" hidden={!paneVisible}
        inert={!paneVisible} ref={drawerRef} aria-labelledby="studio-drawer-heading">
        <header className="studio-drawer-header">
          <h2 id="studio-drawer-heading">{activeDrawer === 'none' ? 'Studio' : drawerLabels[activeDrawer]}</h2>
          <button type="button" className="icon-button" ref={closeRef} aria-label="Close studio drawer"
            title="Close studio drawer" onClick={onCloseDrawer}>
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        {sessionsContent !== undefined && (showSessions || sessionsMounted)
          ? <div className="studio-drawer-content jv-scroll-hover" key="sessions" hidden={!showSessions} data-session-tree-viewport>{sessionsContent}</div> : null}
        {(!showSessions || sessionsContent === undefined) && activeDrawer !== 'none'
          ? <div className="studio-drawer-content jv-scroll-hover" key="drawer" data-session-tree-viewport={showSessions ? true : undefined}>{workspace && activeDrawer !== 'sessions'
            ? <StudioWorkspaceContext workspace={{ ...workspace, active: activeDrawer }} context={workspaceContexts?.[activeDrawer]} /> : drawerContent}</div> : null}
      </aside>
      {workspace ? <StudioWorkspacePanels workspace={workspace} pages={workspacePages ?? {}} sessions={sessionsOverview}
        query={queryContent} queryDocked={queryDocked} queryCanvasRef={onQueryCanvas ?? queryCanvasRef} />
        : <div className="studio-query-slot" data-docked={queryDocked} hidden={!queryOpen}>{queryContent}</div>}
      <div className="studio-reader" {...(workspace ? workspacePanelProps('document') : {})}
        hidden={workspace?.documentVisible === false} inert={workspace?.documentVisible === false}>{children}</div>
      {leftOpen ? <LeftPaneSeparator layout={layout} controls={dockedQueryVisible ? queryControls : 'studio-drawer'} /> : null}
      {dropFeedback}
    </div>
  );
}
