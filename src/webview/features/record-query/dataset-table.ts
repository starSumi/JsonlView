import type { ColumnSpec, FieldPath, JsonScalar, RowFilter } from '@shared/types';
import { legacyRowProjectionPlan, rowProjectionPlanCovers } from '@shared/row-projection';
import type { WorkspaceState } from '@webview/state';
import { analyzeDatasetColumns, datasetColumnIdentity, type DatasetPageColumnAnalysis } from '@webview/dataset-column-analysis';
import { summarizeVisibleDatasetRows } from '@webview/dataset-page-analysis';
import type { DatasetColumnDistribution } from '@widgets/insights-panel';
import { acceptedWaterfallScope } from './accepted-page';

/** The old Generic entry and the explicit Dataset Profile share one transition. */
export function datasetTableEligible(state: Pick<WorkspaceState, 'summary'>): boolean {
  return state.summary?.profileId === 'generic' || state.summary?.profileId === 'dataset';
}

/** Width, labels and presentation order do not establish source identity. */
export function datasetColumnSetKey(columns: readonly ColumnSpec[]): string {
  return JSON.stringify(columns.filter(column => column.source === 'record')
    .map(column => datasetColumnIdentity(column)?.key ?? JSON.stringify([column.id, column.path])).sort());
}

export function datasetTablePageIdentity(state: WorkspaceState, readerKey: string, columnSetKey: string): string | undefined {
  if (state.summary?.profileId !== 'dataset' || state.phase === 'error' || state.invalidationReason !== undefined
    || state.pending.rows || state.pending.profile || state.pending.rebuild
    || state.pageProjectionProfileId !== state.summary?.profileId
    || !state.page || !rowProjectionPlanCovers(state.page.projection ?? legacyRowProjectionPlan(state.pageProjectionProfileId),
      { conversation: true, dataset: true })
    || state.rows.some(row => row.profile !== undefined && row.profile.profileId !== state.summary?.profileId)) return undefined;
  const scope = acceptedWaterfallScope(state, readerKey);
  return scope === undefined ? undefined : JSON.stringify([scope, columnSetKey]);
}

export function datasetTableSummary(state: WorkspaceState) {
  return summarizeVisibleDatasetRows(state.rows, state.page?.scan?.truncatedReason !== undefined);
}

export function datasetTableColumns(state: Pick<WorkspaceState, 'rows' | 'page'>, columns: readonly ColumnSpec[]): DatasetPageColumnAnalysis {
  return analyzeDatasetColumns(state.rows, columns.filter(column => column.source === 'record'),
    state.page?.scan?.truncatedReason !== undefined);
}

function supportedColumn(columns: readonly ColumnSpec[], key: string): ColumnSpec | undefined {
  return columns.find(column => datasetColumnIdentity(column)?.key === key);
}

export function datasetTableDistributions(analysis: DatasetPageColumnAnalysis, filterColumns: readonly ColumnSpec[]): DatasetColumnDistribution[] {
  return analysis.columns.map(column => ({
    columnId: column.identity.columnId, field: column.label, counts: column.counts,
    ...(column.numeric === undefined ? {} : { numeric: column.numeric }),
    ...(column.textLength === undefined ? {} : { textLength: column.textLength }),
    categories: column.categories.candidates.map(candidate => {
      const supported = supportedColumn(filterColumns, column.identity.key) !== undefined;
      return { label: candidate.label, value: candidate.filterValue, count: candidate.estimatedCount,
        errorBound: candidate.errorBound,
        ...(candidate.exact && supported ? { exact: true, path: column.identity.path }
          : candidate.exact ? {} : { exact: false }) };
    }),
  }));
}

/** Revalidate both the observed primitive and its current ID/path binding at dispatch. */
export function exactDatasetCategoryFilter(
  analysis: DatasetPageColumnAnalysis, filterColumns: readonly ColumnSpec[], path: FieldPath, value: JsonScalar,
): RowFilter | undefined {
  const column = analysis.columns.find(item => JSON.stringify(item.identity.path.tokens) === JSON.stringify(path.tokens));
  if (!column || !supportedColumn(filterColumns, column.identity.key)
    || !column.categories.candidates.some(candidate => candidate.exact && candidate.filterValue === value)) return undefined;
  return { columnId: column.identity.columnId, source: 'record', path: column.identity.path, operator: 'eq', value };
}
