import { createHash } from 'node:crypto';
import { parseReadThreadRequest, parseSessionListRequest, truncateSessionText, validNativeId } from '../../contracts/session-guards.js';
import type { AuthorizedSource, CursorBinding, CursorRegistry, ExecutionContext, ListCursorPosition, OpenedSessionSource,
  OperationResult, ReadCursorPosition, ReadThreadRequest, SessionCatalogService, SessionListRequest, SourceAuthorizer,
  SourceSnapshot, ThreadCatalogPort, SessionSourceResolver, ThreadReaderPort } from './ports.js';
import { BoundedSessionCursorRegistry, SESSION_CURSOR_TTL_MS } from './cursor-registry.js';
import { checkSessionContext, SessionDomainError } from './errors.js';

export const CODEX_SESSION_PROFILE_REVISION = 'codex-public-v1';
export const SESSION_LIST_MAX_BYTES = 262_144;
export const SESSION_READ_MAX_BYTES = 524_288;
export interface SessionCatalogDependencies {
  readonly authorizer: SourceAuthorizer;
  readonly catalog: ThreadCatalogPort;
  readonly resolver: SessionSourceResolver;
  readonly reader: ThreadReaderPort;
  readonly cursors?: CursorRegistry;
}
export function createSessionCatalogService(deps: SessionCatalogDependencies): SessionCatalogService & { close(): void } {
  const cursors = deps.cursors ?? new BoundedSessionCursorRegistry();
  async function guard(scope: AuthorizedSource, ctx: ExecutionContext): Promise<void> {
    checkSessionContext(ctx);
    if (!await deps.authorizer.validate(scope, ctx)) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    checkSessionContext(ctx);
  }
  function binding(scope: AuthorizedSource, snapshot: SourceSnapshot, queryDigest: string, operation: 'list' | 'read', session?: ReadThreadRequest['session']): Omit<CursorBinding, 'nextPosition' | 'expiresAtMonoMs'> {
    return { profileRevision: CODEX_SESSION_PROFILE_REVISION, principalKey: scope.principalKey, operation, sourceId: scope.sourceId,
      scopeRevision: scope.scopeRevision, generation: snapshot.generation, snapshotId: snapshot.snapshotId, queryDigest, ...(session ? { session } : {}) };
  }
  function issue(base: Omit<CursorBinding, 'nextPosition' | 'expiresAtMonoMs'>, nextPosition: ListCursorPosition | ReadCursorPosition | null, ctx: ExecutionContext): string | null {
    return nextPosition ? cursors.issue({ ...base, nextPosition, expiresAtMonoMs: ctx.nowMonoMs() + SESSION_CURSOR_TTL_MS }).token : null;
  }
  return {
    close() { cursors.close(); },
    async list(input: SessionListRequest, ctx: ExecutionContext) {
      const request = parseSessionListRequest(input);
      if (!request) return failure('list', input?.requestId, new SessionDomainError('INVALID_ARGUMENT'));
      try {
        checkSessionContext(ctx);
        const requiredContentLevel = request.includeTitle || request.searchTerm ? 'metadata-with-title' : 'metadata';
        const scope = await deps.authorizer.authorize({ sourceId: request.sourceId, operation: 'list', requiredContentLevel }, ctx);
        assertScope(scope, request.sourceId, requiredContentLevel);
        await guard(scope, ctx);
        const query = { scope, limit: request.limit ?? 20, archiveScope: request.archiveScope ?? 'active',
          ...(request.updatedSinceMs === undefined ? {} : { updatedSinceMs: request.updatedSinceMs }), ...(request.searchTerm ? { searchTerm: request.searchTerm } : {}) };
        const digest = hash([query.limit, query.archiveScope, query.updatedSinceMs ?? null, request.includeTitle, query.searchTerm ?? null]);
        let page = await deps.catalog.list(query, ctx);
        await guard(scope, ctx);
        const base = binding(scope, page.snapshot, digest, 'list');
        if (request.cursor) {
          const stored = cursors.lookup({ token: request.cursor }, base, ctx.nowMonoMs());
          if (!stored || !('nativeId' in stored.nextPosition)) throw new SessionDomainError('STALE_CURSOR');
          page = await deps.catalog.list({ ...query, snapshotId: page.snapshot.snapshotId, nextPosition: stored.nextPosition }, ctx);
          await guard(scope, ctx);
        }
        if (page.snapshot.sourceId !== scope.sourceId || page.snapshot.providerId !== scope.providerId || page.items.some((item) => !validNativeId(item.nativeId))) throw new SessionDomainError('SOURCE_CHANGED');
        const items = page.items.slice(0, query.limit).map((item) => ({ nativeId: item.nativeId,
          providerTitle: request.includeTitle && item.providerTitle !== null ? truncateSessionText(item.providerTitle, 240).text : null,
          updatedAtMs: item.updatedAtMs, archiveState: item.archiveState, availability: item.availability }));
        let nextPosition = page.nextPosition; let truncatedBy = page.truncatedBy;
        let data = { snapshot: publicSnapshot(page.snapshot, false), items, nextCursor: null as string | null,
          coverage: { examinedEntries: page.examinedEntries, returnedEntries: items.length, truncatedBy } };
        while (encoded({ schema: 'jsonlview.session-list.result.v1', requestId: request.requestId, status: 'partial', data: { ...data, nextCursor: 'x'.repeat(43) }, error: null }) > SESSION_LIST_MAX_BYTES) {
          items.pop(); truncatedBy = 'output-budget';
          if (!items.length) throw new SessionDomainError('BUDGET_EXCEEDED');
          const last = items.at(-1); if (last) nextPosition = { nativeId: last.nativeId, updatedAtMs: last.updatedAtMs };
          data = { ...data, coverage: { examinedEntries: page.examinedEntries, returnedEntries: items.length, truncatedBy } };
        }
        if (!await deps.catalog.revalidate(page.snapshot, ctx)) throw new SessionDomainError(request.cursor ? 'STALE_CURSOR' : 'SOURCE_CHANGED');
        await guard(scope, ctx);
        data.nextCursor = issue(base, nextPosition, ctx);
        return { schema: 'jsonlview.session-list.result.v1', requestId: request.requestId, status: truncatedBy === 'none' ? 'complete' : 'partial', data, error: null };
      } catch (error) { return failure('list', request.requestId, error); }
    },
    async read(input: ReadThreadRequest, ctx: ExecutionContext) {
      const request = parseReadThreadRequest(input);
      if (!request) return failure('read', input?.requestId, new SessionDomainError('INVALID_ARGUMENT'));
      let opened: OpenedSessionSource | undefined;
      try {
        checkSessionContext(ctx);
        const scope = await deps.authorizer.authorize({ sourceId: request.session.sourceId, operation: 'read', session: request.session, requiredContentLevel: 'content' }, ctx);
        assertScope(scope, request.session.sourceId, 'content');
        await guard(scope, ctx);
        opened = await deps.resolver.resolve(scope, request.session, ctx);
        await guard(scope, ctx);
        if (opened.snapshot.nativeId !== request.session.nativeId || opened.snapshot.sourceId !== scope.sourceId) throw new SessionDomainError('SOURCE_CHANGED');
        if (opened.snapshot.storageKind !== 'jsonl' || opened.snapshot.byteSpace !== 'physical') throw new SessionDomainError('UNSUPPORTED_PROVIDER');
        const options = { turnLimit: request.turnLimit ?? 5, maxOutputCharsPerItem: request.maxOutputCharsPerItem ?? 4000, includeToolOutput: request.includeToolOutput ?? false };
        const base = binding(scope, opened.snapshot, hash([options]), 'read', request.session);
        const stored = request.cursor ? cursors.lookup({ token: request.cursor }, base, ctx.nowMonoMs()) : undefined;
        if (request.cursor && (!stored || !('beforeByteOffset' in stored.nextPosition))) throw new SessionDomainError('STALE_CURSOR');
        const nextPosition = stored?.nextPosition as ReadCursorPosition | undefined;
        const page = await deps.reader.readTurns(opened, { ...options, ...(nextPosition ? { nextPosition } : {}) }, ctx);
        await guard(scope, ctx);
        if (page.snapshot.snapshotId !== opened.snapshot.snapshotId) throw new SessionDomainError('SOURCE_CHANGED');
        const turns = [...page.turns]; let position = page.nextPosition; let truncatedBy = page.truncatedBy;
        const data = { snapshot: publicSnapshot(page.snapshot, true), turns, nextCursor: null as string | null, truncatedBy, examinedBytes: page.examinedBytes };
        while (encoded({ schema: 'jsonlview.read-thread.result.v1', requestId: request.requestId, status: 'partial', data: { ...data, nextCursor: 'x'.repeat(43) }, error: null }) > SESSION_READ_MAX_BYTES) {
          turns.shift();
          if (!turns.length) throw new SessionDomainError('RECORD_TOO_LARGE');
          const first = turns[0]?.records[0]; if (!first) throw new SessionDomainError('RECORD_TOO_LARGE');
          position = { beforeByteOffset: first.locator.byteStart, lastIncludedTurnOrdinal: turns[0]?.ordinal ?? null };
          truncatedBy = 'output-budget'; data.truncatedBy = truncatedBy;
        }
        if (!await deps.resolver.revalidate(opened, ctx)) throw new SessionDomainError(request.cursor ? 'STALE_CURSOR' : 'SOURCE_CHANGED');
        await guard(scope, ctx);
        data.nextCursor = issue(base, position, ctx);
        return { schema: 'jsonlview.read-thread.result.v1', requestId: request.requestId, status: truncatedBy === 'none' || truncatedBy === 'source-end' ? 'complete' : 'partial', data, error: null };
      } catch (error) { return failure('read', request.requestId, error); }
      finally { if (opened) await deps.resolver.release(opened).catch(() => undefined); }
    },
  };
}
function assertScope(scope: AuthorizedSource, sourceId: string, level: 'metadata' | 'metadata-with-title' | 'content'): void {
  const rank = { metadata: 0, 'metadata-with-title': 1, content: 2 };
  if (scope.sourceId !== sourceId || scope.providerId !== 'codex' || !Object.hasOwn(rank, scope.contentLevel) || rank[scope.contentLevel] < rank[level]) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
}
function publicSnapshot(s: SourceSnapshot, session: boolean): SourceSnapshot {
  return { providerId: s.providerId, sourceId: s.sourceId, ...(session && s.nativeId ? { nativeId: s.nativeId } : {}),
    generation: s.generation, snapshotId: s.snapshotId, storageKind: s.storageKind, byteSpace: s.byteSpace,
    observedSizeBytes: s.observedSizeBytes, observedAtMs: s.observedAtMs, consistency: s.consistency };
}
function hash(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function encoded(value: unknown): number { return Buffer.byteLength(JSON.stringify(value), 'utf8'); }
function failure(operation: 'list' | 'read', requestId: string | undefined, error: unknown): OperationResult<never> {
  const code = error instanceof SessionDomainError ? error.code : 'INTERNAL';
  return { schema: operation === 'list' ? 'jsonlview.session-list.result.v1' : 'jsonlview.read-thread.result.v1', requestId: requestId && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(requestId) ? requestId : 'invalid-request',
    status: 'error', data: null, error: { code, retryable: ['SOURCE_UNAVAILABLE', 'SOURCE_CHANGED', 'STALE_CURSOR', 'BUDGET_EXCEEDED', 'SERVER_BUSY'].includes(code), message: code } };
}
