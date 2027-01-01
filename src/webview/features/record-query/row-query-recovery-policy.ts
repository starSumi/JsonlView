import type { ColumnSpec, RowPage, RowSort } from '@shared/types';
import type { WireRowScanBudget } from '@shared/scan-budget';
import type { QueryMode } from '@webview/state';
import {
  rowsOptionsAfterEmptyRebuild,
  rowsOptionsAfterOpened,
  rowsOptionsAfterOpenedRequest,
  rowsOptionsAfterRebuild,
  rowsOptionsForViewport,
  type RebuildRowsOptions,
} from '@webview/paging';
import { snapshotIdentityChanged, type AcceptedSnapshotIdentity } from '@webview/snapshot-identity';
import { createFilterScanBudget, isPhysicalOrdinalSort } from './model';

export interface AcceptedSnapshotFlags {
  readonly firstOpenedSession: boolean;
  readonly openedGenerationChanged: boolean;
  readonly openedProjectionChanged?: boolean;
  readonly retiredDatasetOwner?: boolean;
}

export interface PageNavigation {
  readonly firstOrdinal?: string | undefined;
  readonly lastOrdinal?: string | undefined;
  readonly anchorOrdinal?: string | undefined;
  readonly sortNextOffset?: string | undefined;
  readonly scan?: RowPage['scan'] | undefined;
  readonly hasBefore?: boolean;
  readonly hasAfter?: boolean;
}

export interface RecoveryRowsOptions extends Readonly<RebuildRowsOptions> {
  readonly queryMode?: QueryMode;
  readonly navigation?: 'logical' | 'physical';
  readonly sort?: RowSort;
  readonly scanBudget?: WireRowScanBudget;
  /** Original examined range, independent of each replay's execution deadline. */
  readonly scanWindow?: Readonly<{ records: number; bytes?: string }>;
}

export interface QueryWindowReplay {
  readonly limit: number;
  readonly options: RecoveryRowsOptions;
}

export interface QueryViewport extends AcceptedSnapshotIdentity {
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly firstVisibleOrdinal?: string;
  readonly windowFirstOrdinal?: string;
  readonly sortDirection?: 'asc' | 'desc';
  readonly queryWindow?: QueryWindowReplay;
}

export interface PendingViewportIntent extends AcceptedSnapshotIdentity {
  readonly requestId: string;
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly options: RecoveryRowsOptions;
  readonly preserveOnRebuild: boolean;
  readonly restoreAfterRebuild: boolean;
}

export interface PendingRowsRequest extends PendingViewportIntent {
  readonly followsTail?: boolean;
  readonly preservesAnchor?: boolean;
  readonly retryColumns: {
    readonly columns?: readonly ColumnSpec[];
    readonly filterColumns: readonly ColumnSpec[];
  };
}

export interface RebuildViewportCapture extends AcceptedSnapshotIdentity {
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly viewportQuery: string;
  readonly firstVisibleOrdinal?: string;
  readonly windowFirstOrdinal?: string;
  readonly sortDirection?: 'asc' | 'desc';
  readonly queryWindow?: QueryWindowReplay;
  readonly pageText: string;
  readonly options: RecoveryRowsOptions;
}

export interface RebuildViewportIntent extends RebuildViewportCapture {
  readonly requestId: string;
}

export type RestoreViewportPhase = 'initial' | 'waiting-index' | 'retrying';

export interface RestoreViewportIntent extends AcceptedSnapshotIdentity {
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly requestId: string;
  readonly firstVisibleOrdinal?: string;
  readonly windowFirstOrdinal?: string;
  readonly sortDirection?: 'asc' | 'desc';
  readonly queryWindow?: QueryWindowReplay;
  readonly pageText: string;
  readonly phase: RestoreViewportPhase;
  readonly requestedOptions?: RecoveryRowsOptions;
}

