import type { createMcpOpsGuards } from '@shared/contracts/mcp-ops';
import type { createOpsClientModel } from './model';

/** Runs entirely inside the Webview. Runtime inputs are rendered only as text. */
export function mountMcpOpsClient(
  generation: string,
  makeGuards: typeof createMcpOpsGuards,
  makeModel: typeof createOpsClientModel,
) {
  const api = (globalThis as unknown as { acquireVsCodeApi(): { postMessage(value: unknown): void } }).acquireVsCodeApi();
  const model = makeModel(generation, makeGuards().isOpsHostMessage);
  const element = (id: string) => document.getElementById(id)!;
  const search = element('event-search') as HTMLInputElement;
  const filter = element('status-filter') as HTMLSelectElement;
  let selectedId: string | null = null;
  let section = 'overview';
  let snapshotPending = false;

  function send(type: Parameters<typeof model.request>[0], localEventId?: string) {
    const request = model.request(type, localEventId);
    if (request !== null) api.postMessage(request);
  }
  function getSnapshot() {
    if (snapshotPending) return;
    snapshotPending = true;
    send('MCP_OPS_GET_SNAPSHOT');
  }
  function navigate(target: string) {
    section = target;
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-section]')) {
      if (button.dataset.section === target) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    for (const view of document.querySelectorAll<HTMLElement>('[data-view]')) view.hidden = view.dataset.view !== target;
    element(`heading-${target}`).focus();
  }
  function pair(target: HTMLElement, label: string, value: string) {
    const row = document.createElement('div'); row.className = 'pair';
    const key = document.createElement('span'); key.textContent = label;
    const content = document.createElement('strong'); content.textContent = value;
    row.append(key, content); target.append(row);
  }
  function render() {
    const state = model.state();
    const snapshot = state.snapshot;
    if (snapshot === null) return;
    const known = snapshot.availability === 'known';
    const status = state.needsSnapshot ? 'STALE · awaiting full snapshot'
      : snapshot.availability === 'known' ? snapshot.runtimeState.toUpperCase() : snapshot.availability.toUpperCase();
    element('runtime-state').textContent = status;
    element('owner').textContent = snapshot.lifecycleOwner;
    element('transport').textContent = snapshot.transport;
    element('observed-at').textContent = snapshot.observedAt ?? 'unknown';
    element('notice').textContent = snapshot.availability === 'not-owned'
      ? 'The MCP client owns standalone stdio processes. This Host has no lifecycle handle. Inspect the real launching client for process state.'
      : state.needsSnapshot || snapshot.availability === 'stale'
        ? 'The last Host observation is stale. Refresh requests a full local snapshot; it does not probe an external process.'
        : snapshot.availability === 'unknown'
          ? 'The Host has no current verified lifecycle observation.' : 'Current Extension Host observations. Counters reset when this Host stops.';
    element('metric-completed').textContent = known ? String(snapshot.activity.completed) : '—';
    element('metric-active').textContent = known ? String(snapshot.activity.active) : '—';
    element('metric-denied').textContent = known ? String(snapshot.activity.denied) : '—';
    element('metric-p95').textContent = known && snapshot.activity.p95DurationMs !== null ? `${snapshot.activity.p95DurationMs} ms` : 'n/a';
    const contracts = element('contracts'); contracts.replaceChildren();
    if (snapshot.toolNames.length === 0) contracts.textContent = 'No Host-verified tool metadata.';
    for (const tool of snapshot.toolNames) {
      const card = document.createElement('article'); card.className = 'card';
      pair(card, 'Read-only tool', tool); contracts.append(card);
    }
    element('protocols').textContent = snapshot.protocolVersions.length ? snapshot.protocolVersions.join(' · ') : 'unknown';
    const grants = element('grants'); grants.replaceChildren();
    pair(grants, 'Authorized sources', known ? String(snapshot.sourceGrants.count) : 'unknown');
    pair(grants, 'Content enabled', known ? String(snapshot.sourceGrants.contentEnabledCount) : 'unknown');
    pair(grants, 'Path disclosure', snapshot.sourceGrants.pathDisclosure);
    const limits = element('limits'); limits.replaceChildren();
    for (const [key, value] of Object.entries(snapshot.limits)) pair(limits, key, known ? String(value) : 'unknown');
    pair(limits, 'queued', known ? String(snapshot.activity.queued) : 'unknown');
    const query = search.value.trim().toLowerCase().slice(0, 128);
    const events = snapshot.recentEvents.filter(event => (filter.value === 'all' || filter.value === event.status)
      && (!query || `${event.toolName} ${event.localEventId} ${event.status}`.toLowerCase().includes(query)));
    const focusedId = (document.activeElement as HTMLElement | null)?.dataset.event;
    const body = element('events'); body.replaceChildren();
    for (const event of events) {
      const row = document.createElement('tr');
      const first = document.createElement('td');
      const button = document.createElement('button'); button.className = 'event-button'; button.dataset.event = event.localEventId;
      button.textContent = `${event.toolName} · ${event.localEventId}`;
      button.setAttribute('aria-pressed', String(selectedId === event.localEventId));
      button.addEventListener('click', () => { selectedId = event.localEventId; send('MCP_OPS_GET_EVENT_DETAIL', event.localEventId); });
      first.append(button); row.append(first);
      for (const text of [event.status, `${event.durationMs} ms`, `${event.bytesReturned} B`, event.observedAt]) {
        const cell = document.createElement('td'); cell.textContent = text; row.append(cell);
      }
      body.append(row);
      if (focusedId === event.localEventId) button.focus();
    }
    element('event-count').textContent = `${events.length} of ${snapshot.recentEvents.length} retained page events · maximum 100 shown / 500 in memory`;
    element('empty-events').hidden = events.length > 0;
    const detail = element('event-detail'); detail.replaceChildren();
    if (state.detail === null) detail.textContent = selectedId === null ? 'Select an event in Activity to inspect its sanitized metadata.' : 'Event unavailable or evicted from the in-memory ring. Select a current event.';
    else for (const [key, value] of Object.entries(state.detail)) pair(detail, key, value === null ? 'none' : String(value));
    if (state.copyStatus !== null) element('status').textContent = state.copyStatus === 'copied' ? 'Sanitized diagnostics copied.' : 'Clipboard unavailable. No diagnostic data was saved.';
  }

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-section]')) button.addEventListener('click', () => navigate(button.dataset.section!));
  search.addEventListener('input', () => { if (section !== 'activity') navigate('activity'); render(); search.focus(); });
  filter.addEventListener('change', () => { if (section !== 'activity') navigate('activity'); render(); filter.focus(); });
  element('refresh').addEventListener('click', () => { snapshotPending = false; send('MCP_OPS_REFRESH'); });
  element('copy').addEventListener('click', () => send('MCP_OPS_COPY_DIAGNOSTICS'));
  window.addEventListener('message', event => {
    const accepted = model.receive(event.data);
    // Only a validated, correlated settlement may release a pending snapshot.
    if (accepted && event.data.type === 'MCP_OPS_SNAPSHOT') snapshotPending = false;
    if (accepted) render();
    if (model.state().needsSnapshot) {
      // A push can supersede an outstanding snapshot. Issue a new owner to retire its late reply.
      if (accepted && event.data.type === 'MCP_OPS_EVENT') snapshotPending = false;
      getSnapshot();
    }
  });
  window.addEventListener('pagehide', () => model.dispose(), { once: true });
  getSnapshot();
}
