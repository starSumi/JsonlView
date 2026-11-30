import { describe, expect, it } from 'vitest';
import { OpsStore } from '../../src/extension/mcp/ops-store';
import { isStudioMcpChanged, isStudioMcpReply, isStudioMcpRequest, studioMcpReplyMatchesRequest, type StudioMcpReply } from '../../src/shared/contracts/studio-mcp';

describe('Studio MCP contracts', () => {
  it('allows only a fixed safe revision invalidation, without forwarding events or source data', () => {
    expect(isStudioMcpChanged({ version: 1, revision: 0 })).toBe(true);
    for (const value of [{ version: 2, revision: 1 }, { version: 1, revision: -1 }, { version: 1, revision: 1.5 },
      { version: 1, revision: 1, event: {} }, { version: 1, revision: 1, path: 'synthetic' }]) expect(isStudioMcpChanged(value)).toBe(false);
  });
  it('accepts only fixed actions and exact bounded detail coordinates, never paths, source IDs or arguments', () => {
    for (const action of ['snapshot', 'refresh', 'copy', 'grant', 'revoke', 'inspect']) {
      expect(isStudioMcpRequest({ version: 1, action })).toBe(true);
      for (const key of ['path', 'sourceId', 'args', 'command', 'token']) expect(isStudioMcpRequest({ version: 1, action, [key]: 'synthetic' })).toBe(false);
    }
    expect(isStudioMcpRequest({ version: 1, action: 'detail', revision: 0, localEventId: 'event-1' })).toBe(true);
    for (const value of [{ version: 1, action: 'start' }, { version: 2, action: 'refresh' },
      { version: 1, action: 'detail', revision: -1, localEventId: 'event-1' },
      { version: 1, action: 'detail', revision: 0, localEventId: '../synthetic' }]) expect(isStudioMcpRequest(value)).toBe(false);
  });
  it('requires a complete sanitized snapshot, fixed access summary and matching detail owner', () => {
    const reply: StudioMcpReply = { version: 1, action: 'detail', outcome: 'resync', localEventId: 'event-1', event: null,
      snapshot: new OpsStore().snapshot(), access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } };
    expect(isStudioMcpReply(reply)).toBe(true);
    expect(studioMcpReplyMatchesRequest({ version: 1, action: 'detail', revision: 1, localEventId: 'event-1' }, reply)).toBe(true);
    expect(studioMcpReplyMatchesRequest({ version: 1, action: 'detail', revision: 1, localEventId: 'event-2' }, reply)).toBe(false);
    expect(isStudioMcpReply({ ...reply, snapshot: undefined })).toBe(false);
    expect(isStudioMcpReply({ ...reply, access: { ...reply.access, sourceIds: ['synthetic'] } })).toBe(false);
    expect(isStudioMcpReply({ ...reply, access: { ...reply.access, contentEnabledCount: 1 } })).toBe(false);
    expect(isStudioMcpReply({ ...reply, errorBody: 'synthetic' })).toBe(false);
  });
});
