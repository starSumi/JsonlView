import { describe, expect, it, vi } from 'vitest';
import { JsonlEngineError } from '../../src/engine';
import { DocumentController, type JsonlSessionPort, type MessageChannel } from '../../src/extension/document-controller';
import { readOperationsConfiguration } from '../../src/extension/operations-configuration';
import { DocumentGraphController } from '../../src/extension/document-graph';
import type { ObservabilityEvent } from '../../src/extension/observability/observability-contract';
import { lineageEvidence, lineageRow } from '../support/lineage-fixtures';
import { OpsStore } from '../../src/extension/mcp/ops-store';
import type { StudioMcpReply, StudioMcpRequest } from '../../src/shared/contracts/studio-mcp';
import { STUDIO_MCP_ACTIONS } from '../../src/shared/contracts/studio-mcp';
import type { StudioSessionsReply } from '../../src/shared/contracts/studio-sessions';
import { validateWebviewRequest } from '../../src/shared/contracts/webview-request';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import {
  PROTOCOL_VERSION,
  type ColumnSpec,
  type DocumentSummary,
  type ExtensionMessage,
  type RowPage,
  type WebviewRequest,
} from '../../src/shared/types';

function summary(): DocumentSummary {
  return {
    snapshot: {
      documentId: 'document',
      generation: 'generation',
      uri: 'file:///fixture.jsonl',
      scheme: 'file',
      sizeBytes: '0',
      mtimeMs: 0,
      prefixFingerprint: 'empty',
      observedAt: '2026-01-01T00:00:00.000Z',
    },
    profileId: 'generic',
    profileVersion: '1',
    profileSuggestions: [],
    indexedBytes: '0',
    indexedRecords: '0',
    indexingComplete: true,
    validRecords: '0',
    problemRecords: '0',
  };
}

function fakeSession(profileColumns: readonly ColumnSpec[] = []): JsonlSessionPort {
  let value = summary();
  return {
    getSummary: () => value,
    getProfileColumns: () => profileColumns,
    getRows: async () => ({
      rows: [],
      columns: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '0',
      totalRecords: '0',
    }),
    getProblems: async () => ({
      items: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '0',
      observedProblemRecords: '0',
      complete: true,
      scan: { examinedRecords: '0', examinedBytes: '0' },
    }),
    getDetail: async (ref) => ({
      ref,
      rawPreview: '',
      rawComplete: true,
      problems: [],
    }),
    getSchema: async () => ({ fields: [], totalFields: 0, complete: true }),
    getInsights: async (intent) => ({
      intent,
      provenance: { scope: intent.scope, predicateApplied: intent.predicate !== undefined, coverage: 'complete' },
      categories: [],
      timeBuckets: [],
      processedRecords: '0',
      examinedRecords: '0',
      examinedBytes: '0',
      truncated: false,
      capacityReached: false,
      bucketWidthMs: 300_000,
    }),
    setProfile: async (profileId) => { value = { ...value, profileId }; return value; },
    setFollowMode: async () => value,
    rebuild: async () => value,
  };
}

function request(
  type: string,
  payload: Record<string, unknown> = {},
  requestId = `request-${type}`,
): Record<string, unknown> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type,
    documentId: 'document',
    generation: 'generation',
    requestId,
    payload,
  };
}

function queryDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise; reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('Operations document-owned requests', () => {
  it('round trips the real client read and refuses duplicate IDs and stale epochs before inspection', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const sent: WebviewRequest[] = []; const replies: ExtensionMessage[] = [];
    const client = new VsCodeMessageClient({ postMessage(message) { sent.push(message); } }, value.snapshot);
    const hook = vi.fn(() => readOperationsConfiguration(() => undefined));
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onReadOperationsConfiguration: hook });
    try {
      const pending = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
      const wire = sent[0]!;
      expect(validateWebviewRequest(wire).ok).toBe(true);
      await controller.handleMessage({ ...wire, epoch: 2 });
      await controller.handleMessage({ ...wire, epoch: undefined });
      expect(hook).not.toHaveBeenCalled();
      await controller.handleMessage(wire);
      expect(hook).toHaveBeenCalledOnce();
      const reply = replies.find(message => message.type === 'OPERATIONS_CONFIGURATION');
      expect(reply).toMatchObject({ requestId: pending.id, epoch: 3, delivery: 'reply' });
      expect(client.accept(reply)?.type).toBe('OPERATIONS_CONFIGURATION');
      await controller.handleMessage(wire);
      expect(hook).toHaveBeenCalledOnce();
      expect(replies.at(-1)).toMatchObject({ type: 'ERROR', payload: { code: 'OPERATIONS_ADMISSION_REFUSED' } });
    } finally { controller.dispose(); }
  });

  it('aborts only the exact pending read and suppresses its eventual result', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const sent: WebviewRequest[] = []; const replies: ExtensionMessage[] = [];
    const client = new VsCodeMessageClient({ postMessage(message) { sent.push(message); } }, value.snapshot);
    const done = queryDeferred<ReturnType<typeof readOperationsConfiguration>>();
    let signal: AbortSignal | undefined;
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onReadOperationsConfiguration: current => { signal = current; return done.promise; } });
    try {
      const pending = client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
      const running = controller.handleMessage(sent[0]);
      expect(signal?.aborted).toBe(false);
      client.cancelRequest(pending.id);
      await controller.handleMessage(sent.at(-1));
      expect(signal?.aborted).toBe(true);
      done.resolve(readOperationsConfiguration(() => undefined));
      await running;
      expect(replies.filter(message => message.type === 'OPERATIONS_CONFIGURATION')).toEqual([]);
    } finally { controller.dispose(); }
  });

  it('suppresses a completed inspection after the accepted document lifecycle advances', async () => {
    let value = summary(); value.snapshot.epoch = 3;
    const sent: WebviewRequest[] = []; const replies: ExtensionMessage[] = [];
    const client = new VsCodeMessageClient({ postMessage(message) { sent.push(message); } }, value.snapshot);
    const done = queryDeferred<ReturnType<typeof readOperationsConfiguration>>();
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onReadOperationsConfiguration: () => done.promise });
    try {
      client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
      const running = controller.handleMessage(sent[0]);
      value = { ...value, snapshot: { ...value.snapshot, epoch: 4 } };
      done.resolve(readOperationsConfiguration(() => undefined));
      await running;
      expect(replies).toEqual([]);
    } finally { controller.dispose(); }
  });

  it('returns a fixed safe failure without exposing a thrown settings error', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const sent: WebviewRequest[] = []; const replies: ExtensionMessage[] = [];
    const client = new VsCodeMessageClient({ postMessage(message) { sent.push(message); } }, value.snapshot);
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onReadOperationsConfiguration: () => { throw new Error('synthetic-private-setting'); } });
    try {
      client.send('GET_OPERATIONS_CONFIGURATION', { version: 1 });
      await controller.handleMessage(sent[0]);
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({ type: 'ERROR', payload: {
        code: 'OPERATIONS_READ_FAILED', message: 'Configuration is unavailable for this reader.',
      } });
      expect(JSON.stringify(replies)).not.toContain('synthetic-private-setting');
    } finally { controller.dispose(); }
  });
});

