import { randomBytes } from 'node:crypto';
import type * as vscode from 'vscode';
import { isOpsRequest, MCP_OPS_DOCUMENT_ID, MCP_OPS_MESSAGE_SCHEMA, type OpsReply, type OpsRequest } from '@shared/contracts/mcp-ops';
import type { OpsStore } from '../mcp/ops-store';
import type { OpsStoreChange } from '../mcp/ops-store';
import { getMcpOpsHtml } from './mcp-ops-html';

export interface McpOpsViewOptions {
  copyDiagnostics(text: string): PromiseLike<void>;
}
/** The observation surface cannot launch, reconnect, discover or mutate a runtime. */
export class McpOpsViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'jsonlView.mcpOps';
  private view: vscode.WebviewView | undefined;
  private generation = '';
  private disposed = false;
  private viewDisposables: vscode.Disposable[] = [];
  private readonly owners = new Map<string, object>();
  private readonly retired = new Set<string>();
  private readonly subscription: { dispose(): void };
  private freshnessTimer: ReturnType<typeof setTimeout> | undefined;
  private pushOwner: object | undefined;
  private queuedChange: OpsStoreChange | undefined;
  private readonly store: OpsStore;
  private readonly options: McpOpsViewOptions;

  constructor(store: OpsStore, options: McpOpsViewOptions) {
    this.store = store;
    this.options = options;
    this.subscription = store.subscribe(change => this.invalidate(change.revision, change.event));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    if (this.disposed) return;
    this.clearView();
    this.view = view;
    this.generation = randomBytes(16).toString('hex');
    view.webview.options = { enableScripts: true, enableForms: false, enableCommandUris: false, localResourceRoots: [] };
    this.viewDisposables.push(view.webview.onDidReceiveMessage((value: unknown) => { void this.handle(value); }));
    this.viewDisposables.push(view.onDidDispose(() => { if (this.view === view) this.clearView(); }));
    this.viewDisposables.push(view.onDidChangeVisibility(() => { if (view.visible) this.refresh(); }));
    view.webview.html = getMcpOpsHtml(this.generation);
    this.armFreshness();
  }

  refresh(): void { this.invalidate(this.store.snapshot().revision, null); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.subscription.dispose();
    this.clearView();
  }

  private async handle(value: unknown): Promise<void> {
    if (this.disposed || !isOpsRequest(value) || value.generation !== this.generation || this.view === undefined
      || this.owners.size >= 8 || this.owners.has(value.requestId) || this.retired.has(value.requestId)) return;
    const view = this.view;
    const generation = this.generation;
    const token = {};
    this.owners.set(value.requestId, token);
    const current = () => !this.disposed && this.view === view && this.generation === generation && this.owners.get(value.requestId) === token;
    try {
      let reply: OpsReply;
      if (value.type === 'MCP_OPS_GET_EVENT_DETAIL') {
        reply = this.reply(value, 'MCP_OPS_EVENT_DETAIL', { schema: MCP_OPS_MESSAGE_SCHEMA, revision: this.store.snapshot().revision,
          localEventId: value.payload.localEventId, event: this.store.eventDetail(value.payload.localEventId) });
      } else if (value.type === 'MCP_OPS_COPY_DIAGNOSTICS') {
        let status: 'copied' | 'unavailable' = 'unavailable';
        try { await this.options.copyDiagnostics(this.store.diagnostics()); status = 'copied'; } catch { /* Fixed outcome only. */ }
        reply = this.reply(value, 'MCP_OPS_DIAGNOSTICS_COPIED', { schema: MCP_OPS_MESSAGE_SCHEMA, status });
      } else {
        reply = this.reply(value, 'MCP_OPS_SNAPSHOT', { schema: MCP_OPS_MESSAGE_SCHEMA, snapshot: this.store.snapshot() });
      }
      if (current()) await view.webview.postMessage(reply);
    } catch { /* Disposal/rejected delivery must not escape into runtime observation. */ }
    finally {
      if (current()) {
        this.owners.delete(value.requestId);
        this.retired.add(value.requestId);
        if (this.retired.size > 500) this.retired.delete(this.retired.values().next().value!);
      }
    }
  }

  private reply<T extends OpsReply['type']>(request: OpsRequest, type: T, payload: Extract<OpsReply, { type: T }>['payload']): Extract<OpsReply, { type: T }> {
    return { protocolVersion: 1, documentId: MCP_OPS_DOCUMENT_ID, generation: request.generation, requestId: request.requestId,
      direction: 'host-to-webview', delivery: 'reply', type, payload } as Extract<OpsReply, { type: T }>;
  }

  private invalidate(revision: number, event: import('@shared/contracts/mcp-ops').OpsEvent | null): void {
    const view = this.view;
    if (this.disposed || view === undefined) return;
    this.queuedChange = { revision, event };
    if (this.pushOwner === undefined) void this.flushInvalidation(view);
    this.armFreshness();
  }

  private async flushInvalidation(view: vscode.WebviewView): Promise<void> {
    const token = {};
    this.pushOwner = token;
    try {
      while (!this.disposed && this.view === view && this.pushOwner === token && this.queuedChange !== undefined) {
        const { revision, event } = this.queuedChange;
        this.queuedChange = undefined;
        const delivered = await view.webview.postMessage({ protocolVersion: 1, documentId: MCP_OPS_DOCUMENT_ID, generation: this.generation,
          requestId: '', direction: 'host-to-webview', delivery: 'broadcast', type: 'MCP_OPS_EVENT',
          payload: { schema: MCP_OPS_MESSAGE_SCHEMA, revision, event } });
        if (!delivered) break;
      }
    } catch { /* Observation delivery has no effect on the runtime. */ }
    finally { if (this.pushOwner === token) { this.pushOwner = undefined; this.queuedChange = undefined; } }
  }

  private armFreshness(): void {
    if (this.freshnessTimer !== undefined) clearTimeout(this.freshnessTimer);
    const observedAt = this.store.snapshot().observedAt;
    if (this.disposed || !this.view?.visible || observedAt === null) return;
    const remaining = Date.parse(observedAt) + 15_001 - Date.now();
    if (remaining <= 0) return;
    this.freshnessTimer = setTimeout(() => this.refresh(), remaining);
  }

  private clearView(): void {
    if (this.freshnessTimer !== undefined) clearTimeout(this.freshnessTimer);
    this.freshnessTimer = undefined;
    this.view = undefined;
    this.generation = '';
    this.owners.clear();
    this.retired.clear();
    this.pushOwner = undefined;
    this.queuedChange = undefined;
    for (const disposable of this.viewDisposables.splice(0)) disposable.dispose();
  }
}
