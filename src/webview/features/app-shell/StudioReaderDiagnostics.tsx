import React from 'react';
import { AlertTriangle, CircleAlert, Copy, X } from 'lucide-react';
import type { WorkspaceError, WorkspaceState } from '../../state';
import { formatStartupDiagnosticContext } from '../../startup-diagnostic';

export interface StudioReaderDiagnosticsProps {
  phase: string;
  error?: WorkspaceError | undefined;
  status?: string | undefined;
  onDiagnose: (error: WorkspaceError, action: 'copy' | 'explain') => Promise<void>;
}

export function StudioReaderDiagnostics({ phase, error, status, onDiagnose }: StudioReaderDiagnosticsProps): React.JSX.Element {
  return <>
    <p>Reader state: {phase}</p>
    {error ? <>
      <p><strong>{error.code}</strong> {error.message}</p>
      <button type="button" className="studio-drawer-button" onClick={() => { void onDiagnose(error, 'copy'); }}>Copy diagnostic context</button>
      <button type="button" className="studio-drawer-button" onClick={() => { void onDiagnose(error, 'explain'); }}>Explain with VS Code Chat</button>
    </> : <p>No current reader error.</p>}
    {status ? <p role="status">{status}</p> : null}
  </>;
}

export function StudioReaderSourceFeedback({ invalidationReason, error, summaryAvailable, status, onDiagnose, onDismiss, onReload, onRetryRows, reloadBusy }: {
  invalidationReason: WorkspaceState['invalidationReason'];
  error: WorkspaceError | undefined;
  summaryAvailable: boolean;
  status: string | undefined;
  onDiagnose: StudioReaderDiagnosticsProps['onDiagnose'];
  onDismiss(): void;
  onReload(): void;
  onRetryRows?: (() => void) | undefined;
  reloadBusy: boolean;
}): React.JSX.Element {
  const sourceInvalidated = invalidationReason !== undefined && invalidationReason !== 'append';
  const reload = <button type="button" className="error-action" disabled={reloadBusy} onClick={onReload}>Reload snapshot</button>;
  return <>
    {sourceInvalidated ? (
      <div className="workspace-banner invalidated-banner" role="alert">
        <AlertTriangle size={15} aria-hidden />
        <span>Source changed ({invalidationReason}). This view is a stale snapshot.</span>
        {summaryAvailable ? reload : null}
      </div>
    ) : null}
    {error && (error.code !== 'SOURCE_UPDATING' || !summaryAvailable) ? (
      <div className={`workspace-banner error-banner${error.recoverable ? ' is-recoverable' : ''}`} role="alert">
        <CircleAlert size={15} aria-hidden />
        <span><strong>{error.code}</strong> {error.message}</span>
        {!sourceInvalidated && summaryAvailable && (error.code === 'SNAPSHOT_MISMATCH' || error.code === 'SNAPSHOT_RELOAD_FAILED') ? reload : null}
        {onRetryRows ? <button type="button" className="error-action" onClick={onRetryRows}>Retry page</button> : null}
        <button type="button" className="error-action" onClick={() => { void onDiagnose(error, 'explain'); }}>Explain with VS Code Chat</button>
        <button type="button" className="error-action" onClick={() => { void onDiagnose(error, 'copy'); }}>Copy context</button>
        <details className="diagnostic-context-fallback">
          <summary>View diagnostic context</summary>
          <div className="diagnostic-context-panel jv-scroll-pane">
            <pre>{formatStartupDiagnosticContext(error)}</pre>
            <button type="button" className="diagnostic-context-copy"
              aria-label="Copy diagnostic context" title="Copy diagnostic context"
              onClick={() => { void onDiagnose(error, 'copy'); }}>
              <Copy size={13} aria-hidden /><span>Copy context</span>
            </button>
          </div>
        </details>
        {status ? <span className="diagnostic-action-status" role="status" aria-live="polite">{status}</span> : null}
        {error.recoverable && summaryAvailable ? (
          <button type="button" aria-label="Dismiss error" title="Dismiss error" onClick={onDismiss}>
            <X size={14} aria-hidden />
          </button>
        ) : null}
      </div>
    ) : null}
  </>;
}