function replayScanWindow(scan: RowPage['scan']): RecoveryRowsOptions['scanWindow'] {
  if (scan?.truncatedReason === undefined) return undefined;
  let examinedRecords: bigint;
  let examinedBytes: bigint;
  try {
    examinedRecords = BigInt(scan.examinedRecords);
    examinedBytes = BigInt(scan.examinedBytes);
  } catch {
    return { records: 0 };
  }
  if (examinedRecords <= 0n) return { records: 0 };
  const maxExaminedRecords = Number(examinedRecords);
  if (!Number.isSafeInteger(maxExaminedRecords) || maxExaminedRecords <= 0) return { records: 0 };
  return {
    records: maxExaminedRecords,
    ...(examinedBytes > 0n ? { bytes: examinedBytes.toString() } : {}),
  };
}

export function operationScanBudget(options: RecoveryRowsOptions | undefined, replay: boolean): WireRowScanBudget | undefined {
  const window = options?.scanWindow;
  if (window !== undefined) {
    // Zero progress is an empty frozen range, not permission to scan anew.
    if (window.records === 0) return { deadlineEpochMs: Date.now() };
    return { maxExaminedRecords: window.records,
      ...(window.bytes === undefined ? {} : { maxExaminedBytes: window.bytes }),
      deadlineEpochMs: createFilterScanBudget().deadlineEpochMs };
  }
  const budget = options?.scanBudget;
  return budget === undefined ? undefined : { ...budget,
    ...(replay ? { deadlineEpochMs: createFilterScanBudget().deadlineEpochMs } : {}) };
}

export function queryWindowForPage(
  page: RowPage,
  requested: RecoveryRowsOptions | undefined,
  limit: number,
): QueryWindowReplay | undefined {
  if (page.sort === undefined || requested?.sort === undefined
    || requested.sort.columnId !== page.sort.columnId || requested.sort.direction !== page.sort.direction) return undefined;
  // A slower replay must not replace the original range with its smaller progress.
  const scanWindow = requested.scanWindow ?? replayScanWindow(page.scan);
  const sort = { ...requested.sort };
  if (requested.navigation === 'physical' && requested.direction !== undefined && isPhysicalOrdinalSort(sort)) {
    const anchorOrdinal = requested.anchorOrdinal
      ?? (requested.direction === 'backward' ? page.indexedRecords : undefined);
    return { limit, options: { navigation: 'physical', sort, direction: requested.direction,
      ...(anchorOrdinal === undefined ? {} : { anchorOrdinal }),
      ...(requested.queryMode === undefined ? {} : { queryMode: requested.queryMode }),
      ...(scanWindow === undefined ? {} : { scanWindow }) } };
  }
  // A sorted offset is a matching rank, never an ordinal or a physical scan boundary.
  return { limit, options: { navigation: 'logical', sort, sortOffset: requested.sortOffset ?? '0',
    ...(requested.queryMode === undefined ? {} : { queryMode: requested.queryMode }),
    ...(scanWindow === undefined ? {} : { scanWindow }) } };
}

export function copyOptions(options: RecoveryRowsOptions): RecoveryRowsOptions {
  return {
    ...options,
    ...(options.sort === undefined ? {} : { sort: { ...options.sort } }),
    ...(options.scanBudget === undefined ? {} : { scanBudget: { ...options.scanBudget } }),
    ...(options.scanWindow === undefined ? {} : { scanWindow: { ...options.scanWindow } }),
  };
}

function copyQueryWindow(window: QueryWindowReplay | undefined): QueryWindowReplay | undefined {
  return window === undefined ? undefined : {
    ...window,
    options: copyOptions(window.options),
  };
}

function windowReplayOptions(
  window: QueryWindowReplay | undefined,
  pageSize: number | undefined,
): RecoveryRowsOptions | undefined {
  if (window === undefined || (pageSize !== undefined && window.limit !== pageSize)) return undefined;
  return copyOptions(window.options);
}

