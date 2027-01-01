import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createSessionsBrowseFlow,
  createSessionsBrowseRequest,
  resolveSessionsBrowseFlowReply,
  SessionsBrowseCoordinator,
  type SessionsBrowseFlow,
} from '../../src/webview/features/app-shell/session-browse-coordinator';
import { SessionsWorkbenchLayout, SessionsWorkbenchRequestIdSequence } from '../../src/webview/sessions-workbench';
import type { StudioSessionScope } from '../../src/shared/contracts/studio-sessions';
import type { StudioWorkspaceRoute } from '../../src/webview/features/app-shell/studio-workspace-state';
import { StudioInspectorPanel, type StudioInspector } from '../../src/webview/features/app-shell/StudioInspectorPanel';

const styles = readFileSync(new URL('../../src/webview/sessions-workbench.css', import.meta.url), 'utf8');

function render(leftOpen: boolean, rightOpen: boolean): string {
  return renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen={leftOpen} rightOpen={rightOpen}
    onToggleLeft={vi.fn()} onToggleRight={vi.fn()}
    sessions={<div data-session-tree>Source and session rows</div>}
    center={<div data-session-reader>Waiting for a session</div>}
    detail={<div data-session-detail>No session selected</div>} />);
}

function blockFor(source: string, selector: string): string {
  const start = source.indexOf(selector);
  if (start < 0) return '';
  const open = source.indexOf('{', start);
  if (open < 0) return '';
  let depth = 1;
  for (let index = open + 1; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(open + 1, index);
  }
  return '';
}

