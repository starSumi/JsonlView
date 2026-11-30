import type React from 'react';
import { CollectionsSection, RecentPreviewsSection, type StudioSessionsDrawerProps } from './StudioSessionsDrawer';

/** Reuses the existing product projections and commands without another data owner. */
export function StudioCollectionsPage({ sessions }: { readonly sessions: StudioSessionsDrawerProps }): React.JSX.Element {
  if (!sessions.collections) return <p className="studio-drawer-note">Collections are unavailable in this view.</p>;
  return <CollectionsSection state={sessions.collections} showCatalogHeading={false} sources={sessions.sources} rows={sessions.rows} currentEntryId={sessions.currentCollectionEntryId}
    onList={sessions.onCollectionList} onRetry={sessions.onCollectionRetry} onPrevious={sessions.onCollectionPrevious}
    onPickReference={sessions.onCollectionPickReference} onMutation={sessions.onCollectionMutation} onOpen={sessions.onCollectionOpen} />;
}

export function StudioPreviewsPage({ sessions }: { readonly sessions: StudioSessionsDrawerProps }): React.JSX.Element {
  return <RecentPreviewsSection previews={sessions.previews ?? []} busy={sessions.previewsBusy ?? false} currentPreviewId={sessions.currentPreviewId}
    status={sessions.previewsStatus} {...(sessions.collectionDestinations ? { destinations: sessions.collectionDestinations } : {})}
    onRefresh={sessions.onPreviewList} onOpen={sessions.onPreviewOpen} onSaveAs={sessions.onPreviewSaveAs}
    onAddAsSource={sessions.onPreviewAddAsSource} onFileInto={sessions.onPreviewFileInto}
    onLoadCollections={sessions.onCollectionDestinationsList} onPreviousCollections={sessions.onCollectionDestinationsPrevious} />;
}

export function StudioSessionsOverview({ sessions, onShowSessions }: {
  readonly sessions?: StudioSessionsDrawerProps | undefined;
  readonly onShowSessions: () => void;
}): React.JSX.Element {
  return <section className="studio-sessions-overview">
    <h2>Agent Sessions</h2>
    <p>Browse authorized local sources in the Sessions pane. Open a session to read its physical records in JsonlView.</p>
    <button type="button" className="studio-drawer-button" onClick={onShowSessions}>Show Sessions pane</button>
    <p className="studio-drawer-note">{sessions?.catalogState === 'known'
      ? `${sessions.sources.length} sources · ${sessions.rows.length} sessions on the current page`
      : 'Source availability is confirmed by the Host.'}</p>
    <p className="studio-drawer-note">Collections organize references. Previews remain temporary until Save As creates a verified copy. MCP access is confirmed separately.</p>
  </section>;
}
