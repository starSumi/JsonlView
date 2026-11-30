import { randomUUID } from 'node:crypto';
import type { AuthorizedSource, ContentLevel, SourceAuthorizer, SessionListRequest, SessionListResult, ReadThreadRequest, ReadThreadResult } from '../../../packages/mcp-server/src/contracts/session-catalog.js';
import { SESSION_CONTENT_LEVELS } from '../../../packages/mcp-server/src/mcp-session-grants.js';
import { createMcpSessionHandlers, MCP_SESSION_TOOLS } from '../../../packages/mcp-server/src/mcp-session-tools.js';
import { createSessionCatalogService } from '../../../packages/mcp-server/src/session-catalog/application/session-catalog-service.js';
import { SessionDomainError } from '../../../packages/mcp-server/src/session-catalog/application/errors.js';
import { createCodexSessionAdapter } from '../../../packages/mcp-server/src/session-catalog/infrastructure/codex-session-adapter.js';
import type { AcquireMetadataPathLease } from '../../../packages/mcp-server/src/session-catalog/infrastructure/metadata-path-lease.js';
import { McpReadOnlyServer, MCP_READ_ONLY_PROTOCOL_VERSIONS, type McpLineTransport, type McpReadOnlyToolSettlement } from './read-only-server';
import type { OpsStore } from './ops-store';

export interface RegisteredSessionSource { readonly sourceId: string; readonly rootPath: string; readonly metadataPath: string }
interface HostGrant { readonly source: RegisteredSessionSource; readonly scope: AuthorizedSource }
export interface HostSessionMcpOptions {
  readonly sources: () => readonly RegisteredSessionSource[];
  readonly isTrusted: () => boolean;
  readonly observations: OpsStore;
  readonly acquireMetadataLease?: AcquireMetadataPathLease;
}

/** Host registrations and process-launch grants have distinct authorization owners. */
export class HostSessionMcpController {
  private readonly grants = new Map<string, HostGrant>();
  private readonly principalKey = randomUUID();
  private readonly runtimes = new Set<McpReadOnlyServer>();
  private disposed = false;
  private disposal: Promise<void> | undefined;
  private epoch = 0;
  private loopback: McpReadOnlyServer | undefined;
  private readonly options: HostSessionMcpOptions;
  constructor(options: HostSessionMcpOptions) { this.options = options; }

  get revision(): number { return this.epoch; }

  grantedSources(): readonly { sourceId: string; contentLevel: ContentLevel }[] {
    return [...this.grants.values()].filter(grant => this.current(grant)).map(grant => ({ sourceId: grant.scope.sourceId, contentLevel: grant.scope.contentLevel }));
  }

  async grant(sourceId: string, contentLevel: ContentLevel): Promise<boolean> {
    if (this.disposed || !this.options.isTrusted() || !SESSION_CONTENT_LEVELS.includes(contentLevel)) return false;
    const source = this.options.sources().find(candidate => candidate.sourceId === sourceId);
    if (!source) return false;
    const expectedEpoch = this.epoch + 1;
    await this.revoke(sourceId);
    if (this.disposed || expectedEpoch !== this.epoch || !this.options.isTrusted()
      || !this.options.sources().some(candidate => candidate.sourceId === sourceId && candidate.rootPath === source.rootPath && candidate.metadataPath === source.metadataPath)) return false;
    this.grants.set(sourceId, { source: { ...source }, scope: { providerId: 'codex', sourceId, contentLevel,
      principalKey: this.principalKey, scopeRevision: randomUUID(), resolverKey: randomUUID() } });
    return true;
  }

  async revoke(sourceId?: string): Promise<void> {
    this.epoch++;
    if (sourceId === undefined) this.grants.clear();
    else this.grants.delete(sourceId);
    // Every runtime was constructed against a fixed grant set; stop invalidates its cursors.
    const servers = [...this.runtimes];
    for (const server of servers) server.stop();
    this.loopback = undefined;
    try { await Promise.all(servers.map(server => server.whenStopped())); }
    catch (error) { this.options.observations.markUnknown(); throw error; }
  }

  private current(grant: HostGrant): boolean {
    if (this.disposed || !this.options.isTrusted() || this.grants.get(grant.scope.sourceId) !== grant) return false;
    return this.options.sources().some(source => source.sourceId === grant.source.sourceId
      && source.rootPath === grant.source.rootPath && source.metadataPath === grant.source.metadataPath);
  }

