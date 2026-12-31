export const RECORD_PAGE_LIMITS: Readonly<{
  maxRowsPerPage: number;
  maxReturnedBytes: bigint;
}> = Object.freeze({
  maxRowsPerPage: 500,
  maxReturnedBytes: 512n * 1024n * 1024n,
});
