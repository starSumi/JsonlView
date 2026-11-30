import { describe, expect, it } from 'vitest';
import { isStudioResourceOrigin, isStudioResourceOpenPresentation, isStudioResourceNavigationBootstrap,
  isStudioResourceNavigationPresentation, isStudioPresentationAck } from '../../../src/shared/contracts/studio-resource-origin';

const origin = { route: 'collections', collectionId: 'collection', entryId: 'entry', metadataRevision: '7',
  cursors: [null, 'page-two'], anchor: { id: 'entry', offset: -12 } } as const;
describe('standalone resource presentation guards', () => {
  it('separates live navigation and locator-only request from a provisional HTML seed', () => {
    expect(isStudioResourceOrigin(origin)).toBe(true);
    expect(isStudioResourceOpenPresentation({ leftPaneWidth: 388, origin })).toBe(true);
    expect(isStudioResourceNavigationPresentation({ section: 'document', leftPaneWidth: 388, origin })).toBe(true);
    const seed = { intentId: 'ticket', expiresAt: 1234, documentId: 'doc', generation: 'g', epoch: 2,
      presentation: { section: 'document', leftPaneWidth: 388 }, resourcePending: true };
    expect(isStudioResourceNavigationBootstrap(seed)).toBe(true);
    expect(isStudioResourceNavigationBootstrap({ ...seed, presentation: { ...seed.presentation, origin } })).toBe(false);
    expect(isStudioResourceNavigationBootstrap({ ...seed, presentation: { ...seed.presentation, tree: {} } })).toBe(false);
    expect(isStudioResourceNavigationBootstrap({ ...seed, resourcePending: false })).toBe(false);
  });
  it('rejects invalid routes, cursor stacks, coordinates and private extra fields', () => {
    for (const invalid of [{ ...origin, route: 'history' }, { ...origin, collectionId: 'x'.repeat(257) },
      { ...origin, metadataRevision: 'x'.repeat(65) }, { ...origin, cursors: [] }, { ...origin, cursors: [null, null] },
      { ...origin, cursors: ['first'] }, { ...origin, cursors: [null, ''] }, { ...origin, cursors: Array(9).fill('cursor') },
      { ...origin, cursors: [null, 'x'.repeat(2049)] }, { ...origin, anchor: { id: 'row', offset: NaN } },
      { ...origin, anchor: { id: 'row', offset: Infinity } }, { ...origin, anchor: { id: 'row', offset: 16385 } },
      { ...origin, anchor: { id: 'row', offset: 0, path: '/private' } }, { ...origin, labels: [] }, { ...origin, grants: [] }]) {
      expect(isStudioResourceOrigin(invalid)).toBe(false);
    }
  });
  it('accepts a session preview UUID and an adoption ACK without a reveal claim', () => {
    expect(isStudioResourceOrigin({ route: 'previews', previewId: 'f8f315f2-cbd9-4020-b78e-aa838a76bd93' })).toBe(true);
    expect(isStudioResourceOrigin({ route: 'previews', previewId: 'foreign' })).toBe(false);
    expect(isStudioPresentationAck({ intentId: 'ticket' })).toBe(true);
    expect(isStudioPresentationAck({ intentId: 'ticket', outcome: 'shown' })).toBe(false);
    expect(isStudioPresentationAck({ intentId: 'x'.repeat(129) })).toBe(false);
  });
});
