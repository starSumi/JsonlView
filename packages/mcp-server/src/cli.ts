#!/usr/bin/env node
import { createMcpCliServer, isSourceId, type McpServerSource } from './mcp-server-runtime.js';
import { SESSION_CONTENT_LEVELS, type McpSessionSourceGrant } from './mcp-session-grants.js';
import { fileURLToPath } from 'node:url';
import { createMetadataPathLeaseFactory } from './session-catalog/infrastructure/metadata-path-lease.js';
import type { McpProfileSourceGrant } from './mcp-profile-read.js';
import { isMcpReadProfileId, MCP_READ_PROFILE_IDS } from './profiles/mcp-visible-text.js';

interface CliOptions {
  readonly help: boolean;
  readonly sources: readonly McpServerSource[];
  readonly sessionSources?: readonly McpSessionSourceGrant[];
  readonly profileSources?: readonly McpProfileSourceGrant[];
  readonly budgetMs?: number;
  readonly maxConcurrency?: number;
}

export function parseMcpCliArgs(args: readonly string[]): CliOptions {
  const sources: McpServerSource[] = [];
  const sessionSources: McpSessionSourceGrant[] = [];
  const profileSources: McpProfileSourceGrant[] = [];
  let budgetMs: number | undefined;
  let maxConcurrency: number | undefined;
  let help = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--help' || arg === '-h') { help = true; continue; }
    if (arg === '--source' || arg === '--claude-profile-source' || arg === '--profile-source') {
      const profileId = arg === '--profile-source' ? args[++index] : 'claude-code-session';
      if (!isMcpReadProfileId(profileId)) throw new TypeError('--profile-source requires a supported profile ID.');
      const value = args[++index];
      const separator = value?.indexOf('=') ?? -1;
      if (value === undefined || separator < 1) throw new TypeError(`Each ${arg} must use <id>=<absolute-file-path>.`);
      const sourceId = value.slice(0, separator);
      const sourcePath = value.slice(separator + 1);
      if (!isSourceId(sourceId) || sourcePath.length === 0) throw new TypeError(`Each ${arg} must use a valid opaque ID and absolute file path.`);
      if (arg === '--source') sources.push({ sourceId, sourcePath });
      else profileSources.push({ sourceId, sourcePath, profileId });
      continue;
    }
    if (arg === '--budget-ms') {
      if (budgetMs !== undefined) throw new TypeError('--budget-ms may only be supplied once.');
      budgetMs = parseBoundedInteger(args[++index], '--budget-ms', 1, 60_000);
      continue;
    }
    if (arg === '--session-source') {
      const sourceId = args[++index];
      const contentLevel = args[++index];
      const rootPath = args[++index];
      if (!sourceId || sourceId.length > 128 || !isSourceId(sourceId) || !SESSION_CONTENT_LEVELS.includes(contentLevel as McpSessionSourceGrant['contentLevel']) || !rootPath) {
        throw new TypeError('--session-source requires <opaque-id> <metadata|metadata-with-title|content> <absolute-codex-root>.');
      }
      sessionSources.push({ sourceId, contentLevel: contentLevel as McpSessionSourceGrant['contentLevel'], rootPath });
      continue;
    }
    if (arg === '--max-concurrency') {
      if (maxConcurrency !== undefined) throw new TypeError('--max-concurrency may only be supplied once.');
      maxConcurrency = parseBoundedInteger(args[++index], '--max-concurrency', 1, 8);
      continue;
    }
    throw new TypeError('Unknown command-line option. Use --help for usage.');
  }
  if (help) return { help, sources: [] };
  const allGrants = [...sources, ...sessionSources, ...profileSources];
  if (sources.length > 64 || sessionSources.length > 16 || profileSources.length > 16 || allGrants.length === 0) {
    throw new TypeError('Register at least one source (up to 64 file, 16 session, and 16 profile sources).');
  }
  if (new Set(allGrants.map(({ sourceId }) => sourceId)).size !== allGrants.length) throw new TypeError('Source IDs must be unique.');
  return { help, sources, ...(sessionSources.length === 0 ? {} : { sessionSources }),
    ...(profileSources.length === 0 ? {} : { profileSources }),
    ...(budgetMs === undefined ? {} : { budgetMs }), ...(maxConcurrency === undefined ? {} : { maxConcurrency }) };
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseMcpCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`JsonlView MCP CLI configuration is invalid: ${safeMessage(error)}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`Usage: jsonlview-mcp [--source <opaque-id>=<absolute-file-path>] [--session-source <opaque-id> <metadata|metadata-with-title|content> <absolute-codex-root>] [--profile-source <profile-id> <opaque-id>=<absolute-jsonl-file>] [--claude-profile-source <opaque-id>=<absolute-jsonl-file>] [--budget-ms 1..60000] [--max-concurrency 1..8]\nGrants last only for this process. Codex session grants support only state_5.sqlite and contained rollouts; unsafe active/WAL stores fail closed. Exact-file profiles: ${MCP_READ_PROFILE_IDS.join(', ')}. No default directory is scanned.\n`);
    process.stdout.write('Optional raw index: set JSONLVIEW_MCP_RAW_INDEX_DIR to a dedicated, existing private directory on supported local Linux storage.\n');
    return;
  }
  try {
    const server = await createMcpCliServer({
      sources: options.sources,
      ...(options.sessionSources === undefined ? {} : { sessionSources: options.sessionSources }),
      ...(options.profileSources === undefined ? {} : { profileSources: options.profileSources }),
      acquireMetadataLease: createMetadataPathLeaseFactory(fileURLToPath(new URL('./native/jsonl_core.win32-x64-msvc.node', import.meta.url))),
      input: process.stdin,
      output: process.stdout,
      limits: { ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }), ...(options.maxConcurrency === undefined ? {} : { maxConcurrency: options.maxConcurrency }) },
    }, process.env.JSONLVIEW_MCP_RAW_INDEX_DIR);
    process.once('SIGINT', () => stopForSignal(server, 'SIGINT'));
    process.once('SIGTERM', () => stopForSignal(server, 'SIGTERM'));
    server.start();
  } catch (error) {
    // Filesystem exceptions may include the supplied path, so keep start failures fixed-schema.
    process.stderr.write('JsonlView MCP CLI could not start: source registration failed.\n');
    process.exitCode = 2;
  }
}

function stopForSignal(server: Awaited<ReturnType<typeof createMcpCliServer>>, signal: 'SIGINT' | 'SIGTERM'): void {
  server.stop();
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  process.stdin.destroy();
  process.stdout.end();
}

function parseBoundedInteger(raw: string | undefined, name: string, minimum: number, maximum: number): number {
  if (raw === undefined || !/^(?:0|[1-9][0-9]*)$/u.test(raw)) throw new TypeError(`${name} must be a decimal integer from ${minimum} through ${maximum}.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new TypeError(`${name} must be a decimal integer from ${minimum} through ${maximum}.`);
  return value;
}

function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'invalid arguments';
  // Filesystem exceptions can contain absolute paths; keep diagnostics path-free.
  return error.name === 'TypeError' ? error.message : 'source registration failed';
}

void main();
