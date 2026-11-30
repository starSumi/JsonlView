import { existsSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  QueryExecutionPort,
  QueryExecutionUnsupportedError,
  type QueryExecutionSourceV1,
} from './contracts/query-execution-port.js';
import { isQuerySettlementDtoV1, type QueryRequestDtoV1, type QuerySettlementDtoV1, type QuerySourceIdentityV1 } from './contracts/query-dto.js';
import {
  inspectPortableRawPath,
  openPortableRawSnapshot,
  resolvePortableRawBoundary,
  type PortableRawLocatorContext,
  type PortableRawObservation,
  type PortableRawOrdinalLocator,
  type PortableRawOrdinalObserver,
} from './portable-raw-ordinal-locator.js';

export type { PortableRawOrdinalLocator } from './portable-raw-ordinal-locator.js';

export const RUST_QUERY_SCHEMA = 'jsonlview.rust-query.v1' as const;
export const RUST_QUERY_CAPABILITY = 1 << 2;
export const RUST_QUERY_MAX_LIMIT = 256;
export const RUST_QUERY_MAX_BYTES = 8 * 1024 * 1024;
export const PORTABLE_RAW_QUERY_MAX_SCAN_BYTES = 64 * 1024 * 1024;
const PORTABLE_RAW_QUERY_CHUNK_BYTES = 64 * 1024;

export interface RustQueryRequest {
  readonly sourcePath: string;
  readonly startOrdinal?: string;
  readonly limit?: number;
  readonly maxBytes?: number;
}

export interface RustQueryRecord {
  readonly ordinal: string;
  readonly startByte: string;
  readonly endByte: string;
  readonly raw: string;
}

export interface RustQueryResult {
  readonly schema: typeof RUST_QUERY_SCHEMA;
  readonly snapshot: { readonly sizeBytes: string; readonly modifiedUnixMillis: string };
  readonly records: readonly RustQueryRecord[];
  readonly nextOrdinal: string | null;
  readonly truncated: boolean;
  readonly truncationReason?: string;
}

export interface RustQueryBinding {
  readonly abiVersion: () => number;
  readonly capabilities: () => number;
  readonly queryRecords: (sourcePath: string, startOrdinal: string, limit: number, maxBytes: number) => string;
}

export interface RustQueryBridgeOptions {
  readonly binding?: RustQueryBinding;
  readonly allowedRoots?: readonly string[];
}

export class RustQueryBridge {
  private readonly binding: RustQueryBinding | undefined;
  private readonly allowedRoots: readonly string[] | undefined;

  public constructor(options: RustQueryBridgeOptions = {}) {
    this.binding = options.binding;
    this.allowedRoots = options.allowedRoots?.map((root) => canonicalizeForAuthorization(root));
  }

  public query(request: RustQueryRequest): RustQueryResult {
    const path = this.authorizePath(request.sourcePath);
    const startOrdinal = parseBoundedOrdinal(request.startOrdinal ?? '0');
    const limit = boundedInteger(request.limit ?? 100, 1, RUST_QUERY_MAX_LIMIT, 'limit');
    const maxBytes = boundedInteger(request.maxBytes ?? 1024 * 1024, 1, RUST_QUERY_MAX_BYTES, 'maxBytes');
    const binding = this.binding;
    if (binding === undefined) throw new RustQueryUnavailableError('Native Rust query capability is unavailable.');
    const raw = binding.queryRecords(path, startOrdinal, limit, maxBytes);
    return validateResult(raw, startOrdinal, limit, maxBytes);
  }

  /** Host-only authorization check shared by native and portable raw readers. */
  public authorizePath(sourcePath: string): string {
    const path = canonicalizeForAuthorization(normalizePath(sourcePath));
    this.assertAuthorized(path);
    return path;
  }

  private assertAuthorized(path: string): void {
    if (this.allowedRoots === undefined || this.allowedRoots.length === 0) return;
    const allowed = this.allowedRoots.some((root) => {
      const remainder = relative(root, path);
      return remainder === '' || (!remainder.startsWith('..') && !isAbsolute(remainder));
    });
    if (!allowed) throw new RustQueryAuthorizationError('The source path is outside the authorized roots.');
  }
}

