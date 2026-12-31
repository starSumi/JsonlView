import { EXECUTION_IDENTITY, isRuntimeExecutionIdentity, UNKNOWN_RUNTIME_IDENTITY } from '@shared/execution-identity';
import type { LegacyDocumentBootstrap } from './types';
import { readWaterfallPreferenceBootstrap } from '@shared/contracts/waterfall-preference';
import { RECORD_PAGE_LIMITS } from '@shared/record-page-limits';

export function readLegacyDocumentBootstrap(
  dataset: Readonly<Record<string, string | undefined>>,
): Readonly<LegacyDocumentBootstrap> {
  const configuredPageSize = Number(dataset.pageSize ?? '100');
  const parsedEpoch = dataset.epoch === undefined ? undefined : Number(dataset.epoch);
  return Object.freeze({
    session: Object.freeze({
      documentId: dataset.documentId ?? dataset.uri ?? 'jsonl-view-bootstrap',
      generation: dataset.generation ?? 'bootstrap',
      ...(parsedEpoch !== undefined && Number.isSafeInteger(parsedEpoch) && parsedEpoch >= 0 ? { epoch: parsedEpoch } : {}),
    }),
    pageSize: Number.isSafeInteger(configuredPageSize)
      ? Math.min(RECORD_PAGE_LIMITS.maxRowsPerPage, Math.max(20, configuredPageSize)) : 100,
    rowOrder: dataset.rowOrder === 'desc' ? 'desc' : 'asc',
    startupId: dataset.startupId ?? '',
    waterfallPreference: readWaterfallPreferenceBootstrap(dataset.waterfallPreference),
    runtimeIdentity: readRuntimeIdentity(dataset.runtimeIdentity),
    executionIdentity: EXECUTION_IDENTITY,
  });
}

function readRuntimeIdentity(serialized: string | undefined): LegacyDocumentBootstrap['runtimeIdentity'] {
  if (serialized === undefined || serialized.length > 1024) return UNKNOWN_RUNTIME_IDENTITY;
  try {
    const value: unknown = JSON.parse(serialized);
    return isRuntimeExecutionIdentity(value) ? Object.freeze({ ...value }) : UNKNOWN_RUNTIME_IDENTITY;
  } catch {
    return UNKNOWN_RUNTIME_IDENTITY;
  }
}
