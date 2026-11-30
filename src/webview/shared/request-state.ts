/** Protocol request channels shared by independent workspace features. */
export type SessionProjectionKind = 'sessions-collections' | 'sessions-collection-destinations' | 'sessions-previews';
export type RequestKind = 'ready' | 'rows' | 'problems' | 'detail' | 'schema' | 'insights' | 'profile' | 'follow' | 'order' | 'rebuild' | 'graph' | 'graphReveal' | 'lineage' | 'studio' | 'materials-list' | 'materials-action' | 'materials-ack' | 'sessions' | 'sessions-attention' | 'sessions-action' | SessionProjectionKind | 'mcp-observation' | 'mcp-action' | 'operations' | 'waterfall-preference';
export interface RequestState { id: string; kind: RequestKind }

/** Settle only channels owned by this exact request; independent flights survive. */
export function completeRequest(
  pending: Partial<Record<RequestKind, RequestState>>,
  requestId: string,
): Partial<Record<RequestKind, RequestState>> {
  const next = { ...pending };
  for (const kind of Object.keys(next) as RequestKind[]) {
    if (next[kind]?.id === requestId) {
      delete next[kind];
    }
  }
  return next;
}

export const SESSION_REQUEST_KINDS = ['sessions', 'sessions-attention', 'sessions-action',
  'sessions-collections', 'sessions-collection-destinations', 'sessions-previews'] as const;

/** UI projection ownership stays local; both collection readers use the same wire contract. */
export function sessionProjectionKind(type: string, collectionDestination = false): SessionProjectionKind | undefined {
  if (type === 'collections-list') return collectionDestination ? 'sessions-collection-destinations' : 'sessions-collections';
  return type === 'previews-list' ? 'sessions-previews' : undefined;
}
