import type { SnapshotIdentity, WebviewRequest } from '@shared/types';

export function documentRequestIdentityError(
  request: Pick<WebviewRequest, 'type' | 'documentId' | 'generation' | 'epoch'>,
  snapshot: Pick<SnapshotIdentity, 'documentId' | 'generation' | 'epoch'>,
): 'WRONG_DOCUMENT' | 'STALE_GENERATION' | 'STALE_EPOCH' | undefined {
  if (request.documentId !== snapshot.documentId) return 'WRONG_DOCUMENT';
  // These messages address the current document across generation changes.
  if (request.type === 'READY' || request.type === 'CANCEL' || request.type === 'DIAGNOSE_ERROR') return undefined;
  if (request.generation !== snapshot.generation) return 'STALE_GENERATION';
  if (request.epoch !== undefined && snapshot.epoch !== undefined && request.epoch !== snapshot.epoch) return 'STALE_EPOCH';
  return undefined;
}
