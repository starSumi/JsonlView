import { useMemo } from 'react';
import type { WorkspaceState } from '@webview/state';
import { selectedRecordColumnIds, workspaceAvailableColumns, workspaceBaseColumns, workspaceRecordColumnLimit,
  workspaceTableColumns } from './projections';

/** Resolve one shared source-column binding for table presentation, chooser and exact dataset actions. */
export function useWorkspaceColumns(state: WorkspaceState) {
  const baseColumns = useMemo(() => workspaceBaseColumns(state.columns, state.rows), [state.columns, state.rows]);
  const availableColumns = useMemo(() => workspaceAvailableColumns(baseColumns, state.schema, state.columnVisibility),
    [baseColumns, state.schema, state.columnVisibility]);
  const tableColumns = useMemo(() => workspaceTableColumns(baseColumns, state.columnVisibility, state.columnOrder),
    [baseColumns, state.columnVisibility, state.columnOrder]);
  return { baseColumns, availableColumns, tableColumns, filterableColumns: availableColumns,
    selectedRecordIds: selectedRecordColumnIds(baseColumns, state.schema, state.columnVisibility),
    recordColumnLimit: workspaceRecordColumnLimit(baseColumns) };
}
