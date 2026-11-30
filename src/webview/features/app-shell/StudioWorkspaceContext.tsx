import type React from 'react';
import type { StudioWorkspaceController } from './use-studio-workspace';
import { workspacePanelId } from './StudioWorkspaceTabs';

const descriptions = {
  collections: 'Organize references to authorized sessions, files and sources. Local aliases and archives do not change source content.',
  previews: 'Open recent previews or save a separate copy. Saved copies can be registered as sources or filed into collections.',
  history: 'Review imported and pasted materials and the verification status of their saved copies.',
  import: 'Choose files or folders, connect a local agent, or open bounded pasted JSONL through the Host.',
  mcp: 'Observe the extension-owned MCP runtime and confirm access explicitly in the Host.',
  operations: 'Inspect the current reader and explicitly read its safe configuration.',
  diagnostics: 'Inspect the current reader lifecycle and request a bounded diagnostic context.',
  query: 'Build and run a bounded query using the current document and its existing query controller.',
  sessions: 'Browse authorized sources and sessions.', document: 'Read the current document.',
} as const;

export function StudioWorkspaceContext({ workspace, context }: { readonly workspace: StudioWorkspaceController; readonly context?: React.ReactNode }): React.JSX.Element {
  if (context !== undefined) return <>{context}</>;
  if (workspace.active === null) return <p className="studio-drawer-note">Open a workspace from the left rail.</p>;
  return <section className="studio-drawer-section studio-workspace-context">
    <p className="studio-drawer-note">{descriptions[workspace.active]}</p>
    <a className="studio-context-link" href={`#${workspacePanelId(workspace.active)}`}>Focus workspace</a>
  </section>;
}
