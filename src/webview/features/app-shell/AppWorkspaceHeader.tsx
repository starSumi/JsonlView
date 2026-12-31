import type React from 'react';
import type { DocumentSummary } from '@shared/contracts/record';
import { datasetProvenanceTooltip } from '@features/workspace/projections';
import { WorkspaceHeader, type WorkspaceHeaderProps } from '@widgets/workspace-header';

type ProfileOption = { id: string; displayName: string };

export interface AppWorkspaceHeaderProps {
  summary: (Omit<DocumentSummary, 'scanner'> & { scanner?: { version: unknown; backend: unknown } }) | undefined;
  phase: string;
  appendPending: boolean;
  rebuildAvailable: boolean;
  rebuildBusy: boolean;
  headerStatus: Pick<WorkspaceHeaderProps, 'sessionsVisible' | 'leftPaneControls' | 'detailControls' | 'detailVisible' | 'detailDisabled' | 'onToggleSessions' | 'onToggleDetail' | 'shellLayoutControls'>;
  tabs: React.ReactNode;
  secondary?: React.ReactNode;
  profileOptions: { options: ProfileOption[]; suggested?: ProfileOption };
  onRebuild: () => void;
  profileDisabled: boolean;
  onProfileChange: (profileId: string) => void;
  followMode: boolean;
  followDisabled: boolean;
  onFollowChange: (follow: boolean) => void;
}

export function AppWorkspaceHeader({ summary, phase, appendPending, rebuildAvailable, rebuildBusy, headerStatus,
  tabs, secondary, profileOptions, onRebuild, profileDisabled, onProfileChange, followMode, followDisabled, onFollowChange }: AppWorkspaceHeaderProps): React.JSX.Element {
  const backend = summary?.scanner?.version === 1 ? summary.scanner.backend : undefined;
  const scannerLabel = backend === 'node' ? 'Node' : backend === 'native' ? 'Native' : undefined;
  return (
    <WorkspaceHeader
      indexedBytes={summary?.indexedBytes ?? '0'} sizeBytes={summary?.snapshot.sizeBytes ?? '0'}
      indexedRecords={summary?.indexedRecords ?? '0'} validRecords={summary?.validRecords ?? '0'}
      problemRecords={summary?.problemRecords ?? '0'} complete={summary?.indexingComplete ?? false}
      scannerLabel={scannerLabel}
      phase={phase} appendPending={appendPending} rebuildAvailable={rebuildAvailable} rebuildBusy={rebuildBusy}
      {...headerStatus} onRebuild={onRebuild} navigation={tabs} secondary={<>{secondary}</>}
    >
      <div className="toolbar-context" title="File identity is provided by the VS Code editor tab">
        <span className="toolbar-context-mark" aria-hidden>JSONL</span>
      </div>
      <label className="compact-field profile-field" title="Profile controls semantic field labels and dataset projections">
        <span className="profile-label">Profile</span>
        <span className="profile-control">
          <select aria-label="Profile" value={summary?.profileId ?? 'generic'} disabled={profileDisabled}
            onChange={(event) => onProfileChange(event.target.value)}>
            {profileOptions.options.map((option) => <option value={option.id} key={option.id}>{option.displayName}</option>)}
          </select>
          {profileOptions.suggested ? <span className="profile-suggestion" role="note"
            title={`Suggested for this file: ${profileOptions.suggested.displayName}`}
            aria-label={`Suggested profile: ${profileOptions.suggested.displayName}`}>Suggested</span> : null}
          {summary?.datasetProvenance ? <span className={`dataset-head-status dataset-head-status-${summary.datasetProvenance.status}`}
            role="status" title={datasetProvenanceTooltip(summary.datasetProvenance)}
            aria-label={datasetProvenanceTooltip(summary.datasetProvenance)}>
            head sample: {summary.datasetProvenance.status}
          </span> : null}
        </span>
      </label>
      <label className="follow-toggle" title="Follow appended records">
        <input aria-label="Follow appended records" type="checkbox" checked={followMode} disabled={followDisabled}
          onChange={(event) => onFollowChange(event.target.checked)} />
        <span>Follow</span>
      </label>
    </WorkspaceHeader>
  );
}
