import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { keyPath, type JsonScalar, type RowProjection } from '../../src/shared/types';
import { recordColumnForPath } from '../../src/webview/format';
import { analyzeDatasetColumns } from '../../src/webview/dataset-column-analysis';
import { datasetTableDistributions } from '../../src/webview/features/record-query/dataset-table';
import type { DatasetColumnDistribution } from '../../src/webview/widgets/insights-panel/dataset-column-overview';
import {
  DatasetDistributionCards, DatasetHeaderMicrochart,
  type DatasetDistributionCardsProps, type DatasetHeaderMicrochartProps,
} from '../../src/webview/widgets/insights-panel/dataset-distribution-cards';

const path = keyPath('value');
const column = recordColumnForPath(path)!;
type Category = DatasetColumnDistribution['categories'][number];
type TreeNode = React.ReactElement<{ children?: React.ReactNode }>;
type Button = React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>;

function elements(node: React.ReactNode): TreeNode[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function controls(tree: React.ReactNode): Button[] {
  return buttons(tree).filter(node => node.props.className === 'dataset-header-category-control');
}

function buttons(tree: React.ReactNode): Button[] {
  return elements(tree).flatMap(node => node.type === 'button'
    && React.isValidElement<React.ButtonHTMLAttributes<HTMLButtonElement>>(node) ? [node] : []);
}

function geometry(tree: React.ReactNode): void {
  for (const node of elements(tree)) {
    if (node.type !== 'rect' || !React.isValidElement<React.SVGProps<SVGRectElement>>(node)) continue;
    for (const name of ['x', 'y', 'width', 'height'] as const) {
      expect(typeof node.props[name]).toBe('number');
      expect(Number.isFinite(node.props[name])).toBe(true);
      expect(Number(node.props[name])).toBeGreaterThanOrEqual(0);
    }
  }
}

function distribution(values: readonly JsonScalar[]): DatasetColumnDistribution {
  const rows: RowProjection[] = values.map((value, index) => ({
    ref: { generation: 'g', ordinal: String(index), byteStart: String(index * 2), byteEndExclusive: String(index * 2 + 1),
      contentByteLength: '1', delimiterByteLength: 1, parseState: 'valid' },
    genericSummary: 'not used for measurements', cells: [{ columnId: column.id, value }],
  }));
  return datasetTableDistributions(analyzeDatasetColumns(rows, [column]), [column])[0]!;
}

function tenBinHistogram() {
  return { count: 45, min: 0, mean: 50, max: 100,
    bins: Array.from({ length: 10 }, (_, index) => ({ lower: index ** 2, upper: (index + 1) ** 2,
      upperInclusive: index === 9, count: index === 0 ? 1 : index === 1 ? 0 : index })) };
}

function category(value: JsonScalar, overrides: Partial<Category> = {}): Category {
  return { label: 'display label', value, count: 1, errorBound: 0, exact: true, path, ...overrides };
}

function cards(columns: readonly DatasetColumnDistribution[], overrides: Partial<DatasetDistributionCardsProps> = {}) {
  const props: DatasetDistributionCardsProps = { columns, ...overrides };
  const tree = DatasetDistributionCards(props);
  return { tree, markup: renderToStaticMarkup(tree) };
}

function micro(input: DatasetColumnDistribution, overrides: Partial<DatasetHeaderMicrochartProps> = {}) {
  const props: DatasetHeaderMicrochartProps = { column: input, ...overrides };
  const tree = DatasetHeaderMicrochart(props);
  return { tree, markup: renderToStaticMarkup(tree) };
}

// Pure callback boundary only, not a dispatched DOM event. Unmodeled reads must fail.
function callbackEvent<E extends React.SyntheticEvent>(fields: Pick<E, 'stopPropagation'> & Partial<E>): E {
  return new Proxy(fields, {
    get(target, property, receiver) {
      if (!Reflect.has(target, property)) throw new Error(`Unmodeled callback event field: ${String(property)}`);
      return Reflect.get(target, property, receiver);
    },
  }) as E;
}

function mouse<T extends Element>() {
  const stopPropagation = vi.fn();
  return { stopPropagation, event: callbackEvent<React.MouseEvent<T>>({ stopPropagation }) };
}

function keyboard<T extends Element>(key: string, repeat = false) {
  const stopPropagation = vi.fn();
  const preventDefault = vi.fn();
  return { stopPropagation, preventDefault,
    event: callbackEvent<React.KeyboardEvent<T>>({ key, repeat, stopPropagation, preventDefault }) };
}

// Real exported pure components + SSR and captured callbacks; mounted focus/bubbling/Host checks remain separate.
describe('bounded Dataset distribution cards and header microcharts', () => {
  it('uses actual analyzer-to-widget bins, with observed mass rather than a min/max approximation', () => {
    const input = distribution([0, 0, 0, 10]);
    const result = cards([input]);
    expect(result.markup).toContain('Numeric histogram');
    expect(result.markup).toContain('Observed count 4');
    const rects = elements(result.tree).filter(node => node.type === 'rect');
    expect(rects).toHaveLength(4);
    const heights = rects.map(node => React.isValidElement<React.SVGProps<SVGRectElement>>(node) ? Number(node.props.height) : NaN);
    expect(heights.slice(1, 3)).toEqual([0, 0]);
    expect(heights[0]).toBeGreaterThan(0);
    expect(heights[0]! / heights[3]!).toBeCloseTo(3);
    expect(buttons(result.tree)).toHaveLength(0);
    expect(result.markup).not.toContain('Category Top-K');
    geometry(result.tree);
    const header = micro(input);
    expect(elements(header.tree).filter(node => node.type === 'svg')).toHaveLength(1);
    expect(header.markup).toContain('observed count 3');
    geometry(header.tree);
  });

  it('leaves summary-only numeric input unavailable and never invents bins from min/max/mean', () => {
    const input: DatasetColumnDistribution = { field: 'numeric', categories: [], numeric: { count: 100, min: 0, mean: 5, max: 10 } };
    for (const result of [cards([input]), micro(input)]) {
      expect(result.markup).toContain('Numeric histogram unavailable');
      expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(0);
      expect(result.markup).toContain('Distribution unavailable');
    }
  });

  it('accepts guarded future textLength with actual complete-string UTF-16 measurements', () => {
    const strings = ['', '😀', 'ab', 'long'];
    const textLength = distribution(strings.map(value => value.length)).numeric;
    if (textLength === undefined) throw new Error('Missing analyzer numeric summary for UTF-16 lengths');
    const input: DatasetColumnDistribution = { field: 'text', categories: [], textLength };
    for (const result of [cards([input]), micro(input)]) {
      expect(result.markup).toContain('Text-length histogram (UTF-16 code units)');
      expect(result.markup).toContain('Observed count 4 · min 0 · mean 2 · max 4');
      expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(4);
      expect(result.markup).not.toContain('tokens');
      geometry(result.tree);
    }
  });

  it.each([undefined, { count: 2, min: 1, mean: 1.5, max: 2 },
    { count: 1, min: 0, mean: 0, max: 0, bins: [{ lower: 0, upper: Number.NaN, upperInclusive: true, count: 1 }] },
  ])('does not turn absent or incomplete textLength into measured lengths: %j', textLength => {
    const input: DatasetColumnDistribution = { field: 'text', categories: [],
      ...(textLength === undefined ? {} : { textLength }) };
    expect(Object.hasOwn(input, 'textLength')).toBe(textLength !== undefined);
    const result = micro(input);
    expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(0);
    expect(result.markup).toContain('Distribution unavailable');
  });

  it.each([{ values: [] }, { values: [7, 7, 7] }, { values: [-Number.MAX_VALUE, Number.MAX_VALUE] }])('keeps empty, constant and extreme geometry finite: $values', ({ values }) => {
    const input = distribution(values);
    for (const result of [cards([input]), micro(input)]) geometry(result.tree);
    if (values.length === 0) expect(micro(input).markup).toContain('Distribution unavailable');
    if (values.length === 3) {
      expect(elements(micro(input).tree).filter(node => node.type === 'rect')).toHaveLength(1);
      expect(micro(input).markup).toContain('[7, 7] · observed count 3');
    }
  });

  it.each([
    { count: 1, min: Number.NaN, mean: 1, max: 1, bins: [{ lower: 1, upper: 1, upperInclusive: true, count: 1 }] },
    { count: 1, min: 1, mean: Infinity, max: 1, bins: [{ lower: 1, upper: 1, upperInclusive: true, count: 1 }] },
    { count: 1, min: 0, mean: 1, max: 2, bins: [{ lower: 2, upper: 1, upperInclusive: true, count: 1 }] },
    { count: 1, min: 0, mean: 1, max: 2, bins: [{ lower: 0, upper: 2, upperInclusive: true, count: -1 }] },
    { count: 2, min: 0, mean: 1, max: 2, bins: [{ lower: 0, upper: 2, upperInclusive: true, count: 1 }] },
    { count: 1, min: 0, mean: 1, max: 2, bins: [{ lower: 0, upper: 2, upperInclusive: true, count: 2 }] },
    { count: 1, min: 0, mean: 1, max: 2, bins: [{ lower: 0, upper: 2, upperInclusive: false, count: 1 }] },
  ])('rejects inconsistent/nonfinite observed histograms rather than zero-filling them: %j', numeric => {
    const result = micro({ field: 'bad', categories: [], numeric });
    expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(0);
    expect(result.markup).toContain('Numeric histogram unavailable');
  });

  it.each(['numeric', 'text-length'])('preserves all ten %s ranges, inclusivity and distinct counts in cards and headers', mode => {
    const observed = tenBinHistogram();
    const input = { field: 'ten bins', categories: [],
      ...(mode === 'numeric' ? { numeric: observed } : { textLength: observed }) };
    const expected = ['[0, 1) · observed count 1', '[1, 4) · observed count 0',
      '[4, 9) · observed count 2', '[9, 16) · observed count 3', '[16, 25) · observed count 4',
      '[25, 36) · observed count 5', '[36, 49) · observed count 6', '[49, 64) · observed count 7',
      '[64, 81) · observed count 8', '[81, 100] · observed count 9'];
    for (const result of [cards([input]), micro(input)]) {
      const labels = elements(result.tree).filter(node => node.type === 'g')
        .flatMap(group => elements(group).filter(node => node.type === 'title').map(node => node.props.children));
      expect(labels).toEqual(expected);
      const rects = elements(result.tree).filter(node => node.type === 'rect');
      expect(rects).toHaveLength(10);
      const heights = rects.map(node => React.isValidElement<React.SVGProps<SVGRectElement>>(node) ? Number(node.props.height) : NaN);
      expect(heights[1]).toBe(0);
      expect(heights[8]! / heights[9]!).toBeCloseTo(8 / 9);
      for (const label of expected) {
        const accessible = elements(result.tree).find(node => node.type === 'svg');
        if (!React.isValidElement<React.SVGProps<SVGSVGElement>>(accessible)) throw new Error('Missing SVG');
        expect(accessible.props['aria-label']).toContain(label);
      }
      expect(result.markup).toContain('Observed count 45');
      expect(result.markup).not.toContain('bins not shown');
      geometry(result.tree);
    }
  });

  it('accepts a complete nine-bin partition without treating its last bin as a hidden tail', () => {
    const observed = tenBinHistogram();
    observed.bins.pop();
    observed.bins[8]!.upperInclusive = true;
    Object.assign(observed, { count: 36, max: 81, mean: 40 });
    for (const input of [{ field: 'nine', categories: [], numeric: observed }, { field: 'nine', categories: [], textLength: observed }]) {
      for (const result of [cards([input]), micro(input)]) {
        expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(9);
        expect(result.markup).toContain('[64, 81] · observed count 8');
        expect(result.markup).toContain('Observed count 36');
        geometry(result.tree);
      }
    }
  });

  it.each([
    { name: 'nonfinite ninth edge', index: 8, patch: { lower: NaN } },
    { name: 'nonfinite tenth edge', index: 9, patch: { upper: Infinity } },
    { name: 'ninth gap', index: 8, patch: { lower: 65 } },
    { name: 'tenth gap', index: 9, patch: { lower: 82 } },
    { name: 'negative ninth count', index: 8, patch: { count: -1 } },
    { name: 'negative tenth count', index: 9, patch: { count: -1 } },
    { name: 'ninth mass overflow', index: 8, patch: { count: 46 } },
    { name: 'tenth total mismatch', index: 9, patch: { count: 8 } },
    { name: 'early ninth inclusion', index: 8, patch: { upperInclusive: true } },
    { name: 'missing final inclusion', index: 9, patch: { upperInclusive: false } },
    { name: 'final range mismatch', index: 9, patch: { upper: 99 } },
  ])('rejects the entire partition for $name', ({ index, patch }) => {
    const observed = tenBinHistogram();
    observed.bins[index] = { ...observed.bins[index]!, ...patch };
    for (const input of [{ field: 'bad tail', categories: [], numeric: observed }, { field: 'bad tail', categories: [], textLength: observed }]) {
      for (const result of [cards([input]), micro(input)]) {
        expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(0);
        expect(result.markup).toContain('histogram unavailable');
        expect(result.markup).toContain('1 to 10 valid observed bins');
        expect(result.markup).not.toContain('Observed count 45');
      }
    }
  });

  it('refuses more than ten bins before reading a misleading prefix or an unbounded tail', () => {
    const observed = tenBinHistogram();
    observed.bins = new Proxy([...observed.bins, { lower: 100, upper: 101, upperInclusive: true, count: 1 }], {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^\d+$/.test(property)) throw new Error('Unsupported bin read');
        return Reflect.get(target, property, receiver);
      },
    });
    for (const input of [{ field: 'overflow', categories: [], numeric: observed }, { field: 'overflow', categories: [], textLength: observed }]) {
      for (const result of [cards([input]), micro(input)]) {
        expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(0);
        expect(result.markup).toContain('histogram unavailable');
        expect(result.markup).toContain('Distribution unavailable');
        expect(result.markup).not.toContain('Observed count 45');
      }
    }
  });

  it('caps column reads at four while preserving every bounded bin in each shown column', () => {
    const numeric = tenBinHistogram();
    const columns = new Proxy(Array.from({ length: 6 }, (_, index) => ({ field: `column-${index}`, categories: [], numeric })), {
      get(target, property, receiver) { if (property === '4') throw new Error('Fifth column read'); return Reflect.get(target, property, receiver); },
    });
    const result = cards(columns);
    expect(elements(result.tree).filter(node => node.type === 'article')).toHaveLength(4);
    expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(40);
    expect(result.markup).toContain('Observed count 45');
    expect(result.markup).not.toContain('bins not shown');
    expect(result.markup).toContain('2 more columns not shown · partial display');
    geometry(result.tree);
  });

  it('renders supplied typed categories, with declared shape counts and honest partial/estimated coverage', () => {
    const input: DatasetColumnDistribution = { field: 'kind', categories: [category('A', { count: 9, errorBound: 2, exact: false })],
      counts: { null: 2, missing: 3, emptyArray: 7, unavailable: 4 }, otherObservations: 12 };
    const coverage = { requestedRecords: 30, sampledRecords: 20, requestedColumns: 2, sampledColumns: 1, partial: true };
    const onSelectCategory = vi.fn();
    const result = cards([input], { coverage, onSelectCategory });
    expect(result.markup).toContain('Category Top-K');
    expect(result.markup).toContain('20 / 30 records (sampled / requested denominator)');
    expect(result.markup).toContain('partial inspection');
    expect(result.markup).toContain('estimated count 9 · error bound 2');
    expect(result.markup).toContain('<dt>Empty array</dt><dd>7</dd>');
    expect(result.markup).toContain('<dt>Missing</dt><dd>3</dd>');
    expect(result.markup).toContain('<dt>Unavailable values</dt><dd>4</dd>');
    expect(result.markup).toContain('Supplied category Other/remainder: 12 observations outside supplied Top-K');
    expect(buttons(result.tree)).toHaveLength(0);
    const header = micro(input, { coverage, onSelectCategory });
    expect(controls(header.tree)).toHaveLength(0);
    for (const meaning of ['20 / 30 records (sampled / requested denominator)', 'partial inspection',
      'estimated count 9 · error bound 2', 'Supplied category Other/remainder: 12 observations outside supplied Top-K',
      'Null: 2', 'Missing: 3', 'Unavailable values: 4', 'not population shares']) {
      expect(header.tree.props['aria-label']).toContain(meaning);
    }
    expect(onSelectCategory).not.toHaveBeenCalled();
  });

  it.each([undefined, -1, NaN, Infinity])('keeps absent or invalid Other %s unavailable instead of subtracting estimated Top-K counts', other => {
    const input: DatasetColumnDistribution = { field: 'kind', categories: [category('A', { count: 9, errorBound: 2, exact: false })],
      ...(other === undefined ? {} : { otherObservations: other }) };
    const coverage = { requestedRecords: 30, sampledRecords: 20, requestedColumns: 1, sampledColumns: 1, partial: true };
    for (const result of [cards([input], { coverage }), micro(input, { coverage })]) {
      expect(result.markup).toContain('Category Other/remainder observations unavailable');
      expect(result.markup).toContain('estimated count 9 · error bound 2');
      expect(result.markup).not.toContain('Supplied category Other/remainder: 11');
      expect(result.markup).not.toContain('Supplied category Other/remainder: 0');
      expect(result.markup).toContain('not population shares');
    }
    expect(micro(input, { coverage }).tree.props['aria-label']).toContain('Category Other/remainder observations unavailable');
  });

  it('distinguishes a supplied zero remainder from an unavailable record denominator', () => {
    const input = { field: 'kind', categories: [category('A')], otherObservations: 0 };
    for (const coverage of [undefined, { requestedRecords: 1, sampledRecords: 2,
      requestedColumns: 1, sampledColumns: 1, partial: false }]) {
      for (const result of [cards([input], { coverage }), micro(input, { coverage })]) {
        expect(result.markup).toContain('record denominator unavailable');
        expect(result.markup).toContain('Supplied category Other/remainder: 0 observations outside supplied Top-K');
        expect(result.markup).toContain('exact observed count 1 · error bound 0');
      }
      const meaning = micro(input, { coverage }).tree.props['aria-label'];
      expect(meaning).toContain('record denominator unavailable');
      expect(meaning).toContain('Supplied category Other/remainder: 0');
    }
  });

  it('keeps missing/invalid counters unavailable, including contradictory coverage', () => {
    const result = cards([{ field: 'unknown', categories: [], counts: { null: -1, missing: NaN } }], {
      coverage: { requestedRecords: 1, sampledRecords: 2, requestedColumns: 1, sampledColumns: 1, partial: false },
    });
    expect(result.markup).toContain('coverage unavailable');
    expect(result.markup).toContain('<dt>Missing</dt><dd>unavailable</dd>');
    expect(result.markup).toContain('<dt>Null</dt><dd>unavailable</dd>');
    expect(cards([]).markup).toContain('Column distributions unavailable');
  });

  it.each([-1, NaN, Infinity])('does not turn invalid category count %s into a zero-height observation', count => {
    const input = { field: 'value', categories: [category('A', { count })] };
    const result = micro(input, { onSelectCategory: vi.fn() });
    expect(elements(result.tree).filter(node => node.type === 'rect')).toHaveLength(0);
    expect(result.markup).toContain('unavailable');
    expect(controls(result.tree)).toHaveLength(0);
  });

  it('never uses a display label as category identity and retains exact null/boolean/number/string values', () => {
    const values: JsonScalar[] = [0, false, null, '', '1', 1, 'true', true];
    const onSelectCategory = vi.fn();
    const input = { field: 'mixed', categories: values.map(value => category(value)) };
    const result = cards([input], { onSelectCategory });
    const actions = buttons(result.tree);
    expect(actions).toHaveLength(values.length);
    expect(new Set(actions.map(action => action.props['aria-label'])).size).toBe(values.length);
    actions.forEach((action, index) => {
      const event = mouse<HTMLButtonElement>();
      action.props.onClick?.(event.event);
      expect(event.stopPropagation).toHaveBeenCalledExactlyOnceWith();
      expect(onSelectCategory).toHaveBeenLastCalledWith(path, values[index]);
    });
    expect(onSelectCategory).toHaveBeenCalledTimes(values.length);
  });

  it('discloses full bounded source meaning and withholds oversized values', () => {
    const full = '😀'.repeat(256);
    const onSelectCategory = vi.fn();
    const result = cards([{ field: 'value', categories: [category(full, { label: 'preview…' }), category(`${full}x`)] }], { onSelectCategory });
    const action = buttons(result.tree)[0]!;
    expect(buttons(result.tree)).toHaveLength(1);
    expect(action.props['aria-label']).toContain(full);
    expect(result.markup).toContain(full);
    expect(result.markup).not.toContain(`${full}x`);
    expect(result.markup).toContain('source value unavailable');
    action.props.onClick?.(mouse<HTMLButtonElement>().event);
    expect(onSelectCategory).toHaveBeenCalledExactlyOnceWith(path, full);
  });

  it('caps category reads to eight and keeps extra categories unavailable to actions', () => {
    const categories = new Proxy(Array.from({ length: 10 }, (_, index) => category(`value-${index}`)), {
      get(target, property, receiver) { if (property === '8') throw new Error('Ninth category read'); return Reflect.get(target, property, receiver); },
    });
    const onSelectCategory = vi.fn();
    expect(buttons(cards([{ field: 'kind', categories }], { onSelectCategory }).tree)).toHaveLength(8);
    const result = micro({ field: 'kind', categories }, { onSelectCategory });
    expect(controls(result.tree)).toHaveLength(8);
    expect(result.markup).toContain('2 more categories not shown · partial display');
    expect(result.markup).toContain('omitted category observations unavailable');
    const input = { field: 'kind', categories, otherObservations: 5 };
    for (const shown of [cards([input]), micro(input)]) {
      expect(shown.markup).toContain('2 more categories not shown');
      expect(shown.markup).toContain('Supplied category Other/remainder: 5 observations outside supplied Top-K');
      expect(shown.markup).not.toContain('Other/remainder: 7');
    }
  });

  it('requires callback, source path, positive count, exactness and a zero error bound', () => {
    const noPath = category('no-path'); delete noPath.path;
    const noBound = category('no-bound'); delete noBound.errorBound;
    const input = { field: 'guarded', categories: [noPath, noBound,
      category('estimate', { exact: false }), category('error', { errorBound: 1 }),
      category('invalid', { errorBound: Infinity }), category('zero', { count: 0 }), category(NaN)] };
    const onSelectCategory = vi.fn();
    expect(buttons(cards([input], { onSelectCategory }).tree)).toHaveLength(0);
    expect(controls(micro(input, { onSelectCategory }).tree)).toHaveLength(0);
    const exactInput = { field: 'valid', categories: [category('A')] };
    expect(buttons(cards([exactInput]).tree)).toHaveLength(0);
    expect(controls(micro(exactInput).tree)).toHaveLength(0);
    expect(controls(micro(exactInput, { onSelectCategory, coverage: {
      requestedRecords: 2, sampledRecords: 1, requestedColumns: 1, sampledColumns: 1, partial: false,
    } }).tree)).toHaveLength(0);
  });

  it('keeps header button activation native, isolates its events and rechecks admission at dispatch', () => {
    const selected = category('source');
    const onSelectCategory = vi.fn();
    const result = micro({ field: 'value', categories: [selected, category('estimate', { exact: false })] }, { onSelectCategory });
    expect(result.tree.props.role).toBe('group');
    const action = controls(result.tree)[0]!;
    expect(action.type).toBe('button');
    expect(action.props.type).toBe('button');
    expect(action.props.role).toBeUndefined();
    expect(action.props['aria-label']).toBe('Select exact value · string: "source"');
    const group = elements(result.tree).find(node => node.type === 'g')!;
    const bar = elements(group).find(node => node.type === 'rect');
    const target = elements(group).find(node => node.type === 'foreignObject');
    if (!React.isValidElement<React.SVGProps<SVGRectElement>>(bar)
      || !React.isValidElement<React.SVGProps<SVGForeignObjectElement>>(target)) throw new Error('Missing native bar target');
    for (const name of ['x', 'y', 'width', 'height'] as const) expect(target.props[name]).toBe(bar.props[name]);
    const pointerStop = vi.fn();
    action.props.onPointerDown?.(callbackEvent<React.PointerEvent<HTMLButtonElement>>({ stopPropagation: pointerStop }));
    expect(pointerStop).toHaveBeenCalledExactlyOnceWith();
    const click = mouse<HTMLButtonElement>(); action.props.onClick?.(click.event);
    expect(click.stopPropagation).toHaveBeenCalledExactlyOnceWith();
    expect(onSelectCategory).toHaveBeenCalledExactlyOnceWith(path, 'source');
    for (const key of ['Enter', ' ']) {
      const press = keyboard<HTMLButtonElement>(key); action.props.onKeyDown?.(press.event);
      expect(press.stopPropagation).toHaveBeenCalledExactlyOnceWith();
      expect(press.preventDefault).not.toHaveBeenCalled();
      const release = keyboard<HTMLButtonElement>(key); action.props.onKeyUp?.(release.event);
      expect(release.stopPropagation).toHaveBeenCalledExactlyOnceWith();
      expect(release.preventDefault).not.toHaveBeenCalled();
    }
    expect(onSelectCategory).toHaveBeenCalledTimes(1);
    for (const key of ['Enter', ' ']) {
      const repeated = keyboard<HTMLButtonElement>(key, true); action.props.onKeyDown?.(repeated.event);
      expect(repeated.stopPropagation).toHaveBeenCalledExactlyOnceWith();
      expect(repeated.preventDefault).toHaveBeenCalledExactlyOnceWith();
    }
    expect(onSelectCategory).toHaveBeenCalledTimes(1);
    for (const key of ['ArrowRight', 'Tab']) {
      const navigation = keyboard<HTMLButtonElement>(key); action.props.onKeyDown?.(navigation.event);
      expect(navigation.stopPropagation).not.toHaveBeenCalled();
      expect(navigation.preventDefault).not.toHaveBeenCalled();
    }
    expect(result.tree.props.onClick).toBeUndefined();
    expect(result.tree.props.onPointerDown).toBeUndefined();
    const readonlyGroup = elements(result.tree).filter(node => node.type === 'g')[1]!;
    if (!React.isValidElement<React.SVGProps<SVGGElement>>(readonlyGroup)) throw new Error('Missing SVG group');
    expect(readonlyGroup.props.onClick).toBeUndefined();
    expect(readonlyGroup.props.onKeyDown).toBeUndefined();
    selected.exact = false;
    action.props.onClick?.(mouse<HTMLButtonElement>().event);
    expect(onSelectCategory).toHaveBeenCalledTimes(1);
  });

  it('keeps native card keyboard activation native while containing only activation-key propagation', () => {
    const onSelectCategory = vi.fn();
    const action = buttons(cards([{ field: 'value', categories: [category('A')] }], { onSelectCategory }).tree)[0]!;
    const press = keyboard<HTMLButtonElement>(' '); action.props.onKeyDown?.(press.event);
    expect(press.stopPropagation).toHaveBeenCalledExactlyOnceWith();
    expect(press.preventDefault).not.toHaveBeenCalled();
    expect(onSelectCategory).not.toHaveBeenCalled();
    const tab = keyboard<HTMLButtonElement>('Tab'); action.props.onKeyDown?.(tab.event);
    expect(tab.stopPropagation).not.toHaveBeenCalled();
  });

  it('renders literal hostile labels/values as text, with accessible meaning and no active markup', () => {
    const literal = '</title><img src=x onerror=alert(1)><script>x</script>';
    const input = { field: literal, categories: [category(literal, { label: literal })] };
    const onSelectCategory = vi.fn();
    for (const result of [cards([input], { onSelectCategory }), micro(input, { onSelectCategory })]) {
      expect(result.markup).toContain('&lt;img');
      expect(result.markup).not.toMatch(/<img|<script|<iframe/);
      geometry(result.tree);
    }
    const result = micro(input, { onSelectCategory });
    expect(controls(result.tree)[0]?.props['aria-label']).toContain(literal);
    expect(onSelectCategory).not.toHaveBeenCalled();
  });
});
