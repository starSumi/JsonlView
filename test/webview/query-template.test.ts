import { describe, expect, it } from 'vitest';
import { parseQueryDsl } from '../../src/shared/query-parser';
import { compileDslQueryCondition } from '../../src/webview/features/record-query/query-condition';
import {
  QUERY_TEMPLATES, QUERY_TEMPLATE_SLOT_LIMIT, defaultQueryTemplateDraft,
  parseQueryTemplate, validateQueryTemplate,
} from '../../src/webview/features/record-query/query-template';

describe('selected fixed Query template input bounds', () => {
  it('offers exactly the four selected templates with literal-only slots', () => {
    expect(QUERY_TEMPLATES.map(({ id }) => id)).toEqual(['combined', 'text', 'type', 'role']);
    expect(QUERY_TEMPLATE_SLOT_LIMIT).toBe(512);
  });

  it.each(['text', 'type', 'role'] as const)('accepts the %s slot limit and rejects an extra character', (slot) => {
    const draft = defaultQueryTemplateDraft(slot);
    const atLimit = { ...draft, values: { ...draft.values, [slot]: 'a'.repeat(512) } };
    expect(parseQueryTemplate(atLimit).ok).toBe(true);
    const tooLong = { ...draft, values: { ...draft.values, [slot]: 'a'.repeat(513) } };
    expect(validateQueryTemplate(tooLong).ok).toBe(false);
    expect(parseQueryTemplate(tooLong).predicate).toBeUndefined();
  });

  it.each(['', ' ', '\n\t'])('rejects empty required literal values: %j', (value) => {
    for (const template of QUERY_TEMPLATES) {
      for (const slot of template.slots) {
        const draft = defaultQueryTemplateDraft(template.id);
        expect(parseQueryTemplate({ ...draft, values: { ...draft.values, [slot]: value } }).ok).toBe(false);
      }
    }
  });

  it('ignores unused values instead of treating hidden slots as query clauses', () => {
    const draft = defaultQueryTemplateDraft('text');
    const result = parseQueryTemplate({ ...draft, values: { text: 'error', role: '', type: 'x'.repeat(513) } });
    expect(result.ok).toBe(true);
    expect(result.query).toBe('text("error")');
    expect(result.predicate).toMatchObject({ op: 'text_search', value: 'error' });
  });

  it.each(['text("unterminated)', 'text("ok") and', '$.role =='])
    ('surfaces real parser diagnostics without a predicate for %j', (query) => {
      const parsed = parseQueryDsl(query);
      expect(parsed.ok).toBe(false);
      expect(parsed.predicate).toBeUndefined();
      expect(parsed.diagnostics.length).toBeGreaterThan(0);
      const compiled = compileDslQueryCondition({ query, filters: [], filterColumns: [] });
      expect(compiled.ok).toBe(false);
      expect(compiled.predicate).toBeUndefined();
      expect(compiled.diagnostics).toEqual(parsed.diagnostics);
    });
});
