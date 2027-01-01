import { exceedsScanByteBudget, type NormalizedScanBudget } from '@shared/scan-budget';

type ScanBudgetLimit = 'time_limit' | 'record_limit' | 'byte_limit';

export function isScanDeadlineReached(budget: NormalizedScanBudget | undefined): boolean {
  return budget?.deadlineEpochMs !== undefined && Date.now() >= budget.deadlineEpochMs;
}

export function scanLimitBeforeNextRecord(
  budget: NormalizedScanBudget | undefined,
  examinedRecords: bigint,
  examinedBytes: bigint,
): ScanBudgetLimit | undefined {
  if (isScanDeadlineReached(budget)) return 'time_limit';
  if (budget?.maxExaminedRecords !== undefined && examinedRecords >= budget.maxExaminedRecords) {
    return 'record_limit';
  }
  if (budget?.maxExaminedBytes !== undefined && examinedBytes >= budget.maxExaminedBytes) {
    return 'byte_limit';
  }
  return undefined;
}

export function scanLimitBeforeHydration(
  budget: NormalizedScanBudget | undefined,
  examinedRecords: bigint,
  examinedBytes: bigint,
  nextRecordBytes: bigint,
): ScanBudgetLimit | undefined {
  return scanLimitBeforeNextRecord(budget, examinedRecords, examinedBytes)
    ?? (exceedsScanByteBudget(examinedBytes, nextRecordBytes, budget?.maxExaminedBytes) ? 'byte_limit' : undefined);
}