/** Capture before cancellation; a pending explicit page-one intent remains {}. */
export function captureRebuild(input: {
  readonly session: AcceptedSnapshotIdentity;
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly followMode: boolean;
  readonly pageText: string;
  readonly pageSize: number;
  readonly renderedFirstOrdinal?: string | undefined;
  readonly viewport?: QueryViewport | undefined;
  readonly pending?: PendingViewportIntent | undefined;
}): RebuildViewportCapture {
  const saved = input.viewport;
  const savedBelongsToSession = saved !== undefined
    && !snapshotIdentityChanged(saved, input.session);
  const viewportQuery = savedBelongsToSession ? saved.query : input.query;
  const viewportMode = savedBelongsToSession ? saved.queryMode ?? 'text' : input.queryMode ?? 'text';
  const queryMatchesViewport = viewportQuery === input.query
    && viewportMode === (input.queryMode ?? 'text');
  const pending = input.pending;
  const pendingMatchesSession = pending !== undefined
    && !snapshotIdentityChanged(pending, input.session)
    && pending.query === input.query
    && (pending.queryMode ?? 'text') === (input.queryMode ?? 'text')
    && pending.preserveOnRebuild;
  const firstVisibleOrdinal = queryMatchesViewport
    ? savedBelongsToSession ? saved.firstVisibleOrdinal : input.renderedFirstOrdinal
    : undefined;
  const windowFirstOrdinal = queryMatchesViewport
    ? savedBelongsToSession ? saved.windowFirstOrdinal : input.renderedFirstOrdinal
    : undefined;
  const pageText = queryMatchesViewport ? input.pageText : '1';
  const queryWindow = queryMatchesViewport && savedBelongsToSession
    ? copyQueryWindow(saved.queryWindow) : undefined;
  const replayOptions = windowReplayOptions(queryWindow, input.pageSize);
  return {
    ...input.session,
    query: input.query,
    ...(input.queryMode === undefined ? {} : { queryMode: input.queryMode }),
    viewportQuery,
    ...(firstVisibleOrdinal === undefined ? {} : { firstVisibleOrdinal }),
    ...(windowFirstOrdinal === undefined ? {} : { windowFirstOrdinal }),
    ...(saved?.sortDirection === undefined ? {} : { sortDirection: saved.sortDirection }),
    ...(queryWindow === undefined ? {} : { queryWindow }),
    pageText,
    options: { ...copyOptions(input.followMode ? rowsOptionsForViewport(
      windowFirstOrdinal ?? firstVisibleOrdinal, pageText, input.pageSize, true, undefined,
      saved?.sortDirection ?? 'asc')
      : pendingMatchesSession ? pending.options : replayOptions ?? rowsOptionsForViewport(
      windowFirstOrdinal ?? firstVisibleOrdinal,
      pageText,
      input.pageSize,
      input.followMode,
      undefined,
      saved?.sortDirection ?? 'asc',
    )), ...(input.queryMode === undefined ? {} : { queryMode: input.queryMode }) },
  };
}

export type OpenedRecoveryDecision =
  | { readonly kind: 'none' }
  | {
    readonly kind: 'restore';
    readonly options: RecoveryRowsOptions;
    readonly query?: string;
    readonly replacesSnapshot: boolean;
    readonly restore?: RestoreViewportIntent;
  };

