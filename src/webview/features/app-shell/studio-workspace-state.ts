export const STUDIO_WORKSPACE_ROUTES = ['sessions', 'collections', 'previews', 'history', 'import', 'query', 'operations', 'mcp', 'diagnostics', 'document'] as const;
export type StudioWorkspaceRoute = typeof STUDIO_WORKSPACE_ROUTES[number];
export type StudioResourceRoute = Exclude<StudioWorkspaceRoute, 'sessions' | 'document' | 'query'>;

export const studioWorkspaceLabels: Record<StudioWorkspaceRoute, string> = {
  sessions: 'Agent Sessions', collections: 'Collections', previews: 'Previews', history: 'Material history',
  import: 'Import & Paste', query: 'Query Studio', operations: 'Operations', mcp: 'MCP Operations', diagnostics: 'Reader diagnostics', document: 'Document',
};

export function restoreStudioWorkspaceRoute(value: unknown): StudioWorkspaceRoute | undefined {
  return STUDIO_WORKSPACE_ROUTES.find(route => route === value);
}

export function studioWorkspaceShowsSessions(route: StudioWorkspaceRoute | null): boolean {
  return route === 'sessions' || route === 'document';
}

export function studioWorkspaceNeedsCatalog(route: StudioWorkspaceRoute | null, sessionsVisible: boolean): boolean {
  return route === 'sessions' || (route === 'document' && sessionsVisible);
}

/** Local presentation only: no rows, grants, tickets or source identity are restored here. */
export function initialStudioWorkspaceTabs(route: StudioWorkspaceRoute, saved?: unknown): readonly StudioWorkspaceRoute[] {
  const values = Array.isArray(saved) ? saved.filter((value): value is StudioWorkspaceRoute => restoreStudioWorkspaceRoute(value) !== undefined) : [];
  return [...new Set<StudioWorkspaceRoute>(['sessions', 'collections', 'previews', 'document', ...values, route])];
}

export const STANDALONE_DEFAULT_WORKSPACES = ['sessions', 'collections', 'previews', 'import'] as const;
export const STANDALONE_WORKSPACE_ROUTES = [...STANDALONE_DEFAULT_WORKSPACES, 'operations', 'mcp', 'diagnostics'] as const;

export interface StudioWorkspaceTabConfig {
  readonly available: readonly StudioWorkspaceRoute[];
  readonly defaults: readonly StudioWorkspaceRoute[];
  readonly initial: StudioWorkspaceRoute;
}

/** Persisted chrome only. Reader identity, authority, drafts and close history stay elsewhere. */
export interface StudioWorkspaceTabPresentation {
  readonly version: 1;
  readonly opened: readonly StudioWorkspaceRoute[];
  readonly pinned: readonly StudioWorkspaceRoute[];
  readonly active: StudioWorkspaceRoute | null;
}

export interface StudioWorkspaceTabState extends StudioWorkspaceTabPresentation {
  readonly closed: readonly StudioWorkspaceRoute[];
}

export type StudioWorkspaceTabCloseMode = 'current' | 'others' | 'left' | 'right' | 'all';
export type StudioWorkspaceTabAction =
  | { readonly type: 'activate'; readonly route: StudioWorkspaceRoute }
  | { readonly type: 'close'; readonly route: StudioWorkspaceRoute | null; readonly mode: StudioWorkspaceTabCloseMode }
  | { readonly type: 'pin'; readonly route: StudioWorkspaceRoute }
  | { readonly type: 'move'; readonly route: StudioWorkspaceRoute; readonly before: StudioWorkspaceRoute }
  | { readonly type: 'moveBy'; readonly route: StudioWorkspaceRoute; readonly delta: number }
  | { readonly type: 'reopen' };

export function isStudioWorkspaceTabPresentation(value: unknown): value is {
  readonly version: 1;
  readonly opened: readonly unknown[];
  readonly pinned?: unknown;
  readonly active?: unknown;
} {
  return typeof value === 'object' && value !== null && 'version' in value && value.version === 1
    && 'opened' in value && Array.isArray(value.opened);
}

function pinnedFirst(opened: readonly StudioWorkspaceRoute[], pinned: readonly StudioWorkspaceRoute[]): readonly StudioWorkspaceRoute[] {
  return [...opened.filter(route => pinned.includes(route)), ...opened.filter(route => !pinned.includes(route))];
}

