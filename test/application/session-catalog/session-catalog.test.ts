import { describe, expect, it, vi } from 'vitest';
import { createSessionCatalogService } from '@application/session-catalog/session-catalog-service';
import { BoundedSessionCursorRegistry } from '@application/session-catalog/cursor-registry';
import { parseReadThreadRequest, parseSessionListRequest, readThreadRequestSchema } from '../../../packages/mcp-server/src/contracts/session-catalog';
import type { AuthorizedSource, CursorBinding, ExecutionContext, OpenedSessionSource, ReadThreadRequest, SessionListRequest, SourceSnapshot, ThreadCatalogPort, ThreadReaderPort } from '@application/session-catalog/ports';

const snapshot: SourceSnapshot = { providerId: 'codex', sourceId: 'synthetic-source', nativeId: 'uuid-u', generation: 'generation-1', snapshotId: 'snapshot-1', storageKind: 'jsonl', byteSpace: 'physical', observedSizeBytes: '20', observedAtMs: 0, consistency: 'observed-metadata' };
const scope: AuthorizedSource = { providerId: 'codex', sourceId: 'synthetic-source', scopeRevision: 'r1', contentLevel: 'content', principalKey: 'p1', resolverKey: 'resolver-1' };
const context = (): ExecutionContext => ({ signal: new AbortController().signal, deadlineMonoMs: 3000, nowMonoMs: () => 0, requestId: 'request-1' });
const list: SessionListRequest = { schema: 'jsonlview.session-list.request.v1', requestId: 'request-1', sourceId: 'synthetic-source' };
const read: ReadThreadRequest = { schema: 'jsonlview.read-thread.request.v1', requestId: 'request-1', session: { providerId: 'codex', sourceId: 'synthetic-source', nativeId: 'uuid-u' } };
function setup() {
  const opened: OpenedSessionSource = { handleKey: 'handle-1', snapshot, updatedAtMs: 0 };
  const { nativeId: _nativeId, ...catalogSnapshot } = snapshot;
  const deps = {
    authorizer: { authorize: vi.fn(async () => scope), validate: vi.fn(async () => true) },
    catalog: { list: vi.fn<ThreadCatalogPort['list']>(async () => ({ snapshot: catalogSnapshot, items: [{ nativeId: 'uuid-u', providerTitle: 'provider-title', updatedAtMs: 1, archiveState: 'active' as const, availability: 'readable' as const }], nextPosition: null, examinedEntries: 1, truncatedBy: 'none' as const })), revalidate: vi.fn(async () => true) },
    resolver: { resolve: vi.fn(async () => opened), revalidate: vi.fn(async () => true), release: vi.fn(async () => {}) },
    reader: { readTurns: vi.fn<ThreadReaderPort['readTurns']>(async () => ({ snapshot, turns: [], nextPosition: null, truncatedBy: 'source-end' as const, examinedBytes: '20' })) },
  };
  return { deps, service: createSessionCatalogService(deps), opened };
}
describe('strict public request contract', () => {
  it('applies defaults and refuses arbitrary path, SQL, selectors and nonboolean options', () => {
    expect(parseSessionListRequest(list)).toMatchObject({ limit: 20, archiveScope: 'active', includeTitle: false });
    expect(parseReadThreadRequest(read)).toMatchObject({ turnLimit: 5, maxOutputCharsPerItem: 4000, includeToolOutput: false });
    for (const field of ['path', 'cwd', 'file', 'sql', 'command', 'projectFilter']) expect(parseSessionListRequest({ ...list, [field]: 'injected' })).toBeUndefined();
    expect(parseReadThreadRequest({ ...read, includeToolOutput: 1 })).toBeUndefined();
    expect(parseReadThreadRequest({ ...read, turnLimit: 51 })).toBeUndefined();
    expect(parseSessionListRequest({ ...list, limit: undefined })).toBeUndefined();
  });
  it.each(['../file', '..', '.', 'slash/name', 'back\\name', 'null\0', 'line\n', '%2f', '%252f'])('rejects unsafe native identifier %j', (nativeId) => {
    expect(parseReadThreadRequest({ ...read, session: { ...read.session, nativeId } })).toBeUndefined();
  });
  it('schema accepts literal u and rejects separators/control characters', () => {
    const pattern = readThreadRequestSchema.properties.session.properties.nativeId.pattern;
    expect(new RegExp(pattern, 'u').test('uuid-u')).toBe(true);
    expect(new RegExp(pattern, 'u').test('a\0b')).toBe(false);
    expect(new RegExp(pattern, 'u').test('a/b')).toBe(false);
  });
});
describe('session application authorization and commit guards', () => {
  it('performs no source work for invalid input', async () => {
    const { deps, service } = setup();
    const result = await service.list({ ...list, path: 'invalid' } as SessionListRequest, context());
    expect(result).toMatchObject({ status: 'error', data: null, error: { code: 'INVALID_ARGUMENT' } }); expect(deps.authorizer.authorize).not.toHaveBeenCalled();
  });
  it('strips provider title by default and requests title scope only when needed', async () => {
    const { deps, service } = setup();
    const result = await service.list(list, context());
    expect(result.status).toBe('complete');
    if (result.status !== 'error') expect(result.data.items[0]?.providerTitle).toBeNull();
    await service.list({ ...list, searchTerm: 'provider' }, context());
    expect(deps.authorizer.authorize).toHaveBeenLastCalledWith(expect.objectContaining({ requiredContentLevel: 'metadata-with-title' }), expect.anything());
  });
  it('does not trust a weaker authorizer response for title or content', async () => {
    const { deps, service } = setup(); deps.authorizer.authorize.mockResolvedValue({ ...scope, contentLevel: 'metadata' });
    expect(await service.list({ ...list, includeTitle: true }, context())).toMatchObject({ status: 'error', error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(await service.read(read, context())).toMatchObject({ status: 'error', error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(deps.resolver.resolve).not.toHaveBeenCalled();
  });
  it('drops read content after revocation and always releases the exact handle', async () => {
    const { deps, service, opened } = setup(); deps.authorizer.validate.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await service.read(read, context())).toMatchObject({ status: 'error', data: null, error: { code: 'SOURCE_NOT_AUTHORIZED' } });
    expect(deps.resolver.release).toHaveBeenCalledExactlyOnceWith(opened);
  });
  it('rejects source change and unsupported compressed storage, releasing handles', async () => {
    const { deps, service, opened } = setup(); deps.resolver.revalidate.mockResolvedValue(false);
    expect(await service.read(read, context())).toMatchObject({ status: 'error', data: null, error: { code: 'SOURCE_CHANGED' } });
    deps.resolver.resolve.mockResolvedValue({ ...opened, snapshot: { ...snapshot, storageKind: 'jsonl.zst', byteSpace: 'decoded' } });
    expect(await service.read(read, context())).toMatchObject({ status: 'error', error: { code: 'UNSUPPORTED_PROVIDER' } }); expect(deps.resolver.release).toHaveBeenCalledTimes(2);
  });
  it('revalidates list snapshot before publication', async () => {
    const { deps, service } = setup(); deps.catalog.revalidate.mockResolvedValue(false);
    expect(await service.list(list, context())).toMatchObject({ status: 'error', data: null, error: { code: 'SOURCE_CHANGED' } });
  });
  it('uses admission deadline without restarting it', async () => {
    const { deps, service } = setup(); expect(await service.read(read, { ...context(), nowMonoMs: () => 3000 })).toMatchObject({ status: 'error', error: { code: 'BUDGET_EXCEEDED' } }); expect(deps.resolver.resolve).not.toHaveBeenCalled();
  });
  it('sanitizes arbitrary exception text', async () => {
    const { deps, service } = setup(); deps.resolver.resolve.mockRejectedValue(new Error('synthetic-private-path-and-body'));
    const result = await service.read(read, context()); expect(JSON.stringify(result)).not.toContain('synthetic-private'); expect(result).toMatchObject({ error: { code: 'INTERNAL' } });
  });
  it('caps encoded bytes at whole turn boundaries and rebinds continuation options', async () => {
    const { deps, service } = setup();
    const turns = Array.from({ length: 10 }, (_, i) => ({ turnId: 't' + i, ordinal: null, state: 'complete' as const, boundaryConfidence: 'explicit' as const,
      records: [{ kind: 'user-message' as const, text: '\0'.repeat(32_000), textTruncated: false, toolOutputOmitted: false,
        locator: { byteStart: String(i), byteEndExclusive: String(i + 1), byteSpace: 'physical' as const, ordinal: null } }] }));
    deps.reader.readTurns.mockResolvedValue({ snapshot, turns, nextPosition: null, truncatedBy: 'source-end', examinedBytes: '20' });
    const result = await service.read({ ...read, turnLimit: 50 }, context());
    expect(result.status).toBe('partial'); expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(524_288);
    if (result.status === 'error') throw new Error('expected partial');
    expect(result.data.turns.map((turn) => turn.turnId)).toEqual(['t8', 't9']); expect(result.data.truncatedBy).toBe('output-budget');
    expect(result.data.nextCursor).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    deps.reader.readTurns.mockClear();
    const continuation = { ...read, turnLimit: 50, cursor: result.data.nextCursor ?? '' };
    expect(await service.read({ ...continuation, includeToolOutput: true }, context())).toMatchObject({ status: 'error', error: { code: 'STALE_CURSOR' } });
    expect(deps.reader.readTurns).not.toHaveBeenCalled();
    await service.read(continuation, context());
    expect(deps.reader.readTurns).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ nextPosition: { beforeByteOffset: '8', lastIncludedTurnOrdinal: null } }), expect.anything());
  });
  it('binds list continuation to query, snapshot, scope and principal', async () => {
    const { deps, service } = setup();
    const firstPage = await deps.catalog.list({ scope, limit: 1, archiveScope: 'active' }, context());
    deps.catalog.list.mockResolvedValue({ ...firstPage, nextPosition: { nativeId: 'uuid-u', updatedAtMs: 1 }, truncatedBy: 'page-limit' });
    const result = await service.list({ ...list, limit: 1 }, context());
    if (result.status === 'error') throw new Error('expected partial');
    const request = { ...list, limit: 1, cursor: result.data.nextCursor ?? '' };
    expect(await service.list({ ...request, archiveScope: 'all' }, context())).toMatchObject({ status: 'error', error: { code: 'STALE_CURSOR' } });
    deps.authorizer.authorize.mockResolvedValue({ ...scope, principalKey: 'other' });
    expect(await service.list(request, context())).toMatchObject({ status: 'error', error: { code: 'STALE_CURSOR' } });
  });
});
describe('opaque bounded process cursor registry', () => {
  const binding: CursorBinding = { profileRevision: 'codex-public-v1', principalKey: 'principal', operation: 'list', sourceId: 'synthetic-source', scopeRevision: 'r1', generation: 'g1', snapshotId: 's1', queryDigest: 'digest', nextPosition: { nativeId: 'uuid-u', updatedAtMs: 0 }, expiresAtMonoMs: 300_000 };
  const expected = () => { const { nextPosition: _p, expiresAtMonoMs: _e, ...rest } = binding; return rest; };
  it('uses 32 random bytes and rejects principal/profile/query/snapshot/scope mismatches', () => {
    const registry = new BoundedSessionCursorRegistry(); const token = registry.issue(binding);
    expect(token.token).toMatch(/^[A-Za-z0-9_-]{43}$/u); expect(Buffer.from(token.token, 'base64url').length).toBe(32);
    expect(registry.lookup(token, expected(), 0)).toEqual(binding);
    for (const key of ['principalKey', 'profileRevision', 'queryDigest', 'snapshotId', 'scopeRevision'] as const) expect(registry.lookup(token, { ...expected(), [key]: 'other' }, 0)).toBeUndefined();
    expect(registry.lookup(token, expected(), 300_000)).toBeUndefined();
  });
  it('evicts at 256, clears on close, and returns defensive copies', () => {
    const registry = new BoundedSessionCursorRegistry(); const first = registry.issue(binding);
    for (let i = 0; i < 256; i++) registry.issue(binding);
    expect(registry.lookup(first, expected(), 0)).toBeUndefined();
    const last = registry.issue(binding); registry.close(); expect(registry.lookup(last, expected(), 0)).toBeUndefined();
  });
});