export class RustQueryUnavailableError extends Error {
  public readonly code = 'RUST_QUERY_UNAVAILABLE' as const;
}

export class RustQueryAuthorizationError extends Error {
  public readonly code = 'RUST_QUERY_UNAUTHORIZED' as const;
}

export interface McpRustQueryHandlerOptions {
  /** Avoid the synchronous native call path when the host needs cooperative cancellation. */
  readonly preferPortable?: boolean;
  readonly isSourceAuthorized?: (sourceId: string, sourcePath: string) => boolean;
  readonly portableRawOrdinalLocator?: PortableRawOrdinalLocator;
  readonly portableRawOrdinalObserver?: PortableRawOrdinalObserver;
}

/** Adapt the same Rust data plane to the MCP tool boundary. Source IDs are
 * resolved by the host; MCP arguments never receive a filesystem path. */
export function createMcpRustQueryHandler(
  bridge: RustQueryBridge,
  sourcePaths: ReadonlyMap<string, string>,
  options: McpRustQueryHandlerOptions = {},
): (request: { readonly arguments: Readonly<Record<string, unknown>>; readonly signal: AbortSignal }) => Promise<RustQueryResult & { readonly settlement: QuerySettlementDtoV1 }> {
  let requestSequence = 0;
  const registeredPaths = new Map(sourcePaths);
  const portableGuards = new WeakMap<RustQueryResult, () => void>();
  const authorize = (sourceId: string, sourcePath: string): string => {
    if (sourcePaths.get(sourceId) !== sourcePath || options.isSourceAuthorized?.(sourceId, sourcePath) === false) {
      throw new RustQueryAuthorizationError('The source is no longer authorized for this session.');
    }
    return bridge.authorizePath(sourcePath);
  };
  const identityFor = (sourceId: string): QuerySourceIdentityV1 => ({
    sourceId,
    documentId: sourceId,
    generation: 'mcp-session',
    fingerprint: sourceFingerprint(registeredPaths.get(sourceId) ?? ''),
  });
  const port = new QueryExecutionPort((identity): QueryExecutionSourceV1 | undefined => {
    const sourcePath = sourcePaths.get(identity.sourceId);
    const registeredPath = registeredPaths.get(identity.sourceId);
    if (sourcePath === undefined || registeredPath === undefined || sourcePath !== registeredPath) return undefined;
    const expected = identityFor(identity.sourceId);
    if (identity.documentId !== expected.documentId
      || identity.generation !== expected.generation
      || identity.fingerprint !== expected.fingerprint) return undefined;
    return {
      identity: expected,
      recordPage: { getRows: async () => { throw new QueryExecutionUnsupportedError('MCP raw sources do not expose projected record pages.'); } },
      rawRecords: {
        execute: async (dto, signal) => {
          if (signal.aborted) throw new Error('MCP query was cancelled.');
          const nativeRequest = {
            sourcePath,
            startOrdinal: dto.cursor.anchorOrdinal ?? '0',
            limit: dto.budget.limit,
            maxBytes: Number(dto.budget.maxBytes),
          } satisfies RustQueryRequest;
          let result: RustQueryResult | undefined;
          let nativeFailure: unknown;
          if (!options.preferPortable && isNativeAdmission(dto)) {
            try {
              authorize(identity.sourceId, sourcePath);
              result = bridge.query(nativeRequest);
            } catch (error) {
              if (error instanceof RustQueryAuthorizationError) throw error;
              nativeFailure = error;
              // Native is an accelerator. Its absence, invalid output, or
              // bounded budget failure falls through to the portable reader.
            }
          }
          if (result === undefined) {
            const locate = options.portableRawOrdinalLocator;
            try {
              const portable = await scanPortableRawQuery(nativeRequest, signal, {
                sourceId: identity.sourceId,
                ...(locate === undefined ? {} : { locate }),
                ...(options.portableRawOrdinalObserver === undefined ? {} : { observe: options.portableRawOrdinalObserver }),
                authorize: () => authorize(identity.sourceId, sourcePath),
              });
              result = portable.result;
              portableGuards.set(result, portable.verifyPath);
            } catch (fallbackError) {
              if (fallbackError instanceof RustQueryAuthorizationError || signal.aborted) throw fallbackError;
              // Preserve a native budget diagnostic when the source cannot be
              // opened for the portable retry; this remains an explicit query
              // failure rather than a fabricated raw result.
              if (nativeFailure instanceof Error && /max-bytes|budget|limit/iu.test(nativeFailure.message)) {
                throw nativeFailure;
              }
              if (fallbackError instanceof RangeError
                || (fallbackError instanceof Error && /scan-budget|record-exceeds-max-bytes/iu.test(fallbackError.message))) {
                throw new QueryExecutionUnsupportedError(`The portable MCP raw budget is unsupported: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`);
              }
              throw fallbackError;
            }
          }
          return {
            result,
            ...(result.truncated ? {
              truncation: {
                reason: normalizeTruncationReason(result.truncationReason),
                ...(result.nextOrdinal === null ? {} : { nextOrdinal: result.nextOrdinal }),
              },
            } : {}),
          };
        },
      },
    };
  });
  return async ({ arguments: args, signal }) => {
    const sourceId = args.sourceId;
    if (typeof sourceId !== 'string') throw new Error('sourceId is required.');
    const sourcePath = sourcePaths.get(sourceId);
    if (sourcePath === undefined) throw new Error('sourceId is not authorized for this session.');
    const startOrdinal = args.startOrdinal === undefined ? '0' : String(args.startOrdinal);
    const limit = args.limit === undefined ? undefined : Number(args.limit);
    const maxBytes = args.maxBytes === undefined ? undefined : Number(args.maxBytes);
    if (args.predicate !== undefined || args.sort !== undefined || args.direction !== undefined) {
      throw new QueryExecutionUnsupportedError('The native MCP raw target does not support predicate or logical sorting.');
    }
    const requestId = `mcp-query-${++requestSequence}`;
    const dto: QueryRequestDtoV1 = {
      schema: 'jsonlview.query-dto.v1',
      version: 1,
      requestId,
      source: identityFor(sourceId),
      ast: { schema: 'jsonlview.query-ast.v1', version: 1 },
      cursor: { anchorOrdinal: startOrdinal },
      budget: {
        limit: limit ?? 100,
        maxBytes: String(maxBytes ?? 1024 * 1024),
        deadlineEpochMs: Date.now() + 60_000,
      },
      cancellation: { requestId },
    };
    const execution = await port.execute({ target: 'raw-records', dto, page: {} }, signal);
    if (signal.aborted) throw new Error('MCP query was cancelled.');
    authorize(sourceId, sourcePath);
    if (execution.target !== 'raw-records') throw new QueryExecutionUnsupportedError('MCP query resolved to a projected target.');
    if (!isQuerySettlementDtoV1(execution.settlement)) throw new Error('MCP query returned an invalid settlement.');
    const result = execution.result as RustQueryResult;
    portableGuards.get(result)?.();
    return { ...result, settlement: execution.settlement };
  };
}

