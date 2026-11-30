import type { StudioSessionsReply } from '@shared/contracts/studio-sessions';
import { isStudioResourceOrigin, type StudioResourceOrigin } from '@shared/contracts/studio-resource-origin';

/** Selection-only browse state stays local; native Open still requires an entry ID. */
export type StudioCollectionLocation = Omit<Extract<StudioResourceOrigin, { route: 'collections' }>, 'entryId'> & { readonly entryId?: string };
export type StudioResourceLocation = StudioCollectionLocation | Extract<StudioResourceOrigin, { route: 'previews' }>;
export type StudioResourceLocations = Partial<{
  collections: StudioCollectionLocation;
  previews: Extract<StudioResourceOrigin, { route: 'previews' }>;
}>;

export function isStudioCollectionLocation(value: unknown): value is StudioCollectionLocation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const text = (item: unknown, limit: number): item is string => typeof item === 'string' && item.length > 0 && item.length <= limit;
  if (Object.keys(input).some(key => !['route', 'collectionId', 'entryId', 'metadataRevision', 'cursors', 'anchor'].includes(key))) return false;
  if (Object.hasOwn(input, 'anchor')) {
    const anchor = input.anchor;
    if (anchor === null || typeof anchor !== 'object' || Array.isArray(anchor)) return false;
    const fields = anchor as Record<string, unknown>;
    if (Object.keys(fields).length !== 2 || !text(fields.id, 256) || typeof fields.offset !== 'number'
      || !Number.isFinite(fields.offset) || Math.abs(fields.offset) > 16_384) return false;
  }
  return input.route === 'collections' && text(input.collectionId, 256) && text(input.metadataRevision, 64)
    && (!Object.hasOwn(input, 'entryId') || text(input.entryId, 256))
    && Array.isArray(input.cursors) && input.cursors.length >= 1 && input.cursors.length <= 8
    && input.cursors[0] === null && input.cursors.slice(1).every(cursor => text(cursor, 2_048));
}

export function forgetResourceLocation(locations: StudioResourceLocations, route: keyof StudioResourceLocations): StudioResourceLocations {
  const next = { ...locations };
  delete next[route];
  return next;
}

/** View-local locators are revalidated after reload; they never restore authorized rows. */
export function restoreResourceLocations(value: unknown): StudioResourceLocations {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== 'collections' && key !== 'previews')) return {};
  const collections = input.collections;
  const previews = input.previews;
  return {
    ...(isStudioCollectionLocation(collections) ? { collections } : {}),
    ...(isStudioResourceOrigin(previews) && previews.route === 'previews' ? { previews } : {}),
  };
}

export interface CollectionReturnReplay {
  readonly id: string;
  readonly origin: StudioCollectionLocation;
  readonly page: number;
  readonly selectedAvailable: boolean;
}
export type CollectionReturnResult =
  | { readonly state: 'next'; readonly replay: CollectionReturnReplay; readonly cursor: string }
  | { readonly state: 'restored'; readonly origin: CollectionReturnReplay['origin'] }
  | { readonly state: 'unavailable'; readonly notice: string };

export function advanceCollectionReturn(replay: CollectionReturnReplay,
  reply: Extract<StudioSessionsReply, { type: 'collections' }>): CollectionReturnResult {
  const { origin } = replay;
  if (reply.metadataRevision !== origin.metadataRevision) return { state: 'unavailable',
    notice: 'The saved collection position has changed. Reload this collection to browse its current page.' };
  if (!reply.collections.some(collection => collection.collectionId === origin.collectionId)) return { state: 'unavailable',
    notice: 'The saved collection is unavailable. Choose a current collection to continue.' };
  const selectedAvailable = replay.selectedAvailable || reply.entries.some(entry => entry.collectionId === origin.collectionId
    && entry.entryId === origin.entryId && entry.available);
  const next = origin.cursors[replay.page + 1];
  if (next !== undefined && next !== null) {
    if (reply.nextCursor !== next) return { state: 'unavailable',
      notice: 'The saved collection page has expired. Reload this collection to continue.' };
    return { state: 'next', cursor: next, replay: { ...replay, page: replay.page + 1, selectedAvailable } };
  }
  return origin.entryId === undefined || selectedAvailable ? { state: 'restored', origin } : { state: 'unavailable',
    notice: 'The saved reference is unavailable or access has changed. Choose a current reference to continue.' };
}

export function mergeResourceRows<Row>(current: readonly Row[], incoming: readonly Row[], key: (row: Row) => string): readonly Row[] {
  const rows = new Map(current.map(row => [key(row), row]));
  for (const row of incoming) rows.set(key(row), row);
  return [...rows.values()];
}

export function resourceViewport(route: StudioResourceOrigin['route']): HTMLElement | null {
  return document.getElementById(`studio-workspace-panel-${route}`);
}

export function captureResourceAnchor(route: StudioResourceOrigin['route']): StudioResourceOrigin['anchor'] {
  const viewport = resourceViewport(route);
  if (!viewport || viewport.hidden || viewport.closest('[hidden],[inert]') || viewport.clientHeight <= 0) return undefined;
  const bounds = viewport.getBoundingClientRect();
  const row = [...viewport.querySelectorAll<HTMLElement>('[data-studio-resource-item]')]
    .find(item => { const box = item.getBoundingClientRect(); return box.height > 0 && box.bottom > bounds.top && box.top < bounds.bottom; });
  if (!row) return undefined;
  const offset = row.getBoundingClientRect().top - bounds.top;
  const id = row.dataset.studioResourceItem;
  return id && id.length <= 256 && Math.abs(offset) <= 16_384 ? { id, offset } : undefined;
}

export function restoreResourceAnchor(origin: Pick<StudioResourceLocation, 'route' | 'anchor'>): boolean {
  if (document.visibilityState !== 'visible') return false;
  const viewport = resourceViewport(origin.route);
  if (!viewport || viewport.hidden || viewport.closest('[hidden],[inert]') || viewport.clientHeight <= 0
    || viewport.getBoundingClientRect().width <= 0) return false;
  if (!origin.anchor) return true;
  const row = [...viewport.querySelectorAll<HTMLElement>('[data-studio-resource-item]')]
    .find(item => item.dataset.studioResourceItem === origin.anchor?.id);
  if (!row || row.getBoundingClientRect().height <= 0) return false;
  viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - origin.anchor.offset;
  return true;
}
