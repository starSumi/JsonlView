import { describe, expect, it } from 'vitest';
import { buildRecordQueryRequest } from '../../src/webview/features/record-query/model';
import {
  captureRebuild, planEmptyRestore, planOpened,
  type PendingViewportIntent, type RestoreViewportIntent,
} from '../../src/webview/features/record-query/row-query-recovery-policy';

const session = { documentId: 'doc', generation: 'g1', epoch: 1 };
const nextSession = { ...session, generation: 'g2', epoch: 2 };
const query = '$.role == "assistant"';

function pending(mode: 'text' | 'template'): PendingViewportIntent {
  return { ...session, requestId: 'issued', query, queryMode: mode,
    options: { queryMode: mode, anchorOrdinal: '899', direction: 'forward' },
    preserveOnRebuild: true, restoreAfterRebuild: false };
}

function rebuild(mode: 'text' | 'template') {
  return captureRebuild({ session, query, queryMode: mode, followMode: false, pageText: '10', pageSize: 100,
    pending: pending(mode), viewport: { ...session, query, queryMode: mode, firstVisibleOrdinal: '900' } });
}

describe('Query replay retains the issued interpretation', () => {
  it.each(['text', 'template'] as const)('carries issued %s mode through rebuild into a real bounded request', (mode) => {
    const captured = rebuild(mode);
    const decision = planOpened({ opened: nextSession, firstOpenedSession: false, snapshotChanged: true,
      query, queryMode: mode, followMode: false, pageText: '10', pageSize: 100,
      rebuild: { ...captured, requestId: 'rebuild' } });
    expect(decision.kind).toBe('restore');
    if (decision.kind !== 'restore') throw new Error('Expected a rebuild request');
    expect(decision.options.queryMode).toBe(mode);
    expect(decision.restore?.queryMode).toBe(mode);
    const replayMode = decision.options.queryMode;
    if (replayMode === undefined) throw new Error('Expected the issued replay mode');
    const request = buildRecordQueryRequest({ query, queryMode: replayMode,
      limit: 100, filterColumns: [], filters: [] });
    expect(request.limit).toBe(100);
    expect(request.scanBudget).toBeDefined();
    expect(request.predicate).toMatchObject(mode === 'template'
      ? { op: 'compare', cmp: 'eq', value: 'assistant' }
      : { op: 'text_search', value: query });
  });

  it('uses the issued pending mode instead of the previous viewport interpretation', () => {
    const captured = captureRebuild({ session, query, queryMode: 'template', followMode: false,
      pageText: '10', pageSize: 100, pending: pending('template'),
      viewport: { ...session, query, queryMode: 'text', firstVisibleOrdinal: '200' } });
    expect(captured.options).toMatchObject({ queryMode: 'template', anchorOrdinal: '899', direction: 'forward' });
    expect(captured.firstVisibleOrdinal).toBeUndefined();
  });

  it('preserves the template mode through index waiting and one empty-page retry', () => {
    const restore: RestoreViewportIntent = { ...nextSession, query, queryMode: 'template', requestId: 'rows',
      firstVisibleOrdinal: '900', pageText: '10', phase: 'initial',
      requestedOptions: { anchorOrdinal: '899', direction: 'forward', queryMode: 'template' } };
    const input = { restore, session: nextSession, query, queryMode: 'template' as const,
      followMode: false, invalidated: false, pageSize: 100, indexingComplete: false };
    const waiting = planEmptyRestore(input);
    expect(waiting.kind).toBe('wait-index');
    if (waiting.kind !== 'wait-index') throw new Error('Expected indexing wait');
    expect(waiting.restore.queryMode).toBe('template');
    const retried = planEmptyRestore({ ...input, restore: waiting.restore, indexingComplete: true, totalRecords: '250' });
    expect(retried.kind).toBe('retry');
    if (retried.kind !== 'retry') throw new Error('Expected bounded retry');
    expect(retried.options.queryMode).toBe('template');
    expect(retried.restore.queryMode).toBe('template');
    expect(planEmptyRestore({ ...input, restore: retried.restore, indexingComplete: true, totalRecords: '250' }))
      .toEqual({ kind: 'stop' });
    expect(restore.phase).toBe('initial');
    expect(restore.queryMode).toBe('template');
  });

  it('stops a retired-owner or changed-mode retry instead of reinterpreting its DSL as text', () => {
    const restore: RestoreViewportIntent = { ...session, query, queryMode: 'template', requestId: 'rows',
      firstVisibleOrdinal: '900', pageText: '10', phase: 'initial' };
    const input = { restore, session, query, queryMode: 'template' as const,
      followMode: false, invalidated: false, pageSize: 100, indexingComplete: true, totalRecords: '250' };
    expect(planEmptyRestore({ ...input, queryMode: 'text' })).toEqual({ kind: 'stop' });
    expect(planEmptyRestore({ ...input, session: nextSession })).toEqual({ kind: 'stop' });
    expect(restore.queryMode).toBe('template');
  });
});
