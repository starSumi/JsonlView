import { useCallback, useLayoutEffect, useRef, type CSSProperties, type Dispatch, type FocusEvent,
  type RefObject, type SetStateAction } from 'react';
import { isAppLeftPaneOpen, toggleAppDrawer, type ActiveAppDrawer, type AppDrawer } from '../app-shell/app-shell-state';
import type { QueryStudioPlacement } from './query-studio-placement';

export interface UseQueryStudioShellOptions {
  readonly activeAppDrawer: ActiveAppDrawer;
  readonly closeQueryStudio: (restoreFocus?: boolean) => void;
  readonly displayedDetailWidth: number;
  readonly drawerOpen: boolean;
  readonly overlayDetail: boolean;
  readonly queryStudioOpen: boolean;
  readonly queryStudioPlacement: QueryStudioPlacement;
  readonly setActiveAppDrawer: Dispatch<SetStateAction<ActiveAppDrawer>>;
  readonly setQueryStudioMaximized: Dispatch<SetStateAction<boolean>>;
  readonly setQueryStudioPlacement: Dispatch<SetStateAction<QueryStudioPlacement>>;
  readonly pauseFollowing: () => void;
  readonly workspaceMode?: boolean;
}

export interface QueryStudioShellProjection {
  readonly canvasRef: RefObject<HTMLElement | null>;
  readonly onFocusCapture: (event: FocusEvent<HTMLDivElement>) => void;
  readonly onPlacementChange: (placement: QueryStudioPlacement) => void;
  readonly querySuspended: boolean;
  readonly sessionsHeaderProps: { readonly sessionsVisible: boolean; readonly leftPaneControls: 'studio-drawer' | 'query-studio'; readonly onToggleSessions: () => void };
  readonly toggleStudioDrawer: (drawer: AppDrawer) => void;
  readonly workspaceStyle: CSSProperties | undefined;
}

/** Keeps Query placement policy beside the shell boundary without owning query state. */
export function useQueryStudioShell({
  activeAppDrawer,
  closeQueryStudio,
  displayedDetailWidth,
  drawerOpen,
  overlayDetail,
  queryStudioOpen,
  queryStudioPlacement,
  setActiveAppDrawer,
  setQueryStudioMaximized,
  setQueryStudioPlacement,
  pauseFollowing,
  workspaceMode = false,
}: UseQueryStudioShellOptions): QueryStudioShellProjection {
  const canvasRef = useRef<HTMLElement>(null);
  const dockedQueryOpen = queryStudioOpen && queryStudioPlacement === 'docked';
  const leftPaneOpen = isAppLeftPaneOpen(activeAppDrawer, queryStudioOpen, queryStudioPlacement === 'docked');
  const querySuspended = queryStudioPlacement === 'floating'
    && ((drawerOpen && overlayDetail) || (activeAppDrawer !== 'none' && window.innerWidth < 680));
  const workspaceStyle = drawerOpen
    ? ({ '--detail-pane-width': `${displayedDetailWidth}px` } as CSSProperties)
    : undefined;
  const toggleStudioDrawer = useCallback((drawer: AppDrawer): void => {
    if (!workspaceMode && queryStudioOpen && queryStudioPlacement === 'docked') closeQueryStudio(false);
    setActiveAppDrawer((current) => toggleAppDrawer(current, drawer));
  }, [closeQueryStudio, queryStudioOpen, queryStudioPlacement, setActiveAppDrawer, workspaceMode]);
  const toggleSessions = useCallback((): void => {
    if (workspaceMode) { setActiveAppDrawer(current => current === 'sessions' ? 'none' : 'sessions'); return; }
    if (!leftPaneOpen) { toggleStudioDrawer('sessions'); return; }
    if (dockedQueryOpen) closeQueryStudio();
    setActiveAppDrawer('none');
  }, [closeQueryStudio, dockedQueryOpen, leftPaneOpen, setActiveAppDrawer, toggleStudioDrawer, workspaceMode]);
  const onPlacementChange = useCallback((placement: QueryStudioPlacement): void => {
    if (placement === 'docked' && !workspaceMode) setActiveAppDrawer('none');
    setQueryStudioMaximized(false);
    setQueryStudioPlacement(placement);
  }, [setActiveAppDrawer, setQueryStudioMaximized, setQueryStudioPlacement, workspaceMode]);
  const onFocusCapture = useCallback((event: FocusEvent<HTMLDivElement>): void => {
    const target = event.target;
    // Query Studio inputs are drafts, including programmatic focus on open.
    // Focusing them must not cancel a pending tail read or replace its page.
    if (target instanceof HTMLInputElement && target.type !== 'checkbox'
      && target.closest('[data-query-studio]') === null) pauseFollowing();
  }, [pauseFollowing]);

  useLayoutEffect(() => {
    // Also covers programmatic Import/History entries supplied outside the rail.
    if (!workspaceMode && activeAppDrawer !== 'none' && queryStudioOpen && queryStudioPlacement === 'docked') closeQueryStudio(false);
  }, [activeAppDrawer, closeQueryStudio, queryStudioOpen, queryStudioPlacement, workspaceMode]);

  return { canvasRef, onFocusCapture, onPlacementChange, querySuspended, sessionsHeaderProps: {
    sessionsVisible: workspaceMode ? activeAppDrawer === 'sessions' : leftPaneOpen, leftPaneControls: !workspaceMode && dockedQueryOpen ? 'query-studio' : 'studio-drawer', onToggleSessions: toggleSessions,
  }, toggleStudioDrawer, workspaceStyle };
}
