import { isStudioResourceNavigationBootstrap, isStudioResourceNavigationPresentation, isStudioResourceOpenPresentation,
  type StudioResourceNavigationBootstrap, type StudioResourceNavigationPresentation, type StudioResourceOpenPresentation } from './studio-resource-origin';
import { INTAKE_PROTOCOL_VERSION, SOURCE_INTAKE_MAX_URI_LENGTH, isIntakeMessage } from './intake';
import { isStudioImportTextFailure, type StudioImportTextFailure } from './studio-import-text';
export * from './studio-resource-origin';
/** Bounded metadata projection of the existing Navigator catalog. Paths and bodies stay Host-owned. */
export const STUDIO_SESSIONS_VERSION = 1 as const;
export type StudioSessionsChangeReason = 'authority' | 'catalog-refresh' | 'catalog-page' | 'catalog-hint';
export interface StudioSessionsChange { readonly reason: StudioSessionsChangeReason }
/** Unknown and legacy notifications retain the existing authority invalidation. */
export function studioSessionsChangeReason(value: unknown): StudioSessionsChangeReason {
  return record(value) && (value.reason === 'catalog-hint' || value.reason === 'catalog-page' || value.reason === 'catalog-refresh') ? value.reason : 'authority';
}
export function mergeStudioSessionsChangeReason(pending: StudioSessionsChangeReason | undefined, next: StudioSessionsChangeReason): StudioSessionsChangeReason {
  if (pending === 'authority' || next === 'authority') return 'authority';
  if (pending === 'catalog-refresh' || next === 'catalog-refresh') return 'catalog-refresh';
  return pending === 'catalog-page' || next === 'catalog-page' ? 'catalog-page' : next;
}
/** Optional future wire reasons are non-empty and bounded to 64 UTF-16 code units. */
export function isStudioSessionsChangeReasonText(value: unknown): value is string { return text(value, 64); }
export interface StudioSessionsChangedPayload { readonly version: 1; readonly reason?: string }
export function isStudioSessionsChangedPayload(value: unknown): value is StudioSessionsChangedPayload {
  return record(value) && keys(value, ['version'], ['reason']) && value.version === 1
    && (!('reason' in value) || isStudioSessionsChangeReasonText(value.reason));
}
export type StudioSessionProvider = 'codex' | 'claude' | 'pi' | 'kimi' | 'gemini' | 'opencode' | 'agentsview' | 'generic';
export const STUDIO_SESSION_PROVIDERS: readonly StudioSessionProvider[] = ['codex', 'claude', 'pi', 'kimi', 'gemini', 'opencode', 'agentsview', 'generic'];
/** Native discovery may use this label internally; it is never projected through the SPA wire contract. */
export type StudioSessionSort = 'activity' | 'created' | 'title';
export interface StudioSessionScope {
  readonly provider: StudioSessionProvider | 'all';
  readonly sourceId?: string;
  readonly sort: StudioSessionSort;
}
export const STUDIO_SESSION_TREE_CURSOR_LIMIT = 8;
export const STUDIO_SESSION_TREE_BRANCH_LIMIT = 32;
export const STUDIO_SESSION_TREE_OFFSET_LIMIT = 16_384;
/** The selector and offset describe the visible tree row at the viewport edge. */
export interface StudioSessionTreePosition {
  readonly branches: Readonly<Record<string, boolean>>;
  readonly anchor?: { readonly id: string; readonly offset: number };
}
export interface StudioSessionTreePage extends StudioSessionTreePosition {
  readonly cursors: readonly (string | null)[];
  readonly parent?: StudioSessionSelection;
}
/** UI preferences and bounded page locators. */
export interface StudioSessionOpenPresentation { readonly leftPaneWidth: number; readonly tree?: StudioSessionTreePage }
export interface StudioSessionsNavigationPresentation extends StudioSessionOpenPresentation {
  readonly section: 'sessions';
  readonly scope: StudioSessionScope;
  readonly tree?: StudioSessionTreePage & { readonly selected: StudioSessionSelection };
}
/** Target-local UI initialization only. This is not a source grant or a reveal acknowledgement. */
export interface StudioSessionsNavigationBootstrap {
  readonly intentId: string;
  readonly expiresAt: number;
  readonly documentId: string;
  readonly generation: string;
  readonly epoch?: number;
  readonly presentation: StudioSessionsNavigationPresentation;
  readonly treePending?: boolean;
}
export type StudioNavigationPresentation = StudioSessionsNavigationPresentation | StudioResourceNavigationPresentation;
export type StudioNavigationBootstrap = StudioSessionsNavigationBootstrap | StudioResourceNavigationBootstrap;
export function isStudioNavigationPresentation(value: unknown): value is StudioNavigationPresentation {
  return isStudioSessionsNavigationPresentation(value) || isStudioResourceNavigationPresentation(value);
}
export function isStudioNavigationBootstrap(value: unknown): value is StudioNavigationBootstrap {
  return isStudioSessionsNavigationBootstrap(value) || isStudioResourceNavigationBootstrap(value);
}
export interface StudioSessionSelection {
  readonly sourceId: string;
  readonly generation: string;
  readonly nativeId: string;
}
interface SessionRequestIdentity {
  readonly version: typeof STUDIO_SESSIONS_VERSION;
  readonly revision: number;
  readonly scope: StudioSessionScope;
}
export type StudioSessionsRequest = SessionRequestIdentity & (
  | { readonly type: 'attention'; readonly active: boolean }
  | { readonly type: 'list'; readonly cursor?: string; readonly parent?: StudioSessionSelection }
  | { readonly type: 'add-source'; readonly action: 'file' | 'folder'; readonly operationId: string; readonly intent?: 'import-source' }
  | { readonly type: 'add-source'; readonly action: 'agent'; readonly providerId: StudioSessionProvider; readonly operationId: string }
  | { readonly type: 'add-source'; readonly action: 'paste'; readonly text: string; readonly operationId: string }
  | { readonly type: 'add-source'; readonly action: 'create-inline-preview'; readonly text: string; readonly operationId: string }
  | { readonly type: 'add-source'; readonly action: 'drop-uri'; readonly uris: readonly [string]; readonly operationId: string }
  | { readonly type: 'collections-retry' }
  | { readonly type: 'refresh' | 'enable' }
  | { readonly type: 'connect'; readonly providerId: StudioSessionProvider; readonly operationId: string }
  | { readonly type: 'source-grant-confirm'; readonly grantId: string; readonly providerId: StudioSessionProvider; readonly operationId: string }
  | { readonly type: 'source-grant-cancel'; readonly grantId: string; readonly operationId: string }
  | { readonly type: 'load-more'; readonly selected: { readonly sourceId: string; readonly generation: string } }
  | { readonly type: 'open'; readonly selected: StudioSessionSelection; readonly presentation?: StudioSessionOpenPresentation }
  | { readonly type: 'collections-list'; readonly collectionId?: string; readonly cursor?: string }
  | { readonly type: 'collection-select-reference'; readonly purpose: 'add'; readonly collectionId: string; readonly identity: StudioCollectionIdentity; readonly expectedGeneration?: string; readonly metadataRevision: string; readonly operationId: string }
  | { readonly type: 'collection-select-reference'; readonly purpose: 'rebind'; readonly collectionId: string; readonly entryId: string; readonly identity: StudioCollectionIdentity; readonly expectedGeneration?: string; readonly expectedOriginalGeneration?: string; readonly metadataRevision: string; readonly operationId: string }
  | { readonly type: 'collection-open'; readonly selected: { readonly collectionId: string; readonly entryId: string }; readonly presentation?: StudioResourceOpenPresentation }
  | { readonly type: 'collection-mutate'; readonly mutation: StudioCollectionMutation; readonly metadataRevision: string; readonly operationId: string }
  | { readonly type: 'source-remove'; readonly selected: { readonly sourceId: string; readonly generation: string } }
  | { readonly type: 'source-action'; readonly selected: { readonly sourceId: string; readonly generation: string }; readonly action: Exclude<StudioSourceAction, 'file-into'> }
  | { readonly type: 'source-action'; readonly selected: { readonly sourceId: string; readonly generation: string }; readonly action: 'file-into'; readonly collectionId: string; readonly metadataRevision: string; readonly operationId: string }
  | { readonly type: 'session-action'; readonly selected: StudioSessionSelection; readonly action: Exclude<StudioSessionAction, 'file-into'> }
  | { readonly type: 'session-action'; readonly selected: StudioSessionSelection; readonly action: 'file-into'; readonly collectionId: string; readonly metadataRevision: string; readonly operationId: string }
  | { readonly type: 'previews-list' }
  | { readonly type: 'preview-open'; readonly previewId: string; readonly target: 'temporary' | 'saved-copy'; readonly presentation?: StudioResourceOpenPresentation }
  | { readonly type: 'preview-save-as'; readonly previewId: string; readonly presentation?: StudioResourceOpenPresentation }
  | { readonly type: 'preview-add-as-source'; readonly previewId: string; readonly operationId: string }
  | { readonly type: 'preview-file-into'; readonly previewId: string; readonly collectionId: string; readonly metadataRevision: string; readonly operationId: string }
  | { readonly type: 'set-sort'; readonly sort: StudioSessionSort }
);
export interface StudioSessionSource {
  readonly sourceId: string;
  readonly provider: StudioSessionProvider;
  readonly label: string;
  readonly reference: StudioCollectionIdentity;
  readonly generation: string;
  readonly count: number;
  readonly status: 'cached' | 'loading' | 'error' | 'unscanned';
  readonly hasMore: boolean;
  readonly cachedAt?: string;
  readonly checkedAt?: string;
}
export interface StudioSessionRow extends StudioSessionSelection {
  readonly providerId: StudioSessionProvider;
  readonly label: string;
  readonly kind: string;
  readonly hasChildren: boolean;
  readonly activityAt?: string;
}
export interface StudioCollectionRow {
  readonly collectionId: string;
  readonly displayName: string;
  readonly entryCount: number;
}
interface StudioCollectionEntryBase {
  readonly entryId: string;
  readonly collectionId: string;
  readonly referenceKind: 'session' | 'file' | 'source';
  readonly localArchivedAtMs?: number;
}
export type StudioCollectionEntryRow = StudioCollectionEntryBase & (
  | {
    /** Identities cross the webview boundary only while the reference is currently authorized and resolvable. */
    readonly available: true;
    readonly displayAlias?: string;
    readonly providerId: StudioSessionProvider;
    readonly sourceId: string;
    readonly nativeId: string;
    readonly label?: string;
    readonly generation?: string;
  }
  | {
    /** Retained metadata for revoked/unavailable links; collection actions use only collectionId and entryId. */
    readonly available: false;
    readonly displayAlias?: never;
  }
);
export type StudioCollectionIdentity = {
  readonly providerId: StudioSessionProvider;
  readonly sourceId: string;
  readonly nativeId: string;
  readonly referenceKind: StudioCollectionEntryBase['referenceKind'];
};
export type StudioCollectionMutation =
  | { readonly action: 'createCollection'; readonly displayName: string }
  | { readonly action: 'renameCollection'; readonly collectionId: string; readonly displayName: string }
  | { readonly action: 'deleteCollection'; readonly collectionId: string }
  | { readonly action: 'addEntry'; readonly collectionId: string; readonly identity: StudioCollectionIdentity; readonly expectedGeneration?: string }
  | { readonly action: 'removeEntry'; readonly collectionId: string; readonly entryId: string; readonly expectedGeneration?: string }
  | { readonly action: 'setAlias'; readonly collectionId: string; readonly entryId: string; readonly displayAlias: string | null; readonly expectedGeneration?: string }
  | { readonly action: 'setLocalArchive'; readonly collectionId: string; readonly entryId: string; readonly archived: boolean; readonly expectedGeneration?: string }
  | { readonly action: 'rebindEntry'; readonly collectionId: string; readonly entryId: string; readonly identity: StudioCollectionIdentity; readonly expectedGeneration?: string; readonly expectedOriginalGeneration?: string };