describe('request admission side effects', () => {
  it.each(STUDIO_MCP_ACTIONS)('round trips the real client %s envelope through validation and the document hook', async action => {
    const value = summary(); value.snapshot.epoch = 3;
    const sent: WebviewRequest[] = []; const replies: ExtensionMessage[] = [];
    const client = new VsCodeMessageClient({ postMessage: message => { sent.push(message); } },
      { documentId: 'document', generation: 'generation', epoch: 3 });
    const hook = vi.fn(async (payload: StudioMcpRequest): Promise<StudioMcpReply> => {
      const common = { version: 1 as const, outcome: 'accepted' as const, snapshot: new OpsStore().snapshot(),
        access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } };
      return payload.action === 'detail' ? { ...common, action: 'detail', localEventId: payload.localEventId, event: null }
        : { ...common, action: payload.action };
    });
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onStudioMcpRequest: hook });
    try {
      client.send('STUDIO_MCP_REQUEST', action === 'detail'
        ? { version: 1, action, revision: 0, localEventId: 'event-1' } : { version: 1, action });
      const wire = sent[0]!;
      expect(validateWebviewRequest(wire).ok).toBe(true);
      for (const invalid of [{ ...wire, direction: undefined }, { ...wire, direction: 'host-to-webview' },
        { ...wire, path: 'synthetic' }, { ...wire, requestId: '' }, { ...wire, requestId: 'x'.repeat(129) },
        { ...wire, payload: { ...wire.payload, path: 'synthetic' } }]) {
        expect(validateWebviewRequest(invalid).ok).toBe(false);
        await controller.handleMessage(invalid);
      }
      expect(hook).not.toHaveBeenCalled();
      await controller.handleMessage(wire);
      expect(hook).toHaveBeenCalledExactlyOnceWith(wire.payload, expect.any(AbortSignal), expect.any(Function));
      expect(client.accept(replies.find(reply => reply.type === 'STUDIO_MCP_RESULT'))).toMatchObject({ payload: { action } });
      await controller.handleMessage(wire);
      expect(hook).toHaveBeenCalledOnce();
    } finally { controller.dispose(); }
  });

  it('cancels a real client action through the document signal and suppresses its late hook reply', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const sent: WebviewRequest[] = []; const replies: ExtensionMessage[] = [];
    const done = queryDeferred<StudioMcpReply>(); let signal: AbortSignal | undefined;
    const client = new VsCodeMessageClient({ postMessage: message => { sent.push(message); } },
      { documentId: 'document', generation: 'generation', epoch: 3 });
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onStudioMcpRequest: async (_payload, acquired) => { signal = acquired; return done.promise; } });
    try {
      const request = client.send('STUDIO_MCP_REQUEST', { version: 1, action: 'grant' });
      const pending = controller.handleMessage(sent[0]);
      expect(signal?.aborted).toBe(false);
      expect(client.cancel('mcp-action')).toEqual([request.id]);
      expect(validateWebviewRequest(sent[1]).ok).toBe(true);
      await controller.handleMessage(sent[1]);
      expect(signal?.aborted).toBe(true);
      done.resolve({ version: 1, action: 'grant', outcome: 'accepted', snapshot: new OpsStore().snapshot(),
        access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } });
      await pending;
      expect(replies.some(reply => reply.type === 'STUDIO_MCP_RESULT')).toBe(false);
      expect(client.hasPending('mcp-action')).toBe(false);
    } finally { controller.dispose(); }
  });

  it('admits the typed MCP bridge once and keeps observation cancellation separate from native grant ownership', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const grant = queryDeferred<StudioMcpReply>();
    const signals = new Map<string, AbortSignal>(); const messages: ExtensionMessage[] = [];
    const settlement = (action: Exclude<StudioMcpRequest['action'], 'detail'>): StudioMcpReply => ({ version: 1, action, outcome: 'accepted',
      snapshot: new OpsStore().snapshot(), access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } });
    const hook = vi.fn(async (action: StudioMcpRequest, signal: AbortSignal, current: () => boolean) => {
      signals.set(action.action, signal); expect(current()).toBe(true);
      return action.action === 'grant' ? grant.promise : settlement('refresh');
    });
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { messages.push(message); return true; },
    }, { onStudioMcpRequest: hook });
    const action = { ...request('STUDIO_MCP_REQUEST', { version: 1, action: 'grant' }, 'grant'), direction: 'webview-to-host', delivery: 'request', epoch: 3 };
    const pending = controller.handleMessage(action);
    await controller.handleMessage(action);
    await controller.handleMessage({ ...action, requestId: 'refresh', payload: { version: 1, action: 'refresh' } });
    expect(hook).toHaveBeenCalledTimes(2);
    expect(signals.get('grant')?.aborted).toBe(false);
    grant.resolve(settlement('grant')); await pending;
    await controller.handleMessage(action);
    expect(hook).toHaveBeenCalledTimes(2);
    expect(messages.filter(message => message.type === 'STUDIO_MCP_RESULT')).toHaveLength(2);
    controller.dispose();
  });

  it.each(['cancel', 'dispose', 'epoch', 'generation'] as const)('suppresses a late MCP grant reply after %s', async change => {
    const value = summary(); value.snapshot.epoch = 3;
    const done = queryDeferred<StudioMcpReply>(); const messages: ExtensionMessage[] = [];
    let signal: AbortSignal | undefined; let current: (() => boolean) | undefined;
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { messages.push(message); return true; },
    }, { onStudioMcpRequest: async (_request, acquired, live) => { signal = acquired; current = live; return done.promise; } });
    const action = { ...request('STUDIO_MCP_REQUEST', { version: 1, action: 'grant' }, 'grant'), direction: 'webview-to-host', delivery: 'request', epoch: 3 };
    const pending = controller.handleMessage(action);
    if (change === 'cancel') await controller.handleMessage(request('CANCEL', { targetRequestId: 'grant' }));
    if (change === 'dispose') controller.dispose();
    if (change === 'epoch') value.snapshot.epoch = 4;
    if (change === 'generation') value.snapshot.generation = 'next';
    expect(current?.()).toBe(false);
    done.resolve({ version: 1, action: 'grant', outcome: 'accepted', snapshot: new OpsStore().snapshot(),
      access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } });
    await pending;
    expect(messages.some(message => message.type === 'STUDIO_MCP_RESULT')).toBe(false);
    if (change === 'cancel' || change === 'dispose') expect(signal?.aborted).toBe(true);
    controller.dispose();
  });

  it('refuses MCP stale identity, missing epoch, unknown fields and mismatched reply ownership before delivery', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const hook = vi.fn(async (): Promise<StudioMcpReply> => ({ version: 1, action: 'revoke', outcome: 'accepted', snapshot: new OpsStore().snapshot(),
      access: { revision: 0, trusted: true, grantedCount: 0, contentEnabledCount: 0 } }));
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, { postMessage: async message => { messages.push(message); return true; } }, { onStudioMcpRequest: hook });
    const action = { ...request('STUDIO_MCP_REQUEST', { version: 1, action: 'snapshot' }), direction: 'webview-to-host', delivery: 'request', epoch: 3 };
    for (const invalid of [{ ...action, epoch: 2 }, { ...action, generation: 'old' }, { ...action, documentId: 'other' },
      { ...action, epoch: undefined }, { ...action, payload: { version: 1, action: 'snapshot', args: {} } }, { ...action, token: 'synthetic' }]) {
      await controller.handleMessage(invalid);
    }
    expect(hook).not.toHaveBeenCalled();
    await controller.handleMessage(action);
    expect(hook).toHaveBeenCalledOnce();
    expect(messages.some(message => message.type === 'STUDIO_MCP_RESULT')).toBe(false);
    controller.dispose();
  });
  it('confirms a material receipt only after successful delivery and rejects a completed duplicate', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const delivered = queryDeferred<boolean>();
    const reply = { materialProtocolVersion: 1, type: 'operation', operationId: '12345678-1234-4234-9234-123456789abc',
      state: 'verified', receiptId: '12345678-1234-4234-9234-123456789abc' } as const;
    const onMaterialRequest = vi.fn(async () => reply);
    const onMaterialDelivered = vi.fn();
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => message.type === 'MATERIAL_RESULT' ? delivered.promise : true,
    }, { onMaterialRequest, onMaterialDelivered });
    const action = { ...request('MATERIAL_SAVE_AS', { materialProtocolVersion: 1, type: 'save-as',
      selected: { materialId: reply.operationId, expectedRevision: '1' } }, 'material'), epoch: 3 };
    const pending = controller.handleMessage(action);
    await vi.waitFor(() => expect(onMaterialRequest).toHaveBeenCalledTimes(1));
    expect(onMaterialDelivered).not.toHaveBeenCalled();
    delivered.resolve(true); await pending;
    expect(onMaterialDelivered).toHaveBeenCalledWith(reply);
    await controller.handleMessage(action);
    expect(onMaterialRequest).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it.each(['cancel', 'dispose', 'epoch', 'generation', 'delivery-failed'] as const)('suppresses material delivery proof after %s', async change => {
    const value = summary(); value.snapshot.epoch = 3;
    const result = queryDeferred<import('../../src/shared/contracts/material-wire').MaterialWireReply>();
    const messages: ExtensionMessage[] = [];
    const onMaterialDelivered = vi.fn();
    let signal: AbortSignal | undefined;
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { messages.push(message); return change !== 'delivery-failed'; },
    }, { onMaterialRequest: async (_request, currentSignal) => { signal = currentSignal; return result.promise; }, onMaterialDelivered });
    const pending = controller.handleMessage({ ...request('MATERIAL_INSPECT', { materialProtocolVersion: 1, type: 'inspect',
      operationId: '12345678-1234-4234-9234-123456789abc' }, 'material'), epoch: 3 });
    if (change === 'cancel') await controller.handleMessage(request('CANCEL', { targetRequestId: 'material' }));
    if (change === 'dispose') controller.dispose();
    if (change === 'epoch') value.snapshot.epoch = 4;
    if (change === 'generation') value.snapshot.generation = 'new-generation';
    result.resolve({ materialProtocolVersion: 1, type: 'operation', operationId: '12345678-1234-4234-9234-123456789abc', state: 'cancelled' });
    await pending;
    expect(onMaterialDelivered).not.toHaveBeenCalled();
    if (change !== 'delivery-failed') expect(messages.filter(message => message.type === 'MATERIAL_RESULT')).toHaveLength(0);
    if (change === 'cancel' || change === 'dispose') expect(signal?.aborted).toBe(true);
    controller.dispose();
  });

  it('keeps Sessions attention and direct-open actions independent from cached list cancellation', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const listing = queryDeferred<import('../../src/shared/contracts/studio-sessions').StudioSessionsReply>();
    const signals = new Map<string, AbortSignal>();
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, { postMessage: async () => true }, {
      onSessionsRequest: async (action, signal) => {
        signals.set(action.type, signal);
        return action.type === 'list' ? listing.promise : { version: 1, revision: action.revision, type: 'done', outcome: 'accepted' };
      },
    });
    const scope = { provider: 'codex', sourceId: 'synthetic', sort: 'activity' };
    const pending = controller.handleMessage({ ...request('SESSIONS_REQUEST', { version: 1, revision: 1, scope, type: 'list' }, 'list'), epoch: 3 });
    await controller.handleMessage({ ...request('SESSIONS_REQUEST', { version: 1, revision: 1, scope, type: 'attention', active: true }, 'attention'), epoch: 3 });
    await controller.handleMessage({ ...request('SESSIONS_REQUEST', { version: 1, revision: 1, scope, type: 'open',
      selected: { sourceId: 'synthetic', generation: 'g', nativeId: 'row' } }, 'open'), epoch: 3 });
    expect(signals.get('list')?.aborted).toBe(false);
    listing.resolve({ version: 1, revision: 1, type: 'page', enabled: true, sources: [], rows: [] });
    await pending; controller.dispose();
  });

  it('keeps overlapping Sessions read projections and a native action independently admitted', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const replies: ExtensionMessage[] = [];
    const signals: AbortSignal[] = [];
    const gates = Array.from({ length: 4 }, () => queryDeferred<StudioSessionsReply>());
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onSessionsRequest: async (_action, signal) => {
      const index = signals.length; signals.push(signal); return gates[index]!.promise;
    } });
    const scope = { provider: 'all', sort: 'activity' };
    const work = ['connect', 'collections-list', 'collections-list', 'previews-list'].map((type, index) =>
      controller.handleMessage({ ...request('SESSIONS_REQUEST', { version: 1, revision: 1, scope, type,
        ...(type === 'connect' ? { providerId: 'codex', operationId: '11111111-1111-4111-8111-111111111111' } : {}) }, `projection-${index}`), epoch: 3 }));
    try {
      // Real DocumentController -> RequestRegistry -> CancellationRegistry.startLatest.
      expect(signals).toHaveLength(4);
      expect(signals.map(signal => signal.aborted)).toEqual([false, false, false, false]);
    } finally {
      for (const gate of gates) gate.resolve({ version: 1, revision: 1, type: 'done', outcome: 'cancelled' });
      await Promise.all(work); controller.dispose();
    }
    expect(replies.filter(reply => reply.type === 'SESSIONS_RESULT')).toHaveLength(4);
  });

  it.each(['cancel', 'dispose', 'epoch', 'generation'] as const)('fences independent Sessions read replies after %s', async change => {
    const value = summary(); value.snapshot.epoch = 3;
    const replies: ExtensionMessage[] = []; const signals: AbortSignal[] = [];
    const gates = Array.from({ length: 3 }, () => queryDeferred<StudioSessionsReply>());
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async message => { replies.push(message); return true; },
    }, { onSessionsRequest: async (_action, signal) => {
      const index = signals.length; signals.push(signal); return gates[index]!.promise;
    } });
    const work = ['collections-list', 'collections-list', 'previews-list'].map((type, index) => controller.handleMessage({
      ...request('SESSIONS_REQUEST', { version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type }, `read-${index}`), epoch: 3,
    }));
    try {
      if (change === 'cancel') {
        await controller.handleMessage(request('CANCEL', { targetRequestId: 'read-1' }));
        expect(signals.map(signal => signal.aborted)).toEqual([false, true, false]);
      } else if (change === 'dispose') {
        controller.dispose(); expect(signals.every(signal => signal.aborted)).toBe(true);
      } else if (change === 'epoch') value.snapshot.epoch = 4;
      else value.snapshot.generation = 'replacement';
    } finally {
      for (const gate of gates) gate.resolve({ version: 1, revision: 1, type: 'done', outcome: 'cancelled' });
      await Promise.all(work); controller.dispose();
    }
    expect(replies.filter(reply => reply.type === 'SESSIONS_RESULT').map(reply => reply.requestId))
      .toEqual(change === 'cancel' ? ['read-0', 'read-2'] : []);
  });

  it('registers Studio cancellation before effects and rejects duplicate action IDs after completion', async () => {
    const result = queryDeferred<import('../../src/shared/contracts/intake').IntakeStatusReply>();
    let signal: AbortSignal | undefined;
    const onStudioIntake = vi.fn(async (_message, actionSignal: AbortSignal, current: () => boolean) => {
      signal = actionSignal;
      expect(current()).toBe(true);
      return result.promise;
    });
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), { postMessage: async (message) => { messages.push(message); return true; } }, { onStudioIntake });
    const intake = request('STUDIO_INTAKE', { intakeProtocolVersion: 1, type: 'pick-files' }, 'intake');
    const pending = controller.handleMessage(intake);
    await controller.handleMessage(intake);
    expect(onStudioIntake).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);
    result.resolve({ intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Opened.' });
    await pending;
    await controller.handleMessage(intake);
    expect(onStudioIntake).toHaveBeenCalledTimes(1);
    expect(messages.filter((message) => message.type === 'STUDIO_INTAKE_RESULT')).toHaveLength(1);
    controller.dispose();
  });

  it('supersedes Studio actions independently from an active row request', async () => {
    const intakeResult = queryDeferred<import('../../src/shared/contracts/intake').IntakeStatusReply>();
    const rowResult = queryDeferred<RowPage>();
    let intakeSignal: AbortSignal | undefined;
    let rowSignal: AbortSignal | undefined;
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController({ ...fakeSession(), getRows: async (_request, signal) => {
      rowSignal = signal;
      return rowResult.promise;
    } }, { postMessage: async (message) => { messages.push(message); return true; } }, {
      onStudioIntake: async (_message, signal) => { intakeSignal = signal; return intakeResult.promise; },
      onStudioConnect: async () => ({ intakeProtocolVersion: 1, type: 'status', state: 'idle', text: 'Finished.' }),
    });
    const rows = controller.handleMessage(request('GET_ROWS', { limit: 1 }, 'rows'));
    const intake = controller.handleMessage(request('STUDIO_INTAKE', { intakeProtocolVersion: 1, type: 'pick-files' }, 'old-intake'));
    await controller.handleMessage(request('STUDIO_CONNECT', {}, 'new-connect'));
    expect(intakeSignal?.aborted).toBe(true);
    expect(rowSignal?.aborted).toBe(false);
    intakeResult.resolve({ intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Stale.' });
    await intake;
    rowResult.resolve(await fakeSession().getRows({ limit: 1 }, new AbortController().signal));
    await rows;
    expect(messages.filter((message) => message.type === 'STUDIO_INTAKE_RESULT').map((message) => message.requestId)).toEqual(['new-connect']);
    expect(messages.some((message) => message.type === 'ROWS' && message.requestId === 'rows')).toBe(true);
    controller.dispose();
  });

  it('refuses a Studio retry reentered during replacement and after cancelActive', async () => {
    const messages: ExtensionMessage[] = [];
    const old = queryDeferred<import('../../src/shared/contracts/intake').IntakeStatusReply>();
    const replacement = request('STUDIO_CONNECT', {}, 'replacement');
    const result = { intakeProtocolVersion: 1, type: 'status', state: 'idle', text: 'Finished.' } as const;
    let onAbort: Promise<void> | undefined;
    const onStudioConnect = vi.fn(async () => result);
    const controller = new DocumentController(fakeSession(), {
      postMessage: async message => { messages.push(message); return true; },
    }, {
      onStudioIntake: async (_request, signal) => {
        signal.addEventListener('abort', () => { onAbort = controller.handleMessage(replacement); }, { once: true });
        return old.promise;
      },
      onStudioConnect,
    });

    const pending = controller.handleMessage(request('STUDIO_INTAKE', { intakeProtocolVersion: 1, type: 'pick-files' }, 'old'));
    await controller.handleMessage(replacement);
    await onAbort;
    old.resolve(result);
    await pending;
    controller.cancelActive();
    await controller.handleMessage(replacement);

    expect(onStudioConnect).toHaveBeenCalledOnce();
    expect(messages.map(message => [message.type, message.requestId])).toEqual([
      ['ERROR', 'replacement'],
      ['STUDIO_INTAKE_RESULT', 'replacement'],
      ['ERROR', 'replacement'],
    ]);
    expect(messages.filter(message => message.type === 'ERROR').map(message => message.payload.code))
      .toEqual(['STUDIO_ADMISSION_REFUSED', 'STUDIO_ADMISSION_REFUSED']);
    controller.dispose();
  });

  it.each(['cancel', 'dispose', 'epoch', 'generation'] as const)('suppresses a late Studio result after %s', async (change) => {
    const result = queryDeferred<import('../../src/shared/contracts/intake').IntakeStatusReply>();
    const value = summary(); value.snapshot.epoch = 3;
    let current: (() => boolean) | undefined;
    let signal: AbortSignal | undefined;
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { onStudioConnect: async (actionSignal, isCurrent) => { signal = actionSignal; current = isCurrent; return result.promise; } });
    const pending = controller.handleMessage({ ...request('STUDIO_CONNECT', {}, 'connect'), epoch: 3 });
    expect(current?.()).toBe(true);
    if (change === 'cancel') await controller.handleMessage(request('CANCEL', { targetRequestId: 'connect' }));
    if (change === 'dispose') controller.dispose();
    if (change === 'epoch') value.snapshot.epoch = 4;
    if (change === 'generation') value.snapshot.generation = 'new-generation';
    expect(current?.()).toBe(false);
    if (change === 'cancel' || change === 'dispose') expect(signal?.aborted).toBe(true);
    result.resolve({ intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Late result.' });
    await pending;
    expect(messages.filter((message) => message.type === 'STUDIO_INTAKE_RESULT')).toEqual([]);
    controller.dispose();
  });

  it('refuses omitted Studio epochs and wrong document IDs without invoking a picker', async () => {
    const value = summary(); value.snapshot.epoch = 3;
    const onStudioConnect = vi.fn();
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => value }, { postMessage: async () => true }, { onStudioConnect });
    await controller.handleMessage(request('STUDIO_CONNECT'));
    await controller.handleMessage({ ...request('STUDIO_CONNECT'), documentId: 'other', epoch: 3 });
    expect(onStudioConnect).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('keeps the admitted rebuild publishable after rejecting its duplicate id', async () => {
    const result = queryDeferred<DocumentSummary>();
    const rebuild = vi.fn(async () => result.promise);
    const beforeRebuild = vi.fn();
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController({ ...fakeSession(), rebuild }, {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { beforeRebuild });
    const first = controller.handleMessage(request('REBUILD_INDEX', {}, 'rebuild'));
    await controller.handleMessage(request('REBUILD_INDEX', {}, 'rebuild'));
    result.resolve(summary());
    await first;

    try {
      expect(rebuild).toHaveBeenCalledTimes(1);
      expect(beforeRebuild).toHaveBeenCalledTimes(1);
      expect(messages.filter((message) => message.type === 'OPENED')).toMatchObject([
        { requestId: 'rebuild', payload: { snapshot: { generation: 'generation' } } },
      ]);
    } finally { controller.dispose(); }
  });

  it('does not observe or consume first-row lifecycle state for a rejected duplicate', async () => {
    const pending = queryDeferred<{ fields: never[]; totalFields: number; complete: boolean }>();
    const onFirstRowsRequest = vi.fn();
    const onFirstRowsResult = vi.fn();
    const events: ObservabilityEvent[] = [];
    const controller = new DocumentController({ ...fakeSession(), getSchema: async () => pending.promise }, {
      postMessage: async () => true,
    }, { onFirstRowsRequest, onFirstRowsResult, onQueryOperation: (event) => { events.push(event); } });
    const first = controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 1 }, 'owned'));
    await controller.handleMessage(request('GET_ROWS', { limit: 1 }, 'owned'));

    try {
      expect(onFirstRowsRequest).not.toHaveBeenCalled();
      expect(onFirstRowsResult).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      await controller.handleMessage(request('GET_ROWS', { limit: 1 }, 'rows'));
      expect(onFirstRowsRequest).toHaveBeenCalledTimes(1);
      expect(onFirstRowsResult).toHaveBeenCalledTimes(1);
      expect(events.map((event) => event.name)).toEqual(['jsonlview.query.started', 'jsonlview.query.settled']);
      expect(events.map((event) => event.attributes.request_seq)).toEqual([1, 1]);
    } finally {
      pending.resolve({ fields: [], totalFields: 0, complete: true });
      await first;
      controller.dispose();
    }
  });

  it.each(['GET_ROWS', 'SET_PROFILE', 'REBUILD_INDEX'] as const)('keeps delivered lineage and graph authority when rejecting duplicate %s', async (duplicateType) => {
    const source = lineageRow(600, { parentId: 'target', evidence: [lineageEvidence('messageId', 'uuid'), lineageEvidence('parentId', 'parentUuid')] });
    source.ref = { ...source.ref, generation: 'generation' };
    const baseSession = fakeSession();
    const pending = queryDeferred<{ fields: never[]; totalFields: number; complete: boolean }>();
    const session: JsonlSessionPort = { ...baseSession,
      getRows: async () => ({ ...await baseSession.getRows({ limit: 1 }, new AbortController().signal), rows: [source] }),
      getSchema: async () => pending.promise,
    };
    const graph = new DocumentGraphController({ getSummary: session.getSummary,
      getGraphRows: async () => ({ ...await baseSession.getRows({ limit: 1 }, new AbortController().signal), rows: [source] }),
      validateObservedSource: async () => true,
    }, () => true);
    const invalidateGraph = vi.spyOn(graph, 'invalidate');
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(session, {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { graph });
    await controller.handleMessage(request('GET_ROWS', { limit: 1 }, 'page'));
    const first = controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 1 }, 'owned'));
    const payload = duplicateType === 'GET_ROWS' ? { limit: 1 }
      : duplicateType === 'SET_PROFILE' ? { profileId: 'generic' } : {};
    await controller.handleMessage(request(duplicateType, payload, 'owned'));

    try {
      expect(invalidateGraph).not.toHaveBeenCalled();
      await controller.handleMessage(request('LOOKUP_LINEAGE_RECORD', { sourceRef: source.ref, relation: 'parent' }, 'lookup'));
      expect(messages.filter((message) => message.requestId === 'lookup')).toMatchObject([
        { type: 'LINEAGE_LOOKUP_RESULT', payload: { status: 'unavailable' } },
      ]);
    } finally {
      pending.resolve({ fields: [], totalFields: 0, complete: true });
      await first;
      controller.dispose();
      invalidateGraph.mockRestore();
    }
  });
});