function isNativeAdmission(dto: QueryRequestDtoV1): boolean {
  return dto.ast.predicate === undefined
    && dto.cursor.sort === undefined
    && dto.cursor.sortOffset === undefined
    && dto.cursor.direction !== 'backward'
    && dto.budget.limit <= RUST_QUERY_MAX_LIMIT
    && BigInt(dto.budget.maxBytes) <= BigInt(RUST_QUERY_MAX_BYTES);
}

function normalizeTruncationReason(reason: string | undefined): 'record_limit' | 'byte_limit' | 'page-limit' | 'max-bytes' {
  if (reason === 'record_limit' || reason === 'byte_limit' || reason === 'page-limit' || reason === 'max-bytes') return reason;
  return 'page-limit';
}

export function loadRustQueryBridge(extensionPath: string, allowedRoots?: readonly string[]): RustQueryBridge {
  const binding = loadRustQueryBinding(extensionPath);
  return new RustQueryBridge({ ...(binding === undefined ? {} : { binding }), ...(allowedRoots === undefined ? {} : { allowedRoots }) });
}

function loadRustQueryBinding(extensionPath: string): RustQueryBinding | undefined {
  const requireNative = createRequire(resolve(extensionPath, 'package.json'));
  const candidates = [
    resolve(extensionPath, 'native', 'jsonl-core', 'jsonl_core.win32-x64-msvc.node'),
    resolve(extensionPath, 'native', 'jsonl-core', 'jsonl_core.node'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const loaded = requireNative(candidate) as Partial<RustQueryBinding>;
      if (typeof loaded.abiVersion !== 'function' || typeof loaded.capabilities !== 'function' || typeof loaded.queryRecords !== 'function') continue;
      if (loaded.abiVersion() !== 2 || (loaded.capabilities() & RUST_QUERY_CAPABILITY) === 0) continue;
      return loaded as RustQueryBinding;
    } catch {
      // Native is an optional accelerator; callers retain an explicit unavailable state.
    }
  }
  return undefined;
}

