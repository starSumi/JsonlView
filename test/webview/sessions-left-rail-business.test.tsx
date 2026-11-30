import { renderToStaticMarkup } from 'react-dom/server';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  CollectionsSection,
  createStudioCollectionReferenceCandidates,
  createStudioCollectionReferenceChoice,
  createStudioFileIntoAction,
  RecentPreviewsSection,
  StudioSessionsDrawer,
  StudioCollectionDestinationChooser,
  type StudioCollectionsState,
  type StudioSessionsDrawerProps,
} from '../../src/webview/features/app-shell/StudioSessionsDrawer';
import type { StudioCollectionEntryRow, StudioSessionRow, StudioSessionSource } from '../../src/shared/contracts/studio-sessions';
import { StudioCollectionsPage } from '../../src/webview/features/app-shell/StudioResourcePages';

const source: StudioSessionSource = {
  sourceId: 'source-codex-1', provider: 'codex', label: 'Local Codex',
  reference: { providerId: 'codex', sourceId: 'source-codex-1', nativeId: '@source', referenceKind: 'source' },
  generation: 'source-generation-1', count: 1, status: 'cached', hasMore: false,
};
const session: StudioSessionRow = {
  sourceId: source.sourceId, providerId: 'codex', generation: source.generation, nativeId: 'session-1',
  label: 'Build session', kind: 'session', hasChildren: false,
};
const collectionState: StudioCollectionsState = {
  collections: [{ collectionId: 'collection-1', displayName: 'Project notes', entryCount: 2 }],
  selectedCollectionId: 'collection-1', metadataRevision: 'metadata-revision-7', cursors: [undefined], busy: false,
  entries: [
    { entryId: 'entry-available', collectionId: 'collection-1', referenceKind: 'session', available: true,
      providerId: 'codex', sourceId: source.sourceId, nativeId: session.nativeId, label: session.label, generation: 'old-session-generation' },
    { entryId: 'entry-unavailable', collectionId: 'collection-1', referenceKind: 'file', available: false },
  ],
};
function findButton(node: ReactNode, label: string): ReactElement<{ onClick?: () => void }> | undefined {
  if (Array.isArray(node)) return node.map(child => findButton(child, label)).find(Boolean);
  if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) return undefined;
  if (node.type === 'button' && node.props.children === label) return node;
  return findButton(node.props.children, label);
}

function renderCollectionsPage(state: StudioCollectionsState): string {
  const sessions: StudioSessionsDrawerProps = {
    scope: { provider: 'all', sort: 'activity' }, enabled: true, sources: [source], rows: [session],
    busy: false, hasNext: false, hasPrevious: false, nested: false, collections: state,
    onScope: vi.fn(), onAction: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onChildren: vi.fn(), onRoot: vi.fn(),
  };
  return renderToStaticMarkup(<section><h1>Collections</h1><StudioCollectionsPage sessions={sessions} /></section>);
}

