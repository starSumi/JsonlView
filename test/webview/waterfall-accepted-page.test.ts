import { describe, expect, it } from 'vitest';
import type { DocumentSummary, ExtensionMessage, RowPage, RowProjection } from '../../src/shared/types';
import { createInitialState, toPersistedState, workspaceReducer, type WorkspaceState } from '../../src/webview/state';
import { acceptedWaterfallScope } from '../../src/webview/features/record-query/accepted-page';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import { readOperationsConfiguration } from '../../src/extension/operations-configuration';

const row = (ordinal: number, generation = 'g1'): RowProjection => ({ ref: { generation, ordinal: String(ordinal),
  byteStart: String(ordinal * 3), byteEndExclusive: String(ordinal * 3 + 2), contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' },
  cells: [], genericSummary: 'synthetic row' });
const summary = (generation = 'g1', epoch = 1): DocumentSummary => ({
  snapshot: { documentId: 'doc', generation, epoch, uri: 'file:///synthetic.jsonl', scheme: 'file', sizeBytes: '30',
    mtimeMs: 0, prefixFingerprint: 'synthetic', observedAt: '2026-01-01T00:00:00Z' },
  profileId: 'generic', profileVersion: '1', profileEpoch: 1, profileSuggestions: [], indexedBytes: '30',
  indexedRecords: '10', validRecords: '10', problemRecords: '0', indexingComplete: true });
const page = (rows: RowProjection[]): RowPage => ({ rows, columns: [], anchorOrdinal: rows[0]?.ref.ordinal ?? '0',
  hasBefore: false, hasAfter: false, indexedRecords: '10', totalRecords: '10' });
function message<T extends ExtensionMessage['type']>(type: T, payload: Extract<ExtensionMessage, { type: T }>['payload'],
  generation = 'g1', epoch = 1, requestId = 'request'): Extract<ExtensionMessage, { type: T }> {
  return { protocolVersion: 1, direction: 'host-to-webview', delivery: 'reply', documentId: 'doc', generation, epoch,
    type, requestId, payload } as Extract<ExtensionMessage, { type: T }>;
}
const receive = (state: WorkspaceState, value: ExtensionMessage) => workspaceReducer(state, { type: 'MESSAGE_RECEIVED', message: value });
function accepted(followMode = false): WorkspaceState {
  return receive(receive(createInitialState({ followMode }), message('OPENED', summary())), message('ROWS', page([row(0), row(1)])));
}

describe('accepted waterfall page identity', () => {
  it('settles an accepted Operations reply without replacing accepted rows or another pending request', () => {
    const first = accepted();
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g1', epoch: 1 });
    const request = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
    const rowsRequest = client.send('GET_ROWS', { limit: 20 });
    const pending = workspaceReducer(workspaceReducer(first, { type: 'REQUEST_SENT', request }),
      { type: 'REQUEST_SENT', request: rowsRequest });
    const payload = { version: 1 as const, snapshot: readOperationsConfiguration(() => undefined) };
    expect(client.accept(message('OPERATIONS_CONFIGURATION', payload, 'g1', 1, 'unrelated'))).toBeUndefined();
    const reply = client.accept(message('OPERATIONS_CONFIGURATION', payload, 'g1', 1, request.id));
    if (reply === undefined) throw new Error('Expected current correlated Operations reply');
    const next = receive(pending, reply);
    expect(next.pending.operations).toBeUndefined();
    expect(next.pending.rows).toBe(rowsRequest);
    expect(next.rows).toBe(first.rows);
    expect(next.page).toBe(first.page);
    expect(next.acceptedRowsRevision).toBe(first.acceptedRowsRevision);
    expect(next.acceptedRowsIdentity).toBe(first.acceptedRowsIdentity);
  });

  it('advances for every actually accepted same-generation replacement even without viewport navigation', () => {
    const first = accepted();
    const second = receive(first, message('ROWS', page([row(6), row(7)])));
    expect(first.acceptedRowsRevision).toBe(1); expect(second.acceptedRowsRevision).toBe(2);
    expect(second.viewportRevision).toBe(first.viewportRevision);
    expect(acceptedWaterfallScope(second, 'reader')?.acceptedRowsRevision).toBe(2);
    expect(acceptedWaterfallScope(second, 'another-reader')).not.toEqual(acceptedWaterfallScope(second, 'reader'));
    expect(toPersistedState(second)).not.toHaveProperty('acceptedRowsRevision');
    expect(toPersistedState(second)).not.toHaveProperty('acceptedRowsIdentity');
  });

  it('does not acquire a new revision from selection, detail, column changes, progress or preference broadcasts', () => {
    let state = accepted();
    state = workspaceReducer(state, { type: 'SELECT_ROW', ref: state.rows[1]!.ref });
    state = workspaceReducer(state, { type: 'SET_COLUMN_WIDTH', columnId: 'x', width: 80 });
    state = receive(state, message('INDEX_PROGRESS', { ...summary(), indexedRecords: '11' }));
    state = receive(state, message('DETAIL', { ref: state.rows[1]!.ref, rawPreview: '', rawComplete: true, problems: [] }));
    state = receive(state, message('WATERFALL_PREFERENCE', { preference: { version: 1, expanded: true }, revision: 9, persistence: 'saved' }));
    expect(state.acceptedRowsRevision).toBe(1);
  });

  it('leaves retained old-generation recovery rows without a current chart scope', () => {
    const first = accepted(true);
    const recovering = receive(first, message('OPENED', summary('g2', 2), 'g2', 2));
    expect(recovering.rows).toBe(first.rows);
    expect(recovering.summary?.snapshot.generation).toBe('g2');
    expect(recovering.acceptedRowsRevision).toBe(1);
    expect(acceptedWaterfallScope(recovering, 'reader')).toBeUndefined();
    const next = receive(recovering, message('ROWS', page([row(0, 'g2'), row(1, 'g2')]), 'g2', 2));
    expect(acceptedWaterfallScope(next, 'reader')).toMatchObject({ generation: 'g2', snapshotEpoch: 2, acceptedRowsRevision: 2 });
  });

  it('retires a retained page across same-generation profile or source epoch replacement', () => {
    const first = accepted();
    const profile = receive(first, message('PROFILE_CHANGED', { profileId: 'codex-rollout', profileVersion: '2', profileEpoch: 2, columns: [] }));
    expect(profile.acceptedRowsRevision).toBe(1);
    expect(acceptedWaterfallScope(profile, 'reader')).toBeUndefined();
    const epoch = receive(first, message('OPENED', summary('g1', 2), 'g1', 2));
    expect(acceptedWaterfallScope(epoch, 'reader')).toBeUndefined();
  });

  it('increments only after existing client correlation and document/generation/epoch fences accept ROWS', () => {
    let state = accepted();
    const client = new VsCodeMessageClient({ postMessage() {} }, { documentId: 'doc', generation: 'g1', epoch: 1 });
    const pending = client.send('GET_ROWS', { limit: 20 });
    const valid = message('ROWS', page([row(5)]), 'g1', 1, pending.id);
    const deliver = (value: unknown) => { const next = client.accept(value); if (next) state = receive(state, next); };
    deliver({ ...valid, generation: 'retired' }); deliver({ ...valid, documentId: 'other' }); deliver({ ...valid, epoch: 0 });
    expect(state.acceptedRowsRevision).toBe(1);
    deliver(valid); expect(state.acceptedRowsRevision).toBe(2);
    deliver(valid); expect(state.acceptedRowsRevision).toBe(2);
  });

  it('does not advance or build a scope on a destructively invalidated or exhausted owner', () => {
    const first = accepted();
    const invalid = receive(first, message('SOURCE_INVALIDATED', { reason: 'replace' }));
    expect(receive(invalid, message('ROWS', page([row(8)]))).acceptedRowsRevision).toBe(1);
    const exhausted = { ...first, acceptedRowsRevision: Number.MAX_SAFE_INTEGER };
    expect(receive(exhausted, message('ROWS', page([row(8)]))).rows).toBe(first.rows);
  });
});