export type StudioSessionAction = 'open-with' | 'reveal' | 'terminal' | 'copy-path' | 'copy-relative' | 'copy-id' | 'timeline' | 'file-into';
export type StudioSourceAction = 'reveal' | 'terminal' | 'copy-path' | 'copy-relative' | 'file-into';
export interface StudioPreviewRow {
  readonly previewId: string;
  readonly createdAt: number;
  readonly recordCount: number;
  readonly sizeBytes: number;
  readonly status: 'temporary' | 'saving' | 'saved';
  readonly savedCopy: boolean;
}
export interface StudioSourceGrantRow {
  readonly grantId: string;
  readonly displayName: string;
  readonly sourceKind: 'file' | 'folder' | 'agent';
  /** Present for a detected agent source; the SPA must keep this selection fixed. */
  readonly providerId?: StudioSessionProvider;
  /** Display only. The Host retains the target; confirmation cannot select it. */
  readonly settingsScope?: 'user' | 'workspace';
}
/** Failure metadata is a closed, path-free vocabulary; it never carries exception text. */
export type StudioSessionsFailureReason = 'source-unavailable' | 'grant-invalid' | 'grant-expired';

export type StudioSessionsReply = {
  readonly version: typeof STUDIO_SESSIONS_VERSION;
  readonly revision: number;
} & (
  | { readonly type: 'page'; readonly enabled: boolean; readonly sources: readonly StudioSessionSource[];
      readonly rows: readonly StudioSessionRow[]; readonly nextCursor?: string; readonly sort?: StudioSessionSort }
  | { readonly type: 'collections'; readonly metadataRevision: string; readonly collections: readonly StudioCollectionRow[];
      readonly entries: readonly StudioCollectionEntryRow[]; readonly nextCursor?: string }
  | { readonly type: 'previews'; readonly previews: readonly StudioPreviewRow[] }
  | { readonly type: 'inline-preview-created'; readonly operationId: string; readonly previewId: string }
  | { readonly type: 'source-grant'; readonly grant: StudioSourceGrantRow }
  | { readonly type: 'done'; readonly outcome: 'accepted' | 'shown' | 'cancelled' | 'stale' | 'unavailable' | 'filtered-out' | 'failed'; readonly selectedSourceId?: string; readonly resumeIntakeId?: string; readonly reason?: StudioSessionsFailureReason; readonly importError?: StudioImportTextFailure }
);