/** App supplies accepted snapshot flags; the policy never admits a wire message. */
export function planOpened(input: {
  readonly opened: AcceptedSnapshotIdentity;
  readonly firstOpenedSession: boolean;
  readonly snapshotChanged: boolean;
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly followMode: boolean;
  readonly pageText: string;
  readonly pageSize?: number;
  readonly viewport?: QueryViewport | undefined;
  readonly pending?: PendingViewportIntent | undefined;
  readonly rebuild?: RebuildViewportIntent | undefined;
}): OpenedRecoveryDecision {
  if (!input.snapshotChanged) return { kind: 'none' };
  const saved = input.viewport;
  const pending = input.pending;
  const rebuild = input.rebuild;
  const prior = saved ?? pending ?? rebuild;
  const replacesSnapshot = !input.firstOpenedSession
    && prior !== undefined
    && prior.documentId === input.opened.documentId
    && snapshotIdentityChanged(prior, input.opened);
  const pendingRebuild = replacesSnapshot && pending !== undefined
    && pending.preserveOnRebuild
    && pending.documentId === input.opened.documentId
    && snapshotIdentityChanged(pending, input.opened)
    ? pending : undefined;
  const manualRebuild = replacesSnapshot && rebuild !== undefined
    && rebuild.documentId === input.opened.documentId
    && snapshotIdentityChanged(rebuild, input.opened)
    ? rebuild : undefined;
  const viewportQuery = pendingRebuild?.query ?? manualRebuild?.viewportQuery ?? saved?.query;
  const viewportMode = pendingRebuild?.queryMode ?? manualRebuild?.queryMode ?? saved?.queryMode ?? 'text';
  const queryMatchesViewport = (viewportQuery === undefined || viewportQuery === input.query)
    && viewportMode === (input.queryMode ?? 'text');
  const resumeRows: RecoveryRowsOptions | undefined = replacesSnapshot && !input.followMode
    ? queryMatchesViewport
      ? pendingRebuild?.options ?? manualRebuild?.options
        ?? windowReplayOptions(saved?.queryWindow, input.pageSize)
        ?? rowsOptionsAfterRebuild(saved?.windowFirstOrdinal ?? saved?.firstVisibleOrdinal,
          false, saved?.sortDirection ?? 'asc')
      : {}
    : undefined;
  const candidateQuery = pendingRebuild?.query ?? manualRebuild?.query ?? saved?.query;
  const query = replacesSnapshot && candidateQuery === input.query && queryMatchesViewport ? candidateQuery : undefined;
  const openedRows = rowsOptionsAfterOpened(
    input.firstOpenedSession ? undefined : prior,
    input.opened,
    input.followMode,
  ) ?? rowsOptionsAfterRebuild(prior === undefined ? undefined : saved?.windowFirstOrdinal ?? saved?.firstVisibleOrdinal,
    input.followMode, saved?.sortDirection ?? 'asc');
  const firstVisibleOrdinal = manualRebuild?.firstVisibleOrdinal
    ?? (queryMatchesViewport ? saved?.firstVisibleOrdinal : undefined);
  const windowFirstOrdinal = manualRebuild?.windowFirstOrdinal
    ?? (queryMatchesViewport ? saved?.windowFirstOrdinal : undefined);
  const queryWindow = manualRebuild?.queryWindow
    ?? (queryMatchesViewport ? copyQueryWindow(saved?.queryWindow) : undefined);
  const pageText = manualRebuild?.pageText ?? (queryMatchesViewport ? input.pageText : '1');
  const queryMode = resumeRows?.queryMode ?? input.queryMode;
  return {
    kind: 'restore',
    options: { ...copyOptions(rowsOptionsAfterOpenedRequest(openedRows, resumeRows, input.followMode)),
      ...(queryMode === undefined ? {} : { queryMode }) },
    ...(query === undefined ? {} : { query }),
    replacesSnapshot,
    ...(replacesSnapshot && !input.followMode ? {
      restore: {
        ...input.opened,
        query: query ?? input.query,
        ...(queryMode === undefined ? {} : { queryMode }),
        ...(firstVisibleOrdinal === undefined ? {} : { firstVisibleOrdinal }),
        ...(windowFirstOrdinal === undefined ? {} : { windowFirstOrdinal }),
        ...(saved?.sortDirection === undefined ? {} : { sortDirection: saved.sortDirection }),
        ...(queryWindow === undefined ? {} : { queryWindow }),
        pageText,
        requestId: '',
        phase: 'initial' as const,
      },
    } : {}),
  };
}

