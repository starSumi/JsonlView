import { describe, expect, it } from 'vitest';
import { isExtensionMessage } from '../../src/shared/contracts/extension-message';
import { keyPath, PROTOCOL_VERSION, type CellProjection, type ColumnSpec, type JsonKind, type JsonScalar, type RowProjection } from '../../src/shared/types';
import { recordColumnForPath } from '../../src/webview/format';
import {
  analyzeDatasetColumns, datasetColumnIdentity, sameDatasetColumnIdentity,
} from '../../src/webview/dataset-column-analysis';

const column = (field = 'value'): ColumnSpec => recordColumnForPath(keyPath(field), field)!;
const VALUE_COLUMN_ID = column().id;
const row = (cells: CellProjection[]): RowProjection => ({
  ref: { generation: 'g', ordinal: '0', byteStart: '0', byteEndExclusive: '1',
    contentByteLength: '1', delimiterByteLength: 1, parseState: 'valid' },
  genericSummary: 'unrelated preview', cells,
});

// Containers and non-JSON values intentionally exercise unavailable/unsupported
// inputs without widening the product's scalar-only CellProjection contract.
function cell(value: unknown, kind?: JsonKind, columnId = VALUE_COLUMN_ID): CellProjection {
  return { columnId, ...(value === undefined ? {} : { value: value as JsonScalar }),
    ...(kind === undefined ? {} : { kind }) };
}

const analyze = (values: readonly unknown[]) => analyzeDatasetColumns(values.map((value) => row([cell(value)])), [column()]);
const key = (value: string | number | boolean): string => JSON.stringify([typeof value, value]);

