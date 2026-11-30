import { describe, expect, it } from 'vitest';
import { keyPath, type DocumentSummary, type RowPage } from '../../src/shared/types';
import { createInitialState, type WorkspaceState } from '../../src/webview/state';
import { recordColumnForPath } from '../../src/webview/format';
import { predicateForFilter } from '../../src/webview/query';
import { evaluatePredicate } from '../../src/engine/predicate';
import { datasetColumnSetKey, datasetTableColumns, datasetTableDistributions, datasetTablePageIdentity,
  exactDatasetCategoryFilter } from '../../src/webview/features/record-query/dataset-table';

const column = recordColumnForPath(keyPath('value'))!;
function state(): WorkspaceState {
  const summary: DocumentSummary = {
    snapshot: { documentId: 'doc', generation: 'g', epoch: 1, uri: 'file:///synthetic.jsonl', scheme: 'file',
      sizeBytes: '1000', mtimeMs: 1, prefixFingerprint: 'synthetic', observedAt: '2026-11-22T00:00:00Z' },
    profileId: 'dataset', profileVersion: '1', profileEpoch: 2, profileSuggestions: [], indexedBytes: '1000',
    indexedRecords: '5', indexingComplete: true, validRecords: '5', problemRecords: '0',
  };
  const rows = ['Ready', 'ready', '1', 1, true].map((value, index) => ({
    ref: { generation: 'g', ordinal: String(index), byteStart: String(index * 10), byteEndExclusive: String(index * 10 + 9),
      contentByteLength: '9', delimiterByteLength: 1 as const, parseState: 'valid' as const },
    cells: [{ columnId: column.id, kind: typeof value as 'string' | 'number' | 'boolean', value }], genericSummary: 'synthetic',
  }));
  const page: RowPage = { rows, columns: [column], anchorOrdinal: '4', hasBefore: false, hasAfter: false,
    indexedRecords: '5', totalRecords: '5', projection: { conversation: true, dataset: true } };
  return { ...createInitialState(), phase: 'ready', summary, rows, page, columns: [column], pageProjectionProfileId: 'dataset',
    acceptedRowsRevision: 1, acceptedRowsIdentity: { documentId: 'doc', generation: 'g', epoch: 1,
      profileId: 'dataset', profileVersion: '1', profileEpoch: 2 } };
}

