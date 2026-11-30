/** Proposed V3 value DTOs only: no current message channel accepts these. */
export type MaterialErrorCode =
  | 'invalid-input' | 'unauthorized' | 'unavailable' | 'source-changed'
  | 'stale-revision' | 'capacity' | 'busy' | 'cancelled' | 'io-failed'
  | 'recovery-required' | 'unsupported';

export type MaterialAvailability = 'available' | 'unavailable' | 'changed' | 'unknown';
export type MaterialHistoryState =
  | { readonly state: 'pending' | 'unknown'; readonly operationId: string }
  | { readonly state: 'failed'; readonly operationId: string; readonly code: MaterialErrorCode }
  | { readonly state: 'durable'; readonly receiptId: string };

export type MaterialSaveAttempt =
  | { readonly state: 'idle' }
  | { readonly state: 'choosing' | 'saving' | 'unknown' | 'cancelled'; readonly operationId: string }
  | { readonly state: 'failed'; readonly operationId: string; readonly code: MaterialErrorCode }
  | { readonly state: 'verified'; readonly operationId: string; readonly receiptId: string };

interface CopyReceiptIdentity {
  readonly receiptId: string;
  readonly operationId: string;
  /** Positive canonical uint64 decimal, never a JS number. */
  readonly materialRevision: string;
  readonly displayName?: string;
}

/** Verification is a historical fact; target availability may later change. */
export type MaterialCopyReceipt = CopyReceiptIdentity & (
  | { readonly kind: 'native-path-verified'; readonly verification: 'verified'; readonly targetAvailability: MaterialAvailability }
  | { readonly kind: 'browser-handle-closed'; readonly verification: 'verified' | 'unverified'; readonly targetAvailability: MaterialAvailability }
  | { readonly kind: 'download-initiated'; readonly verification: 'unverified'; readonly targetAvailability: 'unknown' }
);

export interface MaterialView {
  readonly schema: 'jsonlview.material';
  readonly version: 1;
  readonly materialId: string;
  readonly revision: string;
  readonly sizeBytes: string | null;
  readonly displayName: string;
  readonly storage: 'source-reference' | 'managed-copy';
  readonly origin: 'studio-drop' | 'studio-paste' | 'studio-pick';
  readonly availability: MaterialAvailability;
  readonly history: MaterialHistoryState;
  readonly saveAttempt: MaterialSaveAttempt;
  readonly verifiedCopyCount: number;
  readonly savedCopy: boolean;
  readonly copyReceipts: readonly MaterialCopyReceipt[];
}

/** Callers supply a desired default limit before parsing; guards never fill it. */
export interface MaterialListRequest {
  readonly limit: number;
  readonly cursor?: string;
}

/** Webview-supplied selection: identity only, never a Host capability. */
export interface MaterialSelectionMessage {
  readonly materialId: string;
  readonly expectedRevision: string;
}

export interface MaterialPage {
  readonly items: readonly MaterialView[];
  /** Canonical uint64 decimal; zero is valid for an empty history. */
  readonly historyRevision: string;
  readonly nextCursor?: string;
}

export type MaterialParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: 'invalid-input' };