/** A valid empty saved list is intentional. Only an absent/invalid version uses defaults. */
export function createStudioWorkspaceTabState(config: StudioWorkspaceTabConfig, saved?: unknown): StudioWorkspaceTabState {
  const restored = isStudioWorkspaceTabPresentation(saved) ? saved : undefined;
  const values = restored?.opened ?? config.defaults;
  const opened = [...new Set(values.filter((value): value is StudioWorkspaceRoute =>
    restoreStudioWorkspaceRoute(value) !== undefined && config.available.includes(value as StudioWorkspaceRoute)))];
  const savedPins = restored?.pinned;
  const pinned = Array.isArray(savedPins) ? opened.filter(route => savedPins.includes(route)) : [];
  const ordered = pinnedFirst(opened, pinned);
  const preferred = restored === undefined ? config.initial : restoreStudioWorkspaceRoute(restored.active);
  const active = preferred !== undefined && ordered.includes(preferred) ? preferred : ordered[0] ?? null;
  return { version: 1, opened: ordered, pinned, active, closed: [] };
}

export function persistStudioWorkspaceTabs(state: StudioWorkspaceTabState): StudioWorkspaceTabPresentation {
  return { version: 1, opened: state.opened, pinned: state.pinned, active: state.active };
}

/** Bounded route transitions never invoke a Host operation or dispose a visited page. */
export function reduceStudioWorkspaceTabs(state: StudioWorkspaceTabState, action: StudioWorkspaceTabAction,
  config: StudioWorkspaceTabConfig): StudioWorkspaceTabState {
  if (action.type === 'activate') {
    if (!config.available.includes(action.route)) return state;
    return { ...state, opened: state.opened.includes(action.route) ? state.opened : [...state.opened, action.route],
      active: action.route, closed: state.closed.filter(route => route !== action.route) };
  }
  if (action.type === 'pin') {
    if (!state.opened.includes(action.route)) return state;
    const pins = state.pinned.includes(action.route) ? state.pinned.filter(route => route !== action.route) : [...state.pinned, action.route];
    const opened = pinnedFirst(state.opened, pins);
    return { ...state, opened, pinned: opened.filter(route => pins.includes(route)) };
  }
  if (action.type === 'move' || action.type === 'moveBy') {
    const from = state.opened.indexOf(action.route);
    const to = action.type === 'move' ? state.opened.indexOf(action.before) : from + action.delta;
    if (from < 0 || !Number.isInteger(to) || to < 0 || to >= state.opened.length || from === to) return state;
    if (state.pinned.includes(action.route) !== state.pinned.includes(state.opened[to]!)) return state;
    const opened = [...state.opened];
    opened.splice(from, 1);
    opened.splice(action.type === 'move' && from < to ? to - 1 : to, 0, action.route);
    return { ...state, opened, pinned: opened.filter(route => state.pinned.includes(route)) };
  }
  if (action.type === 'reopen') {
    const route = state.closed.at(-1);
    if (route === undefined) return state;
    return { ...state, opened: state.opened.includes(route) ? state.opened : [...state.opened, route],
      active: route, closed: state.closed.slice(0, -1) };
  }
  const anchor = action.route === null ? -1 : state.opened.indexOf(action.route);
  if (action.mode !== 'all' && anchor < 0) return state;
  const removed = state.opened.filter((route, index) => !state.pinned.includes(route) && (
    action.mode === 'all' || action.mode === 'current' && route === action.route || action.mode === 'others' && route !== action.route
    || action.mode === 'left' && index < anchor || action.mode === 'right' && index > anchor));
  if (removed.length === 0) return state;
  const opened = state.opened.filter(route => !removed.includes(route));
  let active = state.active;
  if (active !== null && removed.includes(active)) {
    const position = state.opened.indexOf(active);
    active = action.mode !== 'current' && action.mode !== 'all' && action.route !== null && opened.includes(action.route)
      ? action.route : state.opened.slice(position + 1).find(route => opened.includes(route))
        ?? [...state.opened.slice(0, position)].reverse().find(route => opened.includes(route)) ?? null;
  }
  const closed = [...state.closed.filter(route => !removed.includes(route)),
    ...removed.filter(route => route !== state.active).reverse(), ...removed.filter(route => route === state.active)].slice(-config.available.length);
  return { ...state, opened, active, closed };
}
