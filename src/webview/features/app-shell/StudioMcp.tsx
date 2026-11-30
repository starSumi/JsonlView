import React from 'react';
import { MCP_OPS_STATUSES, MCP_OPS_TOOLS, type OpsEvent, type OpsSnapshot } from '@shared/contracts/mcp-ops';
import type { StudioMcpAccess, StudioMcpRequest } from '@shared/contracts/studio-mcp';

export interface StudioMcpUi {
  snapshot?: OpsSnapshot | undefined;
  access?: StudioMcpAccess | undefined;
  busy: boolean;
  status?: string | undefined;
  detail?: { localEventId: string; event: OpsEvent | null } | undefined;
  request(request: StudioMcpRequest): void;
}

export function StudioMcpAccessControls({ ui }: { ui: StudioMcpUi }): React.JSX.Element {
  return <section className="studio-mcp-access" id="studio-mcp-access" tabIndex={-1} aria-label="MCP session access">
    <h4>MCP session access</h4>
    <p className="studio-drawer-note">Registering a source for Sessions grants no MCP access. Choose a configured Codex source and access level in the Host confirmation.</p>
    <p className="studio-drawer-note">{ui.access === undefined ? 'Host access has not been checked.'
      : !ui.access.trusted ? 'Workspace trust is required.'
        : `${ui.access.grantedCount} Host session grants · ${ui.access.contentEnabledCount} allow content`}</p>
    <div className="studio-drawer-actions">
      <button type="button" className="studio-drawer-button" disabled={ui.busy || ui.access?.trusted === false}
        onClick={() => ui.request({ version: 1, action: 'grant' })}>Grant MCP access…</button>
      <button type="button" className="studio-drawer-button"
        onClick={() => ui.request({ version: 1, action: 'revoke' })}>Revoke MCP access</button>
    </div>
    <p className="studio-drawer-note">For changed or unavailable sources, revoke access, check the configured source, then grant explicitly again.</p>
    <details><summary>Explicit catalog inspection</summary>
      <p className="studio-drawer-note">Inspect granted metadata in a separate JSON document. A content grant also permits an optional bounded message read. This action starts the Host loopback reader.</p>
      <button type="button" className="studio-drawer-button" disabled={ui.busy || !ui.access?.grantedCount}
        onClick={() => ui.request({ version: 1, action: 'inspect' })}>Inspect granted catalog…</button>
    </details>
  </section>;
}

export function StudioMcpDiagnostics({ ui }: { ui: StudioMcpUi }): React.JSX.Element {
  const [tool, setTool] = React.useState('all');
  const [status, setStatus] = React.useState('all');
  const snapshot = ui.snapshot;
  const known = snapshot !== undefined && snapshot.lifecycleOwner === 'extension-host'
    && snapshot.availability !== 'unknown' && snapshot.availability !== 'unavailable';
  const events = snapshot?.recentEvents.filter(event => (tool === 'all' || event.toolName === tool)
    && (status === 'all' || event.status === status)) ?? [];
  return <section className="studio-drawer-section studio-mcp" aria-label="MCP Operations">
    <StudioMcpAccessControls ui={ui} />
    <h3 id="studio-mcp-observation" tabIndex={-1}>Runtime observation</h3>
    <p className="studio-drawer-note">Opening or refreshing this view only reads in-memory diagnostics.</p>
    <div className="studio-drawer-actions">
      <button type="button" className="studio-drawer-button" onClick={() => ui.request({ version: 1, action: 'refresh' })}>Refresh observation</button>
      <button type="button" className="studio-drawer-button" disabled={ui.busy} onClick={() => ui.request({ version: 1, action: 'copy' })}>Copy sanitized diagnostics</button>
    </div>
    <p role="status" aria-live="polite" className="studio-drawer-note">{ui.status ?? 'Waiting for Host observation.'}</p>
    <dl className="studio-mcp-facts">
      <dt>Availability</dt><dd>{snapshot?.availability ?? 'unknown'}</dd>
      <dt>Runtime</dt><dd>{snapshot?.runtimeState ?? 'unknown'}</dd>
      <dt>Owner</dt><dd>{snapshot?.lifecycleOwner ?? 'unknown'}</dd>
      <dt>Transport</dt><dd>{snapshot?.transport ?? 'unknown'}</dd>
      <dt>Observed</dt><dd>{snapshot?.observedAt ?? 'No owned observation'}</dd>
      <dt>Active / queued</dt><dd>{known ? `${snapshot.activity.active} / ${snapshot.activity.queued}` : 'unknown'}</dd>
      <dt>Complete / partial</dt><dd>{known ? `${snapshot.activity.completed} / ${snapshot.activity.partial}` : 'unknown'}</dd>
      <dt>Denied / failed</dt><dd>{known ? `${snapshot.activity.denied} / ${snapshot.activity.failed}` : 'unknown'}</dd>
      <dt>p95 duration</dt><dd>{known && snapshot.activity.p95DurationMs !== null ? `${snapshot.activity.p95DurationMs} ms` : 'unknown'}</dd>
    </dl>
    <p className="studio-drawer-note">External stdio clients own their processes. Their state is not-owned. Observations become stale after 15 seconds; refresh rereads memory and cannot heal an unavailable source.</p>
    <h3 id="studio-mcp-events" tabIndex={-1}>Recent operations</h3>
    <label className="studio-paste-label" htmlFor="studio-mcp-tool">Tool filter</label>
    <select id="studio-mcp-tool" value={tool} onChange={event => setTool(event.target.value)}><option value="all">All tools</option>
      {MCP_OPS_TOOLS.map(name => <option key={name} value={name}>{name}</option>)}</select>
    <label className="studio-paste-label" htmlFor="studio-mcp-status">Outcome filter</label>
    <select id="studio-mcp-status" value={status} onChange={event => setStatus(event.target.value)}><option value="all">All outcomes</option>
      {MCP_OPS_STATUSES.map(name => <option key={name} value={name}>{name}</option>)}</select>
    <p className="studio-drawer-note">Newest 100 events from a 500-event memory ring. No source paths, messages, arguments or results are retained.</p>
    <ul className="studio-resource-list" aria-label="MCP events">{events.map(event => <li key={event.localEventId}>
      <button type="button" className="studio-resource-open" aria-pressed={ui.detail?.localEventId === event.localEventId}
        onClick={() => ui.request({ version: 1, action: 'detail', revision: snapshot!.revision, localEventId: event.localEventId })}>{event.toolName}</button>
      <span className="studio-drawer-note">{event.status} · {event.durationMs} ms · {event.bytesReturned} bytes</span>
    </li>)}</ul>
    {!events.length ? <p className="studio-drawer-note">No observed events match these filters.</p> : null}
    {ui.detail ? <section className="studio-mcp-detail" aria-label="Selected MCP event"><h4>Event detail</h4>
      {ui.detail.event ? <dl className="studio-mcp-facts">
        <dt>Tool</dt><dd>{ui.detail.event.toolName}</dd><dt>Outcome</dt><dd>{ui.detail.event.status}</dd>
        <dt>Observed</dt><dd>{ui.detail.event.observedAt}</dd><dt>Duration</dt><dd>{ui.detail.event.durationMs} ms</dd>
        <dt>Returned</dt><dd>{ui.detail.event.bytesReturned} bytes</dd><dt>Error code</dt><dd>{ui.detail.event.errorCode ?? 'none'}</dd>
      </dl> : <p className="studio-drawer-note">This event is no longer available at the current revision. Select an event from the refreshed snapshot.</p>}
    </section> : null}
  </section>;
}
