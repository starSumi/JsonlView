import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DatasetSampleSummary } from '../../src/shared/dataset-analysis';
import { keyPath } from '../../src/shared/contracts/record';
import { analyzeDatasetColumns } from '../../src/webview/dataset-column-analysis';
import { datasetTableDistributions } from '../../src/webview/features/record-query/dataset-table';
import { recordColumnForPath } from '../../src/webview/format';
import {
  DatasetColumnOverview,
  type DatasetColumnDistribution,
  type DatasetColumnOverviewProps,
} from '../../src/webview/widgets/insights-panel/dataset-column-overview';

function summary(overrides: Partial<DatasetSampleSummary> = {}): DatasetSampleSummary {
  return {
    version: 1,
    scope: 'visible-page',
    coverage: { requestedRecords: 2, sampledRecords: 2, validRecords: 2, invalidRecords: 0, partial: false },
    scenes: { instruction: 2 },
    targets: { present: 2 },
    issues: { 'token-count-mismatch': 1 },
    messages: {
      total: 0, observed: 0, truncated: false,
      roles: { user: 0, assistant: 0, system: 0, tool: 0, function: 0, unknown: 0 },
      lossWeights: { specified: 0, zero: 0, positive: 0, negative: 0, invalid: 0, array: 0 },
    },
    media: { image: 0, audio: 0, video: 0 },
    categories: [{ field: 'label', values: [{ value: 'training', count: 2 }], otherObservations: 0 }],
    tokenLengths: [{ field: 'input_ids', statistics: { count: 2, min: 3, mean: 4, max: 5 } }],
    declaredTokenCounts: [{ field: 'token_count', statistics: { count: 1, min: 9, mean: 9, max: 9 } }],
    ...overrides,
  };
}

function CaptureOverview({ props, capture }: {
  props: DatasetColumnOverviewProps;
  capture: (tree: React.JSX.Element) => void;
}): React.JSX.Element {
  const tree = DatasetColumnOverview(props);
  capture(tree);
  return tree;
}

function render(overrides: Partial<DatasetColumnOverviewProps> = {}) {
  const props: DatasetColumnOverviewProps = {
    summary: summary(), onToggle: vi.fn(), onSelectCategory: vi.fn(), onOpenInsights: vi.fn(), ...overrides,
  };
  const captured: { tree?: React.JSX.Element } = {};
  const markup = renderToStaticMarkup(<CaptureOverview props={props} capture={tree => { captured.tree = tree; }} />);
  if (!captured.tree) throw new Error('Overview did not render');
  return { props, tree: captured.tree, markup };
}

type Button = React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>;
function buttons(node: React.ReactNode): Button[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return [];
  return [
    ...(node.type === 'button' ? [node as Button] : []),
    ...buttons(node.props.children),
  ];
}

function click(button: Button | undefined): void {
  expect(button).toBeDefined();
  button?.props.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
}

// SSR and captured native callbacks cover presentation contracts, not mounted focus or host acceptance.
it('composes real numeric cards from the accepted column pipeline without requiring semantic scenes', () => {
  const score = recordColumnForPath(keyPath('score'))!;
  const analysis = analyzeDatasetColumns([1, 1, 1, 9].map((value, index) => ({
    ref: { generation: 'g', ordinal: String(index), byteStart: '0', byteEndExclusive: '2', contentByteLength: '1',
      delimiterByteLength: 1, parseState: 'valid' as const }, genericSummary: 'Synthetic numeric record',
    cells: [{ columnId: score.id, kind: 'number' as const, value }],
  })), [score]);
  const distributions = datasetTableDistributions(analysis, [score]);
  const expanded = render({ summary: undefined, expanded: true, distributions, columnCoverage: analysis.coverage }).markup;
  expect(expanded).toContain('class="dataset-distribution-cards"');
  expect(expanded).toContain('Numeric histogram');
  expect(expanded).toContain('<svg');
  expect(expanded).not.toContain('Record scenes');
  expect(render({ summary: undefined, expanded: false, distributions, columnCoverage: analysis.coverage }).markup).not.toContain('<svg');
});