describe('standalone Sessions workbench composition', () => {
  it.each(['mcp', 'diagnostics'] as const)('mounts the %s footer action and its own resource workspace', workspaceRoute => {
    const markup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen workspaceRoute={workspaceRoute}
      onWorkspaceRoute={vi.fn()} onToggleLeft={vi.fn()} onToggleRight={vi.fn()}
      sessions={<p>Retained Sessions</p>} center={<p>Reader</p>} detail={<p>Inspector</p>}
      mcp={<p>Current reader MCP operations</p>} diagnostics={<p>Current reader diagnostics</p>} />);
    expect(markup).toContain('class="studio-rail-spacer"');
    expect(markup).toContain('aria-label="MCP Operations"');
    expect(markup).toContain('aria-label="Reader diagnostics"');
    expect(markup).toContain(`id="studio-workspace-panel-${workspaceRoute}"`);
    expect(markup).toContain(workspaceRoute === 'mcp' ? 'Current reader MCP operations' : 'Current reader diagnostics');
  });

  it('places resource pages in the remaining content columns, after the retained Sessions column', () => {
    expect(blockFor(styles, '.sessions-workbench-resource-page')).toMatch(/grid-column:\s*3\s*\/\s*-1\s*;/u);
    expect(blockFor(styles, '.sessions-workbench-sessions {')).toMatch(/grid-column:\s*2\s*;/u);
    expect(blockFor(styles, ".sessions-workbench[data-left-open='false'] .sessions-workbench-grid")).toContain('--left-pane-width: 0px');
    expect(blockFor(styles, '@container sessions-workbench (max-width: 759px)')).toContain('--left-pane-width: 0px');
  });

  it.each<StudioWorkspaceRoute | null>(['collections', 'previews', null])('keeps the visible Sessions tree and its state when a resource route is active (%s)', workspaceRoute => {
    const onToggleLeft = vi.fn();
    const onToggleRight = vi.fn();
    const markup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen
      workspaceRoute={workspaceRoute} onWorkspaceRoute={vi.fn()}
      onToggleLeft={onToggleLeft} onToggleRight={onToggleRight}
      sessions={<div data-session-tree><input defaultValue="Retained session state" /></div>}
      center={<div data-session-reader>Retained reader</div>}
      detail={<div data-session-detail>Retained detail</div>}
      collections={<label>Collection name<input defaultValue="Collection draft" /></label>}
      previews={<p>Recent previews</p>} imports={<p>Import sources</p>} />);

    expect(markup).toContain('data-left-open="true" data-right-open="false"');
    const left = markup.match(/<aside id="sessions-workbench-left"[^>]*>/u)?.[0];
    expect(left).not.toContain('hidden=');
    expect(left).not.toContain('inert=');
    expect(markup).toMatch(/<main class="sessions-workbench-center[^>]*hidden="" inert=""/u);
    expect(markup).toMatch(/<aside id="sessions-workbench-detail"[^>]*hidden="" inert=""/u);
    expect(markup).toContain('value="Retained session state"');
    expect(markup).toContain('Retained reader');
    expect(markup).toContain('Retained detail');
    if (workspaceRoute !== null) {
      const page = markup.match(/<section class="sessions-workbench-resource-page[^>]*>/u)?.[0];
      expect(page).toContain(`id="studio-workspace-panel-${workspaceRoute}"`);
      expect(page).not.toContain('hidden=');
      expect(page).not.toContain('inert=');
    }
    expect(onToggleLeft).not.toHaveBeenCalled();
    expect(onToggleRight).not.toHaveBeenCalled();
  });

  it.each([undefined, true])('lays out the same Import panel beside or in place of the reader (%s)', importExpanded => {
    const markup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen workspaceRoute="import"
      onWorkspaceRoute={vi.fn()} onToggleLeft={vi.fn()} onToggleRight={vi.fn()}
      {...(importExpanded === undefined ? {} : { importExpanded })}
      sessions={<div>Retained tree</div>} center={<div>Retained reader</div>} detail={<div>Retained detail</div>}
      imports={<textarea defaultValue="retained draft" />} />);
    expect(markup).toMatch(/<aside id="sessions-workbench-left"[^>]*hidden="" inert=""/u);
    const reader = markup.match(/<main class="sessions-workbench-center[^>]*>/u)?.[0];
    expect(reader?.includes('hidden=""')).toBe(importExpanded === true);
    expect(markup).toContain(`data-sidebar="${importExpanded !== true}"`);
    expect(markup.match(/id="studio-workspace-panel-import"/gu)).toHaveLength(1);
    expect(markup).toContain('retained draft');
    expect(markup).toContain(`aria-label="${importExpanded ? 'Open' : 'Close'} Import Source sidebar" aria-controls="studio-workspace-panel-import" aria-expanded="${!importExpanded}"`);
  });

  it('uses the approved square terminal SVG for the Query Studio command', () => {
    const markup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen workspaceRoute="sessions"
      onWorkspaceRoute={vi.fn()} onToggleLeft={vi.fn()} onToggleRight={vi.fn()} onOpenQuery={vi.fn()}
      sessions={null} center={null} detail={null} />);
    const query = markup.match(/<button[^>]*aria-label="Query Studio"[^>]*>.*?<\/button>/u)?.[0];
    expect(query).toContain('data-studio-query-action="true"');
    expect(query).not.toContain('disabled=""');
    expect(query).toContain('<rect x="3" y="4" width="18" height="16" rx="2"');
    expect(query).toContain('d="m7 9 3 3-3 3"');
    expect(query).toContain('d="M12 15h5"');
    expect(query).toContain('aria-hidden="true"');
    const unavailableMarkup = renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen workspaceRoute="sessions"
      onWorkspaceRoute={vi.fn()} onToggleLeft={vi.fn()} onToggleRight={vi.fn()}
      sessions={null} center={null} detail={null} />);
    const unavailableQuery = unavailableMarkup.match(/<button[^>]*aria-label="Query Studio"[^>]*>.*?<\/button>/u)?.[0];
    expect(unavailableQuery).toContain('disabled=""');
  });

  it('renders the command rail, source tree, waiting reader, and secondary detail pane', () => {
    const markup = render(true, true);

    expect(markup).toContain('<nav class="sessions-workbench-rail jv-scroll-hover" aria-label="Sessions commands">');
    expect(markup).toContain('<aside id="sessions-workbench-left" class="sessions-workbench-sessions" aria-label="Agent Sessions">');
    expect(markup).toContain('<main class="sessions-workbench-center jv-scroll-pane" aria-label="Session reader">');
    expect(markup).toContain('<aside id="sessions-workbench-detail" class="sessions-workbench-detail" aria-label="Inspector">');
    expect(markup).not.toContain('sessions-workbench-header');
    expect(markup.match(/class="detail-tabs jv-scroll-hover"/gu)).toHaveLength(1);
    expect(markup).toMatch(/class="sessions-workbench-pane-content jv-scroll-hover"[^>]*data-session-tree-viewport/u);
    expect(markup.match(/class="icon-button" title="Close Inspector" aria-label="Close Inspector"/gu)).toHaveLength(1);
    expect(markup).toContain('data-session-tree="true"');
    expect(markup).toContain('data-session-reader="true"');
    expect(markup).toContain('data-session-detail="true"');
    expect(markup).not.toContain('fake-jsonl');
  });

  it('binds each layout glyph only to its own pane visibility', () => {
    const leftExpanded = render(true, false);
    const rightExpanded = render(false, true);

    expect(leftExpanded).toContain('data-left-open="true" data-right-open="false"');
    expect(leftExpanded).toContain('class="layout-glyph layout-glyph-left" data-expanded="true"');
    expect(leftExpanded).toContain('class="layout-glyph layout-glyph-right" data-expanded="false"');
    expect(leftExpanded).toMatch(/aria-controls="sessions-workbench-left" aria-expanded="true"/u);
    expect(leftExpanded).toMatch(/aria-controls="sessions-workbench-detail" aria-expanded="false"/u);
    expect(leftExpanded).not.toMatch(/id="sessions-workbench-left"[^>]*hidden=""/u);
    expect(leftExpanded).toMatch(/id="sessions-workbench-detail"[^>]*hidden=""/u);

    expect(rightExpanded).toContain('data-left-open="false" data-right-open="true"');
    expect(rightExpanded).toContain('class="layout-glyph layout-glyph-left" data-expanded="false"');
    expect(rightExpanded).toContain('class="layout-glyph layout-glyph-right" data-expanded="true"');
    expect(rightExpanded).toMatch(/aria-controls="sessions-workbench-left" aria-expanded="false"/u);
    expect(rightExpanded).toMatch(/aria-controls="sessions-workbench-detail" aria-expanded="true"/u);
    expect(rightExpanded).toMatch(/id="sessions-workbench-left"[^>]*hidden=""/u);
    expect(rightExpanded).not.toMatch(/id="sessions-workbench-detail"[^>]*hidden=""/u);
  });

  it('keeps the center adaptive and presents each side pane as an overlay at narrow container widths', () => {
    const grid = blockFor(styles, '.sessions-workbench-grid');
    const compact = blockFor(styles, '@container sessions-workbench (max-width: 759px)');
    const detailOverlay = blockFor(styles, ".sessions-workbench[data-right-overlay='true'][data-right-open='true'] .sessions-workbench-detail");

    expect(grid).toContain('minmax(0, 1fr)');
    expect(styles).toContain(".sessions-workbench[data-left-open='false'] .sessions-workbench-grid");
    expect(styles).toContain(".sessions-workbench[data-right-open='false'] .sessions-workbench-grid");
    expect(compact).toContain(".sessions-workbench[data-left-open='true'] .sessions-workbench-sessions");
    expect(detailOverlay).toContain('position: absolute;');
    expect(detailOverlay).toContain('width: min(var(--studio-inspector-width, 480px), calc(100% - 52px));');
    expect(grid).toContain('--right-splitter-width: 5px');
  });

  it('shows Session info after reader retirement with disabled record tabs and one truthful body', () => {
    const markup = renderToStaticMarkup(<StudioInspectorPanel inspector={{ sessionSelected: false } as StudioInspector}
      visible hasReader={false} onClose={vi.fn()}><p>Selected catalog B · Open failed</p></StudioInspectorPanel>);
    expect(markup).toMatch(/aria-selected="true"[^>]*aria-controls="record-detail-views-panel-session"/u);
    expect(markup).toMatch(/class="sessions-workbench-record-content" hidden="" inert=""/u);
    expect(markup).toMatch(/class="sessions-workbench-detail-content jv-scroll-pane"><p>Selected catalog B/u);
    expect(markup.match(/disabled=""/gu)).toHaveLength(5);
    expect(markup).not.toContain('Record #');
  });
});

