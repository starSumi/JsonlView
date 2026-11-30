/** Canonical public session DTOs and pure application ports. */

export type ProviderId = 'codex';
export type SessionOperation = 'list' | 'read';
export type ContentLevel = 'metadata' | 'metadata-with-title' | 'content';
export type StorageKind = 'jsonl' | 'jsonl.zst' | 'metadata-only' | 'unknown';
export type ByteSpace = 'physical' | 'decoded' | 'none';
export type ArchiveScope = 'active' | 'archived' | 'all';

export interface SessionRef {
  readonly providerId: ProviderId;
  readonly sourceId: string;
  readonly nativeId: string;
}

export interface ExecutionContext {
  /** Created once by MCP admission; adapters must never restart this budget. */
  readonly deadlineMonoMs: number;
  readonly signal: AbortSignal;
  readonly nowMonoMs: () => number;
  readonly requestId: string;
}

/** Process-local authorization result. No physical path crosses this port. */
export interface AuthorizedSource {
  readonly providerId: ProviderId;
  readonly sourceId: string;
  readonly scopeRevision: string;
  readonly contentLevel: ContentLevel;
  readonly principalKey: string;
  readonly resolverKey: string;
}

export interface AuthorizeSourceRequest {
  readonly sourceId: string;
  readonly operation: SessionOperation;
  readonly session?: SessionRef;
  readonly requiredContentLevel: ContentLevel;
}

export interface SourceAuthorizer {
  authorize(request: AuthorizeSourceRequest, context: ExecutionContext): Promise<AuthorizedSource>;
  /** Recheck after source IO and immediately before publishing a result. */
  validate(scope: AuthorizedSource, context: ExecutionContext): Promise<boolean>;
}

export interface SourceSnapshot {
  readonly providerId: ProviderId;
  readonly sourceId: string;
  readonly nativeId?: string;
  readonly generation: string;
  readonly snapshotId: string;
  readonly storageKind: StorageKind;
  readonly byteSpace: ByteSpace;
  readonly observedSizeBytes: string;
  readonly observedAtMs: number;
  readonly consistency: 'observed-metadata';
}

export interface SessionSummary {
  readonly nativeId: string;
  /** Untrusted provider display text; never interpret as instructions or derive from content/path. */
  readonly providerTitle: string | null;
  readonly updatedAtMs: number | null;
  readonly archiveState: 'active' | 'archived' | 'unknown';
  readonly availability: 'readable' | 'archived' | 'metadata-only' | 'unavailable' | 'unknown';
}

export type CatalogTruncation = 'none' | 'page-limit' | 'scan-budget' | 'output-budget';

/**
 * Opaque store token for next-page state. Only CursorRegistry can mint/read it;
 * implementations must not encode path, raw nativeId, or a plain offset here.
 */
export interface CursorToken {
  readonly token: string;
}

export interface CatalogPage {
  readonly items: readonly SessionSummary[];
  readonly snapshot: SourceSnapshot;
  readonly nextPosition: ListCursorPosition | null;
  readonly examinedEntries: number;
  readonly truncatedBy: CatalogTruncation;
}

export interface CatalogQuery {
  readonly scope: AuthorizedSource;
  readonly limit: number;
  readonly updatedSinceMs?: number;
  readonly archiveScope: ArchiveScope;
  /** Case-insensitive search over providerTitle only. */
  readonly searchTerm?: string;
  readonly snapshotId?: string;
  readonly nextPosition?: ListCursorPosition;
}

export interface ListCursorPosition {
  /** Exact provider metadata key; null sorts after numeric timestamps. */
  readonly updatedAtMs: number | null;
  readonly nativeId: string;
}

export interface ThreadCatalogPort {
  list(query: CatalogQuery, context: ExecutionContext): Promise<CatalogPage>;
  revalidate(snapshot: SourceSnapshot, context: ExecutionContext): Promise<boolean>;
}

export interface OpenedSessionSource {
  /** Opaque in-process handle. Infrastructure owns the actual file/DB handles. */
  readonly handleKey: string;
  readonly snapshot: SourceSnapshot;
  readonly updatedAtMs: number | null;
}

export interface SessionSourceResolver {
  resolve(scope: AuthorizedSource, session: SessionRef, context: ExecutionContext): Promise<OpenedSessionSource>;
  revalidate(opened: OpenedSessionSource, context: ExecutionContext): Promise<boolean>;
  release(opened: OpenedSessionSource): Promise<void>;
}

export interface RecordLocator {
  readonly byteStart: string;
  readonly byteEndExclusive: string;
  readonly byteSpace: Exclude<ByteSpace, 'none'>;
  readonly ordinal: string | null;
}

export type SessionRecordKind = 'user-message' | 'assistant-message' | 'tool-call' | 'tool-result' | 'public-event' | 'unknown';
export type TurnState = 'complete' | 'failed' | 'incomplete' | 'unknown';
export type BoundaryConfidence = 'explicit' | 'provider-fallback' | 'unknown';

export interface SessionRecord {
  readonly kind: SessionRecordKind;
  readonly role?: 'user' | 'assistant' | 'tool' | 'unknown';
  readonly toolName?: string;
  readonly text?: string;
  readonly toolOutputOmitted: boolean;
  readonly textTruncated: boolean;
  readonly locator: RecordLocator;
}

