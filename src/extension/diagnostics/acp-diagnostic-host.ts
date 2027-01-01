import { resolve } from 'node:path';
import * as vscode from 'vscode';
import { chooseAcpAgentProfile, readConfiguredAcpProfiles, selectConfiguredAcpAgentProfile } from '../acp/agent-profile-picker';
import type { AcpAgentProfile } from '../acp/agent-profiles';
import { describeAcpFailure, withAcpDiagnosticProgress, type AcpDiagnosticProgress } from '../acp/diagnostic-progress';
import { AcpOperationLifetime } from '../acp/operation-lifetime';
import { AcpSessionCancelledError, AcpSessionManager, type AcpMcpServerStdio, type AcpSessionStage } from '../acp/session-manager';
import { isJsonlResource } from '../extension-controller';
import { appendOutputLog, type JsonlViewOutputChannel } from '../observability/output-log';
import { formatDiagnosticPrompt, type JsonlViewDiagnosticEnvelope } from './diagnostic-context';
import type { SideAgentDiagnosticEvent, SideAgentDiagnosticPort } from './side-agent-diagnostics';

const ACP_TRANSCRIPT_MAX_BYTES = 512 * 1024;
const ACP_TRANSCRIPT_MAX_UPDATES = 256;

interface AcpDiagnosticHostPorts {
  activeResourceUri(): vscode.Uri | undefined;
  output(): (JsonlViewOutputChannel & Pick<vscode.LogOutputChannel, 'show'>) | undefined;
  sideAgentDiagnostics(): SideAgentDiagnosticPort | undefined;
}