const providers: readonly string[] = STUDIO_SESSION_PROVIDERS;
const text = (value: unknown, max = 512): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function selection(value: unknown, includeNativeId = true): boolean {
  return record(value) && keys(value, includeNativeId ? ['sourceId', 'generation', 'nativeId'] : ['sourceId', 'generation'])
    && text(value.sourceId, 256) && text(value.generation, 256) && (!includeNativeId || text(value.nativeId));
}
function scope(value: unknown): boolean {
  return record(value) && keys(value, ['provider', 'sort'], ['sourceId'])
    && (value.provider === 'all' || (typeof value.provider === 'string' && providers.includes(value.provider)))
    && ['activity', 'created', 'title'].includes(String(value.sort))
    && (!Object.hasOwn(value, 'sourceId') || text(value.sourceId, 256));
}
function leftPaneWidth(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 16_384;
}
function treePage(value: unknown, selected: boolean): value is StudioSessionTreePage {
  if (!record(value) || !keys(value, selected ? ['branches', 'cursors', 'selected'] : ['branches', 'cursors'], ['anchor', 'parent'])
    || !record(value.branches) || Object.keys(value.branches).length > STUDIO_SESSION_TREE_BRANCH_LIMIT
    || !Object.entries(value.branches).every(([id, expanded]) => text(id, 768) && typeof expanded === 'boolean')
    || !Array.isArray(value.cursors) || value.cursors.length === 0 || value.cursors.length > STUDIO_SESSION_TREE_CURSOR_LIMIT
    || !value.cursors.every(cursor => cursor === null || text(cursor, 2_048))
    || (Object.hasOwn(value, 'parent') && !selection(value.parent))
    || (selected && !selection(value.selected))) return false;
  if (!Object.hasOwn(value, 'anchor')) return true;
  const anchor = value.anchor;
  return record(anchor) && keys(anchor, ['id', 'offset']) && text(anchor.id, 2_048)
    && typeof anchor.offset === 'number' && Number.isFinite(anchor.offset) && Math.abs(anchor.offset) <= STUDIO_SESSION_TREE_OFFSET_LIMIT;
}
export function isStudioSessionOpenPresentation(value: unknown): value is StudioSessionOpenPresentation {
  return record(value) && keys(value, ['leftPaneWidth'], ['tree']) && leftPaneWidth(value.leftPaneWidth)
    && (!Object.hasOwn(value, 'tree') || treePage(value.tree, false));
}
export function isStudioSessionsNavigationPresentation(value: unknown): value is StudioSessionsNavigationPresentation {
  if (!record(value) || !keys(value, ['section', 'scope', 'leftPaneWidth'], ['tree']) || value.section !== 'sessions'
    || !scope(value.scope) || !leftPaneWidth(value.leftPaneWidth)) return false;
  if (!Object.hasOwn(value, 'tree')) return true;
  if (!treePage(value.tree, true)) return false;
  const { selected, parent } = value.tree as NonNullable<StudioSessionsNavigationPresentation['tree']>;
  // Root query and selected branch are independent presentation locators, never grants.
  return parent === undefined || (parent.sourceId === selected.sourceId && parent.generation === selected.generation);
}
export function isStudioSessionsNavigationBootstrap(value: unknown): value is StudioSessionsNavigationBootstrap {
  return record(value) && keys(value, ['intentId', 'expiresAt', 'documentId', 'generation', 'presentation'], ['epoch', 'treePending'])
    && text(value.intentId, 128) && text(value.documentId, 256) && text(value.generation, 256)
    && typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0
    && (!Object.hasOwn(value, 'epoch') || revision(value.epoch))
    && isStudioSessionsNavigationPresentation(value.presentation) && value.presentation.tree === undefined
    && (!Object.hasOwn(value, 'treePending') || value.treePending === true);
}
export function isStudioSessionsRequest(value: unknown): value is StudioSessionsRequest {
  if (!record(value) || value.version !== 1 || !revision(value.revision) || !scope(value.scope)) return false;
  const common = ['version', 'revision', 'scope', 'type'];
  if (value.type === 'attention') return keys(value, [...common, 'active']) && typeof value.active === 'boolean';
  if (value.type === 'add-source') {
    if (value.action === 'create-inline-preview') return keys(value, [...common, 'action', 'text', 'operationId']) && uuid(value.operationId)
      && isIntakeMessage({ intakeProtocolVersion: INTAKE_PROTOCOL_VERSION, type: 'import-jsonl', text: value.text });
    if (value.action === 'drop-uri') return keys(value, [...common, 'action', 'uris', 'operationId']) && uuid(value.operationId)
      && Array.isArray(value.uris) && value.uris.length === 1 && text(value.uris[0], SOURCE_INTAKE_MAX_URI_LENGTH)
      && /^file:\/\/\/[^/\\][^?#\u0000-\u0020]*$/iu.test(value.uris[0]);
    if (value.action === 'paste') return keys(value, [...common, 'action', 'text', 'operationId']) && text(value.text, 1_048_576) && uuid(value.operationId);
    if (value.action === 'file' || value.action === 'folder') return (keys(value, [...common, 'action', 'operationId'])
      || (keys(value, [...common, 'action', 'operationId', 'intent']) && value.intent === 'import-source')) && uuid(value.operationId);
    return value.action === 'agent' && keys(value, [...common, 'action', 'providerId', 'operationId'])
      && typeof value.providerId === 'string' && providers.includes(value.providerId) && uuid(value.operationId);
  }
  if (value.type === 'collections-retry') return keys(value, common);
  if (value.type === 'list') return keys(value, common, ['cursor', 'parent'])
    && (!Object.hasOwn(value, 'cursor') || text(value.cursor, 2_048))
    && (!Object.hasOwn(value, 'parent') || selection(value.parent));
  if (value.type === 'open') return keys(value, [...common, 'selected'], ['presentation']) && selection(value.selected)
    && (!Object.hasOwn(value, 'presentation') || isStudioSessionOpenPresentation(value.presentation));
  if (value.type === 'load-more' || value.type === 'source-remove') return keys(value, [...common, 'selected']) && selection(value.selected, false);
  if (value.type === 'source-action') return value.action === 'file-into'
    ? keys(value, [...common, 'selected', 'action', 'collectionId', 'metadataRevision', 'operationId']) && selection(value.selected, false)
      && text(value.collectionId, 256) && text(value.metadataRevision, 64) && uuid(value.operationId)
    : keys(value, [...common, 'selected', 'action']) && selection(value.selected, false)
      && ['reveal', 'terminal', 'copy-path', 'copy-relative'].includes(String(value.action));
  if (value.type === 'session-action') return value.action === 'file-into'
    ? keys(value, [...common, 'selected', 'action', 'collectionId', 'metadataRevision', 'operationId']) && selection(value.selected)
      && text(value.collectionId, 256) && text(value.metadataRevision, 64) && uuid(value.operationId)
    : keys(value, [...common, 'selected', 'action']) && selection(value.selected) && ['open-with', 'reveal', 'terminal', 'copy-path', 'copy-relative', 'copy-id', 'timeline'].includes(String(value.action));
  if (value.type === 'collections-list') return keys(value, common, ['collectionId', 'cursor'])
    && (!Object.hasOwn(value, 'collectionId') || text(value.collectionId, 256)) && (!Object.hasOwn(value, 'cursor') || text(value.cursor, 2_048));
  if (value.type === 'collection-select-reference') return value.purpose === 'add'
    ? keys(value, [...common, 'purpose', 'collectionId', 'identity', 'metadataRevision', 'operationId'], ['expectedGeneration']) && text(value.collectionId, 256) && collectionIdentity(value.identity) && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256)) && text(value.metadataRevision, 64) && uuid(value.operationId)
    : value.purpose === 'rebind' && keys(value, [...common, 'purpose', 'collectionId', 'entryId', 'identity', 'metadataRevision', 'operationId'], ['expectedGeneration', 'expectedOriginalGeneration']) && text(value.collectionId, 256) && text(value.entryId, 256) && collectionIdentity(value.identity) && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256)) && (!Object.hasOwn(value, 'expectedOriginalGeneration') || text(value.expectedOriginalGeneration, 256)) && text(value.metadataRevision, 64) && uuid(value.operationId);
  if (value.type === 'previews-list') return keys(value, common);
  if (value.type === 'preview-open' || value.type === 'preview-save-as') return keys(value, [...common, 'previewId', ...(value.type === 'preview-open' ? ['target'] : [])], ['presentation']) && uuid(value.previewId)
    && (value.type !== 'preview-open' || ['temporary', 'saved-copy'].includes(String(value.target)))
    && (!Object.hasOwn(value, 'presentation') || (isStudioResourceOpenPresentation(value.presentation)
      && value.presentation.origin.route === 'previews' && value.presentation.origin.previewId === value.previewId));
  if (value.type === 'preview-add-as-source') return keys(value, [...common, 'previewId', 'operationId']) && uuid(value.previewId) && uuid(value.operationId);
  if (value.type === 'preview-file-into') return keys(value, [...common, 'previewId', 'collectionId', 'metadataRevision', 'operationId'])
    && uuid(value.previewId) && text(value.collectionId, 256) && text(value.metadataRevision, 64) && uuid(value.operationId);
  if (value.type === 'collection-open') return keys(value, [...common, 'selected'], ['presentation']) && record(value.selected)
    && keys(value.selected, ['collectionId', 'entryId']) && text(value.selected.collectionId, 256) && text(value.selected.entryId, 256)
    && (!Object.hasOwn(value, 'presentation') || (isStudioResourceOpenPresentation(value.presentation) && value.presentation.origin.route === 'collections'
      && value.presentation.origin.collectionId === value.selected.collectionId && value.presentation.origin.entryId === value.selected.entryId));
  if (value.type === 'collection-mutate') return keys(value, [...common, 'mutation', 'metadataRevision', 'operationId']) && text(value.metadataRevision, 64) && uuid(value.operationId) && collectionMutation(value.mutation);
  if (value.type === 'connect') return keys(value, [...common, 'providerId', 'operationId'])
    && typeof value.providerId === 'string' && providers.includes(value.providerId) && uuid(value.operationId);
  if (value.type === 'source-grant-confirm') return keys(value, [...common, 'grantId', 'providerId', 'operationId'])
    && uuid(value.grantId) && typeof value.providerId === 'string' && providers.includes(value.providerId) && uuid(value.operationId);
  if (value.type === 'source-grant-cancel') return keys(value, [...common, 'grantId', 'operationId']) && uuid(value.grantId) && uuid(value.operationId);
  if (value.type === 'set-sort') return keys(value, [...common, 'sort']) && ['activity', 'created', 'title'].includes(String(value.sort));
  return ['refresh', 'enable'].includes(String(value.type)) && keys(value, common);
}

