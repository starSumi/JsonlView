import { describe, expect, it } from 'vitest';
import type { DocumentSummary, ExtensionMessage, WebviewRequest } from '../../src/shared/types';
import { PROTOCOL_VERSION } from '../../src/shared/types';
import { isExtensionMessage, VsCodeMessageClient, shouldAcceptMessage } from '../../src/webview/protocol-client';
import { OpsStore } from '../../src/extension/mcp/ops-store';

const summary: DocumentSummary = {
  snapshot: {
    documentId: 'doc',
    generation: 'g2',
    uri: 'file:///events.jsonl',
    scheme: 'file',
    sizeBytes: '100',
    mtimeMs: 1,
    prefixFingerprint: 'abc',
    observedAt: '2026-08-30T00:00:00Z',
  },
  profileId: 'generic',
  profileVersion: '1',
  profileSuggestions: [],
  indexedBytes: '100',
  indexedRecords: '1',
  indexingComplete: true,
  validRecords: '1',
  problemRecords: '0',
};

it('sends the native text action without retaining a one-way pending request', () => {
  const sent: WebviewRequest[] = [];
  const client = new VsCodeMessageClient({ postMessage: (message) => { sent.push(message); } }, { documentId: 'doc', generation: 'g2' });
  const ref = { generation: 'g2', ordinal: '0', byteStart: '0', byteEndExclusive: '3', contentByteLength: '2', delimiterByteLength: 1 as const, parseState: 'valid' as const };
  client.send('OPEN_RECORD_TEXT', { ref });
  expect(sent[0]).toMatchObject({ type: 'OPEN_RECORD_TEXT', payload: { ref } });
  expect(client.hasPending('ready')).toBe(false);
});

it('acknowledges current resource adoption without replacing READY or manufacturing a record reveal', () => {
  const sent: WebviewRequest[] = [];
  const client = new VsCodeMessageClient({ postMessage: value => { sent.push(value); } }, { documentId: 'doc', generation: 'g2', epoch: 2 });
  const ready = client.send('READY', {});
  const adoption = message('OPEN_EMBEDDED_SESSIONS', '', 'g2', { version: 1, intentId: 'resource-1', presentation: {
    section: 'document', leftPaneWidth: 272, origin: { route: 'previews', previewId: '00000000-0000-4000-8000-000000000001' },
  } }, 'broadcast');
  client.acknowledgeStudioPresentation({ ...adoption, epoch: 1 });
  expect(sent).toHaveLength(1);
  client.acknowledgeStudioPresentation({ ...adoption, epoch: 2 });
  expect(sent.at(-1)).toMatchObject({ type: 'STUDIO_PRESENTATION_ACK', documentId: 'doc', generation: 'g2', epoch: 2,
    delivery: 'request', payload: { intentId: 'resource-1' } });
  expect(sent.some(value => value.type === 'REVEAL_ACK')).toBe(false);
  expect(client.cancel('ready')).toEqual([ready.id]);
});

function message<T extends ExtensionMessage['type']>(
  type: T,
  requestId: string,
  generation: string,
  payload: Extract<ExtensionMessage, { type: T }>['payload'],
  delivery: 'request' | 'reply' | 'broadcast' = 'reply',
): Extract<ExtensionMessage, { type: T }> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type,
    documentId: 'doc',
    generation,
    delivery,
    requestId,
    payload,
  } as Extract<ExtensionMessage, { type: T }>;
}

