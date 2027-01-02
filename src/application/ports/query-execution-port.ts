import type { RowPage } from '@shared/types';
import {
  QueryExecutionPort as SharedQueryExecutionPort,
  type QueryExecutionResultV1 as SharedQueryExecutionResultV1,
  type QueryExecutionSourceResolverV1 as SharedQueryExecutionSourceResolverV1,
  type QueryExecutionSourceV1 as SharedQueryExecutionSourceV1,
} from '../../../packages/mcp-server/src/contracts/query-execution-port.js';

export {
  createQueryExecutionRequestV1,
  QueryExecutionCancelledError,
  QueryExecutionDeadlineError,
  type QueryExecutionRequestV1,
  QueryExecutionSourceError,
  type QueryExecutionTargetV1,
  QueryExecutionUnsupportedError,
  type RawRecordExecutionV1,
  type RawRecordReaderV1,
} from '../../../packages/mcp-server/src/contracts/query-execution-port.js';

export type QueryExecutionSourceV1 = SharedQueryExecutionSourceV1<RowPage>;
export type QueryExecutionSourceResolverV1 = SharedQueryExecutionSourceResolverV1<RowPage>;
export type QueryExecutionResultV1 = SharedQueryExecutionResultV1<RowPage>;

/** Use the shared implementation with the product's projected row metadata. */
export const QueryExecutionPort = SharedQueryExecutionPort<RowPage>;
export type QueryExecutionPort = SharedQueryExecutionPort<RowPage>;
