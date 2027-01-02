import type { NormalizedScanBudget } from '@shared/scan-budget';
import {
  MAX_TABLE_COLUMNS,
  type AgentRowProjection,
  type RowPage,
  type RowProjectionPlan,
  type RowSort,
  type ScanTruncationReason,
} from '@shared/types';
import type { ForwardPageReadWindow } from './forward-page-read-window';
import type { GetRowsOptions } from './jsonl-engine-types';
import { withAsyncTrace, withTrace, type QueryTimingContext } from './query-timing';
import type { HydratedRecord, RecordHydrator } from './record-hydrator';
import { defaultColumns, projectRow } from './row-projector';
import { isScanDeadlineReached, scanLimitBeforeHydration } from './scan-admission';
import type { ProgressiveSchemaTracker } from './schema';
import type { AdaptiveSegmentIndex } from './segment-index';
import type { ReadWaitObserver } from './snapshot-fingerprint';

interface PhysicalRowPageDependencies {
  readonly index: Pick<AdaptiveSegmentIndex, 'ensureOrdinal' | 'finish' | 'getRecord' | 'indexedRecords' | 'totalRecords'>;
  readonly hydrator: Pick<RecordHydrator, 'hydrate'>;
  readonly schema: Pick<ProgressiveSchemaTracker, 'suggestedPaths'>;
  readonly defaultColumnLimit: number;
  readonly rowPreviewCharacters: number;
  readonly matches: (hydrated: HydratedRecord, profile: AgentRowProjection | undefined) => boolean;
  readonly assertSnapshot: () => Promise<void>;
}

interface PhysicalRowPageRequest {
  readonly options: Pick<GetRowsOptions, 'columns' | 'enricher' | 'onHydrated' | 'predicate' | 'projection'>;
  readonly anchor: bigint | undefined;
  readonly direction: NonNullable<GetRowsOptions['direction']>;
  readonly limit: number;
  readonly returnedByteLimit: bigint;
  readonly sort: RowSort | undefined;
  readonly materializeRows: boolean;
  readonly projection: RowProjectionPlan;
  readonly scanBudget: NormalizedScanBudget | undefined;
  readonly readWindow: ForwardPageReadWindow | undefined;
  readonly guard: () => void;
  readonly timing: QueryTimingContext;
  readonly onReadWait: ReadWaitObserver | undefined;
}

