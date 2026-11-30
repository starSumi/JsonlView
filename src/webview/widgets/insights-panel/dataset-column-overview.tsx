import type React from 'react';
import { useId } from 'react';
import type { FieldPath, JsonScalar } from '@shared/contracts/record';
import { DATASET_ANALYSIS_LIMITS, type DatasetNumericSummary, type DatasetSampleSummary } from '@shared/dataset-analysis';
import { formatCount } from './insights-chart';
import { DatasetDistributionCards } from './dataset-distribution-cards';
import './dataset-column-overview.css';

/** Display labels never establish source identity or exactness. */
export interface DatasetColumnCategory {
  label: string;
  value: JsonScalar;
  /** The analyzer's estimatedCount when exact is false; otherwise its observed count. */
  count: number;
  /** Maximum overcount, a safe integer in [0, count]; missing/invalid bounds stay unavailable. */
  errorBound?: number;
  exact?: boolean;
  path?: FieldPath;
}

/** Optional observations stay unavailable when the analyzer cannot distinguish a shape. */
export interface DatasetColumnShapeCounts {
  missing?: number;
  null?: number;
  emptyString?: number;
  emptyArray?: number;
  emptyObject?: number;
  array?: number;
  object?: number;
  unavailable?: number;
  unsupported?: number;
}

/** A visible-page projection supplied by the analyzer, with no query ownership. */
export interface DatasetColumnDistribution {
  columnId?: string;
  field: string;
  categories: readonly DatasetColumnCategory[];
  numeric?: DatasetNumericSummary;
  /** Observed complete scalar string lengths in UTF-16 code units, never tokens. */
  textLength?: DatasetNumericSummary;
  counts?: DatasetColumnShapeCounts;
  otherObservations?: number;
}

export interface DatasetColumnOverviewProps {
  summary?: DatasetSampleSummary | undefined;
  distributions?: readonly DatasetColumnDistribution[] | undefined;
  columnCoverage?: { requestedRecords: number; sampledRecords: number; requestedColumns: number; sampledColumns: number; partial: boolean } | undefined;
  /** Controlled by the caller; omission presents the initial collapsed state. */
  expanded?: boolean;
  preferenceNotice?: string | undefined;
  onToggle: (expanded: boolean) => void;
  onSelectCategory: (path: FieldPath, value: JsonScalar) => void;
  onOpenInsights: () => void;
}

const MAX_COLUMNS = 4;
const MAX_CATEGORIES = 8;
const MAX_ISSUES = 8;
const MAX_CATEGORY_VALUE_CODE_UNITS = 512;
const COLUMN_SHAPE_FIELDS = [
  ['missing', 'Missing'], ['null', 'Null'], ['emptyString', 'Empty string'],
  ['emptyArray', 'Empty array'], ['emptyObject', 'Empty object'], ['array', 'Array'],
  ['object', 'Object'], ['unavailable', 'Unavailable'], ['unsupported', 'Unsupported'],
] as const;

