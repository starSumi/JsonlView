import type React from 'react';

export function StudioWorkspaceEmpty({ canReopen, onReopen }: {
  readonly canReopen: boolean;
  readonly onReopen: () => void;
}): React.JSX.Element {
  return <section className="studio-workspace-empty" aria-label="No open workspaces" tabIndex={-1}>
    <h1>No open workspaces</h1>
    <p>Open a workspace from the left rail. Closing a workspace keeps its reader and drafts.</p>
    <button type="button" className="secondary-button" disabled={!canReopen} onClick={onReopen}>Reopen closed workspace</button>
  </section>;
}
