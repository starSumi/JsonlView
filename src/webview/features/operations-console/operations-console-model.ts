import type { WorkspaceState, WorkspacePhase } from '@webview/state';
import type { OperationsConfigurationSnapshot } from './operations-config-dto';

export const OPERATIONS_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'metrics', label: 'Metrics / OTel' },
  { id: 'logs', label: 'Logs' },
  { id: 'performance', label: 'Performance' },
  { id: 'inspect', label: 'Inspect / Replay' },
  { id: 'configuration', label: 'Configuration' },
] as const;
export type OperationsTab = typeof OPERATIONS_SECTIONS[number]['id'];
export const OPERATIONS_TABS: readonly OperationsTab[] = OPERATIONS_SECTIONS.map(section => section.id);

export interface OperationsReaderProjection {
  readonly phase: WorkspacePhase;
  readonly indexedRecords?: string;
  readonly indexedBytes?: string;
  readonly indexComplete?: boolean;
  readonly pending: boolean;
  readonly hasError: boolean;
  readonly invalidationReason?: 'append' | 'truncate' | 'replace' | 'delete' | 'unknown';
}

export type OperationsConfigurationReadState =
  | { readonly status: 'initial' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly snapshot: OperationsConfigurationSnapshot }
  | { readonly status: 'empty' }
  | { readonly status: 'unavailable'; readonly reason: 'host-inspection-not-connected' | 'unsupported-host' }
  | { readonly status: 'error'; readonly code: 'request-failed' | 'invalid-response' }
  | { readonly status: 'cancelled' };

export interface OperationsConsoleActions {
  readonly onShowOutput?: (() => void) | undefined;
  readonly onInspectRecord?: (() => void) | undefined;
  readonly onRecoverRawExport?: (() => void) | undefined;
  readonly onOpenDiagnostics?: (() => void) | undefined;
}

export interface OperationsNavigationProps {
  readonly section: OperationsTab;
  readonly onSectionChange: (section: OperationsTab) => void;
  readonly idPrefix?: string | undefined;
}

export interface OperationsConsoleProps {
  readonly section: OperationsTab;
  readonly reader?: OperationsReaderProjection | undefined;
  readonly configuration: OperationsConfigurationReadState;
  readonly onRefreshConfiguration?: (() => void) | undefined;
  readonly onCancelConfiguration?: (() => void) | undefined;
  readonly actions?: OperationsConsoleActions | undefined;
  readonly idPrefix?: string | undefined;
}

/** Removes everything outside the allowlisted current-reader summary. */
export function projectOperationsReader(state: Pick<WorkspaceState,
  'phase' | 'summary' | 'pending' | 'error' | 'invalidationReason'> | undefined): OperationsReaderProjection | undefined {
  if (state === undefined) return undefined;
  const indexedRecords = safeDecimalCount(state.summary?.indexedRecords);
  const indexedBytes = safeDecimalCount(state.summary?.indexedBytes);
  const reason = state.invalidationReason;
  return {
    phase: state.phase,
    ...(indexedRecords === undefined ? {} : { indexedRecords }),
    ...(indexedBytes === undefined ? {} : { indexedBytes }),
    ...(typeof state.summary?.indexingComplete !== 'boolean' ? {} : { indexComplete: state.summary.indexingComplete }),
    pending: Object.values(state.pending).some(value => value !== undefined),
    hasError: state.error !== undefined,
    ...(reason === 'append' || reason === 'truncate' || reason === 'replace' || reason === 'delete' || reason === 'unknown'
      ? { invalidationReason: reason } : {}),
  };
}

export function nextOperationsTab(current: OperationsTab, key: string): OperationsTab | undefined {
  if (key === 'Home') return 'overview';
  if (key === 'End') return 'configuration';
  const index = OPERATIONS_TABS.indexOf(current);
  if (key === 'ArrowRight' || key === 'ArrowDown') return OPERATIONS_TABS[(index + 1) % OPERATIONS_TABS.length];
  if (key === 'ArrowLeft' || key === 'ArrowUp') return OPERATIONS_TABS[(index + OPERATIONS_TABS.length - 1) % OPERATIONS_TABS.length];
  return undefined;
}

function safeDecimalCount(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,19})$/u.test(value) ? value : undefined;
}
