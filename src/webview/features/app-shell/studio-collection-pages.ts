import type { StudioSessionsReply } from '@shared/contracts/studio-sessions';
import type { StudioCollectionsState } from './StudioSessionsDrawer';
import { mergeResourceRows } from './studio-resource-return';

/** Header-list and selected-entry pages have separate cursor scopes. */
export function beginCollectionPage(current: StudioCollectionsState, collectionId?: string, cursor?: string): StudioCollectionsState {
  const previous = collectionId === undefined ? current.catalogCursors ?? (current.selectedCollectionId === undefined ? current.cursors : [undefined])
    : current.selectedCollectionId === collectionId ? current.cursors : [undefined];
  const cursors = cursor === undefined ? [undefined] : previous.includes(cursor)
    ? previous.slice(0, previous.indexOf(cursor) + 1) : [...previous, cursor];
  return { ...current, busy: true, status: undefined, cursors, selectedCollectionId: collectionId,
    ...(collectionId === undefined ? { selectedCollection: undefined, entries: [], catalogCursors: cursors }
      : current.selectedCollectionId === collectionId ? {} : { selectedCollection: undefined, entries: [] }) };
}

export function acceptCollectionPage(current: StudioCollectionsState,
  reply: Extract<StudioSessionsReply, { type: 'collections' }>, collectionId?: string, cursor?: string): StudioCollectionsState {
  if (collectionId === undefined) return { ...current, collections: reply.collections.slice(0, 200),
    entries: [], selectedCollectionId: undefined, selectedCollection: undefined, metadataRevision: reply.metadataRevision,
    nextCursor: reply.nextCursor, catalogNextCursor: reply.nextCursor, catalogCursors: current.cursors, busy: false, status: undefined };
  return { ...current, selectedCollectionId: collectionId,
    selectedCollection: reply.collections.find(header => header.collectionId === collectionId),
    entries: cursor === undefined ? reply.entries : mergeResourceRows(current.entries, reply.entries, row => row.entryId),
    metadataRevision: reply.metadataRevision, nextCursor: reply.nextCursor, busy: false, status: undefined };
}