describe('accepted-page typed column analysis', () => {
  it('measures complete scalar string lengths without treating previews, truncated values or lengths as tokens', () => {
    const rows = [row([cell('a', 'string')]), row([cell('😀', 'string')]), row([cell('', 'string')]),
      row([{ ...cell('partial', 'string'), truncated: true }]), row([{ columnId: VALUE_COLUMN_ID, kind: 'string', preview: 'not a value' }]),
      row([cell('x'.repeat(600), 'string')]), row([cell(3, 'number')])];
    const observed = analyzeDatasetColumns(rows, [column()]).columns[0]!;
    expect(observed.textLength).toMatchObject({ count: 4, min: 0, max: 600 });
    expect(observed.textLength!.mean).toBeCloseTo(150.75, 12);
    expect(observed.textLength!.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(4);
    expect(observed.numeric).toMatchObject({ count: 1, min: 3, max: 3 });
    expect(observed.unavailableValues.scalar).toBe(2);
    expect(observed.categories.candidates.some(candidate => candidate.filterValue === 'x'.repeat(600))).toBe(false);
    expect(analyzeDatasetColumns([row([{ ...cell('partial', 'string'), truncated: true }])], [column()]).columns[0]!.textLength).toBeUndefined();
  });

  it('reports page scope and disjoint mixed observations without coercing categories', () => {
    const result = analyze([1, 3, '1', '3', true, false, '', null, undefined, [], [1], {}, Number.NaN, Infinity]);
    expect(result.scope).toBe('visible-page');
    expect(result.coverage).toEqual({ requestedRecords: 14, sampledRecords: 14,
      requestedColumns: 1, sampledColumns: 1, skippedColumns: 0, partial: false });
    const observed = result.columns[0]!;
    expect(observed.counts).toEqual({ missing: 1, null: 1, emptyString: 1, string: 2, number: 2, boolean: 2,
      emptyArray: 1, array: 1, object: 1, unavailable: 0, unsupported: 2 });
    expect(Object.values(observed.counts).reduce((sum, count) => sum + count, 0)).toBe(14);
    expect(observed.numeric).toMatchObject({ count: 2, min: 1, max: 3, mean: 2 });
    expect(observed.categories.observedValues).toBe(7);
    expect(observed.categories.candidates.map((candidate) => key(candidate.filterValue)))
      .toEqual([key(false), key(true), key(1), key(3), key(''), key('1'), key('3')]);
    expect(observed.categories.candidates.every((candidate) => candidate.exact && candidate.errorBound === 0)).toBe(true);
  });

  it('does not read previews, row summaries, dataset observations, profiles, or media', () => {
    const number = cell(12, 'integer');
    const string = cell(undefined, 'string');
    const array = cell(undefined, 'array');
    const object = cell(undefined, 'object');
    for (const projected of [number, string, array, object]) {
      Object.defineProperty(projected, 'preview', { get: () => { throw new Error('No preview access'); } });
    }
    const rows = [number, string, array, object].map((projected) => row([projected]));
    for (const projected of rows) {
      for (const field of ['genericSummary', 'dataset', 'profile', 'conversation']) {
        Object.defineProperty(projected, field, { get: () => { throw new Error('Only cells and parse metadata may be read'); } });
      }
    }
    const result = analyzeDatasetColumns(rows, [column()]);
    expect(result.columns[0]!.numeric).toMatchObject({ count: 1, min: 12, max: 12, mean: 12 });
    expect(result.columns[0]!.unavailableValues).toEqual({ scalar: 1, array: 1, object: 1 });
    expect(result.truncation.values).toBe(true);
  });

  it('distinguishes missing, explicit null, empty strings, and preview-only values', () => {
    const rows = [row([]), row([cell(undefined)]), row([cell(null, 'null')]), row([cell('', 'string')]),
      row([{ columnId: VALUE_COLUMN_ID, kind: 'string', preview: '' }]),
      row([{ columnId: VALUE_COLUMN_ID, kind: 'null', preview: 'null' }]),
      row([{ columnId: VALUE_COLUMN_ID, kind: 'number', preview: '123' }]),
      row([{ columnId: VALUE_COLUMN_ID, kind: 'array', preview: '[]' }]),
      row([{ columnId: VALUE_COLUMN_ID, kind: 'object', preview: '{}' }])];
    const observed = analyzeDatasetColumns(rows, [column()]).columns[0]!;
    expect(observed.counts).toMatchObject({ missing: 2, null: 1, emptyString: 1,
      emptyArray: 0, array: 1, object: 1, unavailable: 3, unsupported: 0 });
    expect(observed.unavailableValues).toEqual({ scalar: 3, array: 1, object: 1 });
    expect(observed.numeric).toBeUndefined();
    expect(observed.categories.candidates).toEqual([
      { key: 'string:""', kind: 'string', filterValue: '', label: '', labelTruncated: false, estimatedCount: 1, errorBound: 0, exact: false },
    ]);
  });

  it('treats simultaneous value and truncated=true as unavailable even when ROWS accepts it', () => {
    const rows = [cell('prefix', 'string'), cell(123, 'number'), cell(true, 'boolean'), cell(null, 'null'),
      cell('', 'string')].map((projected) => row([{ ...projected, truncated: true }]));
    expect(isExtensionMessage({
      protocolVersion: PROTOCOL_VERSION, type: 'ROWS', documentId: 'doc', generation: 'g', requestId: 'rows',
      payload: { rows, columns: [column()], anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '5' },
    })).toBe(true);
    const result = analyzeDatasetColumns(rows, [column()]);
    expect(result.columns[0]!.counts).toMatchObject({ unavailable: 5, missing: 0, null: 0, emptyString: 0, number: 0, boolean: 0, string: 0 });
    expect(result.columns[0]!.numeric).toBeUndefined();
    expect(result.columns[0]!.categories).toMatchObject({ candidates: [], observedValues: 0, exact: false, truncated: true });
    expect(result.truncation.values).toBe(true);
    expect(result.coverage.partial).toBe(true);
    const complete = analyzeDatasetColumns([row([{ ...cell('complete', 'string'), truncated: false }])], [column()]);
    expect(complete.columns[0]!.categories).toMatchObject({ exact: true, observedValues: 1, truncated: false });
    expect(complete.columns[0]!.categories.candidates[0]!.filterValue).toBe('complete');
  });

  it('does not read a truncated cell value or preview, including containers and missing kind', () => {
    const kinds = [undefined, 'string', 'number', 'boolean', 'null', 'array', 'object'] as const;
    const rows = kinds.map((kind) => {
      const projected = { ...cell(undefined, kind), truncated: true };
      for (const field of ['value', 'preview']) {
        Object.defineProperty(projected, field, { get: () => { throw new Error('Truncated values must not be read'); } });
      }
      return row([projected]);
    });
    const observed = analyzeDatasetColumns(rows, [column()]).columns[0]!;
    expect(observed.counts.unavailable).toBe(7);
    expect(observed.unavailableValues).toEqual({ scalar: 5, array: 1, object: 1 });
    expect(observed.categories.candidates).toEqual([]);
    expect(observed.numeric).toBeUndefined();
  });

  it('distinguishes unavailable parse states from an absent field in a valid record', () => {
    const states = ['invalid_json', 'blank', 'oversized', 'encoding_error', 'unknown'] as const;
    const rows = [row([]), ...states.map((parseState) => {
      const projected = row([]);
      return { ...projected, ref: { ...projected.ref, parseState } };
    })];
    expect(isExtensionMessage({
      protocolVersion: PROTOCOL_VERSION, type: 'ROWS', documentId: 'doc', generation: 'g', requestId: 'rows',
      payload: { rows, columns: [column()], anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '6' },
    })).toBe(true);
    const result = analyzeDatasetColumns(rows, [column()]);
    expect(result.columns[0]!.counts).toMatchObject({ missing: 1, unavailable: 5, unsupported: 0 });
    expect(result.columns[0]!.unavailableValues.scalar).toBe(5);
    expect(result.coverage).toMatchObject({ requestedRecords: 6, sampledRecords: 6, partial: true });
    expect(result.truncation.values).toBe(true);
    expect(result.columns[0]!.categories.exact).toBe(false);
    expect(analyzeDatasetColumns(rows, []).coverage.partial).toBe(true);
    expect(analyzeDatasetColumns([row([])], [column()]).coverage.partial).toBe(false);
  });

  it('does not read cells or consume typed values belonging to an invalid record', () => {
    const projected = row([cell(42, 'number')]);
    projected.ref.parseState = 'invalid_json';
    Object.defineProperty(projected, 'cells', { get: () => { throw new Error('Invalid record cells are unavailable'); } });
    const observed = analyzeDatasetColumns([projected], [column()]).columns[0]!;
    expect(observed.counts).toMatchObject({ missing: 0, unavailable: 1, number: 0 });
    expect(observed.numeric).toBeUndefined();
    expect(observed.categories.candidates).toEqual([]);
  });

  it('does not enumerate containers or use their children as categories or numbers', () => {
    const object = Object.defineProperty({}, 'image', { enumerable: true, get: () => { throw new Error('No media access'); } });
    const array = Object.defineProperty([0], '0', { get: () => { throw new Error('No array element access'); } });
    const observed = analyze([[], array, object]).columns[0]!;
    expect(observed.counts).toMatchObject({ emptyArray: 1, array: 1, object: 1 });
    expect(observed.categories.candidates).toEqual([]);
    expect(observed.numeric).toBeUndefined();
  });

  it('rejects nonfinite, non-JSON, and mismatched typed values without coercion', () => {
    const rows = [cell(NaN, 'number'), cell(Infinity, 'number'), cell(-Infinity, 'number'),
      cell(1n), cell(Symbol('x')), cell(() => 3), cell(3, 'string'), cell('3', 'number'),
      cell(null, 'boolean'), cell([], 'object'), cell({}, 'array')].map((projected) => row([projected]));
    const observed = analyzeDatasetColumns(rows, [column()]).columns[0]!;
    expect(observed.counts.unsupported).toBe(11);
    expect(observed.numeric).toBeUndefined();
    expect(observed.categories.observedValues).toBe(0);
  });

  it('emits at most eight finite numeric bins, with the maximum included once', () => {
    const values = Array.from({ length: 25 }, (_, index) => index - 12);
    const numeric = analyze(values).columns[0]!.numeric!;
    expect(numeric).toMatchObject({ count: 25, min: -12, max: 12 });
    expect(numeric.mean).toBeCloseTo(0);
    expect(numeric.bins).toHaveLength(8);
    expect(numeric.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(values.length);
    for (const bin of numeric.bins) {
      expect(Number.isFinite(bin.lower) && Number.isFinite(bin.upper)).toBe(true);
      expect(bin.count).toBe(values.filter((value) => value >= bin.lower
        && (value < bin.upper || (bin.upperInclusive && value === bin.upper))).length);
    }
    expect(numeric.bins.at(-1)?.upperInclusive).toBe(true);
  });

  it('handles constant values, zeros, subnormals, and opposite finite extremes', () => {
    expect(analyze([7, 7, 7]).columns[0]!.numeric).toEqual({ count: 3, min: 7, max: 7, mean: 7,
      bins: [{ lower: 7, upper: 7, upperInclusive: true, count: 3 }] });
    for (const values of [[0, 0], [Number.MIN_VALUE, 2 * Number.MIN_VALUE],
      [-Number.MAX_VALUE, 0, Number.MAX_VALUE], [Number.MAX_VALUE, Number.MAX_VALUE],
      Array.from({ length: 7 }, (_, index) => Number.MAX_VALUE * (1 - index * Number.EPSILON))]) {
      const numeric = analyze(values).columns[0]!.numeric!;
      expect(Number.isFinite(numeric.mean)).toBe(true);
      expect(numeric.mean).toBeGreaterThanOrEqual(numeric.min);
      expect(numeric.mean).toBeLessThanOrEqual(numeric.max);
      expect(numeric.bins.every((bin) => Number.isFinite(bin.lower) && Number.isFinite(bin.upper))).toBe(true);
      expect(numeric.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(values.length);
      for (const bin of numeric.bins) {
        expect(bin.lower).toBeLessThanOrEqual(bin.upper);
        expect(bin.count).toBe(values.filter((value) => value >= bin.lower
          && (value < bin.upper || (bin.upperInclusive && value === bin.upper))).length);
      }
    }
    expect(analyze([-Number.MAX_VALUE, Number.MAX_VALUE]).columns[0]!.numeric!.mean).toBe(0);
    expect(analyze([1, 2, 3]).columns[0]!.numeric!.mean).toBeCloseTo(2);
  });

  it('keeps eight exact categories until a ninth distinct supported value arrives', () => {
    const values = Array.from({ length: 8 }, (_, index) => `v${index}`);
    const exact = analyze([...values, ...values]).columns[0]!.categories;
    expect(exact).toMatchObject({ exact: true, truncated: false, observedValues: 16, omittedValues: 0 });
    expect(exact.candidates).toHaveLength(8);
    expect(exact.candidates.every((candidate) => candidate.estimatedCount === 2 && candidate.errorBound === 0)).toBe(true);
    const replaced = analyze([...values, ...values, 'v8']).columns[0]!.categories;
    expect(replaced).toMatchObject({ exact: false, truncated: true });
    expect(replaced.candidates).toHaveLength(8);
    expect(replaced.candidates.find((candidate) => candidate.filterValue === 'v8'))
      .toMatchObject({ estimatedCount: 3, errorBound: 2, exact: false });
  });

  it('resolves replacement ties by canonical-key ordinal order rather than insertion order', () => {
    const values = ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];
    const candidates = analyze([...values, 'i']).columns[0]!.categories.candidates;
    expect(candidates.map((candidate) => candidate.filterValue)).toEqual(['i', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(candidates.find((candidate) => candidate.filterValue === 'i')).toMatchObject({ estimatedCount: 2, errorBound: 1 });
    expect(candidates).toEqual(analyze([...values].reverse().concat('i')).columns[0]!.categories.candidates);
  });

  it('sorts equal-frequency output by canonical-key ordinal order without locale or insertion ordering', () => {
    const values = ['z', 'ä', 'a', 'Z', '😀', '🧠'];
    const first = analyze(values).columns[0]!.categories.candidates;
    expect(first.map((candidate) => candidate.filterValue)).toEqual(['Z', 'a', 'z', 'ä', '😀', '🧠']);
    expect(first).toEqual(analyze([...values].reverse()).columns[0]!.categories.candidates);
  });

  it('retires exact eligibility for every candidate after replacement or statistical truncation', () => {
    const replaced = analyze([...Array.from({ length: 20 }, () => 'hot'),
      ...Array.from({ length: 8 }, (_, index) => `v${index}`)]).columns[0]!.categories;
    expect(replaced.candidates.find((candidate) => candidate.filterValue === 'hot'))
      .toMatchObject({ errorBound: 0, estimatedCount: 20, exact: false });
    const omitted = analyze(['kept', 'x'.repeat(513)]).columns[0]!.categories;
    expect(omitted.candidates[0]).toMatchObject({ errorBound: 0, exact: false });
    const partial = analyzeDatasetColumns([row([cell('kept')])], [column()], true).columns[0]!.categories;
    const capped = analyze(Array.from({ length: 257 }, () => 'kept')).columns[0]!.categories;
    const unavailable = analyzeDatasetColumns([row([cell('kept')]),
      row([{ ...cell('ignored', 'string'), truncated: true }])], [column()]).columns[0]!.categories;
    const invalid = row([]);
    invalid.ref.parseState = 'invalid_json';
    const invalidRecord = analyzeDatasetColumns([row([cell('kept')]), invalid], [column()]).columns[0]!.categories;
    for (const categories of [replaced, omitted, partial, capped, unavailable, invalidRecord]) {
      expect(categories.exact).toBe(false);
      expect(categories.candidates.every((candidate) => !candidate.exact)).toBe(true);
    }
  });

  it('bounds estimated counts against an exact oracle under deterministic candidate churn', () => {
    for (let seed = 1; seed <= 24; seed += 1) {
      let state = seed;
      const values = Array.from({ length: 256 }, (_, index) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return index % 3 === 0 ? 'hot' : `category-${state % 41}`;
      });
      const oracle = new Map<string, number>();
      for (const value of values) oracle.set(key(value), (oracle.get(key(value)) ?? 0) + 1);
      const categories = analyze(values).columns[0]!.categories;
      expect(categories.candidates).toHaveLength(8);
      expect(categories.candidates.reduce((sum, candidate) => sum + candidate.estimatedCount, 0)).toBe(256);
      for (const candidate of categories.candidates) {
        const actual = oracle.get(key(candidate.filterValue))!;
        expect(actual).toBeGreaterThanOrEqual(candidate.estimatedCount - candidate.errorBound);
        expect(actual).toBeLessThanOrEqual(candidate.estimatedCount);
        expect(candidate.exact).toBe(false);
      }
      for (const [value, count] of oracle) {
        if (count > values.length / 8) expect(categories.candidates.some((candidate) => key(candidate.filterValue) === value)).toBe(true);
      }
      expect(categories.candidates[0]!.filterValue).toBe('hot');
    }
  });

  it('separates primitive types, merges numeric kinds, and gives deterministic ties', () => {
    const rows = [cell(1, 'integer'), cell(1, 'number'), cell('1', 'string'), cell(true, 'boolean'),
      cell('true', 'string'), cell(-0, 'number'), cell(0, 'integer')].map((projected) => row([projected]));
    const first = analyzeDatasetColumns(rows, [column()]);
    expect(first).toEqual(analyzeDatasetColumns(rows, [column()]));
    const candidates = first.columns[0]!.categories.candidates;
    expect(candidates).toHaveLength(5);
    expect(candidates.map((candidate) => [candidate.kind, candidate.filterValue, candidate.estimatedCount]))
      .toEqual([['number', 0, 2], ['number', 1, 2], ['boolean', true, 1], ['string', '1', 1], ['string', 'true', 1]]);
    expect(candidates.map((candidate) => candidate.key)).toEqual(['number:0', 'number:1', 'boolean:true', 'string:"1"', 'string:"true"']);
  });

  it('does not retain string filter values beyond 512 UTF-16 code units', () => {
    const boundary = '😀'.repeat(251) + 'a';
    const tooLong = boundary + 'x';
    const result = analyze([boundary, tooLong, tooLong, 'short']);
    const categories = result.columns[0]!.categories;
    expect(categories).toMatchObject({ observedValues: 4, omittedValues: 2, exact: false, truncated: true });
    expect(categories.candidates.some((candidate) => candidate.filterValue === boundary)).toBe(true);
    expect(categories.candidates.find((candidate) => candidate.filterValue === boundary)!.key.length).toBe(512);
    expect(JSON.stringify(result)).not.toContain(tooLong);
    expect(result.truncation.categories).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.columns[0]!.counts.unsupported).toBe(2);
    expect(categories.candidates.every((candidate) => candidate.errorBound === 0 && !candidate.exact)).toBe(true);
    const omitted = analyze([tooLong]).columns[0]!.categories;
    expect(omitted.candidates).toEqual([]);
    expect(omitted).toMatchObject({ omittedValues: 1, exact: false, truncated: true });
  });

  it('bounds canonical keys after encoding the type prefix and JSON escapes', () => {
    const boundary = 'a'.repeat(503);
    const escaped = '\\'.repeat(251);
    const result = analyze([boundary, escaped, boundary + 'a', escaped + '\\']);
    const categories = result.columns[0]!.categories;
    expect(categories.candidates.map((candidate) => candidate.filterValue)).toEqual([escaped, boundary]);
    expect(categories.candidates.map((candidate) => candidate.key.length)).toEqual([511, 512]);
    expect(categories).toMatchObject({ observedValues: 4, omittedValues: 2, exact: false, truncated: true });
    expect(result.columns[0]!.counts.unsupported).toBe(2);
    expect(categories.candidates.every((candidate) => !candidate.exact)).toBe(true);
  });

  it('limits labels to 80 code points while preserving bounded exact filter values', () => {
    const value = '😀'.repeat(81);
    const inputColumn = { ...column(), label: '𠮷'.repeat(81) };
    const result = analyzeDatasetColumns([row([cell(value)])], [inputColumn]);
    const observed = result.columns[0]!;
    const candidate = observed.categories.candidates[0]!;
    expect([...observed.label]).toHaveLength(80);
    expect([...candidate.label]).toHaveLength(80);
    expect(candidate.label).toBe('😀'.repeat(79) + '…');
    expect(candidate.filterValue).toBe(value);
    expect(candidate).toMatchObject({ labelTruncated: true, exact: true, errorBound: 0 });
    expect(result.truncation.labels).toBe(true);
    const boundary = analyze(['😀'.repeat(80)]).columns[0]!.categories.candidates[0]!;
    expect(boundary.labelTruncated).toBe(false);
    expect([...boundary.label]).toHaveLength(80);
  });

  it('reads only the first 256 rows and retains requested coverage', () => {
    const rows = Array.from({ length: 256 }, () => row([cell(1, 'integer')]));
    const boundary = analyzeDatasetColumns(rows, [column()]);
    expect(boundary.coverage).toMatchObject({ requestedRecords: 256, sampledRecords: 256, partial: false });
    expect(boundary.truncation.rows).toBe(false);
    const outside = row([]);
    Object.defineProperty(outside, 'cells', { get: () => { throw new Error('Outside row budget'); } });
    Object.defineProperty(outside, 'ref', { get: () => { throw new Error('Outside row budget'); } });
    const limited = analyzeDatasetColumns([...rows, outside], [column()]);
    expect(limited.coverage).toMatchObject({ requestedRecords: 257, sampledRecords: 256, partial: true });
    expect(limited.truncation.rows).toBe(true);
    expect(limited.columns[0]!.numeric?.count).toBe(256);
  });

  it('analyzes the first 32 record columns, skipping other sources and avoiding later values', () => {
    const columns = Array.from({ length: 32 }, (_, index) => column(`v${index}`));
    const cells = columns.map((item, index) => cell(index, 'integer', item.id));
    expect(analyzeDatasetColumns([row(cells)], columns).truncation.columns).toBe(false);
    const outside = column('outside');
    Object.defineProperty(outside, 'path', { get: () => { throw new Error('Outside column budget'); } });
    Object.defineProperty(outside, 'label', { get: () => { throw new Error('Outside column budget'); } });
    const outsideCell: CellProjection = { columnId: outside.id };
    Object.defineProperty(outsideCell, 'value', { get: () => { throw new Error('Outside value budget'); } });
    const profile: ColumnSpec = { id: 'profile', source: 'profile', label: 'Profile', path: keyPath('p') };
    const system: ColumnSpec = { id: 'system', source: 'system', label: 'System' };
    const result = analyzeDatasetColumns([row([...cells, outsideCell])], [profile, ...columns, system, outside]);
    expect(result.columns).toHaveLength(32);
    expect(result.coverage).toMatchObject({ requestedColumns: 35, sampledColumns: 32, skippedColumns: 2, partial: true });
    expect(result.truncation.columns).toBe(true);
    expect(result.columns.at(-1)!.numeric).toMatchObject({ min: 31, max: 31 });
  });

  it('skips pathless columns without guessing a path from their label or ID', () => {
    const pathless: ColumnSpec = { id: 'value', label: '$.value', source: 'record' };
    const profile: ColumnSpec = { ...column('p'), source: 'profile' };
    const result = analyzeDatasetColumns([row([cell(9)])], [pathless, profile]);
    expect(result.columns).toEqual([]);
    expect(result.coverage).toMatchObject({ requestedColumns: 2, sampledColumns: 0, skippedColumns: 2, partial: true });
    expect(datasetColumnIdentity(pathless)).toBeUndefined();
    expect(datasetColumnIdentity(profile)).toBeUndefined();
    const columns = [pathless, ...Array.from({ length: 32 }, (_, index) => column(`v${index}`))];
    expect(analyzeDatasetColumns([], columns).columns).toHaveLength(31);
    expect(analyzeDatasetColumns([], columns).truncation.columns).toBe(true);
  });

  it('rejects ID/path mismatches that the accepted ROWS contract permits', () => {
    const valid = recordColumnForPath(keyPath('value'))!;
    const mismatched = { ...valid, id: recordColumnForPath(keyPath('other'))!.id };
    const projected = row([cell(42, 'integer', mismatched.id)]);
    expect(isExtensionMessage({
      protocolVersion: PROTOCOL_VERSION, type: 'ROWS', documentId: 'doc', generation: 'g', requestId: 'rows',
      payload: { rows: [projected], columns: [mismatched], anchorOrdinal: '0',
        hasBefore: false, hasAfter: false, indexedRecords: '1' },
    })).toBe(true);
    expect(datasetColumnIdentity(valid)).toBeDefined();
    expect(datasetColumnIdentity(mismatched)).toBeUndefined();
    expect(datasetColumnIdentity({ ...valid, id: 'value' })).toBeUndefined();
    expect(datasetColumnIdentity({ ...valid, id: JSON.stringify(valid.path!.tokens, null, 2) })).toBeUndefined();
    const result = analyzeDatasetColumns([projected], [mismatched]);
    expect(result.columns).toEqual([]);
    expect(result.coverage).toMatchObject({ requestedColumns: 1, sampledColumns: 0, skippedColumns: 1, partial: true });
    const mixed = analyzeDatasetColumns([row([
      cell(42, 'integer', mismatched.id), cell(7, 'integer', valid.id),
    ])], [mismatched, valid]);
    expect(mixed.columns).toHaveLength(1);
    expect(mixed.columns[0]!.identity.columnId).toBe(valid.id);
    expect(mixed.columns[0]!.numeric).toMatchObject({ count: 1, min: 7, max: 7 });
  });

  it('skips mismatched columns before inspecting any cells', () => {
    const valid = recordColumnForPath(keyPath('value'))!;
    const mismatched = { ...valid, path: keyPath('other') };
    const projected = row([]);
    Object.defineProperty(projected, 'cells', { get: () => { throw new Error('Rejected identity must not inspect rows'); } });
    expect(analyzeDatasetColumns([projected], [mismatched]).columns).toEqual([]);
  });

  it('uses exact token paths and IDs for identity, independently of width or label', () => {
    const original = column();
    const identity = datasetColumnIdentity(original)!;
    expect(sameDatasetColumnIdentity(identity, datasetColumnIdentity({ ...original, label: 'Renamed', width: 500 }))).toBe(true);
    expect(sameDatasetColumnIdentity(identity, datasetColumnIdentity({ ...original,
      path: keyPath('value') }))).toBe(true);
    for (const changed of [column('other'), { ...original, id: 'other' }, { ...original, path: keyPath('other') },
      { ...original, path: { tokens: [{ kind: 'index' as const, value: 'value' }] } },
      { ...original, source: 'profile' as const }]) {
      expect(sameDatasetColumnIdentity(identity, datasetColumnIdentity(changed))).toBe(false);
    }
    expect(sameDatasetColumnIdentity(undefined, undefined)).toBe(false);
    original.path!.tokens[0]!.value = 'mutated';
    expect(identity.path).toEqual(keyPath('value'));
    expect(sameDatasetColumnIdentity(identity, datasetColumnIdentity(original))).toBe(false);
  });

  it('preserves the constructor identity when snapshotting reordered path-token properties', () => {
    const reordered = recordColumnForPath({ tokens: [{ value: 'value', kind: 'key' }] })!;
    expect(datasetColumnIdentity({ ...column(), path: reordered.path! })).toBeUndefined();
    const identity = datasetColumnIdentity(reordered)!;
    expect(recordColumnForPath(identity.path)!.id).toBe(identity.columnId);
    expect(identity.columnId).toBe(reordered.id);
  });

  it('distinguishes valid nested, literal dotted, index and string-key paths', () => {
    const paths = [keyPath('a', 'b'), keyPath('a.b'),
      { tokens: [{ kind: 'index' as const, value: 0 }] }, keyPath('0')];
    const identities = paths.map((path) => datasetColumnIdentity(recordColumnForPath(path)!)!);
    expect(new Set(identities.map((identity) => identity.key)).size).toBe(paths.length);
  });

  it('rejects paths outside the selectable record-column constructor contract', () => {
    const paths = [keyPath(), keyPath(''), keyPath('a'.repeat(250)),
      { tokens: [{ kind: 'key' as const, value: 0 }] },
      { tokens: [{ kind: 'index' as const, value: -1 }] }];
    for (const path of paths) {
      expect(recordColumnForPath(path)).toBeUndefined();
      expect(datasetColumnIdentity({ ...column(), id: JSON.stringify(path.tokens), path })).toBeUndefined();
    }
  });

  it('returns explicit empty coverage and does not borrow data from a prior call', () => {
    analyze([10, 'old category']);
    const empty = analyzeDatasetColumns([], []);
    expect(empty).toEqual({ scope: 'visible-page', coverage: { requestedRecords: 0, sampledRecords: 0,
      requestedColumns: 0, sampledColumns: 0, skippedColumns: 0, partial: false },
    truncation: { rows: false, columns: false, values: false, categories: false, labels: false }, truncated: false, columns: [] });
    const withColumn = analyzeDatasetColumns([], [column()]);
    expect(withColumn.columns[0]!.numeric).toBeUndefined();
    expect(withColumn.columns[0]!.categories).toEqual({ candidates: [], observedValues: 0, omittedValues: 0, exact: true, truncated: false });
    expect(Object.values(withColumn.columns[0]!.counts).every((count) => count === 0)).toBe(true);
    expect(analyzeDatasetColumns([], [], true).coverage.partial).toBe(true);
    expect(analyzeDatasetColumns([row([cell(1)])], [column()], true).coverage.partial).toBe(true);
  });

  it('preserves frozen input rows, cells, columns, and field paths', () => {
    const inputColumn = column();
    Object.freeze(inputColumn.path!.tokens[0]);
    Object.freeze(inputColumn.path!.tokens);
    Object.freeze(inputColumn.path);
    Object.freeze(inputColumn);
    const inputCell = Object.freeze(cell(8, 'integer'));
    const cells = [inputCell];
    Object.freeze(cells);
    const inputRow = Object.freeze(row(cells));
    expect(analyzeDatasetColumns(Object.freeze([inputRow]), Object.freeze([inputColumn])).columns[0]!.numeric?.mean).toBe(8);
  });
});
