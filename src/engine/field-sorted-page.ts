import { defaultScanBudget, exceedsScanByteBudget, SCAN_LIMITS, type NormalizedScanBudget } from '@shared/scan-budget';
import {
  MAX_TABLE_COLUMNS,
  type AgentRowProjection,
  type RowPage,
  type RowProjectionPlan,
  type RowSort,
  type ScanTruncationReason,
} from '@shared/types';
import { JsonlEngineError } from './errors';
import type { GetRowsOptions } from './jsonl-engine-types';
import { withAsyncTrace, withTrace, type QueryTimingContext } from './query-timing';
import type { HydratedRecord, RecordHydrator } from './record-hydrator';
import { defaultColumns, projectRow } from './row-projector';
import { insertSortCandidate, sortColumnFromId, sortValueForColumn } from './row-sort';
import type { ProgressiveSchemaTracker } from './schema';
import type { AdaptiveSegmentIndex, InternalRecordRef } from './segment-index';
import type { ReadWaitObserver } from './snapshot-fingerprint';

interface SortCandidate {
  internal: InternalRecordRef;
  key: unknown;
}

interface FieldSortedPageDependencies {
  readonly index: Pick<AdaptiveSegmentIndex, 'getRecord' | 'indexedRecords' | 'totalRecords'>;
  readonly hydrator: Pick<RecordHydrator, 'hydrate'>;
  readonly schema: Pick<ProgressiveSchemaTracker, 'suggestedPaths'>;
  readonly defaultColumnLimit: number;
  readonly rowPreviewCharacters: number;
  readonly matches: (
    hydrated: HydratedRecord,
    profile: AgentRowProjection | undefined,
  ) => boolean;
  readonly scanLimitBeforeNextRecord: (
    budget: NormalizedScanBudget | undefined,
    examinedRecords: bigint,
    examinedBytes: bigint,
  ) => ScanTruncationReason | undefined;
  readonly assertSnapshot: () => Promise<void>;
}

interface FieldSortedPageRequest {
  readonly options: Pick<GetRowsOptions, 'columns' | 'enricher' | 'onHydrated' | 'predicate' | 'projection'>;
  readonly offset: bigint;
  readonly limit: number;
  readonly returnedByteLimit: bigint;
  readonly sort: RowSort;
  readonly materializeRows: boolean;
  readonly projection: RowProjectionPlan;
  readonly requestedScanBudget: NormalizedScanBudget | undefined;
  readonly guard: () => void;
  readonly timing: QueryTimingContext;
  readonly onReadWait: ReadWaitObserver | undefined;
}

