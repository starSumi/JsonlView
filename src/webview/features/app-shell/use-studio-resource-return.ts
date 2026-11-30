import React from 'react';
import type { StudioSessionsReply } from '@shared/contracts/studio-sessions';
import type { StudioResourceOrigin } from '@shared/contracts/studio-resource-origin';
import type { StudioCollectionsState } from './StudioSessionsDrawer';
import type { StudioWorkspaceRoute } from './studio-workspace-state';
import { advanceCollectionReturn, type CollectionReturnReplay, type StudioResourceLocation } from './studio-resource-return';
import { useStudioResourceLocations, type StudioResourceLocationStore } from './use-studio-resource-locations';

type ResourceRoute = StudioResourceOrigin['route'];
type ResourcePage = Extract<StudioSessionsReply, { type: 'collections' | 'previews' }>;
export type StudioResourceReturnResult = 'ordinary' | 'next' | 'restored' | 'unavailable' | 'retired';
interface ResourceReplay { readonly id: string; readonly origin: StudioResourceLocation; readonly collection?: CollectionReturnReplay }

/** Correlates current authorized pages; it never owns resource rows or Host authorization. */
export function useStudioResourceReturn(route: StudioWorkspaceRoute | undefined, collections: StudioCollectionsState,
  store: StudioResourceLocationStore | undefined, ports: {
    readCollection(collectionId: string, cursor: string | undefined, replayId: string): void;
    readPreviews(replayId: string): void;
    unavailable(route: ResourceRoute, notice: string): void;
    cancel(route: ResourceRoute): void;
  }) {
  const replays = React.useRef<Partial<Record<ResourceRoute, ResourceReplay>>>({});
  const latest = React.useRef(ports);
  latest.current = ports;
  const locations = useStudioResourceLocations(route, collections, store, target => {
    if (replays.current[target]) {
      delete replays.current[target];
      latest.current.cancel(target);
      latest.current.unavailable(target, 'Position restoration stopped after your input. Reload this page to continue.');
    }
  });
  const load = (target: ResourceRoute): boolean => {
    const origin = locations.take(target);
    if (!origin) return false;
    const id = crypto.randomUUID();
    locations.clearSelection(target);
    if (origin.route === 'collections') {
      replays.current.collections = { id, origin, collection: { id, origin, page: 0, selectedAvailable: false } };
      latest.current.readCollection(origin.collectionId, undefined, id);
    } else {
      replays.current.previews = { id, origin };
      latest.current.readPreviews(id);
    }
    return true;
  };
  const clearResourceSelection = locations.clearSelection;
  const fail = React.useCallback((target: ResourceRoute, id: string | undefined, notice: string): boolean => {
    if (!id || replays.current[target]?.id !== id) return false;
    delete replays.current[target];
    clearResourceSelection(target);
    latest.current.unavailable(target, notice);
    return true;
  }, [clearResourceSelection]);
  const receive = (page: ResourcePage, id: string | undefined): StudioResourceReturnResult => {
    if (id === undefined) return 'ordinary';
    const target = page.type === 'collections' ? 'collections' : 'previews';
    const replay = replays.current[target];
    if (!replay || replay.id !== id) return 'retired';
    if (page.type === 'collections' && replay.collection) {
      const result = advanceCollectionReturn(replay.collection, page);
      if (result.state === 'unavailable') { fail(target, id, result.notice); return 'unavailable'; }
      if (result.state === 'next') {
        replays.current.collections = { ...replay, collection: result.replay };
        latest.current.readCollection(result.replay.origin.collectionId, result.cursor, id);
        return 'next';
      }
    } else if (page.type === 'previews' && replay.origin.route === 'previews') {
      const previewId = replay.origin.previewId;
      if (!page.previews.some(preview => preview.previewId === previewId)) {
        fail(target, id, 'The previous preview is unavailable or has expired. Choose a current preview to continue.');
        return 'unavailable';
      }
    }
    delete replays.current[target];
    locations.ready(replay.origin);
    return 'restored';
  };
  const pause = (): void => {
    for (const target of ['collections', 'previews'] as const) {
      const replay = replays.current[target];
      if (replay) locations.adopt(replay.origin);
    }
    replays.current = {};
  };
  const retire = (target: ResourceRoute, forget = true): void => {
    delete replays.current[target];
    locations.supersede(target);
    locations.clearSelection(target);
    if (forget) locations.forget(target);
  };
  const invalidate = (): void => { replays.current = {}; locations.invalidate(); };
  const collectionReplayId = replays.current.collections?.id;
  const previewReplayId = replays.current.previews?.id;
  React.useEffect(() => {
    if (!collectionReplayId && !previewReplayId) return;
    const timer = setTimeout(() => {
      for (const target of ['collections', 'previews'] as const) {
        const id = target === 'collections' ? collectionReplayId : previewReplayId;
        if (id && replays.current[target]?.id === id) {
          latest.current.cancel(target);
          fail(target, id, 'Position restoration timed out. Reload this page to browse current resources.');
        }
      }
    }, 5_000);
    return () => clearTimeout(timer);
  }, [collectionReplayId, previewReplayId, fail]);
  return { locations, load, receive, fail, pause, retire, invalidate,
    current: (target: ResourceRoute) => replays.current[target]?.id };
}
