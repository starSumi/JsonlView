import { describe, expect, it } from 'vitest';
import type { StudioSessionsReply } from '../../src/shared/contracts/studio-sessions';
import { advanceCollectionReturn, forgetResourceLocation, mergeResourceRows, restoreResourceLocations, type CollectionReturnReplay } from '../../src/webview/features/app-shell/studio-resource-return';
import { acceptCollectionPage, beginCollectionPage } from '../../src/webview/features/app-shell/studio-collection-pages';
import { restoreStudioImportDraft } from '../../src/webview/features/app-shell/studio-import-draft';
import { isStudioResourceOrigin } from '../../src/shared/contracts/studio-resource-origin';

const origin = { route: 'collections' as const, collectionId: 'collection-a', entryId: 'entry-a', metadataRevision: '41',
  cursors: [null, 'page-2', 'page-3'], anchor: { id: 'entry-a', offset: -16 } };
const replay: CollectionReturnReplay = { id: 'replay', origin, page: 0, selectedAvailable: false };
const reply = (overrides: Partial<Extract<StudioSessionsReply, { type: 'collections' }>> = {}): Extract<StudioSessionsReply, { type: 'collections' }> => ({
  version: 1, revision: 4, type: 'collections', metadataRevision: '41', collections: [{ collectionId: 'collection-a', displayName: 'Current name', entryCount: 12 }],
  entries: [], nextCursor: 'page-2', ...overrides,
});

