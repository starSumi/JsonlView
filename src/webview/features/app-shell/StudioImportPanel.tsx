import { createLucideIcon, PanelLeft, Plus, X } from 'lucide-react';
import React from 'react';
import { checkStudioImportText, studioImportTextError } from '@shared/contracts/studio-import-text';
import type { StudioSessionProvider, StudioSourceGrantRow } from '@shared/contracts/studio-sessions';
import { isStudioSourceDrag } from './studio-drop';

const SquareArrowUpRightExit = createLucideIcon('SquareArrowUpRightExit', [
  ['path', { d: 'M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6', key: 'frame' }],
  ['path', { d: 'm21 3-9 9', key: 'arrow' }],
  ['path', { d: 'M15 3h6v6', key: 'tip' }],
]);

export interface StudioImportReview {
  readonly text: string;
  readonly result: Extract<ReturnType<typeof checkStudioImportText>, { ok: true }>;
  readonly name?: string;
  readonly fromDraft: boolean;
}

export function inspectStudioImport(text: string, fromDraft: boolean, name?: string): StudioImportReview | string {
  const result = checkStudioImportText(text);
  return result.ok ? { text, fromDraft, result, ...(name === undefined ? {} : { name }) } : studioImportTextError(result);
}

interface Props {
  readonly active: boolean;
  readonly expanded: boolean;
  readonly busy: boolean;
  readonly status: string | undefined;
  readonly error: string | undefined;
  readonly draft: string;
  readonly review: StudioImportReview | undefined;
  readonly grant: StudioSourceGrantRow | undefined;
  readonly confirmProvider: StudioSessionProvider | undefined;
  readonly sourcePending: boolean;
  readonly providers: readonly { readonly id: StudioSessionProvider; readonly label: string }[];
  readonly onMode: (expanded: boolean) => void;
  readonly onClose: () => void;
  readonly onChoose: (kind: 'file' | 'folder') => void;
  readonly onDraft: (text: string) => void;
  readonly onInspect: () => void;
  readonly onOpen: (review: StudioImportReview) => void;
  readonly onDrop: (transfer: DataTransfer) => void;
  readonly onGrant: (provider: StudioSessionProvider) => void;
  readonly onCancelGrant: () => void;
  readonly onCancelSource: () => void;
}

