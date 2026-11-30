import type React from 'react';
import { Check, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';
import { formatBytes } from '@webview/format';

export interface WorkspaceHeaderProps {
  children: React.ReactNode;
  navigation?: React.ReactNode;
  secondary?: React.ReactNode;
  indexedBytes: string;
  sizeBytes: string;
  indexedRecords: string;
  validRecords: string;
  problemRecords: string;
  scannerLabel?: 'Node' | 'Native' | undefined;
  complete: boolean;
  phase: string;
  appendPending: boolean;
  rebuildAvailable: boolean;
  rebuildBusy: boolean;
  /** Actual shared left-pane visibility, including source routes and docked Query. */
  sessionsVisible: boolean;
  leftPaneControls?: 'studio-drawer' | 'query-studio' | 'sessions-workbench-left';
  detailVisible: boolean;
  detailDisabled: boolean;
  shellLayoutControls?: boolean | undefined;
  onRebuild: () => void;
  onToggleSessions: () => void;
  onToggleDetail: () => void;
}

export function WorkspaceHeader({ children, navigation, secondary, ...status }: WorkspaceHeaderProps): React.JSX.Element {
  const indexed = Number(status.indexedBytes);
  const size = Number(status.sizeBytes);
  const progress = size > 0 && Number.isFinite(size) && Number.isFinite(indexed)
    ? Math.max(0, Math.min(100, (indexed / size) * 100)) : 0;
  const rebuildLabel = status.appendPending ? 'Rebuild index to include appended records' : 'Rebuild index';

  return (
    <header className="workspace-header">
      <div className="workspace-header-primary">
        {status.shellLayoutControls !== false ? <button type="button" className="icon-button navigator-action" title={status.sessionsVisible ? 'Close left pane' : 'Open Agent Sessions'}
          aria-label={status.sessionsVisible ? 'Close left pane' : 'Open Agent Sessions'}
          aria-controls={status.leftPaneControls ?? 'studio-drawer'} aria-expanded={status.sessionsVisible} onClick={status.onToggleSessions}>
          <span className="layout-glyph layout-glyph-left" data-expanded={status.sessionsVisible} aria-hidden="true" />
        </button> : null}
        {navigation}
        <div className="toolbar workspace-controls">
          {children}
        {status.rebuildAvailable ? (
          <button
            type="button"
            className="rebuild-action rebuild-action-prominent"
            title={rebuildLabel}
            aria-label={rebuildLabel}
            disabled={status.rebuildBusy}
            onClick={status.onRebuild}
          >
            <RefreshCw size={14} className={status.rebuildBusy ? 'spin' : ''} aria-hidden />
            <span className="rebuild-action-label">Rebuild</span>
          </button>
        ) : null}
        </div>
        {status.shellLayoutControls !== false ? <button type="button" className="icon-button detail-layout-action" data-detail-toggle="true"
          title={status.detailVisible ? 'Close last opened record detail' : 'Open last opened record detail'}
          aria-label={status.detailVisible ? 'Close last opened record detail' : 'Open last opened record detail'}
          aria-controls="record-detail" aria-expanded={status.detailVisible} disabled={status.detailDisabled}
          onClick={status.onToggleDetail}>
          <span className="layout-glyph layout-glyph-right" data-expanded={status.detailVisible} aria-hidden="true" />
        </button> : null}
      </div>
      <div className={`workspace-header-secondary${secondary ? ' has-query' : ''}`}>
        <div className="status-strip" role="status" aria-live="polite">
          <span className="status-metric status-records">{status.indexedRecords} rows</span>
          <span className="status-metric status-bytes">{formatBytes(status.indexedBytes)} / {formatBytes(status.sizeBytes)}</span>
          <span className="status-metric status-valid"><Check size={13} aria-hidden />{status.validRecords}</span>
          <span
            role="status"
            className={`status-metric status-problems${status.problemRecords === '0' ? '' : ' status-problem'}`}
            data-empty={status.problemRecords === '0'}
            title="Problem records observed during hydration for this document generation; this is not a complete-file total"
            aria-label={`${status.problemRecords} problem records observed during hydration; not a complete-file total`}
          >
            <CircleAlert size={13} aria-hidden />
            <span>{status.problemRecords}</span>
            <span className="status-scope">{status.problemRecords === '1' ? 'problem' : 'problems'} observed</span>
          </span>
          {status.appendPending ? (
            <span className="snapshot-update" title="The current snapshot remains readable; rebuild to include appended records.">
              <span className="snapshot-update-label">Update pending</span>
              <span className="snapshot-update-compact">Pending</span>
            </span>
          ) : null}
          <span className="status-phase" data-complete={status.complete}>
            {!status.complete ? <LoaderCircle size={13} className="spin" aria-hidden /> : null}
            {status.phase}
          </span>
          {status.scannerLabel ? <span className="status-metric status-scanner">Last reported scanner: {status.scannerLabel}</span> : null}
          <span className="progress-track" role="progressbar" aria-label={`${progress.toFixed(0)}% indexed`}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}
            aria-valuetext={`${Math.round(progress)}% indexed`}>
            <span style={{ width: `${progress}%` }} />
          </span>
        </div>
        {secondary ? <div className="workspace-query-controls">{secondary}</div> : null}
      </div>
    </header>
  );
}
