import React from 'react';
import type { StudioSessionProvider, StudioSessionRow, StudioSessionSource, StudioSessionTreePosition } from '@shared/contracts/studio-sessions';
import type { StudioSessionsDrawerProps } from './StudioSessionsDrawer';
import type { SessionTreeNode } from './session-tree-keyboard';
import { useSessionTreeKeyboard } from './use-session-tree-keyboard';
import { StudioRowEnd } from './StudioActionMenu';
import { captureSessionTree, restoreSessionTreeAnchor, sameSessionRow, sessionTreeViewport } from './session-tree-viewport';
import { authorizedSessionTreeRows, sessionTreePageKey, sessionTreeSourceTarget, type SessionTreePageTarget } from './session-tree-pages';
import { hasDefaultSessionDiscovery } from './session-providers';

interface StudioSessionsTreeProps {
  readonly navigationRevision?: number | undefined;
  readonly state: Pick<StudioSessionsDrawerProps, 'scope' | 'sources' | 'rows' | 'enabled' | 'busy' | 'hasNext' | 'hasPrevious'
    | 'onScope' | 'onAction' | 'onNext' | 'onPrevious' | 'sourceGrant' | 'catalogState'
    | 'currentSession' | 'treeRestoration' | 'treeRestoring' | 'onTreeInteraction' | 'treeVisible'
    | 'branchPages' | 'onBranch' | 'onBranchCollapse'>;
  readonly providers: readonly { readonly id: StudioSessionProvider; readonly label: string }[];
  readonly onConnect: (provider: StudioSessionProvider) => void;
  readonly renderSourceActions: (source: StudioSessionSource) => React.ReactNode;
  readonly renderSession: (row: StudioSessionRow, open: () => void, disclosure?: React.ReactNode) => React.ReactNode;
}
interface RenderedTreeNode extends SessionTreeNode {
  readonly label: string;
  readonly content: React.ReactNode;
  readonly children?: readonly RenderedTreeNode[];
  readonly note?: React.ReactNode;
  readonly groupLabel?: string;
  readonly className?: string;
  readonly current?: boolean;
  /** Session activation can be unavailable while presentation disclosure still works. */
  readonly unavailable?: boolean;
}
const sourceNodeId = (source: StudioSessionSource): string => JSON.stringify(['source', source.provider, source.sourceId]);
const sessionNodeId = (row: StudioSessionRow): string => JSON.stringify(['session', row.providerId, row.sourceId, row.nativeId]);
const disclosureIcon = (expanded: boolean): React.ReactNode => <span className="studio-tree-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>;