export function DatasetColumnOverview({
  summary, distributions, columnCoverage, expanded = false, preferenceNotice, onToggle, onSelectCategory, onOpenInsights,
}: DatasetColumnOverviewProps): React.JSX.Element {
  const id = useId();
  const toggleId = `${id}-toggle`;
  const bodyId = `${id}-body`;
  const scopeId = `${id}-scope`;
  const page = summary?.scope === 'visible-page' ? summary : undefined;
  const observed = page !== undefined && page.coverage.sampledRecords > 0;
  const issues = observed ? positiveCounts(page.issues) : [];
  const partial = page !== undefined && (page.coverage.partial
    || page.coverage.sampledRecords < page.coverage.requestedRecords
    || page.messages.truncated || (page.issues['inspection-truncated'] ?? 0) > 0);
  // Collapsing skips distribution projection and never reads the optional view models.
  const columns: readonly DatasetColumnDistribution[] = expanded ? distributions ?? (observed ? page.categories.map(category => ({
    field: category.field,
    categories: category.values.map(({ value, count }) => ({ label: value, value, count })),
    otherObservations: category.otherObservations,
  })) : []) : [];

  return (
    <section className="dataset-column-overview" aria-labelledby={toggleId}>
      <div className="dataset-column-overview-header">
        <button
          className="dataset-column-overview-toggle"
          id={toggleId}
          type="button"
          aria-label="Dataset overview"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-describedby={scopeId}
          onClick={() => onToggle(!expanded)}
        >
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <strong>Dataset Overview</strong>
          <span className="dataset-column-overview-scope" id={scopeId}>
            visible-page · {page
              ? `${formatCount(page.coverage.sampledRecords)} / ${formatCount(page.coverage.requestedRecords)} records inspected${partial ? ' · partial inspection' : ''}`
              : columnCoverage && expanded
                ? `${formatCount(columnCoverage.sampledRecords)} / ${formatCount(columnCoverage.requestedRecords)} records inspected for columns${columnCoverage.partial ? ' · partial inspection' : ''} · semantic coverage unavailable`
                : 'coverage unavailable'}
          </span>
          {observed ? <span className="dataset-column-overview-compact">
            {[
              compactCounts('Scenes', page.scenes),
              compactCounts('Targets', page.targets),
              compactNumbers('Token arrays', page.tokenLengths),
              compactNumbers('Declared tokens', page.declaredTokenCounts),
              compactCounts('Issues', page.issues),
            ].filter(Boolean).join(' · ')}
          </span> : null}
        </button>
        {issues.length > 0 ? <button
          className="dataset-column-overview-action"
          type="button"
          aria-label="Open dataset issues in Insights"
          onClick={() => onOpenInsights()}
        >Open Insights</button> : null}
      </div>
      {preferenceNotice ? <p className="dataset-column-overview-note" role="status">{preferenceNotice}</p> : null}
      <div className="dataset-column-overview-body jv-scroll-pane" id={bodyId} hidden={!expanded}>
        {expanded ? <>
          <p className="dataset-column-overview-note">
            Observations cover inspected visible-page records, not whole-file totals. Token arrays are observed lengths;
            token counts are source declarations. No tokenizer or training configuration is inferred.
          </p>
          {observed ? <dl className="dataset-column-overview-summary">
            <div><dt>Record scenes</dt><dd>{countLabels(page.scenes) || 'Scene observations unavailable'}</dd></div>
            <div><dt>Target presence</dt><dd>{countLabels(page.targets) || 'Target observations unavailable'}</dd></div>
            <div><dt>Observed token array lengths</dt><dd>{numericLabels(page.tokenLengths) || 'Token array observations unavailable'}</dd></div>
            <div><dt>Declared token counts</dt><dd>{numericLabels(page.declaredTokenCounts) || 'Declared token counts unavailable'}</dd></div>
          </dl> : <p className="dataset-column-overview-note">
            {page ? 'No records inspected; dataset observations unavailable' : 'Dataset observations unavailable'}
            {summary?.scope === 'observed-sample' ? '. This summary belongs to observed-sample, not the visible page.' : ''}
          </p>}
          <h3>Column distributions</h3>
          {columnCoverage ? <p className="dataset-column-overview-note">
            visible-page column coverage · {formatCount(columnCoverage.sampledRecords)} / {formatCount(columnCoverage.requestedRecords)} records
            {' · '}{formatCount(columnCoverage.sampledColumns)} / {formatCount(columnCoverage.requestedColumns)} source columns inspected
            {columnCoverage.partial ? ' · partial inspection' : ''}
          </p> : null}
          {columns.length === 0 ? <p className="dataset-column-overview-note">Column distributions unavailable</p> : <>
            <DatasetDistributionCards columns={columns} coverage={columnCoverage} onSelectCategory={onSelectCategory} />
            <h3>Column facts and exact values</h3>
            {columns.slice(0, MAX_COLUMNS).map(column => (
              <div className="dataset-column-overview-distribution" key={column.columnId ?? column.field}>
                <h4>{column.field}</h4>
                <div className="dataset-column-overview-values">
                  {renderColumnFacts(column)}
                  {column.categories.length === 0 ? <span className="dataset-column-overview-note">Category observations unavailable</span> : <ul>
                    {column.categories.slice(0, MAX_CATEGORIES).map(category => {
                      const exact = canSelectExactCategory(category);
                      const label = `${category.label} · ${formatCount(category.count)}`;
                      return <li key={JSON.stringify([category.path?.tokens, category.value, category.label])}>
                        {exact ? renderExactCategory(column.field, category, label, onSelectCategory) : <span>{category.exact === false
                          ? estimatedCategoryLabel(category) : `${label} · ${categoryUnavailableReason(category)}`}</span>}
                      </li>;
                    })}
                  </ul>}
                  {column.categories.length > MAX_CATEGORIES ? <p className="dataset-column-overview-note">
                    {formatCount(column.categories.length - MAX_CATEGORIES)} more categories not shown
                  </p> : null}
                  {(column.otherObservations ?? 0) > 0 ? <p className="dataset-column-overview-note">
                    {formatCount(column.otherObservations ?? 0)} further observations outside the category limit
                  </p> : null}
                </div>
              </div>
            ))}
            {columns.length > MAX_COLUMNS ? <p className="dataset-column-overview-note">
              {formatCount(columns.length - MAX_COLUMNS)} more columns not shown
            </p> : null}
          </>}
          <h3>Issues in inspected fields</h3>
          {issues.length > 0 ? <>
            <ul className="dataset-column-overview-issues">
              {issues.slice(0, MAX_ISSUES).map(([label, count]) => <li key={label}>{readable(label)} · {formatCount(count)}</li>)}
            </ul>
            {issues.length > MAX_ISSUES ? <p className="dataset-column-overview-note">
              {formatCount(issues.length - MAX_ISSUES)} more issue kinds; open Insights for details
            </p> : null}
          </> : <p className="dataset-column-overview-note">
            {observed ? 'No issues observed in inspected fields' : 'Issue observations unavailable'}
          </p>}
        </> : null}
      </div>
    </section>
  );
}

