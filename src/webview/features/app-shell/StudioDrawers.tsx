import React, { type ReactNode } from 'react';
import { SOURCE_INTAKE_MAX_BYTES, type IntakeStatusReply, type SourceDropMessage } from '@shared/contracts/intake';
import type { AppDrawer } from './app-shell-state';
import type { MaterialView } from '@shared/contracts/materials';
import type { StudioSessionsDrawerProps } from './StudioSessionsDrawer';
import type { StudioResourceRoute } from './studio-workspace-state';
import { restoreStudioImportDraft, STUDIO_IMPORT_DRAFT_MAX_BYTES } from './studio-import-draft';

/** Host adapters supply actions and projections; opening a drawer has no effects. */
export interface StudioUiPort {
  drawers?: Partial<Record<AppDrawer, ReactNode>>;
  pages?: Partial<Record<StudioResourceRoute, ReactNode>>;
  contexts?: Partial<Record<StudioResourceRoute, ReactNode>>;
  sessions?: StudioSessionsDrawerProps;
  sourceContext?: ReactNode;
  onChooseFiles?: () => void;
  onChooseFolder?: () => void;
  onPasteJsonl?: (text: string) => void;
  onConnect?: () => void;
  onDropIntake?: (payload: SourceDropMessage) => void;
  intakeStatus?: IntakeStatusReply;
  materialContext?: MaterialView;
  onSaveMaterialCopy?: (material: MaterialView) => void;
  materialSaving?: boolean;
  mcpDiagnostics?: ReactNode;
  importDraft?: { initial: unknown; persist(text: string): void };
}

export interface StudioDrawersProps {
  drawer: AppDrawer;
  studio?: StudioUiPort | undefined;
  /** @deprecated Retained for callers; source actions belong to the SPA left rail. */
  onOpenNativeNavigator: () => void;
  diagnostics?: ReactNode;
}

export function StudioDrawers({ drawer, studio, onOpenNativeNavigator,
  diagnostics }: StudioDrawersProps): React.JSX.Element {
  const projection = studio?.drawers?.[drawer];
  if (projection !== undefined) return <>{projection}</>;
  if (drawer === 'import') return <StudioImport studio={studio} onOpenNativeNavigator={onOpenNativeNavigator} />;
  if (drawer === 'sessions') return <div className="studio-drawer-section">
    <h3>Agent Sessions</h3>
    <p>The embedded Sessions view is unavailable in this editor. Opening this drawer does not scan or authorize sources.</p>
  </div>;
  if (drawer === 'history') return <div className="studio-drawer-section">
    <h3>Material history</h3>
    <p>Material history is not connected in this view yet.</p>
  </div>;
  if (drawer === 'mcp') return <>{studio?.mcpDiagnostics}</>;
  return <><div className="studio-drawer-section">
    <h3>Reader diagnostics</h3>
    {diagnostics ?? <p>No reader diagnostic is available.</p>}
  </div></>;
}

export function StudioImport({ studio }: Pick<StudioDrawersProps, 'studio' | 'onOpenNativeNavigator'>): React.JSX.Element {
  const [text, setText] = React.useState(() => restoreStudioImportDraft(studio?.importDraft?.initial));
  React.useEffect(() => {
    if (studio?.intakeStatus?.clearText) setText('');
  }, [studio?.intakeStatus]);
  const bytes = new TextEncoder().encode(text).byteLength;
  const busy = studio?.intakeStatus?.state === 'busy';
  const oversized = bytes > SOURCE_INTAKE_MAX_BYTES;
  React.useEffect(() => { studio?.importDraft?.persist(restoreStudioImportDraft(text)); }, [text, studio?.importDraft?.persist]);
  return <div className="studio-drawer-section">
    <h3>Use a source</h3>
    <p>Choose a JSONL / NDJSON source, drop one file anywhere in the reader, or paste JSONL. Save As creates a separate copy.</p>
    <div className="studio-drawer-actions">
      <button type="button" className="studio-drawer-button" disabled={busy || !studio?.onChooseFiles} onClick={studio?.onChooseFiles}>Choose files</button>
      <button type="button" className="studio-drawer-button" disabled={busy || !studio?.onChooseFolder} onClick={studio?.onChooseFolder}>Choose folder</button>
      <button type="button" className="studio-drawer-button" disabled={busy || !studio?.onConnect} onClick={studio?.onConnect}>Connect local agent</button>
    </div>
    <label className="studio-paste-label" htmlFor="studio-paste-jsonl">Paste JSONL</label>
    <textarea id="studio-paste-jsonl" className="studio-paste-input jv-scroll-pane" value={text} rows={8} spellCheck={false}
      aria-describedby="studio-paste-limit" aria-invalid={oversized} disabled={busy}
      onChange={(event) => setText(event.target.value)} />
    <p id="studio-paste-limit" className="studio-drawer-note">Up to 1 MiB of UTF-8 text. {oversized ? 'This draft exceeds the limit.' : `${bytes.toLocaleString()} bytes`}</p>
    {studio?.importDraft && bytes > STUDIO_IMPORT_DRAFT_MAX_BYTES
      ? <p className="studio-drawer-note" role="status">This draft exceeds the 64 KiB reload limit. Keep this editor open until you import it.</p> : null}
    <button type="button" className="studio-drawer-button studio-drawer-button-primary"
      disabled={busy || oversized || !text.trim() || !studio?.onPasteJsonl}
      onClick={() => studio?.onPasteJsonl?.(text)}>Open pasted JSONL</button>
    {studio?.intakeStatus ? <p className="studio-drawer-note" role="status" aria-live="polite">{studio.intakeStatus.text}</p> : null}
    {!studio?.onChooseFiles || !studio.onChooseFolder || !studio.onPasteJsonl || !studio.onConnect
      ? <p className="studio-drawer-note">Some source actions are not connected in this view yet. Open Agent Sessions in the left rail to connect or authorize a source.</p> : null}
  </div>;
}