export function createAcpDiagnosticHost(ports: AcpDiagnosticHostPorts) {
  const acpOperationLifetime = new AcpOperationLifetime();
  let acpSession: AcpSessionManager | undefined;
  let sessionSettlement: ReturnType<AcpSessionManager['close']> | undefined;
  let latestLaunch: symbol | undefined;

  async function sendDiagnosticToSideAgent(
    diagnostic: SideAgentDiagnosticEvent,
    envelope: JsonlViewDiagnosticEnvelope,
    context: vscode.ExtensionContext | undefined,
  ): Promise<void> {
    let pendingDelivery: Promise<void> | undefined;
    await acpOperationLifetime.run(async () => {
      const profiles = readConfiguredAcpProfiles();
      if (profiles.invalidCount > 0) {
        appendOutputLog(ports.output(), 'acp-profile-config', JSON.stringify({ invalidCount: profiles.invalidCount }));
        if (profiles.profiles.length === 0) {
          void vscode.window.showInformationMessage('ACP agent configuration is invalid. Review jsonlView.acp.profiles or the legacy jsonlView.acp.command setting.');
          return;
        }
      }
      if (profiles.profiles.length > 0 || profiles.configured) {
        if (profiles.profiles.length === 0) {
          void vscode.window.showInformationMessage('No valid ACP agent profile is configured. Review jsonlView.acp.profiles in Settings.');
          return;
        }
        if (!vscode.workspace.isTrusted) {
          await vscode.env.clipboard.writeText(formatDiagnosticPrompt(envelope));
          if (!acpOperationLifetime.isOpen) return;
          void vscode.window.showInformationMessage('The workspace is untrusted, so the configured ACP agent was not launched. The bounded diagnostic prompt was copied instead.');
          return;
        }
        if (context !== undefined) {
          const profile = profiles.profiles.length === 1
            ? profiles.profiles[0]
            : await chooseAcpAgentProfile(profiles.profiles, acpOperationLifetime.signal);
          if (profile === undefined || !acpOperationLifetime.isOpen) return;
          await runDiagnosticViaAcp(envelope, context, profile);
          return;
        }
      }
      // Only ACP-owned selection and session work participates in shutdown.
      // An optional host command may never settle, so start it outside the
      // tracked lifetime and guard all of its follow-up effects after awaiting.
      const diagnostics = ports.sideAgentDiagnostics();
      pendingDelivery = (async () => {
        const delivery = await diagnostics?.publish(diagnostic);
        if (!acpOperationLifetime.isOpen) return;
        appendOutputLog(ports.output(), 'side-agent-diagnostic', `kind=${diagnostic.kind} outcome=${delivery ?? 'unavailable'}`);
        if (delivery === 'delivered' || delivery === 'duplicate') return;

        // The external side-agent command is optional. Keep the fallback provider-neutral.
        const prompt = formatDiagnosticPrompt(envelope);
        await vscode.env.clipboard.writeText(prompt);
        if (!acpOperationLifetime.isOpen) return;
        void vscode.window.showInformationMessage('No side-agent MCP bridge is available. The bounded diagnostic prompt was copied instead.');
      })();
    });
    if (pendingDelivery !== undefined) void pendingDelivery.catch(() => {});
  }

  function sendConfiguredDiagnosticViaAcp(envelope: JsonlViewDiagnosticEnvelope, context: vscode.ExtensionContext): Promise<void> {
    return acpOperationLifetime.run(async () => {
      const profile = await selectConfiguredAcpAgentProfile((invalidCount) => {
        appendOutputLog(ports.output(), 'acp-profile-config', JSON.stringify({ invalidCount }));
      }, acpOperationLifetime.signal);
      if (profile === undefined || !acpOperationLifetime.isOpen) return;
      await runDiagnosticViaAcp(envelope, context, profile);
    });
  }

  async function runDiagnosticViaAcp(envelope: JsonlViewDiagnosticEnvelope, context: vscode.ExtensionContext, profile: AcpAgentProfile): Promise<void> {
    if (!acpOperationLifetime.isOpen || !requireTrustedWorkspace()) return;
    const launch = Symbol();
    latestLaunch = launch;
    // Keep the predecessor's settlement available to every confirmed replacement.
    const previousSession = acpSession;
    if (previousSession !== undefined) {
      acpSession = undefined;
      sessionSettlement = previousSession.close();
    }
    await sessionSettlement;
    if (!acpOperationLifetime.isOpen || latestLaunch !== launch) return;
    sessionSettlement = undefined;
    if (!requireTrustedWorkspace()) return;
    const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const source = ports.activeResourceUri();
    const mcpServers: readonly AcpMcpServerStdio[] = source !== undefined && source.scheme === 'file' && isJsonlResource(source)
      ? [{
        name: 'jsonlview',
        command: process.execPath,
        args: [resolve(context.extensionPath, 'dist', 'mcp-server.cjs')],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'JSONLVIEW_EXTENSION_PATH', value: context.extensionPath },
          { name: 'JSONLVIEW_MCP_SOURCE_ID', value: 'active-jsonl' },
          { name: 'JSONLVIEW_MCP_SOURCE_PATH', value: source.fsPath },
        ],
      }]
      : [];
    const acpUpdates: unknown[] = [];
    let acpUpdatesBytes = 0;
    let acpUpdatesTruncated = false;
    let acpPromptResult: unknown;
    let acpSessionId: string | undefined;
    let cancellationRequested = false;
    let stage: AcpSessionStage = 'launch';
    let progress: AcpDiagnosticProgress | undefined;
    let awaitingPermission = false;
    const started = Date.now();
    const activeAcpSession = new AcpSessionManager({
      launch: {
        command: profile.command,
        args: profile.args,
        executionTarget: { kind: profile.executionTarget },
        ...(workspacePath === undefined ? {} : { cwd: workspacePath, sessionCwd: workspacePath }),
        sessionMcpServers: mcpServers,
        timeoutMs: profile.timeoutMs,
      },
      onStderr: (line) => appendOutputLog(ports.output(), 'acp-stderr', JSON.stringify({ bytes: Buffer.byteLength(line, 'utf8') })),
      onStage: (next) => {
        stage = next;
        progress?.report(next);
        appendOutputLog(ports.output(), 'acp-stage', JSON.stringify({ stage: next, elapsedMs: Date.now() - started }));
      },
      onRequestPermission: async (request, signal) => {
        if (signal.aborted) return { outcome: 'cancelled' };
        const options = request.options.filter((option) => option.kind === 'allow_once' || option.kind === 'reject_once');
        if (options.length === 0) return { outcome: 'cancelled' };
        const cancellation = new vscode.CancellationTokenSource();
        const abort = (): void => cancellation.cancel();
        signal.addEventListener('abort', abort, { once: true });
        try {
          awaitingPermission = true;
          progress?.report('permission');
          const picked = await vscode.window.showQuickPick(options.map((option) => ({
            label: option.name, description: option.kind === 'allow_once' ? 'Allow once' : 'Reject once', optionId: option.optionId,
          })), { title: 'ACP tool permission', placeHolder: request.toolCall.title ?? 'Choose a permission for this tool call', ignoreFocusOut: true }, cancellation.token);
          return picked === undefined || signal.aborted ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: picked.optionId };
        } finally {
          awaitingPermission = false;
          if (!cancellationRequested) progress?.report('session/prompt');
          signal.removeEventListener('abort', abort);
          cancellation.dispose();
        }
      },
      onUpdate: (event) => {
        const update = event.update;
        if (!awaitingPermission && !cancellationRequested && typeof update === 'object' && update !== null &&
          'sessionUpdate' in update && update.sessionUpdate === 'agent_message_chunk') progress?.report('receiving');
        if (acpUpdates.length >= ACP_TRANSCRIPT_MAX_UPDATES) {
          acpUpdatesTruncated = true;
          return;
        }
        let encoded: string;
        try { encoded = JSON.stringify(event); } catch { acpUpdatesTruncated = true; return; }
        const bytes = Buffer.byteLength(encoded, 'utf8');
        if (acpUpdatesBytes + bytes > ACP_TRANSCRIPT_MAX_BYTES) {
          acpUpdatesTruncated = true;
          return;
        }
        acpUpdates.push(JSON.parse(encoded) as unknown);
        acpUpdatesBytes += bytes;
      },
    });
    acpSession = activeAcpSession;
    try {
      await withAcpDiagnosticProgress(async (operationProgress) => {
        progress = operationProgress;
        const token = progress.token;
        const cancellation = token.onCancellationRequested(() => {
          cancellationRequested = true;
          progress?.report('cancelling');
          activeAcpSession.cancel();
        });
        try {
          if (!acpOperationLifetime.isOpen) return;
          if (token.isCancellationRequested) throw new AcpSessionCancelledError();
          acpSessionId = await activeAcpSession.start();
          if (token.isCancellationRequested) throw new AcpSessionCancelledError();
          acpPromptResult = await activeAcpSession.prompt(formatDiagnosticPrompt(envelope));
          cancellationRequested ||= token.isCancellationRequested;
        } finally {
          progress = undefined;
          cancellation.dispose();
        }
      });
      if (acpSession !== activeAcpSession) return;
      const cancelledByAgent = typeof acpPromptResult === 'object' && acpPromptResult !== null &&
        'stopReason' in acpPromptResult && acpPromptResult.stopReason === 'cancelled';
      const transcript = {
        schema: 'jsonlview.acp-transcript.v2',
        sessionId: acpSessionId,
        adapterId: profile.adapterId,
        agentProfileId: profile.id,
        protocolVersion: profile.protocolVersion,
        transport: profile.transport,
        executionTarget: profile.executionTarget,
        updates: acpUpdates,
        result: acpPromptResult,
        cancelled: cancellationRequested || cancelledByAgent,
        truncated: acpUpdatesTruncated,
      };
      const resultDocument = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(transcript, null, 2) });
      if (acpSession !== activeAcpSession) return;
      await vscode.window.showTextDocument(resultDocument, { preview: true });
      if (acpSession !== activeAcpSession) return;
      if (cancellationRequested || cancelledByAgent) {
        void vscode.window.showInformationMessage('The ACP diagnostic request was cancelled. The bounded transcript is open.');
      } else {
        void vscode.window.showInformationMessage('The bounded diagnostic was sent through the configured ACP agent.');
      }
    } catch (error) {
      if (acpSession !== activeAcpSession) return;
      if (error instanceof AcpSessionCancelledError) {
        void vscode.window.showInformationMessage('The ACP diagnostic request was cancelled.');
      } else {
        const { message, ...metadata } = describeAcpFailure(error, stage);
        appendOutputLog(ports.output(), 'acp-error', JSON.stringify({ ...metadata, elapsedMs: Date.now() - started }));
        void vscode.window.showErrorMessage(message, 'Open Output').then((action) => {
          if (action === 'Open Output') ports.output()?.show(true);
        });
      }
    } finally {
      const settlement = await activeAcpSession.close();
      if (settlement?.outcome === 'unknown') {
        appendOutputLog(ports.output(), 'acp-process-tree', 'outcome=unknown');
      }
      if (acpSession === activeAcpSession) acpSession = undefined;
    }
  }

  return {
    open: () => acpOperationLifetime.open(),
    sendDiagnosticToSideAgent,
    sendConfiguredDiagnosticViaAcp,
    async shutdown(): Promise<void> {
      const pendingAcpOperations = acpOperationLifetime.close();
      latestLaunch = undefined;
      const sessionClose = acpSession?.close();
      acpSession = undefined;
      const [, settlement] = await Promise.all([pendingAcpOperations, sessionClose]);
      sessionSettlement = undefined;
      if (settlement?.outcome === 'unknown') {
        appendOutputLog(ports.output(), 'acp-process-tree', 'outcome=unknown');
      }
    },
  };
}

function requireTrustedWorkspace(): boolean {
  if (vscode.workspace.isTrusted) return true;
  void vscode.window.showErrorMessage('ACP agents can only be launched in a trusted workspace.');
  return false;
}