function collectionIdentity(value: unknown): value is StudioCollectionIdentity {
  return record(value) && keys(value, ['providerId', 'sourceId', 'nativeId', 'referenceKind'])
    && typeof value.providerId === 'string' && providers.includes(value.providerId) && text(value.sourceId, 256) && text(value.nativeId, 512)
    && ['session', 'file', 'source'].includes(String(value.referenceKind));
}
function uuid(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
function collectionMutation(value: unknown): boolean {
  if (!record(value) || typeof value.action !== 'string') return false;
  if (value.action === 'createCollection') return keys(value, ['action', 'displayName']) && text(value.displayName, 256);
  if (value.action === 'renameCollection') return keys(value, ['action', 'collectionId', 'displayName']) && text(value.collectionId, 256) && text(value.displayName, 256);
  if (value.action === 'deleteCollection') return keys(value, ['action', 'collectionId']) && text(value.collectionId, 256);
  if (value.action === 'addEntry') return keys(value, ['action', 'collectionId', 'identity'], ['expectedGeneration']) && text(value.collectionId, 256) && collectionIdentity(value.identity) && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256));
  if (value.action === 'removeEntry') return keys(value, ['action', 'collectionId', 'entryId'], ['expectedGeneration']) && text(value.collectionId, 256) && text(value.entryId, 256) && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256));
  if (value.action === 'setAlias') return keys(value, ['action', 'collectionId', 'entryId', 'displayAlias'], ['expectedGeneration']) && text(value.collectionId, 256) && text(value.entryId, 256) && (value.displayAlias === null || text(value.displayAlias, 256)) && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256));
  if (value.action === 'setLocalArchive') return keys(value, ['action', 'collectionId', 'entryId', 'archived'], ['expectedGeneration']) && text(value.collectionId, 256) && text(value.entryId, 256) && typeof value.archived === 'boolean' && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256));
  if (value.action === 'rebindEntry') return keys(value, ['action', 'collectionId', 'entryId', 'identity'], ['expectedGeneration', 'expectedOriginalGeneration']) && text(value.collectionId, 256) && text(value.entryId, 256) && collectionIdentity(value.identity) && (!Object.hasOwn(value, 'expectedGeneration') || text(value.expectedGeneration, 256)) && (!Object.hasOwn(value, 'expectedOriginalGeneration') || text(value.expectedOriginalGeneration, 256));
  return false;
}
export function isStudioSessionsReply(value: unknown): value is StudioSessionsReply {
  if (!record(value) || value.version !== 1 || !revision(value.revision)) return false;
  if (value.type === 'inline-preview-created') return keys(value, ['version', 'revision', 'type', 'operationId', 'previewId'])
    && uuid(value.operationId) && uuid(value.previewId);
  if (value.type === 'done') return keys(value, ['version', 'revision', 'type', 'outcome'], ['selectedSourceId', 'resumeIntakeId', 'reason', 'importError'])
    && ['accepted', 'shown', 'cancelled', 'stale', 'unavailable', 'filtered-out', 'failed'].includes(String(value.outcome))
    && (!Object.hasOwn(value, 'selectedSourceId') || (value.outcome === 'accepted' && text(value.selectedSourceId, 256)))
    && (!Object.hasOwn(value, 'resumeIntakeId') || (value.outcome === 'accepted' && uuid(value.resumeIntakeId)))
    && (!Object.hasOwn(value, 'importError') || (value.outcome === 'failed' && !Object.hasOwn(value, 'reason') && isStudioImportTextFailure(value.importError)))
    && (!Object.hasOwn(value, 'reason') || (value.outcome !== 'accepted' && value.outcome !== 'shown'
      && typeof value.reason === 'string' && ['source-unavailable', 'grant-invalid', 'grant-expired'].includes(value.reason)));
  if (value.type === 'collections') return keys(value, ['version', 'revision', 'type', 'metadataRevision', 'collections', 'entries'], ['nextCursor'])
    && text(value.metadataRevision, 64) && Array.isArray(value.collections) && value.collections.length <= 200 && value.collections.every(item => record(item)
      && keys(item, ['collectionId', 'displayName', 'entryCount']) && text(item.collectionId, 256) && text(item.displayName, 256) && revision(item.entryCount))
    && Array.isArray(value.entries) && value.entries.length <= 200 && value.entries.every(collectionEntryRow)
    && (!Object.hasOwn(value, 'nextCursor') || text(value.nextCursor, 2_048));
  if (value.type === 'previews') return keys(value, ['version', 'revision', 'type', 'previews'])
    && Array.isArray(value.previews) && value.previews.length <= 20 && value.previews.every(preview => record(preview)
      && keys(preview, ['previewId', 'createdAt', 'recordCount', 'sizeBytes', 'status', 'savedCopy']) && uuid(preview.previewId)
      && revision(preview.createdAt) && revision(preview.recordCount) && preview.recordCount >= 1 && preview.recordCount <= 10_000
      && revision(preview.sizeBytes) && preview.sizeBytes <= 1_048_576
      && ['temporary', 'saving', 'saved'].includes(String(preview.status)) && typeof preview.savedCopy === 'boolean');
  if (value.type === 'source-grant') return keys(value, ['version', 'revision', 'type', 'grant']) && record(value.grant)
    && keys(value.grant, ['grantId', 'displayName', 'sourceKind'], ['providerId', 'settingsScope']) && uuid(value.grant.grantId)
    && (!Object.hasOwn(value.grant, 'providerId') || typeof value.grant.providerId === 'string' && providers.includes(value.grant.providerId))
    && (!Object.hasOwn(value.grant, 'settingsScope') || value.grant.settingsScope === 'user' || value.grant.settingsScope === 'workspace')
    && text(value.grant.displayName, 256) && !/[\\/:\u0000-\u001f\u007f]/u.test(value.grant.displayName) && ['file', 'folder', 'agent'].includes(String(value.grant.sourceKind))
    && (value.grant.sourceKind !== 'agent' || Object.hasOwn(value.grant, 'providerId'));
  if (value.type !== 'page' || !keys(value, ['version', 'revision', 'type', 'enabled', 'sources', 'rows'], ['nextCursor', 'sort'])
    || typeof value.enabled !== 'boolean' || !Array.isArray(value.sources) || value.sources.length > 200
    || !Array.isArray(value.rows) || value.rows.length > 200 || (Object.hasOwn(value, 'nextCursor') && !text(value.nextCursor, 2_048))
    || (Object.hasOwn(value, 'sort') && !['activity', 'created', 'title'].includes(String(value.sort)))) return false;
  return value.sources.every(item => record(item) && keys(item, ['sourceId', 'provider', 'label', 'reference', 'generation', 'count', 'status', 'hasMore'], ['cachedAt', 'checkedAt'])
    && text(item.sourceId, 256) && typeof item.provider === 'string' && providers.includes(item.provider) && text(item.label, 512)
    && collectionIdentity(item.reference) && item.reference.providerId === item.provider && item.reference.sourceId === item.sourceId
    && text(item.generation, 256) && revision(item.count) && ['cached', 'loading', 'error', 'unscanned'].includes(String(item.status))
    && typeof item.hasMore === 'boolean' && (!Object.hasOwn(item, 'cachedAt') || text(item.cachedAt, 64)) && (!Object.hasOwn(item, 'checkedAt') || text(item.checkedAt, 64)))
    && value.rows.every(item => record(item) && keys(item, ['sourceId', 'providerId', 'generation', 'nativeId', 'label', 'kind', 'hasChildren'], ['activityAt'])
      && text(item.sourceId, 256) && typeof item.providerId === 'string' && providers.includes(item.providerId) && text(item.generation, 256) && text(item.nativeId) && text(item.label, 512)
      && text(item.kind, 32) && typeof item.hasChildren === 'boolean' && (!Object.hasOwn(item, 'activityAt') || text(item.activityAt, 64)));
}

