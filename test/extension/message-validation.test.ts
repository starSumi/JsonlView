import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../../src/shared/types';
import { validateWebviewRequest } from '../../src/extension/message-validation';

function envelope(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type,
    documentId: 'document',
    generation: 'generation',
    requestId: 'request',
    payload,
  };
}

const currentViewIntent = {
  version: 1,
  intentRevision: 3,
  dimension: 'eventKind',
  scope: 'current-view',
  document: { documentId: 'document', generation: 'generation', sourceEpoch: 2 },
  profile: { id: 'generic', version: '1' },
};

describe('webview message validation', () => {
  it('accepts exact Studio intake actions and refuses forged or oversized payloads', () => {
    const payload = { intakeProtocolVersion: 1, type: 'import-jsonl', text: '{"ok":true}\r\n' };
    expect(validateWebviewRequest(envelope('STUDIO_INTAKE', payload)).ok).toBe(true);
    expect(validateWebviewRequest(envelope('STUDIO_INTAKE', { ...payload, path: 'file:///forged.jsonl' })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('STUDIO_INTAKE', { ...payload, text: '界'.repeat(350_000) })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('STUDIO_INTAKE', { ...payload, type: 'grant-source' })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('STUDIO_CONNECT', {})).ok).toBe(true);
    expect(validateWebviewRequest(envelope('STUDIO_CONNECT', { authorized: true })).ok).toBe(false);
    expect(validateWebviewRequest({ ...envelope('STUDIO_INTAKE', payload), direction: 'host-to-webview' }).ok).toBe(false);
  });
  it('accepts a bounded rows request', () => {
    const result = validateWebviewRequest(envelope('GET_ROWS', { limit: 100 }));
    expect(result.ok).toBe(true);
  });

  it('accepts the maximum row page and rejects one row above it', () => {
    expect(validateWebviewRequest(envelope('GET_ROWS', { limit: 500 })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_ROWS', { limit: 501 })).ok).toBe(false);
  });

  it.each([
    ['GET_ROWS', 'Invalid or over-budget row scan allowance.'],
    ['GET_PROBLEMS', 'Invalid or over-budget problem scan allowance.'],
  ])('requires decimal byte budgets on the %s wire request', (type, error) => {
    expect(validateWebviewRequest(envelope(type, { limit: 1 })).ok).toBe(true);
    expect(validateWebviewRequest(envelope(type, { limit: 1, scanBudget: { maxExaminedBytes: '536870912' } })).ok).toBe(true);
    expect(validateWebviewRequest(envelope(type, { limit: 1, scanBudget: { maxExaminedBytes: 536_870_912n } })))
      .toEqual({ ok: false, error });
  });

  it('accepts an explicit row projection plan and rejects malformed plans', () => {
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 20,
      projection: { conversation: false, dataset: true },
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 20,
      projection: { conversation: 'false', dataset: true },
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 20,
      projection: { conversation: false },
    })).ok).toBe(false);
  });

  it('accepts the explicit Navigator focus action without a data payload', () => {
    expect(validateWebviewRequest(envelope('OPEN_SESSION_NAVIGATOR', {})).ok).toBe(true);
    expect(validateWebviewRequest(envelope('SAVE_PREVIEW_AS', {})).ok).toBe(true);
    expect(validateWebviewRequest(envelope('SAVE_PREVIEW_AS', { path: 'untrusted' })).ok).toBe(false);
  });

  it('accepts bounded diagnostic handoff actions and rejects oversized context', () => {
    expect(validateWebviewRequest(envelope('DIAGNOSE_ERROR', {
      code: 'REQUEST_FAILED',
      message: 'The bounded request failed.',
      action: 'explain',
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('DIAGNOSE_ERROR', {
      code: 'REQUEST_FAILED',
      message: 'The bounded request failed.',
      action: 'copy',
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('DIAGNOSE_ERROR', {
      code: 'REQUEST_FAILED',
      message: 'x'.repeat(513),
    })).ok).toBe(false);
  });

  it('rejects an empty Navigator request id like every other inbound request', () => {
    expect(validateWebviewRequest({ ...envelope('OPEN_SESSION_NAVIGATOR', {}), requestId: '' }).ok).toBe(false);
  });

  it('accepts nested record columns but rejects forged and oversized projections', () => {
    const path = { tokens: [{ kind: 'key', value: 'message' }, { kind: 'key', value: 'role' }] };
    const column = { id: JSON.stringify(path.tokens), label: '$.message.role', path, source: 'record' };
    expect(validateWebviewRequest(envelope('GET_ROWS', { limit: 20, columns: [column] })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 20,
      columns: [{ ...column, id: 'profile.status' }],
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 20,
      columns: [{ ...column, source: 'profile' }],
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 20,
      columns: Array.from({ length: 65 }, () => column),
    })).ok).toBe(false);
  });

  it('accepts only the two physical row-order preferences', () => {
    expect(validateWebviewRequest(envelope('SET_ROW_ORDER', { direction: 'desc' })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('SET_ROW_ORDER', { direction: 'random' })).ok).toBe(false);
  });

  it('accepts bounded sorted rows and rejects an offset without sort', () => {
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      sort: { columnId: 'status', direction: 'desc' },
      sortOffset: '100',
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      sortOffset: '100',
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      sort: { columnId: 'status', direction: 'asc' },
      sortOffset: '2000',
    })).ok).toBe(false);
  });

  it.each([
    ['__ordinal', 'asc'],
    ['__ordinal', 'desc'],
    ['$ordinal', 'asc'],
    ['$ordinal', 'desc'],
  ])('accepts physical ordinal %s %s pages beyond the field-sort window', (columnId, direction) => {
    for (const sortOffset of ['2000', '100000', '9007199254740993']) {
      expect(validateWebviewRequest(envelope('GET_ROWS', {
        limit: 100,
        sort: { columnId, direction },
        sortOffset,
      })).ok).toBe(true);
    }
  });

  it.each(['-1', '1.5', '02000', '2e3', 2000])(
    'rejects malformed physical ordinal offset %s',
    (sortOffset) => {
      expect(validateWebviewRequest(envelope('GET_ROWS', {
        limit: 100,
        sort: { columnId: '__ordinal', direction: 'desc' },
        sortOffset,
      })).ok).toBe(false);
    },
  );

  it('accepts bounded scan allowances and rejects unsafe combinations', () => {
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      predicate: { op: 'text_search', value: 'needle', caseSensitive: false },
      scanBudget: { maxExaminedRecords: 1000, maxExaminedBytes: '65536' },
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      scanBudget: { maxExaminedRecords: 0 },
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      scanBudget: { maxExaminedBytes: 'not-a-number' },
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      sort: { columnId: 'status', direction: 'asc' },
      anchorOrdinal: '10',
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      sort: { columnId: '__ordinal', direction: 'desc' },
      anchorOrdinal: '10',
      direction: 'backward',
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 100,
      sort: { columnId: '__ordinal', direction: 'desc' },
      sortOffset: '0',
      anchorOrdinal: '10',
      direction: 'backward',
    })).ok).toBe(false);
  });

  it('accepts profile text and presence predicates', () => {
    expect(validateWebviewRequest(envelope('GET_ROWS', {
      limit: 10,
      predicate: {
        op: 'and',
        args: [
          { op: 'profile_text', field: 'summary', cmp: 'contains', value: 'error', caseSensitive: false },
          { op: 'profile_exists', field: 'status' },
        ],
      },
    })).ok).toBe(true);
  });

  it('rejects an oversized page', () => {
    const result = validateWebviewRequest(envelope('GET_ROWS', { limit: 10_000 }));
    expect(result.ok).toBe(false);
  });

  it.each([
    ['compare.cmp', { op: 'compare', path: { tokens: [] }, cmp: ['eq'], value: 1 }],
    ['profile_field.cmp', { op: 'profile_field', field: 'status', cmp: ['eq'], value: 'ok' }],
    ['profile_text.cmp', { op: 'profile_text', field: 'summary', cmp: ['contains'], value: 'error', caseSensitive: false }],
    ['kind_is.kind', { op: 'kind_is', path: { tokens: [] }, kind: null }],
  ])('rejects non-string %s in rows and Insights predicates', (_field, predicate) => {
    const rows = validateWebviewRequest(envelope('GET_ROWS', { limit: 100, predicate }));
    const insights = validateWebviewRequest(envelope('GET_INSIGHTS', { intent: { ...currentViewIntent, predicate } }));
    expect([rows, insights]).toEqual([
      { ok: false, error: 'Invalid or over-budget query predicate.' },
      { ok: false, error: 'Invalid or over-budget analysis intent.' },
    ]);
  });

  it('keeps the maximum predicate depth and total node count at both request boundaries', () => {
    const leaf = { op: 'exists', path: { tokens: [] } };
    const nested = Array.from({ length: 16 }).reduce<unknown>((arg) => ({ op: 'not', arg }), leaf);
    const tree = (lastBranch: number) => ({
      op: 'and',
      args: [64, 64, 64, lastBranch].map(length => ({ op: 'or', args: Array.from({ length }, () => leaf) })),
    });
    for (const [predicate, ok] of [[nested, true], [{ op: 'not', arg: nested }, false], [tree(59), true], [tree(60), false]] as const) {
      expect(validateWebviewRequest(envelope('GET_ROWS', { limit: 100, predicate })).ok).toBe(ok);
      expect(validateWebviewRequest(envelope('GET_INSIGHTS', { intent: { ...currentViewIntent, predicate } })).ok).toBe(ok);
    }
  });

  it('keeps path token and predicate string limits', () => {
    const tokens = Array.from({ length: 32 }, () => ({ kind: 'key', value: 'x'.repeat(1024) }));
    const predicate = { op: 'compare', path: { tokens }, cmp: 'eq', value: 'x'.repeat(16 * 1024) };
    expect(validateWebviewRequest(envelope('GET_ROWS', { limit: 100, predicate })).ok).toBe(true);
    for (const overLimit of [
      { ...predicate, path: { tokens: [...tokens, tokens[0]] } },
      { ...predicate, path: { tokens: [{ kind: 'key', value: 'x'.repeat(1025) }] } },
      { ...predicate, value: predicate.value + 'x' },
    ]) {
      expect(validateWebviewRequest(envelope('GET_ROWS', { limit: 100, predicate: overLimit })).ok).toBe(false);
    }
  });

  it('accepts bounded insight requests and rejects unknown dimensions', () => {
    const intent = {
      ...currentViewIntent,
      predicate: { op: 'text_search' as const, value: 'error', caseSensitive: false },
    };
    expect(validateWebviewRequest(envelope('GET_INSIGHTS', {
      intent,
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_INSIGHTS', {
      intent: { ...intent, dimension: 'arbitrary' },
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_INSIGHTS', {
      intent: { ...intent, scope: 'whole-file' },
    })).ok).toBe(false);
    expect(validateWebviewRequest(envelope('GET_INSIGHTS', {
      intent: { ...currentViewIntent, scope: 'whole-file' },
    })).ok).toBe(true);
  });

  it('accepts bounded problem continuation and rejects an unsafe problem budget', () => {
    expect(validateWebviewRequest(envelope('GET_PROBLEMS', {
      limit: 50,
      anchorOrdinal: '1024',
      direction: 'forward',
      scanBudget: { maxExaminedRecords: 1000, maxExaminedBytes: '65536' },
    })).ok).toBe(true);
    expect(validateWebviewRequest(envelope('GET_PROBLEMS', {
      limit: 50,
      scanBudget: { maxExaminedRecords: 0 },
    })).ok).toBe(false);
  });
});
