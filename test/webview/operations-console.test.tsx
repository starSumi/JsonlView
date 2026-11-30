import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OperationsNavigation } from '../../src/webview/features/operations-console/OperationsNavigation';
import { OperationsConsole } from '../../src/webview/features/operations-console/OperationsConsole';
import {
  isOperationsConfigurationSnapshot,
  OPERATIONS_CONFIGURATION_KEYS,
  OPERATIONS_CONFIGURATION_SCHEMA,
  OPERATIONS_CONFIGURATION_VERSION,
  type OperationsConfigurationSnapshot,
} from '../../src/webview/features/operations-console/operations-config-dto';
import {
  nextOperationsTab,
  projectOperationsReader,
  type OperationsReaderProjection,
} from '../../src/webview/features/operations-console/operations-console-model';

const reader: OperationsReaderProjection = {
  phase: 'ready',
  indexedRecords: '9007199254740993',
  indexedBytes: '1234567',
  indexComplete: true,
  pending: true,
  hasError: true,
  invalidationReason: 'append',
};

function configSnapshot(): OperationsConfigurationSnapshot {
  const entries = OPERATIONS_CONFIGURATION_KEYS.map(key => {
    const global = key === 'jsonlView.pageSize'
      ? { state: 'value', value: 200 }
      : key === 'jsonlView.telemetry.otlp.endpoint'
        ? { state: 'configured-hidden' }
        : { state: 'unset' };
    return {
      key,
      scopes: {
        default: { state: 'unset' },
        global,
        workspace: { state: 'unset' },
        folder: { state: 'unset' },
      },
    };
  });
  return {
    schema: OPERATIONS_CONFIGURATION_SCHEMA,
    version: OPERATIONS_CONFIGURATION_VERSION,
    entries,
  } as unknown as OperationsConfigurationSnapshot;
}

