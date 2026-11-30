import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OpsStore } from '../../src/extension/mcp/ops-store';
import { StudioMcpAccessControls, StudioMcpDiagnostics, type StudioMcpUi } from '../../src/webview/features/app-shell/StudioMcp';
import { StudioDrawers } from '../../src/webview/features/app-shell/StudioDrawers';
import { CollectionsSection, StudioSessionOpenButton, StudioSessionsDrawer, type StudioSessionsDrawerProps } from '../../src/webview/features/app-shell/StudioSessionsDrawer';
import { StudioSessionsTree } from '../../src/webview/features/app-shell/StudioSessionsTree';

const ui = (overrides: Partial<StudioMcpUi> = {}): StudioMcpUi => ({ busy: false, request: vi.fn(), ...overrides });

function findElement(node: ReactNode, predicate: (element: ReactElement) => boolean): ReactElement | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  if (predicate(node)) return node;
  const children = (node.props as { children?: ReactNode }).children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findElement(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
}

function click(element: ReactElement | undefined): void {
  const onClick = (element?.props as { onClick?: () => void } | undefined)?.onClick;
  if (onClick === undefined) throw new Error('Expected a clickable action.');
  onClick();
}

describe('SPA MCP composition', () => {
  it('keeps unavailable import actions inside the SPA without a native Navigator fallback', () => {
    const openNative = vi.fn();
    const markup = renderToStaticMarkup(<StudioDrawers drawer="import" onOpenNativeNavigator={openNative} />);
    expect(markup).toContain('Open Agent Sessions in the left rail');
    expect(markup).not.toContain('Open native Navigator');
    expect(openNative).not.toHaveBeenCalled();
  });

  it('renders revoked collection links with fixed unavailable text and no source or native identity', () => {
    const markup = renderToStaticMarkup(<CollectionsSection state={{ collections: [
      { collectionId: 'collection-safe', displayName: 'Work', entryCount: 1 },
    ], entries: [{ entryId: 'entry-safe', collectionId: 'collection-safe', referenceKind: 'session', available: false }],
      selectedCollectionId: 'collection-safe', metadataRevision: '7', cursors: [undefined], busy: false }} onOpen={vi.fn()} />);
    expect(markup).toContain('Source unavailable');
    expect(markup).toContain('Alias for unavailable reference');
    expect(markup).toContain('session · Unavailable');
    for (const identity of ['provider-private', 'source-private', 'native-session-private', 'generation-private']) {
      expect(markup).not.toContain(identity);
    }
  });

  it('keeps direct session opening in Agent Sessions without MCP actions', () => {
    const onAction = vi.fn();
    const markup = renderToStaticMarkup(<StudioSessionsDrawer scope={{ provider: 'codex', sourceId: 'synthetic', sort: 'activity' }} sources={[
      { sourceId: 'synthetic', provider: 'codex', label: 'Synthetic source', generation: 'g1', count: 1, status: 'cached', hasMore: false,
        reference: { providerId: 'codex', sourceId: 'synthetic', nativeId: '@source', referenceKind: 'source' } },
    ]} enabled rows={[
      { sourceId: 'synthetic', providerId: 'codex', generation: 'g1', nativeId: 'session-1', label: 'Synthetic session title', kind: 'session', hasChildren: false },
    ]} busy={false} hasNext={false} hasPrevious={false} nested={false} onScope={vi.fn()} onAction={onAction}
      onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()} />);
    expect(markup).not.toContain('MCP session access');
    expect(markup).not.toContain('Inspect granted catalog');
    expect(markup).toContain('title="Open session in JsonlView"'); expect(markup).toContain('Synthetic session title');
    expect(onAction).not.toHaveBeenCalled();
  });
  it('shows known provider consent placeholders without claiming detected sources', () => {
    const markup = renderToStaticMarkup(<StudioSessionsDrawer scope={{ provider: 'all', sort: 'activity' }} sources={[]} enabled rows={[]}
      busy={false} hasNext={false} hasPrevious={false} nested={false} onScope={vi.fn()} onAction={vi.fn()}
      onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()} />);
    expect(markup).toContain('aria-label="Connect Codex"');
    expect(markup).toContain('aria-label="Connect Claude"');
    expect(markup).toContain('Availability not checked');
    expect(markup).toContain('Connect and browse sessions');
    expect(markup).not.toContain('Codex not connected');
    expect(markup).not.toContain('Claude not connected');
    expect(markup).not.toContain('Generic JSONL not connected');
    expect(markup).not.toContain('Authorize Codex');
    expect(markup).toContain('aria-label="Agent sessions"');
  });
  it('offers explicit provider Connect while disabled without granting or detecting during render', () => {
    const onAction = vi.fn();
    const props: StudioSessionsDrawerProps = { scope: { provider: 'all', sort: 'activity' }, sources: [],
      enabled: false, rows: [], busy: false, hasNext: false, hasPrevious: false, nested: false,
      onScope: vi.fn(), onAction, onNext: vi.fn(), onPrevious: vi.fn(), onChildren: vi.fn(), onRoot: vi.fn() };
    const markup = renderToStaticMarkup(<StudioSessionsDrawer {...props} />);
    expect(markup).not.toContain('Claude detected');
    expect(markup).not.toContain('Authorize Claude');
    expect(markup).toContain('Sessions are disabled.');
    expect(markup).toContain('aria-label="Connect Claude"');
    expect(onAction).not.toHaveBeenCalled();
  });
  it('renders authorized sources as provider groups with retry and direct session opening', () => {
    const onAction = vi.fn(); const onChildren = vi.fn(); const onBranch = vi.fn();
    const props: StudioSessionsDrawerProps = { scope: { provider: 'all', sourceId: 'synthetic', sort: 'activity' }, sources: [
      { sourceId: 'synthetic', provider: 'codex', label: 'Synthetic Codex source', generation: 'g1', count: 1, status: 'error', hasMore: false,
        reference: { providerId: 'codex', sourceId: 'synthetic', nativeId: '@source', referenceKind: 'source' } },
    ], enabled: true, rows: [
      { sourceId: 'synthetic', providerId: 'codex', generation: 'g1', nativeId: 'session-1', label: 'Synthetic session title', kind: 'session', hasChildren: true },
    ], busy: false, hasNext: false, hasPrevious: false, nested: false, onScope: vi.fn(), onAction,
      onNext: vi.fn(), onPrevious: vi.fn(), onChildren, onBranch, onRoot: vi.fn() };
    const markup = renderToStaticMarkup(<StudioSessionsDrawer {...props} />);
    expect(markup).toContain('Codex');
    expect(markup).toContain('Synthetic Codex source');
    expect(markup).toContain('Retry source');
    expect(markup).toContain('Open session in JsonlView');
    expect(markup).toContain('Synthetic session title');
    expect(markup).toContain('aria-label="Expand children of Synthetic session title"');
    expect(onAction).not.toHaveBeenCalled();
    const openButton = findElement(StudioSessionOpenButton({ row: props.rows[0]!, onAction }), candidate => candidate.type === 'button'
      && (candidate.props as { title?: string }).title === 'Open session in JsonlView');
    expect(openButton).toBeDefined();
    click(openButton);
    expect(onAction).toHaveBeenCalledWith({ type: 'open', selected: { sourceId: 'synthetic', generation: 'g1', nativeId: 'session-1' } });
    expect(onChildren).not.toHaveBeenCalled();
    expect(onBranch).not.toHaveBeenCalled();

    // Observe the tree-generated branch and direct-open callbacks independently.
    const controls: ReactNode[] = [];
    renderToStaticMarkup(<StudioSessionsTree state={props} providers={[{ id: 'codex', label: 'Codex' }]}
      onConnect={vi.fn()} renderSourceActions={() => null} renderSession={(row, open, disclosure) => {
        const button = StudioSessionOpenButton({ row, onAction, onOpen: open });
        controls.push(disclosure, button);
        return <>{disclosure}{button}</>;
      }} />);
    onAction.mockClear();
    click(findElement(controls, candidate => candidate.type === 'button'
      && (candidate.props as { 'aria-label'?: string })['aria-label'] === 'Expand children of Synthetic session title'));
    expect(onBranch).toHaveBeenCalledExactlyOnceWith({ ...props.rows[0]!, sort: props.scope.sort });
    expect(onAction).not.toHaveBeenCalled();
    expect(onChildren).not.toHaveBeenCalled();
    expect(props.onScope).not.toHaveBeenCalled();

    onBranch.mockClear();
    click(findElement(controls, candidate => candidate.type === 'button'
      && (candidate.props as { title?: string }).title === 'Open session in JsonlView'));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ type: 'open', selected: {
      sourceId: 'synthetic', generation: 'g1', nativeId: 'session-1',
    } }, { branches: {} });
    expect(onBranch).not.toHaveBeenCalled();
    expect(onChildren).not.toHaveBeenCalled();
    expect(props.onScope).not.toHaveBeenCalled();
  });
  it('keeps MCP access and reader diagnostics independently discoverable without render actions', () => {
    const state = ui({ snapshot: new OpsStore().snapshot() });
    const markup = renderToStaticMarkup(<StudioDrawers drawer="mcp" studio={{ mcpDiagnostics: <StudioMcpDiagnostics ui={state} /> }}
      onOpenNativeNavigator={vi.fn()} diagnostics={<p>Synthetic reader diagnostic</p>} />);
    expect(markup).toContain('MCP Operations'); expect(markup).not.toContain('Synthetic reader diagnostic');
    const diagnostics = renderToStaticMarkup(<StudioDrawers drawer="diagnostics" studio={{ mcpDiagnostics: <StudioMcpDiagnostics ui={state} /> }}
      onOpenNativeNavigator={vi.fn()} diagnostics={<p>Synthetic reader diagnostic</p>} />);
    expect(diagnostics).toContain('Reader diagnostics'); expect(diagnostics).toContain('Synthetic reader diagnostic');
    expect(markup).toContain('not-owned'); expect(markup).toContain('unknown'); expect(markup).not.toContain('>0 / 0<');
    expect(markup).toContain('Refresh observation'); expect(markup).toContain('Copy sanitized diagnostics');
    expect(markup).toContain('Registering a source for Sessions grants no MCP access.');
    expect(markup).toContain('Grant MCP access…'); expect(markup).toContain('Revoke MCP access');
    expect(markup).toContain('Inspect granted catalog…');
    expect(markup).not.toContain('Start server'); expect(markup).not.toContain('Stop server');
    expect(state.request).not.toHaveBeenCalled();
  });
  it('sends only the requested MCP access action from the controls', () => {
    const state = ui({ access: { revision: 3, trusted: true, grantedCount: 1, contentEnabledCount: 0 } });
    const controls = StudioMcpAccessControls({ ui: state });
    for (const label of ['Grant MCP access…', 'Revoke MCP access', 'Inspect granted catalog…']) {
      click(findElement(controls, element => element.type === 'button'
        && (element.props as { children?: ReactNode }).children === label));
    }
    expect(state.request).toHaveBeenCalledTimes(3);
    expect(state.request).toHaveBeenNthCalledWith(1, { version: 1, action: 'grant' });
    expect(state.request).toHaveBeenNthCalledWith(2, { version: 1, action: 'revoke' });
    expect(state.request).toHaveBeenNthCalledWith(3, { version: 1, action: 'inspect' });
  });
  it('renders sanitized event detail and bounded filters as text, including an explicit eviction state', () => {
    const store = new OpsStore();
    store.observeRuntime({ lifecycleOwner: 'extension-host', runtimeState: 'ready', transport: 'none', protocolVersions: [], toolNames: ['jsonlview_list_threads'],
      limits: { maxConcurrency: 2, maxQueuedRequests: 8, budgetMs: 3000, maxInputLineBytes: 1048576, maxResponseBytes: 4194304, maxToolArgumentBytes: 32768 },
      sourceGrants: { count: 1, contentEnabledCount: 0, pathDisclosure: 'never' }, active: 0, queued: 0 });
    store.recordEvent({ toolName: 'jsonlview_list_threads', status: 'denied', durationMs: 1, bytesReturned: 4, errorCode: 'SOURCE_NOT_AUTHORIZED' });
    const snapshot = store.snapshot(); const event = snapshot.recentEvents[0]!;
    const markup = renderToStaticMarkup(<StudioMcpDiagnostics ui={ui({ snapshot, detail: { localEventId: event.localEventId, event } })} />);
    expect(markup).toContain('Tool filter'); expect(markup).toContain('Outcome filter'); expect(markup).toContain('Selected MCP event');
    expect(markup).toContain('SOURCE_NOT_AUTHORIZED'); expect(markup).toContain('aria-pressed="true"');
    const evicted = renderToStaticMarkup(<StudioMcpDiagnostics ui={ui({ snapshot, detail: { localEventId: event.localEventId, event: null } })} />);
    expect(evicted).toContain('no longer available at the current revision');
  });
});
