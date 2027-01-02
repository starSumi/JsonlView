import { SCAN_LIMITS } from './scan-budget.js';

export const RECORD_PAGE_LIMITS: Readonly<{
  maxRowsPerPage: number;
  maxReturnedBytes: bigint;
}> = Object.freeze({
  maxRowsPerPage: 500,
  maxReturnedBytes: 512n * 1024n * 1024n,
});

export function isOrdinalColumnId(columnId: string | undefined): boolean {
  return columnId === '__ordinal' || columnId === '$ordinal';
}

/** Test the exclusive end of a field-sorted page after its offset and limit are validated. */
export function isWithinFieldSortWindow(windowEnd: bigint): boolean {
  return windowEnd <= SCAN_LIMITS.maxSortWindow;
}
