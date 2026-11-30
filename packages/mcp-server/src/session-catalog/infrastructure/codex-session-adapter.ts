import { createHash, randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import type { AuthorizedSource, CatalogPage, CatalogQuery, ExecutionContext, OpenedSessionSource, SessionRef,
  SessionSourceResolver, SourceSnapshot, ThreadCatalogPort, ThreadReaderPort } from '../application/ports.js';
import { checkSessionContext, SessionDomainError } from '../application/errors.js';
import { readCodexSessionTurns } from '../engine/thread-reader.js';
import { validSessionId, validNativeId, object } from '../../contracts/session-guards.js';
import { lookupCodexMetadata, metadataPosition, openCodexMetadata, queryCodexMetadata, type CodexSessionRegistration } from './codex-metadata.js';
import { openContainedSessionFile, revalidateContainedSessionFile, type ContainedSessionFile } from './contained-file.js';
import type { AcquireMetadataPathLease } from './metadata-path-lease.js';

export type { CodexSessionRegistration } from './codex-metadata.js';
export interface CodexSessionAdapter { readonly catalog: ThreadCatalogPort; readonly resolver: SessionSourceResolver; readonly reader: ThreadReaderPort; close(): Promise<void> }
interface HandleEntry { readonly pinned: ContainedSessionFile; readonly opened: OpenedSessionSource }

/** Explicit trusted registrations are injected by the extension; this adapter never owns authorization. */
export function createCodexSessionAdapter(input: readonly CodexSessionRegistration[], options: { readonly acquireMetadataLease?: AcquireMetadataPathLease } = {}): CodexSessionAdapter {
  const registrations = new Map<string, CodexSessionRegistration>(); const handles = new Map<string, HandleEntry>();
  let closed = false;
  for (const row of input) {
    if (!validSessionId(row.sourceId) || !row.resolverKey || registrations.has(row.sourceId)) throw new SessionDomainError('INVALID_ARGUMENT');
    registrations.set(row.sourceId, { ...row });
  }
  function registration(scope: AuthorizedSource): CodexSessionRegistration {
    const row = registrations.get(scope.sourceId);
    if (closed || !row || scope.providerId !== 'codex' || row.resolverKey !== scope.resolverKey) throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
    return row;
  }
  function catalogSnapshot(sourceId: string, revision: string, size: bigint): SourceSnapshot {
    return { providerId: 'codex', sourceId, generation: revision, snapshotId: revision, storageKind: 'metadata-only', byteSpace: 'none',
      observedSizeBytes: String(size), observedAtMs: Date.now(), consistency: 'observed-metadata' };
  }
  const catalog: ThreadCatalogPort = {
    async list(query: CatalogQuery, context: ExecutionContext): Promise<CatalogPage> {
      checkSessionContext(context); const row = registration(query.scope); const metadata = await openCodexMetadata(row, options.acquireMetadataLease);
      try {
        checkSessionContext(context);
        const snapshot = catalogSnapshot(row.sourceId, metadata.revision, metadata.pinned.observation.size);
        if (query.snapshotId && query.snapshotId !== snapshot.snapshotId) throw new SessionDomainError('STALE_CURSOR');
        const result = queryCodexMetadata(metadata, query, context);
        const selected = result.rows.slice(0, query.limit); const hasPage = result.rows.length > query.limit;
        const items = [];
        for (const item of selected) {
          checkSessionContext(context);
          let availability: typeof item.availability = 'metadata-only';
          if (item.rolloutPath) {
            let pinned: ContainedSessionFile | undefined;
            try {
              pinned = await openContainedSessionFile(row.rootPath, item.rolloutPath);
              availability = item.rolloutPath.endsWith('.jsonl') ? item.archiveState === 'archived' ? 'archived' : 'readable' : 'unavailable';
            } catch { availability = 'metadata-only'; }
            finally { if (pinned) await pinned.file.close(); }
          }
          items.push({ nativeId: item.nativeId, providerTitle: item.providerTitle, updatedAtMs: item.updatedAtMs, archiveState: item.archiveState, availability });
        }
        if (!await revalidateContainedSessionFile(metadata.pinned)) throw new SessionDomainError('SOURCE_CHANGED');
        checkSessionContext(context);
        const last = selected.at(-1);
        return { items, snapshot, examinedEntries: result.examinedEntries,
          truncatedBy: hasPage ? 'page-limit' : result.hasMore ? 'scan-budget' : 'none',
          nextPosition: hasPage && last ? metadataPosition(last) : result.hasMore ? result.scanPosition : null };
      } finally { await metadata.close(); }
    },
    async revalidate(snapshot, context) {
      checkSessionContext(context);
      const row = registrations.get(snapshot.sourceId); if (!row || closed) return false;
      try { const metadata = await openCodexMetadata(row, options.acquireMetadataLease); try { return metadata.revision === snapshot.snapshotId; } finally { await metadata.close(); } } catch { return false; }
    },
  };
  const resolver: SessionSourceResolver = {
    async resolve(scope: AuthorizedSource, session: SessionRef, context: ExecutionContext) {
      checkSessionContext(context);
      const row = registration(scope);
      if (session.sourceId !== scope.sourceId || session.providerId !== 'codex' || !validNativeId(session.nativeId)) throw new SessionDomainError('INVALID_ARGUMENT');
      const metadata = await openCodexMetadata(row, options.acquireMetadataLease); let pinned: ContainedSessionFile | undefined;
      try {
        const item = lookupCodexMetadata(metadata, session.nativeId);
        if (!item?.rolloutPath) throw new SessionDomainError('SOURCE_UNAVAILABLE');
        if (!item.rolloutPath.endsWith('.jsonl')) throw new SessionDomainError('UNSUPPORTED_PROVIDER');
        pinned = await openContainedSessionFile(row.rootPath, item.rolloutPath);
        checkSessionContext(context);
        await verifySessionIdentity(pinned, session.nativeId);
        if (!await revalidateContainedSessionFile(metadata.pinned) || !await revalidateContainedSessionFile(pinned)) throw new SessionDomainError('SOURCE_CHANGED');
        checkSessionContext(context);
        if (handles.size >= 16) throw new SessionDomainError('SERVER_BUSY');
        const revision = createHash('sha256').update([scope.sourceId, session.nativeId, pinned.observation.dev, pinned.observation.ino, pinned.observation.size, pinned.observation.mtimeNs, pinned.observation.ctimeNs].join(':')).digest('hex');
        const opened: OpenedSessionSource = { handleKey: randomBytes(32).toString('base64url'), updatedAtMs: item.updatedAtMs,
          snapshot: { providerId: 'codex', sourceId: scope.sourceId, nativeId: session.nativeId, generation: revision, snapshotId: revision,
            storageKind: 'jsonl', byteSpace: 'physical', observedSizeBytes: String(pinned.observation.size), observedAtMs: Date.now(), consistency: 'observed-metadata' } };
        handles.set(opened.handleKey, { pinned, opened }); pinned = undefined;
        return opened;
      } finally { try { if (pinned) await pinned.file.close(); } finally { await metadata.close(); } }
    },
    async revalidate(opened, context) { checkSessionContext(context); const entry = handles.get(opened.handleKey); return !!entry && entry.opened === opened && !closed && await revalidateContainedSessionFile(entry.pinned); },
    async release(opened) { const entry = handles.get(opened.handleKey); if (entry?.opened === opened) { handles.delete(opened.handleKey); await entry.pinned.file.close(); } },
  };
  const reader: ThreadReaderPort = {
    async readTurns(opened, options, context) {
      checkSessionContext(context); const entry = handles.get(opened.handleKey);
      if (!entry || entry.opened !== opened || closed) throw new SessionDomainError('SOURCE_UNAVAILABLE');
      if (!await revalidateContainedSessionFile(entry.pinned)) throw new SessionDomainError('SOURCE_CHANGED');
      return readCodexSessionTurns(entry.pinned.file, opened, options, context);
    },
  };
  return { catalog, resolver, reader, async close() { closed = true; const entries = [...handles.values()]; handles.clear(); await Promise.allSettled(entries.map((entry) => entry.pinned.file.close())); } };
}
async function verifySessionIdentity(pinned: ContainedSessionFile, nativeId: string): Promise<void> {
  // Bind the metadata ID to the bounded public session_meta header, never a basename guess.
  const buffer = Buffer.alloc(65_536); const { bytesRead } = await pinned.file.read(buffer, 0, buffer.length, 0);
  const end = buffer.subarray(0, bytesRead).indexOf(10);
  if (end < 0 && bytesRead === buffer.length) throw new SessionDomainError('SOURCE_UNAVAILABLE');
  let first: unknown;
  try { first = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end < 0 ? bytesRead : end))); } catch { throw new SessionDomainError('SOURCE_UNAVAILABLE'); }
  if (!object(first) || first.type !== 'session_meta' || !object(first.payload) || first.payload.id !== nativeId
    || basename(pinned.path).length === 0) throw new SessionDomainError('SOURCE_UNAVAILABLE');
}
