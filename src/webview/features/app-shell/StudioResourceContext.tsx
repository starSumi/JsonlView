import React from 'react';
import type { StudioSessionsDrawerProps } from './StudioSessionsDrawer';
import type { StudioMcpUi } from './StudioMcp';

export function StudioCollectionsContext({ sessions }: { readonly sessions: StudioSessionsDrawerProps }): React.JSX.Element {
  const [filter, setFilter] = React.useState('');
  const state = sessions.collections;
  const selected = state?.selectedCollection;
  const rows = state?.collections.filter(row => row.displayName.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) ?? [];
  return <section className="studio-drawer-section studio-workspace-context">
    <label className="studio-paste-label" htmlFor="studio-collection-filter">Find a collection on this page</label>
    <input id="studio-collection-filter" value={filter} onChange={event => setFilter(event.target.value)} type="search" />
    <button type="button" className="studio-context-link" disabled={state?.busy} onClick={() => sessions.onCollectionList?.()}>All collections</button>
    <nav aria-label="Collection selection"><ul className="studio-context-list">
      {selected && !state?.collections.some(row => row.collectionId === selected.collectionId)
        ? <li><button type="button" aria-current="page" className="studio-context-item" disabled={state?.busy}
          onClick={() => sessions.onCollectionList?.(selected.collectionId)}>{selected.displayName}<small>{selected.entryCount} references · selected</small></button></li> : null}
      {rows.map(row => <li key={row.collectionId}><button type="button" className="studio-context-item" disabled={state?.busy}
        aria-current={state?.selectedCollectionId === row.collectionId ? 'page' : undefined}
        onClick={() => sessions.onCollectionList?.(row.collectionId)}>{row.displayName}<small>{row.entryCount} references</small></button></li>)}
    </ul></nav>
    {!rows.length && !selected ? <p className="studio-drawer-note">{state?.busy ? 'Loading this page…' : 'No collections on this page.'}</p> : null}
    <p className="studio-drawer-note studio-context-footer">Collections keep references to authorized sources. Opening a reference checks its current availability.</p>
  </section>;
}

export function StudioPreviewsContext({ sessions }: { readonly sessions: StudioSessionsDrawerProps }): React.JSX.Element {
  return <section className="studio-drawer-section studio-workspace-context">
    <p className="studio-drawer-note">{sessions.previews?.length ?? 0} recent previews on this page</p>
    <nav aria-label="Preview selection"><ul className="studio-context-list">{sessions.previews?.map(preview => <li key={preview.previewId}>
      <button type="button" className="studio-context-item" aria-current={sessions.currentPreviewId === preview.previewId ? 'true' : undefined}
        onClick={() => {
          const row = [...document.querySelectorAll<HTMLElement>('#studio-workspace-panel-previews [data-studio-resource-item]')]
            .find(item => item.dataset.studioResourceItem === preview.previewId);
          row?.scrollIntoView({ block: 'nearest' });
          row?.querySelector<HTMLButtonElement>('.studio-resource-open')?.focus({ preventScroll: true });
        }}>{preview.recordCount.toLocaleString()} records<small>{preview.savedCopy ? 'Saved copy' : 'Temporary preview'} · {preview.sizeBytes.toLocaleString()} bytes</small></button>
    </li>)}</ul></nav>
    <p className="studio-drawer-note studio-context-footer">Save As creates a separate copy. Saved copies can be registered as sources or filed into collections.</p>
  </section>;
}

export function StudioMcpContext({ ui }: { readonly ui: StudioMcpUi }): React.JSX.Element {
  return <section className="studio-drawer-section studio-workspace-context">
    <p className="studio-context-subheading">EXTENSION HOST</p>
    <p className="studio-drawer-note">{ui.snapshot?.runtimeState ?? 'Runtime not observed'} · {ui.snapshot?.availability ?? 'Availability unknown'}</p>
    <nav className="studio-context-list" aria-label="MCP sections">
      <a className="studio-context-item" href="#studio-mcp-access">Session access<small>{ui.access === undefined ? 'Not checked' : `${ui.access.grantedCount} Host grants`}</small></a>
      <a className="studio-context-item" href="#studio-mcp-observation">Runtime observation<small>In-memory diagnostics</small></a>
      <a className="studio-context-item" href="#studio-mcp-events">Recent operations<small>{ui.snapshot?.recentEvents.length ?? 0} observed events</small></a>
    </nav>
    <p className="studio-drawer-note studio-context-footer">Host confirmations control access. Observation reads the existing diagnostics snapshot.</p>
  </section>;
}
