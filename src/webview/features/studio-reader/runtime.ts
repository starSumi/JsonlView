import type { PersistedWorkspaceState } from '@webview/state';
import type { AppRuntime } from '@webview/runtime/app-runtime';
import { isStudioReaderEnvelope, sameStudioReaderAddress, STUDIO_READER_VERSION, type StudioReaderAttached } from '@shared/contracts/studio-reader';
import { validateWebviewRequest } from '@shared/contracts/webview-request';

export type StudioReaderActivity = 'reader' | 'mcp' | 'diagnostics' | 'operations' | 'paused';

/** A fresh namespace per attachment; native/catalog messages cannot enter this client. */
export function createStudioReaderRuntime(attached: StudioReaderAttached,
  postMessage: (value: unknown) => void,
  events: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  navigation: NonNullable<AppRuntime['navigation']>, isActive: () => boolean = () => true,
  activity: () => StudioReaderActivity = () => 'reader'): AppRuntime & { dispose(): void } {
  let disposed = false;
  let state: PersistedWorkspaceState | undefined;
  const listeners = new Set<() => void>();
  let ownsCancellation: ((requestId: string) => boolean) | undefined;
  const { source, ...address } = attached;
  return {
    session: { documentId: source.documentId, generation: source.generation, ...(source.epoch === undefined ? {} : { epoch: source.epoch }) },
    startupId: attached.attachmentId, pageSize: source.pageSize, navigation,
    ...(source.waterfallPreference ? { waterfallPreference: source.waterfallPreference } : {}),
    registerCancellationOwner: owns => {
      if (disposed) return () => {};
      ownsCancellation = owns;
      return () => { if (ownsCancellation === owns) ownsCancellation = undefined; };
    },
    api: {
      getState: () => state,
      setState: next => { if (!disposed) state = next; },
      postMessage: payload => {
        if (disposed || !isActive()) return;
        const request = validateWebviewRequest(payload).request;
        if (activity() !== 'reader') {
          if (!request) return;
          const allowed = request.type === 'CANCEL' ? ownsCancellation?.(request.payload.targetRequestId) === true
            : request.type === 'STUDIO_MCP_REQUEST' ? activity() === 'mcp'
              : request.type === 'GET_OPERATIONS_CONFIGURATION' ? activity() === 'operations'
              : request.type === 'DIAGNOSE_ERROR' && activity() === 'diagnostics';
          if (!allowed) return;
        }
        postMessage({ ...address, type: 'STUDIO_READER_REQUEST', protocolVersion: STUDIO_READER_VERSION, payload });
      },
    },
    subscribe: listener => {
      const receive: EventListener = event => {
        const value: unknown = (event as MessageEvent<unknown>).data;
        if (!disposed && isActive() && isStudioReaderEnvelope(value) && value.type === 'STUDIO_READER_MESSAGE' && sameStudioReaderAddress(value, attached)) {
          listener(new MessageEvent('message', { data: value.payload }));
        }
      };
      events.addEventListener('message', receive);
      const close = () => { events.removeEventListener('message', receive); listeners.delete(close); };
      listeners.add(close);
      return close;
    },
    dispose: () => { disposed = true; ownsCancellation = undefined; for (const close of [...listeners]) close(); },
  };
}
