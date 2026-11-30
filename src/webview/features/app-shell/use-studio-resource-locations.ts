import React from 'react';
import type { StudioCollectionEntryRow } from '@shared/contracts/studio-sessions';
import { isStudioResourceOrigin, type StudioResourceOrigin, type StudioResourceOpenPresentation } from '@shared/contracts/studio-resource-origin';
import type { StudioCollectionsState } from './StudioSessionsDrawer';
import type { StudioWorkspaceRoute } from './studio-workspace-state';
import { captureResourceAnchor, forgetResourceLocation, isStudioCollectionLocation, resourceViewport, restoreResourceAnchor, restoreResourceLocations, type StudioResourceLocation, type StudioResourceLocations } from './studio-resource-return';

export interface StudioResourceLocationStore {
  readonly initial?: unknown;
  persist(locations: StudioResourceLocations): void;
}

/** Own-view state and transported origin are separate inputs to the same bounded fresh-read path. */
export function useStudioResourceLocations(route: StudioWorkspaceRoute | undefined, collections: StudioCollectionsState,
  store: StudioResourceLocationStore | undefined, onInteraction: (route: StudioResourceOrigin['route']) => void) {
  const locations = React.useRef(restoreResourceLocations(store?.initial));
  const pending = React.useRef<StudioResourceLocations>({ ...locations.current });
  const [anchor, setAnchor] = React.useState<StudioResourceLocation>();
  const [selected, setSelected] = React.useState<StudioResourceLocations>({});
  const latest = React.useRef({ collections, store, onInteraction });
  latest.current = { collections, store, onInteraction };
  const remember = React.useCallback((origin: StudioResourceLocation): void => {
    locations.current = { ...locations.current, [origin.route]: origin };
    latest.current.store?.persist(locations.current);
  }, []);
  const adopt = React.useCallback((origin: StudioResourceLocation): void => {
    remember(origin);
    pending.current = { ...pending.current, [origin.route]: origin };
  }, [remember]);
  const take = (target: StudioResourceOrigin['route']): StudioResourceLocation | undefined => {
    const origin = pending.current[target];
    delete pending.current[target];
    return origin;
  };
  const supersede = React.useCallback((target: StudioResourceOrigin['route']): void => {
    delete pending.current[target];
    setAnchor(current => current?.route === target ? undefined : current);
  }, []);
  const clearSelection = React.useCallback((target: StudioResourceOrigin['route']): void => {
    setSelected(current => { const next = { ...current }; delete next[target]; return next; });
  }, []);
  const forget = React.useCallback((target: StudioResourceOrigin['route']): void => {
    locations.current = forgetResourceLocation(locations.current, target);
    latest.current.store?.persist(locations.current);
  }, []);
  const ready = (origin: StudioResourceLocation): void => {
    setSelected(current => ({ ...current, [origin.route]: origin }));
    setAnchor(origin);
  };
  const invalidate = React.useCallback((): void => {
    pending.current = { ...locations.current };
    setSelected({});
    setAnchor(undefined);
  }, []);
  React.useLayoutEffect(() => {
    if (anchor === undefined || anchor.route !== route) return;
    const restore = (): void => { if (restoreResourceAnchor(anchor)) setAnchor(undefined); };
    restore();
    const viewport = resourceViewport(anchor.route);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(restore);
    if (viewport) observer?.observe(viewport);
    document.addEventListener('visibilitychange', restore);
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', restore); };
  }, [anchor, route]);
  const collectionPresentation = (entry: StudioCollectionEntryRow, leftPaneWidth: number): StudioResourceOpenPresentation | undefined => {
    const state = latest.current.collections;
    const viewportAnchor = captureResourceAnchor('collections');
    const origin: StudioResourceOrigin = { route: 'collections', collectionId: entry.collectionId, entryId: entry.entryId,
      metadataRevision: state.metadataRevision, cursors: state.cursors.map(cursor => cursor ?? null),
      ...(viewportAnchor ? { anchor: viewportAnchor } : {}) };
    if (!isStudioResourceOrigin(origin)) return undefined;
    remember(origin); ready(origin);
    return { leftPaneWidth, origin };
  };
  const previewPresentation = (previewId: string, leftPaneWidth: number): StudioResourceOpenPresentation | undefined => {
    const viewportAnchor = captureResourceAnchor('previews');
    const origin: StudioResourceOrigin = { route: 'previews', previewId, ...(viewportAnchor ? { anchor: viewportAnchor } : {}) };
    if (!isStudioResourceOrigin(origin)) return undefined;
    remember(origin); ready(origin);
    return { leftPaneWidth, origin };
  };
  React.useEffect(() => {
    if (route !== 'collections' || collections.busy || collections.status || pending.current.collections !== undefined
      || collections.selectedCollection?.collectionId !== collections.selectedCollectionId || !collections.selectedCollectionId) return;
    const current = locations.current.collections;
    const viewportAnchor = captureResourceAnchor('collections');
    const next = { route: 'collections' as const, collectionId: collections.selectedCollectionId,
      metadataRevision: collections.metadataRevision, cursors: collections.cursors.map(cursor => cursor ?? null),
      ...(current?.collectionId === collections.selectedCollectionId && current.entryId ? { entryId: current.entryId } : {}),
      ...(viewportAnchor ? { anchor: viewportAnchor } : {}) };
    if (isStudioCollectionLocation(next)) remember(next);
  }, [route, collections.busy, collections.status, collections.selectedCollectionId, collections.selectedCollection, collections.metadataRevision, collections.cursors, remember]);
  React.useEffect(() => {
    if (route !== 'collections' && route !== 'previews') return;
    const viewport = resourceViewport(route);
    if (!viewport) return;
    const interact = (event: Event): void => {
      if (event.type === 'keydown' && event instanceof KeyboardEvent
        && !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
      supersede(route); latest.current.onInteraction(route);
    };
    const capture = (): void => {
      if (pending.current[route] !== undefined) return;
      const current = locations.current[route];
      const viewportAnchor = captureResourceAnchor(route);
      if (route === 'collections' && (latest.current.collections.busy || latest.current.collections.status)) return;
      if (current?.route === 'collections' && current.collectionId !== latest.current.collections.selectedCollectionId) return;
      if (current && viewportAnchor) remember({ ...current, anchor: viewportAnchor });
    };
    for (const type of ['pointerdown', 'wheel', 'keydown']) viewport.addEventListener(type, interact, { capture: true });
    viewport.addEventListener('scroll', capture, { passive: true });
    return () => {
      for (const type of ['pointerdown', 'wheel', 'keydown']) viewport.removeEventListener(type, interact, true);
      viewport.removeEventListener('scroll', capture);
    };
  }, [route, remember, supersede]);
  return { selected, adopt, take, supersede, ready, invalidate, clearSelection, forget, collectionPresentation, previewPresentation };
}
