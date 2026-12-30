import { QUERY_AST_LIMITS, QUERY_AST_SCHEMA, QUERY_AST_VERSION, type QueryAstNodeV1 } from './contracts/query-ast.js';
import { MCP_READ_PROFILE_IDS } from './profiles/mcp-visible-text.js';

const operators = {
  and: 'All expressions in args match.',
  or: 'Any expression in args matches.',
  not: 'Negate arg.',
  compare: 'Compare a field path with a typed scalar using eq, ne, lt, lte, gt, or gte.',
  contains: 'Test whether the field text contains value.',
  starts_with: 'Test a field text prefix.',
  ends_with: 'Test a field text suffix.',
  exists: 'Test whether a field path exists.',
  is_null: 'Test whether a field value is null.',
  kind_is: 'Test the JSON kind at a field path.',
  text_search: 'Search text, optionally restricted to field paths.',
  profile_field: 'Compare a semantic profile field with a typed scalar.',
  profile_text: 'Search text in a semantic profile field.',
  profile_exists: 'Test whether the profile exposes a semantic field.',
  profile_is_null: 'Test whether a semantic field is null.',
} satisfies Record<QueryAstNodeV1['op'], string>;

export const MCP_QUERY_GUIDE = Object.freeze({
  uri: 'jsonlview://guide/query-syntax',
  name: 'query-syntax',
  description: 'Query expression vocabulary, exact-file MCP profile IDs, and tool discovery.',
  mimeType: 'application/json',
  text: JSON.stringify({
    queryAst: {
      schema: QUERY_AST_SCHEMA,
      version: QUERY_AST_VERSION,
      operators,
      limits: QUERY_AST_LIMITS,
      example: { schema: QUERY_AST_SCHEMA, version: QUERY_AST_VERSION, predicate: {
        op: 'compare', path: { tokens: [{ kind: 'key', value: 'level' }] }, cmp: 'eq', value: 'error',
      } },
    },
    exactFileProfileIds: MCP_READ_PROFILE_IDS,
    usage: [
      'Call tools/list for the running server’s available tools and input schemas.',
      'QueryAstV1 describes internal query expressions. MCP tool calls use their advertised arguments, not the AST envelope.',
      'Use an opaque sourceId granted to this server. Reading this guide does not grant access to source data.',
      'Check result scope, partial status, and continuation before treating a response as complete.',
    ],
  }),
});