describe('fresh resource return locators', () => {
  it('restores bounded selection-only browse state locally while native Open still requires an entry', () => {
    const browse = { route: 'collections' as const, collectionId: 'collection-b', metadataRevision: '41', cursors: [null] };
    expect(restoreResourceLocations({ collections: browse })).toEqual({ collections: browse });
    expect(isStudioResourceOrigin(browse)).toBe(false);
    expect(advanceCollectionReturn({ ...replay, origin: browse }, reply({ collections: [
      { collectionId: 'collection-b', displayName: 'Current B', entryCount: 12 },
    ] }))).toEqual({ state: 'restored', origin: browse });
    expect(restoreResourceLocations({ collections: { ...browse, label: 'private' } })).toEqual({});
  });
  it('forgets an explicitly replaced collection location without affecting preview return state', () => {
    const previews = { route: 'previews' as const, previewId: '00000000-0000-4000-8000-000000000001' };
    const stored = forgetResourceLocation({ collections: origin, previews }, 'collections');
    expect(stored).toEqual({ previews });
    expect(restoreResourceLocations(stored).collections).toBeUndefined();
  });
  it('replays only the exact bounded cursor chain before selecting an authorized reference', () => {
    const first = advanceCollectionReturn(replay, reply());
    expect(first.state).toBe('next');
    if (first.state !== 'next') throw new Error('Expected continuation');
    const second = advanceCollectionReturn(first.replay, reply({ nextCursor: 'page-3' }));
    expect(second.state).toBe('next');
    if (second.state !== 'next') throw new Error('Expected continuation');
    expect(advanceCollectionReturn(second.replay, reply({ entries: [
      { collectionId: 'collection-a', entryId: 'entry-a', referenceKind: 'file', available: true, label: 'Current authorized label', providerId: 'generic', sourceId: 'source-a', nativeId: 'native-a' },
    ] }))).toEqual({ state: 'restored', origin });
  });
  it.each([
    ['changed metadata', reply({ metadataRevision: '42' })],
    ['missing header', reply({ collections: [] })],
    ['expired page', reply({ nextCursor: 'other-page' })],
  ])('refuses a saved position when %s', (_name, page) => {
    expect(advanceCollectionReturn(replay, page).state).toBe('unavailable');
  });
  it('does not restore removed, revoked or wrong-collection entries', () => {
    const last = { ...replay, page: 2 };
    expect(advanceCollectionReturn(last, reply({ entries: [
      { collectionId: 'collection-a', entryId: 'entry-a', referenceKind: 'file', available: false },
    ] })).state).toBe('unavailable');
    expect(advanceCollectionReturn(last, reply({ entries: [] })).state).toBe('unavailable');
    expect(advanceCollectionReturn(last, reply({ entries: [
      { collectionId: 'other-collection', entryId: 'entry-a', referenceKind: 'file', available: true, label: 'Wrong entry', providerId: 'generic', sourceId: 'source-a', nativeId: 'native-a' },
    ] })).state).toBe('unavailable');
  });
  it('persists locators only and rejects extra fields, rows and invalid cursor chains', () => {
    const previews = { route: 'previews' as const, previewId: '00000000-0000-4000-8000-000000000001' };
    expect(restoreResourceLocations({ collections: origin, previews })).toEqual({ collections: origin, previews });
    expect(restoreResourceLocations({ collections: { ...origin, rows: ['copied'] } })).toEqual({});
    expect(restoreResourceLocations({ collections: { ...origin, cursors: Array.from({ length: 9 }, (_, index) => index ? 'next' : null) } })).toEqual({});
    expect(restoreResourceLocations({ collections: origin, grants: [] })).toEqual({});
    expect(restoreResourceLocations({ previews: { ...previews, savedCopy: true } })).toEqual({});
  });
  it('merges current page rows by stable identity without duplicate headers or entries', () => {
    expect(mergeResourceRows([{ id: 'a', label: 'old' }, { id: 'b', label: 'B' }],
      [{ id: 'a', label: 'current' }, { id: 'c', label: 'C' }], row => row.id))
      .toEqual([{ id: 'a', label: 'current' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }]);
  });
  it('keeps an exact selected header separate from a full global header page and its cursor scope', () => {
    const headers = Array.from({ length: 200 }, (_, index) => ({ collectionId: `global-${index}`, displayName: `Global ${index}`, entryCount: 1 }));
    const global = { collections: headers, entries: [], metadataRevision: '41', cursors: [undefined, 'global-2'],
      catalogCursors: [undefined, 'global-2'], catalogNextCursor: 'global-3', nextCursor: 'global-3', busy: false };
    const selected = acceptCollectionPage(beginCollectionPage(global, 'collection-a'), reply(), 'collection-a');
    expect(selected.collections).toBe(headers);
    expect(selected.collections).toHaveLength(200);
    expect(selected.selectedCollection?.displayName).toBe('Current name');
    expect(selected.cursors).toEqual([undefined]);
    expect(selected.catalogCursors).toEqual([undefined, 'global-2']);
    expect(selected.catalogNextCursor).toBe('global-3');
    const next = acceptCollectionPage(beginCollectionPage(selected, 'collection-a', 'page-2'), reply({ nextCursor: 'page-3' }), 'collection-a', 'page-2');
    expect(next.cursors).toEqual([undefined, 'page-2']);
    expect(next.catalogCursors).toEqual([undefined, 'global-2']);
    const back = beginCollectionPage(next, undefined, next.catalogCursors?.at(-1));
    expect(back.cursors).toEqual([undefined, 'global-2']);
    expect(back.selectedCollection).toBeUndefined();
  });
  it('bounds the editor-local import draft by UTF-8 bytes', () => {
    expect(restoreStudioImportDraft('{"draft":true}')).toBe('{"draft":true}');
    expect(restoreStudioImportDraft('界'.repeat(21_846))).toBe('');
    expect(restoreStudioImportDraft({ text: 'untrusted' })).toBe('');
  });
  it.each([65_536, 65_537])('restores exactly %i UTF-8 bytes only within the own-view cache limit', bytes => {
    const text = JSON.stringify('界'.repeat(21_843)) + ' '.repeat(bytes - 65_531);
    expect(new TextEncoder().encode(text)).toHaveLength(bytes);
    expect(text.length).toBeLessThan(65_536);
    expect(restoreStudioImportDraft(text)).toBe(bytes === 65_536 ? text : '');
  });
});
