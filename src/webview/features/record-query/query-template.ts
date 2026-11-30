import type { Predicate } from '@shared/types';
import { parseQueryDsl, type QueryDiagnostic } from '@shared/query-parser';

export type QueryTemplateId = 'combined' | 'text' | 'type' | 'role';
export type QueryTemplateSlot = 'text' | 'type' | 'role';

export interface QueryTemplateDraft {
  readonly template: QueryTemplateId;
  readonly values: Readonly<Record<QueryTemplateSlot, string>>;
}

export interface QueryTemplateDefinition {
  readonly id: QueryTemplateId;
  readonly label: string;
  readonly slots: readonly QueryTemplateSlot[];
  readonly clauses: readonly ({ readonly kind: 'text'; readonly slot: 'text' }
    | { readonly kind: 'field'; readonly field: 'type' | 'role'; readonly slot: 'type' | 'role' })[];
}

export const QUERY_TEMPLATE_SLOT_LIMIT = 512;

export const QUERY_TEMPLATES: readonly QueryTemplateDefinition[] = [
  { id: 'combined', label: 'Errors + Assistant', slots: ['text', 'role'],
    clauses: [{ kind: 'text', slot: 'text' }, { kind: 'field', field: 'role', slot: 'role' }] },
  { id: 'text', label: 'Errors', slots: ['text'], clauses: [{ kind: 'text', slot: 'text' }] },
  { id: 'type', label: 'Tool calls', slots: ['type'], clauses: [{ kind: 'field', field: 'type', slot: 'type' }] },
  { id: 'role', label: 'Assistant', slots: ['role'], clauses: [{ kind: 'field', field: 'role', slot: 'role' }] },
];

const TEMPLATE_BY_ID = new Map(QUERY_TEMPLATES.map((template) => [template.id, template]));

export interface QueryTemplateValidation {
  readonly ok: boolean;
  readonly error?: string;
  readonly diagnostics: readonly QueryDiagnostic[];
}

export interface QueryTemplateParseResult extends QueryTemplateValidation {
  readonly query: string;
  readonly predicate?: Predicate | undefined;
}

export function defaultQueryTemplateDraft(template: QueryTemplateId = 'combined'): QueryTemplateDraft {
  return {
    template,
    values: { text: 'error', type: 'tool_call', role: 'assistant' },
  };
}

export function serializeQueryTemplate(draft: QueryTemplateDraft): string {
  const definition = TEMPLATE_BY_ID.get(draft.template);
  if (definition === undefined) return '';
  return definition.clauses.map((clause, index) => {
    const value = JSON.stringify(draft.values[clause.slot]);
    const expression = clause.kind === 'text' ? `text(${value})` : `$.${clause.field} == ${value}`;
    return index === 0 ? expression : `and ${expression}`;
  }).join('\n');
}

export function validateQueryTemplate(draft: QueryTemplateDraft): QueryTemplateValidation {
  const definition = TEMPLATE_BY_ID.get(draft.template);
  if (definition === undefined) return { ok: false, error: 'Choose a supported query template.', diagnostics: [] };
  for (const slot of definition.slots) {
    const value = draft.values[slot];
    if (value.trim().length === 0) return { ok: false, error: `${slotLabel(slot)} cannot be empty.`, diagnostics: [] };
    if (value.length > QUERY_TEMPLATE_SLOT_LIMIT) {
      return { ok: false, error: `${slotLabel(slot)} must be ${QUERY_TEMPLATE_SLOT_LIMIT} characters or fewer.`, diagnostics: [] };
    }
  }
  const parsed = parseQueryDsl(serializeQueryTemplate(draft));
  return parsed.ok ? { ok: true, diagnostics: [] }
    : { ok: false, error: parsed.diagnostics[0]?.message ?? 'The template could not be parsed.', diagnostics: parsed.diagnostics };
}

export function parseQueryTemplate(draft: QueryTemplateDraft): QueryTemplateParseResult {
  const query = serializeQueryTemplate(draft);
  const validation = validateQueryTemplate(draft);
  if (!validation.ok) return { ...validation, query };
  const parsed = parseQueryDsl(query);
  return parsed.ok
    ? { ok: true, diagnostics: [], query, predicate: parsed.predicate }
    : { ok: false, error: parsed.diagnostics[0]?.message ?? 'The template could not be parsed.',
      diagnostics: parsed.diagnostics, query };
}

export function queryTemplateDraftFromQuery(query: string): QueryTemplateDraft | undefined {
  const parsed = parseQueryDsl(query);
  if (!parsed.ok) return undefined;
  const clauses = parsed.predicate?.op === 'and' ? parsed.predicate.args : parsed.predicate === undefined ? [] : [parsed.predicate];
  for (const definition of QUERY_TEMPLATES) {
    if (clauses.length !== definition.clauses.length) continue;
    const values: Record<QueryTemplateSlot, string> = { text: '', type: '', role: '' };
    const matched = definition.clauses.every((expected, index) => {
      const clause = clauses[index];
      if (clause === undefined) return false;
      if (expected.kind === 'text') {
        if (clause.op !== 'text_search' || clause.paths !== undefined) return false;
        values.text = clause.value;
        return true;
      }
      if (clause.op !== 'compare' || clause.cmp !== 'eq' || typeof clause.value !== 'string'
        || clause.path.tokens.length !== 1 || clause.path.tokens[0]?.kind !== 'key'
        || clause.path.tokens[0].value !== expected.field) return false;
      values[expected.slot] = clause.value;
      return true;
    });
    if (matched) return { template: definition.id, values };
  }
  return undefined;
}

export function queryTemplatePredicate(query: string): Predicate | undefined {
  const draft = queryTemplateDraftFromQuery(query);
  if (draft === undefined) return undefined;
  return parseQueryTemplate(draft).predicate;
}

function slotLabel(slot: QueryTemplateSlot): string {
  return slot === 'text' ? 'Text value' : slot === 'type' ? 'Record type' : 'Role';
}
