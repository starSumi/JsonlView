import React from 'react';
import { StudioSessionsTree } from './StudioSessionsTree';
import { StudioActionMenu, StudioRowEnd } from './StudioActionMenu';
import { discoveryProviders, sessionProviders as providers } from './session-providers';
import type { SessionTreeBranchPages, SessionTreePageTarget } from './session-tree-pages';
import type {
  StudioCollectionEntryRow, StudioCollectionMutation, StudioCollectionRow,
  StudioCollectionIdentity, StudioPreviewRow, StudioSessionAction, StudioSessionProvider,
  StudioSessionRow, StudioSessionScope, StudioSessionSelection, StudioSessionSource, StudioSessionsRequest, StudioSessionTreePosition,
  StudioSourceGrantRow, StudioSourceAction,
} from '@shared/contracts/studio-sessions';

export interface StudioCollectionsState {
  readonly collections: readonly StudioCollectionRow[];
  readonly entries: readonly StudioCollectionEntryRow[];
  readonly selectedCollectionId?: string | undefined;
  readonly selectedCollection?: StudioCollectionRow | undefined;
  readonly catalogCursors?: readonly (string | undefined)[] | undefined;
  readonly catalogNextCursor?: string | undefined;
  readonly metadataRevision: string;
  readonly nextCursor?: string | undefined;
  readonly cursors: readonly (string | undefined)[];
  readonly busy: boolean;
  readonly status?: string | undefined;
}
export type StudioCollectionDestinationsState = Pick<StudioCollectionsState, 'collections' | 'metadataRevision' | 'cursors' | 'nextCursor' | 'busy' | 'status'>;
type WithoutStudioRequestIdentity<Request> = Request extends unknown ? Omit<Request, 'version' | 'revision' | 'scope'> : never;
export type StudioNavigatorAction = WithoutStudioRequestIdentity<StudioSessionsRequest>;

export type StudioCollectionReferenceChoice = {
  readonly purpose: 'add';
  readonly collectionId: string;
  readonly identity: StudioCollectionIdentity;
  readonly expectedGeneration?: string;
  readonly metadataRevision: string;
  readonly operationId: string;
} | {
  readonly purpose: 'rebind';
  readonly collectionId: string;
  readonly entryId: string;
  readonly identity: StudioCollectionIdentity;
  readonly expectedGeneration?: string;
  readonly expectedOriginalGeneration?: string;
  readonly metadataRevision: string;
  readonly operationId: string;
};
export interface StudioCollectionReferenceCandidate {
  readonly label: string;
  readonly identity: StudioCollectionIdentity;
  readonly generation: string;
}
export function createStudioCollectionReferenceCandidates(sources: readonly StudioSessionSource[], rows: readonly StudioSessionRow[]): readonly StudioCollectionReferenceCandidate[] {
  const values = new Map<string, StudioCollectionReferenceCandidate>();
  const authorizedSources = new Set(sources.map(source => source.sourceId));
  for (const source of sources) values.set(`${source.sourceId}\u0000source`, { label: `${source.label} · source`, identity: source.reference, generation: source.generation });
  for (const row of rows) {
    if (!authorizedSources.has(row.sourceId)) continue;
    values.set(`${row.sourceId}\u0000${row.nativeId}`, { label: `${row.label} · ${row.kind}`, identity: { providerId: row.providerId, sourceId: row.sourceId, nativeId: row.nativeId, referenceKind: 'session' }, generation: row.generation });
  }
  return [...values.values()];
}
export function createStudioCollectionReferenceChoice(intent: { readonly purpose: 'add' | 'rebind'; readonly collectionId: string; readonly entry?: StudioCollectionEntryRow }, candidate: StudioCollectionReferenceCandidate, metadataRevision: string, id: string): StudioCollectionReferenceChoice {
  const common = { collectionId: intent.collectionId, identity: candidate.identity, expectedGeneration: candidate.generation, metadataRevision, operationId: id };
  if (intent.purpose === 'add') return { purpose: 'add', ...common };
  if (intent.entry === undefined) throw new Error('Rebind requires a collection entry.');
  return { purpose: 'rebind', ...common, entryId: intent.entry.entryId,
    ...(intent.entry.available && intent.entry.generation !== undefined ? { expectedOriginalGeneration: intent.entry.generation } : {}) };
}
export function createStudioFileIntoAction(target: { readonly type: 'session-action' | 'source-action'; readonly selected: { readonly sourceId: string; readonly generation: string; readonly nativeId?: string } }, collectionId: string, metadataRevision: string, id: string): StudioNavigatorAction {
  if (target.type === 'source-action') return { type: 'source-action', selected: target.selected, action: 'file-into', collectionId, metadataRevision, operationId: id };
  if (target.selected.nativeId === undefined) throw new Error('Session File Into requires a native session identity.');
  return { type: 'session-action', selected: { sourceId: target.selected.sourceId, generation: target.selected.generation, nativeId: target.selected.nativeId }, action: 'file-into', collectionId, metadataRevision, operationId: id };
}

