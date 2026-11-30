import React from 'react';
import { Info, Settings, X } from 'lucide-react';
import { LeftPaneSeparator, useLeftPaneResize } from './use-left-pane-resize';
import { StudioWorkspaceTabs, workspacePanelId, workspacePanelProps } from './StudioWorkspaceTabs';
import { studioWorkspaceLabels, STANDALONE_DEFAULT_WORKSPACES, type StudioWorkspaceRoute, type StudioWorkspaceTabState, type StudioWorkspaceTabAction } from './studio-workspace-state';
import { StudioWorkspaceEmpty } from './StudioWorkspaceEmpty';
import { StudioRailAction } from './StudioRailAction';
import { StudioInspectorPanel, type StudioInspector } from './StudioInspectorPanel';
import { useInspectorLayout, useInspectorDismiss } from './use-inspector-layout';
import { receiveStudioImportDrag } from './studio-drop';

export interface SessionsWorkbenchLayoutProps {
  readonly initialLeftPaneWidth?: number | undefined;
  readonly onLeftPaneWidthChange?: ((width: number) => void) | undefined;
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly onToggleLeft: () => void;
  readonly onToggleRight: () => void;
  readonly sessions: React.ReactNode;
  readonly center: React.ReactNode;
  readonly detail: React.ReactNode;
  readonly inspector?: StudioInspector | undefined;
  readonly readerSource?: string | undefined;
  readonly hasReader?: boolean | undefined;
  readonly workspaceRoute?: StudioWorkspaceRoute | null;
  readonly onWorkspaceRoute?: (route: StudioWorkspaceRoute) => void;
  readonly workspaceTabState?: StudioWorkspaceTabState;
  readonly onWorkspaceTabAction?: (action: StudioWorkspaceTabAction) => void;
  readonly collections?: React.ReactNode;
  readonly previews?: React.ReactNode;
  readonly imports?: React.ReactNode;
  readonly importExpanded?: boolean;
  readonly onCollapseImport?: () => void;
  readonly onCloseImport?: () => void;
  readonly onImportDrop?: ((transfer: DataTransfer) => void) | undefined;
  readonly mcp?: React.ReactNode;
  readonly diagnostics?: React.ReactNode;
  readonly operations?: React.ReactNode;
  readonly operationsNavigation?: React.ReactNode;
  readonly onOpenOperationsConfiguration?: (() => void) | undefined;
  readonly onOpenQuery?: (() => void) | undefined;
  readonly status?: string | undefined;
}