describe('VS Code message client', () => {
  it('correlates MCP action, exact identity and explicit direction before retiring the request', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const pending = client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'grant' });
    const result = { ...message('STUDIO_MCP_RESULT', pending.id, 'g2', { version: 1, action: 'grant', outcome: 'accepted',
      snapshot: new OpsStore().snapshot(), access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } }), epoch: 3, direction: 'host-to-webview' };
    for (const invalid of [{ ...result, epoch: 2 }, { ...result, epoch: undefined }, { ...result, direction: undefined },
      { ...result, documentId: 'other' }, { ...result, generation: 'old' }, { ...result, payload: { ...result.payload, action: 'revoke' } },
      { ...result, payload: { ...result.payload, snapshot: { ...result.payload.snapshot, path: 'synthetic' } } }, { ...result, token: 'synthetic' }]) {
      expect(client.accept(invalid)).toBeUndefined();
    }
    expect(client.hasPending('mcp-action')).toBe(true);
    expect(client.accept(result)).toEqual(result);
    expect(client.hasPending('mcp-action')).toBe(false);
    expect(client.accept(result)).toBeUndefined();
  });

  it('settles MCP detail revision gaps only with full resync and never lets refresh cancel grant or reader work', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    client.send('GET_ROWS', { limit: 1 }); client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'grant' });
    const detail = client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'detail', revision: 4, localEventId: 'event-1' });
    const reply = { ...message('STUDIO_MCP_RESULT', detail.id, 'g2', { version: 1, action: 'detail', localEventId: 'event-1', event: null,
      outcome: 'evicted', snapshot: new OpsStore().snapshot(), access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } }), epoch: 3, direction: 'host-to-webview' };
    expect(client.accept(reply)).toBeUndefined();
    expect(client.accept({ ...reply, payload: { ...reply.payload, outcome: 'resync' } })).toBeDefined();
    client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'refresh' }); client.cancel('mcp-observation');
    expect(client.hasPending('mcp-action')).toBe(true); expect(client.hasPending('rows')).toBe(true);
    client.setSession({ documentId: 'doc', generation: 'new', epoch: 4 });
    expect(client.hasPending('mcp-action')).toBe(false);
    expect(client.accept(reply)).toBeUndefined();
  });

  it('opens SPA diagnostics only for an exact current Host broadcast', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const open = { ...message('OPEN_STUDIO_MCP', '', 'g2', { version: 1 }, 'broadcast'), direction: 'host-to-webview', epoch: 3 };
    expect(client.accept(open)).toEqual(open);
    for (const invalid of [{ ...open, epoch: 2 }, { ...open, generation: 'old' }, { ...open, direction: undefined },
      { ...open, payload: { version: 1, drawer: 'arbitrary' } }, { ...open, delivery: 'reply', requestId: 'unknown' }]) expect(client.accept(invalid)).toBeUndefined();
  });
  it('accepts only fixed current-document MCP invalidations without completing pending query or grant work', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    client.send('GET_ROWS', { limit: 1 }); client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'grant' });
    const change = { ...message('STUDIO_MCP_CHANGED', '', 'g2', { version: 1, revision: 12 }, 'broadcast'), direction: 'host-to-webview', epoch: 3 };
    expect(client.accept(change)).toEqual(change);
    for (const invalid of [{ ...change, epoch: 2 }, { ...change, epoch: undefined }, { ...change, documentId: 'other' },
      { ...change, generation: 'old' }, { ...change, direction: undefined }, { ...change, delivery: 'reply', requestId: 'unknown' },
      { ...change, payload: { version: 1, revision: -1 } }, { ...change, payload: { version: 1, revision: 12, event: {} } },
      { ...change, payload: { version: 1, revision: Number.MAX_SAFE_INTEGER + 1 } }]) expect(client.accept(invalid)).toBeUndefined();
    expect(client.hasPending('rows')).toBe(true); expect(client.hasPending('mcp-action')).toBe(true);
  });
  it('correlates material action, operation identity and exact epoch before completing a request', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const operationId = '12345678-1234-4234-9234-123456789abc';
    const action = client.send('MATERIAL_INSPECT', { materialProtocolVersion: 1, type: 'inspect', operationId });
    const terminal = { ...message('MATERIAL_RESULT', action.id, 'g2', { materialProtocolVersion: 1, type: 'operation', operationId, state: 'cancelled' }), epoch: 3 };
    expect(client.accept({ ...terminal, epoch: undefined })).toBeUndefined();
    expect(client.accept({ ...terminal, epoch: 2 })).toBeUndefined();
    expect(client.accept({ ...terminal, payload: { materialProtocolVersion: 1, type: 'opened' } })).toBeUndefined();
    expect(client.accept({ ...terminal, payload: { ...terminal.payload, operationId: '22345678-1234-4234-9234-123456789abc' } })).toBeUndefined();
    expect(client.hasPending('materials-action')).toBe(true);
    expect(client.accept(terminal)).toEqual(terminal);
    expect(client.hasPending('materials-action')).toBe(false);
    expect(client.accept(terminal)).toBeUndefined();
  });

  it('cancels one Sessions projection without retiring independent reads or a native action', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const common = { version: 1, revision: 4, scope: { provider: 'all', sort: 'activity' } } as const;
    const action = client.send('SESSIONS_REQUEST', { ...common, type: 'refresh' });
    const collections = client.send('SESSIONS_REQUEST', { ...common, type: 'collections-list' });
    const destinations = client.send('SESSIONS_REQUEST', { ...common, type: 'collections-list' }, { collectionDestination: true });
    const previews = client.send('SESSIONS_REQUEST', { ...common, type: 'previews-list' });
    expect(client.cancel('sessions-collections')).toEqual([collections.id]);
    expect(client.hasPending('sessions-action')).toBe(true);
    expect(client.hasPending('sessions-collection-destinations')).toBe(true);
    expect(client.hasPending('sessions-previews')).toBe(true);
    const terminal = (id: string) => ({ ...message('SESSIONS_RESULT', id, 'g2', { version: 1, revision: 4, type: 'done', outcome: 'cancelled' }), epoch: 3 });
    expect(client.accept(terminal(collections.id))).toBeUndefined();
    for (const id of [destinations.id, previews.id, action.id]) {
      expect(client.accept({ ...terminal(id), epoch: 2 })).toBeUndefined();
      expect(client.accept({ ...terminal(id), payload: { ...terminal(id).payload, revision: 3 } })).toBeUndefined();
      expect(client.accept(terminal(id))).toBeDefined();
      expect(client.accept(terminal(id))).toBeUndefined();
    }
    expect(client.hasPending('sessions-action')).toBe(false);
    expect(client.hasPending('sessions-collection-destinations')).toBe(false);
    expect(client.hasPending('sessions-previews')).toBe(false);
  });

  it('rejects an old Sessions revision without losing the pending current page', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const request = client.send('SESSIONS_REQUEST', { version: 1, revision: 4, scope: { provider: 'codex', sort: 'title' }, type: 'list' });
    const page = { ...message('SESSIONS_RESULT', request.id, 'g2', { version: 1, revision: 4, type: 'page', enabled: true, sources: [], rows: [] }), epoch: 3 };
    expect(client.accept({ ...page, payload: { ...page.payload, revision: 3 } })).toBeUndefined();
    expect(client.hasPending('sessions')).toBe(true);
    expect(client.accept(page)).toEqual(page);
    expect(client.accept({ ...message('SESSIONS_CHANGED', '', 'g2', { version: 1 }, 'broadcast'), epoch: 2 })).toBeUndefined();
  });

  it('correlates Studio status independently of handshake and rows and cancels only Studio work', () => {
    const sent: WebviewRequest[] = [];
    const client = new VsCodeMessageClient({ postMessage: (value) => { sent.push(value); } }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const ready = client.send('READY', {});
    const rows = client.send('GET_ROWS', { limit: 1 });
    const studio = client.send('STUDIO_INTAKE', { intakeProtocolVersion: 1, type: 'pick-files' });
    const status = { ...message('STUDIO_INTAKE_RESULT', studio.id, 'g2', { intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Opened.' }), epoch: 3 };
    expect(client.accept({ ...status, requestId: rows.id })).toBeUndefined();
    expect(client.accept({ ...status, requestId: ready.id })).toBeUndefined();
    expect(client.accept({ ...status, epoch: 2 })).toBeUndefined();
    expect(client.accept({ ...status, payload: { ...status.payload, grant: true } })).toBeUndefined();
    expect(isExtensionMessage({ ...status, delivery: 'broadcast', requestId: '' })).toBe(false);
    expect(client.accept(status)).toEqual(status);
    expect(client.hasPending('studio')).toBe(false);
    expect(client.hasPending('ready')).toBe(true);
    expect(client.hasPending('rows')).toBe(true);
    const connect = client.send('STUDIO_CONNECT', {});
    expect(client.cancel('studio')).toEqual([connect.id]);
    expect(client.hasPending('rows')).toBe(true);
    expect(client.hasPending('ready')).toBe(true);
    expect(sent.at(-1)).toMatchObject({ type: 'CANCEL', payload: { targetRequestId: connect.id } });
  });
  it('accepts cold and unsolicited preview metadata only for the current document generation and epoch', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const status = { ...message('PREVIEW_STATUS', '', 'g2', { status: 'temporary', recordCount: 2, sizeBytes: 32, savedCopy: false }, 'broadcast'), epoch: 3 };
    expect(client.accept(status)).toEqual(status);
    expect(client.accept({ ...status, documentId: 'other' })).toBeUndefined();
    expect(client.accept({ ...status, generation: 'g1' })).toBeUndefined();
    expect(client.accept({ ...status, epoch: 2 })).toBeUndefined();
    expect(client.accept({ ...status, payload: { ...status.payload, raw: 'untrusted' } })).toBeUndefined();
  });

  it('accepts the correlated OPENED message and advances the session', () => {
    const sent: WebviewRequest[] = [];
    const client = new VsCodeMessageClient({ postMessage: (value) => sent.push(value) }, {
      documentId: 'bootstrap',
      generation: 'bootstrap',
    });
    const request = client.send('READY', {});
    const opened = message('OPENED', request.id, 'g2', summary, 'reply');

    expect(client.accept(opened)).toBe(opened);
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g2' });
    expect(sent[0]?.type).toBe('READY');
  });

  it('accepts delivery-less v1 replies only when their nonempty request id is pending', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2' });
    const request = client.send('GET_ROWS', { limit: 10 });
    const payload = { rows: [], columns: [], anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '0' };
    const legacy = { ...message('ROWS', request.id, 'g2', payload), delivery: undefined } as unknown as ExtensionMessage;
    const orphan = { ...legacy, requestId: 'unmatched' };

    expect(isExtensionMessage(legacy)).toBe(true);
    expect(client.accept(orphan)).toBeUndefined();
    expect(client.accept(legacy)).toMatchObject({ type: 'ROWS', requestId: request.id });
    expect(client.hasPending('rows')).toBe(false);
  });

  it('rejects a correlated OPENED message whose snapshot identity is inconsistent', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'bootstrap',
      generation: 'bootstrap',
    });
    const request = client.send('READY', {});
    const inconsistent = {
      ...message('OPENED', request.id, 'g2', summary, 'reply'),
      payload: {
        ...summary,
        snapshot: { ...summary.snapshot, generation: 'g1' },
      },
    };

    expect(client.accept(inconsistent)).toBeUndefined();
    expect(client.session).toEqual({ documentId: 'bootstrap', generation: 'bootstrap' });
    expect(client.hasPending('ready')).toBe(true);
  });

  it('rejects stale generations and uncorrelated row pages', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const request = client.send('GET_ROWS', { limit: 100 });
    const payload = {
      rows: [],
      columns: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '0',
    };

    expect(client.accept(message('ROWS', request.id, 'g1', payload))).toBeUndefined();
    expect(client.accept(message('ROWS', 'unknown', 'g2', payload))).toBeUndefined();
    expect(client.accept(message('ROWS', request.id, 'g2', payload))?.type).toBe('ROWS');
  });

  it('rejects a correlated row page with a malformed response payload', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const request = client.send('GET_ROWS', { limit: 100 });
    const malformed = {
      rows: [{ cells: [], genericSummary: 'missing ref' }],
      columns: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '1',
    };

    expect(client.accept(message('ROWS', request.id, 'g2', malformed as never))).toBeUndefined();
    expect(client.hasPending('rows')).toBe(true);
  });

  it('does not allow one request kind to authorize another response kind', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const rows = client.send('GET_ROWS', { limit: 100 });
    const detail = {
      ref: {
        generation: 'g2', ordinal: '1', byteStart: '0', byteEndExclusive: '2',
        contentByteLength: '1', delimiterByteLength: 1 as const, parseState: 'valid' as const,
      },
      rawPreview: '{}',
      rawComplete: true,
      problems: [],
    };

    expect(client.accept(message('DETAIL', rows.id, 'g2', detail))).toBeUndefined();
    expect(client.hasPending('rows')).toBe(true);
  });

  it('cancels the prior request of a given kind with its request id', () => {
    const sent: WebviewRequest[] = [];
    const client = new VsCodeMessageClient({ postMessage: (value) => sent.push(value) }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const rows = client.send('GET_ROWS', { limit: 100 });
    client.send('GET_SCHEMA', { offset: 0, limit: 100 });

    expect(client.cancel('rows')).toEqual([rows.id]);
    expect(sent.at(-1)).toMatchObject({
      type: 'CANCEL',
      payload: { targetRequestId: rows.id },
    });
  });

  it('accepts unsolicited progress only for the active generation', () => {
    const active = message('INDEX_PROGRESS', '', 'g2', summary, 'broadcast');
    const stale = { ...message('INDEX_PROGRESS', '', 'g1', {
      ...summary,
      snapshot: { ...summary.snapshot, generation: 'g1' },
    }, 'broadcast') };
    expect(shouldAcceptMessage(active, { documentId: 'doc', generation: 'g2' }, new Map())).toBe(true);
    expect(shouldAcceptMessage(stale, { documentId: 'doc', generation: 'g2' }, new Map())).toBe(false);
    expect(shouldAcceptMessage({ ...active, delivery: undefined } as unknown as ExtensionMessage,
      { documentId: 'doc', generation: 'g2' }, new Map())).toBe(false);
  });

  it('accepts Navigator visibility only as an unsolicited current-generation host state', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const visibility = { protocolVersion: PROTOCOL_VERSION, direction: 'host-to-webview',
      type: 'NAVIGATOR_VISIBILITY', documentId: 'doc', generation: 'g2', epoch: 3, requestId: '', delivery: 'broadcast',
      payload: { visible: true } };

    expect(client.accept(visibility)).toEqual(visibility);
    expect(client.accept({ ...visibility, generation: 'g1' })).toBeUndefined();
    expect(client.accept({ ...visibility, requestId: 'unexpected-request' })).toBeUndefined();
  });

  it('accepts the embedded Sessions intent only as an unsolicited current-generation broadcast', () => {
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g2', epoch: 3 });
    const openSessions = { protocolVersion: PROTOCOL_VERSION, direction: 'host-to-webview',
      type: 'OPEN_EMBEDDED_SESSIONS', documentId: 'doc', generation: 'g2', epoch: 3, requestId: '', delivery: 'broadcast',
      payload: { version: 1 } };

    expect(client.accept(openSessions)).toEqual(openSessions);
    expect(client.accept({ ...openSessions, generation: 'g1' })).toBeUndefined();
    expect(client.accept({ ...openSessions, requestId: 'unexpected-request', delivery: 'reply' })).toBeUndefined();
  });

  it('completes a follow request when its correlated progress arrives', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const request = client.send('SET_FOLLOW_MODE', { enabled: true });

    expect(client.hasPending('follow')).toBe(true);
    expect(client.accept(message('INDEX_PROGRESS', request.id, 'g2', summary, 'reply'))?.type).toBe('INDEX_PROGRESS');
    expect(client.hasPending('follow')).toBe(false);
  });

  it('accepts only the correlated row-order acknowledgement', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc', generation: 'g2',
    });
    const order = client.send('SET_ROW_ORDER', { direction: 'desc' });
    expect(client.accept(message('ROW_ORDER_CHANGED', 'unknown', 'g2', { direction: 'desc' }, 'reply'))).toBeUndefined();
    expect(client.hasPending('order')).toBe(true);
    expect(client.accept(message('ROW_ORDER_CHANGED', order.id, 'g2', { direction: 'desc' }, 'reply'))?.type).toBe('ROW_ORDER_CHANGED');
    expect(client.hasPending('order')).toBe(false);
  });

  it('accepts an unsolicited same-document OPENED after follow advances generation', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g1',
    });
    const opened = message('OPENED', '', 'g2', summary, 'broadcast');

    expect(client.accept(opened)).toBe(opened);
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g2' });

    const otherDocument = { ...opened, documentId: 'other', generation: 'g3' };
    expect(client.accept(otherDocument)).toBeUndefined();
  });

  it('rejects a late OPENED for a generation that was already retired', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g1',
    });
    const first = message('OPENED', '', 'g2', summary, 'broadcast');
    expect(client.accept(first)).toBe(first);

    const late = message('OPENED', '', 'g1', {
      ...summary,
      snapshot: { ...summary.snapshot, generation: 'g1' },
    }, 'broadcast');
    expect(client.accept(late)).toBeUndefined();
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g2' });
  });

  it('rejects an unseen older same-document OPENED when epoch ordering is available', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
      epoch: 2,
    });
    const older = {
      ...message('OPENED', '', 'g1', {
        ...summary,
        snapshot: { ...summary.snapshot, generation: 'g1', epoch: 1 },
      }, 'broadcast'),
      epoch: 1,
    };

    expect(client.accept(older)).toBeUndefined();
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g2', epoch: 2 });
  });

  it('accepts a newer same-document OPENED and advances the epoch', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g1',
      epoch: 1,
    });
    const newer = {
      ...message('OPENED', '', 'g2', {
        ...summary,
        snapshot: { ...summary.snapshot, generation: 'g2', epoch: 2 },
      }, 'broadcast'),
      epoch: 2,
    };

    expect(client.accept(newer)).toBe(newer);
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g2', epoch: 2 });
  });

  it('rejects an unsolicited OPENED message whose envelope disagrees with its snapshot', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g1',
    });
    const inconsistent = {
      ...message('OPENED', '', 'g2', summary, 'broadcast'),
      documentId: 'doc',
      generation: 'g3',
    };

    expect(client.accept(inconsistent)).toBeUndefined();
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g1' });
  });

  it('rejects an OPENED message whose envelope epoch disagrees with its snapshot', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g1',
      epoch: 1,
    });
    const inconsistent = {
      ...message('OPENED', '', 'g2', {
        ...summary,
        snapshot: { ...summary.snapshot, generation: 'g2', epoch: 2 },
      }, 'broadcast'),
      epoch: 3,
    };

    expect(client.accept(inconsistent)).toBeUndefined();
    expect(client.session).toEqual({ documentId: 'doc', generation: 'g1', epoch: 1 });
  });

  it('clears pending work when an accepted session epoch changes', () => {
    const sent: WebviewRequest[] = [];
    const client = new VsCodeMessageClient({ postMessage: (value) => sent.push(value) }, {
      documentId: 'doc',
      generation: 'g1',
      epoch: 1,
    });
    client.send('GET_ROWS', { limit: 100 });
    client.setSession({ documentId: 'doc', generation: 'g1', epoch: 2 });

    expect(client.hasPending('rows')).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('rejects unknown extension message types', () => {
    expect(isExtensionMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: 'EXECUTE_SOURCE',
      documentId: 'doc',
      generation: 'g2',
      requestId: '',
      payload: {},
    })).toBe(false);
  });

  it('accepts only the correlated insight response', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const intent = {
      version: 1 as const, intentRevision: 1, dimension: 'eventKind' as const, scope: 'current-view' as const,
      document: { documentId: 'doc', generation: 'g2' }, profile: { id: 'generic', version: '1' },
    };
    const request = client.send('GET_INSIGHTS', { intent });
    const payload = {
      intent,
      provenance: { scope: 'current-view' as const, predicateApplied: false, coverage: 'complete' as const },
      categories: [{ label: 'message', count: 2 }],
      timeBuckets: [],
      processedRecords: '2',
      examinedRecords: '4',
      examinedBytes: '256',
      truncated: false,
      capacityReached: false,
      bucketWidthMs: 300_000,
    };

    expect(client.accept(message('INSIGHTS', 'unknown', 'g2', payload, 'reply'))).toBeUndefined();
    expect(client.accept(message('INSIGHTS', request.id, 'g2', payload, 'reply'))?.type).toBe('INSIGHTS');
    expect(client.hasPending('insights')).toBe(false);
  });

  it('accepts a correlated bounded problem page and completes its request', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const request = client.send('GET_PROBLEMS', { limit: 20 });
    const payload = {
      items: [{ code: 'BLANK_RECORD', message: 'blank', severity: 'warning' as const }],
      anchorOrdinal: '4',
      hasBefore: false,
      hasAfter: true,
      indexedRecords: '5',
      observedProblemRecords: '1',
      complete: false,
      scan: { examinedRecords: '5', examinedBytes: '20', cursorOrdinal: '4', direction: 'forward' as const, truncatedReason: 'byte_limit' as const },
    };

    expect(client.accept(message('PROBLEMS', request.id, 'g2', payload, 'reply'))?.type).toBe('PROBLEMS');
    expect(client.hasPending('problems')).toBe(false);
  });

  it('accepts a correlated Navigator Host readback and completes the handoff', () => {
    const client = new VsCodeMessageClient({ postMessage: () => undefined }, {
      documentId: 'doc',
      generation: 'g2',
    });
    const request = client.send('OPEN_SESSION_NAVIGATOR', {});
    const payload = {
      version: 1 as const,
      status: 'opened' as const,
      enabled: 'enabled' as const,
      authorization: 'granted' as const,
      authorizationReadback: 'confirmed' as const,
      action: 'focus-sessions' as const,
      targetDocumentId: 'doc',
      sourceId: 'source-1',
    };

    expect(client.accept(message('NAVIGATOR_STATUS', request.id, 'g2', payload, 'reply'))).toMatchObject({ type: 'NAVIGATOR_STATUS', payload });
    expect(client.hasPending('ready')).toBe(false);
  });
});