export interface StudioSessionsDrawerProps {
  readonly hideResourceNavigation?: boolean;
  readonly treeVisible?: boolean;
  readonly navigationRevision?: number | undefined;
  readonly currentSession?: StudioSessionSelection | undefined;
  readonly treeRestoration?: { readonly key: string; readonly tree: StudioSessionTreePosition } | undefined;
  readonly treeRestoring?: boolean;
  readonly onTreeInteraction?: (() => void) | undefined;
  readonly currentCollectionEntryId?: string | undefined;
  readonly currentPreviewId?: string | undefined;
  readonly catalogState?: 'loading' | 'known' | 'unavailable' | undefined;
  scope: StudioSessionScope;
  enabled: boolean;
  sources: readonly StudioSessionSource[];
  rows: readonly StudioSessionRow[];
  readonly branchPages?: SessionTreeBranchPages;
  readonly onBranch?: (target: SessionTreePageTarget, cursors?: readonly (string | undefined)[]) => void;
  readonly onBranchCollapse?: (target: SessionTreePageTarget) => void;
  busy: boolean;
  status?: string | undefined;
  hasNext: boolean;
  hasPrevious: boolean;
  onScope(scope: StudioSessionScope): void;
  readonly onSourceInfo?: ((source: Pick<StudioSessionSource, 'provider' | 'sourceId' | 'generation'>) => void) | undefined;
  readonly onRefreshList?: () => void;
  onAction(action: StudioNavigatorAction, treePosition?: StudioSessionTreePosition): void;
  onNext(): void;
  onPrevious(): void;
  onChildren(row: StudioSessionRow): void;
  onRoot(): void;
  nested: boolean;
  collections?: StudioCollectionsState;
  collectionDestinations?: StudioCollectionDestinationsState;
  previews?: readonly StudioPreviewRow[];
  previewsBusy?: boolean;
  previewsStatus?: string | undefined;
  sourceGrant?: StudioSourceGrantRow | undefined;
  sourceGrantOperationId?: string | undefined;
  onPreviewList?: (() => void) | undefined;
  onPreviewOpen?: ((previewId: string, target: 'temporary' | 'saved-copy') => void) | undefined;
  onPreviewSaveAs?: ((previewId: string) => void) | undefined;
  onPreviewAddAsSource?: ((previewId: string) => void) | undefined;
  onPreviewFileInto?: ((previewId: string, collectionId: string, metadataRevision: string) => void) | undefined;
  onCollectionList?: ((collectionId?: string, cursor?: string) => void) | undefined;
  onCollectionRetry?: (() => void) | undefined;
  onCollectionPrevious?: (() => void) | undefined;
  onCollectionDestinationsList?: ((cursor?: string) => void) | undefined;
  onCollectionDestinationsPrevious?: (() => void) | undefined;
  onCollectionPickReference?: ((choice: StudioCollectionReferenceChoice) => void) | undefined;
  onSourceGrantDismiss?: (() => void) | undefined;
  onCollectionMutation?(mutation: StudioCollectionMutation): void;
  onCollectionOpen?(entry: StudioCollectionEntryRow): void;
}
const operationId = (): string => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
const sourceSelection = (source: StudioSessionSource) => ({ sourceId: source.sourceId, generation: source.generation });
const sessionSelection = (row: StudioSessionRow) => ({ sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId });
export function StudioSessionOpenButton({ row, onAction, onOpen }: { readonly row: StudioSessionRow;
  readonly onAction: StudioSessionsDrawerProps['onAction']; readonly onOpen?: () => void }): React.JSX.Element {
  return <button type="button" className="studio-resource-open" title="Open session in JsonlView" onClick={onOpen ?? (() => onAction({ type: 'open', selected: sessionSelection(row) }))}>{row.label}</button>;
}
const sessionActionLabel = (action: StudioSessionAction): string => ({
  'open-with': 'Open with…', reveal: 'Reveal in file manager', terminal: 'Open in terminal', 'copy-path': 'Copy path',
  'copy-relative': 'Copy relative path', 'copy-id': 'Copy session ID', timeline: 'Open timeline', 'file-into': 'File into collection',
} as const)[action];
const sourceActionLabel = (action: StudioSourceAction): string => ({
  reveal: 'Reveal source', terminal: 'Open source in terminal', 'copy-path': 'Copy source path', 'copy-relative': 'Copy relative path', 'file-into': 'File into collection',
} as const)[action];
const collectionEntryTitle = (entry: StudioCollectionEntryRow): string => entry.available
  ? entry.displayAlias || entry.label || 'Untitled reference'
  : 'Source unavailable';
const collectionEntryAliasLabel = (entry: StudioCollectionEntryRow): string => entry.available
  ? `Alias for ${entry.label ?? 'reference'}`
  : 'Alias for unavailable reference';

