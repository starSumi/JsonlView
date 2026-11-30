import { describe, expect, it } from 'vitest';
import { OpsStore } from '../../../src/extension/mcp/ops-store';
import { isOpsHostMessage, isOpsRequest, type OpsReply, type OpsRequest, type OpsSnapshot } from '../../../src/shared/contracts/mcp-ops';
import { createOpsClientModel } from '../../../src/webview/mcp-ops/model';

const generation = 'a'.repeat(32);
function snapshotReply(request: OpsRequest, snapshot = new OpsStore().snapshot()): OpsReply {
  return { ...request, type: 'MCP_OPS_SNAPSHOT', direction: 'host-to-webview', delivery: 'reply', payload: { schema: 'jsonlview.mcp-ops.message.v1', snapshot } };
}

describe('Ops typed envelopes and request owner ViewModel', () => {
  it('rejects unknown fields, directions, schema/generation and malformed numbers', () => {
    const model = createOpsClientModel(generation, isOpsHostMessage);
    const request = model.request('MCP_OPS_GET_SNAPSHOT')!;
    expect(isOpsRequest(request)).toBe(true);
    for (const value of [
      { ...request, path: 'private' }, { ...request, direction: 'host-to-webview' },
      { ...request, generation: 'stale' }, { ...request, protocolVersion: 2 },
      { ...request, payload: { schema: 'bad' } }, { ...request, payload: { schema: 'jsonlview.mcp-ops.message.v1', args: {} } },
    ]) expect(isOpsRequest(value)).toBe(false);
    const reply = snapshotReply(request);
    expect(isOpsHostMessage(reply)).toBe(true);
    expect(model.receive({ ...reply, generation: 'b'.repeat(32) })).toBe(false);
    expect(model.receive({ ...reply, payload: { ...reply.payload, path: 'private' } })).toBe(false);
    const bad = { ...new OpsStore().snapshot(), runtimeState: 'ready', lifecycleOwner: 'stdio-client', availability: 'known' } as OpsSnapshot;
    expect(isOpsHostMessage(snapshotReply(request, bad))).toBe(false);
  });

  it('suppresses superseded request IDs and late disposal replies', () => {
    const model = createOpsClientModel(generation, isOpsHostMessage);
    const old = model.request('MCP_OPS_GET_SNAPSHOT')!;
    const current = model.request('MCP_OPS_REFRESH')!;
    expect(model.receive(snapshotReply(old))).toBe(false);
    expect(model.receive(snapshotReply(current))).toBe(true);
    expect(model.receive(snapshotReply(current))).toBe(false);
    const late = model.request('MCP_OPS_GET_SNAPSHOT')!;
    model.dispose();
    expect(model.receive(snapshotReply(late))).toBe(false);
    expect(model.request('MCP_OPS_REFRESH')).toBeNull();
  });

  it('requires a full snapshot after event gaps and rejects older revision settlements', () => {
    const model = createOpsClientModel(generation, isOpsHostMessage);
    const first = model.request('MCP_OPS_GET_SNAPSHOT')!;
    expect(model.receive(snapshotReply(first))).toBe(true);
    const slow = model.request('MCP_OPS_GET_SNAPSHOT')!;
    expect(model.receive({ ...first, type: 'MCP_OPS_EVENT', direction: 'host-to-webview', delivery: 'broadcast', requestId: '', payload: { schema: 'jsonlview.mcp-ops.message.v1', revision: 5, event: null } })).toBe(true);
    expect(model.state().needsSnapshot).toBe(true);
    expect(model.receive(snapshotReply(slow))).toBe(false);
    const current = model.request('MCP_OPS_GET_SNAPSHOT')!;
    expect(model.receive(snapshotReply(current, { ...new OpsStore().snapshot(), revision: 5 }))).toBe(true);
    expect(model.state().needsSnapshot).toBe(false);
  });

  it('settles detail with its explicit typed reply and treats evicted event as null', () => {
    const model = createOpsClientModel(generation, isOpsHostMessage);
    const snapshot = model.request('MCP_OPS_GET_SNAPSHOT')!;
    model.receive(snapshotReply(snapshot));
    const request = model.request('MCP_OPS_GET_EVENT_DETAIL', 'event-1')!;
    const reply = { ...request, type: 'MCP_OPS_EVENT_DETAIL', direction: 'host-to-webview', delivery: 'reply', payload: { schema: 'jsonlview.mcp-ops.message.v1', revision: 0, localEventId: 'event-1', event: null } };
    expect(model.receive({ ...reply, payload: { ...reply.payload, localEventId: 'event-2' } })).toBe(false);
    expect(model.receive(reply)).toBe(true);
    expect(model.state().detail).toBeNull();
  });
});
