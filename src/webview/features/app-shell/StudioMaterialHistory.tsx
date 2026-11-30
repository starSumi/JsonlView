import type { MaterialView } from '@shared/contracts/materials';
import { canAttemptMaterialSave } from './studio-material-state';

export function StudioMaterialHistory({ items, busy, status, onRefresh, onOpen, onSaveAs, onInspect, onNext, onPrevious, hasPrevious }: {
  items: readonly MaterialView[]; busy: boolean; status?: string | undefined;
  onRefresh(): void; onOpen(material: MaterialView): void; onSaveAs(material: MaterialView): void; onInspect(operationId: string): void;
  onNext?: (() => void) | undefined; onPrevious(): void; hasPrevious: boolean;
}): React.JSX.Element {
  return <div className="studio-drawer-section">
    <h3>Material history</h3>
    <button type="button" className="studio-drawer-button" disabled={busy} onClick={onRefresh}>Refresh history</button>
    {status ? <p role="status" className="studio-drawer-note">{status}</p> : null}
    <ul className="studio-resource-list" aria-label="Material history" aria-busy={busy}>
      {items.map(material => <li key={material.materialId}>
        <button type="button" className="studio-resource-open" disabled={busy} onClick={() => onOpen(material)}>{material.displayName}</button>
        <span className="studio-drawer-note">{material.storage === 'source-reference' ? 'Original file reference' : 'Managed material copy'} · {material.origin.replace('studio-', '')} · {material.availability}</span>
        <span className="studio-drawer-note">History: {material.history.state} · {material.verifiedCopyCount} verified {material.verifiedCopyCount === 1 ? 'copy' : 'copies'}</span>
        {material.saveAttempt.state === 'unknown' ? <button type="button" className="studio-drawer-button" disabled={busy}
          onClick={() => { if (material.saveAttempt.state === 'unknown') onInspect(material.saveAttempt.operationId); }}>Check Save As status</button>
          : <button type="button" className="studio-drawer-button" disabled={busy || !canAttemptMaterialSave(material)} onClick={() => onSaveAs(material)}>Save As</button>}
      </li>)}
    </ul>
    {!items.length && !busy ? <p className="studio-drawer-note">Imported and pasted materials appear here. Opening a session does not create material history.</p> : null}
    <div className="studio-drawer-actions">
      <button type="button" className="studio-drawer-button" disabled={!hasPrevious || busy} onClick={onPrevious}>Previous page</button>
      <button type="button" className="studio-drawer-button" disabled={!onNext || busy} onClick={onNext}>Next page</button>
    </div>
  </div>;
}

export function StudioMaterialContext({ material, busy, onSaveAs, onOpenHistory }: {
  material: MaterialView; busy: boolean; onSaveAs(): void; onOpenHistory(): void;
}): React.JSX.Element {
  return <section className="studio-source-context" aria-label="Import provenance">
    <div className="studio-source-description">
      <strong>{material.storage === 'source-reference' ? 'Original file' : 'Managed material'} · {material.displayName}</strong>
      <span>{material.origin === 'studio-paste' ? 'Pasted JSONL retained as exact UTF-8 bytes.' : material.origin === 'studio-drop' ? 'Imported by dropping this file.' : 'Imported from the file picker.'}
        {material.savedCopy ? ` ${material.verifiedCopyCount} separate verified copies.` : ' Save As creates a separate verified copy.'}</span>
    </div>
    <div className="studio-source-actions">
      <button type="button" className="studio-drawer-button" disabled={busy || !canAttemptMaterialSave(material)} onClick={onSaveAs}>Save As</button>
      <button type="button" className="studio-drawer-button" onClick={onOpenHistory}>History</button>
    </div>
  </section>;
}
