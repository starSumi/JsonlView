export const DEFAULT_LEFT_PANE_WIDTH = 272;
export const MIN_LEFT_PANE_WIDTH = 220;
export const STUDIO_RAIL_WIDTH = 40;

export interface PersistedStudioLayoutState {
  studioLeftPaneWidth?: number | undefined;
  studioActiveDrawer?: import('./app-shell-state').ActiveAppDrawer | undefined;
  studioOperationsDrawerOpen?: boolean | undefined;
  studioConsumedNavigationId?: string | undefined;
  studioWorkspaceRoute?: import('./studio-workspace-state').StudioWorkspaceRoute | undefined;
  studioWorkspaceTabs?: readonly import('./studio-workspace-state').StudioWorkspaceRoute[] | undefined;
  studioWorkspaceTabState?: import('./studio-workspace-state').StudioWorkspaceTabPresentation | undefined;
  studioNativeDocumentActivation?: import('@shared/contracts/native-document-navigation').NativeDocumentActivation | undefined;
  studioResourceLocations?: import('./studio-resource-return').StudioResourceLocations | undefined;
  studioImportDraft?: string | undefined;
}

export function preferredLeftPaneWidth(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.max(1, Math.min(16_384, Math.round(value))) : DEFAULT_LEFT_PANE_WIDTH;
}

export function leftPaneBounds(containerWidth: number, rightWidth = 0, breakpoint = 680): { min: number; max: number; overlay: boolean } {
  const width = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 1280;
  const overlay = width < breakpoint;
  const available = Math.max(1, width - STUDIO_RAIL_WIDTH);
  const right = Math.min(available, Math.max(0, Number.isFinite(rightWidth) ? rightWidth : 0));
  const center = overlay ? (right > 0 ? 0 : 32) : width < 1040 ? 240 : 320;
  const max = Math.max(1, Math.floor(available - right - center));
  return { min: Math.min(MIN_LEFT_PANE_WIDTH, max), max, overlay };
}

export function effectiveLeftPaneWidth(preferred: number, bounds: { min: number; max: number }): number {
  const desired = Number.isFinite(preferred) ? Math.round(preferred) : DEFAULT_LEFT_PANE_WIDTH;
  return Math.min(bounds.max, Math.max(bounds.min, desired));
}