export function SessionsWorkbenchLayout({ leftOpen, rightOpen, onToggleLeft, onToggleRight,
  sessions, center, detail, initialLeftPaneWidth, onLeftPaneWidthChange, workspaceRoute = 'sessions', onWorkspaceRoute,
  workspaceTabState, onWorkspaceTabAction, collections, previews, imports, importExpanded, onCollapseImport, onCloseImport, onImportDrop, mcp, diagnostics, operations, operationsNavigation, onOpenOperationsConfiguration, onOpenQuery, status, inspector, readerSource, hasReader = false }: SessionsWorkbenchLayoutProps): React.JSX.Element {
  const sessionsActive = workspaceRoute === 'sessions';
  const importActive = workspaceRoute === 'import';
  const importSidebar = importActive && !importExpanded;
  const operationsActive = workspaceRoute === 'operations';
  const [visited, setVisited] = React.useState<ReadonlySet<StudioWorkspaceRoute>>(() => new Set(workspaceRoute === null ? [] : [workspaceRoute]));
  React.useLayoutEffect(() => { if (workspaceRoute !== null) setVisited(current => current.has(workspaceRoute) ? current : new Set([...current, workspaceRoute])); }, [workspaceRoute]);
  const layout = useLeftPaneResize({ open: leftOpen, initialWidth: initialLeftPaneWidth, onWidthChange: onLeftPaneWidthChange,
    rightSelector: '.sessions-workbench-detail', overlayBreakpoint: 760 });
  const lastOpened = React.useRef<'left' | 'right'>('left');
  const lastIntent = React.useRef(inspector?.intent);
  if (lastIntent.current !== inspector?.intent) { lastIntent.current = inspector?.intent; lastOpened.current = 'right'; }
  const leftVisible = importSidebar || !importActive && leftOpen && (!layout.bounds.overlay || !sessionsActive || !rightOpen || lastOpened.current === 'left');
  const rightVisible = sessionsActive && rightOpen && (!layout.bounds.overlay || !leftOpen || lastOpened.current === 'right');
  const right = useInspectorLayout(layout.containerRef, leftVisible && !layout.bounds.overlay ? layout.width : 0,
    inspector?.width ?? 480, width => inspector?.setWidth(width), rightVisible);
  const closeRight = useInspectorDismiss(layout.containerRef, rightVisible, inspector?.close ?? onToggleRight);
  React.useLayoutEffect(() => {
    if (!sessionsActive || !layout.bounds.overlay || !leftOpen || !rightOpen) return;
    if (lastOpened.current === 'left') (inspector?.close ?? onToggleRight)();
    else onToggleLeft();
  }, [sessionsActive, layout.bounds.overlay, leftOpen, rightOpen, inspector?.close, onToggleLeft, onToggleRight]);
  const togglePane = (side: 'left' | 'right'): void => {
    const visible = side === 'left' ? leftVisible : rightVisible;
    if (visible) { if (side === 'right') closeRight(); else onToggleLeft(); return; }
    lastOpened.current = side;
    if (side === 'right' && !sessionsActive) onWorkspaceRoute?.('sessions');
    if (layout.bounds.overlay && (side === 'left' ? rightOpen : leftOpen)) {
      if (side === 'left') (inspector?.close ?? onToggleRight)(); else onToggleLeft();
    }
    if (!(side === 'left' ? leftOpen : rightOpen)) {
      if (side === 'left') onToggleLeft(); else (inspector?.toggle ?? onToggleRight)();
    }
  };
  const paneButton = (side: 'left' | 'right'): React.JSX.Element => {
    const visible = side === 'left' ? leftVisible : rightVisible;
    const label = side === 'left' ? importActive ? 'Import Source sidebar' : 'Agent Sessions pane' : 'Inspector';
    const controls = side === 'left' ? importActive ? workspacePanelId('import') : 'sessions-workbench-left' : 'sessions-workbench-detail';
    return <button type="button" className={`icon-button sessions-workbench-pane-toggle ${side === 'left' ? 'navigator-action' : 'detail-layout-action'}`}
      title={`${visible ? 'Close' : 'Open'} ${label}`} aria-label={`${visible ? 'Close' : 'Open'} ${label}`}
      data-studio-inspector-toggle={side === 'right' ? true : undefined}
      aria-controls={controls} aria-expanded={visible} onClick={() => {
        if (side === 'left' && importActive) {
          if (importExpanded) onCollapseImport?.(); else onCloseImport?.();
        } else togglePane(side);
      }}>
      <span className={`layout-glyph layout-glyph-${side}`} data-expanded={visible} aria-hidden="true" />
    </button>;
  };
  return <div className="sessions-workbench" ref={layout.containerRef}
    style={{ ...layout.style, '--studio-inspector-width': `${right.width}px` } as React.CSSProperties}
    data-left-preferred-width={layout.preferred} data-inspector-preferred-width={inspector?.width ?? 480}
    data-left-overlay={layout.bounds.overlay} data-right-overlay={right.overlay} data-left-open={String(leftVisible)} data-right-open={String(rightVisible)}>
    <StudioWorkspaceTabs routes={workspaceTabState?.opened ?? STANDALONE_DEFAULT_WORKSPACES} active={workspaceRoute} onActivate={onWorkspaceRoute ?? (() => {})}
      pinned={workspaceTabState?.pinned ?? []} canReopen={Boolean(workspaceTabState?.closed.length)} onAction={onWorkspaceTabAction}
      leading={paneButton('left')} trailing={paneButton('right')} onImportDrop={onImportDrop} />
    <div className="sessions-workbench-grid">
      <nav className={onWorkspaceRoute ? 'sessions-workbench-rail studio-workspace-rail jv-scroll-hover' : 'sessions-workbench-rail jv-scroll-hover'} aria-label="Sessions commands">
        <StudioRailAction route="sessions" aria-label="Agent Sessions" title="Agent Sessions"
          aria-current={sessionsActive ? 'page' : undefined} onClick={() => {
            onWorkspaceRoute?.('sessions');
            if (!leftVisible) togglePane('left');
          }} />
        {onWorkspaceRoute ? <>{(['collections', 'previews', 'import'] as const).map(route => <StudioRailAction key={route} route={route}
          title={studioWorkspaceLabels[route]} aria-label={studioWorkspaceLabels[route]}
          aria-current={workspaceRoute === route ? 'page' : undefined} onClick={() => onWorkspaceRoute(route)}
          onDragOver={route === 'import' && onImportDrop ? receiveStudioImportDrag : undefined}
          onDrop={route === 'import' && onImportDrop ? event => { if (receiveStudioImportDrag(event)) onImportDrop(event.dataTransfer); } : undefined} />)}</> : null}
        {onWorkspaceRoute ? <><span className="studio-rail-separator" aria-hidden="true" /><StudioRailAction route="query" data-studio-query-action aria-label="Query Studio" title="Query Studio"
          disabled={!onOpenQuery} onClick={() => { onWorkspaceRoute('sessions'); onOpenQuery?.(); }} /></> : null}
        {onWorkspaceRoute ? <><span className="studio-rail-spacer" aria-hidden="true" /><StudioRailAction route="operations"
          aria-current={operationsActive ? 'page' : undefined} onClick={() => { onWorkspaceRoute('operations'); if (!leftOpen) onToggleLeft(); }} />
          {onOpenOperationsConfiguration ? <StudioRailAction route="operations" icon={Settings} aria-label="Configuration" title="Configuration" onClick={() => { onOpenOperationsConfiguration(); if (!leftOpen) onToggleLeft(); }} /> : null}
          {(['mcp', 'diagnostics'] as const).map(route => <StudioRailAction key={route} route={route}
          title={studioWorkspaceLabels[route]} aria-label={studioWorkspaceLabels[route]}
          aria-current={workspaceRoute === route ? 'page' : undefined} onClick={() => onWorkspaceRoute(route)} />)}</> : null}
      </nav>
      <aside id="sessions-workbench-left" className="sessions-workbench-sessions" aria-label={operationsActive ? 'Operations navigation' : 'Agent Sessions'} hidden={!leftVisible || importSidebar} inert={!leftVisible || importSidebar}>
        <header className="sessions-workbench-pane-heading">
          <div><h2>{operationsActive ? 'Operations' : 'Agent Sessions'}</h2><span>{operationsActive ? 'Current reader' : 'Local sources'}</span></div>
          {inspector && !operationsActive ? <button type="button" className="icon-button" aria-label="Inspect selected session" title="Inspect selected session"
            onClick={() => { inspector.selectSession(); if (!rightVisible) togglePane('right'); }}>
            <Info size={15} aria-hidden="true" /></button> : null}
          <button type="button" className="icon-button" aria-label={operationsActive ? 'Close Operations pane' : 'Close Agent Sessions pane'} title={operationsActive ? 'Close Operations pane' : 'Close Agent Sessions pane'}
            onClick={() => { onToggleLeft(); layout.containerRef.current?.querySelector<HTMLElement>('.navigator-action')?.focus({ preventScroll: true }); }}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="sessions-workbench-pane-content jv-scroll-hover" data-session-tree-viewport hidden={operationsActive} inert={operationsActive}>{sessions}</div>
        <div className="sessions-workbench-status jv-scroll-pane" role="status" aria-label="Session status" aria-live="polite" hidden={operationsActive}>{status}</div>
        <div className="sessions-workbench-pane-content jv-scroll-hover" hidden={!operationsActive} inert={!operationsActive}>{operationsNavigation}</div>
      </aside>
      <main className="sessions-workbench-center jv-scroll-pane" aria-label="Session reader" hidden={!sessionsActive && !importSidebar} inert={!sessionsActive && (!importSidebar || layout.bounds.overlay)}
        {...(onWorkspaceRoute && !importSidebar ? workspacePanelProps('sessions') : {})}>{center}</main>
      {onWorkspaceRoute && (visited.has('import') || importActive) ? <section className="sessions-workbench-resource-page studio-import-page jv-scroll-pane"
        data-sidebar={importSidebar} {...workspacePanelProps('import')} hidden={!importActive} inert={!importActive}>{imports}</section> : null}
      {onWorkspaceRoute ? <>{(['collections', 'previews', 'operations', 'mcp', 'diagnostics'] as const).filter(route => visited.has(route) || workspaceRoute === route).map(route => <section
        className="sessions-workbench-resource-page jv-scroll-pane" key={route} {...workspacePanelProps(route)} hidden={workspaceRoute !== route} inert={workspaceRoute !== route}>
        <header className="studio-workspace-heading"><h1>{studioWorkspaceLabels[route]}</h1></header>
        <div className="studio-workspace-content">{route === 'collections' ? collections : route === 'previews' ? previews : route === 'operations' ? operations : route === 'mcp' ? mcp : diagnostics}</div>
      </section>)}</> : null}
      {workspaceRoute === null ? <div className="sessions-workbench-resource-page jv-scroll-pane"><StudioWorkspaceEmpty
        canReopen={Boolean(workspaceTabState?.closed.length)} onReopen={() => onWorkspaceTabAction?.({ type: 'reopen' })} /></div> : null}
      {leftVisible ? <LeftPaneSeparator layout={layout} controls={importSidebar ? workspacePanelId('import') : 'sessions-workbench-left'} /> : null}
      {rightVisible && !right.overlay ? (
        // biome-ignore lint/a11y/useSemanticElements: keyboard and pointer resize control
        <div className="detail-splitter studio-inspector-splitter" role="separator" aria-label="Resize Inspector" aria-orientation="vertical"
          aria-controls="sessions-workbench-detail" tabIndex={0} aria-valuemin={right.min} aria-valuemax={right.max} aria-valuenow={right.width}
          ref={right.splitter.ref} onPointerDown={right.splitter.onPointerDown} onKeyDown={right.splitter.onKeyDown}
          onDoubleClick={() => inspector?.setWidth(480)} />
      ) : null}
      <StudioInspectorPanel inspector={inspector} visible={rightVisible} hasReader={hasReader} source={readerSource} onClose={closeRight}>{detail}</StudioInspectorPanel>
    </div>
  </div>;
}