describe('SPA Sessions left-rail business interactions', () => {
  it.each(['user', 'workspace'] as const)('discloses Host-owned %s settings in the existing source confirmation', settingsScope => {
    const props: StudioSessionsDrawerProps = {
      scope: { provider: 'all', sort: 'activity' }, enabled: false, sources: [], rows: [],
      busy: false, hasNext: false, hasPrevious: false, nested: false,
      onScope: vi.fn(), onAction: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onChildren: vi.fn(), onRoot: vi.fn(),
      sourceGrant: { grantId: '00000000-0000-4000-8000-000000000001', displayName: 'Synthetic Claude',
        sourceKind: 'agent', providerId: 'claude', settingsScope },
      sourceGrantOperationId: '00000000-0000-4000-8000-000000000002', onSourceGrantDismiss: vi.fn(),
    };
    const html = renderToStaticMarkup(<StudioSessionsDrawer {...props} />);
    expect(html).toContain('Confirm source authorization');
    expect(html).toContain(settingsScope === 'workspace' ? 'Current workspace settings' : 'User settings');
    expect(html.includes('version control')).toBe(settingsScope === 'workspace');
    expect(html).toContain('Authorize source');
    expect(html.match(/role="alertdialog"/gu)).toHaveLength(1);
  });

  it('uses the workspace Collections title once while keeping the standalone catalog heading', () => {
    const state = { ...collectionState, selectedCollectionId: undefined };
    const page = renderCollectionsPage(state);
    expect(page).toContain('<h1>Collections</h1>');
    expect(page).not.toContain('<h3>Collections</h3>');
    expect(page).toContain('New collection');
    expect(renderToStaticMarkup(<CollectionsSection state={state} />)).toContain('<h3>Collections</h3>');
  });

  it('keeps the selected collection name below the workspace title', () => {
    const page = renderCollectionsPage(collectionState);
    expect(page).toContain('<h1>Collections</h1>');
    expect(page).toContain('<h3>Project notes</h3>');
    expect(page).toContain('Back to collections');
  });

  it.each([
    { name: 'single page', cursors: [undefined], nextCursor: undefined, busy: false, previous: false, next: false },
    { name: 'first page with a successor', cursors: [undefined], nextCursor: 'page-2', busy: false, previous: false, next: true },
    { name: 'last page with a predecessor', cursors: [undefined, 'page-2'], nextCursor: undefined, busy: false, previous: true, next: false },
    { name: 'middle page', cursors: [undefined, 'page-2'], nextCursor: 'page-3', busy: false, previous: true, next: true },
    { name: 'busy middle page', cursors: [undefined, 'page-2'], nextCursor: 'page-3', busy: true, previous: true, next: true },
  ])('shows only available collection pagination for $name', ({ cursors, nextCursor, busy, previous, next }) => {
    const page = renderCollectionsPage({ ...collectionState, cursors, nextCursor, busy });
    expect(page.includes('>Previous page</button>')).toBe(previous);
    expect(page.includes('>Next page</button>')).toBe(next);
    if (busy) {
      expect(page).toMatch(/<button[^>]*disabled=""[^>]*>Previous page<\/button>/);
      expect(page).toMatch(/<button[^>]*disabled=""[^>]*>Next page<\/button>/);
    }
  });

  it('renders Collections management and direct-open rows in the SPA left rail', () => {
    const markup = renderToStaticMarkup(<CollectionsSection state={collectionState} sources={[source]} rows={[session]}
      onPickReference={vi.fn()} onMutation={vi.fn()} onOpen={vi.fn()} />);

    expect(markup).toContain('aria-label="Collections"');
    expect(markup).toContain('Add reference…');
    expect(markup).toContain('Rename');
    expect(markup).toContain('Delete');
    expect(markup).toContain('Rebind');
    expect(markup).toContain('Save alias');
    expect(markup).toContain('Archive');
    expect(markup).toContain('Remove');
    expect(markup).toContain('Source unavailable');
    expect(markup).toContain('file · Unavailable');
    expect(markup).not.toContain('native-secret');
    expect(markup).not.toContain('file:///');
  });

  it('offers only already-authorized source/session candidates and carries generation plus metadata CAS', () => {
    const candidates = createStudioCollectionReferenceCandidates([source], [session]);
    expect(candidates.map(candidate => candidate.identity.referenceKind)).toEqual(['source', 'session']);
    expect(candidates.map(candidate => candidate.identity.sourceId)).toEqual([source.sourceId, session.sourceId]);

    const choice = createStudioCollectionReferenceChoice({ purpose: 'rebind', collectionId: 'collection-1',
      entry: collectionState.entries[0] as Extract<StudioCollectionEntryRow, { available: true }> }, candidates[1]!, 'metadata-revision-7', 'operation-1');
    expect(choice).toEqual({ purpose: 'rebind', collectionId: 'collection-1', entryId: 'entry-available',
      identity: { providerId: 'codex', sourceId: source.sourceId, nativeId: session.nativeId, referenceKind: 'session' },
      expectedGeneration: session.generation, expectedOriginalGeneration: 'old-session-generation',
      metadataRevision: 'metadata-revision-7', operationId: 'operation-1' });
    expect(createStudioCollectionReferenceCandidates([], [session])).toEqual([]);
  });

  it('includes the exact selected collection and current metadata revision for File Into Collection', () => {
    const action = createStudioFileIntoAction({ type: 'session-action', selected: {
      sourceId: session.sourceId, generation: session.generation, nativeId: session.nativeId,
    } }, 'collection-1', 'metadata-revision-7', 'operation-2');
    expect(action).toEqual({ type: 'session-action', action: 'file-into', selected: {
      sourceId: session.sourceId, generation: session.generation, nativeId: session.nativeId,
    }, collectionId: 'collection-1', metadataRevision: 'metadata-revision-7', operationId: 'operation-2' });
  });

  it('pages bounded destination choices and files the selected later-page collection with its own revision', () => {
    const onList = vi.fn(); const onPrevious = vi.fn(); const onAction = vi.fn();
    const firstPage = StudioCollectionDestinationChooser({ state: { collections: [{ collectionId: 'collection-1', displayName: 'First page', entryCount: 0 }],
      metadataRevision: '7', cursors: [undefined], nextCursor: 'destination-page-2', busy: false }, onList, onPrevious,
      onChoose: vi.fn(), onCancel: vi.fn() });
    findButton(firstPage, 'Next collections')?.props.onClick?.();
    expect(onList).toHaveBeenCalledWith('destination-page-2');

    const laterPage = StudioCollectionDestinationChooser({ state: { collections: [{ collectionId: 'collection-201', displayName: 'Later destination', entryCount: 0 }],
      metadataRevision: '9', cursors: [undefined, 'destination-page-2'], busy: false }, onList, onPrevious,
      onChoose: (collectionId, metadataRevision) => onAction(createStudioFileIntoAction({ type: 'session-action', selected: session }, collectionId, metadataRevision, 'operation-3')),
      onCancel: vi.fn() });
    expect(renderToStaticMarkup(laterPage)).not.toContain('First page');
    findButton(laterPage, 'Later destination')?.props.onClick?.();
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'session-action', action: 'file-into', collectionId: 'collection-201', metadataRevision: '9' }));
    findButton(laterPage, 'Previous collections')?.props.onClick?.();
    expect(onPrevious).toHaveBeenCalledOnce();
  });

  it('keeps the primary session button as direct JsonlView open and exposes collection/previews tabs', () => {
    const props: StudioSessionsDrawerProps = {
      scope: { provider: 'all', sourceId: source.sourceId, sort: 'activity' }, enabled: true,
      sources: [source], rows: [session], busy: false, hasNext: false, hasPrevious: false,
      nested: false, collections: collectionState, previews: [], onScope: vi.fn(), onAction: vi.fn(),
      onNext: vi.fn(), onPrevious: vi.fn(), onChildren: vi.fn(), onRoot: vi.fn(),
      onCollectionList: vi.fn(), onCollectionPickReference: vi.fn(), onCollectionMutation: vi.fn(),
      onCollectionOpen: vi.fn(), onPreviewList: vi.fn(), onPreviewOpen: vi.fn(), onPreviewSaveAs: vi.fn(),
    };
    const markup = renderToStaticMarkup(<StudioSessionsDrawer {...props} />);
    expect(markup).toContain('title="Open session in JsonlView"');
    expect(markup).toContain(session.label);
    expect(markup).toMatch(/<div[^>]*aria-expanded="true"[^>]*aria-label="Local Codex"/);
    expect(markup).toContain('Agent sessions');
    expect(markup).toContain('Collections');
    expect(markup).toContain('Recent previews');
    expect(markup).not.toContain('TreeItem');
    expect(markup).not.toContain('QuickPick');

    const staleSession = { ...session, generation: 'stale-generation', label: 'Stale session label' };
    const staleMarkup = renderToStaticMarkup(<StudioSessionsDrawer {...props} rows={[staleSession]} />);
    expect(staleMarkup).toMatch(/<div[^>]*aria-expanded="true"[^>]*aria-label="Local Codex"/);
    expect(staleMarkup).not.toContain(staleSession.label);
    expect(staleMarkup).not.toContain('title="Open session in JsonlView"');
  });

  it('renders Recent Previews actions without local URI data', () => {
    const markup = renderToStaticMarkup(<RecentPreviewsSection busy={false} previews={[
      { previewId: 'preview-1', createdAt: 1_793_550_000_000, recordCount: 12, sizeBytes: 4096,
        status: 'temporary', savedCopy: false },
    ]} onRefresh={vi.fn()} onOpen={vi.fn()} onSaveAs={vi.fn()} />);
    expect(markup).toContain('Recent previews');
    expect(markup).toContain('12 records');
    expect(markup).toContain('Open in JsonlView');
    expect(markup).toContain('Save As…');
    expect(markup).not.toContain('file:///');
    expect(markup).not.toContain('localUri');
  });

  it('offers saved-copy follow-up actions in the SPA while keeping source locations opaque', () => {
    const markup = renderToStaticMarkup(<RecentPreviewsSection busy={false} previews={[
      { previewId: 'saved-preview-1', createdAt: 1_793_550_000_000, recordCount: 12, sizeBytes: 4096,
        status: 'saved', savedCopy: true },
    ]} onOpen={vi.fn()} onSaveAs={vi.fn()} onAddAsSource={vi.fn()} onFileInto={vi.fn()} />);
    expect(markup).toContain('Saved preview');
    expect(markup).toContain('Add as source');
    expect(markup).toContain('File into collection…');
    expect(markup).not.toContain('file:///');
    expect(markup).not.toContain('localUri');
  });
});
