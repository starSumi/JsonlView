import React from 'react';
import { Activity, CircleAlert, Database, FileText, Settings2 } from 'lucide-react';
import { isOperationsConfigurationSnapshot, type OperationsConfigurationEntry, type OperationsConfigurationKey,
  type OperationsConfigurationScope, type OperationsConfigurationSlotFor } from './operations-config-dto';
import { OPERATIONS_SECTIONS, type OperationsConfigurationReadState, type OperationsConsoleActions, type OperationsConsoleProps, type OperationsReaderProjection } from './operations-console-model';

const definitions: Readonly<Record<OperationsConfigurationKey, { label: string; description: string; sensitive: boolean }>> = {
  'jsonlView.pageSize': { label: 'Rows per page', description: 'Requested viewport page size.', sensitive: false },
  'jsonlView.hydration.maxBytes': { label: 'Automatic record hydration', description: 'Maximum bytes hydrated for one record.', sensitive: false },
  'jsonlView.hydration.fullMaxBytes': { label: 'Explicit full record limit', description: 'Maximum bytes for an explicit full-record request.', sensitive: false },
  'jsonlView.hydration.pageMaxBytes': { label: 'Page hydration budget', description: 'Soft aggregate byte budget for one visible page.', sensitive: false },
  'jsonlView.profile.autoDetect': { label: 'Profile suggestions', description: 'Whether bounded samples may suggest a semantic profile.', sensitive: false },
  'jsonlView.native.newlineScanner': { label: 'Native newline scanner', description: 'Optional scanner selection; native failures retain the portable fallback.', sensitive: false },
  'jsonlView.telemetry.otlp.enabled': { label: 'OTLP metrics enabled', description: 'An enablement flag does not prove exporter or collector health.', sensitive: false },
  'jsonlView.telemetry.otlp.endpoint': { label: 'OTLP endpoint', description: 'Only whether a value is configured is shown.', sensitive: true },
  'jsonlView.acp.command': { label: 'ACP command', description: 'Executable values and arguments are never shown.', sensitive: true },
  'jsonlView.acp.profiles': { label: 'ACP profiles', description: 'Profile contents, commands, arguments and environment values are never shown.', sensitive: true },
  'jsonlView.sessionNavigator.sources': { label: 'Session Navigator sources', description: 'Source identifiers and paths are never shown.', sensitive: true },
};

const scopes: readonly { id: OperationsConfigurationScope; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'global', label: 'User / Remote (not distinguished)' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'folder', label: 'Folder' },
];

