import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CatalogQuery, ExecutionContext, ListCursorPosition, SessionSummary } from '../application/ports.js';
import { checkSessionContext, SessionDomainError } from '../application/errors.js';
import { validNativeId } from '../../contracts/session-guards.js';
import { openContainedSessionFile, revalidateContainedSessionFile, type ContainedSessionFile } from './contained-file.js';
import { unavailableMetadataPathLease, type AcquireMetadataPathLease } from './metadata-path-lease.js';

export interface CodexSessionRegistration { readonly sourceId: string; readonly resolverKey: string; readonly rootPath: string; readonly metadataPath: string }
export interface CodexMetadataRow extends SessionSummary { readonly rolloutPath: string | null }
export interface OpenedCodexMetadata { readonly db: DatabaseSync; readonly pinned: ContainedSessionFile; readonly revision: string; readonly timestampColumn: 'updated_at_ms' | 'updated_at'; close(): Promise<void> }
export async function openCodexMetadata(registration: CodexSessionRegistration, acquireLease: AcquireMetadataPathLease = unavailableMetadataPathLease): Promise<OpenedCodexMetadata> {
  if (basename(registration.metadataPath) !== 'state_5.sqlite') throw new SessionDomainError('UNSUPPORTED_PROVIDER');
  const lease = acquireLease(registration.metadataPath);
  let pinned: ContainedSessionFile;
  try { pinned = await openContainedSessionFile(registration.rootPath, lease.path, { preserveCandidatePath: true }); }
  catch (error) { lease.close(); throw error; }
  let db: DatabaseSync | undefined;
  try {
    if (pinned.observation.size > 67_108_864n) throw new SessionDomainError('BUDGET_EXCEEDED');
    const header = Buffer.alloc(100);
    const { bytesRead } = await pinned.file.read(header, 0, 100, 0);
    if (bytesRead !== 100 || header.subarray(0, 16).toString('binary') !== 'SQLite format 3\0') throw new SessionDomainError('SOURCE_UNAVAILABLE');
    // WAL read-only can create shared-memory sidecars. V1 qualifies rollback-journal stores only.
    if (header[18] !== 1 || header[19] !== 1 || await hasSidecars(pinned.path)) throw new SessionDomainError('SOURCE_UNAVAILABLE');
    db = new DatabaseSync(pinned.path, { readOnly: true, timeout: 50, allowExtension: false });
    // Must precede the first schema/WAL access. Exclusive WAL mode never uses shared-memory methods.
    // Unsupported/busy WAL reads fail closed; a concurrent switch cannot create an SHM sidecar.
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    db.exec('PRAGMA query_only = ON');
    db.exec('PRAGMA temp_store = MEMORY');
    if ((db.prepare('PRAGMA query_only').get()?.query_only) !== 1) throw new SessionDomainError('SOURCE_UNAVAILABLE');
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version !== 0 && version !== 5) throw new SessionDomainError('UNSUPPORTED_PROVIDER');
    const table = db.prepare("SELECT type FROM sqlite_schema WHERE name = 'threads'").get();
    if (table?.type !== 'table') throw new SessionDomainError('UNSUPPORTED_PROVIDER');
    const columns = db.prepare('PRAGMA table_info(threads)').all();
    const byName = new Map(columns.map((column) => [String(column.name), String(column.type).toUpperCase()]));
    if (!columns.some((column) => column.name === 'id' && column.pk === 1)) throw new SessionDomainError('UNSUPPORTED_PROVIDER');
    for (const [name, type] of [['id', 'TEXT'], ['rollout_path', 'TEXT'], ['title', 'TEXT'], ['archived', 'INTEGER'], ['updated_at', 'INTEGER']]) {
      if (name && byName.get(name) !== type) throw new SessionDomainError('UNSUPPORTED_PROVIDER');
    }
    if (byName.has('updated_at_ms') && byName.get('updated_at_ms') !== 'INTEGER') throw new SessionDomainError('UNSUPPORTED_PROVIDER');
    const timestampColumn = byName.has('updated_at_ms') ? 'updated_at_ms' : 'updated_at';
    if (!await revalidateContainedSessionFile(pinned) || await hasSidecars(pinned.path)) throw new SessionDomainError('SOURCE_CHANGED');
    const revision = createHash('sha256').update([registration.sourceId, pinned.observation.dev, pinned.observation.ino, pinned.observation.size, pinned.observation.mtimeNs, pinned.observation.ctimeNs, header.toString('hex')].join(':')).digest('hex');
    const resultDb = db;
    let closed = false;
    return { db, pinned, revision, timestampColumn, async close() { if (closed) return; closed = true;
      try { resultDb.close(); } finally { try { await pinned.file.close(); } finally { lease.close(); } } } };
  } catch (error) {
    try { db?.close(); } finally { try { await pinned.file.close(); } finally { lease.close(); } }
    if (error instanceof SessionDomainError) throw error;
    throw new SessionDomainError('SOURCE_UNAVAILABLE');
  }
}
export function queryCodexMetadata(opened: OpenedCodexMetadata, query: CatalogQuery, context: ExecutionContext): { rows: CodexMetadataRow[]; hasMore: boolean; examinedEntries: number; scanPosition: ListCursorPosition | null } {
  // All dynamic fragments come from checked schema/enum; every caller value is bound.
  const timestamp = timestampExpression(opened);
  const where = ['length(id) BETWEEN 1 AND 256', 'instr(id, char(0)) = 0']; const params: (string | number | null)[] = [];
  if (query.archiveScope !== 'all') { where.push('archived = ?'); params.push(query.archiveScope === 'archived' ? 1 : 0); }
  if (query.updatedSinceMs !== undefined) { where.push(`${timestamp} >= ?`); params.push(query.updatedSinceMs); }
  if (query.nextPosition) {
    const p = query.nextPosition;
    if (p.updatedAtMs === null) { where.push(`(${timestamp} IS NULL AND id COLLATE BINARY > ?)`); params.push(p.nativeId); }
    else { where.push(`(${timestamp} < ? OR ${timestamp} IS NULL OR (${timestamp} = ? AND id COLLATE BINARY > ?))`); params.push(p.updatedAtMs, p.updatedAtMs, p.nativeId); }
  }
  // SQLite NOCASE is ASCII only. Search in bounded JS metadata pages for Unicode case folding.
  const maxExamined = 10_000;
  const raw = opened.db.prepare(`SELECT id, substr(rollout_path, 1, 32769) AS rollout_path, CASE WHEN length(title) <= 32768 THEN title ELSE NULL END AS title, archived, ${timestamp} AS updated_ms FROM threads WHERE ${where.join(' AND ')} ORDER BY (${timestamp} IS NULL) ASC, ${timestamp} DESC, id COLLATE BINARY ASC LIMIT ?`).iterate(...params, maxExamined + 1);
  const search = query.searchTerm?.toLowerCase();
  const rows: CodexMetadataRow[] = [];
  let examinedEntries = 0; let scanPosition: ListCursorPosition | null = null; let hasMore = false;
  for (const item of raw) {
    checkSessionContext(context);
    if (examinedEntries >= maxExamined) { hasMore = true; break; }
    examinedEntries++;
    // Consumed metadata rows advance the private keyset even when their public ID
    // is unsafe. The position remains server-side and is used only as a bound value.
    if (typeof item.id !== 'string') throw new SessionDomainError('SOURCE_UNAVAILABLE');
    scanPosition = { nativeId: item.id, updatedAtMs: time(item.updated_ms) };
    if (!validNativeId(item.id)) continue;
    const title = typeof item.title === 'string' ? item.title : null;
    if (search && !title?.toLowerCase().includes(search)) continue;
    rows.push({ nativeId: item.id, providerTitle: title, updatedAtMs: time(item.updated_ms), archiveState: archiveState(item.archived),
      availability: 'metadata-only', rolloutPath: typeof item.rollout_path === 'string' && item.rollout_path.length <= 32_768 ? item.rollout_path : null });
    if (rows.length > query.limit) break;
  }
  return { rows, hasMore, examinedEntries, scanPosition };
}
export function lookupCodexMetadata(opened: OpenedCodexMetadata, nativeId: string): CodexMetadataRow | undefined {
  const timestamp = timestampExpression(opened);
  const rows = opened.db.prepare(`SELECT id, substr(rollout_path, 1, 32769) AS rollout_path, NULL AS title, archived, ${timestamp} AS updated_ms FROM threads WHERE id COLLATE BINARY = ? LIMIT 2`).all(nativeId);
  if (rows.length !== 1) return undefined;
  const row = rows[0]; if (!row || !validNativeId(row.id)) return undefined;
  return { nativeId: row.id, providerTitle: typeof row.title === 'string' ? row.title : null, updatedAtMs: time(row.updated_ms),
    archiveState: archiveState(row.archived), availability: 'metadata-only', rolloutPath: typeof row.rollout_path === 'string' && row.rollout_path.length <= 32_768 ? row.rollout_path : null };
}
function archiveState(value: unknown): SessionSummary['archiveState'] { return value === 0 ? 'active' : value === 1 ? 'archived' : 'unknown'; }
function timestampExpression(opened: OpenedCodexMetadata): string {
  const seconds = 'CASE WHEN typeof(updated_at) = \'integer\' AND updated_at BETWEEN 0 AND 9007199254740 THEN updated_at * 1000 ELSE NULL END';
  return opened.timestampColumn === 'updated_at_ms'
    ? 'CASE WHEN updated_at_ms IS NULL THEN (' + seconds + ') WHEN typeof(updated_at_ms) = \'integer\' AND updated_at_ms BETWEEN 0 AND 9007199254740991 THEN updated_at_ms ELSE NULL END' : seconds;
}
export function metadataPosition(row: SessionSummary): ListCursorPosition { return { nativeId: row.nativeId, updatedAtMs: row.updatedAtMs }; }
function time(value: unknown): number | null { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null; }
export async function hasSidecars(path: string): Promise<boolean> {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try { await stat(path + suffix); return true; } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) return true; }
  }
  return false;
}