describe('Host raw export authority', () => {
  it('captures only successfully delivered current queries, not rejected or failed requests', async () => {
    const session = fakeSession();
    const accepted = vi.fn();
    let delivered = false;
    const controller = new DocumentController(session, { postMessage: async () => delivered }, { onAcceptedRawQuery: accepted });
    const predicate = { op: 'text_search', value: 'first', caseSensitive: false };
    await controller.handleMessage(request('GET_ROWS', { limit: 2, predicate }));
    expect(accepted).not.toHaveBeenCalled();
    delivered = true;
    await controller.handleMessage(request('GET_ROWS', { limit: 2, predicate }));
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted.mock.calls[0]?.[1]).toEqual(predicate);
    session.getRows = async () => { throw new Error('failed'); };
    await controller.handleMessage(request('GET_ROWS', { limit: 2, predicate: { ...predicate, value: 'failed' } }));
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it('rejects a late delivered query superseded while awaiting postMessage', async () => {
    const session = fakeSession();
    const accepted = vi.fn();
    const pending = queryDeferred<boolean>();
    let rows = 0;
    const controller = new DocumentController(session, { postMessage: async (message) => message.type === 'ROWS' && ++rows === 1 ? pending.promise : true }, { onAcceptedRawQuery: accepted });
    const first = controller.handleMessage(request('GET_ROWS', { limit: 2, predicate: { op: 'text_search', value: 'old', caseSensitive: false } }, 'first'));
    await vi.waitFor(() => expect(rows).toBe(1));
    await controller.handleMessage(request('GET_ROWS', { limit: 2, predicate: { op: 'text_search', value: 'new', caseSensitive: false } }, 'second'));
    pending.resolve(true);
    await first;
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted.mock.calls[0]?.[1]).toMatchObject({ value: 'new' });
  });

  it('does not capture query or detail delivery after a profile change during the post await', async () => {
    const session = fakeSession();
    const current = session.getSummary();
    const accepted = vi.fn();
    const selected = vi.fn();
    const controller = new DocumentController(session, { postMessage: async () => { current.profileEpoch = (current.profileEpoch ?? 0) + 1; return true; } },
      { onAcceptedRawQuery: accepted, onAcceptedRawSelection: selected });
    await controller.handleMessage(request('GET_ROWS', { limit: 2 }));
    const ref = { generation: 'generation', ordinal: '0', byteStart: '0', byteEndExclusive: '1', contentByteLength: '1', delimiterByteLength: 1, parseState: 'valid' };
    await controller.handleMessage(request('GET_DETAIL', { ref }));
    expect(accepted).not.toHaveBeenCalled();
    expect(selected).not.toHaveBeenCalled();
  });
});

