import React from 'react';
import type { StudioWorkspaceController } from './use-studio-workspace';
import { studioWorkspaceLabels, type StudioResourceRoute } from './studio-workspace-state';
import { workspacePanelProps } from './StudioWorkspaceTabs';
import { StudioWorkspaceEmpty } from './StudioWorkspaceEmpty';

const resourceRoutes: readonly StudioResourceRoute[] = ['collections', 'previews', 'history', 'import', 'operations', 'mcp', 'diagnostics'];

/** Stable panel DOM owns each scroll position; hidden content cannot receive focus. */
export function StudioWorkspacePanels({ workspace, pages, sessions, query, queryDocked, queryCanvasRef }: {
  readonly workspace: StudioWorkspaceController;
  readonly pages: Partial<Record<StudioResourceRoute, React.ReactNode>>;
  readonly sessions: React.ReactNode;
  readonly query: React.ReactNode;
  readonly queryDocked: boolean;
  readonly queryCanvasRef?: React.RefObject<HTMLElement | null> | undefined;
}): React.JSX.Element {
  const [visited, setVisited] = React.useState<ReadonlySet<string>>(() => new Set(workspace.active === null ? [] : [workspace.active]));
  React.useLayoutEffect(() => {
    const active = workspace.active;
    if (active !== null) setVisited(current => current.has(active) ? current : new Set([...current, active]));
  }, [workspace.active]);
  return <>
    {resourceRoutes.map(route => <section key={route}
      className="studio-workspace-page jv-scroll-pane" {...workspacePanelProps(route)}
      hidden={workspace.active !== route} inert={workspace.active !== route}>
      <header className="studio-workspace-heading"><h1>{studioWorkspaceLabels[route]}</h1></header>
      <div className="studio-workspace-content">{visited.has(route) || workspace.active === route
        ? pages[route] ?? <p className="studio-drawer-note">This workspace is unavailable in the current Host.</p> : null}</div>
    </section>)}
    <section className="studio-workspace-page jv-scroll-pane" {...workspacePanelProps('sessions')}
      hidden={workspace.active !== 'sessions'} inert={workspace.active !== 'sessions'}>{sessions}</section>
    <section ref={queryCanvasRef} className="studio-workspace-page studio-workspace-query jv-scroll-pane" data-docked={queryDocked} {...workspacePanelProps('query')}
      hidden={workspace.active !== 'query'} inert={workspace.active !== 'query'}>{query}</section>
    {workspace.active === null ? <div className="studio-workspace-page jv-scroll-pane"><StudioWorkspaceEmpty
      canReopen={workspace.tabState.closed.length > 0} onReopen={() => workspace.dispatchTab({ type: 'reopen' })} /></div> : null}
  </>;
}
