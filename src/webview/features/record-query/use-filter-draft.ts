import { useEffect, useMemo, useState } from 'react';
import type { ColumnSpec, RowFilter, RowFilterOperator } from '@shared/types';
import { buildStructuredFilter } from './model';

const filterOperators: Array<{ value: RowFilterOperator; label: string; needsValue: boolean }> = [
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'starts_with', label: 'starts with', needsValue: true },
  { value: 'ends_with', label: 'ends with', needsValue: true },
  { value: 'eq', label: 'equals', needsValue: true },
  { value: 'ne', label: 'not equal', needsValue: true },
  { value: 'lt', label: 'less than', needsValue: true },
  { value: 'lte', label: 'at most', needsValue: true },
  { value: 'gt', label: 'greater than', needsValue: true },
  { value: 'gte', label: 'at least', needsValue: true },
  { value: 'exists', label: 'exists', needsValue: false },
  { value: 'is_null', label: 'is null', needsValue: false },
  { value: 'kind_is', label: 'kind is', needsValue: true },
];

/** Both filter surfaces edit this draft. Their callers decide when to apply it. */
export function useFilterDraft(initial: RowFilter | undefined, filterableColumns: readonly ColumnSpec[]) {
  const [filterColumnId, setFilterColumnId] = useState(initial?.columnId ?? '');
  const [filterOperator, setFilterOperator] = useState<RowFilterOperator>(initial?.operator ?? 'contains');
  const [filterValue, setFilterValue] = useState(initial?.value === undefined ? '' : String(initial.value));
  const [filterCaseSensitive, setFilterCaseSensitive] = useState(initial?.caseSensitive ?? false);
  const selectedColumn = useMemo(
    () => filterableColumns.find(column => column.id === filterColumnId),
    [filterColumnId, filterableColumns],
  );
  const availableOperators = useMemo(
    () => selectedColumn?.source === 'profile' ? filterOperators.filter(operator => operator.value !== 'kind_is') : filterOperators,
    [selectedColumn],
  );

  useEffect(() => {
    const firstColumn = filterableColumns[0];
    if (firstColumn !== undefined && !filterableColumns.some(column => column.id === filterColumnId)) {
      setFilterColumnId(firstColumn.id);
    }
  }, [filterColumnId, filterableColumns]);

  useEffect(() => {
    if (availableOperators.some(operator => operator.value === filterOperator)) return;
    const fallback = availableOperators[0]?.value;
    if (fallback !== undefined) setFilterOperator(fallback);
  }, [availableOperators, filterOperator]);

  const buildFilter = () => buildStructuredFilter({
    columnId: filterColumnId, operator: filterOperator, value: filterValue, caseSensitive: filterCaseSensitive,
    selectedColumn, filterColumns: filterableColumns,
  });

  return {
    controls: {
      filterColumnId, filterOperator, filterOperators: availableOperators, filterValue, filterCaseSensitive,
      onFilterColumnChange: setFilterColumnId, onFilterOperatorChange: setFilterOperator,
      onFilterValueChange: setFilterValue, onFilterCaseSensitiveChange: setFilterCaseSensitive,
    },
    buildFilter,
    clearValue: () => setFilterValue(''),
  };
}
