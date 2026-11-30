import type * as vscode from 'vscode';
import { describe, expect, it, vi } from 'vitest';
import { OpsStore } from '../../../src/extension/mcp/ops-store';
import { McpOpsViewProvider } from '../../../src/extension/views/mcp-ops-provider';
import { createOpsClientModel } from '../../../src/webview/mcp-ops/model';
import { isOpsHostMessage, type OpsReply } from '../../../src/shared/contracts/mcp-ops';

function fakeView() {
  let receive: ((value: unknown) => void) | undefined;
  let dispose: (() => void) | undefined;
  let visibility: (() => void) | undefined;
  const sent: unknown[] = [];
  const webview = { options: {}, html: '',
    onDidReceiveMessage: (listener: (value: unknown) => void) => { receive = listener; return { dispose: () => { receive = undefined; } }; },
    postMessage: vi.fn(async (value: unknown) => { sent.push(value); return true; }),
  };
  const view = { webview, visible: true,
    onDidDispose: (listener: () => void) => { dispose = listener; return { dispose: () => { dispose = undefined; } }; },
    onDidChangeVisibility: (listener: () => void) => { visibility = listener; return { dispose: () => { visibility = undefined; } }; },
  };
  return { view: view as unknown as vscode.WebviewView, webview, sent,
    send: async (value: unknown) => { receive?.(value); await Promise.resolve(); await Promise.resolve(); },
    close: () => dispose?.(), visible: () => visibility?.(),
    generation: () => /\)\("([a-f0-9]{32})"/u.exec(webview.html)?.[1] ?? /[a-f0-9]{32}/u.exec(webview.html)![0],
  };
}

describe('MCP Ops real WebviewViewProvider', () => {
  it('open, refresh and visibility only read local memory; host never starts a runtime', async () => {
    const store = new OpsStore();
    const copyDiagnostics = vi.fn(async () => undefined);
    const provider = new McpOpsViewProvider(store, { copyDiagnostics });
    const fake = fakeView(); provider.resolveWebviewView(fake.view);
    const model = createOpsClientModel(fake.generation(), isOpsHostMessage);
    await fake.send(model.request('MCP_OPS_GET_SNAPSHOT'));
    expect(fake.sent).toHaveLength(1);
    expect(isOpsHostMessage(fake.sent[0])).toBe(true);
    expect(fake.sent[0]).toMatchObject({ type: 'MCP_OPS_SNAPSHOT', payload: { snapshot: { availability: 'not-owned', runtimeState: 'unknown', observedAt: null } } });
    await fake.send(model.request('MCP_OPS_REFRESH'));
    provider.refresh(); fake.visible();
    expect(store.snapshot()).toMatchObject({ revision: 0, observedAt: null });
    expect(copyDiagnostics).not.toHaveBeenCalled();
    expect(fake.webview.options).toEqual({ enableScripts: true, enableForms: false, enableCommandUris: false, localResourceRoots: [] });
    provider.dispose(); store.dispose();
  });

  it('rejects malformed, duplicate and retired-generation requests before effects', async () => {
    const store = new OpsStore(); const copyDiagnostics = vi.fn(async () => undefined);
    const provider = new McpOpsViewProvider(store, { copyDiagnostics });
    const first = fakeView(); provider.resolveWebviewView(first.view);
    const model = createOpsClientModel(first.generation(), isOpsHostMessage);
    const request = model.request('MCP_OPS_COPY_DIAGNOSTICS')!;
    await first.send({ ...request, payload: { ...request.payload, token: 'private' } });
    await first.send({ ...request, generation: 'f'.repeat(32) });
    expect(copyDiagnostics).not.toHaveBeenCalled();
    await first.send(request); await first.send(request);
    expect(copyDiagnostics).toHaveBeenCalledTimes(1);
    const second = fakeView(); provider.resolveWebviewView(second.view);
    await second.send(request);
    expect(copyDiagnostics).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('copies only a bounded schema projection and settles an explicit detail reply', async () => {
    const store = new OpsStore(); const copied: string[] = [];
    const provider = new McpOpsViewProvider(store, { copyDiagnostics: async text => { copied.push(text); } });
    const fake = fakeView(); provider.resolveWebviewView(fake.view);
    const model = createOpsClientModel(fake.generation(), isOpsHostMessage);
    await fake.send(model.request('MCP_OPS_GET_EVENT_DETAIL', 'event-1'));
    expect(fake.sent[0]).toMatchObject({ type: 'MCP_OPS_EVENT_DETAIL', payload: { localEventId: 'event-1', event: null } });
    await fake.send(model.request('MCP_OPS_COPY_DIAGNOSTICS'));
    expect(Buffer.byteLength(copied[0]!, 'utf8')).toBeLessThanOrEqual(65536);
    expect(JSON.parse(copied[0]!)).toMatchObject({ origin: 'runtime-observation', availability: 'not-owned' });
    expect(fake.sent[1]).toMatchObject({ type: 'MCP_OPS_DIAGNOSTICS_COPIED', payload: { status: 'copied' } });
    provider.dispose();
  });

  it('suppresses in-flight clipboard replies after close/disposal and contains rejection', async () => {
    let settle: (() => void) | undefined;
    const provider = new McpOpsViewProvider(new OpsStore(), { copyDiagnostics: () => new Promise<void>(resolve => { settle = resolve; }) });
    const fake = fakeView(); provider.resolveWebviewView(fake.view);
    const model = createOpsClientModel(fake.generation(), isOpsHostMessage);
    await fake.send(model.request('MCP_OPS_COPY_DIAGNOSTICS'));
    fake.close(); provider.dispose(); settle?.();
    await Promise.resolve(); await Promise.resolve();
    expect(fake.sent).toEqual([]);
    const failing = new McpOpsViewProvider(new OpsStore(), { copyDiagnostics: async () => { throw new Error('private'); } });
    const other = fakeView(); failing.resolveWebviewView(other.view);
    const request = createOpsClientModel(other.generation(), isOpsHostMessage).request('MCP_OPS_COPY_DIAGNOSTICS');
    await other.send(request);
    expect((other.sent[0] as OpsReply).type).toBe('MCP_OPS_DIAGNOSTICS_COPIED');
    expect(JSON.stringify(other.sent)).not.toContain('private');
    expect(other.sent[0]).toMatchObject({ payload: { status: 'unavailable' } });
    failing.dispose();
  });
});