describe('read-only text host handoff', () => {
  it('accepts only a matching current record reference without reading detail into IPC', async () => {
    const open = vi.fn();
    const detail = vi.fn();
    const session = fakeSession();
    session.getDetail = detail;
    const post = vi.fn(async () => true);
    const controller = new DocumentController(session, { postMessage: post }, { onOpenRecordText: open });
    const ref = { generation: 'generation', ordinal: '0', byteStart: '0', byteEndExclusive: '3', contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' };
    await controller.handleMessage(request('OPEN_RECORD_TEXT', { ref }));
    expect(open).toHaveBeenCalledWith(ref, expect.any(Function));
    expect(detail).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    await controller.handleMessage(request('OPEN_RECORD_TEXT', { ref: { ...ref, generation: 'old' } }));
    await controller.handleMessage(request('OPEN_RECORD_TEXT', { ref, path: '/untrusted' }));
    expect(open).toHaveBeenCalledTimes(1);
    controller.dispose();
    expect(open.mock.calls[0]?.[1]()).toBe(false);
  });
});

describe('Navigator bridge handoff', () => {
  const opened = {
    version: 1 as const,
    status: 'opened' as const,
    enabled: 'enabled' as const,
    authorization: 'granted' as const,
    authorizationReadback: 'confirmed' as const,
    action: 'focus-sessions' as const,
    targetDocumentId: 'document',
    sourceId: 'codex-source',
  };

  it('publishes only a Host-validated result as NAVIGATOR_STATUS', async () => {
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { onOpenSessionNavigator: async () => opened });

    await controller.handleMessage(request('OPEN_SESSION_NAVIGATOR'));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: 'NAVIGATOR_STATUS', requestId: 'request-OPEN_SESSION_NAVIGATOR', payload: opened });
  });

  it('rejects an untyped Host handoff without mutating Navigator state', async () => {
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { onOpenSessionNavigator: async () => ({ status: 'opened' }) });

    await controller.handleMessage(request('OPEN_SESSION_NAVIGATOR'));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: 'ERROR', payload: { code: 'NAVIGATOR_RESULT_INVALID', recoverable: true } });
  });
});

