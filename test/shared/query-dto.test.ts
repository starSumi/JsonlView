import { describe, expect, it } from 'vitest';
import {
  isQueryRequestDtoV1,
  isQuerySettlementDtoV1,
  parseQueryRequestDtoV1,
  parseQuerySettlementDtoV1,
  serializeQueryRequestDtoV1,
  serializeQuerySettlementDtoV1,
  QUERY_DTO_SCHEMA,
  QUERY_DTO_LIMITS,
  type QueryRequestDtoV1,
} from '../../src/shared/query-dto';
import {
  isQueryRequestDtoV1 as isMcpQueryRequest,
  QUERY_DTO_LIMITS as MCP_QUERY_DTO_LIMITS,
} from '../../packages/mcp-server/src/contracts/query-dto.js';
import {
  assertRecordPageRequest,
  RECORD_PAGE_MAX_LIMIT,
  RECORD_PAGE_MAX_RESULT_BYTES,
  RecordPageRequestError,
} from '../../src/application/ports/record-page-reader';
import { assertProblemPageRequest, ProblemPageRequestError } from '../../src/application/ports/problem-page-reader';
import { RECORD_PAGE_LIMITS } from '../../src/shared/record-page-limits';
import {
  assertRecordPageRequest as assertMcpRecordPageRequest,
  RecordPageRequestError as McpRecordPageRequestError,
} from '../../packages/mcp-server/src/contracts/record-page-reader.js';

function request(overrides: Partial<QueryRequestDtoV1> = {}): QueryRequestDtoV1 {
  const requestId = 'query-1';
  return {
    schema: QUERY_DTO_SCHEMA,
    version: 1,
    requestId,
    source: { sourceId: 'source-1', documentId: 'doc-1', generation: 'generation-1', epoch: 3 },
    ast: { schema: 'jsonlview.query-ast.v1', version: 1 },
    cursor: {},
    budget: { limit: 100, maxBytes: '1048576', deadlineEpochMs: Date.now() + 5_000 },
    cancellation: { requestId },
    ...overrides,
  };
}