describe('DatasetColumnOverview', () => {
  it('shows real column coverage when ordinary rows have no semantic scene summary', () => {
    const { markup } = render({ summary: undefined, expanded: true,
      columnCoverage: { requestedRecords: 20, sampledRecords: 12, requestedColumns: 4, sampledColumns: 2, partial: true },
      distributions: [{ columnId: 'score', field: 'Score', categories: [], numeric: { count: 12, min: 1, max: 4, mean: 2 } }],
    });
    expect(markup).toContain('12 / 20 records inspected for columns · partial inspection · semantic coverage unavailable');
    expect(markup).toContain('2 / 4 source columns inspected');
    expect(markup).toContain('Score');
    expect(markup).toContain('Dataset observations unavailable');
    expect(markup).not.toContain('Record scenes');
    expect(markup).not.toContain('Target presence');
  });

  it('defaults to a collapsed visible-page disclosure with coverage and compact observations', () => {
    const inaccessible = new Proxy([] as DatasetColumnDistribution[], {
      get: () => { throw new Error('Collapsed distributions must not be read'); },
    });
    const { markup, props } = render({ distributions: inaccessible });
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('visible-page · 2 / 2 records inspected');
    expect(markup).toContain('Scenes: instruction 2');
    expect(markup).toContain('Targets: present 2');
    expect(markup).toContain('Token arrays: input_ids 3–5');
    expect(markup).toContain('Declared tokens: token_count 9–9');
    expect(markup).toContain('Issues: token count mismatch 1');
    expect(markup).toMatch(/<div[^>]*hidden=""[^>]*><\/div>/u);
    expect(markup).not.toContain('Column distributions');
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onSelectCategory).not.toHaveBeenCalled();
  });

  it('renders bounded details with separate observed and declared token statistics when expanded', () => {
    const { markup } = render({ expanded: true });
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).not.toContain('hidden=""');
    expect(markup).toContain('Observed token array lengths');
    expect(markup).toContain('input_ids: min 3 · mean 4.0 · max 5 · 2 records');
    expect(markup).toContain('Declared token counts');
    expect(markup).toContain('token_count: min 9 · mean 9.0 · max 9 · 1 record');
    expect(markup).toContain('Column distributions');
    expect(markup).toContain('not whole-file totals');
    expect(markup).toContain('No tokenizer or training configuration is inferred');
    expect(markup).toContain('token count mismatch · 1');
  });

  it.each(['coverage', 'records', 'messages', 'fields'] as const)('makes partial %s inspection explicit', (reason) => {
    const value = summary();
    if (reason === 'coverage') value.coverage.partial = true;
    if (reason === 'records') value.coverage.requestedRecords = 10;
    if (reason === 'messages') value.messages.truncated = true;
    if (reason === 'fields') value.issues['inspection-truncated'] = 1;
    const { markup } = render({ summary: value });
    expect(markup).toContain('2 / ' + (reason === 'records' ? '10' : '2') + ' records inspected · partial inspection');
  });

  it('uses native disclosure semantics, a resolvable target, and controlled toggle callbacks', () => {
    for (const expanded of [false, true]) {
      const { tree, markup, props } = render({ expanded });
      const toggle = buttons(tree).find(button => button.props['aria-label'] === 'Dataset overview');
      expect(toggle?.props.type).toBe('button');
      expect(toggle?.props['aria-expanded']).toBe(expanded);
      const target = toggle?.props['aria-controls'];
      expect(target).toBeTruthy();
      expect(markup).toContain(`id="${target}"`);
      expect(markup).not.toMatch(/autofocus|tabindex/u);
      click(toggle);
      expect(props.onToggle).toHaveBeenCalledExactlyOnceWith(!expanded);
      expect(props.onOpenInsights).not.toHaveBeenCalled();
    }
    const markup = renderToStaticMarkup(<>
      <DatasetColumnOverview onToggle={vi.fn()} onSelectCategory={vi.fn()} onOpenInsights={vi.fn()} />
      <DatasetColumnOverview onToggle={vi.fn()} onSelectCategory={vi.fn()} onOpenInsights={vi.fn()} />
    </>);
    const targets = [...markup.matchAll(/aria-controls="([^"]+)"/gu)].map(match => match[1]);
    expect(targets).toHaveLength(2);
    expect(new Set(targets).size).toBe(2);
  });

  it('enables only explicitly exact source-path categories and preserves the exact scalar and path', () => {
    const path = keyPath('literal.key', 'label');
    const { tree, markup, props } = render({ expanded: true, distributions: [{
      field: 'Display label',
      categories: [
        { label: 'Training', value: 'raw-training', count: 2, exact: true, path },
        { label: 'Estimated', value: 'estimate', count: 2, exact: false, path },
        { label: 'Unspecified', value: 'unknown', count: 2, path },
        { label: 'No source path', value: 'missing', count: 2, exact: true },
      ],
    }] });
    const categories = buttons(tree).filter(button => button.props['aria-label']?.startsWith('Select exact'));
    expect(categories).toHaveLength(1);
    expect(categories[0]?.props.disabled).not.toBe(true);
    expect(markup).toContain('Estimated · estimated count 2 · error bound unavailable');
    expect(markup).toContain('Unspecified · 2 · label only');
    expect(markup).toContain('No source path · 2 · source path unavailable');
    click(categories[0]);
    expect(props.onSelectCategory).toHaveBeenCalledExactlyOnceWith(path, 'raw-training');
    expect(vi.mocked(props.onSelectCategory).mock.calls[0]?.[0]).toBe(path);
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onOpenInsights).not.toHaveBeenCalled();
  });

  it.each([0, 2])('exposes the estimated count and error bound %s as accessible text without an exact action', (errorBound) => {
    const { tree, markup, props } = render({ expanded: true, distributions: [{
      field: 'Language',
      categories: [{ label: 'English', value: 'en', count: 7, errorBound, exact: false, path: keyPath('language') }],
    }] });
    expect(markup).toContain(`<span>English · estimated count 7 · error bound ${errorBound}</span>`);
    expect(markup).not.toContain('hidden=""');
    expect(buttons(tree).some(button => button.props['aria-label']?.startsWith('Select exact'))).toBe(false);
    expect(props.onSelectCategory).not.toHaveBeenCalled();
  });

  it('disambiguates colliding scalar labels visually and accessibly while preserving exact typed values', () => {
    const cases = [
      { value: 1, type: 'number' }, { value: '1', type: 'string' },
      { value: true, type: 'boolean' }, { value: 'true', type: 'string' },
      { value: null, type: 'null' }, { value: 'null', type: 'string' },
    ];
    const path = keyPath('mixed');
    const { tree, props } = render({ expanded: true, distributions: [{
      field: 'Mixed', categories: cases.map(({ value }) => ({ label: String(value), value, count: 1, exact: true, path })),
    }] });
    const actions = buttons(tree).filter(button => button.props['aria-label']?.startsWith('Select exact'));
    expect(actions).toHaveLength(cases.length);
    expect(new Set(actions.map(button => button.props['aria-label'])).size).toBe(cases.length);
    cases.forEach(({ value, type }, index) => {
      const action = actions[index]!;
      expect(action.props['aria-label']).toBe(`Select exact Mixed (${type}): ${String(value)}`);
      expect(renderToStaticMarkup(action)).toContain(`${String(value)} · 1 · type: ${type} · exact`);
      click(action);
      expect(props.onSelectCategory).toHaveBeenNthCalledWith(index + 1, path, value);
    });
    expect(props.onSelectCategory).toHaveBeenCalledTimes(cases.length);
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onOpenInsights).not.toHaveBeenCalled();
  });

  it('exposes keyboard disclosures and distinct full values before selecting strings with the same 80-point label', () => {
    const label = 'x'.repeat(80);
    const values = [`${label}A`, `${label}B`];
    const path = keyPath('label');
    const { markup, tree, props } = render({ expanded: true, distributions: [{
      field: 'Label', categories: [
        ...values.map(value => ({ label, value, count: 1, exact: true, path })),
        { label, value: `${label}C`, count: 7, errorBound: 2, exact: false, path },
      ],
    }] });
    const details = [...markup.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/gu)].map(match => match[1]!);
    expect(details).toHaveLength(2);
    const actions = buttons(tree).filter(button => button.props['aria-label']?.startsWith('Select exact'));
    expect(actions).toHaveLength(2);
    values.forEach((value, index) => {
      expect(details[index]).toContain(`<summary aria-label="Inspect full Label string value: ${value}">`);
      expect(details[index]).toContain(`<code>${value}</code>`);
      expect(details[index]!.indexOf('<code>')).toBeLessThan(details[index]!.indexOf('<button'));
      expect(actions[index]?.props['aria-label']).toBe(`Select exact Label (string): ${value}`);
      click(actions[index]);
      expect(props.onSelectCategory).toHaveBeenNthCalledWith(index + 1, path, value);
    });
    expect(markup).not.toContain('tabindex="-1"');
    expect(markup).toContain(`${label} · estimated count 7 · error bound 2`);
    expect(props.onSelectCategory).toHaveBeenCalledTimes(2);
  });

  it('discloses a complete exact value at the 512 UTF-16 code-unit limit', () => {
    const value = `${'x'.repeat(511)}A`;
    const { markup, tree, props } = render({ expanded: true, distributions: [{
      field: 'Label', categories: [{ label: 'x'.repeat(80), value, count: 1, exact: true, path: keyPath('label') }],
    }] });
    expect(markup).toContain(`<code>${value}</code>`);
    click(buttons(tree).find(button => button.props['aria-label'] === `Select exact Label (string): ${value}`));
    expect(props.onSelectCategory).toHaveBeenCalledExactlyOnceWith(keyPath('label'), value);
  });

  it.each([`${'x'.repeat(512)}A`, `${'😀'.repeat(256)}A`])('withholds an exact action when the full value exceeds the code-unit budget', (value) => {
    const { markup, tree, props } = render({ expanded: true, distributions: [{
      field: 'Label', categories: [{ label: 'Truncated value', value, count: 1, exact: true, path: keyPath('label') }],
    }] });
    expect(markup).toContain('source value exceeds 512 UTF-16 code units');
    expect(markup).not.toContain(value);
    expect(markup).not.toContain('<details');
    expect(buttons(tree).some(button => button.props['aria-label']?.startsWith('Select exact'))).toBe(false);
    expect(props.onSelectCategory).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, 8, Number.POSITIVE_INFINITY, Number.NaN])('keeps invalid or out-of-range error bound %s unavailable', (errorBound) => {
    const { markup, tree } = render({ expanded: true, distributions: [{
      field: 'Language',
      categories: [{ label: 'English', value: 'en', count: 7, errorBound, exact: false, path: keyPath('language') }],
    }] });
    expect(markup).toContain('English · estimated count 7 · error bound unavailable');
    expect(buttons(tree).some(button => button.props['aria-label']?.startsWith('Select exact'))).toBe(false);
  });

  it.each([0, false, null, ''] as const)('retains the exact category scalar %s', (value) => {
    const path = { tokens: [{ kind: 'key' as const, value: 'values' }, { kind: 'index' as const, value: 0 }] };
    const { tree, props } = render({ expanded: true, distributions: [{
      field: 'value', categories: [{ label: 'Source value', value, count: 1, exact: true, path }],
    }] });
    click(buttons(tree).find(button => button.props['aria-label']?.startsWith('Select exact')));
    expect(props.onSelectCategory).toHaveBeenCalledExactlyOnceWith(path, value);
  });

  it('keeps summary category labels inert without inventing a source FieldPath', () => {
    const { tree, markup } = render({ expanded: true });
    expect(markup).toContain('training · 2 · label only');
    expect(buttons(tree).some(button => button.props['aria-label']?.startsWith('Select exact'))).toBe(false);
  });

  it('states missing data as unavailable without substituting zero observations', () => {
    const { markup, tree } = render({ summary: undefined, expanded: true });
    expect(markup).toContain('visible-page · coverage unavailable');
    expect(markup).toContain('Dataset observations unavailable');
    expect(markup).toContain('Column distributions unavailable');
    expect(markup).not.toMatch(/0 records|0 issues|No issues observed/u);
    expect(buttons(tree)).toHaveLength(1);
  });

  it('keeps a page with no inspected records distinct from observed empty results', () => {
    const value = summary({
      coverage: { requestedRecords: 10, sampledRecords: 0, validRecords: 0, invalidRecords: 0, partial: true },
      scenes: {}, targets: {}, issues: {}, categories: [], tokenLengths: [], declaredTokenCounts: [],
    });
    const { markup } = render({ summary: value, expanded: true });
    expect(markup).toContain('0 / 10 records inspected · partial inspection');
    expect(markup).toContain('No records inspected; dataset observations unavailable');
    expect(markup).not.toContain('No issues observed');
  });

  it('does not relabel an observed-sample summary as visible-page coverage', () => {
    const { markup } = render({ summary: summary({ scope: 'observed-sample' }), expanded: true });
    expect(markup).toContain('visible-page · coverage unavailable');
    expect(markup).toContain('This summary belongs to observed-sample');
    expect(markup).not.toContain('2 / 2 records inspected');
    expect(markup).not.toContain('instruction 2');
  });

  it.each([false, true])('routes the issue action to existing Insights when expanded=%s', (expanded) => {
    const { tree, props } = render({ expanded });
    click(buttons(tree).find(button => button.props['aria-label'] === 'Open dataset issues in Insights'));
    expect(props.onOpenInsights).toHaveBeenCalledExactlyOnceWith();
    expect(props.onSelectCategory).not.toHaveBeenCalled();
    expect(props.onToggle).not.toHaveBeenCalled();
  });

  it('qualifies an observed lack of issues and leaves missing token data unavailable', () => {
    const { markup, tree } = render({ expanded: true, summary: summary({
      issues: {}, tokenLengths: [], declaredTokenCounts: [],
      coverage: { requestedRecords: 10, sampledRecords: 2, validRecords: 2, invalidRecords: 0, partial: true },
    }) });
    expect(markup).toContain('No issues observed in inspected fields');
    expect(markup).toContain('Token array observations unavailable');
    expect(markup).toContain('Declared token counts unavailable');
    expect(markup).toContain('partial inspection');
    expect(buttons(tree)).toHaveLength(1);
  });

  it('shows the supplied numeric summary and distinct read-only column shape counts', () => {
    const analysis = {
      numeric: { count: 2, min: -2.5, mean: 0.625, max: 3.75, bins: [] },
      counts: {
        missing: 1, null: 2, emptyString: 3, emptyArray: 4, emptyObject: 5,
        array: 6, object: 7, unavailable: 8, unsupported: 9, number: 2, string: 0, boolean: 0,
      },
    };
    const { markup, tree, props } = render({ expanded: true, distributions: [{
      field: 'Score', categories: [], numeric: analysis.numeric, counts: analysis.counts,
    }] });
    for (const [label, value] of [
      ['Numeric min', '-2.5'], ['Numeric mean', '0.625'], ['Numeric max', '3.75'], ['Numeric count', '2'],
      ['Missing', '1'], ['Null', '2'], ['Empty string', '3'], ['Empty array', '4'], ['Empty object', '5'],
      ['Array', '6'], ['Object', '7'], ['Unavailable', '8'], ['Unsupported', '9'],
    ]) expect(markup).toContain(`<dt>${label}</dt><dd>${value}</dd>`);
    expect(markup).toContain('not whole-file totals');
    expect(buttons(tree).some(button => button.props['aria-label']?.startsWith('Select exact'))).toBe(false);
    expect(props.onSelectCategory).not.toHaveBeenCalled();
  });

  it('keeps absent shape counts unavailable without deriving empty objects from object counts', () => {
    const { markup } = render({ expanded: true, distributions: [{
      field: 'Payload', categories: [], counts: { object: 3, array: 2, missing: 0, null: 0 },
    }] });
    expect(markup).toContain('<dt>Object</dt><dd>3</dd>');
    expect(markup).toContain('<dt>Array</dt><dd>2</dd>');
    expect(markup).toContain('<dt>Missing</dt><dd>0</dd>');
    expect(markup).toContain('<dt>Null</dt><dd>0</dd>');
    for (const label of ['Empty string', 'Empty array', 'Empty object', 'Unavailable', 'Unsupported']) {
      expect(markup).toContain(`<dt>${label}</dt><dd>unavailable</dd>`);
    }
  });

  it('keeps missing numeric and shape data distinct from observed zeros', () => {
    const { markup } = render({ expanded: true, distributions: [{ field: 'Unknown', categories: [] }] });
    expect(markup).toContain('Numeric summary unavailable');
    expect(markup).toContain('<dt>Missing</dt><dd>unavailable</dd>');
    expect(markup).not.toContain('<dd>0</dd>');
  });

  it('does not show minimum, mean or maximum observations for a numeric count of zero', () => {
    const { markup } = render({ expanded: true, distributions: [{
      field: 'Empty numeric', categories: [], numeric: { count: 0, min: 0, mean: 0, max: 0 },
    }] });
    expect(markup).toContain('<dt>Numeric count</dt><dd>0</dd>');
    for (const label of ['Numeric min', 'Numeric mean', 'Numeric max']) {
      expect(markup).toContain(`<dt>${label}</dt><dd>unavailable</dd>`);
    }
  });

  it('presents finite numeric extremes compactly and leaves nonfinite measurements unavailable', () => {
    const { markup } = render({ expanded: true, distributions: [{
      field: 'Extremes', categories: [], numeric: { count: 2, min: -1e308, mean: 0, max: 1e308 },
    }, {
      field: 'Invalid', categories: [], numeric: { count: 1, min: Number.NaN, mean: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY },
    }] });
    expect(markup).toContain('<dt>Numeric min</dt><dd>-1E308</dd>');
    expect(markup).toContain('<dt>Numeric max</dt><dd>1E308</dd>');
    expect(markup).toContain('<dt>Numeric mean</dt><dd>0</dd>');
    for (const label of ['Numeric min', 'Numeric mean', 'Numeric max']) {
      expect(markup).toContain(`<dt>${label}</dt><dd>unavailable</dd>`);
    }
  });

  it.each([-1, 0.5, 257, Number.POSITIVE_INFINITY, Number.NaN])('keeps invalid or unbounded page counters %s unavailable', (count) => {
    const { markup } = render({ expanded: true, distributions: [{
      field: 'Invalid counts', categories: [], counts: { missing: count, null: 0 },
      numeric: { count, min: 1, mean: 1, max: 1 },
    }] });
    expect(markup).toContain('<dt>Missing</dt><dd>unavailable</dd>');
    expect(markup).toContain('<dt>Null</dt><dd>0</dd>');
    expect(markup).toContain('<dt>Numeric count</dt><dd>unavailable</dd>');
    expect(markup).toContain('<dt>Numeric min</dt><dd>unavailable</dd>');
  });

  it('bounds distributions and categories while disclosing observations outside the display limits', () => {
    const distributions = Array.from({ length: 6 }, (_, index) => ({
      field: `column-${index}`,
      categories: Array.from({ length: 12 }, (_, category) => ({ label: `item-${category}`, value: category, count: 1 })),
      otherObservations: 7,
    }));
    const { markup } = render({ expanded: true, distributions });
    expect(markup).toContain('column-3');
    expect(markup).not.toContain('column-4');
    expect(markup).toContain('2 more columns not shown');
    expect(markup).toContain('item-7');
    expect(markup).not.toContain('item-8');
    expect(markup).toContain('4 more categories not shown');
    expect(markup).toContain('7 further observations outside the category limit');
  });

  it('escapes supplied field/category labels and respects an explicitly empty distribution list', () => {
    const { markup } = render({ expanded: true, distributions: [{
      field: '<script>field()</script>', categories: [{ label: '<script>label()</script>', value: 'raw', count: 1 }],
    }] });
    expect(markup).toContain('&lt;script&gt;');
    expect(markup).not.toContain('<script>');
    const empty = render({ expanded: true, distributions: [] }).markup;
    expect(empty).toContain('Column distributions unavailable');
    expect(empty).not.toContain('training · 2');
  });
});
