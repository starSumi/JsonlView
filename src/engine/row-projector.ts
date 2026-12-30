import type { AgentRowProjection, CellProjection, ColumnSpec, RowProjection, RowProjectionPlan } from '@shared/types';
import { projectConversation } from '@profiles/conversation-projection';
import { summarizeDatasetRecord } from '@profiles/dataset-analysis';
import { isBfclV3Candidate, summarizeBfclV3Record } from '@profiles/datasets/bfcl-v3';
import { summarizeOpenTelemetryRecord } from '@shared/otel-insights';
import { jsonKindOf, resolveFieldPath } from './predicate';
import type { HydratedRecord } from './record-hydrator';
import { truncateCharacters } from './record-preview';
import type { ProgressiveSchemaTracker } from './schema';

export function defaultColumns(
  profileColumns: readonly ColumnSpec[] | undefined,
  limit: number,
  schema: Pick<ProgressiveSchemaTracker, 'suggestedPaths'>,
): ColumnSpec[] {
  const columns = profileColumns?.slice(0, limit) ?? [];
  if (columns.length > 0) return columns;
  const remaining = Math.max(0, limit - columns.length);
  for (const path of schema.suggestedPaths(remaining)) {
    const label = path.tokens.length === 0
      ? 'Value'
      : String(path.tokens[path.tokens.length - 1]?.value ?? 'Value');
    columns.push({ id: JSON.stringify(path.tokens), label, path, source: 'record' });
  }
  return columns;
}

export function projectRow(
  hydrated: HydratedRecord,
  columns: ColumnSpec[],
  previewCharacters: number,
  profile: AgentRowProjection | undefined,
  selectedProfileId: string | undefined,
  projection: RowProjectionPlan,
): RowProjection {
  const genericSummary = summaryForRecord(hydrated, previewCharacters);
  const cells = columns.flatMap((column): CellProjection[] => {
    if (column.source === 'system' && column.id === '$ordinal') {
      const ordinal = hydrated.internal.ordinal;
      return [ordinal <= BigInt(Number.MAX_SAFE_INTEGER)
        ? { columnId: column.id, kind: 'integer', value: Number(ordinal) }
        : { columnId: column.id, kind: 'integer', preview: ordinal.toString() }];
    }
    if (column.source === 'profile') {
      if (profile === undefined) {
        if (column.id === 'summary' || column.id === 'message') {
          return [cellForValue(column.id, genericSummary, previewCharacters)];
        }
        return [{ columnId: column.id }];
      }
      const value = Object.hasOwn(profile, column.id)
        ? (profile as AgentRowProjection & Record<string, unknown>)[column.id]
        : profile.derivedFields?.[column.id];
      if (value === undefined) return [{ columnId: column.id }];
      return [cellForValue(
        column.id,
        value,
        previewCharacters,
      )];
    }
    if (column.source !== 'record' || column.path === undefined || hydrated.value === undefined) return [];
    const resolved = resolveFieldPath(hydrated.value, column.path);
    if (!resolved.exists) return [{ columnId: column.id }];
    return [cellForValue(column.id, resolved.value, previewCharacters)];
  });

  const bfclV3 = projection.dataset && hydrated.value !== undefined && isBfclV3Candidate(hydrated.value)
    ? summarizeBfclV3Record(hydrated.value)
    : undefined;
  const opentelemetry = selectedProfileId === 'opentelemetry' && hydrated.value !== undefined
    ? summarizeOpenTelemetryRecord(hydrated.value)
    : undefined;
  const datasetInsights = bfclV3 !== undefined
    ? { bfclV3 }
    : (opentelemetry?.recognized === true ? { opentelemetry } : undefined);
  return {
    ref: hydrated.ref,
    ...(hydrated.value === undefined ? {} : { kind: jsonKindOf(hydrated.value) }),
    cells,
    genericSummary,
    ...(projection.conversation ? { conversation: projectConversation(hydrated.value, profile) } : {}),
    ...(projection.dataset
      ? { dataset: summarizeDatasetRecord(hydrated.value, hydrated.ref.parseState) } : {}),
    ...(datasetInsights === undefined ? {} : { datasetInsights }),
    ...(profile === undefined ? {} : { profile }),
    ...(hydrated.problems.length === 0 ? {} : { problems: hydrated.problems }),
  };
}

function cellForValue(columnId: string, value: unknown, maximum: number): CellProjection {
  const kind = jsonKindOf(value);
  if (typeof value === 'string') {
    return value.length <= maximum
      ? { columnId, kind, value }
      : { columnId, kind, preview: truncateCharacters(value, maximum), truncated: true };
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return { columnId, kind, value };
  }
  let rendered: string;
  try {
    rendered = JSON.stringify(value);
  } catch {
    rendered = String(value);
  }
  return {
    columnId,
    kind,
    preview: truncateCharacters(rendered, maximum),
    ...(rendered.length <= maximum ? {} : { truncated: true }),
  };
}

function summaryForRecord(hydrated: HydratedRecord, maximum: number): string {
  switch (hydrated.state) {
    case 'blank': return '[blank record]';
    case 'encoding_error': return `[invalid UTF-8] ${truncateCharacters(hydrated.rawPreview, maximum)}`;
    case 'invalid_json': return `[invalid JSON] ${truncateCharacters(hydrated.rawPreview, maximum)}`;
    case 'oversized': return `[oversized ${hydrated.internal.contentByteLength.toString()} bytes] ${truncateCharacters(hydrated.rawPreview, maximum)}`;
    case 'valid': {
      try {
        return truncateCharacters(JSON.stringify(hydrated.value), maximum);
      } catch {
        return truncateCharacters(String(hydrated.value), maximum);
      }
    }
    case 'unknown': return '[unparsed record]';
  }
}
