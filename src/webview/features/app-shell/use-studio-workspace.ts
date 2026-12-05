import React from 'react';
import type { PersistedWorkspaceState } from '@webview/state';
import type { StudioNavigationBootstrap } from '@shared/contracts/studio-sessions';
import { restoreAppDrawer, type ActiveAppDrawer } from './app-shell-state';
import { initialStudioWorkspaceTabs, isStudioWorkspaceTabPresentation, restoreStudioWorkspaceRoute, STUDIO_WORKSPACE_ROUTES, type StudioWorkspaceRoute,
  type StudioWorkspaceTabState, type StudioWorkspaceTabAction } from './studio-workspace-state';
import { useWorkspaceTabs } from './use-workspace-tabs';
import { isNativeDocumentActivation, type NativeDocumentActivation } from '@shared/contracts/native-document-navigation';
import { nativeDocumentActivationSeed, newerNativeDocumentActivation } from './native-document-navigation';

const nativeTabConfig = { available: STUDIO_WORKSPACE_ROUTES, defaults: ['sessions', 'collections', 'previews', 'document'] as const, initial: 'document' as const };

export interface StudioWorkspaceController {
  readonly active: StudioWorkspaceRoute | null;
  readonly routes: readonly StudioWorkspaceRoute[];
  readonly tabState: StudioWorkspaceTabState;
  dispatchTab(action: StudioWorkspaceTabAction): void;
  readonly documentVisible: boolean;
  activate(route: StudioWorkspaceRoute): void;
  showDocument(sessionsVisible?: boolean): void;
  showSessions(): void;
  readonly nativeActivation?: NativeDocumentActivation | undefined;
  receiveNativeActivation?(activation: NativeDocumentActivation): boolean;
}

/** One view's presentation lifetime; Host navigation/authorization stay product-owned. */
export function useStudioWorkspace(restored: PersistedWorkspaceState, navigation?: StudioNavigationBootstrap,
  dataset?: Readonly<Record<string, string | undefined>>, queryAlongsideDocument = false) {
  const saved = restored as PersistedWorkspaceState & { studioWorkspaceRoute?: unknown; studioWorkspaceTabs?: unknown; studioWorkspaceTabState?: unknown };
  const seed = React.useMemo(() => nativeDocumentActivationSeed(dataset), [dataset]);
  const [nativeActivation, setNativeActivation] = React.useState(() => {
    const consumed = isNativeDocumentActivation(saved.studioNativeDocumentActivation) ? saved.studioNativeDocumentActivation : undefined;
    return seed && newerNativeDocumentActivation(seed, consumed) ? seed : consumed;
  });
  const consumedActivation = React.useRef(nativeActivation);
  const nativeOpen = seed !== undefined && (!isNativeDocumentActivation(saved.studioNativeDocumentActivation)
    || newerNativeDocumentActivation(seed, saved.studioNativeDocumentActivation));
  const initial = navigation ? 'document' : restoreStudioWorkspaceRoute(saved.studioWorkspaceRoute)
    ?? (saved.studioActiveDrawer === 'history' ? 'history' : saved.studioActiveDrawer === 'import' ? 'import'
      : saved.studioActiveDrawer === 'diagnostics' ? 'mcp' : 'document');
  const { tabState, dispatchTab, activate } = useWorkspaceTabs(nativeTabConfig,
    isStudioWorkspaceTabPresentation(saved.studioWorkspaceTabState) ? saved.studioWorkspaceTabState
      : { version: 1, opened: initialStudioWorkspaceTabs(initial, saved.studioWorkspaceTabs), pinned: [], active: initial },
    navigation === undefined && !nativeOpen ? undefined : 'document');
  const { active, opened: routes } = tabState;
  const [drawer, setDrawer] = React.useState<ActiveAppDrawer>(() => {
    if (navigation) return navigation.presentation.section === 'sessions' ? 'sessions' : 'none';
    const restoredDrawer = restoreAppDrawer(saved.studioActiveDrawer);
    return nativeOpen || restoredDrawer === 'operations' ? 'none' : restoredDrawer;
  });
  const [operationsDrawerOpen, setOperationsDrawerOpen] = React.useState(() => {
    if (typeof saved.studioOperationsDrawerOpen === 'boolean') return saved.studioOperationsDrawerOpen;
    return initial !== 'operations' || saved.studioActiveDrawer !== 'none';
  });
  const activeAppDrawer = active === 'operations' ? operationsDrawerOpen ? 'operations' : 'none' : drawer;
  const drawerRef = React.useRef(activeAppDrawer);
  drawerRef.current = activeAppDrawer;
  const showDocument = React.useCallback((sessionsVisible = true) => { activate('document'); setDrawer(sessionsVisible ? 'sessions' : 'none'); }, [activate]);
  const showSessions = React.useCallback(() => { setDrawer('sessions'); }, []);
  // Existing native actions retain their aliases and choose the corresponding workspace.
  const setActiveAppDrawer: React.Dispatch<React.SetStateAction<ActiveAppDrawer>> = React.useCallback(value => {
    const next = typeof value === 'function' ? value(drawerRef.current) : value;
    drawerRef.current = next;
    if (next === 'operations') { setOperationsDrawerOpen(true); activate(next); return; }
    if (active === 'operations' && next === 'none') { setOperationsDrawerOpen(false); return; }
    setDrawer(next);
    if (next !== 'none' && next !== 'sessions') activate(next);
    if (next === 'sessions' && active === 'operations') activate('sessions');
  }, [activate, active]);
  const receiveNativeActivation = React.useCallback((candidate: NativeDocumentActivation) => {
    if (candidate.viewId !== seed?.viewId || !newerNativeDocumentActivation(candidate, consumedActivation.current)) return false;
    consumedActivation.current = candidate;
    setNativeActivation(candidate);
    activate('document');
    setDrawer('none');
    return true;
  }, [seed?.viewId, activate]);
  const workspace: StudioWorkspaceController = { active, routes, tabState, dispatchTab,
    documentVisible: active === 'document' || (queryAlongsideDocument && active === 'query'), activate, showDocument, showSessions,
    nativeActivation, receiveNativeActivation };
  return { workspace, activeAppDrawer, preferredAppDrawer: drawer, operationsDrawerOpen, setActiveAppDrawer };
}
