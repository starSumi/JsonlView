export const SCAN_LIMITS: Readonly<{
  defaultRecords: number;
  defaultBytes: bigint;
  defaultMilliseconds: number;
  hardRecords: number;
  hardBytes: bigint;
  hardMilliseconds: number;
  maxSortWindow: bigint;
}> = Object.freeze({
  defaultRecords: 100_000,
  defaultBytes: 64n * 1024n * 1024n,
  defaultMilliseconds: 5_000,
  hardRecords: 1_000_000,
  hardBytes: 512n * 1024n * 1024n,
  hardMilliseconds: 60_000,
  maxSortWindow: 2_048n,
});

/** Bounded work allowance for a potentially sparse scan. */
export interface RowScanBudget {
  maxExaminedRecords?: number;
  maxExaminedBytes?: string | bigint;
  deadlineEpochMs?: number;
}

export interface WireRowScanBudget extends RowScanBudget {
  maxExaminedBytes?: string;
}

export interface NormalizedScanBudget {
  maxExaminedRecords?: bigint;
  maxExaminedBytes?: bigint;
  deadlineEpochMs?: number;
}

/** Returns whether admitting the next record would exceed the scan-byte allowance. */
export function exceedsScanByteBudget(
  examinedBytes: bigint,
  nextRecordBytes: bigint,
  maxExaminedBytes: bigint | undefined,
): boolean {
  return maxExaminedBytes !== undefined && examinedBytes + nextRecordBytes > maxExaminedBytes;
}

export function defaultScanBudget(nowEpochMs: number): Required<NormalizedScanBudget> {
  return {
    maxExaminedRecords: BigInt(SCAN_LIMITS.defaultRecords),
    maxExaminedBytes: SCAN_LIMITS.defaultBytes,
    deadlineEpochMs: nowEpochMs + SCAN_LIMITS.defaultMilliseconds,
  };
}

type ScanBudgetIssue =
  | 'empty' | 'records' | 'bytes' | 'zeroBytes' | 'deadline'
  | 'recordCeiling' | 'byteCeiling' | 'deadlineCeiling';

type ScanBudgetValidation = { ok: true; value: NormalizedScanBudget } | { ok: false; issue: ScanBudgetIssue };

/** Parse one present budget. An omitted clock leaves the deadline horizon to the caller. */
export function validateScanBudget(
  value: unknown,
  boundary: 'wire' | 'internal',
  nowEpochMs: number | undefined,
): ScanBudgetValidation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, issue: 'empty' };
  const { maxExaminedRecords: records, maxExaminedBytes: bytes, deadlineEpochMs: deadline } =
    value as Record<string, unknown>;
  if (records === undefined && bytes === undefined && deadline === undefined) return { ok: false, issue: 'empty' };

  if (records !== undefined && (typeof records !== 'number' || !Number.isSafeInteger(records) || records < 1)) {
    return { ok: false, issue: 'records' };
  }
  let parsedBytes: bigint | undefined;
  if (bytes !== undefined) {
    if (boundary === 'internal' && typeof bytes === 'bigint' && bytes >= 0n) parsedBytes = bytes;
    else if (typeof bytes === 'string' && /^(0|[1-9][0-9]*)$/.test(bytes)) {
      // A longer canonical decimal exceeds the ceiling without bigint allocation.
      if (bytes.length <= String(SCAN_LIMITS.hardBytes).length) parsedBytes = BigInt(bytes);
    } else return { ok: false, issue: 'bytes' };
    if (parsedBytes === 0n) return { ok: false, issue: 'zeroBytes' };
  }
  if (deadline !== undefined && (typeof deadline !== 'number' || !Number.isSafeInteger(deadline) || deadline < 0)) {
    return { ok: false, issue: 'deadline' };
  }
  if (records !== undefined && records > SCAN_LIMITS.hardRecords) return { ok: false, issue: 'recordCeiling' };
  if (bytes !== undefined && (parsedBytes === undefined || parsedBytes > SCAN_LIMITS.hardBytes)) {
    return { ok: false, issue: 'byteCeiling' };
  }
  if (deadline !== undefined && nowEpochMs !== undefined
    && (!Number.isSafeInteger(nowEpochMs) || deadline > nowEpochMs + SCAN_LIMITS.hardMilliseconds)) {
    return { ok: false, issue: 'deadlineCeiling' };
  }

  return { ok: true, value: {
    ...(records === undefined ? {} : { maxExaminedRecords: BigInt(records) }),
    ...(parsedBytes === undefined ? {} : { maxExaminedBytes: parsedBytes }),
    ...(deadline === undefined ? {} : { deadlineEpochMs: deadline }),
  } };
}