export function StudioSessionsTree({ state: incoming, providers, onConnect, renderSourceActions, renderSession, navigationRevision }: StudioSessionsTreeProps): React.JSX.Element {
  // Keep one bounded presentation cohort while the page owner rebuilds new-generation branches.
  // Retained rows cannot command an old generation; unchanged sources stay usable.
  const presentation = React.useRef(incoming);
  const sameScope = presentation.current.scope.provider === incoming.scope.provider
    && presentation.current.scope.sourceId === incoming.scope.sourceId && presentation.current.scope.sort === incoming.scope.sort;
  if (!incoming.busy || !incoming.enabled || !sameScope || incoming.sources.length === 0) presentation.current = incoming;
  const transitioning = (source: StudioSessionSource): boolean => incoming.busy && sameScope && incoming.enabled
    && incoming.sources.some(current => current.sourceId === source.sourceId && current.provider === source.provider
      && (current.status === 'loading' || (current.generation !== source.generation && Object.values(incoming.branchPages ?? {}).some(page =>
        page.continuing && page.target.sourceId === source.sourceId && page.target.providerId === source.provider))));
  const retainedSources = presentation.current.sources.filter(transitioning);
  const retains = (sourceId: string, provider: string): boolean => retainedSources.some(source => source.sourceId === sourceId && source.provider === provider);
  const state = retainedSources.length === 0 ? incoming : { ...incoming,
    sources: incoming.sources.map(source => retainedSources.find(previous => previous.sourceId === source.sourceId && previous.provider === source.provider) ?? source),
    rows: [...incoming.rows.filter(row => !retains(row.sourceId, row.providerId)), ...presentation.current.rows.filter(row => retains(row.sourceId, row.providerId))],
    branchPages: { ...Object.fromEntries(Object.entries(incoming.branchPages ?? {}).filter(([, page]) => !retains(page.target.sourceId, page.target.providerId))),
      ...Object.fromEntries(Object.entries(presentation.current.branchPages ?? {}).filter(([, page]) => retains(page.target.sourceId, page.target.providerId))) },
  };
  const continuationAnchor = React.useRef<StudioSessionTreePosition | undefined>(undefined);
  const wasBusy = React.useRef(false);
  const catalogState = state.catalogState ?? 'known';
  const pending = state.treeRestoring === true;
  const [choices, setChoices] = React.useState<Readonly<Record<string, boolean>>>({});
  const lastNavigation = React.useRef<number | undefined>(undefined);
  const restorationKey = React.useRef<string | undefined>(undefined);
  const treeRestoration = state.treeRestoration;
  const restoring = treeRestoration !== undefined && restorationKey.current !== treeRestoration.key;
  const expandedChoices = restoring ? treeRestoration.tree.branches : choices;
  const toggle = (id: string, expanded: boolean): void => {
    state.onTreeInteraction?.();
    setChoices(current => current[id] === expanded ? current : { ...current, [id]: expanded });
  };
  React.useLayoutEffect(() => {
    // Page replacement changes rows, not the disclosure of an already presented source.
    if (state.sources.every(source => choices[sourceNodeId(source)] !== undefined)) return;
    setChoices(current => {
      const initial = state.sources.filter(source => current[sourceNodeId(source)] === undefined);
      if (initial.length === 0) return current;
      return { ...current, ...Object.fromEntries(initial.map(source => [sourceNodeId(source), source.sourceId === state.scope.sourceId
        || (state.scope.sourceId === undefined && source === state.sources[0])
        || state.rows.some(row => row.sourceId === source.sourceId && row.providerId === source.provider)])) };
    });
  }, [choices, state.sources, state.scope.sourceId, state.rows]);
  React.useLayoutEffect(() => {
    if (state.treeRestoring || treeRestoration !== undefined) {
      lastNavigation.current = navigationRevision;
      return;
    }
    if (navigationRevision === undefined || navigationRevision === lastNavigation.current) return;
    const source = state.sources.find(item => item.sourceId === state.scope.sourceId);
    if (state.scope.sourceId && !source) return;
    lastNavigation.current = navigationRevision;
    const provider = source?.provider ?? (state.scope.provider === 'all' ? undefined : state.scope.provider);
    if (provider) setChoices(current => ({ ...current, [`provider:${provider}`]: true, ...(source ? { [sourceNodeId(source)]: true } : {}) }));
  }, [navigationRevision, state.scope.provider, state.scope.sourceId, state.sources, state.treeRestoring, treeRestoration]);
  const command = (id: string, label: string, activate: () => void, disabled = state.busy, ariaLabel = label): RenderedTreeNode => ({
    id, label: ariaLabel, activate, disabled,
    content: <button type="button" className="studio-tree-command" data-tree-primary tabIndex={-1} disabled={disabled} aria-label={ariaLabel} onClick={activate}>{label}</button>,
  });
  const branchCommands = (target: SessionTreePageTarget): RenderedTreeNode[] => {
    const page = state.branchPages?.[sessionTreePageKey(target)];
    const id = sessionTreePageKey(target);
    if (!page) return [];
    const available = incoming.sources.some(source => source.sourceId === target.sourceId && source.provider === target.providerId
      && source.generation === target.generation && source.status !== 'loading');
    const controls: RenderedTreeNode[] = [];
    if (page.status) controls.push(command(`${id}:retry`, 'Retry branch', () => state.onBranch?.(target, page.cursors), page.busy || !available));
    if (page.cursors.length > 1) controls.push(command(`${id}:previous`, 'Previous branch page', () => state.onBranch?.(target, page.cursors.slice(0, -1)), page.busy || !available));
    if (page.nextCursor !== undefined) controls.push(command(`${id}:next`, 'Next branch page', () => state.onBranch?.(target, [...page.cursors, page.nextCursor]), page.busy || !available));
    return controls;
  };
  const sessionNode = (row: StudioSessionRow, ancestors: ReadonlySet<string>): RenderedTreeNode => {
    const id = sessionNodeId(row);
    const target = { ...row, sort: state.scope.sort };
    const page = state.branchPages?.[sessionTreePageKey(target)];
    const expanded = expandedChoices[id] ?? false;
    const currentSource = incoming.sources.find(source => source.sourceId === row.sourceId && source.provider === row.providerId);
    const unavailable = currentSource === undefined || currentSource.generation !== row.generation || currentSource.status === 'loading';
    const open = (): void => {
      if (unavailable) return;
      state.onAction({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } },
        captureSessionTree(keyboard.rootRef.current, expandedChoices));
    };
    const expand = (next: boolean): void => {
      toggle(id, next);
      if (!next) state.onBranchCollapse?.(target);
      else if (!unavailable && !page?.open) state.onBranch?.(target);
    };
    const visited = new Set([...ancestors, id]);
    const children = row.hasChildren ? [...authorizedSessionTreeRows(page?.rows ?? [], state.sources)
      .filter(child => !visited.has(sessionNodeId(child))).map(child => sessionNode(child, visited)), ...branchCommands(target)] : undefined;
    const disclosure = row.hasChildren ? <button type="button" className="studio-tree-command studio-tree-children" title={expanded ? 'Collapse children' : 'Expand children'}
      aria-label={`${expanded ? 'Collapse' : 'Expand'} children of ${row.label}`} aria-expanded={expanded} onClick={() => expand(!expanded)}>{disclosureIcon(expanded)}</button> : undefined;
    return { id, label: row.label, className: 'studio-tree-session', current: sameSessionRow(row, state.currentSession), unavailable,
      activate: open, content: renderSession(row, open, disclosure), ...(children === undefined ? {} : { children, expanded, toggle: expand,
        groupLabel: `${row.label} children`, note: page?.busy ? <span role="status" className="studio-tree-state">Loading children…</span>
          : page?.status ? <span role="status" className="studio-tree-state">{page.status}</span> : undefined }) };
  };
  const sourceNode = (source: StudioSessionSource): RenderedTreeNode => {
    const id = sourceNodeId(source);
    const selected = source.sourceId === state.scope.sourceId;
    const target = sessionTreeSourceTarget(source, state.scope.sort);
    const sourcePage = state.branchPages?.[sessionTreePageKey(target)];
    const roots = authorizedSessionTreeRows(state.rows, state.sources).filter(row => row.sourceId === source.sourceId && row.providerId === source.provider);
    const rows = sourcePage?.rows ?? roots;
    const expanded = expandedChoices[id] ?? (selected || rows.length > 0);
    const loading = source.status === 'loading' || sourcePage?.busy || (selected && state.busy);
    const available = incoming.sources.some(current => current.sourceId === source.sourceId && current.provider === source.provider
      && current.generation === source.generation && current.status !== 'loading');
    const browse = (): void => { toggle(id, true); state.onBranch?.(target); };
    const expand = (next: boolean): void => {
      toggle(id, next);
      // Preserve the existing explicit expansion's bounded lazy list request.
      if (!next) state.onBranchCollapse?.(target);
      if (next && !expanded && (rows.length === 0 || sourcePage?.open === false) && state.enabled && available) state.onBranch?.(target);
    };
    const children: RenderedTreeNode[] = state.enabled ? [...rows.map(row => sessionNode(row, new Set())), ...branchCommands(target)] : [];
    if (state.enabled) {
      if (source.status === 'error') children.push(command(`${id}:retry`, selected ? 'Retry source' : 'Browse cached source', selected ? () => state.onAction({ type: 'refresh' }) : browse));
      if (!selected || rows.length === 0) children.push(command(`${id}:browse`, 'Browse cached sessions', browse, !available || sourcePage?.busy === true));
      if (source.hasMore) children.push(command(`${id}:more`, 'Load more sessions', () => state.onAction({ type: 'load-more', selected: { sourceId: source.sourceId, generation: source.generation } })));
    }
    return { id, label: source.label, expanded, children, toggle: expand, activate: () => expand(!expanded), className: 'studio-tree-source', groupLabel: `${source.label} sessions`,
      content: <div className="studio-tree-row studio-row"><button type="button" className="studio-tree-disclosure" data-tree-primary tabIndex={-1} aria-expanded={expanded}
        title={source.label} onClick={() => expand(!expanded)}>{disclosureIcon(expanded)}<span className="studio-tree-label">{source.label}</span>
        </button><StudioRowEnd metadata={<span className="studio-tree-count" title={source.status === 'unscanned' ? 'Count unknown' : `${source.count} sessions`}>{source.status === 'unscanned' ? '?' : source.count}</span>}>{renderSourceActions(source)}</StudioRowEnd></div>,
      note: <><div className="studio-tree-state">{source.status === 'unscanned' ? 'Count unknown · not scanned' : source.status === 'error' ? 'Could not load' : loading ? 'Loading sessions…' : `${source.count} sessions · Cached`}</div>
        {!state.enabled ? <p className="studio-tree-state">Sessions are disabled. This authorized source has not been read.</p> : !loading && source.status !== 'error' && rows.length === 0 ? <p className="studio-tree-state">{source.status === 'unscanned' ? 'No session snapshot yet. Refresh to check this authorized source.' : selected ? 'No sessions in this page.' : 'No rows in the current page.'}</p> : null}
        </> };
  };
  const nodes: RenderedTreeNode[] = providers.filter(provider => hasDefaultSessionDiscovery(provider.id) || state.sources.some(source => source.provider === provider.id)
    || (state.sourceGrant !== undefined && (state.sourceGrant.providerId ?? 'generic') === provider.id)).map(provider => {
    const id = `provider:${provider.id}`;
    const expanded = expandedChoices[id] ?? true;
    const sources = state.sources.filter(source => source.provider === provider.id);
    const candidate = state.sourceGrant && (state.sourceGrant.providerId ?? 'generic') === provider.id ? state.sourceGrant : undefined;
    const children = sources.map(sourceNode);
    if (candidate) children.push({ id: `${id}:consent`, label: 'Review consent', activate: () => document.getElementById('studio-source-grant-title')?.scrollIntoView({ block: 'nearest' }),
      content: <div className="studio-tree-candidate"><span className="studio-tree-label">{candidate.displayName}</span><span className="studio-tree-state">Awaiting authorization</span><a className="studio-tree-command" data-tree-primary tabIndex={-1} href="#studio-source-grant-title">Review consent</a></div> });
    else if (hasDefaultSessionDiscovery(provider.id) && !sources.length && catalogState !== 'loading') children.push({ ...command(`${id}:connect`, 'Connect…', () => onConnect(provider.id), state.busy, `Connect ${provider.label}`),
      note: <span className="studio-tree-state">Availability not checked</span> });
    if (sources.length && hasDefaultSessionDiscovery(provider.id)) children.push(command(`${id}:connect-another`, 'Connect another source…', () => onConnect(provider.id), state.busy, `Connect another ${provider.label} source`));
    return { id, label: provider.label, expanded, children, groupLabel: `${provider.label} sources`, className: 'studio-tree-provider', activate: () => toggle(id, !expanded), toggle: next => toggle(id, next),
      content: <button type="button" className="studio-tree-provider-heading" data-tree-primary tabIndex={-1} aria-expanded={expanded} onClick={() => toggle(id, !expanded)}>{disclosureIcon(expanded)}<span className="studio-tree-label">{provider.label}</span><span className="studio-tree-count">{sources.length ? `${sources.length} source${sources.length === 1 ? '' : 's'}` : catalogState === 'known' ? 'Not authorized' : 'Availability unknown'}</span></button> };
  });
  const findCurrent = (items: readonly RenderedTreeNode[]): string | undefined => {
    for (const item of items) { if (item.current) return item.id; const nested = item.children && findCurrent(item.children); if (nested) return nested; }
    return undefined;
  };
  const selectCurrent = findCurrent(nodes);
  const keyboard = useSessionTreeKeyboard(nodes, state.treeRestoring === true || restoring, restoring ? selectCurrent : undefined);
  React.useLayoutEffect(() => {
    if (state.busy && !wasBusy.current) continuationAnchor.current = captureSessionTree(keyboard.rootRef.current, expandedChoices);
    else if (!state.busy && wasBusy.current) {
      restoreSessionTreeAnchor(keyboard.rootRef.current, continuationAnchor.current?.anchor);
      continuationAnchor.current = undefined;
    }
    wasBusy.current = state.busy;
  }, [state.busy, keyboard.rootRef, expandedChoices]);
  React.useLayoutEffect(() => {
    if (!restoring) return;
    const root = keyboard.rootRef.current;
    const viewport = sessionTreeViewport(root);
    if (state.treeVisible === false || !root || root.closest('[hidden], [inert]')
      || root.getBoundingClientRect().width <= 0 || !viewport || viewport.clientHeight <= 0) return;
    restorationKey.current = treeRestoration.key;
    setChoices(treeRestoration.tree.branches);
    restoreSessionTreeAnchor(root, treeRestoration.tree.anchor);
  }, [keyboard.rootRef, restoring, treeRestoration, state.treeVisible]);
  React.useEffect(() => {
    const viewport = sessionTreeViewport(keyboard.rootRef.current);
    if (!viewport) return;
    const interact = () => { continuationAnchor.current = undefined; state.onTreeInteraction?.(); };
    // Input events distinguish a deliberate move from browser scroll clamping
    // while the authorized page is absent.
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) viewport.addEventListener(event, interact, { passive: true });
    return () => { for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) viewport.removeEventListener(event, interact); };
  }, [keyboard.rootRef, state.onTreeInteraction]);
  const renderNode = (node: RenderedTreeNode): React.ReactNode => {
    const props = keyboard.getItemProps(node.id);
    const unavailableId = node.unavailable ? `studio-session-unavailable-${encodeURIComponent(node.id)}` : undefined;
    // An unavailable open must not disable the item's disclosure or row actions.
    return <div key={node.id} role="treeitem" tabIndex={props.tabIndex} {...props} aria-current={node.current || undefined} aria-describedby={unavailableId} aria-label={node.label} className={node.className}>
      <div className="studio-tree-content">{node.content}{node.unavailable ? <span id={unavailableId} role="status" className="studio-tree-state">Updating session… Opening is unavailable.</span> : null}</div>
      {/* biome-ignore lint/a11y/useSemanticElements: ARIA tree requires a group container for nested treeitems. */}
      {node.children ? <div role="group" aria-label={node.groupLabel} hidden={!node.expanded} className="studio-tree-branch">{node.note}{node.children.map(renderNode)}</div> : node.note}
    </div>;
  };
  return <section className="studio-session-tree" aria-label="Agent sessions" aria-busy={state.busy || catalogState === 'loading'}>
    {pending ? <p className="studio-tree-state" role="status">Restoring Sessions position…</p> : null}
    <div hidden={pending} role="tree" aria-label="Agent sessions" aria-description="Arrow keys move focus. Enter opens a session. Space toggles a branch. Shift+F10 opens actions; F2 enters row controls. Escape returns to the row before closing the pane."
      ref={keyboard.rootRef} onKeyDown={keyboard.onKeyDown} onFocusCapture={keyboard.onFocusCapture} onBlurCapture={keyboard.onBlurCapture} onContextMenu={keyboard.onContextMenu} onClickCapture={keyboard.onClickCapture}>{nodes.map(renderNode)}</div>
    <nav hidden={pending} className="studio-tree-paging" aria-label="Session pages"><span className="studio-tree-state">{catalogState === 'loading' ? 'Loading sessions…' : catalogState === 'unavailable' ? 'Source availability unknown' : state.scope.sourceId ? state.sources.find(source => source.sourceId === state.scope.sourceId)?.label ?? 'Selected source unavailable' : 'All authorized sources'}{state.busy && catalogState === 'known' ? ' · Loading page…' : ''}</span>
      <button type="button" className="studio-tree-command" disabled={!state.enabled || !state.hasPrevious || state.busy} onClick={state.onPrevious}>Previous page</button>
      <button type="button" className="studio-tree-command" disabled={!state.enabled || !state.hasNext || state.busy} onClick={state.onNext}>Next page</button>
    </nav>
  </section>;
}
