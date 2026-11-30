import { describe, expect, it } from 'vitest';
import { isMaterialWireReply, isMaterialWireRequest } from '../../../src/shared/contracts/material-wire';
import { isStudioSessionsReply, isStudioSessionsRequest } from '../../../src/shared/contracts/studio-sessions';
import { validateWebviewRequest } from '../../../src/shared/contracts/webview-request';
import { PROTOCOL_VERSION } from '../../../src/shared/contracts/identity';

const id = '12345678-1234-4234-9234-123456789abc';
const scope = { provider: 'codex', sourceId: 'source', sort: 'activity' };

describe('Studio wire boundaries', () => {
  it('accepts old terminal replies and only closed sanitized failure reasons', () => {
    const done = { version: 1, revision: 1, type: 'done', outcome: 'unavailable' };
    expect(isStudioSessionsReply(done)).toBe(true);
    for (const reason of ['source-unavailable', 'grant-invalid', 'grant-expired']) {
      expect(isStudioSessionsReply({ ...done, reason })).toBe(true);
      expect(isStudioSessionsReply({ ...done, outcome: 'accepted', reason })).toBe(false);
      expect(isStudioSessionsReply({ ...done, outcome: 'shown', reason })).toBe(false);
    }
    for (const reason of ['unknown', 'file:///private-source', '', { message: 'unbounded' }]) {
      expect(isStudioSessionsReply({ ...done, reason })).toBe(false);
    }
  });

  it('allows only bounded navigation presentation on a Sessions open request', () => {
    const open = { version: 1, revision: 2, scope, type: 'open', selected: { sourceId: 'source', generation: 'catalog-1', nativeId: 'session' } };
    expect(isStudioSessionsRequest({ ...open, presentation: { leftPaneWidth: 388 } })).toBe(true);
    for (const presentation of [{ leftPaneWidth: 0 }, { leftPaneWidth: Infinity }, { leftPaneWidth: 20_000 },
      { leftPaneWidth: 388, query: 'private' }, { leftPaneWidth: 388, grant: true }, { leftPaneWidth: 388, rows: [] }]) {
      expect(isStudioSessionsRequest({ ...open, presentation })).toBe(false);
    }
    expect(isStudioSessionsRequest({ version: 1, revision: 2, scope, type: 'list', presentation: { leftPaneWidth: 388 } })).toBe(false);
  });
  it('accepts only bounded material selections, lookup and ACK identities', () => {
    const selected = { materialId: id, expectedRevision: '18446744073709551615' };
    expect(isMaterialWireRequest({ materialProtocolVersion: 1, type: 'save-as', selected })).toBe(true);
    for (const expectedRevision of ['0', '01', '-1', '18446744073709551616', '9'.repeat(21)]) {
      expect(isMaterialWireRequest({ materialProtocolVersion: 1, type: 'open', selected: { ...selected, expectedRevision } })).toBe(false);
    }
    for (const type of ['inspect', 'ack']) {
      expect(isMaterialWireRequest({ materialProtocolVersion: 1, type, operationId: id })).toBe(true);
      expect(isMaterialWireRequest({ materialProtocolVersion: 1, type, operationId: id, path: 'untrusted' })).toBe(false);
    }
    expect(isMaterialWireRequest({ materialProtocolVersion: 1, type: 'list', limit: 201 })).toBe(false);
    expect(isMaterialWireRequest({ materialProtocolVersion: 1, type: 'list', limit: 50, cursor: 'x'.repeat(2049) })).toBe(false);
  });

  it('requires terminal evidence and rejects mismatched envelope/payload discriminators', () => {
    const operation = { materialProtocolVersion: 1, type: 'operation', operationId: id, state: 'verified' };
    expect(isMaterialWireReply(operation)).toBe(false);
    expect(isMaterialWireReply({ ...operation, receiptId: id })).toBe(true);
    expect(isMaterialWireReply({ ...operation, state: 'unknown', receiptId: id })).toBe(false);
    expect(isMaterialWireReply({ ...operation, state: 'failed', code: 'arbitrary-body' })).toBe(false);
    const envelope = { protocolVersion: PROTOCOL_VERSION, type: 'MATERIAL_OPEN', documentId: 'd', generation: 'g', epoch: 3,
      requestId: 'request', payload: { materialProtocolVersion: 1, type: 'ack', operationId: id } };
    expect(validateWebviewRequest(envelope).ok).toBe(false);
  });

  it('bounds Sessions pages and rejects extra paths, wrong providers and stale-shaped revisions', () => {
    const request = { version: 1, revision: 2, scope, type: 'attention', active: true };
    expect(isStudioSessionsRequest(request)).toBe(true);
    expect(isStudioSessionsRequest({ ...request, revision: -1 })).toBe(false);
    expect(isStudioSessionsRequest({ ...request, scope: { ...scope, provider: 'unknown' } })).toBe(false);
    expect(isStudioSessionsRequest({ ...request, rootUri: 'file:///private' })).toBe(false);
    const connect = { version: 1, revision: 2, scope: { provider: 'all', sort: 'activity' }, type: 'connect', providerId: 'codex', operationId: id };
    expect(isStudioSessionsRequest(connect)).toBe(true);
    expect(isStudioSessionsRequest({ ...connect, provider: 'codex' })).toBe(false);
    expect(isStudioSessionsRequest({ ...connect, rootUri: 'file:///private' })).toBe(false);
    const row = { sourceId: 'source', providerId: 'codex', generation: 'g', nativeId: 'row', kind: 'session', label: 'Synthetic', hasChildren: false };
    const page = { version: 1, revision: 2, type: 'page', enabled: true, sources: [], rows: [row] };
    expect(isStudioSessionsReply(page)).toBe(true);
    expect(isStudioSessionsReply({ ...page, detectedProviders: ['codex', 'claude'] })).toBe(false);
    expect(isStudioSessionsReply({ ...page, detectedProviders: [{ provider: 'codex', rootUri: 'file:///private' }] })).toBe(false);
    expect(isStudioSessionsReply({ ...page, detectedProviders: ['unknown'] })).toBe(false);
    expect(isStudioSessionsReply({ ...page, detectedProviders: ['generic'] })).toBe(false);
    expect(isStudioSessionsReply({ ...page, detectedProviders: ['codex', 'codex'] })).toBe(false);
    const connected = { version: 1, revision: 2, type: 'done', outcome: 'accepted', selectedSourceId: 'source' };
    expect(isStudioSessionsReply(connected)).toBe(true);
    expect(isStudioSessionsReply({ ...connected, outcome: 'failed' })).toBe(false);
    expect(isStudioSessionsReply({ ...connected, selectedSourceId: '' })).toBe(false);
    expect(isStudioSessionsReply({ ...connected, selectedSourceId: 's'.repeat(257) })).toBe(false);
    expect(isStudioSessionsReply({ ...page, rows: Array.from({ length: 201 }, () => row) })).toBe(false);
    expect(isStudioSessionsReply({ ...page, rows: [{ ...row, relativePath: 'private.jsonl' }] })).toBe(false);
  });

  it('allows unavailable collection links only as identity-free retained metadata', () => {
    const unavailable = { entryId: 'entry-1', collectionId: 'collection-1', referenceKind: 'session', available: false };
    const reply = { version: 1, revision: 3, type: 'collections', metadataRevision: '8', collections: [], entries: [unavailable] };
    expect(isStudioSessionsReply(reply)).toBe(true);
    expect(JSON.stringify(reply)).not.toMatch(/codex|source-private|session-private/u);
    for (const identityField of ['providerId', 'sourceId', 'nativeId', 'generation', 'label']) {
      expect(isStudioSessionsReply({ ...reply, entries: [{ ...unavailable, [identityField]: 'private-identity' }] })).toBe(false);
    }
    const aliased = { ...unavailable, displayAlias: 'My retained link', localArchivedAtMs: 1 };
    expect(isStudioSessionsReply({ ...reply, entries: [aliased] })).toBe(false);
  });

  it('accepts SPA-owned source, collection, and preview decisions with bounded host identities', () => {
    const base = { version: 1, revision: 8, scope };
    const identity = { providerId: 'codex', sourceId: 'source', nativeId: 'session', referenceKind: 'session' };
    expect(isStudioSessionsRequest({ ...base, type: 'collection-select-reference', purpose: 'add', collectionId: 'c', identity, metadataRevision: '3', operationId: id })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'collection-select-reference', purpose: 'rebind', collectionId: 'c', entryId: 'e', identity, expectedGeneration: 'g2', expectedOriginalGeneration: 'g1', metadataRevision: '3', operationId: id })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'collection-select-reference', purpose: 'add', collectionId: 'c', metadataRevision: '3', operationId: id })).toBe(false);
    expect(isStudioSessionsRequest({ ...base, type: 'source-action', action: 'file-into', selected: { sourceId: 'source', generation: 'g' }, collectionId: 'c', metadataRevision: '3', operationId: id })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'add-source', action: 'agent', providerId: 'codex', operationId: id })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'add-source', action: 'agent', operationId: id })).toBe(false);
    expect(isStudioSessionsRequest({ ...base, type: 'add-source', action: 'paste', text: ' {"ok":true}\n', operationId: id })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'source-grant-confirm', grantId: id, providerId: 'generic', operationId: id })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'preview-open', previewId: id, target: 'saved-copy' })).toBe(true);
    expect(isStudioSessionsRequest({ ...base, type: 'preview-open', previewId: id })).toBe(false);
    expect(isStudioSessionsRequest({ ...base, type: 'preview-file-into', previewId: id, collectionId: 'c', metadataRevision: '3', operationId: id })).toBe(true);
    const grant = { version: 1, revision: 8, type: 'source-grant', grant: { grantId: id, displayName: 'synthetic.jsonl', sourceKind: 'file' } };
    expect(isStudioSessionsReply(grant)).toBe(true);
    for (const settingsScope of ['user', 'workspace']) {
      expect(isStudioSessionsReply({ ...grant, grant: { ...grant.grant, settingsScope } })).toBe(true);
    }
    expect(isStudioSessionsReply({ ...grant, grant: { ...grant.grant, settingsScope: 'folder' } })).toBe(false);
    expect(isStudioSessionsRequest({ ...base, type: 'source-grant-confirm', grantId: id, providerId: 'generic', operationId: id, settingsTarget: 2 })).toBe(false);
    expect(isStudioSessionsRequest({ ...base, type: 'source-grant-confirm', grantId: id, providerId: 'generic', operationId: id, settingsScope: 'workspace' })).toBe(false);
    expect(isStudioSessionsReply({ ...grant, grant: { ...grant.grant, displayName: 'C:\\private\\synthetic.jsonl' } })).toBe(false);
  });
});
