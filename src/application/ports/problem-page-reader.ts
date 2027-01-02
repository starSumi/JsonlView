import type { ProblemPage, RowScanBudget } from '@shared/types';
import { PROBLEM_PAGE_MAX_LIMIT } from '@shared/problem-page-limits';
import { validateScanBudget } from '@shared/scan-budget';

export { PROBLEM_PAGE_MAX_LIMIT };

/** Request owned by the problem-page application use case. */
export interface ProblemPageRequest {
  anchorOrdinal?: string;
  direction?: 'forward' | 'backward';
  limit: number;
  scanBudget?: RowScanBudget;
}

/** Read-only port implemented by the current session adapter. */
export interface ProblemPageReader {
  getProblems(request: ProblemPageRequest, signal: AbortSignal): Promise<ProblemPage>;
}

/**
 * Enforce invariants independently of the transport caller. The wire validator
 * remains responsible for decoding unknown input; this boundary protects any
 * future host or test caller that invokes the use case directly.
 */
export function assertProblemPageRequest(request: ProblemPageRequest): void {
  if (!isObject(request)) fail('Problem page request must be an object.');
  if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > PROBLEM_PAGE_MAX_LIMIT) {
    fail(`Problem page limit must be between 1 and ${String(PROBLEM_PAGE_MAX_LIMIT)}.`);
  }
  if (request.anchorOrdinal !== undefined && !isDecimalString(request.anchorOrdinal)) {
    fail('Problem page anchor must be a non-negative decimal string.');
  }
  if (request.direction !== undefined && request.direction !== 'forward' && request.direction !== 'backward') {
    fail('Problem page direction is invalid.');
  }
  if (request.scanBudget !== undefined && !validateScanBudget(request.scanBudget, 'internal', Date.now()).ok) {
    fail('Problem page scan budget is invalid or over budget.');
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDecimalString(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value);
}

function fail(message: string): never {
  throw new ProblemPageRequestError(message);
}

export class ProblemPageRequestError extends Error {
  public readonly code = 'INVALID_ARGUMENT' as const;

  public constructor(message: string) {
    super(message);
    this.name = 'ProblemPageRequestError';
  }
}
