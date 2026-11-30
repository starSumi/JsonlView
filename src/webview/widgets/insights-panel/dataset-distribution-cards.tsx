import type React from 'react';
import type { DatasetColumnDistribution, DatasetColumnOverviewProps } from './dataset-column-overview';
import './dataset-distribution-cards.css';

export interface DatasetDistributionCardsProps {
  columns: readonly DatasetColumnDistribution[];
  coverage?: DatasetColumnOverviewProps['columnCoverage'];
  onSelectCategory?: DatasetColumnOverviewProps['onSelectCategory'];
}

export interface DatasetHeaderMicrochartProps {
  column: DatasetColumnDistribution;
  coverage?: DatasetColumnOverviewProps['columnCoverage'];
  onSelectCategory?: DatasetColumnOverviewProps['onSelectCategory'];
}

type Category = DatasetColumnDistribution['categories'][number];
type Coverage = DatasetColumnOverviewProps['columnCoverage'];
type SelectCategory = DatasetColumnOverviewProps['onSelectCategory'];
type ExactCategory = Category & { path: NonNullable<Category['path']> };
type Bin = { lower: number; upper: number; upperInclusive: boolean; count: number };
type Histogram = { count: number; min: number; max: number; mean: number; bins: Bin[] };
type Bar = { key: string; label: string; count: number | undefined; category?: Category };
type Chart = { mode: 'numeric' | 'text-length' | 'category' | 'unavailable'; title: string; bars: Bar[]; notes: string[] };
const MAX_COLUMNS = 4;
const MAX_CATEGORIES = 8;
const MAX_HISTOGRAM_BINS = 10;
const MAX_VALUE_CODE_UNITS = 512;
const WIDTH = 240;
const SHAPES = [
  ['missing', 'Missing'], ['null', 'Null'], ['emptyString', 'Empty string'],
  ['emptyArray', 'Empty array'], ['emptyObject', 'Empty object'], ['array', 'Array'],
  ['object', 'Object'], ['unavailable', 'Unavailable values'], ['unsupported', 'Unsupported values'],
] as const;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countLabel(value: unknown): string {
  return isCount(value) ? String(value) : 'unavailable';
}

function boundedLabel(value: string): string {
  const points: string[] = [];
  for (const point of value) {
    if (points.length === 80) return `${points.join('')}…`;
    points.push(point);
  }
  return points.join('');
}

/** Only supplied observed bins are rendered; statistics never manufacture a histogram. */
function histogram(value: unknown, textLength = false): Histogram | undefined {
  if (!object(value) || !isCount(value.count) || value.count === 0
    || !isFiniteNumber(value.min) || !isFiniteNumber(value.max) || !isFiniteNumber(value.mean)
    || value.min > value.max || value.mean < value.min || value.mean > value.max
    || (textLength && (!isCount(value.min) || !isCount(value.max)))
    || !('bins' in value) || !Array.isArray(value.bins)) return undefined;
  const sourceBins = value.bins;
  const binCount = sourceBins.length;
  if (binCount === 0 || binCount > MAX_HISTOGRAM_BINS) return undefined;
  const bins: Bin[] = [];
  let observed = 0;
  for (let index = 0; index < binCount; index += 1) {
    const candidate: unknown = sourceBins[index];
    if (!object(candidate) || !isFiniteNumber(candidate.lower) || !isFiniteNumber(candidate.upper)
      || candidate.lower > candidate.upper || candidate.lower < value.min || candidate.upper > value.max
      || (bins.length === 0 ? candidate.lower !== value.min : candidate.lower !== bins[bins.length - 1]!.upper)
      || typeof candidate.upperInclusive !== 'boolean'
      || candidate.upperInclusive !== (index === binCount - 1) || !isCount(candidate.count)
      || (candidate.lower === candidate.upper && !candidate.upperInclusive && candidate.count > 0)
      || candidate.count > value.count - observed) return undefined;
    bins.push({ lower: candidate.lower, upper: candidate.upper,
      upperInclusive: candidate.upperInclusive, count: candidate.count });
    observed += candidate.count;
  }
  if (observed !== value.count || bins[bins.length - 1]!.upper !== value.max) return undefined;
  return { count: value.count, min: value.min, max: value.max, mean: value.mean, bins };
}

function coverageValid(coverage: NonNullable<Coverage>): boolean {
  return isCount(coverage.requestedRecords) && isCount(coverage.sampledRecords)
    && isCount(coverage.requestedColumns) && isCount(coverage.sampledColumns)
    && coverage.sampledRecords <= coverage.requestedRecords
    && coverage.sampledColumns <= coverage.requestedColumns;
}

function partial(coverage: Coverage): boolean {
  return coverage !== undefined && (!coverageValid(coverage) || coverage.partial
    || coverage.sampledRecords < coverage.requestedRecords || coverage.sampledColumns < coverage.requestedColumns);
}