describe('GET_ROWS local operation observations', () => {
  function fixture() {
    const session = fakeSession();
    const events: ObservabilityEvent[] = [];
    const messages: ExtensionMessage[] = [];
    const channel: MessageChannel = { postMessage: async (message) => { messages.push(message); return true; } };
    const controller = new DocumentController(session, channel, { onQueryOperation: (event) => { events.push(event); } });
    return { session, events, messages, channel, controller };
  }

  it('pairs starts and terminals with per-controller sequence, including empty rows', async () => {
    const f = fixture();
    await f.controller.handleMessage(request('READY'));
    await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'private-request-one'));
    await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'private-request-two'));
    expect(f.events.map((event) => [event.name, event.attributes.request_seq])).toEqual([
      ['jsonlview.query.started', 1], ['jsonlview.query.settled', 1],
      ['jsonlview.query.started', 2], ['jsonlview.query.settled', 2],
    ]);
    expect(f.events[1]?.attributes).toEqual({ stage: 'get_rows', request_seq: 1,
      outcome: 'completed', delivery: 'accepted', abort_observed: false, duration_ms: expect.any(Number), rows: 0 });
    expect(f.events[1]?.attributes.duration_ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(f.events)).not.toMatch(/private-request|documentId|generation|epoch|fixture.jsonl/u);
    const allowed = new Set(['stage', 'request_seq', 'outcome', 'delivery', 'abort_observed', 'duration_ms', 'rows']);
    expect(f.events.every((event) => Object.keys(event.attributes).every((key) => allowed.has(key)))).toBe(true);
    const second = fixture();
    await second.controller.handleMessage(request('GET_ROWS', { limit: 10 }));
    expect(second.events[0]?.attributes.request_seq).toBe(1);
  });

  it('retires the request before its terminal observer can reuse the same ID', async () => {
    const events: ObservabilityEvent[] = [];
    const messages: ExtensionMessage[] = [];
    const query = request('GET_ROWS', { limit: 10 }, 'reused-query');
    let replay: Promise<void> | undefined;
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => { messages.push(message); return true; },
    }, {
      onQueryOperation: (event) => {
        events.push(event);
        if (event.name === 'jsonlview.query.settled' && event.attributes.request_seq === 1) {
          replay = controller.handleMessage(query);
        }
      },
    });

    await controller.handleMessage(query);
    expect(replay).toBeDefined();
    await replay;

    expect(events.map((event) => [event.name, event.attributes.request_seq])).toEqual([
      ['jsonlview.query.started', 1], ['jsonlview.query.settled', 1],
      ['jsonlview.query.started', 2], ['jsonlview.query.settled', 2],
    ]);
    expect(messages.map((message) => message.type)).toEqual(['ROWS', 'ROWS']);
  });

  it('reads and posts rows without requesting execution timings when observation is disabled', async () => {
    const session = fakeSession();
    const getRows = vi.fn(session.getRows);
    session.getRows = getRows;
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(session, {
      postMessage: async (message) => { messages.push(message); return true; },
    });

    await controller.handleMessage(request('GET_ROWS', { limit: 10 }));

    expect(getRows).toHaveBeenCalledTimes(1);
    expect(getRows.mock.calls[0]?.[0]).not.toHaveProperty('onTiming');
    expect(messages.map((message) => message.type)).toEqual(['ROWS']);
  });

  it.each([false, true])('carries internal timings with read diagnostics=%s only to the local terminal event', async (withReads) => {
    const f = fixture();
    const page = await f.session.getRows({ limit: 10 }, new AbortController().signal);
    f.session.getRows = async (pageRequest) => {
      pageRequest.onTiming?.({
        queueWaitMs: 3,
        engineExecMs: 7,
        queueBlockedBy: 'index_more',
        indexWorkMs: 2,
        readWaitMs: 1,
        ...(withReads ? { readCalls: 2, readBytes: 16, readMaxWaitMs: 1 } : {}),
        parseMs: 1,
        projectionMs: 0,
        snapshotCheckMs: 1,
      });
      return page;
    };

    await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }));

    expect(f.events[1]?.attributes).toMatchObject({
      queue_wait_ms: 3,
      engine_exec_ms: 7,
      queue_blocked_by: 'index_more',
      index_work_ms: 2,
      read_wait_ms: 1,
      ...(withReads ? { read_calls: 2, read_bytes: 16, read_max_wait_ms: 1 } : {}),
      parse_ms: 1,
      projection_ms: 0,
      snapshot_check_ms: 1,
    });
    expect(f.messages[0]?.type).toBe('ROWS');
    if (!withReads) expect(f.events[1]?.attributes).not.toHaveProperty('read_calls');
    expect(JSON.stringify(f.messages)).not.toMatch(/queue_wait_ms|engine_exec_ms|queue_blocked_by|read_calls|read_bytes|read_max_wait_ms/u);
  });

  it('does not observe rejected identities, invalid requests, or non-query operations', async () => {
    const f = fixture();
    await f.controller.handleMessage(request('GET_ROWS', { limit: 0 }));
    await f.controller.handleMessage({ ...request('GET_ROWS', { limit: 10 }), generation: 'other' });
    await f.controller.handleMessage({ ...request('GET_ROWS', { limit: 10 }), documentId: 'other' });
    await f.controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 10 }));
    expect(f.events).toEqual([]);
    expect(f.messages.map((message) => message.type)).toEqual(['ERROR', 'ERROR', 'ERROR', 'SCHEMA']);
  });

  it('distinguishes a rejected ROWS post from a failed operation', async () => {
    const f = fixture();
    f.channel.postMessage = async () => false;
    await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }));
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'completed', delivery: 'rejected' });
    expect(f.events).toHaveLength(2);
  });

  it('records a failed ROWS post even if sending the existing error response also fails', async () => {
    const f = fixture();
    const error = new TypeError('private delivery body at C:/secret/file.jsonl');
    f.channel.postMessage = async () => { throw error; };
    await expect(f.controller.handleMessage(request('GET_ROWS', { limit: 10 }))).rejects.toBe(error);
    expect(f.events).toHaveLength(2);
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'failed', delivery: 'failed', error_name: 'TypeError' });
    expect(JSON.stringify(f.events)).not.toContain('private');
  });

  it('classifies failures with fixed metadata while preserving the existing error response', async () => {
    const f = fixture();
    const error = Object.assign(new Error('private query value at C:/secret/file.jsonl'), { name: 'PrivateError', code: 'private' });
    f.session.getRows = async () => { throw error; };
    await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }));
    expect(f.messages[0]).toMatchObject({ type: 'ERROR', payload: { code: 'REQUEST_FAILED', message: error.message } });
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'failed', delivery: 'skipped', error_name: 'UnknownError' });
    expect(JSON.stringify(f.events)).not.toMatch(/private|PrivateError|secret/u);
  });

  it.each(['cancelled', 'stale'] as const)('keeps failed delivery separate from a later %s gate', async (outcome) => {
    const f = fixture();
    const delivered = queryDeferred<boolean>();
    let current = summary();
    f.session.getSummary = () => current;
    f.channel.postMessage = async (message) => { f.messages.push(message); return delivered.promise; };
    const handling = f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'old'));
    await vi.waitFor(() => expect(f.messages).toHaveLength(1));
    if (outcome === 'cancelled') await f.controller.handleMessage(request('CANCEL', { targetRequestId: 'old' }));
    else current = { ...current, snapshot: { ...current.snapshot, generation: 'private-new' } };
    delivered.reject(new Error('private failed delivery'));
    await handling;
    expect(f.events).toHaveLength(2);
    expect(f.events[1]?.attributes).toMatchObject({ outcome, delivery: 'failed', abort_observed: outcome === 'cancelled' });
    if (outcome === 'stale') expect(f.events[1]?.attributes.stale_reason).toBe('generation');
    expect(f.messages.map((message) => message.type)).toEqual(['ROWS']);
  });

  it.each(['document', 'generation', 'epoch'] as const)('records the original %s stale gate without raw identity', async (field) => {
    const f = fixture();
    const page = await f.session.getRows({ limit: 10 }, new AbortController().signal);
    const pending = queryDeferred<RowPage>();
    let current = summary();
    f.session.getSummary = () => current;
    f.session.getRows = () => pending.promise;
    const handling = f.controller.handleMessage(request('GET_ROWS', { limit: 10 }));
    current = { ...current, snapshot: { ...current.snapshot,
      ...(field === 'document' ? { documentId: 'private-new-document' }
        : field === 'generation' ? { generation: 'private-new-generation' } : { epoch: 2 }) } };
    pending.resolve(page);
    await handling;
    expect(f.messages).toEqual([]);
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'stale', delivery: 'skipped', stale_reason: field });
    expect(JSON.stringify(f.events)).not.toContain('private-new');
  });

  it('records staleness at the second identity gate instead of mislabelling delivery rejection', async () => {
    const f = fixture();
    const current = summary();
    let reads = 0;
    f.session.getSummary = () => ++reads <= 2 ? current
      : { ...current, snapshot: { ...current.snapshot, generation: 'new' } };
    await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }));
    expect(reads).toBe(3);
    expect(f.messages).toEqual([]);
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'stale', delivery: 'skipped', stale_reason: 'generation' });
  });

  it('observes cooperative cancellation only when the existing handler settles', async () => {
    const f = fixture();
    const pending = queryDeferred<RowPage>();
    f.session.getRows = () => pending.promise;
    const handling = f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'old'));
    await f.controller.handleMessage(request('CANCEL', { targetRequestId: 'old' }));
    expect(f.events).toHaveLength(1);
    pending.reject(new Error('private abort reason'));
    await handling;
    expect(f.events).toHaveLength(2);
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'cancelled', delivery: 'skipped', abort_observed: true });
    expect(f.events[1]?.attributes).not.toHaveProperty('error_name');
    expect(f.messages).toEqual([]);
  });

  it.each(['cancel', 'supersede', 'dispose'] as const)('preserves non-cooperative late delivery after %s', async (action) => {
    const f = fixture();
    const page = await f.session.getRows({ limit: 10 }, new AbortController().signal);
    const pending = queryDeferred<RowPage>();
    let calls = 0;
    f.session.getRows = () => ++calls === 1 ? pending.promise : Promise.resolve(page);
    const handling = f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'old'));
    if (action === 'cancel') await f.controller.handleMessage(request('CANCEL', { targetRequestId: 'old' }));
    else if (action === 'supersede') await f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'new'));
    else f.controller.dispose();
    pending.resolve(page);
    await handling;
    expect(f.messages.some((message) => message.type === 'ROWS' && message.requestId === 'old')).toBe(true);
    const terminals = f.events.filter((event) => event.name === 'jsonlview.query.settled' && event.attributes.request_seq === 1);
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.attributes).toMatchObject({ outcome: 'completed', delivery: 'accepted', abort_observed: true });
  });

  it('does not rewrite a successful post when cancellation arrives during its acknowledgement', async () => {
    const f = fixture();
    const delivered = queryDeferred<boolean>();
    f.channel.postMessage = async (message) => { f.messages.push(message); return delivered.promise; };
    const handling = f.controller.handleMessage(request('GET_ROWS', { limit: 10 }, 'old'));
    await vi.waitFor(() => expect(f.messages).toHaveLength(1));
    await f.controller.handleMessage(request('CANCEL', { targetRequestId: 'old' }));
    delivered.resolve(true);
    await handling;
    expect(f.events[1]?.attributes).toMatchObject({ outcome: 'completed', delivery: 'accepted', abort_observed: true });
    expect(f.events).toHaveLength(2);
  });

  it('contains observer failures at both start and terminal without changing messages', async () => {
    const session = fakeSession();
    const messages: ExtensionMessage[] = [];
    let calls = 0;
    const controller = new DocumentController(session, { postMessage: async (message) => { messages.push(message); return true; } }, {
      onQueryOperation: () => { calls += 1; throw new Error('observer failed'); },
    });
    await expect(controller.handleMessage(request('GET_ROWS', { limit: 10 }))).resolves.toBeUndefined();
    expect(calls).toBe(2);
    expect(messages.map((message) => message.type)).toEqual(['ROWS']);
  });

  it('preserves the failed-operation response when both observations throw', async () => {
    const session = fakeSession();
    const error = new Error('original query failure');
    session.getRows = async () => { throw error; };
    const messages: ExtensionMessage[] = [];
    let observations = 0;
    const controller = new DocumentController(session, { postMessage: async (message) => { messages.push(message); return true; } }, {
      onQueryOperation: () => { observations += 1; throw new Error('observer failed'); },
    });
    await expect(controller.handleMessage(request('GET_ROWS', { limit: 10 }))).resolves.toBeUndefined();
    expect(observations).toBe(2);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: 'ERROR', payload: { code: 'REQUEST_FAILED', message: error.message } });
  });
});

