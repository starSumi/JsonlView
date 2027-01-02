import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as portableQueryExecution from '../../../packages/mcp-server/src/contracts/query-execution-port.js';
import {
  createQueryExecutionRequestV1,
  QueryExecutionPort,
  QueryExecutionCancelledError,
  QueryExecutionDeadlineError,
  type QueryExecutionResultV1,
  type QueryExecutionSourceResolverV1,
  QueryExecutionSourceError,
  QueryExecutionUnsupportedError,
  type QueryExecutionSourceV1,
} from '../../../src/application';
import type { RecordPageRequest } from '../../../src/application';
import type { RowPage } from '../../../src/shared/types';
import { JsonlFileEngine } from '../../../src/engine';

const source = {
  sourceId: 'source-1',
  documentId: 'document-1',
  generation: 'generation-1',
  epoch: 2,
  fingerprint: 'fingerprint-1',
} as const;

const page: RowPage = {
  rows: [],
  columns: [],
  anchorOrdinal: '0',
  hasBefore: false,
  hasAfter: false,
  indexedRecords: '0',
};

function request(overrides: Partial<RecordPageRequest> = {}) {
  return createQueryExecutionRequestV1(source, 'request-1', {
    limit: 10,
    columns: [],
    ...overrides,
  }, Date.now());
}

function sourceWith(reader: QueryExecutionSourceV1['recordPage']): QueryExecutionSourceV1 {
  return { identity: source, recordPage: reader };
}