function coverageLabel(coverage: Coverage): string {
  return coverage === undefined || !coverageValid(coverage) ? 'visible-page · coverage unavailable · record denominator unavailable'
    : `visible-page · ${coverage.sampledRecords} / ${coverage.requestedRecords} records (sampled / requested denominator) · ${coverage.sampledColumns} / ${coverage.requestedColumns} columns${partial(coverage) ? ' · partial inspection' : ''}`;
}

function scalarLabel(category: Category): string | undefined {
  const value = category.value;
  if (typeof value === 'string') return value.length <= MAX_VALUE_CODE_UNITS ? `string: ${JSON.stringify(value)}` : undefined;
  if (value === null) return 'null: null';
  if (typeof value === 'boolean' || isFiniteNumber(value)) return `${typeof value}: ${String(value)}`;
  return undefined;
}

function exact(category: Category, coverage: Coverage): category is ExactCategory {
  return category.exact === true && category.path !== undefined && scalarLabel(category) !== undefined
    && isCount(category.count) && category.count > 0 && category.errorBound === 0 && !partial(coverage);
}

function categoryLabel(category: Category): string {
  const error = isCount(category.errorBound) && isCount(category.count) && category.errorBound <= category.count
    ? String(category.errorBound) : 'unavailable';
  const status = category.exact === false ? 'estimated count'
    : category.exact === true && category.errorBound === 0 ? 'exact observed count' : 'count (exactness unavailable)';
  return `${boundedLabel(category.label)} · ${scalarLabel(category) ?? 'source value unavailable'} · ${status} ${countLabel(category.count)} · error bound ${error}`;
}

function chart(column: DatasetColumnDistribution): Chart {
  const numeric = histogram(column.numeric);
  // The sealed base type does not yet declare textLength; its owner adds/maps it later.
  const lengthInput: unknown = 'textLength' in column ? column.textLength : undefined;
  const lengths = histogram(lengthInput, true);
  const notes: string[] = [isCount(column.otherObservations)
    ? `Supplied category Other/remainder: ${column.otherObservations} observations outside supplied Top-K`
    : 'Category Other/remainder observations unavailable: not supplied or invalid'];
  if (column.numeric !== undefined && numeric === undefined) notes.push('Numeric histogram unavailable: 1 to 10 valid observed bins required');
  if (lengthInput !== undefined && lengths === undefined) notes.push('Text-length histogram unavailable: 1 to 10 valid observed bins from complete scalar observations required');
  const observed = numeric ?? lengths;
  if (observed !== undefined) {
    const title = numeric !== undefined ? 'Numeric histogram' : 'Text-length histogram (UTF-16 code units)';
    notes.push(`Observed count ${observed.count} · min ${observed.min} · mean ${observed.mean} · max ${observed.max}`);
    return { mode: numeric !== undefined ? 'numeric' : 'text-length', title, notes,
      bars: observed.bins.map((bin, index) => ({ key: `bin-${index}`,
      label: `[${bin.lower}, ${bin.upper}${bin.upperInclusive ? ']' : ')'} · observed count ${bin.count}`, count: bin.count })) };
  }
  notes.push('Bar heights compare supplied counts, not population shares; Top-K is not a complete population');
  if (column.categories.length > MAX_CATEGORIES) notes.push(`${column.categories.length - MAX_CATEGORIES} more categories not shown · partial display · omitted category observations unavailable`);
  return { mode: column.categories.length === 0 ? 'unavailable' : 'category',
    title: column.categories.length === 0 ? 'Distribution unavailable' : 'Category Top-K', notes,
    bars: column.categories.slice(0, MAX_CATEGORIES).map((category, index) => ({ key: `category-${index}`,
      label: categoryLabel(category), count: isCount(category.count) ? category.count : undefined, category })) };
}

function shapeLabel(column: DatasetColumnDistribution): string {
  return SHAPES.map(([key, label]) => `${label}: ${countLabel(column.counts?.[key])}`).join(' · ');
}

function activate(category: Category, coverage: Coverage, onSelect: SelectCategory | undefined): void {
  if (onSelect !== undefined && exact(category, coverage)) onSelect(category.path, category.value);
}

function stop(event: Pick<React.SyntheticEvent, 'stopPropagation'>): void {
  event.stopPropagation();
}

function activationKey(event: Pick<React.KeyboardEvent, 'key' | 'stopPropagation'>): boolean {
  if (event.key !== 'Enter' && event.key !== ' ') return false;
  event.stopPropagation();
  return true;
}

function actionLabel(column: DatasetColumnDistribution, category: Category): string {
  return `Select exact ${boundedLabel(column.field)} · ${scalarLabel(category)}`;
}

