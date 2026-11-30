import { describe, expect, it } from 'vitest';
import type { RowFilter } from '../../src/shared/types';
import { addQueryHistory, MAX_QUERY_HISTORY_ENTRIES } from '../../src/webview/features/record-query/query-history';
import { createInitialState, toPersistedState } from '../../src/webview/state';
import { parseQueryDsl } from '../../src/shared/query-parser';
import { defaultQueryTemplateDraft, serializeQueryTemplate } from '../../src/webview/features/record-query/query-template';

const statusFilter: RowFilter = { columnId: 'status', source: 'profile', operator: 'eq', value: 'ready' };

describe('session query history', () => {
  it('distinguishes literal and template interpretations of the same query string', () => {
    const query = '$.role == "assistant"';
    const literal = addQueryHistory([], query, [], 'text');
    const both = addQueryHistory(literal, query, [], 'template');
    expect(both).toHaveLength(2);
    expect(both.map(entry => entry.queryMode)).toEqual(['template', 'text']);
    expect(both[0]?.query).toBe(query);
    expect(both[0]?.id).not.toBe(both[1]?.id);
    const repeated = addQueryHistory(both, query, [], 'template');
    expect(repeated).toHaveLength(2);
    expect(repeated[0]).toEqual(both[0]);
  });

  it('rejects invalid saved templates without changing prior session history', () => {
    const history = addQueryHistory([], 'accepted literal', []);
    for (const query of ['text("")', 'text("unterminated)', 'SELECT * FROM records', `text("${'x'.repeat(513)}")`]) {
      expect(addQueryHistory(history, query, [statusFilter], 'template')).toBe(history);
    }
  });

  it('round-trips escaped template literals without trimming or truncating their values', () => {
    const value = '  quote " and newline\n and slash \\  ';
    const query = `text(${JSON.stringify(value)})`;
    const history = addQueryHistory([], query, [], 'template');
    expect(history[0]?.query).toBe(query);
    expect(history[0]?.queryMode).toBe('template');
  });

  it('keeps a valid escaped combined template beyond the text-history limit intact and parseable', () => {
    const text = 'a'.repeat(509) + '"\\\n';
    const role = 'r'.repeat(510) + '"\\';
    const draft = { ...defaultQueryTemplateDraft('combined'), values: { text, role, type: '' } };
    const query = serializeQueryTemplate(draft);
    expect(text).toHaveLength(512);
    expect(role).toHaveLength(512);
    expect(query.length).toBeGreaterThan(1_024);
    const history = addQueryHistory([], query, [], 'template');
    expect(history).toHaveLength(1);
    expect(history[0]?.query).toBe(query);
    expect(history[0]?.queryMode).toBe('template');
    const restored = parseQueryDsl(history[0]?.query ?? '');
    expect(restored).toMatchObject({ ok: true, predicate: { op: 'and', args: [
      { op: 'text_search', value: text }, { op: 'compare', cmp: 'eq', value: role },
    ] } });
  });

  it('omits escape-heavy template entries over the total byte budget without truncating history', () => {
    const current = addQueryHistory([], 'accepted query', []);
    const before = structuredClone(current);
    const value = '\\'.repeat(512);
    const query = serializeQueryTemplate({ ...defaultQueryTemplateDraft('combined'),
      values: { text: value, role: value, type: '' } });
    expect(query.length).toBeLessThanOrEqual(4_096);
    expect(parseQueryDsl(query).ok).toBe(true);
    // Even the encoded query alone exceeds the full entry budget after JSON escaping.
    expect(new TextEncoder().encode(JSON.stringify(query)).byteLength).toBeGreaterThan(4_096);
    expect(addQueryHistory(current, query, [], 'template')).toBe(current);
    expect(current).toEqual(before);
  });

  it('uses UTF-8 bytes for the total template-and-filter budget rather than character count', () => {
    const current = addQueryHistory([], 'accepted query', []);
    const before = structuredClone(current);
    const value = '界'.repeat(512);
    const query = serializeQueryTemplate({ ...defaultQueryTemplateDraft('combined'),
      values: { text: value, role: value, type: '' } });
    const filters = [{ ...statusFilter, value }];
    const lowerBound = JSON.stringify({ query, filters });
    expect(lowerBound.length).toBeLessThan(4_096);
    expect(new TextEncoder().encode(lowerBound).byteLength).toBeGreaterThan(4_096);
    expect(parseQueryDsl(query).ok).toBe(true);
    expect(addQueryHistory(current, query, filters, 'template')).toBe(current);
    expect(current).toEqual(before);
  });

  it('omits over-limit raw template input and preserves the default text interpretation', () => {
    const current = addQueryHistory([], 'accepted query', []);
    const before = structuredClone(current);
    const tooLong = 'text("error")' + ' '.repeat(4_096);
    expect(addQueryHistory(current, tooLong, [], 'template')).toBe(current);
    expect(current).toEqual(before);
    const ordinary = addQueryHistory([], '$.role == "assistant"', []);
    expect(ordinary[0]?.query).toBe('$.role == "assistant"');
    expect(ordinary[0]?.queryMode).toBe('text');
  });

  it('skips empty entries and keeps newest entries first with a hard cap', () => {
    let history = addQueryHistory([], '', []);
    expect(history).toEqual([]);
    for (let index = 0; index < MAX_QUERY_HISTORY_ENTRIES + 3; index += 1) {
      history = addQueryHistory(history, `query-${index}`, []);
    }
    expect(history).toHaveLength(MAX_QUERY_HISTORY_ENTRIES);
    expect(history[0]?.query).toBe('query-12');
    expect(history.at(-1)?.query).toBe('query-3');
  });

  it('deduplicates by canonical query and bounded filters without time-based ids', () => {
    const first = addQueryHistory([], ' status ', [statusFilter]);
    const duplicate = addQueryHistory(first, ' status ', [{ ...statusFilter }]);
    expect(duplicate).toHaveLength(1);
    expect(duplicate[0]).toEqual(first[0]);
    expect(duplicate[0]?.id).toMatch(/^[0-9a-f]{8}$/u);
  });

  it('canonicalizes filter order without locale-sensitive comparison', () => {
    const otherFilter: RowFilter = { columnId: 'actor', source: 'record', operator: 'contains', value: 'agent' };
    const first = addQueryHistory([], 'query', [statusFilter, otherFilter]);
    const reordered = addQueryHistory(first, 'query', [otherFilter, statusFilter]);
    expect(reordered).toHaveLength(1);
    expect(reordered[0]).toEqual(first[0]);
  });

  it('keeps the history session-local and applies byte/field budgets', () => {
    const entry = addQueryHistory([], 'x'.repeat(2_000), [{
      ...statusFilter,
      path: { tokens: [{ kind: 'key', value: 'a'.repeat(1_000) }] },
    }]);
    expect(entry).toHaveLength(1);
    expect(entry[0]?.query).toHaveLength(1_024);
    expect(entry[0]?.filters[0]?.path?.tokens[0]?.value).toHaveLength(256);
    expect(JSON.stringify(entry)).not.toContain('vscode.setState');
  });

  it('does not add the session history to the persisted workspace contract', () => {
    const persisted = toPersistedState(createInitialState());
    expect(Object.keys(persisted)).not.toContain('queryHistory');
    expect(Object.keys(persisted)).not.toContain('history');
  });
});