describe('QueryExecutionPort', () => {
  it('shares the execution port and error classes with the standalone runtime', () => {
    expect(QueryExecutionPort).toBe(portableQueryExecution.QueryExecutionPort);
    expect(createQueryExecutionRequestV1).toBe(portableQueryExecution.createQueryExecutionRequestV1);
    expect(QueryExecutionCancelledError).toBe(portableQueryExecution.QueryExecutionCancelledError);
    expect(QueryExecutionDeadlineError).toBe(portableQueryExecution.QueryExecutionDeadlineError);
    expect(QueryExecutionSourceError).toBe(portableQueryExecution.QueryExecutionSourceError);
    expect(QueryExecutionUnsupportedError).toBe(portableQueryExecution.QueryExecutionUnsupportedError);
  });

  it('preserves product row metadata in the application contract', () => {
    type ResolvedSource = NonNullable<ReturnType<QueryExecutionSourceResolverV1>>;
    type Executed = Awaited<ReturnType<QueryExecutionPort['execute']>>;
    expectTypeOf<ResolvedSource>().toEqualTypeOf<QueryExecutionSourceV1>();
    expectTypeOf<QueryExecutionSourceV1['recordPage']['getRows']>().returns.toEqualTypeOf<Promise<RowPage>>();
    expectTypeOf<Executed>().toEqualTypeOf<QueryExecutionResultV1>();
    expectTypeOf<Extract<Executed, { target: 'record-page' }>['page']>().toEqualTypeOf<RowPage>();
  });

  it('lowers the versioned AST through the existing record-page reader', async () => {
    const getRows = vi.fn().mockResolvedValue(page);
    const port = new QueryExecutionPort(() => sourceWith({ getRows }));
    const query = request({
      predicate: { op: 'text_search', value: 'needle', caseSensitive: false },
      anchorOrdinal: '4',
      direction: 'forward',
    });

    const result = await port.execute(query, new AbortController().signal);

    expect(result.target).toBe('record-page');
    expect(result.settlement.status).toBe('completed');
    expect(getRows).toHaveBeenCalledWith({
      limit: 10,
      columns: [],
      anchorOrdinal: '4',
      direction: 'forward',
      maxReturnedBytes: '536870912',
      scanBudget: { deadlineEpochMs: query.dto.budget.deadlineEpochMs },
      predicate: { op: 'text_search', value: 'needle', caseSensitive: false },
    }, expect.any(AbortSignal));
  });

  it.each(['explicit', 'default'] as const)('enforces a %s deadline after a real scan starts without count or byte limits', async (deadlineKind) => {
    const directory = await mkdtemp(join(tmpdir(), 'jsonl-view-port-deadline-'));
    let engine: JsonlFileEngine | undefined;
    let restoreClock: (() => void) | undefined;
    try {
      const path = join(directory, 'fixture.jsonl');
      await writeFile(path, '{"ok":true}\n'.repeat(200));
      engine = await JsonlFileEngine.open(path, { newlineScanner: 'off' });
      const reader = engine;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
      restoreClock = () => clock.mockRestore();
      const identity = { ...source, generation: reader.snapshot.generation };
      const query = createQueryExecutionRequestV1(identity, 'deadline-after-start', {
        limit: 10,
        columns: [],
        predicate: { op: 'compare', path: { tokens: [{ kind: 'key', value: 'ok' }] }, cmp: 'eq', value: false },
        ...(deadlineKind === 'explicit' ? { scanBudget: { deadlineEpochMs: 2_000 } } : {}),
      }, 1_000);
      const deadline = query.dto.budget.deadlineEpochMs;
      let hydrated = 0;
      const getRows = vi.fn(async (options: RecordPageRequest, signal: AbortSignal) => reader.getRows({
        ...options,
        signal,
        onHydrated: () => {
          hydrated += 1;
          clock.mockReturnValue(deadline);
        },
      }));
      const port = new QueryExecutionPort(() => ({ identity, recordPage: { getRows } }));
      const controller = new AbortController();

      const result = await port.execute(query, controller.signal);

      expect(getRows.mock.calls[0]?.[0].scanBudget).toEqual({ deadlineEpochMs: deadline });
      expect(hydrated).toBe(1);
      expect(controller.signal.aborted).toBe(false);
      expect(result.settlement).toMatchObject({
        status: 'truncated',
        source: identity,
        truncation: { reason: 'time_limit', nextOrdinal: '0' },
      });
      expect(result.target).toBe('record-page');
      if (result.target === 'record-page') {
        expect(result.page.rows).toEqual([]);
        expect(result.page.scan).toMatchObject({ examinedRecords: '1', examinedBytes: '11', cursorOrdinal: '0' });
      }
    } finally {
      restoreClock?.();
      await engine?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('maps a portable scan truncation into a status-consistent settlement', async () => {
    const port = new QueryExecutionPort(() => sourceWith({
      getRows: vi.fn().mockResolvedValue({ ...page, scan: {
        examinedRecords: '10', examinedBytes: '100', cursorOrdinal: '9', truncatedReason: 'byte_limit',
      } }),
    }));
    const result = await port.execute(request(), new AbortController().signal);
    expect(result.settlement).toMatchObject({
      status: 'truncated',
      truncation: { reason: 'byte_limit', nextOrdinal: '9' },
    });
  });

  it('fails closed for a stale source and for an uninstalled raw target', async () => {
    const port = new QueryExecutionPort(() => undefined);
    await expect(port.execute(request(), new AbortController().signal))
      .rejects.toBeInstanceOf(QueryExecutionSourceError);

    const rawUnsupported = new QueryExecutionPort(() => sourceWith({ getRows: vi.fn() }));
    await expect(rawUnsupported.execute({ ...request(), target: 'raw-records' }, new AbortController().signal))
      .rejects.toBeInstanceOf(QueryExecutionUnsupportedError);
  });

  it('rejects expired, cancelled, and unknown execution requests before a reader call', async () => {
    const getRows = vi.fn().mockResolvedValue(page);
    const port = new QueryExecutionPort(() => sourceWith({ getRows }));
    const expired = request();
    const expiredRequest = {
      ...expired,
      dto: { ...expired.dto, budget: { ...expired.dto.budget, deadlineEpochMs: Date.now() - 1 } },
    };
    await expect(port.execute(expiredRequest, new AbortController().signal))
      .rejects.toBeInstanceOf(QueryExecutionDeadlineError);
    const controller = new AbortController();
    controller.abort();
    await expect(port.execute(request(), controller.signal))
      .rejects.toBeInstanceOf(QueryExecutionCancelledError);
    await expect(port.execute({ ...request(), target: 'unknown' as never }, new AbortController().signal))
      .rejects.toBeInstanceOf(QueryExecutionUnsupportedError);
    expect(getRows).not.toHaveBeenCalled();
  });
});