describe('Dataset Table accepted-page and filter adapter', () => {
  it('binds page ownership to source, profile, accepted rows and stable columns without display labels', () => {
    const first = state(); const key = datasetColumnSetKey([column]);
    const identity = datasetTablePageIdentity(first, 'reader', key);
    expect(identity).toBeDefined();
    expect(datasetColumnSetKey([{ ...column, label: 'Renamed', width: 200 }])).toBe(key);
    for (const changed of [
      { ...first, acceptedRowsRevision: 2 },
      { ...first, summary: { ...first.summary!, profileVersion: '2' } },
      { ...first, summary: { ...first.summary!, profileEpoch: 3 } },
      { ...first, summary: { ...first.summary!, snapshot: { ...first.summary!.snapshot, epoch: 2 } } },
      { ...first, summary: { ...first.summary!, snapshot: { ...first.summary!.snapshot, documentId: 'other' } } },
    ]) expect(datasetTablePageIdentity(changed, 'reader', key)).not.toBe(identity);
    expect(datasetTablePageIdentity(first, 'other-reader', key)).not.toBe(identity);
    expect(datasetTablePageIdentity(first, 'reader', datasetColumnSetKey([recordColumnForPath(keyPath('other'))!]))).not.toBe(identity);
  });

  it('rejects retained, invalidated, wrong-profile and uncovered rows rather than acquiring a new owner', () => {
    const first = state(); const key = datasetColumnSetKey([column]);
    const unavailable: WorkspaceState[] = [
      { ...first, summary: { ...first.summary!, profileId: 'generic' } },
      { ...first, acceptedRowsIdentity: undefined },
      { ...first, invalidationReason: 'append' },
      { ...first, phase: 'error' },
      { ...first, pageProjectionProfileId: 'codex-rollout' },
      { ...first, page: { ...first.page!, projection: { conversation: false, dataset: true } } },
      { ...first, rows: [{ ...first.rows[0]!, ref: { ...first.rows[0]!.ref, generation: 'old' } }] },
    ];
    for (const changed of unavailable) expect(datasetTablePageIdentity(changed, 'reader', key)).toBeUndefined();
    const { projection: _projection, ...legacyPage } = first.page!;
    expect(datasetTablePageIdentity({ ...first, page: legacyPage }, 'reader', key)).toBeDefined();
  });

  it.each(['loading', 'degraded'] as const)('admits the accepted page in %s while preserving request and recovery fences', phase => {
    const first = { ...state(), phase }; const key = datasetColumnSetKey([column]);
    expect(datasetTablePageIdentity(first, 'reader', key)).toBe(datasetTablePageIdentity({ ...first, phase: 'ready' }, 'reader', key));
    for (const kind of ['rows', 'profile', 'rebuild'] as const) {
      expect(datasetTablePageIdentity({ ...first, pending: { [kind]: { kind, id: 'pending' } } }, 'reader', key)).toBeUndefined();
    }
    expect(datasetTablePageIdentity({ ...first, invalidationReason: 'append' }, 'reader', key)).toBeUndefined();
    expect(datasetTablePageIdentity({ ...first, acceptedRowsIdentity: undefined }, 'reader', key)).toBeUndefined();
    expect(datasetTablePageIdentity({ ...first, page: { ...first.page!, projection: { conversation: false, dataset: true } } }, 'reader', key)).toBeUndefined();
  });

  it.each(['Ready', 'ready', '1', 1, true])('preserves the exact JSON primitive %j through the existing filter predicate', value => {
    const first = state(); const analysis = datasetTableColumns(first, [column]);
    const filter = exactDatasetCategoryFilter(analysis, [column], column.path!, value);
    expect(filter).toMatchObject({ columnId: column.id, path: column.path, source: 'record', operator: 'eq', value });
    const predicate = predicateForFilter(filter, [column])!;
    for (const candidate of ['Ready', 'ready', '1', 1, true, null, 'TRUE']) {
      expect(evaluatePredicate(predicate, { value: candidate })).toBe(candidate === value);
    }
  });

  it('keeps estimates, missing source bindings and changed column paths inert', () => {
    const first = state(); const exact = datasetTableColumns(first, [column]);
    const wrongPath = { ...column, path: keyPath('other') };
    expect(exactDatasetCategoryFilter(exact, [wrongPath], column.path!, 'Ready')).toBeUndefined();
    expect(exactDatasetCategoryFilter(exact, [], column.path!, 'Ready')).toBeUndefined();
    expect(datasetTableDistributions(exact, [wrongPath])[0]!.categories.every(category => category.path === undefined)).toBe(true);
    const partial = datasetTableColumns({ ...first, page: { ...first.page!, scan: { examinedRecords: '5', examinedBytes: '1000', truncatedReason: 'record_limit' } } }, [column]);
    expect(exactDatasetCategoryFilter(partial, [column], column.path!, 'Ready')).toBeUndefined();
    expect(datasetTableDistributions(partial, [column])[0]!.categories.every(category => category.exact === false && category.path === undefined)).toBe(true);
  });

  it('passes numeric observations without claiming unavailable container shapes', () => {
    const first = state(); const distribution = datasetTableDistributions(datasetTableColumns(first, [column]), [column])[0]!;
    expect(distribution.numeric).toMatchObject({ count: 1, min: 1, mean: 1, max: 1 });
    expect(distribution.counts?.emptyObject).toBeUndefined();
    expect(distribution.columnId).toBe(column.id);
  });
});