/** Read adjacent rows from an exclusive physical cursor and verify the snapshot before returning. */
export async function scanPhysicalRowPage(
  request: PhysicalRowPageRequest,
  dependencies: PhysicalRowPageDependencies,
): Promise<RowPage> {
  const { options, anchor, direction, limit, returnedByteLimit, sort, materializeRows, projection,
    scanBudget, readWindow, guard, timing, onReadWait } = request;
  const { index, hydrator, schema, defaultColumnLimit, rowPreviewCharacters, matches, assertSnapshot } = dependencies;
  const collected: Array<{ hydrated: HydratedRecord; profile?: AgentRowProjection }> = [];
  let retainedBytes = 0n;
  let stoppedByBudget = false;
  let examinedRecords = 0n;
  let examinedBytes = 0n;
  let scanCursor: bigint | undefined;
  let scanTruncatedReason: ScanTruncationReason | undefined;
  let sawUninspectableRecord = false;

  const ordinalStep = direction === 'forward' ? 1n : -1n;
  let ordinal: bigint;
  if (direction === 'forward') {
    ordinal = anchor === undefined ? 0n : anchor + 1n;
  } else if (anchor === undefined) {
    await withAsyncTrace(timing, 'indexWorkMs', () => index.finish(guard, onReadWait));
    ordinal = index.indexedRecords - 1n;
  } else if (await withAsyncTrace(timing, 'indexWorkMs', () => index.ensureOrdinal(anchor, guard, onReadWait))) {
    ordinal = anchor - 1n;
  } else {
    ordinal = index.indexedRecords - 1n;
  }

  // Probe for one extra match to distinguish a complete page from one
  // with more matches or a truncated scan.
  for (; ordinal >= 0n && collected.length <= limit; ordinal += ordinalStep) {
    guard();
    // Check the deadline before touching the index. Probe the next ref
    // before record/byte limits so an exact budget at EOF stays complete.
    if (isScanDeadlineReached(scanBudget)) {
      scanTruncatedReason = 'time_limit';
      break;
    }
    const internal = await withAsyncTrace(timing, 'indexWorkMs', () =>
      index.getRecord(ordinal, guard, onReadWait));
    if (internal === undefined) break;
    scanTruncatedReason = scanLimitBeforeHydration(
      scanBudget,
      examinedRecords,
      examinedBytes,
      internal.contentByteLength,
    );
    if (scanTruncatedReason !== undefined) break;
    if (
      collected.length > 0
      && retainedBytes + internal.contentByteLength > returnedByteLimit
    ) {
      // Leave this record unconsumed for the next page.
      stoppedByBudget = true;
      scanTruncatedReason = 'hydration_limit';
      break;
    }
    const candidate = await hydrator.hydrate(internal, guard, false, readWindow, timing, onReadWait);
    options.onHydrated?.({ value: candidate.value, ref: candidate.ref, parseState: candidate.state });
    guard();
    if (options.predicate !== undefined && candidate.value === undefined) {
      sawUninspectableRecord = true;
    }
    const profile = candidate.value === undefined
      ? undefined
      : withTrace(timing, 'projectionMs', () => options.enricher?.project(candidate.value, candidate.ref));
    if (withTrace(timing, 'projectionMs', () =>
      matches(candidate, profile))) {
      collected.push(profile === undefined ? { hydrated: candidate } : { hydrated: candidate, profile });
      retainedBytes += candidate.internal.contentByteLength;
    }
    examinedRecords += 1n;
    examinedBytes += internal.contentByteLength;
    scanCursor = ordinal;
  }

  const hasExtra = collected.length > limit
    || stoppedByBudget
    || scanTruncatedReason !== undefined
    || sawUninspectableRecord;
  if (scanTruncatedReason === undefined && sawUninspectableRecord) {
    scanTruncatedReason = 'uninspectable_record';
  }
  let selected = collected.slice(0, limit);
  if (direction === 'backward') selected = selected.reverse();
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
  const lastOrdinal = selected[selected.length - 1]?.hydrated.internal.ordinal;
  // When the bounded probe collected one extra matching row, keep the
  // continuation cursor at the visible page boundary. Returning the
  // last examined ordinal would skip that extra row on the next page.
  const continuationCursor = collected.length > limit && selected.length > 0
    ? (direction === 'forward' ? lastOrdinal : firstOrdinal)
    : scanCursor;
  const total = index.totalRecords;
  const cursorAdvanced = continuationCursor !== undefined && (anchor === undefined
    || (direction === 'forward' ? continuationCursor > anchor : continuationCursor < anchor));
  const hasPhysicalRemainder = continuationCursor !== undefined && (direction === 'forward'
    ? total === undefined || continuationCursor + 1n < total
    : continuationCursor > 0n);
  const canContinue = hasExtra && cursorAdvanced && hasPhysicalRemainder;
  const hasBefore = direction === 'backward'
    ? canContinue
    : firstOrdinal !== undefined ? firstOrdinal > 0n : anchor !== undefined && anchor > 0n;
  const hasAfter = direction === 'forward'
    ? canContinue
    : lastOrdinal !== undefined ? (total === undefined || lastOrdinal + 1n < total)
      : anchor !== undefined && (total === undefined || anchor + 1n < total);
  // The scan selects an adjacent physical window; the ordinal sort controls presentation.
  if (sort?.direction === 'desc') rows.reverse();

  await withAsyncTrace(timing, 'snapshotCheckMs', assertSnapshot);

  return {
    rows,
    columns,
    ...(options.projection === undefined ? {} : { projection }),
    anchorOrdinal: direction === 'forward'
      ? (lastOrdinal ?? anchor ?? 0n).toString()
      : (firstOrdinal ?? anchor ?? 0n).toString(),
    hasBefore: sort?.direction === 'desc' ? hasAfter : hasBefore,
    hasAfter: sort?.direction === 'desc' ? hasBefore : hasAfter,
    ...(sort === undefined ? {} : { sort }),
    indexedRecords: index.indexedRecords.toString(),
    ...(total === undefined ? {} : { totalRecords: total.toString() }),
    ...(sort === undefined && scanBudget === undefined && !stoppedByBudget && scanTruncatedReason === undefined ? {} : {
      scan: {
        examinedRecords: examinedRecords.toString(),
        examinedBytes: examinedBytes.toString(),
        ...(continuationCursor === undefined ? {} : { cursorOrdinal: continuationCursor.toString() }),
        ...(sort === undefined && scanTruncatedReason === undefined ? {} : { direction }),
        ...(scanTruncatedReason === undefined ? {} : { truncatedReason: scanTruncatedReason }),
      },
    }),
  };
}