export function StudioCollectionDestinationChooser({ state, onList, onPrevious, onChoose, onCancel }: {
  readonly state: StudioCollectionDestinationsState;
  readonly onList?: ((cursor?: string) => void) | undefined;
  readonly onPrevious?: (() => void) | undefined;
  readonly onChoose: (collectionId: string, metadataRevision: string) => void;
  readonly onCancel: () => void;
}): React.JSX.Element {
  return <section className="studio-choice-panel jv-scroll-popover" role="dialog" aria-modal="true" aria-label="File into collection">
    <h3>Choose destination collection</h3>
    {state.status ? <p className="studio-drawer-note" role="status">{state.status}<button type="button" className="studio-drawer-button" disabled={state.busy} onClick={() => onList?.(state.cursors.at(-1))}>Retry</button></p> : null}
    {state.collections.length ? <ul className="studio-resource-list jv-scroll-hover" aria-label="Choose collection">{state.collections.map(collection => <li key={collection.collectionId}><button type="button" className="studio-resource-open" disabled={state.busy} onClick={() => onChoose(collection.collectionId, state.metadataRevision)}>{collection.displayName}</button></li>)}</ul> : <p className="studio-drawer-note">{state.busy ? 'Loading collections…' : 'No collections on this page. Create a collection first.'}</p>}
    <div className="studio-drawer-actions"><button type="button" className="studio-drawer-button" disabled={state.busy || state.cursors.length < 2} onClick={onPrevious}>Previous collections</button><button type="button" className="studio-drawer-button" disabled={state.busy || !state.nextCursor} onClick={() => onList?.(state.nextCursor)}>Next collections</button><button type="button" className="studio-drawer-button" disabled={state.busy} onClick={onCancel}>Cancel</button></div>
  </section>;
}

