import { describe, expect, it } from 'vitest';
import { isStudioNavigationBootstrap, isStudioSessionsRequest } from '../../../src/shared/contracts/studio-sessions';
import { isExtensionMessage } from '../../../src/shared/contracts/extension-message';
import { validateWebviewRequest } from '../../../src/shared/contracts/webview-request';

const previewId = 'f8f315f2-cbd9-4020-b78e-aa838a76bd93';
const common = { version: 1, revision: 1, scope: { provider: 'all', sort: 'title' } } as const;
const collectionOrigin = { route: 'collections', collectionId: 'collection', entryId: 'entry', metadataRevision: '7',
  cursors: [null, 'page-two'], anchor: { id: 'entry', offset: -12 } } as const;
const previewOrigin = { route: 'previews', previewId, anchor: { id: previewId, offset: 4 } } as const;
const collectionOpen = { ...common, type: 'collection-open', selected: { collectionId: 'collection', entryId: 'entry' },
  presentation: { leftPaneWidth: 388, origin: collectionOrigin } } as const;
const envelope = { protocolVersion: 1, direction: 'webview-to-host', delivery: 'request', documentId: 'doc', generation: 'g', epoch: 2, requestId: 'ack' } as const;

describe('bounded resource-return presentation', () => {
  it('admits only a provisional resource display seed, with no locators or restored data', () => {
    const seed = { intentId: 'ticket', expiresAt: 1234, documentId: 'doc', generation: 'g', epoch: 2,
      presentation: { section: 'document', leftPaneWidth: 388 }, resourcePending: true };
    expect(isStudioNavigationBootstrap(seed)).toBe(true);
    for (const presentation of [{ ...seed.presentation, origin: collectionOrigin }, { ...seed.presentation, tree: {} },
      { ...seed.presentation, collectionId: 'collection' }, { ...seed.presentation, cursors: [null] }]) {
      expect(isStudioNavigationBootstrap({ ...seed, presentation })).toBe(false);
    }
    expect(isStudioNavigationBootstrap({ ...seed, resourcePending: false })).toBe(false);
    expect(isStudioNavigationBootstrap({ ...seed, origin: previewOrigin })).toBe(false);
  });
  it('admits bounded presentation on collection, preview and Save As native opens', () => {
    expect(isStudioSessionsRequest(collectionOpen)).toBe(true);
    for (const type of ['preview-open', 'preview-save-as']) expect(isStudioSessionsRequest({ ...common, type, previewId,
      ...(type === 'preview-open' ? { target: 'temporary' } : {}), presentation: { leftPaneWidth: 388, origin: previewOrigin } })).toBe(true);
  });

  it('rejects foreign routes and selected identities without accepting presentation as authority', () => {
    for (const origin of [{ ...collectionOrigin, collectionId: 'foreign' }, { ...collectionOrigin, entryId: 'foreign' },
      { ...collectionOrigin, route: 'history' }, previewOrigin]) {
      expect(isStudioSessionsRequest({ ...collectionOpen, presentation: { leftPaneWidth: 388, origin } })).toBe(false);
    }
    expect(isStudioSessionsRequest({ ...common, type: 'preview-open', previewId, target: 'temporary',
      presentation: { leftPaneWidth: 388, origin: { ...previewOrigin, previewId: '46d0c45b-003d-416e-8c42-9f5d0cd77f84' } } })).toBe(false);
  });

  it('rejects unbounded and private fields at every presentation boundary', () => {
    for (const origin of [{ ...collectionOrigin, collectionId: 'x'.repeat(257) }, { ...collectionOrigin, metadataRevision: 'x'.repeat(65) },
      { ...collectionOrigin, cursors: [] }, { ...collectionOrigin, cursors: Array(9).fill('cursor') },
      { ...collectionOrigin, cursors: ['first'] }, { ...collectionOrigin, cursors: [null, null] },
      { ...collectionOrigin, cursors: [null, ''] }, { ...collectionOrigin, cursors: [null, 'x'.repeat(2049)] },
      { ...collectionOrigin, anchor: { id: 'entry', offset: NaN } }, { ...collectionOrigin, anchor: { id: 'entry', offset: Infinity } },
      { ...collectionOrigin, anchor: { id: 'entry', offset: 16385 } }, { ...collectionOrigin, anchor: { id: 'x'.repeat(257), offset: 0 } },
      { ...collectionOrigin, anchor: { id: 'entry', offset: 0, path: '/private' } }, { ...collectionOrigin, rows: [] },
      { ...collectionOrigin, labels: ['private'] }, { ...collectionOrigin, grants: [] }, { ...collectionOrigin, draft: 'private' }]) {
      expect(isStudioSessionsRequest({ ...collectionOpen, presentation: { leftPaneWidth: 388, origin } })).toBe(false);
    }
    expect(isStudioSessionsRequest({ ...collectionOpen, presentation: { ...collectionOpen.presentation, documentState: {} } })).toBe(false);
  });

  it('accepts only an exact live navigation with a bounded intent and current envelope', () => {
    const message = { ...envelope, direction: 'host-to-webview', delivery: 'broadcast', type: 'OPEN_EMBEDDED_SESSIONS', requestId: '',
      payload: { version: 1, presentation: { section: 'document', ...collectionOpen.presentation }, intentId: 'ticket' } };
    expect(isExtensionMessage(message)).toBe(true);
    expect(isExtensionMessage({ ...message, direction: undefined })).toBe(false);
    expect(isExtensionMessage({ ...message, payload: { ...message.payload, extra: true } })).toBe(false);
    expect(isExtensionMessage({ ...message, payload: { ...message.payload, intentId: undefined } })).toBe(false);
    expect(isExtensionMessage({ ...message, payload: { ...message.payload, presentation: { ...message.payload.presentation, rows: [] } } })).toBe(false);
  });

  it('admits only a bounded locator adoption ACK without claiming a reveal or restoration', () => {
    const request = { ...envelope, type: 'STUDIO_PRESENTATION_ACK', payload: { intentId: 'ticket' } };
    expect(validateWebviewRequest(request).ok).toBe(true);
    expect(validateWebviewRequest({ ...request, privateDraft: 'extra' }).ok).toBe(false);
    for (const payload of [{ intentId: '' }, { intentId: 'x'.repeat(129) }, { intentId: 'ticket', outcome: 'shown' },
      { intentId: 'ticket', anchorOrdinal: '0' }, { intentId: 'ticket', rows: [] }]) {
      expect(validateWebviewRequest({ ...request, payload }).ok).toBe(false);
    }
    expect(validateWebviewRequest({ ...request, delivery: 'reply' }).ok).toBe(false);
  });
});
