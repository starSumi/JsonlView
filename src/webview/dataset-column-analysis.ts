import type { CellProjection, ColumnSpec, FieldPath, JsonKind, RowProjection } from '@shared/types';
import { recordColumnForPath } from './format';

export const DATASET_COLUMN_ANALYSIS_LIMITS = Object.freeze({
  rows: 256, columns: 32, bins: 8, categories: 8, keyCodeUnits: 512, labelCodePoints: 80,
});

export interface DatasetColumnIdentity {
  key: string;
  columnId: string;
  source: 'record';
  path: FieldPath;
}

export interface DatasetColumnCategory {
  /** Bounded type prefix plus JSON scalar encoding; compared in ordinal order. */
  key: string;
  kind: 'string' | 'number' | 'boolean';
  filterValue: string | number | boolean;
  label: string;
  labelTruncated: boolean;
  /** Among complete observed values, frequency is in [estimatedCount - errorBound, estimatedCount]. */
  estimatedCount: number;
  errorBound: number;
  /** Applies to this accepted page only; requires no omissions, partial sampling or replacement. */
  exact: boolean;
}

export interface DatasetColumnNumericSummary {
  count: number;
  min: number;
  max: number;
  mean: number;
  /** Half-open ranges, except for the last bin, which includes its upper bound. */
  bins: Array<{ lower: number; upper: number; upperInclusive: boolean; count: number }>;
}

export interface DatasetColumnAnalysis {
  identity: DatasetColumnIdentity;
  label: string;
  labelTruncated: boolean;
  /** Disjoint observations; their sum equals coverage.sampledRecords. */
  counts: {
    missing: number; null: number; emptyString: number; string: number; number: number; boolean: number;
    emptyArray: number; array: number; object: number; unavailable: number; unsupported: number;
  };
  /** Omitted/incomplete values; unavailable records and unknown kinds use scalar. */
  unavailableValues: { array: number; object: number; scalar: number };
  numeric?: DatasetColumnNumericSummary;
  /** Complete scalar strings only; UTF-16 code units, not token estimates. */
  textLength?: DatasetColumnNumericSummary;
  categories: {
    candidates: DatasetColumnCategory[];
    observedValues: number;
    /** Strings beyond the key budget are omitted, with no retained filter value. */
    omittedValues: number;
    exact: boolean;
    truncated: boolean;
  };
  truncated: boolean;
}

export interface DatasetPageColumnAnalysis {
  scope: 'visible-page';
  coverage: {
    requestedRecords: number; sampledRecords: number;
    requestedColumns: number; sampledColumns: number;
    skippedColumns: number; partial: boolean;
  };
  truncation: { rows: boolean; columns: boolean; values: boolean; categories: boolean; labels: boolean };
  truncated: boolean;
  columns: DatasetColumnAnalysis[];
}

/** Identity excludes presentation-only label/width and snapshots the supplied path. */
export function datasetColumnIdentity(column: ColumnSpec): DatasetColumnIdentity | undefined {
  if (column.source !== 'record' || column.path === undefined) return undefined;
  // Exact filters require the same ID/path binding as selectable record columns.
  if (recordColumnForPath(column.path)?.id !== column.id) return undefined;
  const path = { tokens: column.path.tokens.map((token) => ({ ...token })) };
  return {
    key: JSON.stringify([column.source, column.id, path.tokens.map(({ kind, value }) => [kind, value])]),
    columnId: column.id, source: 'record', path,
  };
}

export function sameDatasetColumnIdentity(
  left: DatasetColumnIdentity | undefined,
  right: DatasetColumnIdentity | undefined,
): boolean {
  return left !== undefined && right !== undefined && left.key === right.key;
}

function boundedLabel(value: string): { label: string; labelTruncated: boolean } {
  const points: string[] = [];
  for (const point of value) {
    if (points.length === DATASET_COLUMN_ANALYSIS_LIMITS.labelCodePoints) {
      points[points.length - 1] = '…';
      return { label: points.join(''), labelTruncated: true };
    }
    points.push(point);
  }
  return { label: points.join(''), labelTruncated: false };
}

