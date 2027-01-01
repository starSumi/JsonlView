import { exceedsScanByteBudget, type NormalizedScanBudget } from '@shared/scan-budget';
import {
  MAX_TABLE_COLUMNS,
  type AgentRowProjection,
  type RowPage,
  type RowProjectionPlan,
  type RowSort,
  type ScanTruncationReason,
} from '@shared/types';
import type { GetRowsOptions } from './jsonl-engine-types';
import { withAsyncTrace, withTrace, type QueryTimingContext } from './query-timing';
import type { HydratedRecord, RecordHydrator } from './record-hydrator';
import { defaultColumns, projectRow } from './row-projector';
import { isScanDeadlineReached, scanLimitBeforeHydration, scanLimitBeforeNextRecord } from './scan-admission';
import type { ProgressiveSchemaTracker } from './schema';
import type { AdaptiveSegmentIndex } from './segment-index';
import type { ReadWaitObserver } from './snapshot-fingerprint';

interface OrdinalSortedPageDependencies {
  readonly index: Pick<AdaptiveSegmentIndex, 'finish' | 'getRecord' | 'indexedRecords' | 'totalRecords'>;
  readonly hydrator: Pick<RecordHydrator, 'hydrate'>;
  readonly schema: Pick<ProgressiveSchemaTracker, 'suggestedPaths'>;
  readonly defaultColumnLimit: number;
  readonly rowPreviewCharacters: number;
  readonly matches: (hydrated: HydratedRecord, profile: AgentRowProjection | undefined) => boolean;
  readonly assertSnapshot: () => Promise<void>;
}

interface OrdinalSortedPageRequest {
  readonly options: Pick<GetRowsOptions, 'columns' | 'enricher' | 'onHydrated' | 'predicate' | 'projection'>;
  readonly offset: bigint;
  readonly limit: number;
  readonly returnedByteLimit: bigint;
  readonly sort: RowSort;
  readonly materializeRows: boolean;
  readonly projection: RowProjectionPlan;
  readonly scanBudget: NormalizedScanBudget | undefined;
  readonly guard: () => void;
  readonly timing: QueryTimingContext;
  readonly onReadWait: ReadWaitObserver | undefined;
}

