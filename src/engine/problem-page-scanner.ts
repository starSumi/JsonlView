import type { ProblemPage, ProblemRef, ScanTruncationReason } from '@shared/types';
import type { HydratedRecord } from './record-hydrator';
import type { NormalizedScanBudget } from '@shared/scan-budget';
import type { InternalRecordRef } from './segment-index';

interface ProblemScanIndex {
  readonly indexedRecords: bigint;
  readonly totalRecords: bigint | undefined;
  readonly indexingComplete: boolean;
  finish(guard: () => void): Promise<void>;
  getRecord(ordinal: bigint, guard: () => void): Promise<InternalRecordRef | undefined>;
}

interface ProblemScanOptions {
  readonly anchor: bigint | undefined;
  readonly direction: 'forward' | 'backward';
  readonly limit: number;
  readonly scanBudget: NormalizedScanBudget;
}

interface ProblemScanDependencies {
  readonly index: ProblemScanIndex;
  readonly options: ProblemScanOptions;
  readonly guard: () => void;
  readonly hydrate: (internal: InternalRecordRef, guard: () => void) => Promise<HydratedRecord>;
  readonly assertSnapshot: (guard: () => void) => Promise<void>;
  readonly observedProblemRecords: () => bigint;
  readonly scanLimitBeforeNextRecord: (
    budget: NormalizedScanBudget | undefined,
    examinedRecords: bigint,
    examinedBytes: bigint,
  ) => ScanTruncationReason | undefined;
}

/** Performs one cursor-based problem scan and leaves admission with JsonlFileEngine. */
export async function scanProblemPage(dependencies: ProblemScanDependencies): Promise<ProblemPage> {
  const { anchor, direction, limit, scanBudget } = dependencies.options;
  const { index, guard } = dependencies;
  if (direction === 'backward') await index.finish(guard);
  let ordinal = direction === 'backward'
    ? (anchor === undefined ? (index.totalRecords ?? 0n) - 1n : anchor - 1n)
    : (anchor === undefined ? 0n : anchor + 1n);
  const items: ProblemRef[] = [];
  let examinedRecords = 0n;
  let examinedBytes = 0n;
  let lastExamined: bigint | undefined;
  let firstExamined: bigint | undefined;
  let truncatedReason: ScanTruncationReason | undefined;
  let stoppedByPageLimit = false;
  let reachedBoundary = false;

  while (ordinal >= 0n) {
    guard();
    truncatedReason = dependencies.scanLimitBeforeNextRecord(scanBudget, examinedRecords, examinedBytes);
    if (truncatedReason !== undefined) break;
    const internal = await index.getRecord(ordinal, guard);
    if (internal === undefined) {
      reachedBoundary = true;
      break;
    }
    if (
      scanBudget.maxExaminedBytes !== undefined
      && examinedBytes + internal.contentByteLength > scanBudget.maxExaminedBytes
    ) {
      truncatedReason = 'byte_limit';
      break;
    }

    const { problems } = await dependencies.hydrate(internal, guard);
    examinedRecords += 1n;
    examinedBytes += internal.contentByteLength;
    firstExamined ??= ordinal;
    lastExamined = ordinal;
    if (problems.length > 0) {
      // Keep one physical record's diagnostics together for pagination.
      items.push(...problems);
      if (items.length >= limit) {
        stoppedByPageLimit = true;
        break;
      }
    }
    ordinal += direction === 'forward' ? 1n : -1n;
  }

  const nextOrdinal = lastExamined === undefined
    ? ordinal
    : lastExamined + (direction === 'forward' ? 1n : -1n);
  const hasMoreRecords = direction === 'backward'
    ? nextOrdinal >= 0n && nextOrdinal < (index.totalRecords ?? 0n)
    : nextOrdinal >= 0n && (nextOrdinal < index.indexedRecords || !index.indexingComplete);
  const complete = truncatedReason === undefined
    && (!stoppedByPageLimit || !hasMoreRecords)
    && anchor === undefined
    && (reachedBoundary || (!hasMoreRecords && lastExamined !== undefined));
  const total = index.totalRecords;
  const startOrdinal = direction === 'forward'
    ? (anchor ?? 0n)
    : (anchor === undefined ? (total ?? 0n) : anchor);
  const hasBefore = direction === 'backward'
    ? hasMoreRecords
    : (firstExamined ?? startOrdinal) > 0n;
  const hasAfter = direction === 'backward'
    ? total !== undefined && startOrdinal < total - 1n
    : hasMoreRecords;

  await dependencies.assertSnapshot(guard);
  return {
    items,
    anchorOrdinal: (lastExamined ?? anchor ?? 0n).toString(),
    hasBefore,
    hasAfter,
    indexedRecords: index.indexedRecords.toString(),
    observedProblemRecords: dependencies.observedProblemRecords().toString(),
    complete,
    scan: {
      examinedRecords: examinedRecords.toString(),
      examinedBytes: examinedBytes.toString(),
      ...(lastExamined === undefined ? {} : { cursorOrdinal: lastExamined.toString() }),
      direction,
      ...(truncatedReason === undefined ? {} : { truncatedReason }),
    },
  };
}
