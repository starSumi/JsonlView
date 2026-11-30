import type { QueryMode } from '@webview/state';
import type { QueryHistoryEntry } from './query-history';
import type { AcceptedSnapshotIdentity } from '@webview/snapshot-identity';
import { queryTemplateDraftFromQuery, validateQueryTemplate } from './query-template';

export interface QueryDraftOwner extends AcceptedSnapshotIdentity {
  readonly startupId: string;
}

/** Absent owners stay absent for exact optional reader and studio contracts. */
export function queryDraftOwnerProps(draftOwner: QueryDraftOwner | undefined): { readonly draftOwner?: QueryDraftOwner } {
  return draftOwner === undefined ? {} : { draftOwner };
}

export interface BoundQueryHistoryDraft {
  readonly entry: QueryHistoryEntry;
  readonly owner: QueryDraftOwner;
}

export interface QueryDraftValidation {
  readonly ok: boolean;
  readonly error?: string;
}

export function sameQueryDraftOwner(left: QueryDraftOwner | undefined, right: QueryDraftOwner | undefined): boolean {
  return left !== undefined && right !== undefined
    && left.startupId === right.startupId
    && left.documentId === right.documentId
    && left.generation === right.generation
    && left.epoch === right.epoch;
}

export function bindQueryHistoryDraft(entry: QueryHistoryEntry, owner: QueryDraftOwner): BoundQueryHistoryDraft {
  return { entry, owner: { ...owner } };
}

export function resolveQueryHistoryDraft(
  draft: BoundQueryHistoryDraft | undefined,
  currentOwner: QueryDraftOwner | undefined,
  readable: boolean,
): QueryHistoryEntry | undefined {
  return readable && sameQueryDraftOwner(draft?.owner, currentOwner) ? draft?.entry : undefined;
}

export function validateQueryDraft(query: string, mode: QueryMode): QueryDraftValidation {
  if (mode === 'text') return query.length <= 16_384 ? { ok: true }
    : { ok: false, error: 'Text search must be 16384 characters or fewer.' };
  const draft = queryTemplateDraftFromQuery(query);
  if (draft === undefined) return { ok: false, error: 'Choose one of the fixed Query DSL templates.' };
  const validation = validateQueryTemplate(draft);
  return validation.ok ? { ok: true } : { ok: false, error: validation.error ?? 'The query template is invalid.' };
}