function categoryKey(value: string | number | boolean): string | undefined {
  // Bound the input before encoding; escapes and the type prefix also consume
  // the key budget, so the retained key itself never exceeds 512 code units.
  if (typeof value === 'string' && value.length > DATASET_COLUMN_ANALYSIS_LIMITS.keyCodeUnits) return undefined;
  const key = `${typeof value}:${JSON.stringify(value)}`;
  return key.length <= DATASET_COLUMN_ANALYSIS_LIMITS.keyCodeUnits ? key : undefined;
}

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function observeCategory(result: DatasetColumnAnalysis, value: string | number | boolean): boolean {
  const summary = result.categories;
  summary.observedValues += 1;
  const key = categoryKey(value);
  if (key === undefined) {
    summary.omittedValues += 1;
    summary.exact = false;
    summary.truncated = true;
    return false;
  }
  const existing = summary.candidates.find((candidate) => candidate.key === key);
  if (existing !== undefined) { existing.estimatedCount += 1; return true; }

  // Space-Saving: replace a minimum counter; its old count bounds overestimation.
  // Only eight bounded primitive values are ever retained (no all-values map).
  // https://toccata.gitlabpages.inria.fr/toccata/gallery/space_saving.en.html
  let minimum: DatasetColumnCategory | undefined;
  if (summary.candidates.length === DATASET_COLUMN_ANALYSIS_LIMITS.categories) {
    minimum = summary.candidates.reduce((left, right) => (
      left.estimatedCount - right.estimatedCount || compareKeys(left.key, right.key)
    ) <= 0 ? left : right);
    summary.exact = false;
    summary.truncated = true;
  }
  const errorBound = minimum?.estimatedCount ?? 0;
  const candidate: DatasetColumnCategory = {
    key, kind: typeof value as DatasetColumnCategory['kind'], filterValue: value === 0 ? 0 : value,
    ...boundedLabel(String(value)), estimatedCount: errorBound + 1, errorBound, exact: false,
  };
  if (minimum === undefined) summary.candidates.push(candidate);
  else summary.candidates[summary.candidates.indexOf(minimum)] = candidate;
  return true;
}

function matchesKind(kind: JsonKind | undefined, type: 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object'): boolean {
  return kind === undefined || kind === type || (type === 'number' && kind === 'integer');
}

function observeCell(result: DatasetColumnAnalysis, cell: CellProjection | undefined, numbers: number[], textLengths: number[]): void {
  const kind = cell?.kind;
  if (cell?.truncated === true) {
    // The wire shape allows value + truncated, without promising a complete
    // scalar. Do not even read that value to derive counts or exact filters.
    result.counts.unavailable += 1;
    result.unavailableValues[kind === 'array' || kind === 'object' ? kind : 'scalar'] += 1;
    return;
  }
  const value: unknown = cell?.value;
  if (value === undefined) {
    if (kind === 'array' || kind === 'object') {
      result.counts[kind] += 1;
      result.unavailableValues[kind] += 1;
    } else if (kind === undefined) result.counts.missing += 1;
    else { result.counts.unavailable += 1; result.unavailableValues.scalar += 1; }
    return;
  }
  if (value === null && matchesKind(kind, 'null')) { result.counts.null += 1; return; }
  // Current CellProjection transports only scalars. If a caller supplies an
  // actual container, inspect only its type/array length, never children/media.
  if (Array.isArray(value) && matchesKind(kind, 'array')) {
    result.counts[value.length === 0 ? 'emptyArray' : 'array'] += 1;
    return;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && matchesKind(kind, 'object')) {
    result.counts.object += 1;
    return;
  }
  if (typeof value === 'string' && matchesKind(kind, 'string')) {
    textLengths.push(value.length);
    if (observeCategory(result, value)) result.counts[value.length === 0 ? 'emptyString' : 'string'] += 1;
    else result.counts.unsupported += 1;
  } else if (typeof value === 'number' && Number.isFinite(value) && matchesKind(kind, 'number')) {
    result.counts.number += 1;
    numbers.push(value);
    observeCategory(result, value);
  } else if (typeof value === 'boolean' && matchesKind(kind, 'boolean')) {
    result.counts.boolean += 1;
    observeCategory(result, value);
  } else result.counts.unsupported += 1;
}

function summarizeNumbers(values: readonly number[]): DatasetColumnNumericSummary | undefined {
  if (values.length === 0) return undefined;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const scale = Math.max(Math.abs(min), Math.abs(max));
  // Normalize before arithmetic so opposite finite extremes cannot overflow.
  const sum = scale === 0 ? 0 : values.reduce((total, value) => total + value / scale, 0);
  const mean = Math.min(max, Math.max(min, (sum / values.length) * scale));
  const count = min === max ? 1 : Math.min(DATASET_COLUMN_ANALYSIS_LIMITS.bins, values.length);
  const span = max - min;
  const edge = (index: number): number => index === 0 ? min : index === count ? max
    : Math.min(max, Math.max(min, Number.isFinite(span) ? min + span * (index / count)
      : min * (1 - index / count) + max * (index / count)));
  const bins = Array.from({ length: count }, (_, index) => ({
    lower: edge(index), upper: edge(index + 1), upperInclusive: index === count - 1, count: 0,
  }));
  for (const value of values) {
    // Match the published edges, including when floating-point rounding
    // collapses a very narrow bin. The final bin always owns the maximum.
    const index = bins.findIndex((bin) => value < bin.upper);
    bins[index < 0 ? bins.length - 1 : index]!.count += 1;
  }
  return { count: values.length, min, max, mean, bins };
}