function SessionActionMenu({ row, busy, onAction }: { readonly row: StudioSessionRow; readonly busy: boolean; readonly onAction: (action: StudioSessionAction) => void }): React.JSX.Element {
  return <StudioActionMenu row><summary className="studio-drawer-button" title="Session actions" aria-label={`Actions for ${row.label}`}>⋯</summary><div className="studio-action-menu-items" role="menu" aria-label={`Actions for ${row.label}`}>
    {(['open-with', 'reveal', 'terminal', 'copy-path', 'copy-relative', 'copy-id', 'timeline', 'file-into'] as const).map(action => <button key={action} type="button" role="menuitem" className="studio-drawer-button" disabled={busy} onClick={() => onAction(action)}>{sessionActionLabel(action)}</button>)}
  </div></StudioActionMenu>;
}
function SourceActionMenu({ source, busy, onSelect, onInfo, onAction, onRemove }: { readonly source: StudioSessionSource; readonly busy: boolean; readonly onSelect?: (() => void) | undefined; readonly onInfo?: (() => void) | undefined; readonly onAction: (action: StudioSourceAction) => void; readonly onRemove: () => void }): React.JSX.Element {
  return <StudioActionMenu row><summary className="studio-drawer-button" title="Source actions" aria-label={`Source actions for ${source.label}`}>⋯</summary><div className="studio-action-menu-items" role="menu" aria-label={`Actions for ${source.label}`}>
    {onInfo ? <button type="button" role="menuitem" className="studio-drawer-button" disabled={busy} onClick={onInfo}>Source Info</button> : null}
    {onSelect ? <button type="button" role="menuitem" className="studio-drawer-button" disabled={busy} onClick={onSelect}>Select source</button> : null}
    {(['reveal', 'terminal', 'copy-path', 'copy-relative', 'file-into'] as const).map(action => <button key={action} type="button" role="menuitem" className="studio-drawer-button" disabled={busy} onClick={() => onAction(action)}>{sourceActionLabel(action)}</button>)}
    <button type="button" role="menuitem" className="studio-drawer-button" disabled={busy} onClick={onRemove}>Remove source</button>
  </div></StudioActionMenu>;
}
function SourceRegistrationActions({ busy, onAction }: { readonly busy: boolean; readonly onAction: (action: StudioNavigatorAction) => void }): React.JSX.Element {
  const [pasteOpen, setPasteOpen] = React.useState(false);
  const [pasteText, setPasteText] = React.useState('');
  const [provider, setProvider] = React.useState<StudioSessionProvider>('codex');
  return <StudioActionMenu><summary className="studio-drawer-button">Add source</summary><div className="studio-action-menu-items">
    {([['file', 'Add file'], ['folder', 'Add folder']] as const).map(([action, label]) => <button key={action} type="button" className="studio-drawer-button" disabled={busy} onClick={() => onAction({ type: 'add-source', action, operationId: operationId() })}>{label}</button>)}
    <button type="button" className="studio-drawer-button" disabled={busy} onClick={() => setPasteOpen(open => !open)}>Paste JSONL source…</button>
    <fieldset className="studio-source-choice"><legend>Add agent source</legend><label htmlFor="studio-add-provider">Agent provider</label><select id="studio-add-provider" value={provider} disabled={busy} onChange={event => setProvider(event.target.value as StudioSessionProvider)}>{discoveryProviders.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select><button type="button" className="studio-drawer-button" disabled={busy} onClick={() => onAction({ type: 'add-source', action: 'agent', providerId: provider, operationId: operationId() })}>Add selected provider</button></fieldset>
    {pasteOpen ? <fieldset className="studio-source-choice"><legend>Paste JSONL source</legend><label htmlFor="studio-paste-session-jsonl">JSONL text</label><textarea id="studio-paste-session-jsonl" className="jv-scroll-pane" value={pasteText} maxLength={1_048_576} disabled={busy} onChange={event => setPasteText(event.target.value)} placeholder="Paste JSONL content" /><button type="button" className="studio-drawer-button" disabled={busy || !pasteText.trim()} onClick={() => { onAction({ type: 'add-source', action: 'paste', text: pasteText, operationId: operationId() }); setPasteText(''); setPasteOpen(false); }}>Import pasted JSONL</button><button type="button" className="studio-drawer-button" disabled={busy} onClick={() => { setPasteOpen(false); setPasteText(''); }}>Cancel paste</button></fieldset> : null}
  </div></StudioActionMenu>;
}
export function CollectionsSection(props: React.ComponentProps<typeof CollectionsEditor>): React.JSX.Element {
  const { state, sources = [], rows = [] } = props;
  // Drafts and confirmations belong to exactly one current authorized projection.
  // A changed projection remounts the editor before any old label can render.
  return <CollectionsEditor key={JSON.stringify([state.metadataRevision, state.selectedCollectionId, state.selectedCollection,
    state.collections, state.entries, sources, rows])} {...props} />;
}

function CollectionsEditor({ state, onList, onRetry, onPrevious, onPickReference, onMutation, onOpen, sources = [], rows = [], currentEntryId, showCatalogHeading = true }: {
  readonly state: StudioCollectionsState; readonly onList?: ((collectionId?: string, cursor?: string) => void) | undefined;
  readonly onRetry?: (() => void) | undefined; readonly onPrevious?: (() => void) | undefined;
  readonly onPickReference?: ((choice: StudioCollectionReferenceChoice) => void) | undefined;
  readonly onMutation?: ((mutation: StudioCollectionMutation) => void) | undefined;
  readonly onOpen?: ((entry: StudioCollectionEntryRow) => void) | undefined;
  readonly sources?: readonly StudioSessionSource[];
  readonly rows?: readonly StudioSessionRow[];
  readonly currentEntryId?: string | undefined;
  readonly showCatalogHeading?: boolean;
}): React.JSX.Element {
  const [newName, setNewName] = React.useState('');
  const [rename, setRename] = React.useState('');
  const [aliases, setAliases] = React.useState<Record<string, string>>({});
  const [referenceIntent, setReferenceIntent] = React.useState<{ readonly purpose: 'add' | 'rebind'; readonly collectionId: string; readonly entry?: StudioCollectionEntryRow }>();
  const [confirmReference, setConfirmReference] = React.useState<{ readonly intent: NonNullable<typeof referenceIntent>; readonly candidate: StudioCollectionReferenceCandidate }>();
  const [confirmMutation, setConfirmMutation] = React.useState<StudioCollectionMutation>();
  const selected = state.selectedCollection?.collectionId === state.selectedCollectionId ? state.selectedCollection
    : state.collections.find(item => item.collectionId === state.selectedCollectionId);
  const entries = state.entries.filter(item => item.collectionId === state.selectedCollectionId);
  const candidates = React.useMemo(() => createStudioCollectionReferenceCandidates(sources, rows), [rows, sources]);
  const chooseReference = (candidate: StudioCollectionReferenceCandidate): void => {
    if (!referenceIntent) return;
    if (referenceIntent.purpose === 'rebind') {
      setConfirmReference({ intent: referenceIntent, candidate });
      setReferenceIntent(undefined);
      return;
    }
    submitReference(referenceIntent, candidate);
  };
  const submitReference = (intent: NonNullable<typeof referenceIntent>, candidate: StudioCollectionReferenceCandidate): void => {
    onPickReference?.(createStudioCollectionReferenceChoice(intent, candidate, state.metadataRevision, operationId()));
    setReferenceIntent(undefined);
  };
  const confirm = (): void => {
    if (confirmMutation !== undefined) onMutation?.(confirmMutation);
    setConfirmMutation(undefined);
  };
  return <section className="studio-collections-section" aria-label="Collections">
    <div className="studio-section-heading">{selected || showCatalogHeading ? <h3>{selected?.displayName ?? 'Collections'}</h3> : null}<button type="button" className="studio-drawer-button" disabled={state.busy || !onMutation || !newName.trim()} onClick={() => { onMutation?.({ action: 'createCollection', displayName: newName.trim() }); setNewName(''); }}>Create</button></div>
    <div className="studio-inline-form"><label htmlFor="studio-new-collection">New collection</label><input id="studio-new-collection" value={newName} disabled={state.busy} maxLength={200} onChange={event => setNewName(event.target.value)} placeholder="Collection name" /></div>
    {state.status ? <p role="status" className="studio-drawer-note">{state.status} <button type="button" className="studio-drawer-button" disabled={state.busy} onClick={onRetry}>Retry</button></p> : null}
    {!selected ? <ul className="studio-resource-list" aria-label="Collections list">{state.collections.map(item => <li key={item.collectionId}><button type="button" className="studio-resource-open" disabled={state.busy} onClick={() => onList?.(item.collectionId)}>{item.displayName}</button><span className="studio-drawer-note">{item.entryCount} references</span></li>)}{state.collections.length === 0 ? <li className="studio-drawer-note">No collections yet.</li> : null}</ul> : <>
      <div className="studio-collection-toolbar"><button type="button" className="studio-drawer-button" onClick={() => onList?.()} disabled={state.busy}>Back to collections</button><input aria-label="Rename collection" value={rename} placeholder={selected.displayName} maxLength={200} disabled={state.busy} onChange={event => setRename(event.target.value)} /><button type="button" className="studio-drawer-button" disabled={state.busy || !onMutation || !rename.trim()} onClick={() => { onMutation?.({ action: 'renameCollection', collectionId: selected.collectionId, displayName: rename.trim() }); setRename(''); }}>Rename</button><button type="button" className="studio-drawer-button" disabled={state.busy || !onMutation} onClick={() => setConfirmMutation({ action: 'deleteCollection', collectionId: selected.collectionId })}>Delete</button><button type="button" className="studio-drawer-button" disabled={state.busy || !onPickReference} onClick={() => setReferenceIntent({ purpose: 'add', collectionId: selected.collectionId })}>Add reference…</button></div>
      <ul className="studio-resource-list studio-collection-rows" aria-label={`${selected.displayName} references`}>{entries.map(entry => <li key={entry.entryId} data-studio-resource-item={entry.entryId} aria-current={entry.entryId === currentEntryId ? 'true' : undefined} className={`studio-row${entry.available ? '' : ' is-unavailable'}`}>
        <div className="studio-collection-reference">
          <button type="button" className="studio-resource-open" title={collectionEntryTitle(entry)} disabled={!entry.available || !onOpen} onClick={() => onOpen?.(entry)}>{collectionEntryTitle(entry)}</button>
          <span className="studio-drawer-note">{entry.referenceKind} · {entry.available ? 'Available' : 'Unavailable'}{entry.localArchivedAtMs ? ' · Archived' : ''}</span>
        </div>
        <StudioRowEnd><StudioActionMenu row className="studio-collection-actions" onToggle={event => {
          if (event.currentTarget.open) event.currentTarget.querySelector('.studio-action-menu-items')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }}><summary className="studio-drawer-button" aria-label={`Actions for ${collectionEntryTitle(entry)}`} title="Reference actions">⋯</summary><div className="studio-action-menu-items">
          <div className="studio-inline-form"><input aria-label={collectionEntryAliasLabel(entry)} value={entry.available ? aliases[entry.entryId] ?? entry.displayAlias ?? '' : ''}
          maxLength={200} disabled={state.busy || !entry.available} placeholder="Alias" onChange={event => setAliases(current => ({ ...current, [entry.entryId]: event.target.value }))} />
          <button type="button" className="studio-drawer-button" disabled={state.busy || !entry.available || !onMutation} onClick={() => {
            if (!entry.available) return;
            onMutation?.({ action: 'setAlias', collectionId: entry.collectionId, entryId: entry.entryId, displayAlias: (aliases[entry.entryId] ?? entry.displayAlias ?? '').trim() || null,
              ...(entry.generation === undefined ? {} : { expectedGeneration: entry.generation }) });
          }}>Save alias</button></div>
          <button type="button" className="studio-drawer-button" disabled={state.busy || !onMutation} onClick={() => onMutation?.({ action: 'setLocalArchive', collectionId: entry.collectionId, entryId: entry.entryId, archived: !entry.localArchivedAtMs, ...(entry.available && entry.generation !== undefined ? { expectedGeneration: entry.generation } : {}) })}>{entry.localArchivedAtMs ? 'Restore' : 'Archive'}</button>
          <button type="button" className="studio-drawer-button" disabled={state.busy || !onPickReference} onClick={() => setReferenceIntent({ purpose: 'rebind', collectionId: entry.collectionId, entry })}>Rebind</button>
          <button type="button" className="studio-drawer-button" disabled={state.busy || !onMutation} onClick={() => setConfirmMutation({ action: 'removeEntry', collectionId: entry.collectionId, entryId: entry.entryId, ...(entry.available && entry.generation !== undefined ? { expectedGeneration: entry.generation } : {}) })}>Remove</button>
        </div></StudioActionMenu></StudioRowEnd></li>)}{entries.length === 0 ? <li className="studio-drawer-note">No references in this collection.</li> : null}</ul>
    </>}
    {referenceIntent ? <section className="studio-choice-panel jv-scroll-popover" role="dialog" aria-modal="true" aria-labelledby="studio-reference-choice-title"><h4 id="studio-reference-choice-title">{referenceIntent.purpose === 'add' ? 'Choose an authorized reference' : 'Choose a replacement reference'}</h4><p className="studio-drawer-note">Only sources and sessions already authorized and loaded in this SPA are listed.</p>{candidates.length ? <ul className="studio-resource-list jv-scroll-hover" aria-label="Authorized references">{candidates.map(candidate => <li key={`${candidate.identity.sourceId}:${candidate.identity.nativeId}`}><button type="button" className="studio-resource-open" disabled={state.busy} onClick={() => chooseReference(candidate)}>{candidate.label}</button></li>)}</ul> : <p className="studio-drawer-note">No authorized sources or loaded sessions are available. Connect or browse an authorized source first.</p>}<div className="studio-drawer-actions"><button type="button" className="studio-drawer-button" disabled={state.busy} onClick={() => setReferenceIntent(undefined)}>Cancel</button></div></section> : null}
    {confirmReference ? <section className="studio-choice-panel jv-scroll-popover" role="alertdialog" aria-modal="true" aria-labelledby="studio-rebind-confirm-title"><h4 id="studio-rebind-confirm-title">Confirm reference rebind</h4><p className="studio-drawer-note">Replace this saved reference with “{confirmReference.candidate.label}”?</p><div className="studio-drawer-actions"><button type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={state.busy} onClick={() => { submitReference(confirmReference.intent, confirmReference.candidate); setConfirmReference(undefined); }}>Confirm rebind</button><button type="button" className="studio-drawer-button" disabled={state.busy} onClick={() => setConfirmReference(undefined)}>Cancel</button></div></section> : null}
    {confirmMutation ? <section className="studio-choice-panel jv-scroll-popover" role="alertdialog" aria-modal="true" aria-labelledby="studio-collection-confirm-title"><h4 id="studio-collection-confirm-title">Confirm collection change</h4><p className="studio-drawer-note">{confirmMutation.action === 'deleteCollection' ? `Delete “${selected?.displayName ?? 'this collection'}” and its local references?` : 'Remove this reference from the collection?'}</p><div className="studio-drawer-actions"><button type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={state.busy} onClick={confirm}>Confirm</button><button type="button" className="studio-drawer-button" disabled={state.busy} onClick={() => setConfirmMutation(undefined)}>Cancel</button></div></section> : null}
    {state.cursors.length > 1 || state.nextCursor ? <div className="studio-drawer-actions">{state.cursors.length > 1 ? <button type="button" className="studio-drawer-button" disabled={state.busy} onClick={onPrevious}>Previous page</button> : null}{state.nextCursor ? <button type="button" className="studio-drawer-button" disabled={state.busy} onClick={() => onList?.(state.selectedCollectionId, state.nextCursor)}>Next page</button> : null}</div> : null}
  </section>;
}

export function StudioSessionsDrawer(props: StudioSessionsDrawerProps): React.JSX.Element {
  const hasSelectedSource = props.sources.some(source => source.sourceId === props.scope.sourceId);
  const [section, setSection] = React.useState<'sessions' | 'collections' | 'previews'>('sessions');
  const showResourceNavigation = props.hideResourceNavigation !== true;
  React.useEffect(() => { if (props.navigationRevision !== undefined) setSection('sessions'); }, [props.navigationRevision]);
  const [connectProvider, setConnectProvider] = React.useState<StudioSessionProvider>('codex');
  const [grantSelection, setGrantSelection] = React.useState<{ readonly grantId: string; readonly provider: StudioSessionProvider }>();
  const grantProvider = grantSelection?.grantId === props.sourceGrant?.grantId ? grantSelection?.provider ?? 'generic' : props.sourceGrant?.providerId ?? 'generic';
  const [fileInto, setFileInto] = React.useState<{ readonly type: 'session-action'; readonly selected: { readonly sourceId: string; readonly generation: string; readonly nativeId: string } } | { readonly type: 'source-action'; readonly selected: { readonly sourceId: string; readonly generation: string } }>();
  const [confirmSourceRemoval, setConfirmSourceRemoval] = React.useState<{ readonly sourceId: string; readonly generation: string; readonly label: string }>();
  const sourceAction = (item: StudioSessionSource, action: StudioSourceAction): void => {
    if (action === 'file-into') { setFileInto({ type: 'source-action', selected: sourceSelection(item) }); props.onCollectionDestinationsList?.(); return; }
    props.onAction({ type: 'source-action', selected: sourceSelection(item), action });
  };
  const sessionAction = (row: StudioSessionRow, action: StudioSessionAction): void => {
    if (action === 'file-into') { setFileInto({ type: 'session-action', selected: sessionSelection(row) }); props.onCollectionDestinationsList?.(); return; }
    props.onAction({ type: 'session-action', selected: sessionSelection(row), action });
  };
  const sendFileInto = (collectionId: string, metadataRevision: string): void => {
    if (!fileInto) return;
    props.onAction(createStudioFileIntoAction(fileInto, collectionId, metadataRevision, operationId()));
    setFileInto(undefined);
  };
  const previewSection = <RecentPreviewsSection previews={props.previews ?? []} busy={props.previewsBusy ?? false} status={props.previewsStatus}
    {...(props.collectionDestinations ? { destinations: props.collectionDestinations } : {})} onRefresh={props.onPreviewList} onOpen={props.onPreviewOpen} onSaveAs={props.onPreviewSaveAs}
    onAddAsSource={props.onPreviewAddAsSource} onFileInto={props.onPreviewFileInto} onLoadCollections={props.onCollectionDestinationsList} onPreviousCollections={props.onCollectionDestinationsPrevious} />;
  return <div className="studio-drawer-section"><SourceRegistrationActions busy={props.busy} onAction={props.onAction} />{showResourceNavigation ? <nav className="studio-drawer-tabs" aria-label="Sessions navigation"><button type="button" className="studio-drawer-tab" aria-current={section === 'sessions' ? 'page' : undefined} onClick={() => setSection('sessions')}>Agent sessions</button><button type="button" className="studio-drawer-tab" aria-current={section === 'collections' ? 'page' : undefined} onClick={() => { setSection('collections'); if (props.collections && props.collections.collections.length === 0) props.onCollectionList?.(); }}>Collections</button><button type="button" className="studio-drawer-tab" aria-current={section === 'previews' ? 'page' : undefined} onClick={() => { setSection('previews'); props.onPreviewList?.(); }}>Recent previews</button></nav> : null}
    {section === 'collections' && props.collections ? <CollectionsSection state={props.collections} sources={props.sources} rows={props.rows} onList={props.onCollectionList} onPrevious={props.onCollectionPrevious} onPickReference={props.onCollectionPickReference} onMutation={props.onCollectionMutation} onOpen={props.onCollectionOpen} /> : section === 'previews' ? previewSection : <>
      <div className="studio-drawer-actions">
        <StudioActionMenu><summary className="studio-drawer-button">Connect source…</summary><div className="studio-action-menu-items">
          <label htmlFor="studio-connect-provider">Connect provider</label><select id="studio-connect-provider" value={connectProvider} disabled={props.busy} onChange={event => setConnectProvider(event.target.value as StudioSessionProvider)}>{discoveryProviders.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
          <button type="button" className="studio-drawer-button" disabled={props.busy} onClick={() => props.onAction({ type: 'connect', providerId: connectProvider, operationId: operationId() })}>Connect and browse sessions</button>
        </div></StudioActionMenu>
        {!props.enabled && (props.catalogState ?? 'known') === 'known' ? <><span className="studio-drawer-note">Sessions are disabled.</span>{props.sources.length ? <button type="button" className="studio-drawer-button" disabled={props.busy} onClick={() => props.onAction({ type: 'enable' })}>Enable sessions</button> : null}</> : null}
        {props.onRefreshList && (!hasSelectedSource || !props.enabled)
          ? <button type="button" className="studio-drawer-button" disabled={props.busy} onClick={props.onRefreshList}>Refresh session list</button>
          : <button type="button" className="studio-drawer-button" disabled={!hasSelectedSource || !props.enabled || props.busy} onClick={() => props.onAction({ type: 'refresh' })}>Refresh source</button>}
      </div>
      <label className="studio-paste-label" htmlFor="studio-session-sort">Sort sessions</label><select id="studio-session-sort" value={props.scope.sort} onChange={event => props.onScope({ ...props.scope, sort: event.target.value as StudioSessionScope['sort'] })}><option value="activity">Recent activity</option><option value="created">Created time</option><option value="title">Title</option></select>
      {props.status ? <p role="status" className="studio-drawer-note">{props.status}</p> : null}
      {props.nested ? <button type="button" className="studio-drawer-button" onClick={props.onRoot}>Back to root sessions</button> : null}
      <StudioSessionsTree navigationRevision={props.navigationRevision} state={props} providers={providers} onConnect={providerId => props.onAction({ type: 'connect', providerId, operationId: operationId() })}
        renderSourceActions={item => <SourceActionMenu source={item} busy={props.busy}
          onSelect={item.sourceId === props.scope.sourceId ? undefined : () => props.onScope({ provider: item.provider, sourceId: item.sourceId, sort: props.scope.sort })}
          onInfo={props.onSourceInfo && (() => props.onSourceInfo?.({ provider: item.provider, ...sourceSelection(item) }))}
          onAction={action => sourceAction(item, action)}
          onRemove={() => setConfirmSourceRemoval({ sourceId: item.sourceId, generation: item.generation, label: item.label })} />}
        renderSession={(row, open, disclosure) => <div className="studio-tree-row studio-row">{disclosure}<StudioSessionOpenButton row={row} onAction={props.onAction} onOpen={open} />
          <StudioRowEnd metadata={<span className="studio-tree-session-kind" title={row.activityAt ? `${row.kind} · ${row.activityAt}` : row.kind}>{row.kind}</span>}>
            <SessionActionMenu row={row} busy={props.busy} onAction={action => sessionAction(row, action)} /></StudioRowEnd></div>} />
    </>}
    {props.sourceGrant ? <section className="studio-choice-panel jv-scroll-popover" role="alertdialog" aria-modal="true" aria-labelledby="studio-source-grant-title">
      <h3 id="studio-source-grant-title">Confirm source authorization</h3>
      <p className="studio-drawer-note">Authorize “{props.sourceGrant.displayName}” as a {props.sourceGrant.sourceKind} source?</p>
      {props.sourceGrant.settingsScope ? <p className="studio-drawer-note">{props.sourceGrant.settingsScope === 'workspace'
        ? 'Save source access in Current workspace settings. This may update a file tracked by version control.'
        : 'Save source access in User settings.'}</p> : null}
      <label htmlFor="studio-grant-provider">Source provider</label>
      <select id="studio-grant-provider" value={props.sourceGrant.providerId ?? grantProvider} disabled={props.busy || props.sourceGrant.providerId !== undefined} onChange={event => setGrantSelection({ grantId: props.sourceGrant!.grantId, provider: event.target.value as StudioSessionProvider })}>{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</select>
      <div className="studio-drawer-actions">
        <button type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={props.busy || !props.sourceGrantOperationId} onClick={() => props.onAction({ type: 'source-grant-confirm', grantId: props.sourceGrant!.grantId, providerId: props.sourceGrant!.providerId ?? grantProvider, operationId: props.sourceGrantOperationId! })}>Authorize source</button>
        <button type="button" className="studio-drawer-button" disabled={props.busy || !props.onSourceGrantDismiss} onClick={props.onSourceGrantDismiss}>Cancel</button>
      </div>
    </section> : null}
    {fileInto ? <StudioCollectionDestinationChooser state={props.collectionDestinations ?? { collections: [], metadataRevision: '', cursors: [undefined], busy: false }} onList={props.onCollectionDestinationsList} onPrevious={props.onCollectionDestinationsPrevious} onChoose={sendFileInto} onCancel={() => setFileInto(undefined)} /> : null}
    {confirmSourceRemoval ? <section className="studio-choice-panel jv-scroll-popover" role="alertdialog" aria-modal="true" aria-labelledby="studio-source-remove-title"><h3 id="studio-source-remove-title">Remove authorized source?</h3><p className="studio-drawer-note">Remove “{confirmSourceRemoval.label}” from this host’s authorized source list?</p><div className="studio-drawer-actions"><button type="button" className="studio-drawer-button studio-drawer-button-primary" disabled={props.busy} onClick={() => { props.onAction({ type: 'source-remove', selected: { sourceId: confirmSourceRemoval.sourceId, generation: confirmSourceRemoval.generation } }); setConfirmSourceRemoval(undefined); }}>Remove source</button><button type="button" className="studio-drawer-button" disabled={props.busy} onClick={() => setConfirmSourceRemoval(undefined)}>Cancel</button></div></section> : null}
  </div>;
}

export function RecentPreviewsSection({ previews, busy, status, destinations, currentPreviewId, onRefresh, onOpen, onSaveAs, onAddAsSource, onFileInto, onLoadCollections, onPreviousCollections }: {
  readonly previews: readonly StudioPreviewRow[]; readonly busy: boolean;
  readonly status?: string | undefined; readonly onRefresh?: (() => void) | undefined; readonly onOpen?: ((previewId: string, target: 'temporary' | 'saved-copy') => void) | undefined;
  readonly onSaveAs?: ((previewId: string) => void) | undefined;
  readonly onAddAsSource?: ((previewId: string) => void) | undefined;
  readonly onFileInto?: ((previewId: string, collectionId: string, metadataRevision: string) => void) | undefined;
  readonly destinations?: StudioCollectionDestinationsState;
  readonly onLoadCollections?: ((cursor?: string) => void) | undefined;
  readonly onPreviousCollections?: (() => void) | undefined;
  readonly currentPreviewId?: string | undefined;
}): React.JSX.Element {
  const [filePreviewId, setFilePreviewId] = React.useState<string>();
  const openPreview = (preview: StudioPreviewRow): void => onOpen?.(preview.previewId, preview.savedCopy ? 'saved-copy' : 'temporary');
  return <section className="studio-preview-section" aria-label="Recent previews" aria-busy={busy}>
    <div className="studio-section-heading"><h3>Recent previews</h3><button type="button" className="studio-drawer-button" disabled={busy || !onRefresh} onClick={onRefresh}>Refresh</button></div>
    {status ? <p className="studio-drawer-note" role="status">{status}</p> : null}
    {previews.length === 0 ? <p className="studio-drawer-note">No recent previews.</p> : <ul className="studio-resource-list">{previews.map(preview => <li key={preview.previewId} data-studio-resource-item={preview.previewId} aria-current={preview.previewId === currentPreviewId ? 'true' : undefined}><button type="button" className="studio-resource-open" disabled={busy || !onOpen} onClick={() => openPreview(preview)}>{preview.savedCopy ? 'Saved preview' : 'Temporary preview'} · {new Date(preview.createdAt).toLocaleString()}</button><span className="studio-drawer-note">{preview.recordCount} records · {preview.sizeBytes} bytes · {preview.status}</span><div className="studio-drawer-actions"><button type="button" className="studio-drawer-button" disabled={busy || !onOpen} onClick={() => openPreview(preview)}>Open in JsonlView</button><button type="button" className="studio-drawer-button" disabled={busy || !onSaveAs || preview.savedCopy || preview.status === 'saving'} onClick={() => onSaveAs?.(preview.previewId)}>Save As…</button>{preview.savedCopy ? <><button type="button" className="studio-drawer-button" disabled={busy || !onAddAsSource} onClick={() => onAddAsSource?.(preview.previewId)}>Add as source</button><button type="button" className="studio-drawer-button" disabled={busy || !onFileInto} onClick={() => { setFilePreviewId(preview.previewId); onLoadCollections?.(); }}>File into collection…</button></> : null}</div>{filePreviewId === preview.previewId ? <StudioCollectionDestinationChooser state={destinations ?? { collections: [], metadataRevision: '', cursors: [undefined], busy: false }} onList={onLoadCollections} onPrevious={onPreviousCollections} onChoose={(collectionId, metadataRevision) => { onFileInto?.(preview.previewId, collectionId, metadataRevision); setFilePreviewId(undefined); }} onCancel={() => setFilePreviewId(undefined)} /> : null}</li>)}</ul>}
  </section>;
}