function collectionEntryRow(item: unknown): item is StudioCollectionEntryRow {
  if (!record(item) || !text(item.entryId, 256) || !text(item.collectionId, 256)
    || !['session', 'file', 'source'].includes(String(item.referenceKind))
    || !['available'].every(key => Object.hasOwn(item, key)) || typeof item.available !== 'boolean'
    || (Object.hasOwn(item, 'displayAlias') && (item.available !== true || !text(item.displayAlias, 256)))
    || (Object.hasOwn(item, 'localArchivedAtMs') && (typeof item.localArchivedAtMs !== 'number' || !Number.isSafeInteger(item.localArchivedAtMs) || item.localArchivedAtMs < 0))) return false;
  const commonRequired = ['entryId', 'collectionId', 'referenceKind', 'available'];
  const commonOptional = ['displayAlias', 'localArchivedAtMs'];
  if (item.available === false) return keys(item, commonRequired, commonOptional);
  return keys(item, [...commonRequired, 'providerId', 'sourceId', 'nativeId'], [...commonOptional, 'label', 'generation'])
    && typeof item.providerId === 'string' && providers.includes(item.providerId)
    && text(item.sourceId, 256) && text(item.nativeId, 512)
    && (!Object.hasOwn(item, 'label') || text(item.label, 512))
    && (!Object.hasOwn(item, 'generation') || text(item.generation, 256));
}