function analyzeColumn(
  rows: readonly RowProjection[], column: ColumnSpec, identity: DatasetColumnIdentity, partial: boolean,
): DatasetColumnAnalysis {
  const result: DatasetColumnAnalysis = {
    identity, ...boundedLabel(column.label),
    counts: { missing: 0, null: 0, emptyString: 0, string: 0, number: 0, boolean: 0,
      emptyArray: 0, array: 0, object: 0, unavailable: 0, unsupported: 0 },
    unavailableValues: { array: 0, object: 0, scalar: 0 },
    categories: { candidates: [], observedValues: 0, omittedValues: 0, exact: true, truncated: false },
    truncated: false,
  };
  const numbers: number[] = [];
  const textLengths: number[] = [];
  const sampledRecords = Math.min(rows.length, DATASET_COLUMN_ANALYSIS_LIMITS.rows);
  for (let index = 0; index < sampledRecords; index += 1) {
    const row = rows[index]!;
    if (row.ref.parseState !== 'valid') {
      result.counts.unavailable += 1;
      result.unavailableValues.scalar += 1;
      continue;
    }
    const cell = row.cells.find((item) => item.columnId === column.id);
    observeCell(result, cell, numbers, textLengths);
  }
  const numeric = summarizeNumbers(numbers);
  if (numeric !== undefined) result.numeric = numeric;
  const textLength = summarizeNumbers(textLengths);
  if (textLength !== undefined) result.textLength = textLength;
  const unavailable = Object.values(result.unavailableValues).some((count) => count > 0);
  if (partial || unavailable) {
    result.categories.exact = false;
    result.categories.truncated = true;
  }
  for (const candidate of result.categories.candidates) candidate.exact = result.categories.exact && candidate.errorBound === 0;
  result.categories.candidates.sort((left, right) => right.estimatedCount - left.estimatedCount || compareKeys(left.key, right.key));
  result.truncated = result.labelTruncated || result.categories.truncated
    || result.categories.candidates.some((candidate) => candidate.labelTruncated)
    || unavailable;
  return result;
}

/** Pure analysis of supplied accepted rows. Never fetches, parses previews, or scans a source. */
export function analyzeDatasetColumns(
  rows: readonly RowProjection[],
  columns: readonly ColumnSpec[],
  partial = false,
): DatasetPageColumnAnalysis {
  const analyses: DatasetColumnAnalysis[] = [];
  const sampledRecords = Math.min(rows.length, DATASET_COLUMN_ANALYSIS_LIMITS.rows);
  let unavailableRecords = false;
  for (let index = 0; index < sampledRecords; index += 1) {
    if (rows[index]!.ref.parseState !== 'valid') { unavailableRecords = true; break; }
  }
  const partialRows = partial || rows.length > sampledRecords || unavailableRecords;
  let recordColumns = 0;
  let skippedColumns = 0;
  for (const column of columns) {
    if (column.source !== 'record') { skippedColumns += 1; continue; }
    recordColumns += 1;
    // Pathless record columns consume their original position in this budget.
    if (recordColumns > DATASET_COLUMN_ANALYSIS_LIMITS.columns) continue;
    const identity = datasetColumnIdentity(column);
    if (identity === undefined) { skippedColumns += 1; continue; }
    analyses.push(analyzeColumn(rows, column, identity, partialRows));
  }
  const truncation = {
    rows: rows.length > DATASET_COLUMN_ANALYSIS_LIMITS.rows,
    columns: recordColumns > DATASET_COLUMN_ANALYSIS_LIMITS.columns,
    values: unavailableRecords || analyses.some((column) => Object.values(column.unavailableValues).some((count) => count > 0)),
    categories: analyses.some((column) => column.categories.truncated),
    labels: analyses.some((column) => column.labelTruncated || column.categories.candidates.some((candidate) => candidate.labelTruncated)),
  };
  return {
    scope: 'visible-page',
    coverage: { requestedRecords: rows.length, sampledRecords,
      requestedColumns: columns.length, sampledColumns: analyses.length, skippedColumns,
      partial: partialRows || truncation.columns || truncation.values || skippedColumns > 0 },
    truncation, truncated: Object.values(truncation).some(Boolean), columns: analyses,
  };
}