export function StudioImportPanel(props: Props): React.JSX.Element {
  const [editing, setEditing] = React.useState(Boolean(props.draft));
  const [dragging, setDragging] = React.useState(false);
  const [provider, setProvider] = React.useState<{ readonly grantId: string; readonly id: StudioSessionProvider }>();
  const depth = React.useRef(0);
  const mode = React.useRef<HTMLButtonElement>(null);
  const wasExpanded = React.useRef(props.expanded);
  const panel = React.useRef<HTMLDivElement>(null);
  const textarea = React.useRef<HTMLTextAreaElement>(null);
  const authorize = React.useRef<HTMLButtonElement>(null);
  const editorId = React.useId();
  const closeId = React.useId();
  const feedbackId = React.useId();
  React.useLayoutEffect(() => {
    if (wasExpanded.current && !props.expanded && props.draft) setEditing(true);
    wasExpanded.current = props.expanded;
  }, [props.expanded, props.draft]);
  React.useLayoutEffect(() => {
    if (props.active && props.grant) authorize.current?.focus();
    if (!props.active) { depth.current = 0; setDragging(false); }
  }, [props.active, props.grant]);
  const changeMode = React.useCallback((expanded: boolean): void => {
    if (!expanded && props.draft) setEditing(true);
    props.onMode(expanded);
    mode.current?.focus({ preventScroll: true });
  }, [props.draft, props.onMode]);
  const revealDraft = (): void => {
    setEditing(true);
    requestAnimationFrame(() => { if (!textarea.current?.closest('[hidden], [inert]')) textarea.current?.focus(); });
  };
  const setDropEffect = (event: React.DragEvent): boolean => {
    if (!isStudioSourceDrag(event.dataTransfer) || event.dataTransfer.types.includes('application/x-jsonlview-workspace-tab')) return false;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = props.busy ? 'none' : 'copy';
    return true;
  };
  const selectedProvider = props.confirmProvider ?? props.grant?.providerId ?? (provider && provider.grantId === props.grant?.grantId ? provider.id : 'generic');
  const checkLabel = props.expanded ? 'Check draft' : 'Preview draft';
  React.useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const keydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (props.grant) {
        if (!props.busy) { props.onCancelGrant(); mode.current?.focus(); }
      } else if (event.target === textarea.current) mode.current?.focus();
      else if (props.expanded) changeMode(false);
      else props.onClose();
    };
    element.addEventListener('keydown', keydown);
    return () => element.removeEventListener('keydown', keydown);
  }, [props, changeMode]);
  return <div ref={panel} className="studio-import" data-mode={props.expanded ? 'expanded' : 'sidebar'}>
    <header className="studio-import-header">
      <h2>Import Source</h2>
      <div className="studio-import-actions">
        <button ref={mode} type="button" className="icon-button" aria-label={props.expanded ? 'Collapse to import sidebar' : 'Expand import workspace'}
          title={props.expanded ? 'Collapse to import sidebar' : 'Expand import workspace'} onClick={() => changeMode(!props.expanded)}>
          {props.expanded ? <PanelLeft size={17} aria-hidden="true" /> : <SquareArrowUpRightExit size={17} aria-hidden="true" />}
        </button>
        <button type="button" className="icon-button" aria-label="Close Import Source" title="Close Import Source" onClick={props.onClose}><X size={17} aria-hidden="true" /></button>
      </div>
    </header>
    <div className="studio-import-columns">
      <div className="studio-import-inputs">
        <button type="button" className="studio-import-drop" data-dragging={dragging} disabled={props.busy || !!props.grant}
          onClick={() => props.onChoose('file')}
          onDragEnter={event => { if (setDropEffect(event)) { depth.current += 1; setDragging(!props.busy); } }}
          onDragOver={event => { setDropEffect(event); }}
          onDragLeave={event => { if (isStudioSourceDrag(event.dataTransfer)) { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); } }}
          onDrop={event => { if (setDropEffect(event)) { depth.current = 0; setDragging(false); if (!props.busy) props.onDrop(event.dataTransfer); } }}>
          <Plus size={32} aria-hidden="true" />
          <strong>{dragging ? 'Release to check source' : 'Drop one JSONL or NDJSON file'}</strong>
          <span>Authorize a local source or open a temporary preview when only file contents are available.</span>
        </button>
        <fieldset className="studio-import-group" disabled={props.busy || !!props.grant}>
          <legend>Read-only sources</legend>
          <div className="studio-import-actions">
            <button type="button" className="studio-drawer-button" onClick={() => props.onChoose('file')}>Add files</button>
            <button type="button" className="studio-drawer-button" onClick={() => props.onChoose('folder')}>Add folder</button>
          </div>
        </fieldset>
        <fieldset className="studio-import-group" disabled={!!props.grant}>
          <legend>Temporary preview</legend>
          <button type="button" className="studio-drawer-button" aria-expanded={editing || props.expanded} aria-controls={editorId} onClick={revealDraft}>Paste JSONL</button>
          <div id={editorId} hidden={!editing && !props.expanded}>
            <label htmlFor={`${editorId}-text`}>JSONL draft</label>
            <textarea ref={textarea} id={`${editorId}-text`} value={props.draft} spellCheck={false} aria-describedby={feedbackId} onChange={event => props.onDraft(event.target.value)} />
            <button type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={!props.draft || props.busy} onClick={props.onInspect}>{checkLabel}</button>
          </div>
        </fieldset>
      </div>
      <div className="studio-import-results">
        <div id={feedbackId} role="status" aria-live="polite">{props.status}</div>
        {props.sourcePending ? <button type="button" className="studio-drawer-button" onClick={props.onCancelSource}>Stop waiting</button> : null}
        {props.error ? <div className="studio-import-error" role="alert">{props.error}</div> : null}
        {props.grant ? <section className="studio-import-review" aria-labelledby={closeId}>
          <h3 id={closeId}>Authorize read-only source</h3>
          <p>{props.grant.displayName}</p>
          <p>{props.grant.settingsScope === 'workspace' ? 'Authorization is stored for this workspace.' : 'Authorization is stored in your user settings.'}</p>
          <label>Provider <select value={selectedProvider} disabled={props.busy || props.confirmProvider !== undefined || props.grant.providerId !== undefined}
            onChange={event => { if (props.grant) setProvider({ grantId: props.grant.grantId, id: event.target.value as StudioSessionProvider }); }}>
            {props.providers.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          <div className="studio-import-actions">
            <button ref={authorize} type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={props.busy} onClick={() => props.onGrant(selectedProvider)}>{props.confirmProvider && !props.busy ? 'Retry confirmation' : 'Authorize source'}</button>
            <button type="button" className="studio-drawer-button" disabled={props.busy} onClick={() => { props.onCancelGrant(); mode.current?.focus(); }}>Cancel</button>
          </div>
        </section> : null}
        {props.review ? <section className="studio-import-review" aria-label="JSONL check results">
          <h3>Ready to preview</h3>
          <p>{props.review.name ?? 'JSONL draft'}</p>
          <p>{props.review.result.records} records · {props.review.result.bytes.toLocaleString()} bytes</p>
          <pre>{props.review.result.samples.join('\n')}</pre>
          <button type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={props.busy || !!props.grant} onClick={() => { if (props.review) props.onOpen(props.review); }}>Open temporary preview</button>
        </section> : props.expanded && !props.grant ? <p className="studio-import-hint">Check a draft or drop a file to see its preview details here.</p> : null}
      </div>
    </div>
  </div>;
}