type NumericEntry = { field: string; statistics: DatasetNumericSummary };
type ExactCategory = DatasetColumnCategory & { exact: true; path: FieldPath };
const readable = (label: string): string => label.replaceAll('-', ' ');

function canSelectExactCategory(category: DatasetColumnCategory): category is ExactCategory {
  return category.exact === true && category.path !== undefined
    && (typeof category.value !== 'string' || category.value.length <= MAX_CATEGORY_VALUE_CODE_UNITS);
}

function categoryUnavailableReason(category: DatasetColumnCategory): string {
  if (category.exact !== true) return 'label only';
  return category.path === undefined ? 'source path unavailable'
    : `source value exceeds ${MAX_CATEGORY_VALUE_CODE_UNITS} UTF-16 code units`;
}

function renderExactCategory(
  field: string,
  category: ExactCategory,
  label: string,
  onSelect: DatasetColumnOverviewProps['onSelectCategory'],
): React.JSX.Element {
  const valueType = category.value === null ? 'null' : typeof category.value;
  const accessibleValue = typeof category.value === 'string' ? category.value : category.label;
  const action = <button
    type="button"
    aria-label={`Select exact ${field} (${valueType}): ${accessibleValue}`}
    onClick={() => {
      if (canSelectExactCategory(category)) onSelect(category.path, category.value);
    }}
  >{label} · type: {valueType} · exact</button>;
  if (typeof category.value !== 'string' || category.value === category.label) return action;
  // Native summary exposes the bounded full value before its contained action is reachable.
  return <details className="dataset-column-overview-full-value">
    <summary aria-label={`Inspect full ${field} ${valueType} value: ${category.value}`}>{label} · type: {valueType} · inspect full value</summary>
    <code>{category.value === '' ? '(empty string)' : category.value}</code>
    {action}
  </details>;
}

