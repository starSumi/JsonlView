import type { MaterialCopyReceipt, MaterialListRequest, MaterialPage, MaterialView } from '@shared/contracts/materials';
import type {
  AcceptedMaterialIntent, AuthorizedMaterial, MaterialCommitEvidence, MaterialExactCopyEvidence,
  MaterialIntent, MaterialLocator, MaterialOperationLookup, MaterialPrivateRecord,
  MaterialResult, MaterialSelection,
} from './materials-model';

/** Declarations only. Implementations own authorization, CAS, journals and effects. */
export interface MaterialHistoryPort {
  /** Validate cursor revision/sort and requested limit here; no discovery or grant. */
  listMaterials(request: MaterialListRequest, signal: AbortSignal): Promise<MaterialResult<MaterialPage>>;
  /** Verified evidence must match accepted operation/selection (and external-copy inner evidence).
   * An unavailable result means unknown; it must never be converted to absent. */
  lookupOperation(operationId: string, signal: AbortSignal): Promise<MaterialResult<MaterialOperationLookup>>;
  /** Same ID/digest retains its result; a different digest is conflict, not retry. */
  acceptIntent(intent: MaterialIntent, signal: AbortSignal): Promise<MaterialResult<
    | { readonly state: 'accepted'; readonly accepted: AcceptedMaterialIntent }
    | { readonly state: 'prior-result'; readonly result: MaterialOperationLookup }
    | { readonly state: 'conflict' }
  >>;
  /** Commit only verified owned bytes or a currently authorized reference. No open/copy inside a DB transaction. */
  commitHistory(input: { readonly accepted: AcceptedMaterialIntent; readonly evidence: MaterialCommitEvidence }, signal: AbortSignal): Promise<MaterialResult<{
    readonly material: MaterialView; readonly receiptId: string;
  }>>;
  /** Record the selected revision's exact-byte evidence without changing its storage/source. */
  recordCopy(input: { readonly accepted: AcceptedMaterialIntent; readonly evidence: MaterialExactCopyEvidence }, signal: AbortSignal): Promise<MaterialResult<MaterialCopyReceipt>>;
  /** Tombstone/owned cleanup intent only; never delete an original or Save As output. */
  removeMaterial(input: { readonly selected: MaterialSelection; readonly operationId: string }, signal: AbortSignal): Promise<MaterialResult<
    | { readonly state: 'tombstoned'; readonly cleanupIntentId: string }
    | { readonly state: 'conflict' }
  >>;
  /** A bounded pending-operation page; never sweep unknown files or blindly replay. */
  reconcile(input: { readonly operationIds: readonly string[]; readonly limit: number }, signal: AbortSignal): Promise<MaterialResult<readonly {
    readonly operationId: string; readonly outcome: 'verified' | 'partial' | 'unknown';
  }[]>>;
}

export interface MaterialAccessPort {
  /** Resolve exactly the selected identity/revision; never substitute the active editor. */
  resolveMaterial(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<MaterialPrivateRecord>>;
  /** Recheck current authorization and held-handle/path observations before effects. */
  authorizeAndObserve(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<AuthorizedMaterial>>;
}

export interface MaterialCopyPort {
  /** Implementations return evidence only after the relevant exact-byte copy verification. */
  copyExact(input: { readonly selected: AuthorizedMaterial; readonly operationId: string; readonly target: MaterialLocator }, signal: AbortSignal): Promise<MaterialResult<
    | { readonly state: 'verified'; readonly evidence: MaterialExactCopyEvidence }
    | { readonly state: 'delivery-only'; readonly receipt: MaterialCopyReceipt & { readonly verification: 'unverified' } }
    | { readonly state: 'unknown' }
  >>;
}

export interface MaterialOpenPort {
  /** Open failure is independent of a successful history/copy commit. */
  openMaterial(selected: AuthorizedMaterial, signal: AbortSignal): Promise<MaterialResult<{ readonly state: 'opened' }>>;
}