/** Read a page in physical ordinal order without retaining a field-sort candidate window. */
export async function scanOrdinalSortedPage(
  request: OrdinalSortedPageRequest,
  dependencies: OrdinalSortedPageDependencies,
): Promise<RowPage> {
  const { options, offset, limit, returnedByteLimit, sort, materializeRows, projection,
    scanBudget, guard, timing, onReadWait } = request;
  const { index, hydrator, schema, defaultColumnLimit, rowPreviewCharacters, matches, assertSnapshot } = dependencies;
  const direction = sort.direction === 'desc' ? 'backward' : 'forward';
  const step = direction === 'forward' ? 1n : -1n;
  const selected: Array<{ hydrated: HydratedRecord; profile?: AgentRowProjection }> = [];
  let retainedBytes = 0n;
  let examinedRecords = 0n;
  let examinedBytes = 0n;
  let matchedRecords = 0n;
  let scanCursor: bigint | undefined;
  let truncatedReason: ScanTruncationReason | undefined;
  let sawUninspectableRecord = false;
  let hydrationTruncated = false;
  const deadlineExceeded = Symbol('ordinal-index-deadline');
  const indexGuard = () => {
    guard();
    if (isScanDeadlineReached(scanBudget)) {
      throw deadlineExceeded;
    }
  };
  try {
    indexGuard();
    await withAsyncTrace(timing, 'indexWorkMs', () => index.finish(indexGuard, onReadWait));
    indexGuard();
  } catch (error) {
    if (error !== deadlineExceeded) throw error;
    truncatedReason = 'time_limit';
  }
  const total = index.totalRecords ?? index.indexedRecords;

  if (truncatedReason === undefined && options.predicate === undefined) {
    // With no predicate, logical offset maps directly to a physical ordinal.
    const first = direction === 'forward' ? offset : total - 1n - offset;
    for (let ordinal = first; ordinal >= 0n && ordinal < total && selected.length < limit; ordinal += step) {
      guard();
      truncatedReason = scanLimitBeforeNextRecord(scanBudget, examinedRecords, examinedBytes);
      if (truncatedReason !== undefined) break;
      const internal = await withAsyncTrace(timing, 'indexWorkMs', () => index.getRecord(ordinal, guard, onReadWait));
      if (internal === undefined) break;
      truncatedReason = scanLimitBeforeHydration(scanBudget, examinedRecords, examinedBytes, internal.contentByteLength);
      if (truncatedReason !== undefined) break;
      if (
        selected.length > 0
        && retainedBytes + internal.contentByteLength > returnedByteLimit
      ) {
        hydrationTruncated = true;
        truncatedReason = 'hydration_limit';
        break;
      }
      const hydrated = await hydrator.hydrate(internal, guard, false, undefined, timing, onReadWait);
      options.onHydrated?.({ value: hydrated.value, ref: hydrated.ref, parseState: hydrated.state });
      guard();
      const profile = hydrated.value === undefined
        ? undefined
        : withTrace(timing, 'projectionMs', () => options.enricher?.project(hydrated.value, hydrated.ref));
      selected.push(profile === undefined ? { hydrated } : { hydrated, profile });
      retainedBytes += internal.contentByteLength;
      examinedRecords += 1n;
      examinedBytes += internal.contentByteLength;
      scanCursor = ordinal;
    }
    matchedRecords = total;
  } else if (truncatedReason === undefined) {
    const targetEnd = offset + BigInt(limit);
    for (let ordinal = direction === 'forward' ? 0n : total - 1n; ordinal >= 0n && ordinal < total; ordinal += step) {
      guard();
      truncatedReason = scanLimitBeforeNextRecord(scanBudget, examinedRecords, examinedBytes);
      if (truncatedReason !== undefined) break;
      const internal = await withAsyncTrace(timing, 'indexWorkMs', () => index.getRecord(ordinal, guard, onReadWait));
      if (internal === undefined) break;
      // This path applies the next deadline check between candidates and checks only bytes here.
      if (exceedsScanByteBudget(examinedBytes, internal.contentByteLength, scanBudget?.maxExaminedBytes)) {
        truncatedReason = 'byte_limit';
        break;
      }
      const hydrated = await hydrator.hydrate(internal, guard, false, undefined, timing, onReadWait);
      options.onHydrated?.({ value: hydrated.value, ref: hydrated.ref, parseState: hydrated.state });
      if (hydrated.value === undefined) sawUninspectableRecord = true;
      const profile = hydrated.value === undefined
        ? undefined
        : withTrace(timing, 'projectionMs', () => options.enricher?.project(hydrated.value, hydrated.ref));
      if (withTrace(timing, 'projectionMs', () =>
        matches(hydrated, profile))) {
        matchedRecords += 1n;
        if (matchedRecords > offset && selected.length < limit) {
          if (
            selected.length > 0
            && retainedBytes + internal.contentByteLength > returnedByteLimit
          ) {
            hydrationTruncated = true;
            truncatedReason = 'hydration_limit';
            break;
          }
          selected.push(profile === undefined ? { hydrated } : { hydrated, profile });
          retainedBytes += internal.contentByteLength;
        }
      }
      examinedRecords += 1n;
      examinedBytes += internal.contentByteLength;
      scanCursor = ordinal;
      if (matchedRecords > targetEnd) break;
    }
    if (truncatedReason === undefined && sawUninspectableRecord) {
      truncatedReason = 'uninspectable_record';
    }
  }

  // Hydration observes schema fields needed by a cold page's default columns.
  const columns = materializeRows
    ? options.columns === undefined
      ? defaultColumns(options.enricher?.columns, defaultColumnLimit, schema)
      : options.columns.slice(0, MAX_TABLE_COLUMNS)
    : [];
  const rows = materializeRows
    ? withTrace(timing, 'projectionMs', () => selected.map(({ hydrated, profile }) =>
      projectRow(hydrated, columns, rowPreviewCharacters, profile, options.enricher?.profileId, projection)))
    : [];
  const firstOrdinal = selected[0]?.hydrated.internal.ordinal;
  const lastOrdinal = selected.at(-1)?.hydrated.internal.ordinal;
  const hasMoreMatches = options.predicate === undefined
    ? selected.length > 0 && offset + BigInt(selected.length) < total
    : matchedRecords > offset + BigInt(selected.length);
  // A scan limit establishes an incomplete result, not another logical page.
  // Restarting a rank-based request cannot continue beyond that same budget.
  const hasAfter = hydrationTruncated || hasMoreMatches;
  await withAsyncTrace(timing, 'snapshotCheckMs', assertSnapshot);

  return {
    rows,
    columns,
    ...(options.projection === undefined ? {} : { projection }),
    anchorOrdinal: (lastOrdinal ?? firstOrdinal ?? 0n).toString(),
    hasBefore: offset > 0n,
    hasAfter,
    indexedRecords: index.indexedRecords.toString(),
    ...(index.totalRecords === undefined ? {} : { totalRecords: total.toString() }),
    sort,
    sortOffset: offset.toString(),
    ...(selected.length > 0 && selected.length < limit
      && (hydrationTruncated || (options.predicate === undefined && truncatedReason !== undefined))
      ? { sortNextOffset: (offset + BigInt(selected.length)).toString() }
      : {}),
    matchedRecords: matchedRecords.toString(),
    scan: {
      examinedRecords: examinedRecords.toString(),
      examinedBytes: examinedBytes.toString(),
      ...(scanCursor === undefined ? {} : { cursorOrdinal: scanCursor.toString() }),
      ...(truncatedReason === undefined ? {} : { truncatedReason, direction }),
    },
  };
}
