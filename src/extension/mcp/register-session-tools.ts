import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type * as vscode from 'vscode';
import type { ContentLevel, SessionSummary } from '../../../packages/mcp-server/src/contracts/session-catalog.js';
import { parseAuthorizedSources, sourceIdFor } from '@experimental/session-navigator/source-config';
import { isStudioMcpRequest, type StudioMcpChanged, type StudioMcpOutcome, type StudioMcpReply, type StudioMcpRequest } from '@shared/contracts/studio-mcp';
import { OpsStore } from './ops-store';
import { HostSessionMcpController, type RegisteredSessionSource } from './session-tools-adapter';
import { createMetadataPathLeaseFactory } from '../../../packages/mcp-server/src/session-catalog/infrastructure/metadata-path-lease.js';

export const SESSION_TOOL_COMMANDS = {
  grant: 'jsonlView.mcp.grantSessionSource', revoke: 'jsonlView.mcp.revokeSessionSources', inspect: 'jsonlView.mcp.inspectSessionCatalog',
  showOps: 'jsonlView.mcp.showOperations', refreshOps: 'jsonlView.mcp.refreshOperations',
} as const;
type HostApi = Pick<typeof vscode, 'workspace' | 'window' | 'commands' | 'env' | 'CancellationTokenSource'>;
type HostContext = Pick<vscode.ExtensionContext, 'subscriptions' | 'globalState' | 'extensionPath'>;

/** Derives explicit configured inputs only. It does not discover or open a provider. */
export function configuredSessionToolSources(value: unknown, excluded: readonly string[]): readonly RegisteredSessionSource[] {
  const excludedIds = new Set(excluded);
  return parseAuthorizedSources(value).filter(source => source.provider === 'codex').flatMap(source => {
    const sourceId = sourceIdFor(source);
    if (excludedIds.has(sourceId)) return [];
    return [{ sourceId, rootPath: fileURLToPath(source.rootUri), metadataPath: join(fileURLToPath(source.stateRootUri ?? source.rootUri), 'state_5.sqlite') }];
  });
}