function renderColumnFacts(column: DatasetColumnDistribution): React.JSX.Element {
  const numeric = column.numeric;
  const observed = numeric !== undefined && isColumnCount(numeric.count) && numeric.count > 0;
  const facts: Array<[string, string]> = numeric === undefined ? [] : [
    ['Numeric min', observed ? formatNumericValue(numeric.min) : 'unavailable'],
    ['Numeric mean', observed ? formatNumericValue(numeric.mean) : 'unavailable'],
    ['Numeric max', observed ? formatNumericValue(numeric.max) : 'unavailable'],
    ['Numeric count', formatColumnCount(numeric.count)],
  ];
  return <>
    {numeric === undefined ? <p className="dataset-column-overview-note">Numeric summary unavailable</p> : null}
    <dl className="dataset-column-overview-column-summary">
      {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      {COLUMN_SHAPE_FIELDS.map(([field, label]) => <div key={field}>
        <dt>{label}</dt><dd>{formatColumnCount(column.counts?.[field])}</dd>
      </div>)}
    </dl>
  </>;
}

function isColumnCount(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= DATASET_ANALYSIS_LIMITS.records;
}

function formatColumnCount(value: number | undefined): string {
  return isColumnCount(value) ? formatCount(value) : 'unavailable';
}

function formatNumericValue(value: number): string {
  if (!Number.isFinite(value)) return 'unavailable';
  const magnitude = Math.abs(value);
  return value.toLocaleString(undefined, {
    maximumSignificantDigits: 6,
    notation: magnitude >= 1_000_000 || (magnitude > 0 && magnitude < 0.0001) ? 'scientific' : 'standard',
  });
}

function estimatedCategoryLabel({ label, count, errorBound }: DatasetColumnCategory): string {
  const bound = errorBound !== undefined && Number.isSafeInteger(errorBound) && errorBound >= 0 && errorBound <= count
    ? formatCount(errorBound) : 'unavailable';
  return `${label} · estimated count ${formatCount(count)} · error bound ${bound}`;
}

function positiveCounts(values: Record<string, number | undefined>): Array<[string, number]> {
  return Object.entries(values).filter((entry): entry is [string, number] => entry[1] !== undefined && entry[1] > 0);
}

function countLabels(values: Record<string, number | undefined>): string {
  return positiveCounts(values).map(([label, count]) => `${readable(label)} ${formatCount(count)}`).join(', ');
}

function compactCounts(label: string, values: Record<string, number | undefined>): string {
  const entries = positiveCounts(values);
  if (entries.length === 0) return '';
  return `${label}: ${entries.slice(0, 2).map(([name, count]) => `${readable(name)} ${formatCount(count)}`).join(', ')}${entries.length > 2 ? `, +${entries.length - 2} kinds` : ''}`;
}

function compactNumbers(label: string, entries: readonly NumericEntry[]): string {
  if (entries.length === 0) return '';
  const first = entries[0]!;
  return `${label}: ${first.field} ${formatCount(first.statistics.min)}–${formatCount(first.statistics.max)}${entries.length > 1 ? `, +${entries.length - 1} fields` : ''}`;
}

function numericLabels(entries: readonly NumericEntry[]): React.ReactNode {
  return entries.length === 0 ? null : entries.slice(0, MAX_COLUMNS).map(({ field, statistics }) => (
    <span className="dataset-column-overview-numeric" key={field}>
      {field}: min {formatCount(statistics.min)} · mean {Number.isFinite(statistics.mean) ? statistics.mean.toFixed(1) : 'unavailable'} · max {formatCount(statistics.max)} · {formatCount(statistics.count)} {statistics.count === 1 ? 'record' : 'records'}
    </span>
  ));
}