const initialScope: StudioSessionScope = { provider: 'all', sort: 'activity' };
const connectedScope: StudioSessionScope = { provider: 'all', sourceId: 'codex-local', sort: 'activity' };
const generation = 'a'.repeat(32);

function currentFor(flow: SessionsBrowseFlow, enabled = false) {
  return { generation: flow.generation, revision: flow.revision, scope: flow.scope, enabled, active: true };
}

function accept(flow: SessionsBrowseFlow, enabled = false, selectedSourceId?: string) {
  return resolveSessionsBrowseFlowReply(flow, flow.phase, {
    version: 1, revision: flow.revision, type: 'done', outcome: 'accepted',
    ...(selectedSourceId === undefined ? {} : { selectedSourceId }),
  }, currentFor(flow, enabled));
}

describe('standalone Sessions browse flow', () => {
  it('carries a detected provider only on the explicit Connect request', () => {
    const connect = createSessionsBrowseFlow(0, 'connect', generation, 1, initialScope);

    expect(connect.phase).toBe('attention');
    expect(createSessionsBrowseRequest('attention', connect)).toEqual({
      version: 1, revision: 1, scope: initialScope, type: 'attention', active: true,
    });
    const authorization = accept(connect);
    expect(authorization).toMatchObject({ type: 'request', requestType: 'connect', flow: { phase: 'connect' } });
    if (authorization.type !== 'request') throw new Error('Expected explicit authorization request.');
    expect(createSessionsBrowseRequest('connect', authorization.flow)).toEqual({
      version: 1, revision: 1, scope: initialScope, type: 'connect', providerId: 'codex', operationId: connect.operationId,
    });
  });

  it('orders Connect, selected-source attention, Enable, Refresh, then List', () => {
    const declaration = createSessionsBrowseFlow(1, 'connect', generation, 4, initialScope);
    expect(declaration.phase).toBe('attention');

    const connect = accept(declaration, false);
    expect(connect).toMatchObject({ type: 'request', requestType: 'connect', flow: { phase: 'connect', revision: 4 } });
    if (connect.type !== 'request') throw new Error('Expected Connect after active attention.');

    const attention = accept(connect.flow, false, 'codex-local');
    expect(attention).toMatchObject({ type: 'attention', scope: connectedScope, flow: { phase: 'attention', revision: 5 } });
    if (attention.type !== 'attention') throw new Error('Expected attention transition');

    const enable = accept(attention.flow, false);
    expect(enable).toMatchObject({ type: 'request', requestType: 'enable', flow: { phase: 'enable' } });
    if (enable.type !== 'request') throw new Error('Expected enable transition');

    const refresh = accept(enable.flow, false);
    expect(refresh).toMatchObject({ type: 'request', requestType: 'refresh', flow: { phase: 'refresh' } });
    if (refresh.type !== 'request') throw new Error('Expected refresh transition');

    expect(accept(refresh.flow, true)).toMatchObject({ type: 'list', scope: connectedScope, revision: 5 });
  });

  it('enables an already-authorized source before refreshing and listing', () => {
    const flow = createSessionsBrowseFlow(2, 'enable', generation, 9, connectedScope);
    expect(flow.phase).toBe('attention');

    const enable = accept(flow, true);
    expect(enable).toMatchObject({ type: 'request', requestType: 'enable', flow: { phase: 'enable' } });
    if (enable.type !== 'request') throw new Error('Expected enable transition');

    const refresh = accept(enable.flow, true);
    expect(refresh).toMatchObject({ type: 'request', requestType: 'refresh' });
    if (refresh.type !== 'request') throw new Error('Expected refresh transition');

    expect(accept(refresh.flow, true)).toMatchObject({ type: 'list', scope: connectedScope, revision: 9 });
  });

  it.each(['failed', 'cancelled', 'unavailable'] as const)(
    'does not continue after a %s Connect or Enable result', outcome => {
      const declaration = createSessionsBrowseFlow(3, 'connect', generation, 1, initialScope);
      const connect = accept(declaration);
      if (connect.type !== 'request') throw new Error('Expected Connect after active attention.');
      const failedConnect = resolveSessionsBrowseFlowReply(connect.flow, 'connect', {
        version: 1, revision: 1, type: 'done', outcome,
      }, currentFor(connect.flow));
      expect(failedConnect).toEqual({ type: 'failed', phase: 'connect' });

      const enable = createSessionsBrowseFlow(4, 'enable', generation, 2, connectedScope);
      const failedEnable = resolveSessionsBrowseFlowReply(enable, 'attention', {
        version: 1, revision: 2, type: 'done', outcome,
      }, currentFor(enable, true));
      expect(failedEnable).toEqual({ type: 'failed', phase: 'attention' });
    },
  );

  it.each([
    { name: 'sort change', generation, revision: 2, scope: { ...initialScope, sort: 'created' as const } },
    { name: 'source change', generation, revision: 2, scope: { ...connectedScope, sourceId: 'claude-local' } },
    { name: 'panel remount', generation: 'b'.repeat(32), revision: 1, scope: initialScope },
  ])('retires a late reply after $name without changing the new consumer', identity => {
    const declaration = createSessionsBrowseFlow(5, 'connect', generation, 1, initialScope);
    const connect = accept(declaration);
    if (connect.type !== 'request') throw new Error('Expected Connect after active attention.');
    const transition = resolveSessionsBrowseFlowReply(connect.flow, 'connect', {
      version: 1, revision: 1, type: 'done', outcome: 'accepted', selectedSourceId: 'codex-local',
    }, { ...identity, enabled: false, active: true });

    expect(transition).toEqual({ type: 'retire' });
    expect(['attention', 'request', 'list']).not.toContain(transition.type);
  });

  it('ignores replies for a previous phase and refuses a Connect result without a selected source', () => {
    const declaration = createSessionsBrowseFlow(6, 'connect', generation, 3, initialScope);
    const oldPhase = resolveSessionsBrowseFlowReply(declaration, 'refresh', {
      version: 1, revision: 3, type: 'done', outcome: 'accepted',
    }, currentFor(declaration));
    const connect = accept(declaration);
    if (connect.type !== 'request') throw new Error('Expected Connect after active attention.');
    const missingSource = resolveSessionsBrowseFlowReply(connect.flow, 'connect', {
      version: 1, revision: 3, type: 'done', outcome: 'accepted',
    }, currentFor(connect.flow));

    expect(oldPhase).toEqual({ type: 'ignore' });
    expect(missingSource).toEqual({ type: 'failed', phase: 'connect' });
  });

  it('executes each accepted Connect flow request in order through the standalone coordinator', () => {
    let current = { generation, revision: 1, scope: initialScope, enabled: false, active: true };
    const effects: string[] = [];
    const coordinator = new SessionsBrowseCoordinator({
      current: () => current,
      send: (requestType, flow) => effects.push(`${requestType}:${flow.revision}:${flow.scope.sourceId ?? '-'}`),
      selectScope: (scope, revision) => {
        current = { ...current, scope, revision };
        effects.push(`scope:${revision}:${scope.sourceId ?? '-'}`);
      },
      list: (scope, revision) => effects.push(`list:${revision}:${scope.sourceId ?? '-'}`),
      fail: (_flow, phase) => effects.push(`failed:${phase}`),
    });
    const connect = createSessionsBrowseFlow(7, 'connect', generation, 1, initialScope);

    coordinator.begin(connect);
    coordinator.receive(connect.id, 'attention', { version: 1, revision: 1, type: 'done', outcome: 'accepted' });
    const authorize = coordinator.currentFlow;
    if (!authorize) throw new Error('Expected Connect after the active declaration.');
    coordinator.receive(authorize.id, 'connect', {
      version: 1, revision: 1, type: 'done', outcome: 'accepted', selectedSourceId: 'codex-local',
    });
    const attention = coordinator.currentFlow;
    if (!attention) throw new Error('Expected selected-source attention flow');
    coordinator.receive(attention.id, 'attention', { version: 1, revision: 2, type: 'done', outcome: 'accepted' });
    const enable = coordinator.currentFlow;
    if (!enable) throw new Error('Expected enable flow');
    coordinator.receive(enable.id, 'enable', { version: 1, revision: 2, type: 'done', outcome: 'accepted' });
    const refresh = coordinator.currentFlow;
    if (!refresh) throw new Error('Expected refresh flow');
    current = { ...current, enabled: true };
    coordinator.receive(refresh.id, 'refresh', { version: 1, revision: 2, type: 'done', outcome: 'accepted' });

    expect(effects).toEqual([
      'attention:1:-', 'connect:1:-', 'scope:2:codex-local', 'attention:2:codex-local', 'enable:2:codex-local',
      'refresh:2:codex-local', 'list:2:codex-local',
    ]);
    expect(coordinator.currentFlow).toBeUndefined();
  });

  it('executes Enable for an already-authorized source before Refresh and List', () => {
    let current = { generation, revision: 4, scope: connectedScope, enabled: true, active: true };
    const effects: string[] = [];
    const coordinator = new SessionsBrowseCoordinator({
      current: () => current,
      send: (requestType, flow) => effects.push(`${requestType}:${flow.scope.sourceId}`),
      selectScope: (scope, revision) => { current = { ...current, scope, revision }; },
      list: (scope, revision) => effects.push(`list:${revision}:${scope.sourceId}`),
      fail: (_flow, phase) => effects.push(`failed:${phase}`),
    });
    const flow = createSessionsBrowseFlow(9, 'enable', generation, 4, connectedScope);

    coordinator.begin(flow);
    coordinator.receive(flow.id, 'attention', { version: 1, revision: 4, type: 'done', outcome: 'accepted' });
    const enable = coordinator.currentFlow;
    if (!enable) throw new Error('Expected enable request');
    coordinator.receive(enable.id, 'enable', { version: 1, revision: 4, type: 'done', outcome: 'accepted' });
    const refresh = coordinator.currentFlow;
    if (!refresh) throw new Error('Expected refresh request');
    coordinator.receive(refresh.id, 'refresh', { version: 1, revision: 4, type: 'done', outcome: 'accepted' });

    expect(effects).toEqual([
      'attention:codex-local', 'enable:codex-local', 'refresh:codex-local', 'list:4:codex-local',
    ]);
  });

  it.each([
    { name: 'sort changed', current: { generation, revision: 2, scope: { ...initialScope, sort: 'created' as const } } },
    { name: 'source changed', current: { generation, revision: 2, scope: { ...connectedScope, sourceId: 'claude-local' } } },
    { name: 'panel remounted', current: { generation: 'b'.repeat(32), revision: 1, scope: initialScope } },
  ])('does not emit follow-up effects when Connect resolves after $name', ({ current: next }) => {
    let current = { generation, revision: 1, scope: initialScope, enabled: false, active: true };
    const effects: string[] = [];
    const coordinator = new SessionsBrowseCoordinator({
      current: () => current,
      send: requestType => effects.push(requestType),
      selectScope: (scope, revision) => { current = { ...current, scope, revision }; effects.push('scope'); },
      list: () => effects.push('list'),
      fail: (_flow, phase) => effects.push(`failed:${phase}`),
    });
    const flow = createSessionsBrowseFlow(10, 'connect', generation, 1, initialScope);

    coordinator.begin(flow);
    coordinator.receive(flow.id, 'attention', { version: 1, revision: 1, type: 'done', outcome: 'accepted' });
    const connect = coordinator.currentFlow;
    if (!connect) throw new Error('Expected explicit Connect after attention.');
    current = { ...next, enabled: false, active: true };
    coordinator.receive(connect.id, 'connect', {
      version: 1, revision: 1, type: 'done', outcome: 'accepted', selectedSourceId: 'codex-local',
    });

    expect(effects).toEqual(['attention', 'connect']);
    expect(current).toEqual({ ...next, enabled: false, active: true });
    expect(coordinator.currentFlow).toBeUndefined();
  });

  it('does not list after a cancelled or failed Refresh', () => {
    for (const outcome of ['cancelled', 'failed'] as const) {
      let current = { generation, revision: 1, scope: connectedScope, enabled: true, active: true };
      const effects: string[] = [];
      const coordinator = new SessionsBrowseCoordinator({
        current: () => current,
        send: requestType => effects.push(requestType),
        selectScope: (scope, revision) => { current = { ...current, scope, revision }; },
        list: () => effects.push('list'),
        fail: (_flow, phase) => effects.push(`failed:${phase}`),
      });
      const flow = createSessionsBrowseFlow(8, 'enable', generation, 1, connectedScope);
      coordinator.begin(flow);
      coordinator.receive(flow.id, 'attention', { version: 1, revision: 1, type: 'done', outcome: 'accepted' });
      const enable = coordinator.currentFlow;
      if (!enable) throw new Error('Expected Enable request');
      coordinator.receive(enable.id, 'enable', { version: 1, revision: 1, type: 'done', outcome: 'accepted' });
      const refresh = coordinator.currentFlow;
      if (!refresh) throw new Error('Expected Refresh request');
      coordinator.receive(refresh.id, 'refresh', { version: 1, revision: 1, type: 'done', outcome });

      expect(effects).toEqual(['attention', 'enable', 'refresh', 'failed:refresh']);
      expect(coordinator.currentFlow).toBeUndefined();
    }
  });
});

describe('standalone Sessions request identities', () => {
  it('keeps context-recreated request IDs unique and accepted by a retired-ID port', () => {
    const retired = new Set<string>();
    const accept = (requestId: string): boolean => {
      if (retired.has(requestId)) return false;
      retired.add(requestId);
      return true;
    };
    const oldContext = new SessionsWorkbenchRequestIdSequence();
    const firstRequest = oldContext.next();
    expect(accept(firstRequest)).toBe(true);

    const newContext = new SessionsWorkbenchRequestIdSequence();
    const secondContextFirstRequest = newContext.next();

    expect(secondContextFirstRequest).not.toBe(firstRequest);
    expect(accept(secondContextFirstRequest)).toBe(true);
    expect(newContext.next()).not.toBe(secondContextFirstRequest);
  });
});