/** Registration is inert: neither configured sources nor provider files are read here. */
export function registerSessionTools(context: HostContext, host: HostApi, options: {
  showOperations?: () => Promise<unknown> | unknown;
  operationsChanged?: (change: StudioMcpChanged) => Promise<unknown> | unknown;
} = {}) {
  const observations = new OpsStore();
  const sources = () => configuredSessionToolSources(host.workspace.getConfiguration('jsonlView').get<unknown>('sessionNavigator.sources', []),
    context.globalState.get<string[]>('sessionNavigator.excludedDefaultSources', []));
  const controller = new HostSessionMcpController({ sources, isTrusted: () => host.workspace.isTrusted, observations,
    acquireMetadataLease: createMetadataPathLeaseFactory(join(context.extensionPath, 'native', 'jsonl-core', 'jsonl_core.win32-x64-msvc.node')) });
  let disposed = false;
  let uiEpoch = 0;
  let busy = false;
  let shutdown: Promise<void> | undefined;
  const invalidate = () => {
    uiEpoch++;
    void controller.revoke().catch(() => observations.markUnknown());
  };
  const allowed = (epoch: number) => !disposed && epoch === uiEpoch && host.workspace.isTrusted;
  const info = (text: string) => { if (!disposed) void host.window.showInformationMessage(text); };
  async function pick<T extends vscode.QuickPickItem>(items: readonly T[], pickerOptions: vscode.QuickPickOptions, signal?: AbortSignal): Promise<T | undefined> {
    if (signal?.aborted) return undefined;
    const cancellation = signal === undefined ? undefined : new host.CancellationTokenSource();
    const abort = () => cancellation?.cancel();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted) { abort(); return undefined; }
      const selected = await host.window.showQuickPick(items, pickerOptions, cancellation?.token);
      return signal?.aborted ? undefined : selected;
    } finally {
      signal?.removeEventListener('abort', abort);
      cancellation?.dispose();
    }
  }
  async function chooseSource(onlyGranted: boolean, signal?: AbortSignal) {
    if (signal?.aborted) return undefined;
    const granted = new Set(controller.grantedSources().map(grant => grant.sourceId));
    const choices = sources().filter(source => !onlyGranted || granted.has(source.sourceId)).map((source, index) => ({
      label: `Codex source ${index + 1}`, description: source.sourceId, detail: source.rootPath, source,
    }));
    if (choices.length === 0) { info(onlyGranted ? 'Grant a configured Codex source for this Host session first.' : 'Add a Codex source in Session Navigator settings first. Excluded sources cannot be granted.'); return undefined; }
    return pick(choices, { title: 'Select an explicitly configured Codex source', placeHolder: 'No provider discovery is performed', ignoreFocusOut: true }, signal);
  }
  async function grant(current: () => boolean = () => true, signal?: AbortSignal): Promise<StudioMcpOutcome> {
    if (disposed || !current()) return 'cancelled';
    if (busy) return 'busy';
    if (!host.workspace.isTrusted) { invalidate(); info('Trust this workspace before granting session access.'); return 'denied'; }
    busy = true; const epoch = uiEpoch;
    try {
      const selected = await chooseSource(false, signal);
      if (!selected || !allowed(epoch) || !current()) return 'cancelled';
      const levels: Array<vscode.QuickPickItem & { level: ContentLevel }> = [
        { label: 'Metadata only', description: 'Session IDs, activity and availability; no titles or messages', level: 'metadata' },
        { label: 'Metadata with titles', description: 'Also disclose provider titles; message content remains denied', level: 'metadata-with-title' },
        { label: 'Session content', description: 'Also allow bounded public user/assistant messages; tool output stays omitted', level: 'content' },
      ];
      const scope = await pick(levels, { title: 'Choose this Host session access level', ignoreFocusOut: true }, signal);
      if (!scope || !allowed(epoch) || !current()) return 'cancelled';
      const confirmation = await host.window.showWarningMessage(`Grant ${scope.label.toLowerCase()} to the selected Codex source for this Host session?`,
        { modal: true, detail: `${selected.source.rootPath}\n${selected.source.metadataPath}\nNo client configuration is changed. Access expires on revoke, source configuration changes, workspace trust loss or Host shutdown.` }, 'Grant selected access');
      if (confirmation !== 'Grant selected access' || !allowed(epoch) || !current()) return 'cancelled';
      if (!sources().some(source => sameSource(source, selected.source))) return 'denied';
      const abortGrant = () => { void controller.revoke(selected.source.sourceId).catch(() => observations.markUnknown()); };
      signal?.addEventListener('abort', abortGrant, { once: true });
      try {
        const accepted = await controller.grant(selected.source.sourceId, scope.level);
        if (!current() || !allowed(epoch)) { await controller.revoke(selected.source.sourceId); return 'cancelled'; }
        if (!accepted) return 'denied';
        info('Session access granted for this Host session. No provider was scanned or started.');
        return 'accepted';
      } finally { signal?.removeEventListener('abort', abortGrant); }
    } catch { info('The session grant could not be established.'); return 'failed'; }
    finally { busy = false; }
  }
  async function present(value: unknown, epoch: number, revision: number, current: () => boolean) {
    if (!allowed(epoch) || revision !== controller.revision || !current()) return;
    const document = await host.workspace.openTextDocument({ language: 'json', content: JSON.stringify(value, null, 2) });
    if (allowed(epoch) && revision === controller.revision && current()) await host.window.showTextDocument(document, { preview: true });
  }
  async function inspect(current: () => boolean = () => true, signal?: AbortSignal): Promise<StudioMcpOutcome> {
    if (disposed || !current()) return 'cancelled';
    if (busy) return 'busy';
    if (!host.workspace.isTrusted) { invalidate(); info('Trust this workspace before inspecting granted sessions.'); return 'denied'; }
    busy = true; const epoch = uiEpoch;
    try {
      const selected = await chooseSource(true, signal);
      if (!selected || !allowed(epoch) || !current()) return 'cancelled';
      const scope = controller.grantedSources().find(grant => grant.sourceId === selected.source.sourceId);
      if (!scope) return 'denied';
      const revision = controller.revision;
      const result = await controller.list({ schema: 'jsonlview.session-list.request.v1', requestId: 'host-list', sourceId: scope.sourceId,
        limit: 20, includeTitle: scope.contentLevel !== 'metadata' }, signal);
      if (!allowed(epoch) || revision !== controller.revision || !current()) return 'cancelled';
      if (result.status === 'error' || scope.contentLevel !== 'content' || result.data.items.length === 0) {
        await present(result, epoch, revision, current);
        return result.status === 'error' ? 'unavailable' : 'accepted';
      }
      const choices = result.data.items.map((session: SessionSummary, index: number) => ({ label: session.providerTitle ?? `Session ${index + 1}`,
        description: session.nativeId, detail: 'Read bounded public messages; tool output omitted', session }));
      const session = await pick(choices, { title: 'Optional: select a session to read', placeHolder: 'Escape keeps the metadata page only', ignoreFocusOut: true }, signal);
      if (!allowed(epoch) || revision !== controller.revision || !current()) return 'cancelled';
      if (!session) { await present(result, epoch, revision, current); return 'accepted'; }
      const read = await controller.read({ schema: 'jsonlview.read-thread.request.v1', requestId: 'host-read',
        session: { providerId: 'codex', sourceId: scope.sourceId, nativeId: session.session.nativeId }, includeToolOutput: false, turnLimit: 5 }, signal);
      // Moving focus can retire the Studio request, so present only after all optional work settles.
      await present({ catalog: result, thread: read }, epoch, revision, current);
      return read.status === 'error' ? 'unavailable' : 'accepted';
    } catch {
      if (signal?.aborted || !allowed(epoch) || !current()) return 'cancelled';
      info('The bounded session inspection was denied, changed or unavailable. Grant access again after checking the configured source.'); return 'failed';
    }
    finally { busy = false; }
  }
  async function revoke(): Promise<StudioMcpOutcome> {
      uiEpoch++;
      try { await controller.revoke(); info('Session grants revoked; owned reads and runtimes have settled.'); return 'accepted'; }
      catch { observations.markUnknown(); info('Session grants were cleared, but runtime cleanup could not be confirmed.'); return 'unavailable'; }
  }
  async function handleStudioRequest(request: StudioMcpRequest, signal: AbortSignal, current: () => boolean): Promise<StudioMcpReply> {
    // Defense in depth for callers outside DocumentController. No effects precede admission.
    if (!isStudioMcpRequest(request)) throw new Error('Invalid Studio MCP action');
    const live = () => !disposed && !signal.aborted && current();
    let outcome: StudioMcpOutcome = 'accepted';
    if (!live()) outcome = 'cancelled';
    else if (request.action === 'grant') outcome = await grant(live, signal);
    else if (request.action === 'revoke') outcome = await revoke();
    else if (request.action === 'inspect') outcome = await inspect(live, signal);
    else if (request.action === 'copy') {
      try { if (live()) { await host.env.clipboard.writeText(observations.diagnostics()); outcome = 'copied'; } }
      catch { outcome = 'unavailable'; }
    }
    const grants = controller.grantedSources();
    const snapshot = observations.snapshot();
    const access = { revision: controller.revision, trusted: host.workspace.isTrusted, grantedCount: grants.length,
      contentEnabledCount: grants.filter(grant => grant.contentLevel === 'content').length };
    if (!live()) outcome = 'cancelled';
    if (request.action === 'detail') {
      const event = outcome === 'cancelled' || request.revision !== snapshot.revision ? null : observations.eventDetail(request.localEventId);
      return { version: 1, action: 'detail', snapshot, access, localEventId: request.localEventId, event,
        outcome: outcome === 'cancelled' ? outcome : request.revision !== snapshot.revision ? 'resync' : event === null ? 'evicted' : 'accepted' };
    }
    return { version: 1, action: request.action, outcome, snapshot, access };
  }
  const registrations = [
    observations.subscribe(({ revision }) => {
      if (disposed) return;
      // Delivery cannot change the canonical runtime health or operation result.
      try { void Promise.resolve(options.operationsChanged?.({ version: 1, revision })).catch(() => undefined); }
      catch { /* A closed editor is not a runtime observation failure. */ }
    }),
    host.commands.registerCommand(SESSION_TOOL_COMMANDS.grant, () => grant()),
    host.commands.registerCommand(SESSION_TOOL_COMMANDS.revoke, revoke),
    host.commands.registerCommand(SESSION_TOOL_COMMANDS.inspect, () => inspect()),
    host.commands.registerCommand(SESSION_TOOL_COMMANDS.showOps, () => options.showOperations?.()),
    host.commands.registerCommand(SESSION_TOOL_COMMANDS.refreshOps, () => options.showOperations?.()),
    host.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('jsonlView.sessionNavigator')) invalidate(); }),
    host.workspace.onDidGrantWorkspaceTrust(invalidate),
  ];
  const registration = {
    controller, observations, handleStudioRequest,
    shutdown: () => {
      if (shutdown !== undefined) return shutdown;
      disposed = true; uiEpoch++;
      for (const disposable of registrations) disposable.dispose();
      shutdown = controller.dispose().finally(() => observations.dispose());
      return shutdown;
    },
    dispose: () => { void registration.shutdown().catch(() => undefined); },
  };
  context.subscriptions.push(registration);
  return registration;
}

function sameSource(left: RegisteredSessionSource, right: RegisteredSessionSource): boolean {
  return left.sourceId === right.sourceId && left.rootPath === right.rootPath && left.metadataPath === right.metadataPath;
}