describe('document controller', () => {
  it('publishes temporary metadata on the cold handshake and gates native Save As by envelope identity', async () => {
    const messages: ExtensionMessage[] = [];
    const saves: Array<() => boolean> = [];
    const controller = new DocumentController(fakeSession(), { postMessage: async (message) => { messages.push(message); return true; } }, {
      getPreviewStatus: () => ({ status: 'temporary', recordCount: 2, sizeBytes: 24, savedCopy: false }),
      onSavePreviewAs: async (current) => { saves.push(current); },
    });
    await controller.handleMessage(request('READY'));
    expect(messages.map((message) => message.type)).toEqual(['OPENED', 'PREVIEW_STATUS']);
    await controller.handleMessage({ ...request('SAVE_PREVIEW_AS'), documentId: 'other' });
    await controller.handleMessage({ ...request('SAVE_PREVIEW_AS'), generation: 'old' });
    await controller.handleMessage(request('SAVE_PREVIEW_AS', { path: 'untrusted' }));
    expect(saves).toHaveLength(0);
    await controller.handleMessage(request('SAVE_PREVIEW_AS'));
    expect(saves).toHaveLength(1); expect(saves[0]!()).toBe(true);
    controller.dispose(); expect(saves[0]!()).toBe(false);
  });

  it('responds to READY with the current document summary', async () => {
    const messages: ExtensionMessage[] = [];
    const channel: MessageChannel = {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    };
    const controller = new DocumentController(fakeSession(), channel);
    await controller.handleMessage(request('READY'));
    expect(messages[0]?.type).toBe('OPENED');
  });

  it('publishes current Navigator visibility only after the editor accepts OPENED', async () => {
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { getNavigatorVisibility: () => true });

    await controller.handleMessage(request('READY'));

    expect(messages.map((message) => message.type)).toEqual(['OPENED', 'NAVIGATOR_VISIBILITY']);
    expect(messages[1]).toMatchObject({ documentId: 'document', generation: 'generation', requestId: '', payload: { visible: true } });
  });

  it('reports a failed OPENED delivery and does not run post-handshake actions', async () => {
    const deliveries: boolean[] = [];
    let readyActions = 0;
    const controller = new DocumentController(fakeSession(), {
      postMessage: async () => false,
    }, {
      onOpenedDelivery: (delivered) => { deliveries.push(delivered); },
      onReady: () => { readyActions += 1; },
    });

    await controller.handleMessage(request('READY'));

    expect(deliveries).toEqual([false]);
    expect(readyActions).toBe(0);
  });

  it('records READY only after validating its document identity', async () => {
    let readyReceipts = 0;
    const controller = new DocumentController(fakeSession(), {
      postMessage: async () => true,
    }, {
      onReadyReceived: () => { readyReceipts += 1; },
    });
    const wrongDocument = request('READY');
    wrongDocument.documentId = 'another-document';

    await controller.handleMessage(wrongDocument);
    await controller.handleMessage(request('READY'));

    expect(readyReceipts).toBe(1);
  });

  it('records a rejected first row post and its successful retry', async () => {
    const events: string[] = [];
    let rowPosts = 0;
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => message.type !== 'ROWS' || ++rowPosts > 1,
    }, {
      onFirstRowsRequest: () => { events.push('requested'); },
      onFirstRowsResult: ({ status, rows, indexedRecords }) => {
        events.push([status, rows, indexedRecords].join(':'));
      },
    });

    await controller.handleMessage(request('GET_ROWS', { limit: 100 }, 'rows-1'));
    await controller.handleMessage(request('GET_ROWS', { limit: 100 }, 'rows-2'));
    await controller.handleMessage(request('GET_ROWS', { limit: 100 }, 'rows-3'));

    expect(events).toEqual(['requested', 'rejected:0:0', 'posted:0:0']);
  });

  it('hands a bounded diagnostic banner action to the host without a data response', async () => {
    const diagnostics: Array<{ code: string; message: string; action?: 'explain' | 'copy' }> = [];
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    }, {
      onDiagnosticError: (diagnostic) => { diagnostics.push(diagnostic); },
    });

    await controller.handleMessage(request('DIAGNOSE_ERROR', {
      code: 'REQUEST_FAILED',
      message: 'The request failed.',
      action: 'copy',
    }));
    const stale = request('DIAGNOSE_ERROR', {
      code: 'STALE_GENERATION',
      message: 'The banner was retained across a refresh.',
      action: 'explain',
    }, 'stale-diagnostic');
    stale.generation = 'old-generation';
    await controller.handleMessage(stale);

    expect(diagnostics).toEqual([
      { code: 'REQUEST_FAILED', message: 'The request failed.', action: 'copy' },
      { code: 'STALE_GENERATION', message: 'The banner was retained across a refresh.', action: 'explain' },
    ]);
    expect(messages).toEqual([]);
  });

  it('acknowledges a saved row-order preference only after the extension hook completes', async () => {
    const messages: ExtensionMessage[] = [];
    const saved: string[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    }, {
      onRowOrderChanged: async (direction) => { saved.push(direction); },
    });

    await controller.handleMessage(request('SET_ROW_ORDER', { direction: 'desc' }));

    expect(saved).toEqual(['desc']);
    expect(messages[0]).toMatchObject({ type: 'ROW_ORDER_CHANGED', payload: { direction: 'desc' } });
  });

  it('uses READY as a same-document re-handshake after generation changes', async () => {
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });
    const staleReady = request('READY');
    staleReady.generation = 'old-generation';

    await controller.handleMessage(staleReady);

    expect(messages[0]).toMatchObject({
      type: 'OPENED',
      generation: 'generation',
      payload: { snapshot: { generation: 'generation' } },
    });
  });

  it('waits for persisted row order before acknowledging it', async () => {
    const messages: ExtensionMessage[] = [];
    let release: () => void = () => undefined;
    const persisted = new Promise<void>((resolve) => { release = resolve; });
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { onRowOrderChanged: async () => persisted });
    try {
      const pending = controller.handleMessage(request('SET_ROW_ORDER', { direction: 'desc' }));
      await Promise.resolve();
      expect(messages).toEqual([]);
      release();
      await pending;
      expect(messages[0]).toMatchObject({ type: 'ROW_ORDER_CHANGED', payload: { direction: 'desc' } });
    } finally {
      release();
      controller.dispose();
    }
  });

  it('does not acknowledge row order when persistence fails', async () => {
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => { messages.push(message); return true; },
    }, { onRowOrderChanged: async () => { throw new Error('synthetic persistence failure'); } });
    try {
      await controller.handleMessage(request('SET_ROW_ORDER', { direction: 'desc' }));
      expect(messages).toHaveLength(1);
      expect(messages[0]?.type).toBe('ERROR');
      expect(messages.some((message) => message.type === 'ROW_ORDER_CHANGED')).toBe(false);
    } finally {
      controller.dispose();
    }
  });

  it('rejects a stale generation before invoking the session', async () => {
    const messages: ExtensionMessage[] = [];
    const channel: MessageChannel = {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    };
    const controller = new DocumentController(fakeSession(), channel);
    const stale = request('GET_ROWS', { limit: 100 });
    stale.generation = 'old';
    await controller.handleMessage(stale);
    expect(messages[0]).toMatchObject({
      type: 'ERROR',
      payload: { code: 'STALE_GENERATION' },
    });
  });

  it('keeps a moving source recoverable without reporting a destructive request failure', async () => {
    const messages: ExtensionMessage[] = [];
    let recoveryRequests = 0;
    const session = {
      ...fakeSession(),
      getDetail: async () => {
        throw new JsonlEngineError('SOURCE_CHANGED', 'The JSONL source has no stable baseline; rebuild after the writer settles.', { sourceUpdating: true });
      },
    };
    const controller = new DocumentController(session, {
      postMessage: async (message) => { messages.push(message); return true; },
    }, {
      onTransientSourceChange: () => { recoveryRequests += 1; return true; },
    });

    await controller.handleMessage(request('GET_DETAIL', {
      ref: {
        documentId: 'document',
        generation: 'generation',
        ordinal: '0',
        byteStart: '0',
        byteEndExclusive: '1',
        contentByteLength: '1',
        delimiterByteLength: 1,
        parseState: 'valid',
      },
    }));

    expect(recoveryRequests).toBe(1);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'ERROR',
      payload: { code: 'SOURCE_UPDATING', recoverable: true },
    });
  });

  it('rejects a stale lifecycle epoch before invoking the session', async () => {
    const messages: ExtensionMessage[] = [];
    const current = { ...summary(), snapshot: { ...summary().snapshot, epoch: 2 } };
    const session = { ...fakeSession(), getSummary: () => current };
    const controller = new DocumentController(session, {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });
    const stale = request('GET_PROBLEMS', { limit: 20 });
    stale.epoch = 1;

    await controller.handleMessage(stale);

    expect(messages[0]).toMatchObject({
      type: 'ERROR',
      payload: { code: 'STALE_EPOCH' },
    });
  });

  it('routes insight work through its own bounded response type', async () => {
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(fakeSession(), {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });

    await controller.handleMessage(request('GET_INSIGHTS', { intent: {
      version: 1, intentRevision: 1, dimension: 'eventKind', scope: 'current-view',
      document: { documentId: 'document', generation: 'generation' },
      profile: { id: 'generic', version: '1' },
    } }));

    expect(messages[0]).toMatchObject({
      type: 'INSIGHTS',
      payload: { intent: { dimension: 'eventKind' }, processedRecords: '0', examinedRecords: '0' },
    });
  });

  it.each([
    { document: { documentId: 'document', generation: 'generation', sourceEpoch: 2 } },
    { profile: { id: 'generic', version: 'retired' } },
  ])('rejects an Insights source or adapter identity mismatch before scanning', async (identity) => {
    const messages: ExtensionMessage[] = [];
    let scans = 0;
    const session = fakeSession();
    const controller = new DocumentController({ ...session, getInsights: async (intent, signal) => {
      scans += 1;
      return session.getInsights(intent, signal);
    } }, { postMessage: async (message) => { messages.push(message); return true; } });

    await controller.handleMessage(request('GET_INSIGHTS', { intent: {
      version: 1, intentRevision: 1, dimension: 'eventKind', scope: 'current-view',
      document: { documentId: 'document', generation: 'generation' },
      profile: { id: 'generic', version: '1' }, ...identity,
    } }));

    expect(scans).toBe(0);
    expect(messages[0]).toMatchObject({ type: 'ERROR', payload: { code: 'STALE_ANALYSIS_INTENT' } });
  });

  it('does not post a completed old Insights result after the selected adapter changes', async () => {
    const messages: ExtensionMessage[] = [];
    let selected = summary();
    let release: (() => void) | undefined;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    const session = fakeSession();
    const controller = new DocumentController({ ...session, getSummary: () => selected,
      getInsights: async (intent, signal) => { await paused; return session.getInsights(intent, signal); },
    }, { postMessage: async (message) => { messages.push(message); return true; } });
    const pending = controller.handleMessage(request('GET_INSIGHTS', { intent: {
      version: 1, intentRevision: 1, dimension: 'eventKind', scope: 'current-view',
      document: { documentId: 'document', generation: 'generation' },
      profile: { id: 'generic', version: '1' },
    } }));
    selected = { ...selected, profileId: 'codex', profileVersion: '2' };
    release?.();
    await pending;
    expect(messages).toEqual([]);
  });

  it('routes bounded problem scans without using the visible row page', async () => {
    const messages: ExtensionMessage[] = [];
    const problems = {
      items: [{ code: 'BLANK_RECORD', message: 'blank', severity: 'warning' as const }],
      anchorOrdinal: '3',
      hasBefore: false,
      hasAfter: true,
      indexedRecords: '4',
      observedProblemRecords: '1',
      complete: false,
      scan: { examinedRecords: '4', examinedBytes: '32', cursorOrdinal: '3', direction: 'forward' as const, truncatedReason: 'record_limit' as const },
    };
    const controller = new DocumentController({ ...fakeSession(), getProblems: async () => problems }, {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });

    await controller.handleMessage(request('GET_PROBLEMS', { limit: 20, anchorOrdinal: '2', direction: 'forward' }));

    expect(messages[0]).toMatchObject({
      type: 'PROBLEMS',
      payload: { anchorOrdinal: '3', hasAfter: true },
    });
  });

  it('returns the selected profile columns instead of clearing them', async () => {
    const messages: ExtensionMessage[] = [];
    const columns: ColumnSpec[] = [{ id: 'actor', label: 'Actor', source: 'profile', width: 96 }];
    const controller = new DocumentController(fakeSession(columns), {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });

    const selection = request('SET_PROFILE', { profileId: 'claude-code-session' });
    await controller.handleMessage(selection);

    expect(messages[0]).toMatchObject({
      type: 'PROFILE_CHANGED',
      requestId: selection.requestId,
      delivery: 'reply',
      payload: { profileId: 'claude-code-session', columns },
    });
    expect(messages[1]).toMatchObject({
      type: 'INDEX_PROGRESS',
      requestId: '',
      delivery: 'broadcast',
      payload: { profileId: 'claude-code-session' },
    });
  });

  it('drops a superseded profile summary after its PROFILE_CHANGED delivery resumes', async () => {
    let selected = summary();
    let release: (() => void) | undefined;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => selected,
      setProfile: async (profileId) => { selected = { ...selected, profileId }; return selected; },
    }, { postMessage: async (message) => {
      messages.push(message);
      if (message.type === 'PROFILE_CHANGED' && message.payload.profileId === 'first') await paused;
      return true;
    } });
    const first = controller.handleMessage(request('SET_PROFILE', { profileId: 'first' }, 'profile-first'));
    await Promise.resolve();
    await controller.handleMessage(request('SET_PROFILE', { profileId: 'second' }, 'profile-second'));
    release?.();
    await first;
    expect(messages.filter((message) => message.type === 'INDEX_PROGRESS')
      .map((message) => message.payload.profileId)).toEqual(['second']);
  });

  it('does not publish an aborted SET_PROFILE even when the returned profile identity still matches', async () => {
    let selected = summary();
    let release: (() => void) | undefined;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    const messages: ExtensionMessage[] = [];
    let calls = 0;
    const controller = new DocumentController({ ...fakeSession(), getSummary: () => selected,
      setProfile: async (profileId) => {
        selected = { ...selected, profileId };
        const updated = selected;
        if (++calls === 1) await paused;
        return updated;
      },
    }, { postMessage: async (message) => { messages.push(message); return true; } });
    const first = controller.handleMessage(request('SET_PROFILE', { profileId: 'same' }, 'profile-first'));
    await controller.handleMessage(request('SET_PROFILE', { profileId: 'same' }, 'profile-second'));
    release?.();
    await first;
    expect(messages.filter((message) => message.type === 'PROFILE_CHANGED')
      .map((message) => message.requestId)).toEqual(['profile-second']);
    expect(messages.filter((message) => message.type === 'INDEX_PROGRESS')).toHaveLength(1);
  });

  it('drops a read response when a rebuild advances the generation while it is pending', async () => {
    let generation = 'generation';
    const initial = summary();
    const page: RowPage = {
      rows: [],
      columns: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '0',
      totalRecords: '0',
    };
    let releaseRows: (value: RowPage) => void = () => undefined;
    const pendingRows = new Promise<RowPage>((resolve) => {
      releaseRows = resolve;
    });
    const session: JsonlSessionPort = {
      ...fakeSession(),
      getSummary: () => ({ ...initial, snapshot: { ...initial.snapshot, generation } }),
      getRows: async () => pendingRows,
    };
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(session, {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });

    const pendingRequest = controller.handleMessage(request('GET_ROWS', { limit: 100 }));
    await Promise.resolve();
    generation = 'next-generation';
    releaseRows(page);
    await pendingRequest;

    expect(messages).toEqual([]);
  });

  it.each(['success', 'failure', 'transient-failure'] as const)('drops late %s when the epoch advances within the same generation', async (outcome) => {
    const initial = summary();
    initial.snapshot.epoch = 1;
    const page: RowPage = {
      rows: [],
      columns: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '0',
      totalRecords: '0',
    };
    let releaseRows: (value: RowPage) => void = () => undefined;
    let rejectRows: (error: Error) => void = () => undefined;
    const pendingRows = new Promise<RowPage>((resolve, reject) => {
      releaseRows = resolve;
      rejectRows = reject;
    });
    let markStarted = (): void => undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const session: JsonlSessionPort = {
      ...fakeSession(),
      getSummary: () => initial,
      getRows: async () => { markStarted(); return pendingRows; },
    };
    const messages: ExtensionMessage[] = [];
    const onTransientSourceChange = vi.fn(() => true);
    const controller = new DocumentController(session, {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    }, { onTransientSourceChange });
    const rowsRequest = request('GET_ROWS', { limit: 100 });
    rowsRequest.epoch = 1;

    const pendingRequest = controller.handleMessage(rowsRequest);
    await started;
    initial.snapshot.epoch = 2;
    if (outcome === 'success') releaseRows(page);
    else rejectRows(Object.assign(new Error('late failure'), { code: outcome === 'transient-failure' ? 'UNEXPECTED_EOF' : 'OTHER' }));
    await pendingRequest;

    expect(messages).toEqual([]);
    expect(onTransientSourceChange).not.toHaveBeenCalled();
  });

  it('does not publish an old-epoch transient error when recovery advances the epoch', async () => {
    const initial = summary();
    initial.snapshot.epoch = 1;
    const session = { ...fakeSession(), getSummary: () => initial, getRows: async () => {
      throw new JsonlEngineError('UNEXPECTED_EOF', 'source settling');
    } };
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(session, { postMessage: async (message) => { messages.push(message); return true; } }, {
      onTransientSourceChange: () => { initial.snapshot.epoch = 2; return true; },
    });
    const rowsRequest = request('GET_ROWS', { limit: 100 });
    rowsRequest.epoch = 1;
    await controller.handleMessage(rowsRequest);
    expect(messages).toEqual([]);
  });

  it.each([true, false])('settles an initial snapshot mismatch with recovery published=%s', async (published) => {
    const messages: ExtensionMessage[] = [];
    const events: ObservabilityEvent[] = [];
    const initial = summary();
    const recover = vi.fn(async () => published);
    const session = { ...fakeSession(), getSummary: () => initial, getRows: async () => {
      throw new JsonlEngineError('SOURCE_CHANGED', 'private path and record details');
    } };
    const controller = new DocumentController(session, { postMessage: async (message) => { messages.push(message); return true; } }, {
      onInitialSnapshotMismatch: recover,
      onQueryOperation: (event) => { events.push(event); },
    });

    await controller.handleMessage(request('GET_ROWS', { limit: 100 }));

    expect(recover).toHaveBeenCalledWith(initial.snapshot, expect.any(AbortSignal));
    if (published) expect(messages).toEqual([]);
    else expect(messages).toMatchObject([{ type: 'ERROR', payload: { code: 'SNAPSHOT_MISMATCH', recoverable: true } }]);
    expect(events).toContainEqual(expect.objectContaining({ attributes: expect.objectContaining({
      error_code: 'SOURCE_CHANGED', snapshot_recovery: published ? 'published' : 'not-published',
    }) }));
    expect(JSON.stringify({ messages, events })).not.toContain('private path');
  });

  it('honors a cancellation that arrives from the previous generation', async () => {
    let generation = 'generation';
    const initial = summary();
    const page: RowPage = {
      rows: [],
      columns: [],
      anchorOrdinal: '0',
      hasBefore: false,
      hasAfter: false,
      indexedRecords: '0',
      totalRecords: '0',
    };
    let observedSignal: AbortSignal | undefined;
    let releaseRows: (value: RowPage) => void = () => undefined;
    const pendingRows = new Promise<RowPage>((resolve) => {
      releaseRows = resolve;
    });
    const session: JsonlSessionPort = {
      ...fakeSession(),
      getSummary: () => ({ ...initial, snapshot: { ...initial.snapshot, generation } }),
      getRows: async (_request, signal) => {
        observedSignal = signal;
        return pendingRows;
      },
    };
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(session, {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });

    const pendingRequest = controller.handleMessage(request('GET_ROWS', { limit: 100 }));
    await Promise.resolve();
    expect(observedSignal).toBeDefined();

    generation = 'next-generation';
    const cancel = request('CANCEL', { targetRequestId: 'request-GET_ROWS' });
    cancel.generation = 'generation';
    await controller.handleMessage(cancel);
    expect(observedSignal?.aborted).toBe(true);

    releaseRows(page);
    await pendingRequest;
    expect(messages).toEqual([]);
  });

  it.each(['GET_SCHEMA', 'GET_ROWS'] as const)('preserves cancellation ownership after a duplicate %s request id', async (duplicateType) => {
    const pending = queryDeferred<{ fields: never[]; totalFields: number; complete: boolean }>();
    let observedSignal: AbortSignal | undefined;
    const getRows = vi.fn(fakeSession().getRows);
    const session: JsonlSessionPort = { ...fakeSession(), getRows,
      getSchema: async (_offset, _limit, signal) => {
        observedSignal = signal;
        return pending.promise;
      },
    };
    const controller = new DocumentController(session, { postMessage: async () => true });
    const first = controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 1 }, 'duplicate'));
    const payload = duplicateType === 'GET_SCHEMA' ? { offset: 0, limit: 1 } : { limit: 1 };
    await controller.handleMessage(request(duplicateType, payload, 'duplicate'));

    try {
      expect(getRows).not.toHaveBeenCalled();
      expect(observedSignal?.aborted).toBe(false);
      await controller.handleMessage(request('CANCEL', { targetRequestId: 'duplicate' }));
      expect(observedSignal?.aborted).toBe(true);
    } finally {
      pending.reject(new Error('cancelled synthetic schema'));
      await first;
      controller.dispose();
    }
  });

  it('does not let a READY handler finish another operation with the same request id', async () => {
    const pending = queryDeferred<{ fields: never[]; totalFields: number; complete: boolean }>();
    let observedSignal: AbortSignal | undefined;
    const session: JsonlSessionPort = { ...fakeSession(), getSchema: async (_offset, _limit, signal) => {
      observedSignal = signal;
      return pending.promise;
    } };
    const controller = new DocumentController(session, { postMessage: async () => true });
    const first = controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 1 }, 'shared'));
    await controller.handleMessage(request('READY', {}, 'shared'));

    try {
      await controller.handleMessage(request('CANCEL', { targetRequestId: 'shared' }));
      expect(observedSignal?.aborted).toBe(true);
    } finally {
      pending.reject(new Error('cancelled synthetic schema'));
      await first;
      controller.dispose();
    }
  });

  it('keeps a reused request id cancellable after its retired handler settles', async () => {
    const firstResult = queryDeferred<{ fields: never[]; totalFields: number; complete: boolean }>();
    const secondResult = queryDeferred<{ fields: never[]; totalFields: number; complete: boolean }>();
    const observedSignals: AbortSignal[] = [];
    const session: JsonlSessionPort = { ...fakeSession(), getSchema: async (_offset, _limit, signal) => {
      observedSignals.push(signal);
      return observedSignals.length === 1 ? firstResult.promise : secondResult.promise;
    } };
    const controller = new DocumentController(session, { postMessage: async () => true });
    const first = controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 1 }, 'reused'));
    await controller.handleMessage(request('CANCEL', { targetRequestId: 'reused' }, 'cancel-first'));
    const second = controller.handleMessage(request('GET_SCHEMA', { offset: 0, limit: 1 }, 'reused'));
    firstResult.reject(new Error('retired synthetic schema'));
    await first;

    try {
      expect(observedSignals[0]?.aborted).toBe(true);
      expect(observedSignals[1]?.aborted).toBe(false);
      await controller.handleMessage(request('CANCEL', { targetRequestId: 'reused' }, 'cancel-second'));
      expect(observedSignals[1]?.aborted).toBe(true);
    } finally {
      secondResult.reject(new Error('cancelled replacement schema'));
      await second;
      controller.dispose();
    }
  });

  it('publishes only the latest result when rebuild calls overlap', async () => {
    let generation = 'generation';
    const initial = summary();
    const firstSummary = {
      ...initial,
      snapshot: { ...initial.snapshot, generation: 'first-generation' },
    };
    const secondSummary = {
      ...initial,
      snapshot: { ...initial.snapshot, generation: 'second-generation' },
    };
    let releaseFirst: (value: DocumentSummary) => void = () => undefined;
    let releaseSecond: (value: DocumentSummary) => void = () => undefined;
    let firstStarted: () => void = () => undefined;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const firstResult = new Promise<DocumentSummary>((resolve) => {
      releaseFirst = resolve;
    });
    const secondResult = new Promise<DocumentSummary>((resolve) => {
      releaseSecond = resolve;
    });
    let rebuildCalls = 0;
    const session: JsonlSessionPort = {
      ...fakeSession(),
      getSummary: () => ({ ...initial, snapshot: { ...initial.snapshot, generation } }),
      rebuild: async () => {
        rebuildCalls += 1;
        if (rebuildCalls === 1) {
          firstStarted();
          return firstResult;
        }
        return secondResult;
      },
    };
    const messages: ExtensionMessage[] = [];
    const controller = new DocumentController(session, {
      postMessage: async (message) => {
        messages.push(message);
        return true;
      },
    });

    const firstRequest = controller.handleMessage(request('REBUILD_INDEX', {}, 'rebuild-first'));
    await firstStartedPromise;
    const secondRequest = controller.handleMessage(request('REBUILD_INDEX', {}, 'rebuild-second'));

    generation = 'first-generation';
    releaseFirst(firstSummary);
    await firstRequest;
    expect(messages).toEqual([]);

    generation = 'second-generation';
    releaseSecond(secondSummary);
    await secondRequest;

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'OPENED',
      requestId: 'rebuild-second',
      generation: 'second-generation',
      payload: { snapshot: { generation: 'second-generation' } },
    });
  });
});