/** Controlled, read-only center body; all effects are explicit caller-owned actions. */
export function OperationsConsole({ section, reader, configuration, onRefreshConfiguration, onCancelConfiguration,
  actions, idPrefix = 'operations' }: OperationsConsoleProps): React.JSX.Element {
  const inspection: OperationsConfigurationReadState = reader ? configuration : { status: 'unavailable', reason: 'unsupported-host' };
  const panel = (id: OperationsConsoleProps['section']) => ({
    id: `${idPrefix}-panel-${id}`,
    role: 'tabpanel',
    'aria-labelledby': `${idPrefix}-tab-${id}`,
    hidden: section !== id,
    inert: section !== id,
    tabIndex: 0,
    className: 'operations-console__panel',
  });
  return <section className="studio-drawer-section operations-console" aria-label="Operations and configuration">
    <p className="studio-drawer-note">Read-only view. Host diagnostics and source ownership stay with their existing owners.</p>
    <h2 className="operations-console__heading">{OPERATIONS_SECTIONS.find(item => item.id === section)?.label}</h2>
    {!reader ? <StatusMessage>No current reader is available. Open a session to inspect its reader state and configuration.</StatusMessage> : null}
    <section {...panel('overview')}>
      {reader ? <Overview reader={reader} /> : <Capability title="Reader snapshot"><p>Reader phase, counts and activity are unavailable.</p></Capability>}
      <ActionButtons actions={reader ? actions : undefined} diagnostics />
    </section>
    <section {...panel('metrics')}>
      <Capability title="Query metrics / OpenTelemetry">
        <p>The Host records settled GET_ROWS duration. Live measurements are not exposed to this Webview.</p>
        <p>Read the OTLP enablement and endpoint configured status in Configuration. Enablement does not prove export delivery or collector health.</p>
        <dl className="operations-console__facts"><Fact label="Collector health">Unavailable</Fact>
          <Fact label="ClickHouse connection">No product adapter</Fact></dl>
      </Capability>
      <ConfigurationFacts title="Inspected OTLP settings" state={inspection}
        keys={['jsonlView.telemetry.otlp.enabled', 'jsonlView.telemetry.otlp.endpoint']} />
    </section>
    <section {...panel('logs')}>
      <Capability title="Host logs">
        <p>Use the JsonlView channel in VS Code Output for Host diagnostics. Log contents are not copied into this panel.</p>
        <dl className="operations-console__facts"><Fact label="Current reader error">{!reader ? 'Unavailable'
          : reader.hasError ? 'Present; open Diagnostics in the left rail' : 'None reported'}</Fact></dl>
      </Capability>
      <ActionButtons actions={reader ? actions : undefined} output />
    </section>
    <section {...panel('performance')}>
      <Capability title="Instrumentation and performance">
        <dl className="operations-console__facts"><Fact label="Pending reader work">{!reader ? 'Unavailable' : reader.pending ? 'Present' : 'None reported'}</Fact>
          <Fact label="Index">{reader?.indexComplete === undefined ? 'Unavailable' : reader.indexComplete ? 'Complete' : 'In progress'}</Fact>
          <Fact label="Profiler / trace capture">Unavailable in this editor</Fact></dl>
        <p>Page and hydration budgets can be inspected in Configuration. This panel starts no measurement, trace capture or polling.</p>
      </Capability>
      <ConfigurationFacts title="Inspected reader budgets" state={inspection}
        keys={['jsonlView.pageSize', 'jsonlView.hydration.maxBytes', 'jsonlView.hydration.fullMaxBytes', 'jsonlView.hydration.pageMaxBytes']} />
    </section>
    <section {...panel('inspect')}>
      <Capability title="Inspection and replay">
        <p>Use the reader for physical records and its detail panel for exact selected-record inspection.</p>
        {!actions?.onInspectRecord ? <p>Select a record in Document to inspect its physical value.</p> : null}
        <p>Transcript replay is unavailable. This panel cannot resume a session, run a command or reconstruct a transcript.</p>
        <p>Raw export recovery inspects the existing operation and asks for any retry explicitly.</p>
      </Capability>
      <ActionButtons actions={reader ? actions : undefined} inspect recovery diagnostics />
    </section>
    <section {...panel('configuration')}>
      <ConfigurationPanel state={inspection}
        onRefresh={reader ? onRefreshConfiguration : undefined} onCancel={reader ? onCancelConfiguration : undefined} />
    </section>
  </section>;
}

function ActionButtons({ actions, output, inspect, recovery, diagnostics }: {
  actions?: OperationsConsoleActions | undefined;
  output?: boolean;
  inspect?: boolean;
  recovery?: boolean;
  diagnostics?: boolean;
}): React.JSX.Element | null {
  const buttons = [
    { enabled: output, label: 'Open JsonlView Output', action: actions?.onShowOutput },
    { enabled: inspect, label: 'Inspect selected record', action: actions?.onInspectRecord },
    { enabled: recovery, label: 'Inspect raw export recovery…', action: actions?.onRecoverRawExport },
    { enabled: diagnostics, label: 'Open reader diagnostics', action: actions?.onOpenDiagnostics },
  ].filter(item => item.enabled && item.action !== undefined);
  if (buttons.length === 0) return null;
  return <div className="operations-console__actions">{buttons.map(item => <button key={item.label} type="button"
    className="studio-drawer-button" onClick={item.action}>{item.label}</button>)}</div>;
}