/** Scan globally, retaining a bounded candidate window and rehydrating only the requested slice. */
export async function scanFieldSortedPage(
  request: FieldSortedPageRequest,
  dependencies: FieldSortedPageDependencies,
): Promise<RowPage> {
  const { options, offset, limit, returnedByteLimit, sort, materializeRows, projection,
    requestedScanBudget, guard, timing, onReadWait } = request;
  const { index, hydrator, schema, defaultColumnLimit, rowPreviewCharacters,
    matches, scanLimitBeforeNextRecord, assertSnapshot } = dependencies;
  const windowEnd = offset + BigInt(limit);
  if (windowEnd > SCAN_LIMITS.maxSortWindow) {
    throw new JsonlEngineError(
      'INVALID_ARGUMENT',
      `sortOffset plus limit must not exceed ${String(SCAN_LIMITS.maxSortWindow)}.`,
    );
  }
  const scanBudget = requestedScanBudget ?? defaultScanBudget(Date.now());
  let columns = options.columns === undefined
    ? defaultColumns(options.enricher?.columns, defaultColumnLimit, schema)
    : options.columns.slice(0, MAX_TABLE_COLUMNS);
  const sortColumn = columns.find((column) => column.id === sort.columnId)
    ?? sortColumnFromId(sort.columnId);
  if (sortColumn === undefined) {
    throw new JsonlEngineError('INVALID_ARGUMENT', `Unknown sort column: ${sort.columnId}.`);
  }
  if (!columns.some((column) => column.id === sortColumn.id)) {
    columns = [sortColumn, ...columns].slice(0, MAX_TABLE_COLUMNS);
  }

  const candidates: SortCandidate[] = [];
  let matchedRecords = 0n;
  let examinedRecords = 0n;
  let examinedBytes = 0n;
  let scanCursor: bigint | undefined;
  let truncatedReason: ScanTruncationReason | undefined;
  let sawUninspectableRecord = false;
  const retainLimit = Number(windowEnd + 1n);
  let ordinal = 0n;

  while (true) {
    guard();
    if (scanBudget.deadlineEpochMs !== undefined && Date.now() >= scanBudget.deadlineEpochMs) {
      truncatedReason = 'time_limit';
      break;
    }
    const internal = await withAsyncTrace(timing, 'indexWorkMs', () => index.getRecord(ordinal, guard, onReadWait));
    if (internal === undefined) break;
    truncatedReason = scanLimitBeforeNextRecord(scanBudget, examinedRecords, examinedBytes);
    if (truncatedReason !== undefined) break;
    if (exceedsScanByteBudget(examinedBytes, internal.contentByteLength, scanBudget.maxExaminedBytes)) {
      truncatedReason = 'byte_limit';
      break;
    }
    const hydrated = await hydrator.hydrate(internal, guard, false, undefined, timing, onReadWait);
    options.onHydrated?.({ value: hydrated.value, ref: hydrated.ref, parseState: hydrated.state });
    if (options.predicate !== undefined && hydrated.value === undefined) {
      sawUninspectableRecord = true;
    }
    const profile = hydrated.value === undefined
      ? undefined
      : withTrace(timing, 'projectionMs', () => options.enricher?.project(hydrated.value, hydrated.ref));
    if (withTrace(timing, 'projectionMs', () =>
      matches(hydrated, profile))) {
      matchedRecords += 1n;
      const candidate: SortCandidate = {
        internal,
        key: sortValueForColumn(hydrated, sortColumn, profile),
      };
      insertSortCandidate(candidates, candidate, sort.direction, retainLimit);
    }
    examinedRecords += 1n;
    examinedBytes += internal.contentByteLength;
    scanCursor = ordinal;
    ordinal += 1n;
  }

  const selectedCandidates = candidates.slice(Number(offset), Number(windowEnd));
  const selected: Array<{ hydrated: HydratedRecord; profile?: AgentRowProjection }> = [];
  let retainedBytes = 0n;
  let hydrationTruncated = false;
  for (const candidate of selectedCandidates) {
    guard();
    if (
      selected.length > 0
      && retainedBytes + candidate.internal.contentByteLength > returnedByteLimit
    ) {
      hydrationTruncated = true;
      break;
    }
    const hydrated = await hydrator.hydrate(candidate.internal, guard, false, undefined, timing, onReadWait);
    const profile = hydrated.value === undefined
      ? undefined
      : withTrace(timing, 'projectionMs', () => options.enricher?.project(hydrated.value, hydrated.ref));
    selected.push(profile === undefined ? { hydrated } : { hydrated, profile });
    retainedBytes += candidate.internal.contentByteLength;
  }
  const rows = materializeRows
    ? withTrace(timing, 'projectionMs', () => selected.map(({ hydrated, profile }) =>
      projectRow(hydrated, columns, rowPreviewCharacters, profile, options.enricher?.profileId, projection)))
    : [];
  const hasMoreRetainedMatches = candidates.length > Number(windowEnd);
  const hasAfter = hydrationTruncated || hasMoreRetainedMatches;
  const firstOrdinal = selected[0]?.hydrated.internal.ordinal;
  const lastOrdinal = selected.at(-1)?.hydrated.internal.ordinal;
  const effectiveTruncatedReason = truncatedReason
    ?? (hydrationTruncated ? 'hydration_limit' : undefined)
    ?? (sawUninspectableRecord ? 'uninspectable_record' : undefined);
  const sortNextOffset = selected.length < selectedCandidates.length
    ? offset + BigInt(selected.length)
    : undefined;
  await withAsyncTrace(timing, 'snapshotCheckMs', assertSnapshot);

  return {
    rows,
    columns,
    ...(options.projection === undefined ? {} : { projection }),
    // Keep a physical anchor for detail/rebuild diagnostics. Sorted paging
    // itself uses sortOffset and never interprets this as a logical rank.
    anchorOrdinal: (lastOrdinal ?? firstOrdinal ?? 0n).toString(),
    hasBefore: offset > 0n,
    hasAfter,
    indexedRecords: index.indexedRecords.toString(),
    ...(index.totalRecords === undefined ? {} : { totalRecords: index.totalRecords.toString() }),
    sort,
    sortOffset: offset.toString(),
    ...(sortNextOffset === undefined ? {} : { sortNextOffset: sortNextOffset.toString() }),
    matchedRecords: matchedRecords.toString(),
    scan: {
      examinedRecords: examinedRecords.toString(),
      examinedBytes: examinedBytes.toString(),
      ...(scanCursor === undefined ? {} : { cursorOrdinal: scanCursor.toString() }),
      ...(effectiveTruncatedReason === undefined ? {} : { truncatedReason: effectiveTruncatedReason }),
    },
  };
}
