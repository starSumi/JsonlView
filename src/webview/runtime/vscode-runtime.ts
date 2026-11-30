import type { WebviewOutboundRequest } from '@shared/types';
import type { PersistedWorkspaceState } from '@webview/state';
import { readLegacyDocumentBootstrap } from './bootstrap';
import type { HostRuntime, RuntimeDiagnosticCode, RuntimeSendResult, RuntimeStateResult, VsCodeRuntimeApi, VsCodeRuntimeOptions } from './types';

const MAX_STATE_BYTES = 256 * 1024;
const STATE_KEYS = new Set([
  'navigatorBridgeState', 'activeTab', 'displayMode', 'detailTab', 'detailWidth', 'query', 'filter', 'filters',
  'rowTypes', 'sort', 'sortDirection', 'sortOffset', 'sortOffsetHistory', 'sortPage', 'followMode',
  'insightDimension', 'insightScope', 'columnVisibility', 'columnWidths', 'columnOrder', 'studioLeftPaneWidth', 'studioActiveDrawer',
  'studioWorkspaceRoute', 'studioWorkspaceTabs', 'studioWorkspaceTabState', 'studioNativeDocumentActivation', 'studioResourceLocations', 'studioConsumedNavigationId', 'studioImportDraft', 'studioOperationsDrawerOpen',
]);

/** Owns one view's API access, subscriptions and local dispatch wrappers; never protocol correlation. */
export function createVsCodeRuntime(options: VsCodeRuntimeOptions): HostRuntime {
  let disposed = false;
  let acquired = false;
  let currentApi: VsCodeRuntimeApi | undefined;
  const subscriptions = new Map<(message: unknown) => void, () => void>();
  const dispatches = new Set<(result: RuntimeSendResult) => void>();
  const diagnose = (code: RuntimeDiagnosticCode): void => {
    try { options.diagnostic?.(code); } catch { /* An observer cannot change runtime settlement. */ }
  };
  const getApi = (): VsCodeRuntimeApi | undefined => {
    if (disposed) { diagnose('disposed'); return undefined; }
    if (!acquired) {
      acquired = true;
      try { currentApi = options.api ?? options.getCachedApi?.() ?? options.acquireApi?.(); }
      catch { diagnose('api-failed'); }
    }
    if (currentApi === undefined) diagnose('api-unavailable');
    return currentApi;
  };
  const postMessage = (message: WebviewOutboundRequest): Promise<RuntimeSendResult> => {
    if (disposed) return Promise.resolve({ status: 'rejected', code: 'disposed' });
    const api = getApi();
    if (api === undefined) return Promise.resolve({ status: 'rejected', code: 'send-rejected' });
    return new Promise((resolve) => {
      const finish = (result: RuntimeSendResult): void => {
        if (!dispatches.delete(finish)) return;
        if (result.status === 'rejected') diagnose(result.code);
        resolve(result);
      };
      dispatches.add(finish);
      try {
        const result = api.postMessage(message);
        Promise.resolve(result).then(
          (accepted) => finish(accepted === false
            ? { status: 'rejected', code: 'send-rejected' } : { status: 'queued-locally' }),
          () => finish({ status: 'rejected', code: 'send-failed' }),
        );
      } catch { finish({ status: 'rejected', code: 'send-failed' }); }
    });
  };
  const onMessage = (listener: (message: unknown) => void): (() => void) => {
    if (disposed) return () => undefined;
    const existing = subscriptions.get(listener);
    if (existing !== undefined) return existing;
    let active = true;
    const receive: EventListener = (event) => {
      if (disposed || !active || subscriptions.get(listener) !== unsubscribe) return;
      try { listener((event as MessageEvent<unknown>).data); }
      catch { diagnose('listener-failed'); }
    };
    const unsubscribe = (): void => {
      if (!active) return;
      active = false;
      if (subscriptions.get(listener) !== unsubscribe) return;
      subscriptions.delete(listener);
      options.eventTarget.removeEventListener('message', receive);
    };
    subscriptions.set(listener, unsubscribe);
    options.eventTarget.addEventListener('message', receive);
    return unsubscribe;
  };
  return {
    kind: 'vscode-webview',
    bootstrap: readLegacyDocumentBootstrap(options.dataset),
    transport: { postMessage, onMessage },
    state: {
      getState: () => {
        const api = getApi();
        if (api === undefined) return undefined;
        try {
          const value = api.getState();
          if (value === undefined) { diagnose('state-unavailable'); return undefined; }
          if (!isUiState(value)) { diagnose('state-invalid'); return undefined; }
          return value;
        } catch { diagnose('state-failed'); return undefined; }
      },
      setState: (state): RuntimeStateResult => {
        const api = getApi();
        if (api === undefined) return { status: 'unavailable' };
        if (!isUiState(state)) { diagnose('state-invalid'); return { status: 'invalid' }; }
        try { api.setState(state); return { status: 'stored' }; }
        catch { diagnose('state-failed'); return { status: 'failed' }; }
      },
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      for (const finish of dispatches) finish({ status: 'rejected', code: 'disposed' });
      currentApi = undefined;
    },
  };
}

function isUiState(value: unknown): value is PersistedWorkspaceState {
  try {
    if (!isPlainObject(value) || Object.keys(value).some((key) => !STATE_KEYS.has(key))) return false;
    const seen = new Set<object>();
    const pending: Array<{ value: unknown; leaving?: boolean }> = [{ value }];
    let remaining = MAX_STATE_BYTES;
    while (pending.length > 0) {
      const frame = pending.pop();
      if (frame === undefined) break;
      const item = frame.value;
      if (frame.leaving && item !== null && typeof item === 'object') { seen.delete(item); continue; }
      remaining -= 1;
      if (remaining < 0) return false;
      if (item === undefined || item === null || typeof item === 'boolean') continue;
      if (typeof item === 'number') { if (!Number.isFinite(item)) return false; continue; }
      if (typeof item === 'string') { remaining -= item.length; continue; }
      if (typeof item !== 'object' || (!Array.isArray(item) && !isPlainObject(item)) || seen.has(item)) return false;
      if (Array.isArray(item) && item.length > Math.floor((MAX_STATE_BYTES - 1) / 2)) return false;
      seen.add(item);
      pending.push({ value: item, leaving: true });
      const keys = Reflect.ownKeys(item);
      if (keys.length > remaining) return false;
      for (const key of keys) {
        if (Array.isArray(item) && key === 'length') continue;
        if (typeof key !== 'string') return false;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (descriptor === undefined || !('value' in descriptor) || !descriptor.enumerable) return false;
        if (!Array.isArray(item)) remaining -= key.length;
        pending.push({ value: descriptor.value });
      }
    }
    if (remaining < 0) return false;
    const serialized = JSON.stringify(value);
    return serialized.length <= MAX_STATE_BYTES && new TextEncoder().encode(serialized).byteLength <= MAX_STATE_BYTES;
  } catch { return false; }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