describe('Operations configuration projection', () => {
  it('accepts only the versioned allowlist and configured-hidden sensitive slots', () => {
    expect(isOperationsConfigurationSnapshot(configSnapshot())).toBe(true);

    const exposedEndpoint = configSnapshot() as unknown as Record<string, unknown>;
    const entries = exposedEndpoint.entries as Array<Record<string, unknown>>;
    const endpoint = entries.find(entry => entry.key === 'jsonlView.telemetry.otlp.endpoint');
    const scopes = endpoint?.scopes as Record<string, Record<string, unknown>>;
    scopes.global = { state: 'value', value: 'https://secret.invalid' };
    expect(isOperationsConfigurationSnapshot(exposedEndpoint)).toBe(false);
  });

  it('rejects out-of-range safe values, extra fields, holes and accessors', () => {
    const outOfRange = configSnapshot() as unknown as { entries: Array<Record<string, unknown>> };
    const pageSize = outOfRange.entries[0]?.scopes as Record<string, Record<string, unknown>>;
    pageSize.global = { state: 'value', value: 10_000 };
    expect(isOperationsConfigurationSnapshot({ ...configSnapshot(), entries: outOfRange.entries })).toBe(false);

    expect(isOperationsConfigurationSnapshot({ ...configSnapshot(), sourcePath: 'C:\\private\\file.jsonl' })).toBe(false);
    const hole = configSnapshot();
    const sparse = [...hole.entries];
    delete sparse[0];
    expect(isOperationsConfigurationSnapshot({ ...hole, entries: sparse })).toBe(false);

    const accessor = Object.defineProperty({}, 'schema', { enumerable: true, get: () => OPERATIONS_CONFIGURATION_SCHEMA });
    Object.assign(accessor, { version: OPERATIONS_CONFIGURATION_VERSION, entries: [] });
    expect(isOperationsConfigurationSnapshot(accessor)).toBe(false);

    const partial = configSnapshot();
    expect(isOperationsConfigurationSnapshot({ ...partial, entries: partial.entries.slice(1) })).toBe(false);

    const nestedAccessor = configSnapshot() as unknown as { entries: Array<Record<string, unknown>> };
    const safeEntry = nestedAccessor.entries.find(entry => entry.key === 'jsonlView.pageSize');
    const safeScopes = safeEntry?.scopes as Record<string, Record<string, unknown>>;
    let getterCalls = 0;
    const hostileSlot = Object.defineProperty({}, 'state', {
      enumerable: true,
      get: () => { getterCalls += 1; return 'unset'; },
    });
    safeScopes.default = hostileSlot;
    expect(isOperationsConfigurationSnapshot(nestedAccessor)).toBe(false);
    expect(getterCalls).toBe(0);
  });

  it('projects only reader phase, bounded counts, pending presence, error presence and invalidation reason', () => {
    const projected = projectOperationsReader({
      phase: 'degraded',
      summary: { indexedRecords: '9007199254740993', indexedBytes: '1234567', sourcePath: 'C:\\private\\raw.jsonl' } as never,
      pending: { rows: { id: 'request-secret' } } as never,
      error: { code: 'failure', message: 'secret transcript body', recoverable: true },
      invalidationReason: 'replace',
    });

    expect(projected).toEqual({
      phase: 'degraded',
      indexedRecords: '9007199254740993',
      indexedBytes: '1234567',
      pending: true,
      hasError: true,
      invalidationReason: 'replace',
    });
    expect(JSON.stringify(projected)).not.toContain('secret');
  });

  it('renders unavailable and cancelled states without inferring live settings', () => {
    const unavailable = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'unavailable', reason: 'host-inspection-not-connected' }} />);
    expect(unavailable).toContain('Live configuration inspection is unavailable');
    expect(unavailable).toContain('No configuration values are inferred');
    expect(unavailable).not.toContain('Read safe values');

    const cancelled = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'cancelled' }} />);
    expect(cancelled).toContain('Configuration inspection was cancelled');

    const initial = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'initial' }} onRefreshConfiguration={vi.fn()} />);
    expect(initial).toContain('inspection has not been requested');
    expect(initial).toContain('Read safe values');

    const empty = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'empty' }} />);
    expect(empty).toContain('No allowlisted configuration values were returned');
  });

  it('renders only formatted safe values and fixed configured-hidden markers', () => {
    const snapshot = configSnapshot();
    const markup = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'ready', snapshot }} />);
    expect(markup).toContain('9,007,199,254,740,993');
    expect(markup).toContain('Configured; value hidden');
    expect(markup).not.toContain('https://');
    const navigation = renderToStaticMarkup(<OperationsNavigation section="configuration" onSectionChange={vi.fn()} />);
    expect(navigation).toContain('role="tablist"');
    expect(navigation).toContain('aria-selected="true"');
  });

  it('shows a safe invalid-response state and a cancellable loading affordance', () => {
    const invalid = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'error', code: 'invalid-response' }} />);
    expect(invalid).toContain('projection was invalid');

    const cancel = vi.fn();
    const loading = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader} configuration={{ status: 'loading' }} onCancelConfiguration={cancel} />);
    expect(loading).toContain('Reading allowlisted configuration values');
    expect(loading).toContain('>Cancel</button>');
    expect(cancel).not.toHaveBeenCalled();
  });


  it('uses the same six controlled section IDs for left navigation and center panels without effects', () => {
    const select = vi.fn();
    const navigation = renderToStaticMarkup(<OperationsNavigation section="configuration" onSectionChange={select} idPrefix="reader-b-operations" />);
    const content = renderToStaticMarkup(<OperationsConsole section="configuration" reader={reader}
      configuration={{ status: 'initial' }} idPrefix="reader-b-operations" />);
    expect(navigation.match(/role="tab"/gu)).toHaveLength(6);
    expect(navigation).toContain('aria-orientation="vertical"');
    expect(navigation).toContain('aria-controls="reader-b-operations-panel-configuration"');
    expect(content).toContain('id="reader-b-operations-panel-configuration"');
    expect(content).toContain('aria-labelledby="reader-b-operations-tab-configuration"');
    expect(select).not.toHaveBeenCalled();
  });

  it('shows no-reader unavailable state and suppresses stale configuration and reader actions', () => {
    expect(projectOperationsReader(undefined)).toBeUndefined();
    const refresh = vi.fn();
    const markup = renderToStaticMarkup(<OperationsConsole section="configuration"
      configuration={{ status: 'ready', snapshot: configSnapshot() }} onRefreshConfiguration={refresh}
      actions={{ onInspectRecord: vi.fn(), onRecoverRawExport: vi.fn(), onOpenDiagnostics: vi.fn(), onShowOutput: vi.fn() }} />);
    expect(markup).toContain('No current reader is available');
    expect(markup).toContain('Live configuration inspection is unavailable');
    expect(markup).not.toContain('Configured; value hidden');
    expect(markup).not.toContain('>200<');
    expect(markup).not.toContain('Read safe values');
    expect(markup).not.toContain('Inspect selected record</button>');
    expect(markup).not.toContain('Inspect raw export recovery');
    expect(markup).not.toContain('Open JsonlView Output</button>');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps meaningful metrics and performance cards scoped to their selected center section', () => {
    for (const [section, heading] of [['metrics', 'Inspected OTLP settings'], ['performance', 'Inspected reader budgets']] as const) {
      const tree = OperationsConsole({ section, reader, configuration: { status: 'ready', snapshot: configSnapshot() } });
      const children = tree.props as { children?: ReactNode };
      const panels = (Array.isArray(children.children) ? children.children : [children.children])
        .filter((node): node is ReactElement<{ role?: string; hidden?: boolean; id?: string }> => isValidElement(node))
        .filter(node => node.props.role === 'tabpanel');
      expect(panels).toHaveLength(6);
      const active = panels.filter(node => !node.props.hidden);
      expect(active).toHaveLength(1);
      expect(active[0]?.props.id).toBe(`operations-panel-${section}`);
      const markup = renderToStaticMarkup(active[0]);
      expect(markup).toContain(heading);
      expect(markup).toContain(section === 'metrics' ? 'Collector health' : 'Pending reader work');
      expect(markup).not.toContain('>Play</button>');
      if (section === 'performance') expect(markup).toContain('>200</dd>');
    }
  });

  it('shows real callback actions only when provided and invokes only the selected action', () => {
    const inspect = vi.fn();
    const recover = vi.fn();
    const output = vi.fn();
    const diagnose = vi.fn();
    const tree = OperationsConsole({ section: 'inspect', reader, configuration: { status: 'initial' },
      actions: { onInspectRecord: inspect, onRecoverRawExport: recover, onShowOutput: output, onOpenDiagnostics: diagnose } });
    expect(inspect).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
    const button = findButton(tree, 'Inspect selected record');
    expect(button).toBeDefined();
    button?.props.onClick?.();
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(recover).not.toHaveBeenCalled();
    expect(output).not.toHaveBeenCalled();
    expect(diagnose).not.toHaveBeenCalled();
    findButton(tree, 'Inspect raw export recovery…')?.props.onClick?.();
    expect(recover).toHaveBeenCalledTimes(1);
    findButton(tree, 'Open JsonlView Output')?.props.onClick?.();
    expect(output).toHaveBeenCalledTimes(1);
    const absent = renderToStaticMarkup(<OperationsConsole section="inspect" reader={reader} configuration={{ status: 'initial' }} />);
    expect(absent).not.toContain('Inspect selected record</button>');
    expect(absent).not.toContain('Open JsonlView Output</button>');
    expect(absent).toContain('Transcript replay is unavailable');
    expect(absent).not.toContain('>Play</button>');
    expect(absent).not.toContain('>Connect ClickHouse</button>');
  });

  it('keeps Logs Output bound to an available reader', () => {
    const output = vi.fn();
    const unavailable = OperationsConsole({ section: 'logs', configuration: { status: 'initial' }, actions: { onShowOutput: output } });
    expect(findButton(unavailable, 'Open JsonlView Output')).toBeUndefined();
    expect(renderToStaticMarkup(unavailable)).toContain('No current reader is available');
    const current = OperationsConsole({ section: 'logs', reader, configuration: { status: 'initial' }, actions: { onShowOutput: output } });
    const button = findButton(current, 'Open JsonlView Output');
    expect(button).toBeDefined();
    expect(output).not.toHaveBeenCalled();
    button?.props.onClick?.();
    expect(output).toHaveBeenCalledOnce();
  });

  it('keeps manual tab keyboard order bounded and predictable', () => {
    expect(nextOperationsTab('overview', 'ArrowRight')).toBe('metrics');
    expect(nextOperationsTab('overview', 'ArrowLeft')).toBe('configuration');
    expect(nextOperationsTab('logs', 'ArrowRight')).toBe('performance');
    expect(nextOperationsTab('configuration', 'ArrowRight')).toBe('overview');
    expect(nextOperationsTab('configuration', 'Home')).toBe('overview');
    expect(nextOperationsTab('overview', 'End')).toBe('configuration');
    expect(nextOperationsTab('overview', 'ArrowUp')).toBe('configuration');
    expect(nextOperationsTab('configuration', 'ArrowDown')).toBe('overview');
    expect(nextOperationsTab('overview', 'Escape')).toBeUndefined();
  });
});

function findButton(node: ReactNode, label: string): ReactElement<{ onClick?: () => void }> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  if (typeof node.type === 'function') {
    return findButton((node.type as (props: unknown) => ReactNode)(node.props), label);
  }
  const props = node.props as { children?: ReactNode };
  if (node.type === 'button' && props.children === label) return node as ReactElement<{ onClick?: () => void }>;
  return findButton(props.children, label);
}