export type EmptyRestoreDecision =
  | { readonly kind: 'wait-index'; readonly restore: RestoreViewportIntent }
  | { readonly kind: 'retry'; readonly options: RecoveryRowsOptions; readonly restore: RestoreViewportIntent }
  | { readonly kind: 'stop' };

/** A pending page can differ from the old visible anchor, including page one. */
function firstOrdinalForRestore(restore: RestoreViewportIntent, pageSize: number,
  requested: RecoveryRowsOptions | undefined): string | undefined {
  if (requested === undefined || requested.sortOffset !== undefined) return restore.firstVisibleOrdinal;
  if (requested.anchorOrdinal === undefined) return requested.direction === 'backward' ? restore.firstVisibleOrdinal : '0';
  try {
    const anchor = BigInt(requested.anchorOrdinal);
    const first = requested.direction === 'backward'
      ? anchor - BigInt(Math.max(1, Math.floor(pageSize))) : anchor + 1n;
    return (first < 0n ? 0n : first).toString();
  } catch { return restore.firstVisibleOrdinal; }
}

/** A completed empty restore permits at most one distinct clamped request. */
export function planEmptyRestore(input: {
  readonly restore: RestoreViewportIntent;
  readonly session: AcceptedSnapshotIdentity;
  readonly query: string;
  readonly queryMode?: QueryMode;
  readonly followMode: boolean;
  readonly invalidated: boolean;
  readonly pageSize: number;
  readonly indexingComplete: boolean;
  readonly totalRecords?: string | undefined;
  readonly requestedOptions?: RecoveryRowsOptions | undefined;
  readonly matchedRecords?: string | undefined;
  readonly scanTruncated?: boolean;
}): EmptyRestoreDecision {
  const restore = input.restore;
  const requested = input.requestedOptions ?? restore.requestedOptions;
  if (input.invalidated || input.followMode || restore.query !== input.query
    || (restore.queryMode ?? 'text') !== (input.queryMode ?? 'text')
    || snapshotIdentityChanged(restore, input.session) || restore.phase === 'retrying') {
    return { kind: 'stop' };
  }
  // An incomplete physical scan is not evidence that the requested window is empty.
  if (input.scanTruncated && requested?.sort !== undefined
    && (requested.sort.columnId === '__ordinal' || requested.sort.columnId === '$ordinal')
    && requested.sortOffset === undefined) return { kind: 'stop' };
  // Partial index progress is not a source-size or matched-count authority.
  if (!input.indexingComplete && input.totalRecords === undefined) {
    return { kind: 'wait-index', restore: { ...restore, phase: 'waiting-index',
      ...(requested === undefined ? {} : { requestedOptions: copyOptions(requested) }) } };
  }
  const fallback = rowsOptionsAfterEmptyRebuild(
    firstOrdinalForRestore(restore, input.pageSize, requested),
    restore.pageText,
    input.pageSize,
    input.totalRecords,
    restore.query,
    requested?.sortOffset,
    input.matchedRecords,
    input.scanTruncated,
  );
  if (fallback === undefined) {
    return input.totalRecords === undefined && !input.indexingComplete
      ? { kind: 'wait-index', restore: { ...restore, phase: 'waiting-index' } }
      : { kind: 'stop' };
  }
  if (input.totalRecords === '0' || (requested !== undefined
    && requested.anchorOrdinal === fallback.anchorOrdinal
    && requested.direction === fallback.direction
    && requested.sortOffset === fallback.sortOffset)) {
    return { kind: 'stop' };
  }
  return {
    kind: 'retry',
    options: { ...copyOptions(fallback), ...(restore.queryMode === undefined ? {} : { queryMode: restore.queryMode }) },
    restore: { ...restore, phase: 'retrying' },
  };
}
