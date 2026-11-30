import type { TemporaryPreviewStatus } from '@shared/types';
import { TemporaryPreviewActions } from '@widgets/workspace-header';

/** One shared owner keeps temporary guidance visible in every reader tab. */
export function StudioSourceContext({ status, onSaveAs, onOpenHistory }: {
  status: TemporaryPreviewStatus;
  onSaveAs: () => void;
  onOpenHistory: () => void;
}): React.JSX.Element {
  return <section className="studio-source-context" aria-label="Source context">
    <div className="studio-source-description">
      <strong>{status.savedCopy ? 'Copy saved · preview remains temporary' : 'Temporary preview'}</strong>
      <span>Available during this VS Code session. Save As creates a separate copy and keeps this preview open.</span>
    </div>
    <div className="studio-source-actions">
      <TemporaryPreviewActions status={status} onSaveAs={onSaveAs} />
      <button type="button" className="studio-drawer-button" onClick={onOpenHistory}>History</button>
    </div>
  </section>;
}
