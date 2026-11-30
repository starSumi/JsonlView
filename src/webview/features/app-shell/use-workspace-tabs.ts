import React from 'react';
import { createStudioWorkspaceTabState, reduceStudioWorkspaceTabs, type StudioWorkspaceTabAction,
  type StudioWorkspaceTabConfig, type StudioWorkspaceRoute } from './studio-workspace-state';

/** Each host keeps its existing persistence boundary; only the route reducer is shared. */
export function useWorkspaceTabs(config: StudioWorkspaceTabConfig, saved?: unknown, initialIntent?: StudioWorkspaceRoute) {
  const [tabState, setTabState] = React.useState(() => {
      const state = createStudioWorkspaceTabState(config, saved);
      return initialIntent === undefined ? state : reduceStudioWorkspaceTabs(state, { type: 'activate', route: initialIntent }, config);
  });
  const dispatchTab = React.useCallback((action: StudioWorkspaceTabAction) => setTabState(state => reduceStudioWorkspaceTabs(state, action, config)), [config]);
  const activate = React.useCallback((route: StudioWorkspaceRoute) => dispatchTab({ type: 'activate', route }), [dispatchTab]);
  return { tabState, dispatchTab, activate };
}