function normalizePath(value: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) throw new RustQueryAuthorizationError('sourcePath is invalid.');
  return resolve(value);
}

function canonicalizeForAuthorization(value: string): string {
  const resolved = resolve(value);
  if (!existsSync(resolved)) return resolved;
  try {
    return realpathSync.native(resolved);
  } catch {
    throw new RustQueryAuthorizationError('The source path could not be resolved safely.');
  }
}

function sourceFingerprint(value: string): string {
  return createHash('sha256').update(canonicalizeForAuthorization(value)).digest('hex');
}

/**
 * Bounded raw JSONL fallback for MCP. It reads fixed-size chunks, preserves
 * physical byte cursors, and stops at the scan/output budgets. It is kept
 * separate from the projected RecordPage engine because MCP promises raw
 * records and offsets.
 */
export async function readPortableRustQuery(
  request: RustQueryRequest,
  signal: AbortSignal,
): Promise<RustQueryResult> {
  const portable = await scanPortableRawQuery(request, signal);
  portable.verifyPath();
  return portable.result;
}

async function scanPortableRawQuery(
  request: RustQueryRequest,
  signal: AbortSignal,
  locator?: PortableRawLocatorContext,
): Promise<{ readonly result: RustQueryResult; readonly verifyPath: () => void }> {
  const startOrdinal = BigInt(parseBoundedOrdinal(request.startOrdinal ?? '0'));
  const limit = boundedInteger(request.limit ?? 100, 1, 500, 'limit');
  const maxBytes = boundedInteger(request.maxBytes ?? 1024 * 1024, 1, 64 * 1024 * 1024, 'maxBytes');
  if (signal.aborted) throw new Error('MCP query was cancelled.');
  const path = locator?.authorize() ?? resolve(request.sourcePath);
  const beforeOpen = inspectPortableRawPath(path);
  if (beforeOpen.ino === 0n || (locator !== undefined && locator.authorize() !== path)) throw new Error('jsonl-query:source-changed');
  const file = await open(path, 'r');
  let guard: Awaited<ReturnType<typeof openPortableRawSnapshot>>;
  let observation: PortableRawObservation | undefined;
  let result: RustQueryResult;
  try {
    guard = await openPortableRawSnapshot(file, path, beforeOpen, locator, signal);
    const boundary = locator === undefined || startOrdinal === 0n ? undefined : await resolvePortableRawBoundary(
      file, path, startOrdinal, maxBytes, guard.snapshot, locator, signal,
    );
    if (boundary !== undefined) await guard.verify(file);
    if (locator !== undefined && guard.snapshot.ino !== 0n) {
      observation = locator.observe?.(locator.sourceId, guard.snapshot);
    }
    const records: RustQueryRecord[] = [];
    const chunk = Buffer.alloc(PORTABLE_RAW_QUERY_CHUNK_BYTES);
    let pending = Buffer.alloc(0);
    const scanStart = boundary?.byteOffset ?? 0n;
    let pendingStart = scanStart;
    let scannedBytes = 0n;
    let ordinal = boundary?.ordinal ?? 0n;
    let readLength = chunk.length - Number(scanStart % BigInt(chunk.length));
    let totalRawBytes = 0;
    let nextOrdinal: string | null = null;
    let truncatedReason: string | undefined;
    let done = false;
    const decoder = new TextDecoder('utf-8', { fatal: true });

    const acceptLine = (line: Buffer, lineStart: bigint, lineEnd: bigint): void => {
      if (ordinal < startOrdinal) {
        ordinal += 1n;
        return;
      }
      if (records.length >= limit) {
        nextOrdinal = ordinal.toString();
        truncatedReason = 'page-limit';
        done = true;
        return;
      }
      const byteLength = line.length;
      if (totalRawBytes + byteLength > maxBytes) {
        if (records.length === 0) throw new Error('jsonl-query:record-exceeds-max-bytes');
        nextOrdinal = ordinal.toString();
        truncatedReason = 'max-bytes';
        done = true;
        return;
      }
      let raw: string;
      try {
        raw = decoder.decode(line);
      } catch {
        throw new Error('jsonl-query:invalid-utf8');
      }
      records.push({
        ordinal: ordinal.toString(),
        startByte: lineStart.toString(),
        endByte: lineEnd.toString(),
        raw,
      });
      totalRawBytes += byteLength;
      ordinal += 1n;
    };

    while (!done) {
      if (signal.aborted) throw new Error('MCP query was cancelled.');
      const position = scanStart + scannedBytes;
      if (position >= guard.snapshot.size) {
        if (pending.length > 0) acceptLine(pending, pendingStart, pendingStart + BigInt(pending.length));
        break;
      }
      if (scannedBytes >= BigInt(PORTABLE_RAW_QUERY_MAX_SCAN_BYTES)) throw new Error('jsonl-query:scan-budget-exceeded');
      if (position > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('jsonl-query:source-offset-out-of-range');
      const remainingBudget = BigInt(PORTABLE_RAW_QUERY_MAX_SCAN_BYTES) - scannedBytes;
      const boundedReadLength = Math.min(readLength, Number(remainingBudget));
      const read = await file.read(chunk, 0, boundedReadLength, Number(position));
      readLength = chunk.length;
      if (signal.aborted) throw new Error('MCP query was cancelled.');
      if (read.bytesRead === 0) {
        if (pending.length > 0) {
          acceptLine(pending, pendingStart, pendingStart + BigInt(pending.length));
        }
        break;
      }
      const bytes = chunk.subarray(0, read.bytesRead);
      scannedBytes += BigInt(read.bytesRead);
      pending = pending.length === 0 ? Buffer.from(bytes) : Buffer.concat([pending, bytes]);
      let newline = pending.indexOf(10);
      while (newline >= 0 && !done) {
        const physical = pending.subarray(0, newline);
        const line = physical.length > 0 && physical[physical.length - 1] === 13 ? physical.subarray(0, -1) : physical;
        const physicalOrdinal = ordinal;
        acceptLine(line, pendingStart, pendingStart + BigInt(line.length));
        if (ordinal !== physicalOrdinal) {
          observation?.line(physicalOrdinal, pendingStart, pendingStart + BigInt(newline + 1), newline);
        }
        pendingStart += BigInt(newline + 1);
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(10);
      }
      // Complete records can share a read chunk and exceed the output budget
      // in aggregate. Enforce the line cap only on the unfinished tail after
      // those complete records have been consumed.
      if (!done && pending.length > maxBytes + 2) throw new Error('jsonl-query:record-exceeds-max-bytes');
    }
    await guard.verify(file);
    const truncated = nextOrdinal !== null;
    result = {
      schema: RUST_QUERY_SCHEMA,
      snapshot: { sizeBytes: String(guard.snapshot.size), modifiedUnixMillis: String(guard.snapshot.mtimeNs / 1_000_000n) },
      records,
      nextOrdinal,
      truncated,
      ...(truncatedReason === undefined ? {} : { truncationReason: truncatedReason }),
    };
  } finally {
    await file.close();
  }
  guard.verifyPath();
  if (signal.aborted) throw new Error('MCP query was cancelled.');
  observation?.publish();
  return { result, verifyPath: guard.verifyPath };
}

function parseBoundedOrdinal(value: string): string {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || value.length > 20) throw new RangeError('startOrdinal must be a non-negative decimal string.');
  return value;
}