describe('versioned query DTO', () => {
  it('shares record page row and returned-byte ceilings across product boundaries', () => {
    expect(RECORD_PAGE_LIMITS.maxRowsPerPage).toBe(500);
    expect(RECORD_PAGE_LIMITS.maxReturnedBytes).toBe(512n * 1024n * 1024n);
    expect(RECORD_PAGE_MAX_LIMIT).toBe(RECORD_PAGE_LIMITS.maxRowsPerPage);
    expect(RECORD_PAGE_MAX_RESULT_BYTES).toBe(RECORD_PAGE_LIMITS.maxReturnedBytes);
    expect(QUERY_DTO_LIMITS.maxLimit).toBe(RECORD_PAGE_LIMITS.maxRowsPerPage);
    expect(MCP_QUERY_DTO_LIMITS.maxLimit).toBe(RECORD_PAGE_LIMITS.maxRowsPerPage);
    expect(QUERY_DTO_LIMITS.maxBytes).toBe(Number(RECORD_PAGE_LIMITS.maxReturnedBytes));
    expect(MCP_QUERY_DTO_LIMITS.maxBytes).toBe(Number(RECORD_PAGE_LIMITS.maxReturnedBytes));
  });

  it('accepts the exact returned-byte ceiling and rejects one byte above in both DTOs', () => {
    const maximum = String(RECORD_PAGE_LIMITS.maxReturnedBytes);
    const overMaximum = String(RECORD_PAGE_LIMITS.maxReturnedBytes + 1n);
    const atLimit = request({ budget: { limit: 1, maxBytes: maximum, deadlineEpochMs: Date.now() + 5_000 } });
    const aboveLimit = request({ budget: { limit: 1, maxBytes: overMaximum, deadlineEpochMs: Date.now() + 5_000 } });

    expect(isQueryRequestDtoV1(atLimit)).toBe(true);
    expect(isMcpQueryRequest(atLimit)).toBe(true);
    expect(isQueryRequestDtoV1(aboveLimit)).toBe(false);
    expect(isMcpQueryRequest(aboveLimit)).toBe(false);
  });

  it('accepts the maximum query page and rejects one row above in both DTOs', () => {
    const atLimit = request({ budget: { limit: RECORD_PAGE_LIMITS.maxRowsPerPage, maxBytes: '1048576', deadlineEpochMs: Date.now() + 5_000 } });
    const aboveLimit = request({ budget: { limit: RECORD_PAGE_LIMITS.maxRowsPerPage + 1, maxBytes: '1048576', deadlineEpochMs: Date.now() + 5_000 } });

    expect(isQueryRequestDtoV1(atLimit)).toBe(true);
    expect(isMcpQueryRequest(atLimit)).toBe(true);
    expect(isQueryRequestDtoV1(aboveLimit)).toBe(false);
    expect(isMcpQueryRequest(aboveLimit)).toBe(false);
  });

  it('enforces the returned-byte ceiling at application and MCP record-page boundaries', () => {
    const maximum = String(RECORD_PAGE_LIMITS.maxReturnedBytes);
    const overMaximum = String(RECORD_PAGE_LIMITS.maxReturnedBytes + 1n);
    const atLimit = { limit: 1, maxReturnedBytes: maximum };
    const aboveLimit = { limit: 1, maxReturnedBytes: overMaximum };

    expect(() => assertRecordPageRequest({ limit: RECORD_PAGE_LIMITS.maxRowsPerPage })).not.toThrow();
    expect(() => assertMcpRecordPageRequest({ limit: RECORD_PAGE_LIMITS.maxRowsPerPage })).not.toThrow();
    expect(() => assertRecordPageRequest({ limit: RECORD_PAGE_LIMITS.maxRowsPerPage + 1 })).toThrow(RecordPageRequestError);
    expect(() => assertMcpRecordPageRequest({ limit: RECORD_PAGE_LIMITS.maxRowsPerPage + 1 })).toThrow(McpRecordPageRequestError);
    expect(() => assertRecordPageRequest(atLimit)).not.toThrow();
    expect(() => assertMcpRecordPageRequest(atLimit)).not.toThrow();
    expect(() => assertRecordPageRequest(aboveLimit)).toThrow(RecordPageRequestError);
    expect(() => assertMcpRecordPageRequest(aboveLimit)).toThrow(McpRecordPageRequestError);
  });

  it('keeps the same scan ceilings and mandatory deadline in both query DTOs', () => {
    const budget = { limit: 1, maxBytes: '1', deadlineEpochMs: 61_000 };
    for (const validate of [isQueryRequestDtoV1, isMcpQueryRequest]) {
      expect(validate(request({ budget }), 1_000)).toBe(true);
      expect(validate(request({ budget: { ...budget, maxExaminedRecords: 1_000_000, maxExaminedBytes: '536870912' } }), 1_000))
        .toBe(true);
      for (const overrides of [
        { deadlineEpochMs: undefined },
        { deadlineEpochMs: 61_001 },
        { maxExaminedRecords: 1_000_001 },
        { maxExaminedBytes: '536870913' },
        { maxExaminedBytes: 1n },
      ]) {
        expect(validate({ ...request(), budget: { ...budget, ...overrides } }, 1_000)).toBe(false);
      }
    }
  });

  it('round-trips bounded request identity, AST, cursor, budget, and cancellation', () => {
    const value = request({
      ast: {
        schema: 'jsonlview.query-ast.v1',
        version: 1,
        predicate: { op: 'text_search', value: 'needle', caseSensitive: false },
      },
      cursor: { anchorOrdinal: '12', direction: 'forward' },
      budget: {
        limit: 20,
        maxBytes: '4096',
        maxExaminedRecords: 1000,
        maxExaminedBytes: '32768',
        deadlineEpochMs: Date.now() + 5_000,
      },
    });
    const now = Date.now();
    expect(isQueryRequestDtoV1(value, now)).toBe(true);
    expect(parseQueryRequestDtoV1(serializeQueryRequestDtoV1(value, now), now)).toEqual(value);
  });

  it('accepts only status-consistent settlements and round-trips them', () => {
    const source = request().source;
    const truncated = {
      schema: QUERY_DTO_SCHEMA,
      version: 1 as const,
      source,
      requestId: 'query-1',
      status: 'truncated' as const,
      truncation: { reason: 'byte_limit' as const, nextOrdinal: '14' },
    };
    expect(isQuerySettlementDtoV1(truncated)).toBe(true);
    expect(parseQuerySettlementDtoV1(serializeQuerySettlementDtoV1(truncated))).toEqual(truncated);
    expect(isQuerySettlementDtoV1({ ...truncated, truncation: undefined })).toBe(false);
    expect(isQuerySettlementDtoV1({
      ...truncated,
      status: 'completed',
    })).toBe(false);
    expect(isQuerySettlementDtoV1({
      ...truncated,
      status: 'cancelled',
      truncation: undefined,
      error: { code: 'io-failed', recoverable: true },
    })).toBe(false);
    expect(isQuerySettlementDtoV1({
      ...truncated,
      status: 'failed',
      truncation: undefined,
      error: { code: 'io-failed', recoverable: true },
    })).toBe(true);
    expect(isQuerySettlementDtoV1({
      ...truncated,
      status: 'failed',
      truncation: undefined,
      error: { code: 'cancelled', recoverable: true },
    })).toBe(false);
    expect(parseQuerySettlementDtoV1('{"schema":"jsonlview.query-dto.v1"}')).toBeUndefined();
  });

  it('rejects source paths, mismatched cancellation, invalid budgets, and malformed JSON', () => {
    expect(isQueryRequestDtoV1(request({
      source: { sourceId: 'source-1', documentId: 'doc-1', generation: 'g', path: 'C:/secret.jsonl' } as never,
    }))).toBe(false);
    expect(isQueryRequestDtoV1({ ...request(), path: 'C:/secret.jsonl' })).toBe(false);
    expect(isQueryRequestDtoV1(request({ cancellation: { requestId: 'other-request' } }))).toBe(false);
    expect(isQueryRequestDtoV1(request({
      budget: { limit: 0, maxBytes: '1', deadlineEpochMs: Date.now() + 1_000 },
    }))).toBe(false);
    expect(isQueryRequestDtoV1(request({
      budget: { limit: 1, maxBytes: '1', deadlineEpochMs: 1_000 },
    }), 2_000)).toBe(true);
    expect(isQueryRequestDtoV1(request({
      budget: { limit: 1, maxBytes: '1', deadlineEpochMs: 62_001 },
    }), 2_000)).toBe(false);
    expect(isQueryRequestDtoV1(request({
      cursor: { sort: { columnId: 'status', direction: 'asc' }, sortOffset: '2040' },
      budget: { limit: 20, maxBytes: '1', deadlineEpochMs: Date.now() + 1_000 },
    }))).toBe(false);
    expect(isQueryRequestDtoV1(request({
      cursor: {
        anchorOrdinal: '10',
        direction: 'backward',
        sort: { columnId: 'status', direction: 'asc' },
      },
    }))).toBe(false);
    expect(parseQueryRequestDtoV1('{"schema":"jsonlview.query-dto.v1"}')).toBeUndefined();
    expect(() => serializeQueryRequestDtoV1(request({ requestId: '' }))).toThrow(TypeError);
  });
});

describe('application scan budget contracts', () => {
  it.each([
    [assertRecordPageRequest, RecordPageRequestError, 'Record'],
    [assertMcpRecordPageRequest, McpRecordPageRequestError, 'Record'],
    [assertProblemPageRequest, ProblemPageRequestError, 'Problem'],
  ] as const)('preserves optional and bigint budgets at %s', (assertRequest, ErrorType, label) => {
    expect(() => assertRequest({ limit: 1 })).not.toThrow();
    expect(() => assertRequest({ limit: 1, scanBudget: { maxExaminedBytes: 536_870_912n } })).not.toThrow();
    expect(() => assertRequest({ limit: 1, scanBudget: {} }))
      .toThrow(new ErrorType(`${label} page scan budget is invalid or over budget.`));
    expect(() => assertRequest({ limit: 1, scanBudget: { maxExaminedBytes: 536_870_913n } })).toThrow(ErrorType);
  });
});
