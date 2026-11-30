import type { OpsEvent, OpsPush, OpsReply, OpsRequest, OpsSnapshot } from '@shared/contracts/mcp-ops';

/** Pure presentation/correlation owner; captured by the local script without imports. */
export function createOpsClientModel(generation: string, isHostMessage: (value: unknown) => value is OpsReply | OpsPush) {
  let sequence = 0;
  let disposed = false;
  let snapshot: OpsSnapshot | null = null;
  let detail: OpsEvent | null = null;
  let copyStatus: 'copied' | 'unavailable' | null = null;
  let needsSnapshot = true;
  let observedRevision = 0;
  const pending = new Map<string, { type: OpsRequest['type']; localEventId?: string }>();

  function request(type: OpsRequest['type'], localEventId?: string): OpsRequest | null {
    if (disposed || pending.size >= 32) return null;
    // New intent supersedes the previous request of the same family.
    for (const [id, owner] of pending) {
      if (owner.type === type || ((type === 'MCP_OPS_REFRESH' || type === 'MCP_OPS_GET_SNAPSHOT')
        && (owner.type === 'MCP_OPS_REFRESH' || owner.type === 'MCP_OPS_GET_SNAPSHOT'))) pending.delete(id);
    }
    if (type === 'MCP_OPS_GET_EVENT_DETAIL' && (localEventId === undefined || !/^event-[1-9][0-9]{0,15}$/u.test(localEventId))) return null;
    const requestId = `ops-${++sequence}`;
    pending.set(requestId, localEventId === undefined ? { type } : { type, localEventId });
    const base = { protocolVersion: 1 as const, documentId: 'jsonlview-mcp-ops', generation, requestId, direction: 'webview-to-host' as const, delivery: 'request' as const };
    const payload = { schema: 'jsonlview.mcp-ops.message.v1' as const };
    if (type === 'MCP_OPS_GET_EVENT_DETAIL') return { ...base, type, payload: { ...payload, localEventId: localEventId! } };
    if (type === 'MCP_OPS_GET_SNAPSHOT') return { ...base, type, payload: { ...payload, knownRevision: snapshot?.revision ?? 0 } };
    return { ...base, type, payload };
  }

  function receive(value: unknown): boolean {
    if (disposed || !isHostMessage(value) || value.generation !== generation) return false;
    if (value.type === 'MCP_OPS_EVENT') {
      if (value.payload.revision < observedRevision) return false;
      if (value.payload.event !== null && value.payload.revision === snapshot?.revision) return false;
      observedRevision = value.payload.revision;
      needsSnapshot = true;
      // Every delta invalidates the aggregate. A gap can never invent missing events/counters.
      return true;
    }
    const owner = pending.get(value.requestId);
    if (owner === undefined) return false;
    if (value.type === 'MCP_OPS_SNAPSHOT') {
      if (owner.type !== 'MCP_OPS_GET_SNAPSHOT' && owner.type !== 'MCP_OPS_REFRESH') return false;
      pending.delete(value.requestId);
      if (value.payload.snapshot.revision < observedRevision) { needsSnapshot = true; return false; }
      snapshot = value.payload.snapshot;
      observedRevision = snapshot.revision;
      needsSnapshot = false;
      if (detail !== null && !snapshot.recentEvents.some(item => item.localEventId === detail?.localEventId)) detail = null;
      return true;
    }
    if (value.type === 'MCP_OPS_EVENT_DETAIL') {
      if (owner.type !== 'MCP_OPS_GET_EVENT_DETAIL' || owner.localEventId !== value.payload.localEventId) return false;
      pending.delete(value.requestId);
      if (snapshot === null || value.payload.revision !== snapshot.revision || value.payload.revision < observedRevision) { needsSnapshot = true; detail = null; return false; }
      detail = value.payload.event;
      return true;
    }
    if (owner.type !== 'MCP_OPS_COPY_DIAGNOSTICS') return false;
    pending.delete(value.requestId);
    copyStatus = value.payload.status;
    return true;
  }

  return {
    request, receive,
    state: () => ({ snapshot, detail, copyStatus, needsSnapshot }),
    dispose: () => { disposed = true; pending.clear(); snapshot = null; detail = null; copyStatus = null; },
  };
}
