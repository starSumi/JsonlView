import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppShell, type AppShellProps } from '../../src/webview/features/app-shell';
import { canRestoreAppShellFocus, restoreAppDrawer, shouldCloseAppDrawer, toggleAppDrawer } from '../../src/webview/features/app-shell/app-shell-state';
import { StudioSessionsOverview } from '../../src/webview/features/app-shell/StudioResourcePages';
import { SessionsWorkbenchLayout } from '../../src/webview/features/app-shell/SessionsWorkbenchLayout';
import type { StudioWorkspaceController } from '../../src/webview/features/app-shell/use-studio-workspace';
import { STUDIO_WORKSPACE_ROUTES, type StudioWorkspaceRoute } from '../../src/webview/features/app-shell/studio-workspace-state';
import { effectiveLeftPaneWidth, leftPaneBounds } from '../../src/webview/features/app-shell/left-pane-width';

const shellStyles = readFileSync(new URL('../../src/webview/styles/app-shell.css', import.meta.url), 'utf8');
const workspaceStyles = readFileSync(new URL('../../src/webview/styles/studio-workspaces.css', import.meta.url), 'utf8');
const standaloneStyles = readFileSync(new URL('../../src/webview/sessions-workbench.css', import.meta.url), 'utf8');

// Declared style contracts only: this Node test has no browser layout engine.
function cssRule(styles: string, selector: string): string {
  return [...styles.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .filter(match => match[1]!.split(',').some(value => value.trim() === selector)).map(match => match[2]!).join('\n');
}

function workspace(active: StudioWorkspaceRoute | null): StudioWorkspaceController {
  return { active, routes: STUDIO_WORKSPACE_ROUTES,
    tabState: { version: 1, opened: STUDIO_WORKSPACE_ROUTES, pinned: [], active, closed: [] },
    documentVisible: active === 'document', dispatchTab: vi.fn(), activate: vi.fn(), showDocument: vi.fn(), showSessions: vi.fn() };
}

function props(overrides: Partial<AppShellProps> = {}): AppShellProps {
  return { activeDrawer: 'none', onToggleDrawer: vi.fn(), onCloseDrawer: vi.fn(), onOpenQuery: vi.fn(),
    children: <div data-reader>Existing reader</div>, drawerContent: <button type="button">Owned Host action</button>, ...overrides };
}

describe('controlled AppShell', () => {
  it('exposes Operations and Configuration while retaining the lower MCP and diagnostics entries', () => {
    const configure = vi.fn();
    const markup = renderToStaticMarkup(<AppShell {...props({ workspace: workspace('operations'),
      activeDrawer: 'operations', onOpenOperationsConfiguration: configure,
      workspacePages: { operations: <div>Current Operations</div> },
      workspaceContexts: { operations: <div>Six sections</div> } })} />);
    expect(markup).toContain('aria-label="Operations"');
    expect(markup).toContain('aria-label="Configuration"');
    expect(markup).toContain('aria-label="MCP Operations"');
    expect(markup).toContain('aria-label="Reader diagnostics"');
    expect(markup).toContain('Current Operations');
    expect(markup).toContain('Six sections');
    expect(configure).not.toHaveBeenCalled();
  });

  it('retains the Sessions tree DOM in the standalone Operations composition', () => {
    const markup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen={false}
      onToggleLeft={vi.fn()} onToggleRight={vi.fn()} onWorkspaceRoute={vi.fn()} workspaceRoute="operations"
      onOpenOperationsConfiguration={vi.fn()} operations={<div>Current Operations</div>}
      operationsNavigation={<div>Six sections</div>} sessions={<div data-stable-session-tree>Retained tree</div>}
      center={<div>Retained reader</div>} detail={null} />);
    expect(markup).toContain('data-stable-session-tree');
    expect(markup).toMatch(/data-session-tree-viewport="true"[^>]*hidden=""[^>]*inert=""/u);
    expect(markup).toContain('Current Operations');
    expect(markup).toContain('Six sections');
    expect(markup).toContain('aria-label="Configuration"');
    expect(markup).toContain('aria-label="MCP Operations"');
    expect(markup).toContain('aria-label="Reader diagnostics"');
    expect(markup.match(/<h2>Agent Sessions<\/h2>/gu) ?? []).toHaveLength(0);
    expect(markup).toMatch(/<main[^>]*aria-label="Session reader"[^>]*hidden=""/u);
  });

  it('anchors the compact native overlay to its body grid area without a second tab-row inset', () => {
    expect(cssRule(workspaceStyles, ".studio-shell[data-workspace-tabs='true']")).toContain('grid-template-rows: 36px minmax(0, 1fr)');
    expect(cssRule(workspaceStyles, ".studio-shell[data-workspace-tabs='true'] > .studio-drawer")).toContain('grid-row: 2');
    const overlay = cssRule(shellStyles, ".studio-shell[data-left-overlay='true'] > .studio-drawer:not([hidden])");
    expect(overlay).toContain('position: absolute'); expect(overlay).toContain('top: 0;'); expect(overlay).toContain('bottom: 0;');
    expect(overlay).toContain('left: 40px;'); expect(overlay).toContain('width: var(--studio-left-pane-width, 272px)');
    expect(overlay).toContain('background: var(--vscode-sideBar-background, var(--vscode-editor-background))');
    const override = cssRule(workspaceStyles, ".studio-shell[data-workspace-tabs='true'][data-left-overlay='true'] > .studio-drawer:not([hidden])");
    const insets = [...override.matchAll(/(?:^|;)\s*top\s*:\s*([^;]+)/gu)].map(match => match[1]!.trim());
    // CSS Grid 2 section 10.1: grid-row: 2 already locates the absolute containing
    // block below the tabs; a nonzero top offsets the drawer a second time.
    expect(insets.filter(value => value !== '0' && value !== '0px'), 'additional inset within the body grid area').toEqual([]);
    const bounds = leftPaneBounds(677.6);
    expect(bounds.overlay).toBe(true); expect(effectiveLeftPaneWidth(272, bounds)).toBe(272);
  });

  it('keeps wide native in-flow and standalone pane geometry with their existing owners', () => {
    expect(leftPaneBounds(1100).overlay).toBe(false);
    expect(effectiveLeftPaneWidth(416, leftPaneBounds(1100))).toBe(416);
    expect(cssRule(shellStyles, '.studio-drawer')).toContain('grid-column: 2;');
    expect(cssRule(shellStyles, ".studio-shell[data-drawer-open='true']")).toContain('40px var(--studio-left-pane-width, 272px) minmax(0, 1fr)');
    expect(cssRule(standaloneStyles, '.sessions-workbench > .studio-workspace-tabs')).toContain('flex: 0 0 36px');
    const overlay = cssRule(standaloneStyles, ".sessions-workbench[data-left-open='true'] .sessions-workbench-sessions");
    expect(overlay).toContain('grid-row: 1 / -1'); expect(overlay).toContain('top: 0;');
    expect(overlay).toContain('width: var(--studio-left-pane-width, 272px)');
    const markup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen={false} initialLeftPaneWidth={416}
      onToggleLeft={vi.fn()} onToggleRight={vi.fn()} onWorkspaceRoute={vi.fn()} workspaceRoute="sessions"
      sessions={<div>Synthetic Sessions</div>} center={<div>Synthetic reader</div>} detail={null} />);
    expect(markup).toContain('class="sessions-workbench"'); expect(markup).not.toContain('class="studio-shell"');
    expect(markup).toContain('--studio-left-pane-width:416px');
  });

  it.each(['document', 'sessions'] as const)('preserves native closed/reopened Sessions composition beside the %s workspace', active => {
    const state = workspace(active);
    const onWidthChange = vi.fn();
    for (const drawer of ['none', 'sessions', 'none', 'sessions'] as const) {
      const markup = renderToStaticMarkup(<AppShell {...props({ workspace: state, activeDrawer: drawer, initialLeftPaneWidth: 416,
        onLeftPaneWidthChange: onWidthChange, sessionsContent: <div>Synthetic Sessions</div>,
        sessionsOverview: <StudioSessionsOverview onShowSessions={vi.fn()} /> })} />);
      const pane = markup.match(/<aside\b[^>]*id="studio-drawer"[^>]*>/u)![0];
      expect(pane.includes('hidden=""')).toBe(drawer === 'none'); expect(pane.includes('inert=""')).toBe(drawer === 'none');
      expect(markup.includes('aria-label="Resize left pane"')).toBe(drawer === 'sessions');
      expect(markup).toContain('--studio-left-pane-width:416px');
      expect(markup.match(/Existing reader/gu)).toHaveLength(1);
      expect(markup).toContain('<h2 id="studio-drawer-heading">');
      expect(state.active).toBe(active);
    }
    expect(onWidthChange).not.toHaveBeenCalled(); expect(state.activate).not.toHaveBeenCalled();
  });

  it.each(['document', 'sessions', 'collections', null] as const)('makes only the %s native workspace available for painting and input', active => {
    const markup = renderToStaticMarkup(<AppShell {...props({ workspace: workspace(active), activeDrawer: 'sessions',
      sessionsOverview: <StudioSessionsOverview onShowSessions={vi.fn()} />, queryContent: <button type="button">Synthetic query</button> })} />);
    for (const route of STUDIO_WORKSPACE_ROUTES) {
      const panel = markup.match(new RegExp(`<[^>]+id="studio-workspace-panel-${route}"[^>]*>`))![0];
      expect(panel.includes('hidden=""'), route).toBe(route !== active);
      expect(panel.includes('inert=""'), route).toBe(route !== active);
    }
    expect(cssRule(workspaceStyles, '.studio-workspace-page[hidden]')).toContain('display: none');
    expect(cssRule(workspaceStyles, '.studio-reader[hidden]')).toContain('display: none');
  });

  it('restores only a known drawer without interpreting source authority', () => {
    expect(restoreAppDrawer('sessions')).toBe('sessions');
    expect(restoreAppDrawer('history')).toBe('history');
    for (const value of [undefined, null, 'unknown', { grant: true }]) expect(restoreAppDrawer(value)).toBe('none');
  });
  it('exposes a keyboard separator only for a visible left pane and retains its initial view width', () => {
    const closed = renderToStaticMarkup(<AppShell {...props()} />);
    expect(closed).not.toContain('aria-label="Resize left pane"');
    const onLeftPaneWidthChange = vi.fn();
    const open = renderToStaticMarkup(<AppShell {...props({ activeDrawer: 'sessions', initialLeftPaneWidth: 416, onLeftPaneWidthChange })} />);
    expect(open).toContain('role="separator"');
    expect(open).toContain('aria-orientation="vertical"');
    expect(open).toContain('aria-valuenow="416"');
    expect(open).toContain('aria-controls="studio-drawer"');
    expect(onLeftPaneWidthChange).not.toHaveBeenCalled();
  });
  it('starts with a hidden drawer and keeps the reader mounted', () => {
    const markup = renderToStaticMarkup(<AppShell {...props()} />);
    expect(markup).toContain('data-active-drawer="none"');
    expect(markup).toMatch(/id="studio-drawer"[^>]*hidden=""/u);
    expect(markup).toContain('Existing reader');
    expect(markup).not.toContain('Owned Host action');
    for (const label of ['History and Collections', 'Agent Sessions', 'Import and Paste', 'MCP &amp; diagnostics', 'Query']) {
      expect(markup).toContain(`aria-label="${label}"`);
    }
  });

  it('renders only supplied drawer content and reports the selected route accessibly', () => {
    const callbacks = props({ activeDrawer: 'sessions' });
    const markup = renderToStaticMarkup(<AppShell {...callbacks} />);
    expect(markup).toMatch(/aria-label="Agent Sessions"[^>]*aria-controls="studio-drawer"[^>]*aria-expanded="true"/u);
    expect(markup).toContain('aria-labelledby="studio-drawer-heading"');
    expect(markup).toContain('Owned Host action');
    expect(callbacks.onToggleDrawer).not.toHaveBeenCalled();
    expect(callbacks.onOpenQuery).not.toHaveBeenCalled();
    expect(callbacks.onCloseDrawer).not.toHaveBeenCalled();
  });

  it('keeps the fixed command rail free of the old J mark', () => {
    const markup = renderToStaticMarkup(<AppShell {...props()} />);
    expect(markup).not.toContain('studio-rail-mark');
    expect(markup).not.toContain('>J</span>');
  });

  it('switches or dismisses the single drawer without adding a Query route', () => {
    expect(toggleAppDrawer('none', 'history')).toBe('history');
    expect(toggleAppDrawer('history', 'sessions')).toBe('sessions');
    expect(toggleAppDrawer('sessions', 'sessions')).toBe('none');
    expect(toggleAppDrawer('import', 'diagnostics')).toBe('diagnostics');
  });

  it('reserves the drawer column for one supplied docked Query without changing source routes', () => {
    const callbacks = props({ queryOpen: true, queryDocked: true,
      queryContent: <section aria-label="Query Studio">One shared editor</section> });
    const markup = renderToStaticMarkup(<AppShell {...callbacks} />);
    expect(markup).toContain('data-active-drawer="none"');
    expect(markup).toContain('data-drawer-open="true"');
    expect(markup).toContain('class="studio-query-slot" data-docked="true"');
    expect(markup.match(/One shared editor/g)).toHaveLength(1);
    expect(callbacks.onOpenQuery).not.toHaveBeenCalled();
  });

  it('reserves Escape for higher overlays, composition and already-handled events', () => {
    const escapeEvent = { key: 'Escape', defaultPrevented: false, isComposing: false };
    expect(shouldCloseAppDrawer(escapeEvent, 'import', false)).toBe(true);
    expect(shouldCloseAppDrawer(escapeEvent, 'none', false)).toBe(false);
    expect(shouldCloseAppDrawer(escapeEvent, 'import', true)).toBe(false);
    expect(shouldCloseAppDrawer({ ...escapeEvent, isComposing: true }, 'import', false)).toBe(false);
    expect(shouldCloseAppDrawer({ ...escapeEvent, defaultPrevented: true }, 'import', false)).toBe(false);
    expect(shouldCloseAppDrawer({ ...escapeEvent, key: 'Enter' }, 'import', false)).toBe(false);
  });

  it('returns focus only to a connected, visible and enabled invoker or fallback', () => {
    const element = (options: { connected?: boolean; disabled?: boolean; hidden?: boolean; visible?: boolean } = {}): HTMLElement => ({
      isConnected: options.connected ?? true,
      matches: () => options.disabled ?? false,
      closest: () => options.hidden ? {} : null,
      getClientRects: () => options.visible === false ? [] : [{}],
    }) as unknown as HTMLElement;
    expect(canRestoreAppShellFocus(element())).toBe(true);
    expect(canRestoreAppShellFocus(element({ connected: false }))).toBe(false);
    expect(canRestoreAppShellFocus(element({ disabled: true }))).toBe(false);
    expect(canRestoreAppShellFocus(element({ hidden: true }))).toBe(false);
    expect(canRestoreAppShellFocus(element({ visible: false }))).toBe(false);
    expect(canRestoreAppShellFocus(null)).toBe(false);
  });
});
