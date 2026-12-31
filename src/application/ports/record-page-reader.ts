import type { RowPage } from '@shared/types';
import type { RecordPageRequest } from '../../../packages/mcp-server/src/contracts/record-page-reader.js';

export {
  assertRecordPageRequest,
  RECORD_PAGE_MAX_LIMIT,
  RECORD_PAGE_MAX_RESULT_BYTES,
  RECORD_PAGE_MAX_SCAN_AHEAD_MS,
  RECORD_PAGE_MAX_SCAN_BYTES,
  RECORD_PAGE_MAX_SCAN_RECORDS,
  RECORD_PAGE_MAX_SORT_WINDOW,
  RecordPageRequestError,
  type RecordPageExecutionTiming,
  type RecordPageQueueBlocker,
  type RecordPageRequest,
  type RecordPageTimingObserver,
} from '../../../packages/mcp-server/src/contracts/record-page-reader.js';

/** Read-only port implemented by the current session adapter. */
export interface RecordPageReader {
  getRows(request: RecordPageRequest, signal: AbortSignal): Promise<RowPage>;
}