function svg(column: DatasetColumnDistribution, model: Chart, coverage: Coverage,
  onSelect: SelectCategory | undefined, compact: boolean): React.JSX.Element {
  const max = Math.max(0, ...model.bars.map(bar => bar.count ?? 0));
  const plotHeight = compact ? 24 : 52;
  const height = plotHeight + 20;
  const step = WIDTH / Math.max(1, model.bars.length);
  const description = [boundedLabel(column.field), model.title, coverageLabel(coverage), shapeLabel(column),
    ...model.notes, ...model.bars.map(bar => bar.label)].join(' · ');
  const interactive = compact && model.bars.some(bar => bar.category !== undefined && onSelect !== undefined && exact(bar.category, coverage));
  return <svg className={compact ? 'dataset-header-microchart' : 'dataset-distribution-chart'}
    width={WIDTH} height={height} viewBox={`0 0 ${WIDTH} ${height}`}
    role={interactive ? 'group' : 'img'} aria-label={description}>
    <title>{description}</title>
    {model.bars.length === 0 ? <text x="2" y="18">Distribution unavailable</text> : model.bars.map((bar, index) => {
      const category = bar.category;
      const control = compact && category !== undefined && onSelect !== undefined && exact(category, coverage);
      const barHeight = max === 0 ? 0 : ((bar.count ?? 0) / max) * plotHeight;
      return <g key={bar.key}>
        <title>{bar.label}</title>
        {bar.count === undefined ? <text x={index * step + 2} y="18">unavailable</text>
          : <rect x={index * step + 2} y={plotHeight - barHeight + 2} width={Math.max(0, step - 4)} height={barHeight} />}
        {control && category !== undefined ? <foreignObject x={index * step + 2} y={plotHeight - barHeight + 2}
          width={Math.max(0, step - 4)} height={barHeight}>
          <button type="button" className="dataset-header-category-control" aria-label={actionLabel(column, category)}
            onPointerDown={stop} onPointerUp={stop} onMouseDown={stop} onDoubleClick={stop}
            onClick={event => { event.stopPropagation(); activate(category, coverage, onSelect); }}
            onKeyDown={event => { if (activationKey(event) && event.repeat) event.preventDefault(); }}
            onKeyUp={activationKey} />
        </foreignObject> : null}
      </g>;
    })}
    <text x="2" y={height - 3}>
      {`Null ${countLabel(column.counts?.null)} · Missing ${countLabel(column.counts?.missing)}${partial(coverage) ? ' · partial' : ''}`}
    </text>
  </svg>;
}

function categoryList(column: DatasetColumnDistribution, coverage: Coverage,
  onSelect: SelectCategory | undefined): React.JSX.Element | null {
  if (column.categories.length === 0) return null;
  return <ul className="dataset-distribution-values">
    {column.categories.slice(0, MAX_CATEGORIES).map(category => <li key={JSON.stringify([scalarLabel(category), boundedLabel(category.label)])}>
      {onSelect !== undefined && exact(category, coverage) ? <button type="button"
        aria-label={actionLabel(column, category)}
        onPointerDown={stop} onPointerUp={stop} onMouseDown={stop} onDoubleClick={stop}
        onKeyDown={activationKey} onKeyUp={activationKey}
        onClick={event => { event.stopPropagation(); activate(category, coverage, onSelect); }}>
        {categoryLabel(category)}
      </button> : <span>{categoryLabel(category)} · exact action unavailable</span>}
    </li>)}
  </ul>;
}

export function DatasetDistributionCards({ columns, coverage, onSelectCategory }: DatasetDistributionCardsProps): React.JSX.Element {
  return <section className="dataset-distribution-cards" aria-label="Dataset column distributions">
    <p className="dataset-distribution-scope">{coverageLabel(coverage)} · supplied page observations, not whole-file totals</p>
    {columns.length === 0 ? <p>Column distributions unavailable</p> : <div className="dataset-distribution-grid">
      {columns.slice(0, MAX_COLUMNS).map(column => {
        const model = chart(column);
        return <article className="dataset-distribution-card" key={column.columnId ?? column.field}>
          <h4>{boundedLabel(column.field)}</h4>
          <p>{model.title}</p>
          {svg(column, model, coverage, undefined, false)}
          {model.notes.map(note => <p className="dataset-distribution-note" key={note}>{note}</p>)}
          <dl>{SHAPES.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{countLabel(column.counts?.[key])}</dd></div>)}</dl>
          {model.mode === 'category' ? categoryList(column, coverage, onSelectCategory) : null}
        </article>;
      })}
    </div>}
    {columns.length > MAX_COLUMNS ? <p>{columns.length - MAX_COLUMNS} more columns not shown · partial display</p> : null}
  </section>;
}

export function DatasetHeaderMicrochart({ column, coverage, onSelectCategory }: DatasetHeaderMicrochartProps): React.JSX.Element {
  return svg(column, chart(column), coverage, onSelectCategory, true);
}
