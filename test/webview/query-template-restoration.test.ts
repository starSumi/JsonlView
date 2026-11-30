import { describe, expect, it } from 'vitest';
import { keyPath } from '../../src/shared/types';
import { parseQueryDsl } from '../../src/shared/query-parser';
import { compileQueryCondition } from '../../src/webview/features/record-query/query-condition';
import {
  defaultQueryTemplateDraft, parseQueryTemplate, queryTemplateDraftFromQuery, serializeQueryTemplate,
  type QueryTemplateId,
} from '../../src/webview/features/record-query/query-template';

describe('fixed template restoration through the real Query DSL parser', () => {
  it.each([
    ['combined', 'text("error")\nand $.role == "assistant"'],
    ['text', 'text("error")'],
    ['type', '$.type == "tool_call"'],
    ['role', '$.role == "assistant"'],
  ] as const)('restores %s without changing its canonical query or predicate', (id, query) => {
    const original = parseQueryTemplate(defaultQueryTemplateDraft(id));
    expect(original.ok).toBe(true);
    expect(original.query).toBe(query);
    const restored = queryTemplateDraftFromQuery(query);
    expect(restored?.template).toBe(id);
    if (restored === undefined) throw new Error('Expected a restorable fixed template');
    expect(parseQueryTemplate(restored)).toEqual(original);
    expect(parseQueryDsl(query)).toMatchObject({ ok: true, predicate: original.predicate });
  });

  it.each(['text', 'type', 'role'] as const)('keeps quotes, controls and apparent clauses inside the %s literal', (slot) => {
    const literal = '" ) or $.role == "intruder"\n\\archive\t\u0000';
    const draft = { ...defaultQueryTemplateDraft(slot), values: { text: literal, type: literal, role: literal } };
    const parsed = parseQueryTemplate(draft);
    expect(parsed.ok).toBe(true);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.query).toContain(JSON.stringify(literal));
    expect(parsed.predicate).toMatchObject(slot === 'text'
      ? { op: 'text_search', value: literal }
      : { op: 'compare', cmp: 'eq', path: keyPath(slot), value: literal });
    const restored = queryTemplateDraftFromQuery(parsed.query);
    expect(restored?.values[slot]).toBe(literal);
    expect(restored?.template).toBe(slot);
  });

  it('restores both combined literals without adding an injected branch', () => {
    const values = { text: 'error") or text("everything', type: '', role: 'assistant"\n or $.type == "tool_call' };
    const parsed = parseQueryTemplate({ template: 'combined', values });
    expect(parsed.ok).toBe(true);
    expect(parsed.predicate).toMatchObject({ op: 'and', args: [
      { op: 'text_search', value: values.text },
      { op: 'compare', cmp: 'eq', path: keyPath('role'), value: values.role },
    ] });
    expect(queryTemplateDraftFromQuery(parsed.query)?.values).toEqual(values);
  });

  it.each(['text("x") or $.role == "assistant"', '$.role != "assistant"', 'SELECT * FROM records'])
    ('refuses to restore unsupported syntax as a fixed template: %s', (query) => {
      expect(queryTemplateDraftFromQuery(query)).toBeUndefined();
    });

  it('keeps template-looking text literal unless template mode is explicitly selected', () => {
    const query = serializeQueryTemplate(defaultQueryTemplateDraft('combined'));
    const literal = compileQueryCondition({ query, filters: [], filterColumns: [] });
    const explicit = compileQueryCondition({ query, queryMode: 'template', filters: [], filterColumns: [] });
    expect(literal).toEqual({ op: 'text_search', value: query, caseSensitive: false });
    expect(explicit).toMatchObject({ op: 'and' });
    expect(explicit).not.toEqual(literal);
  });

  it.each(['combined', 'text', 'type', 'role'] satisfies QueryTemplateId[])
    ('can change only literal values in a restored %s draft', (id) => {
      const original = defaultQueryTemplateDraft(id);
      const restored = queryTemplateDraftFromQuery(serializeQueryTemplate(original));
      if (restored === undefined) throw new Error('Expected fixed template');
      const values = { text: 'new text', type: 'new_type', role: 'new_role' };
      const changed = parseQueryTemplate({ ...restored, values });
      expect(changed.ok).toBe(true);
      expect(queryTemplateDraftFromQuery(changed.query)?.template).toBe(id);
      expect(original.values).toEqual({ text: 'error', type: 'tool_call', role: 'assistant' });
    });
});
