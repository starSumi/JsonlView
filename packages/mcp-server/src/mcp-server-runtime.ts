import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { DatabaseSync } from 'node:sqlite';
import { createMcpRustQueryHandler, RustQueryBridge } from './rust-query-bridge.js';
import { createMcpStdioTransport } from './mcp-stdio-transport.js';
import { McpReadOnlyServer } from './mcp-read-only-server.js';
import { MCP_QUERY_GUIDE } from './mcp-query-guide.js';
import { createMcpTrajectoryHandlers } from './mcp-trajectory-tools.js';
import type { McpServerLimits } from './mcp-server-config.js';
import { createMcpSessionHandlers } from './mcp-session-tools.js';
import { createProcessSessionCatalog, type McpSessionSourceGrant } from './mcp-session-grants.js';
import type { AcquireMetadataPathLease } from './session-catalog/infrastructure/metadata-path-lease.js';
import { createPortableRawRecordIndex } from './portable-raw-record-index.js';
import { createTrajectoryPositionIndex } from './trajectory-position-index.js';
import { pinStdioFileGrant } from './stdio-file-grant.js';
import { createMcpProfileRead, MCP_PROFILE_READ_TOOL, type McpClaudeProfileSourceGrant, type McpProfileSourceGrant } from './mcp-profile-read.js';
import { isMcpReadProfileId } from './profiles/mcp-visible-text.js';
import { createCliRawIndexOpener } from './cli-raw-index-storage.js';

export interface McpServerSource {
  readonly sourceId: string;
  readonly sourcePath: string;
}

export interface CreateMcpServerOptions {
  readonly sources: readonly McpServerSource[];
  /** Explicit process-launch directory capabilities; never inferred from files or cwd. */
  readonly sessionSources?: readonly McpSessionSourceGrant[];
  readonly claudeProfileSources?: readonly McpClaudeProfileSourceGrant[];
  readonly profileSources?: readonly McpProfileSourceGrant[];
  readonly acquireMetadataLease?: AcquireMetadataPathLease;
  readonly openRawRecordIndexDatabase?: () => DatabaseSync;
  readonly input: Readable;
  readonly output: Writable;
  readonly limits?: Partial<McpServerLimits>;
}

export const DEFAULT_MCP_SERVER_LIMITS: McpServerLimits = Object.freeze({ budgetMs: 3_000, maxConcurrency: 2 });

/** Build the standalone package's portable stdio runtime from explicit process-launch grants. */
export function createMcpServer(options: CreateMcpServerOptions): Promise<McpReadOnlyServer> {
  return createServer(options);
}

export function createMcpCliServer(options: Omit<CreateMcpServerOptions, 'openRawRecordIndexDatabase'>, rawIndexDirectory: string | undefined): Promise<McpReadOnlyServer> {
  return createServer(options, rawIndexDirectory);
}

