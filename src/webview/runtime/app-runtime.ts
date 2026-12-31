import type { PersistedWorkspaceState } from '@webview/state';
import type { ProtocolSession, VsCodeMessageClient } from '@webview/protocol-client';
import type { StartupStage } from '@shared/contracts/errors';
import type { ExtensionMessage } from '@shared/types';
import { createStartupStageReceipt } from '@webview/startup-handshake';
import { readWaterfallPreferenceBootstrap, type WaterfallPreferenceSnapshot } from '@shared/contracts/waterfall-preference';
import { RECORD_PAGE_LIMITS } from '@shared/record-page-limits';

export interface AppRuntime {
  readonly api: { getState(): PersistedWorkspaceState | undefined; setState(state: PersistedWorkspaceState): unknown; postMessage(message: unknown): void };
  readonly session: Readonly<ProtocolSession>;
  readonly startupId: string;
  readonly pageSize: number;
  readonly waterfallPreference?: WaterfallPreferenceSnapshot;
  subscribe(listener: (event: MessageEvent<unknown>) => void): () => void;
  readonly registerCancellationOwner?: (owns: (requestId: string) => boolean) => () => void;
  readonly navigation?: { readonly sessionsVisible: boolean; readonly leftPaneControls: 'studio-drawer' | 'query-studio' | 'sessions-workbench-left'; readonly onToggleSessions: () => void;
    readonly registerQuery?: (open: () => void) => () => void };
}

type AppMessageObserver = (message: ExtensionMessage) => void;

/** Fan accepted App messages to passive observers before owner orchestration. */
export function createAppMessageObservers(client: Pick<VsCodeMessageClient, 'accept'>): {
  readonly observe: (observer: AppMessageObserver) => () => void;
  readonly forward: (receive: AppMessageObserver) => (event: MessageEvent<unknown>) => void;
} {
  const observers = new Set<AppMessageObserver>();
  return {
    observe: observer => {
      observers.add(observer);
      return () => { observers.delete(observer); };
    },
    forward: receive => event => {
      const message = client.accept(event.data);
      if (!message) return;
      for (const observer of [...observers]) observer(message);
      receive(message);
    },
  };
}

let nativeApi: AppRuntime['api'] | undefined;
let nativeContext: Window | undefined;
export function nativeAppRuntime(): AppRuntime {
  if (nativeContext !== window || nativeApi === undefined) {
    nativeApi = (window as Window & { __jsonlViewVscodeApi?: AppRuntime['api'] }).__jsonlViewVscodeApi
      ?? acquireVsCodeApi<PersistedWorkspaceState>();
    nativeContext = window;
  }
  const epoch = Number(document.body.dataset.epoch);
  const configuredPageSize = Number(document.body.dataset.pageSize ?? '100');
  return {
    api: nativeApi,
    waterfallPreference: readWaterfallPreferenceBootstrap(document.body.dataset.waterfallPreference),
    session: { documentId: document.body.dataset.documentId ?? document.body.dataset.uri ?? 'jsonl-view-bootstrap',
      generation: document.body.dataset.generation ?? 'bootstrap',
      ...(document.body.dataset.epoch !== undefined && Number.isSafeInteger(epoch) && epoch >= 0 ? { epoch } : {}) },
    startupId: document.body.dataset.startupId ?? '', pageSize: Number.isSafeInteger(configuredPageSize)
      ? Math.min(RECORD_PAGE_LIMITS.maxRowsPerPage, Math.max(20, configuredPageSize)) : 100,
    subscribe: listener => { window.addEventListener('message', listener); return () => window.removeEventListener('message', listener); },
  };
}
export function reportAppStartup(runtime: AppRuntime, stage: StartupStage, session: Readonly<ProtocolSession>, rows?: number): void {
  const receipt = createStartupStageReceipt(stage, { ...session, startupId: runtime.startupId }, rows);
  if (receipt !== undefined) runtime.api.postMessage(receipt);
}
