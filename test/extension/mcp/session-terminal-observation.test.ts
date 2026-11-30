import { describe, expect, it, vi } from 'vitest';
import { McpReadOnlyServer, type McpReadOnlyToolSettlement } from '../../../src/extension/mcp/read-only-server';
import { createMcpSessionHandlers } from '../../../packages/mcp-server/src/mcp-session-tools';
import type { SessionCatalogService, SessionListRequest } from '../../../packages/mcp-server/src/contracts/session-catalog';

const args: SessionListRequest = { schema: 'jsonlview.session-list.request.v1', requestId: 'synthetic-list', sourceId: 'synthetic' };
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
function call(server: McpReadOnlyServer, id: number, argumentsValue: unknown = args) {
  return server.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'jsonlview_list_threads', arguments: argumentsValue, _meta: meta } }));
}
function setup(budgetMs: number, maxQueuedRequests = 1) {
  let release!: () => void;
  const list = vi.fn(() => new Promise<Awaited<ReturnType<SessionCatalogService['list']>>>(resolve => {
    release = () => resolve({ schema: 'jsonlview.session-list.result.v1', requestId: 'synthetic-list', status: 'error', data: null,
      error: { code: 'SOURCE_UNAVAILABLE', message: 'not disclosed', retryable: false } });
  }));
  const service: SessionCatalogService = { list, read: vi.fn() };
  const events: McpReadOnlyToolSettlement[] = [];
  let active = 0;
  const server = new McpReadOnlyServer({ ...createMcpSessionHandlers(service), transport: { sendLine() {}, onLine: () => () => {} },
    maxConcurrency: 1, maxQueuedRequests, budgetMs, onToolSettlement: event => events.push(event),
    onActivity: running => { active = running; } });
  server.start();
  return { server, list, events, release: () => release(), active: () => active };
}

describe('canonical session terminal settlement', () => {
  it('encodes queue-full and total-deadline failures as domain results and observes each final outcome once', async () => {
    const f = setup(30);
    const active = call(f.server, 1); const queued = call(f.server, 2);
    const busy = JSON.parse((await call(f.server, 3))!);
    expect(busy).not.toHaveProperty('error');
    expect(busy.result).toMatchObject({ isError: true, structuredContent: { status: 'error', data: null, error: { code: 'SERVER_BUSY' } } });
    const lines = await Promise.all([active, queued]);
    for (const line of lines) expect(JSON.parse(line!).result.structuredContent.error.code).toBe('BUDGET_EXCEEDED');
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.events.map(event => event.errorCode).sort()).toEqual(['BUDGET_EXCEEDED', 'BUDGET_EXCEEDED', 'SERVER_BUSY']);
    expect(f.events.every(event => event.status === 'failed' && event.bytesReturned > 0)).toBe(true);
    expect(f.events.filter(event => event.errorCode === 'BUDGET_EXCEEDED').every(event => event.durationMs >= 20)).toBe(true);
    f.release(); await vi.waitFor(() => expect(f.active()).toBe(0));
    expect(f.events).toHaveLength(3); // Late provider failure cannot replace the finalized deadline outcome.
    for (const [index, status] of (['complete', 'partial'] as const).entries()) {
      f.list.mockResolvedValueOnce({ schema: 'jsonlview.session-list.result.v1', requestId: args.requestId, status, error: null,
        data: { snapshot: { providerId: 'codex', sourceId: 'synthetic', generation: 'synthetic', snapshotId: 'synthetic',
          storageKind: 'metadata-only', byteSpace: 'none', observedSizeBytes: '0', observedAtMs: 0, consistency: 'observed-metadata' },
        items: [], nextCursor: status === 'partial' ? 's'.repeat(43) : null,
        coverage: { examinedEntries: 0, returnedEntries: 0, truncatedBy: status === 'partial' ? 'scan-budget' : 'none' } } });
      const recovered = JSON.parse((await call(f.server, 4 + index))!);
      expect(recovered.result.structuredContent.status).toBe(status);
      expect(f.events.at(-1)).toMatchObject({ status, errorCode: null });
    }
    f.server.stop(); await f.server.whenStopped();
    expect(f.events).toHaveLength(5);
  });

  it('observes queued and running cancellation as suppressed once-only outcomes while retaining the real active slot', async () => {
    const f = setup(1000, 1);
    const active = call(f.server, 1); const queued = call(f.server, 2);
    for (const requestId of [2, 1]) await f.server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }));
    expect(await queued).toBeUndefined(); expect(await active).toBeUndefined();
    expect(f.events).toHaveLength(2);
    expect(f.events.every(event => event.status === 'cancelled' && event.errorCode === 'CANCELLED' && event.bytesReturned === 0)).toBe(true);
    f.server.stop(); let settled = false; const stop = f.server.whenStopped().then(() => { settled = true; });
    await Promise.resolve(); expect(settled).toBe(false);
    f.release(); await stop; expect(f.events).toHaveLength(2);
  });

  it('sanitizes forged domain request IDs through real framing without invoking the service', async () => {
    const f = setup(1000);
    const line = await call(f.server, 1, { ...args, requestId: 'x'.repeat(4096) });
    const result = JSON.parse(line!).result.structuredContent;
    expect(result).toMatchObject({ requestId: 'invalid-request', status: 'error', error: { code: 'INVALID_ARGUMENT' } });
    expect(result.requestId.length).toBeLessThanOrEqual(128); expect(f.list).not.toHaveBeenCalled();
    expect(f.events).toMatchObject([{ status: 'failed', errorCode: 'INVALID_ARGUMENT' }]);
    f.server.stop(); await f.server.whenStopped();
  });
});