  start(transport: McpLineTransport): McpReadOnlyServer {
    const admitted = [...this.grants.values()].filter(grant => this.current(grant));
    if (admitted.length === 0) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    if (this.runtimes.size !== 0) throw new SessionDomainError('SERVER_BUSY');
    const authorizer: SourceAuthorizer = {
      authorize: async (request) => {
        const grant = admitted.find(item => item.scope.sourceId === request.sourceId);
        if (!grant || !this.current(grant) || SESSION_CONTENT_LEVELS.indexOf(grant.scope.contentLevel)
          < SESSION_CONTENT_LEVELS.indexOf(request.requiredContentLevel)) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
        return grant.scope;
      },
      validate: async (scope) => admitted.some(grant => grant.scope === scope && this.current(grant)),
    };
    const adapter = createCodexSessionAdapter(admitted.map(grant => ({ ...grant.source, resolverKey: grant.scope.resolverKey })),
      { ...(this.options.acquireMetadataLease ? { acquireMetadataLease: this.options.acquireMetadataLease } : {}) });
    const service = createSessionCatalogService({ authorizer, ...adapter });
    const handlers = createMcpSessionHandlers(service);
    let server: McpReadOnlyServer;
    let health: 'ready' | 'degraded' = 'ready';
    let stopped = false;
    let active = 0; let queued = 0;
    const currentState = () => stopped ? 'stopped' : server.started ? health : 'stopping';
    const observe = (runtimeState: 'ready' | 'degraded' | 'stopping' | 'stopped') => {
      try {
      const currentGrants = this.grantedSources();
      this.options.observations.observeRuntime({
      lifecycleOwner: 'extension-host', runtimeState, transport: 'none', protocolVersions: [...MCP_READ_ONLY_PROTOCOL_VERSIONS],
      toolNames: MCP_SESSION_TOOLS.map(tool => tool.name), limits: { maxConcurrency: 2, maxQueuedRequests: 8, budgetMs: 3000,
        maxInputLineBytes: 1048576, maxResponseBytes: 4194304, maxToolArgumentBytes: 32768 },
      sourceGrants: { count: currentGrants.length, contentEnabledCount: currentGrants.filter(grant => grant.contentLevel === 'content').length,
        pathDisclosure: 'never' }, active, queued }); } catch { /* Observation cannot affect requests or stop settlement. */ }
    };
    server = new McpReadOnlyServer({ ...handlers, transport, cancellationMode: 'cooperative',
      onActivity: (running, waiting) => { active = running; queued = waiting; observe(currentState()); },
      onToolSettlement: (event: McpReadOnlyToolSettlement) => {
        if (event.errorCode === 'SOURCE_UNAVAILABLE' || event.errorCode === 'SOURCE_CHANGED'
          || event.errorCode === 'UNSUPPORTED_PROVIDER' || event.errorCode === 'INTERNAL'
          || event.errorCode === 'BUDGET_EXCEEDED' || event.errorCode === 'SERVER_BUSY') health = 'degraded';
        else if (event.status === 'complete' || event.status === 'partial') health = 'ready';
        // A terminal wire outcome owns telemetry; late handler work cannot change health or counters.
        observe(currentState());
        try { this.options.observations.recordEvent(event); } catch { /* Fixed telemetry is optional. */ }
      },
      onStop: async () => {
        try { service.close(); await adapter.close(); }
        finally { this.runtimes.delete(server); if (this.loopback === server) this.loopback = undefined; stopped = true; active = 0; queued = 0; observe('stopped'); }
      },
    });
    this.runtimes.add(server);
    server.start();
    observe('ready');
    return server;
  }

  async list(request: SessionListRequest, signal?: AbortSignal): Promise<SessionListResult> {
    return this.call('jsonlview_list_threads', request, signal) as Promise<SessionListResult>;
  }

  async read(request: ReadThreadRequest, signal?: AbortSignal): Promise<ReadThreadResult> {
    return this.call('jsonlview_read_thread', request, signal) as Promise<ReadThreadResult>;
  }

  private async call(toolName: 'jsonlview_list_threads' | 'jsonlview_read_thread', request: SessionListRequest | ReadThreadRequest, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new SessionDomainError('CANCELLED');
    if (!this.options.isTrusted() || this.disposed) { await this.revoke(); throw new SessionDomainError('SOURCE_NOT_AUTHORIZED'); }
    const epoch = this.epoch;
    // A local request enters the same framing, validation, queue, deadline and handler as stdio.
    this.loopback ??= this.start({ sendLine() {}, onLine: () => () => {} });
    if (signal?.aborted) throw new SessionDomainError('CANCELLED');
    const server = this.loopback;
    const id = randomUUID();
    const cancel = () => {
      // Cancellation belongs to this exact RPC and runtime, including while queued.
      // The canonical server retains a running slot until the real handler settles.
      void server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } }))
        .catch(() => undefined); // A concurrent stop has already cancelled this runtime.
    };
    let response: string | undefined;
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      response = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: {
        name: toolName, arguments: request, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
      } }));
    } finally { signal?.removeEventListener('abort', cancel); }
    if (signal?.aborted) throw new SessionDomainError('CANCELLED');
    const sourceId = 'sourceId' in request ? request.sourceId : request.session.sourceId;
    const grant = this.grants.get(sourceId);
    if (this.disposed || epoch !== this.epoch || !grant || !this.current(grant)) {
      if (!this.options.isTrusted() || (grant !== undefined && !this.current(grant))) await this.revoke();
      throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    }
    const decoded = response === undefined ? undefined : JSON.parse(response) as { result?: { structuredContent?: unknown } };
    if (decoded?.result?.structuredContent === undefined) throw new SessionDomainError('SOURCE_UNAVAILABLE');
    return decoded.result.structuredContent;
  }

  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal;
    this.disposed = true;
    this.disposal = this.revoke().then(() => { this.runtimes.clear(); });
    return this.disposal;
  }
}