function boundedInteger(value: number, minimum: number, maximum: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new RangeError(`${name} is outside the bounded query budget.`);
  return value;
}

function validateResult(raw: string, startOrdinal: string, limit: number, maxBytes: number): RustQueryResult {
  if (typeof raw !== 'string' || raw.length > RUST_QUERY_MAX_BYTES * 8) throw new Error('Native Rust query returned an oversized response.');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Native Rust query returned invalid JSON.'); }
  if (!isRecord(value) || value.schema !== RUST_QUERY_SCHEMA || !isRecord(value.snapshot) || !Array.isArray(value.records)) {
    throw new Error('Native Rust query returned an invalid response schema.');
  }
  const snapshot = value.snapshot;
  if (!isDecimal(snapshot.sizeBytes) || !isSignedDecimal(snapshot.modifiedUnixMillis)) throw new Error('Native Rust query returned an invalid snapshot.');
  if (value.records.length > limit) throw new Error('Native Rust query exceeded the requested record limit.');
  const records: RustQueryRecord[] = [];
  let expectedOrdinal = BigInt(startOrdinal);
  let previousEnd = -1n;
  let totalRawBytes = 0;
  for (const item of value.records) {
    if (!isRecord(item) || !isDecimal(item.ordinal) || !isDecimal(item.startByte) || !isDecimal(item.endByte) || typeof item.raw !== 'string') throw new Error('Native Rust query returned an invalid record.');
    const ordinal = BigInt(item.ordinal);
    const startByte = BigInt(item.startByte);
    const endByte = BigInt(item.endByte);
    if (ordinal !== expectedOrdinal || startByte < previousEnd || endByte < startByte || endByte > BigInt(snapshot.sizeBytes)) throw new Error('Native Rust query returned inconsistent record cursors.');
    totalRawBytes += Buffer.byteLength(item.raw, 'utf8');
    if (totalRawBytes > maxBytes) throw new Error('Native Rust query exceeded the requested byte limit.');
    records.push({ ordinal: item.ordinal, startByte: item.startByte, endByte: item.endByte, raw: item.raw });
    expectedOrdinal += 1n;
    previousEnd = endByte;
  }
  if (typeof value.truncated !== 'boolean' || !(value.nextOrdinal === null || isDecimal(value.nextOrdinal)) || !(value.truncationReason === null || typeof value.truncationReason === 'string')) throw new Error('Native Rust query returned invalid paging metadata.');
  if (value.truncated !== (value.nextOrdinal !== null) || (value.nextOrdinal !== null && BigInt(value.nextOrdinal) !== expectedOrdinal)) throw new Error('Native Rust query returned inconsistent continuation metadata.');
  return { schema: RUST_QUERY_SCHEMA, snapshot: { sizeBytes: snapshot.sizeBytes, modifiedUnixMillis: snapshot.modifiedUnixMillis }, records, nextOrdinal: value.nextOrdinal, truncated: value.truncated, ...(typeof value.truncationReason === 'string' ? { truncationReason: value.truncationReason } : {}) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && value.length <= 20;
}

function isSignedDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^-?(0|[1-9][0-9]*)$/.test(value) && value.length <= 21;
}


