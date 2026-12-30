import { resolve } from 'node:path';
import { dirname } from 'node:path';
import { loadRustQueryBridge, createMcpRustQueryHandler } from '../packages/mcp-server/src/rust-query-bridge.js';
import { createPortableRawRecordIndex } from '../packages/mcp-server/src/portable-raw-record-index.js';
import { createTrajectoryPositionIndex } from '../packages/mcp-server/src/trajectory-position-index.js';
import { createMcpProfileRead, MCP_PROFILE_READ_TOOL, type McpProfileSourceGrant } from '../packages/mcp-server/src/mcp-profile-read.js';
import { isMcpReadProfileId } from '../packages/mcp-server/src/profiles/mcp-visible-text.js';
import { MCP_QUERY_GUIDE } from '../packages/mcp-server/src/mcp-query-guide.js';
import { McpReadOnlyServer } from '@extension/mcp/read-only-server';
import { createMcpStdioTransport } from '@extension/mcp/stdio-transport';
import { parseMcpServerLimits, type McpServerLimits } from '@extension/mcp/server-config';
import { createMcpTrajectoryHandlers } from '@extension/mcp/trajectory-tools';
import { pinStdioFileGrant } from '@extension/mcp/stdio-file-grant';

function rejectProfileLaunch(): void {
  process.stderr.write('JsonlView MCP server requires a supported profile and an authorized regular source file.\n');
  process.exitCode = 2;
}

async function startProfileServer(grant: McpProfileSourceGrant, limits: McpServerLimits): Promise<void> {
  const reader = await createMcpProfileRead([grant]);
  try {
    if (process.stdin.destroyed || process.stdin.readableEnded || process.stdout.destroyed || process.stdout.writableEnded) {
      throw new Error('stdio closed before startup');
    }
    const transport = createMcpStdioTransport(process.stdin, process.stdout, () => server.stop());
    const server = new McpReadOnlyServer({
      transport,
      cancellationMode: 'cooperative',
      budgetMs: limits.budgetMs,
      maxConcurrency: limits.maxConcurrency,
      maxQueuedRequests: 8,
      staticResources: [MCP_QUERY_GUIDE],
      tools: [MCP_PROFILE_READ_TOOL],
      query: reader.query,
      onStop: reader.close,
    });
    server.start();
  } catch (error) {
    await reader.close().catch(() => undefined);
    throw error;
  }
}

const sourceId = process.env.JSONLVIEW_MCP_SOURCE_ID;
const sourcePath = process.env.JSONLVIEW_MCP_SOURCE_PATH;
const profileId = process.env.JSONLVIEW_MCP_PROFILE;
if (sourceId === undefined || sourceId.length === 0 || sourcePath === undefined || sourcePath.length === 0) {
  process.stderr.write('JsonlView MCP server requires JSONLVIEW_MCP_SOURCE_ID and JSONLVIEW_MCP_SOURCE_PATH.\n');
  process.exitCode = 2;
} else {
  let limits: McpServerLimits | undefined;
  try {
    limits = parseMcpServerLimits(process.env);
  } catch (error) {
    process.stderr.write(`JsonlView MCP server configuration is invalid: ${error instanceof Error ? error.message : 'invalid limits'}\n`);
    process.exitCode = 2;
  }
  if (limits !== undefined && profileId !== undefined) {
    if (isMcpReadProfileId(profileId)) {
      void startProfileServer({ sourceId, sourcePath, profileId }, limits).catch(rejectProfileLaunch);
    } else {
      rejectProfileLaunch();
    }
  } else if (limits !== undefined) {
    startRawServer(sourceId, sourcePath, limits);
  }
}

function startRawServer(sourceId: string, sourcePath: string, limits: McpServerLimits): void {
  const grant = pinStdioFileGrant(sourcePath);
  if (grant === undefined) {
    process.stderr.write('JsonlView MCP server requires an authorized regular source file at launch.\n');
    process.exitCode = 2;
    return;
  }
  const extensionRoot = process.env.JSONLVIEW_EXTENSION_PATH ?? resolve(dirname(process.argv[1] ?? process.cwd()), '..');
  const bridge = loadRustQueryBridge(extensionRoot, [grant.root]);
  const sources = new Map([[sourceId, grant.path]]);
  const authorizedPath = (id: string) => id === sourceId ? grant.current() : undefined;
  const recordIndex = createPortableRawRecordIndex();
  const positionIndex = createTrajectoryPositionIndex();
  const transport = createMcpStdioTransport(process.stdin, process.stdout, () => server.stop());
  const server = new McpReadOnlyServer({
    transport,
    cancellationMode: 'cooperative',
    budgetMs: limits.budgetMs,
    maxConcurrency: limits.maxConcurrency,
    maxQueuedRequests: 8,
    staticResources: [MCP_QUERY_GUIDE],
    onStop: () => { positionIndex.close(); recordIndex.close(); },
    ...createMcpTrajectoryHandlers({ sources, allowedRoots: [grant.root], positionIndex,
      authorization: (id) => {
        const path = authorizedPath(id);
        return path === undefined ? undefined : { path, epoch: 0 };
      },
      legacyQuery: createMcpRustQueryHandler(bridge, sources, { preferPortable: true,
        isSourceAuthorized: (id, path) => authorizedPath(id) === path,
        portableRawOrdinalLocator: recordIndex.locate, portableRawOrdinalObserver: recordIndex.observe }) }),
  });
  server.start();
}
