import type { WebviewOutboundRequest } from '@shared/types';
import type { ExecutionIdentity, RuntimeExecutionIdentity } from '@shared/execution-identity';
import type { ProtocolSession } from '@webview/protocol-client';
import type { PersistedWorkspaceState } from '@webview/state';

export type RuntimeSendResult =
  | { status: 'queued-locally' }
  | { status: 'rejected'; code: 'send-rejected' | 'send-failed' | 'disposed' };

export type RuntimeStateResult = { status: 'stored' | 'unavailable' | 'invalid' | 'failed' };
export type RuntimeDiagnosticCode =
  | 'api-unavailable' | 'api-failed' | 'state-unavailable' | 'state-invalid' | 'state-failed'
  | 'send-rejected' | 'send-failed' | 'disposed' | 'listener-failed';

/** The acquired browser API returns void; unknown permits defensive channel fault injection. */
export interface VsCodeRuntimeApi {
  postMessage(message: WebviewOutboundRequest): unknown;
  getState(): unknown;
  setState(state: PersistedWorkspaceState): unknown;
}

export interface LegacyDocumentBootstrap {
  readonly waterfallPreference?: import('@shared/contracts/waterfall-preference').WaterfallPreferenceSnapshot;
  readonly session: Readonly<ProtocolSession>;
  readonly pageSize: number;
  readonly rowOrder: 'asc' | 'desc';
  readonly startupId: string;
  readonly runtimeIdentity: Readonly<RuntimeExecutionIdentity>;
  readonly executionIdentity: Readonly<ExecutionIdentity>;
}

export interface VsCodeRuntimeOptions {
  eventTarget: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  dataset: Readonly<Record<string, string | undefined>>;
  api?: VsCodeRuntimeApi;
  getCachedApi?: () => VsCodeRuntimeApi | undefined;
  acquireApi?: () => VsCodeRuntimeApi | undefined;
  diagnostic?: (code: RuntimeDiagnosticCode) => void;
}

export interface HostRuntime {
  readonly kind: 'vscode-webview';
  readonly bootstrap: Readonly<LegacyDocumentBootstrap>;
  readonly transport: {
    postMessage(message: WebviewOutboundRequest): Promise<RuntimeSendResult>;
    onMessage(listener: (message: unknown) => void): () => void;
  };
  readonly state: {
    getState(): PersistedWorkspaceState | undefined;
    setState(state: PersistedWorkspaceState): RuntimeStateResult;
  };
  dispose(): void;
}