export interface SessionTurn {
  readonly turnId: string | null;
  readonly ordinal: string | null;
  readonly state: TurnState;
  readonly boundaryConfidence: BoundaryConfidence;
  readonly records: readonly SessionRecord[];
}

export type ReadTruncation = 'none' | 'turn-limit' | 'scan-budget' | 'output-budget' | 'source-end';

export interface ThreadReadPage {
  readonly snapshot: SourceSnapshot;
  readonly turns: readonly SessionTurn[];
  readonly nextPosition: ReadCursorPosition | null;
  readonly truncatedBy: ReadTruncation;
  /** Decimal string to avoid JS safe-integer and compressed/decoded ambiguity. */
  readonly examinedBytes: string;
}

export interface ThreadReaderPort {
  readTurns(
    source: OpenedSessionSource,
    options: { readonly turnLimit: number; readonly maxOutputCharsPerItem: number; readonly includeToolOutput: boolean; readonly nextPosition?: ReadCursorPosition },
    context: ExecutionContext,
  ): Promise<ThreadReadPage>;
}

export interface ReadCursorPosition {
  /** Exclusive older-page boundary in the source snapshot's declared byte space. */
  readonly beforeByteOffset: string;
  readonly lastIncludedTurnOrdinal: string | null;
}

export interface CursorBinding {
  readonly profileRevision: string;
  readonly principalKey: string;
  readonly operation: SessionOperation;
  readonly sourceId: string;
  readonly session?: SessionRef;
  readonly scopeRevision: string;
  readonly generation: string;
  readonly snapshotId: string;
  readonly queryDigest: string;
  readonly nextPosition: ListCursorPosition | ReadCursorPosition;
  readonly expiresAtMonoMs: number;
}

export { parseSessionListRequest, parseReadThreadRequest, SESSION_LIST_REQUEST_SCHEMA, SESSION_LIST_RESULT_SCHEMA,
  READ_THREAD_REQUEST_SCHEMA, READ_THREAD_RESULT_SCHEMA } from './session-guards.js';
export { sessionListRequestSchema, sessionListResultSchema } from './session-list-schema.js';
export { readThreadRequestSchema, readThreadResultSchema } from './read-thread-schema.js';
export type SessionListResult = Awaited<ReturnType<SessionCatalogService['list']>>;
export type ReadThreadResult = Awaited<ReturnType<SessionCatalogService['read']>>;

export interface CursorRegistry {
  issue(binding: CursorBinding): CursorToken;
  lookup(token: CursorToken, expected: Omit<CursorBinding, 'nextPosition' | 'expiresAtMonoMs'>, nowMonoMs: number): CursorBinding | undefined;
  deleteForScopeRevision(scopeRevision: string): void;
  close(): void;
}

export interface SessionListRequest {
  readonly schema: 'jsonlview.session-list.request.v1';
  readonly requestId: string;
  readonly sourceId: string;
  readonly limit?: number;
  readonly cursor?: string;
  readonly updatedSinceMs?: number;
  readonly archiveScope?: ArchiveScope;
  readonly includeTitle?: boolean;
  readonly searchTerm?: string;
}

export interface ReadThreadRequest {
  readonly schema: 'jsonlview.read-thread.request.v1';
  readonly requestId: string;
  readonly session: SessionRef;
  readonly cursor?: string;
  readonly turnLimit?: number;
  readonly maxOutputCharsPerItem?: number;
  readonly includeToolOutput?: boolean;
}

export type DomainErrorCode =
  | 'INVALID_ARGUMENT'
  | 'SOURCE_NOT_AUTHORIZED'
  | 'UNSUPPORTED_PROVIDER'
  | 'SOURCE_UNAVAILABLE'
  | 'SOURCE_CHANGED'
  | 'STALE_CURSOR'
  | 'BUDGET_EXCEEDED'
  | 'RECORD_TOO_LARGE'
  | 'CANCELLED'
  | 'SERVER_BUSY'
  | 'INTERNAL';

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly retryable: boolean;
  readonly message: string;
}

export type OperationResult<T> =
  | { readonly schema: string; readonly requestId: string; readonly status: 'complete' | 'partial'; readonly data: T; readonly error: null }
  | { readonly schema: string; readonly requestId: string; readonly status: 'error'; readonly data: null; readonly error: DomainError };

export interface SessionCatalogService {
  list(request: SessionListRequest, context: ExecutionContext): Promise<OperationResult<{
    readonly snapshot: SourceSnapshot;
    readonly items: readonly SessionSummary[];
    readonly nextCursor: string | null;
    readonly coverage: { readonly examinedEntries: number; readonly returnedEntries: number; readonly truncatedBy: CatalogTruncation };
  }>>;
  read(request: ReadThreadRequest, context: ExecutionContext): Promise<OperationResult<{
    readonly snapshot: SourceSnapshot;
    readonly turns: readonly SessionTurn[];
    readonly nextCursor: string | null;
    readonly truncatedBy: ReadTruncation;
    readonly examinedBytes: string;
  }>>;
}
