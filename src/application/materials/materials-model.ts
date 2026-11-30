import type { MaterialCopyReceipt, MaterialErrorCode, MaterialView } from '@shared/contracts/materials';

/** Host-private capabilities: never serialize these into MaterialView. */
declare const capability: unique symbol;
export type MaterialLocator = string & { readonly [capability]: 'locator' };
export type MaterialAccessScope = string & { readonly [capability]: 'access-scope' };
export type MaterialBlobId = string & { readonly [capability]: 'owned-blob' };
export type MaterialPayloadDigest = string & { readonly [capability]: 'semantic-sha256' };

export interface MaterialSelection {
  readonly materialId: string;
  readonly expectedRevision: string;
}

/** Decimal fields preserve native precision; zero/unusable identity is unknown. */
export interface MaterialFileObservation {
  readonly device: string;
  readonly inode: string;
  readonly sizeBytes: string;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
  readonly boundedFingerprint: string | null;
}

export type MaterialObservation =
  | { readonly state: 'unobserved' }
  | { readonly state: 'unknown' }
  | { readonly state: 'observed'; readonly heldHandle: MaterialFileObservation; readonly currentPath: MaterialFileObservation };

export interface MaterialOwnedBlobProof {
  readonly blobId: MaterialBlobId;
  readonly sha256: string;
  readonly sizeBytes: string;
}

export type MaterialPrivateRecord =
  | ({ readonly locator: MaterialLocator; readonly accessScope: MaterialAccessScope } & (
      | { readonly view: MaterialView & { readonly storage: 'source-reference'; readonly sizeBytes: null };
          readonly observation: { readonly state: 'unobserved' } }
      | { readonly view: MaterialView & { readonly storage: 'source-reference'; readonly sizeBytes: string };
          readonly observation: MaterialObservation }
    ))
  | { readonly view: MaterialView & { readonly storage: 'managed-copy'; readonly sizeBytes: string };
      readonly ownedBlob: MaterialOwnedBlobProof };

export interface AuthorizedMaterial {
  readonly selected: MaterialSelection;
  readonly record: MaterialPrivateRecord;
  readonly currentScope: MaterialAccessScope;
  readonly observation: MaterialObservation;
}

export interface MaterialIntent {
  readonly operationId: string;
  readonly selected: MaterialSelection;
  readonly payloadDigest: MaterialPayloadDigest;
  readonly reservedBudget: { readonly bytes: string; readonly metadataEntries: number };
}

/** Adapters must persist acceptance before effects; A supplies no implementation. */
export interface AcceptedMaterialIntent {
  readonly intent: MaterialIntent;
  readonly acceptanceReceiptId: string;
}

export type MaterialCommitEvidence =
  | { readonly storage: 'managed-copy'; readonly proof: MaterialOwnedBlobProof }
  | { readonly storage: 'source-reference'; readonly authorized: AuthorizedMaterial };

export interface MaterialExactCopyEvidence {
  readonly selected: MaterialSelection;
  readonly operationId: string;
  readonly sha256: string;
  readonly sizeBytes: string;
  readonly receipt: MaterialCopyReceipt & { readonly verification: 'verified' };
  readonly target: MaterialLocator;
}

/** Distinct verified facts; adapters check operation/selection against accepted intent. */
export type MaterialVerifiedOperationEvidence =
  | { readonly kind: 'intake-owned-blob'; readonly selected: MaterialSelection;
      readonly operationId: string; readonly proof: MaterialOwnedBlobProof }
  | { readonly kind: 'external-copy'; readonly selected: MaterialSelection;
      readonly operationId: string; readonly evidence: MaterialExactCopyEvidence };

export type MaterialResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: MaterialErrorCode };

export type MaterialOperationLookup =
  | { readonly state: 'absent' }
  | { readonly state: 'accepted' | 'prepared'; readonly accepted: AcceptedMaterialIntent }
  | { readonly state: 'verified'; readonly accepted: AcceptedMaterialIntent; readonly evidence: MaterialVerifiedOperationEvidence }
  | { readonly state: 'committed'; readonly material: MaterialView; readonly receiptId: string }
  | { readonly state: 'cancelled' }
  | { readonly state: 'failed'; readonly code: MaterialErrorCode }
  | { readonly state: 'recovery-required' };