async function createServer(options: CreateMcpServerOptions, rawIndexDirectory?: string): Promise<McpReadOnlyServer> {
  const limits = normalizeLimits(options.limits);
  const sessionSources = options.sessionSources ?? [];
  const claudeProfileSources = options.claudeProfileSources ?? [];
  const declaredProfileSources = options.profileSources ?? [];
  if (!Array.isArray(claudeProfileSources) || !Array.isArray(declaredProfileSources)
    || claudeProfileSources.length + declaredProfileSources.length > 16
    || claudeProfileSources.some((source) => !isRecord(source) || !isSourceId(source.sourceId))
    || declaredProfileSources.some((source) => !isRecord(source) || !isSourceId(source.sourceId) || !isMcpReadProfileId(source.profileId))) {
    throw new TypeError('Register up to 16 profile sources with supported profiles and valid opaque source IDs.');
  }
  const profileSources: McpProfileSourceGrant[] = [...declaredProfileSources, ...claudeProfileSources.map(({ sourceId, sourcePath }) =>
    ({ sourceId, sourcePath, profileId: 'claude-code-session' as const }))];
  if (options.sources.length === 0 && sessionSources.length === 0 && profileSources.length === 0) {
    throw new TypeError('At least one source must be explicitly registered.');
  }
  const sources = options.sources.length === 0 ? [] : await canonicalizeSources(options.sources);
  const sourceIds = new Set([...sources, ...sessionSources].map((source) => source.sourceId));
  if (sourceIds.size !== sources.length + sessionSources.length) {
    throw new TypeError('Source IDs must be unique across file and session grants.');
  }
  for (const profile of profileSources) {
    if (sourceIds.has(profile.sourceId)) throw new TypeError('Source IDs must be unique across grant types.');
    sourceIds.add(profile.sourceId);
  }
  const streamsClosed = () => options.input.destroyed || options.input.readableEnded || options.output.destroyed || options.output.writableEnded;
  if (streamsClosed()) throw new TypeError('MCP stdio streams must be open.');
  const paths = new Map(sources.map(({ sourceId, grant }) => [sourceId, grant.path]));
  const grants = new Map(sources.map(({ sourceId, grant }) => [sourceId, grant]));
  const roots = [...new Set(sources.map(({ grant }) => grant.root))];
  const authorizedPath = (sourceId: string) => grants.get(sourceId)?.current();
  const bridge = new RustQueryBridge({ allowedRoots: roots });
  let profileRead: Awaited<ReturnType<typeof createMcpProfileRead>> | undefined;
  const openDatabase = options.openRawRecordIndexDatabase ?? (sessionSources.length === 0
    ? createCliRawIndexOpener(rawIndexDirectory, () => [...paths.values(), ...(profileRead?.canonicalPaths ?? [])]) : undefined);
  const recordIndex = sources.length === 0 ? undefined : createPortableRawRecordIndex(openDatabase === undefined
    ? undefined : { openDatabase, authorizedPath });
  const positionIndex = createTrajectoryPositionIndex();
  const legacy = createMcpTrajectoryHandlers({
    sources: paths,
    allowedRoots: roots,
    positionIndex,
    authorization: (sourceId) => {
      const path = authorizedPath(sourceId);
      return path === undefined ? undefined : { path, epoch: 0 };
    },
    legacyQuery: createMcpRustQueryHandler(bridge, paths, { preferPortable: true,
      isSourceAuthorized: (sourceId, path) => authorizedPath(sourceId) === path,
      ...(recordIndex === undefined ? {} : { portableRawOrdinalLocator: recordIndex.locate, portableRawOrdinalObserver: recordIndex.observe }) }),
  });
  let catalog: ReturnType<typeof createProcessSessionCatalog> | undefined;
  const dispose = async () => {
    positionIndex.close();
    recordIndex?.close();
    try { await profileRead?.close(); } finally { await catalog?.close(); }
  };
  try {
    catalog = sessionSources.length === 0 ? undefined : createProcessSessionCatalog(sessionSources, {
      ...(options.acquireMetadataLease ? { acquireMetadataLease: options.acquireMetadataLease } : {}),
    });
    const sessions = catalog === undefined ? undefined : createMcpSessionHandlers(catalog.service);
    if (profileSources.length !== 0) profileRead = await createMcpProfileRead(profileSources);
    if (streamsClosed()) throw new TypeError('MCP stdio streams must be open.');
    let server: McpReadOnlyServer | undefined;
    const transport = createMcpStdioTransport(options.input, options.output, () => server?.stop());
    server = new McpReadOnlyServer({
      ...(sources.length === 0 ? {} : legacy),
      staticResources: [MCP_QUERY_GUIDE],
      tools: [...(sources.length === 0 ? [] : legacy.tools ?? []), ...(sessions?.tools ?? []),
        ...(profileRead === undefined ? [] : [MCP_PROFILE_READ_TOOL])],
      ...(sessions?.toolErrorResult === undefined ? {} : { toolErrorResult: sessions.toolErrorResult }),
      query: (request) => {
        if (profileRead && request.toolName === MCP_PROFILE_READ_TOOL.name) return profileRead.query(request);
        if (sessions?.tools?.some((tool) => tool.name === request.toolName)) return sessions.query(request);
        return legacy.query!(request);
      },
      transport,
      ...(sessions === undefined && profileRead === undefined ? { allowedSourceIds: [...paths.keys()] } : {}),
      onStop: dispose,
      cancellationMode: 'cooperative',
      budgetMs: limits.budgetMs,
      maxConcurrency: limits.maxConcurrency,
      maxQueuedRequests: 8,
    });
    return server;
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}

async function canonicalizeSources(sources: readonly McpServerSource[]): Promise<{
  sourceId: string; grant: NonNullable<ReturnType<typeof pinStdioFileGrant>>;
}[]> {
  if (!Array.isArray(sources) || sources.length === 0 || sources.length > 64) {
    throw new TypeError('At least one and no more than 64 sources must be explicitly registered.');
  }
  const seen = new Set<string>();
  const result: { sourceId: string; grant: NonNullable<ReturnType<typeof pinStdioFileGrant>> }[] = [];
  for (const source of sources) {
    if (!isRecord(source) || !isSourceId(source.sourceId) || typeof source.sourcePath !== 'string'
      || source.sourcePath.length === 0 || !isAbsolute(source.sourcePath)) {
      throw new TypeError('Each source requires a valid source ID and absolute file path.');
    }
    if (seen.has(source.sourceId)) throw new TypeError('Source IDs must be unique.');
    seen.add(source.sourceId);
    const canonicalPath = await realpath(source.sourcePath);
    const grant = pinStdioFileGrant(canonicalPath);
    if (grant === undefined) throw new TypeError('Each registered source must resolve to a regular file.');
    result.push({ sourceId: source.sourceId, grant });
  }
  return result;
}

function normalizeLimits(limits: CreateMcpServerOptions['limits']): McpServerLimits {
  const budgetMs = limits?.budgetMs ?? DEFAULT_MCP_SERVER_LIMITS.budgetMs;
  const maxConcurrency = limits?.maxConcurrency ?? DEFAULT_MCP_SERVER_LIMITS.maxConcurrency;
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > 60_000) {
    throw new TypeError('budgetMs must be an integer from 1 through 60000.');
  }
  if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) {
    throw new TypeError('maxConcurrency must be an integer from 1 through 8.');
  }
  return { budgetMs, maxConcurrency };
}

export function isSourceId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