function Capability({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return <section className="operations-console__card"><h3>{title}</h3>{children}</section>;
}

function ConfigurationFacts({ title, state, keys }: {
  title: string;
  state: OperationsConfigurationReadState;
  keys: readonly OperationsConfigurationKey[];
}): React.JSX.Element {
  const snapshot = state.status === 'ready' && isOperationsConfigurationSnapshot(state.snapshot) ? state.snapshot : undefined;
  return <Capability title={title}>
    {snapshot ? <div className="operations-console__settings">{keys.map(key => {
      const entry = snapshot.entries.find(item => item.key === key);
      return entry ? <ConfigurationEntry key={key} entry={entry} /> : null;
    })}</div> : <StatusMessage>{state.status === 'unavailable' ? 'Configuration inspection is unavailable for this reader.'
      : state.status === 'loading' ? 'Configuration inspection is in progress.'
        : state.status === 'cancelled' ? 'Configuration inspection was cancelled.'
          : state.status === 'error' || state.status === 'ready' ? 'No validated configuration values are available.'
            : 'Read safe values in Configuration to inspect these settings.'}</StatusMessage>}
    <p className="operations-console__note">Inspected scope values only; User and Remote are combined. Values do not establish effective reader behavior or exporter health.</p>
  </Capability>;
}

function Overview({ reader }: { reader: OperationsReaderProjection }): React.JSX.Element {
  return <>
    <section className="operations-console__card" aria-labelledby="operations-reader-heading">
      <h3 id="operations-reader-heading"><Activity size={15} aria-hidden="true" /> Reader snapshot</h3>
      <p className="operations-console__lead">Only the current editor's bounded reader state is shown.</p>
      <dl className="operations-console__facts">
        <Fact label="Reader phase">{phaseLabel(reader.phase)}</Fact>
        <Fact label="Indexed records">{reader.indexedRecords === undefined ? 'Unavailable' : formatCount(reader.indexedRecords)}</Fact>
        <Fact label="Indexed bytes">{reader.indexedBytes === undefined ? 'Unavailable' : formatCount(reader.indexedBytes)}</Fact>
        <Fact label="Index">{reader.indexComplete === undefined ? 'Unavailable' : reader.indexComplete ? 'Complete' : 'In progress'}</Fact>
        <Fact label="Pending work">{reader.pending ? 'Present' : 'None reported'}</Fact>
        <Fact label="Reader error">{reader.hasError ? 'Present; details stay in Diagnostics' : 'None reported'}</Fact>
        {reader.invalidationReason ? <Fact label="Snapshot change">{reader.invalidationReason}</Fact> : null}
      </dl>
    </section>

    <section className="operations-console__card" aria-labelledby="operations-observability-heading">
      <h3 id="operations-observability-heading"><CircleAlert size={15} aria-hidden="true" /> Observability boundaries</h3>
      <ul className="operations-console__list">
        <li><strong>Query metrics:</strong> Host-local timings are not projected into this Webview.</li>
        <li><strong>Collector health:</strong> unavailable; enablement does not establish delivery or receiver health.</li>
        <li><strong>ClickHouse:</strong> no product connection adapter is available.</li>
        <li><strong>Logs:</strong> raw Output contents are not read or copied into this view.</li>
        <li><strong>Transcript replay:</strong> unavailable; no session is replayed or resumed here.</li>
      </ul>
    </section>
    <p className="operations-console__notice"><FileText size={14} aria-hidden="true" />
      Reader recovery and diagnostics remain available through their current product owners.
    </p>
  </>;
}

function ConfigurationPanel({ state, onRefresh, onCancel }: {
  state: OperationsConfigurationReadState;
  onRefresh?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}): React.JSX.Element {
  const snapshot = state.status === 'ready' && isOperationsConfigurationSnapshot(state.snapshot)
    ? state.snapshot : undefined;
  const invalidReady = state.status === 'ready' && snapshot === undefined;
  const empty = state.status === 'empty' || (snapshot !== undefined && snapshot.entries.length === 0);

  return <>
    <section className="operations-console__card" aria-labelledby="operations-config-heading">
      <h3 id="operations-config-heading"><Settings2 size={15} aria-hidden="true" /> VS Code Configuration</h3>
      <p className="operations-console__lead">This panel is read-only. Change values in VS Code Settings; this view never writes settings or state.</p>
      <p className="operations-console__note">The global slot may combine User and Remote values. Sensitive configuration contents remain hidden.</p>
      {state.status === 'initial' ? <StatusMessage>Configuration inspection has not been requested.</StatusMessage> : null}
      {state.status === 'loading' ? <div className="operations-console__status" role="status" aria-live="polite">
        <span>Reading allowlisted configuration values…</span>
        {onCancel ? <button type="button" className="studio-drawer-button" onClick={onCancel}>Cancel</button> : null}
      </div> : null}
      {state.status === 'cancelled' ? <StatusMessage>Configuration inspection was cancelled. No setting was changed.</StatusMessage> : null}
      {state.status === 'unavailable' ? <StatusMessage>Live configuration inspection is unavailable in this view. No configuration values are inferred.</StatusMessage> : null}
      {state.status === 'error' ? <StatusMessage>{state.code === 'invalid-response'
        ? 'The configuration projection was invalid. No values were displayed.'
        : 'Configuration could not be inspected. Raw Host errors are not displayed here.'}</StatusMessage> : null}
      {invalidReady ? <StatusMessage>The configuration projection was invalid. No values were displayed.</StatusMessage> : null}
      {empty ? <StatusMessage>No allowlisted configuration values were returned.</StatusMessage> : null}
      {snapshot ? <>
        <section className="operations-console__settings" aria-label="Allowlisted configuration values">
          {snapshot.entries.map(entry => <ConfigurationEntry key={entry.key} entry={entry} />)}
        </section>
      </> : null}
      {onRefresh && state.status !== 'unavailable' ? <button type="button" className="studio-drawer-button"
        disabled={state.status === 'loading'} onClick={onRefresh}>
        {state.status === 'initial' ? 'Read safe values' : 'Refresh safe values'}
      </button> : null}
    </section>

    <details className="operations-console__card operations-console__ownership">
      <summary><Database size={15} aria-hidden="true" /> State and storage ownership</summary>
      <ul className="operations-console__list">
        <li><strong>Webview reader:</strong> current bounded phase, counts and pending/error presence; no query or record text.</li>
        <li><strong>Webview UI handoff:</strong> display hints only; restored state is not a permission grant.</li>
        <li><strong>Extension GlobalState:</strong> Host-owned metadata; values are not projected here.</li>
        <li><strong>Extension WorkspaceState:</strong> not used by the current editor.</li>
        <li><strong>Collections and materials:</strong> independent storage owners; their contents are not inspected here.</li>
      </ul>
    </details>
  </>;
}

function ConfigurationEntry({ entry }: { entry: OperationsConfigurationEntry }): React.JSX.Element {
  const definition = definitions[entry.key];
  return <section className="operations-console__setting" aria-label={definition.label}>
    <h4>{definition.label}</h4>
    <p>{definition.description}</p>
    <dl className="operations-console__scopes">
      {scopes.map(scope => <Fact key={scope.id} label={scope.label}>{formatSlot(entry.key, entry.scopes[scope.id])}</Fact>)}
    </dl>
    {definition.sensitive ? <p className="operations-console__note">Configured status only; value hidden.</p> : null}
  </section>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return <div className="operations-console__fact"><dt>{label}</dt><dd>{children}</dd></div>;
}

function StatusMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="operations-console__status" role="status" aria-live="polite">{children}</p>;
}

function formatSlot<Key extends OperationsConfigurationKey>(key: Key, slot: OperationsConfigurationSlotFor<Key>): string {
  if (slot.state === 'unset') return 'Not configured';
  if (slot.state === 'invalid') return 'Invalid or unsupported value';
  if (slot.state === 'configured-hidden') return 'Configured; value hidden';
  if (!('value' in slot)) return 'Unavailable';
  const value: unknown = slot.value;
  if (key === 'jsonlView.telemetry.otlp.enabled' || key === 'jsonlView.profile.autoDetect') {
    return value === true ? 'Enabled' : 'Disabled';
  }
  return typeof value === 'number' ? formatCount(String(value)) : String(value);
}

function phaseLabel(phase: OperationsReaderProjection['phase']): string {
  switch (phase) {
    case 'booting': return 'Starting';
    case 'loading': return 'Loading';
    case 'ready': return 'Ready';
    case 'invalidated': return 'Snapshot changed';
    case 'degraded': return 'Degraded';
    case 'error': return 'Error';
  }
}

function formatCount(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}
