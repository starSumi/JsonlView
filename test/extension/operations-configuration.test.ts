import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  readOperationsConfiguration,
  type OperationsConfigurationInspection,
  type OperationsConfigurationInspector,
} from '../../src/extension/operations-configuration';
import {
  isOperationsConfigurationSnapshot,
  OPERATIONS_CONFIGURATION_KEYS,
  type OperationsConfigurationKey,
  type OperationsConfigurationSnapshot,
} from '../../src/shared/contracts/operations';
import { RECORD_PAGE_LIMITS } from '../../src/shared/record-page-limits';

function entry(snapshot: OperationsConfigurationSnapshot, key: OperationsConfigurationKey) {
  const result = snapshot.entries.find((candidate) => candidate.key === key);
  if (result === undefined) throw new Error('Missing test entry.');
  return result;
}

describe('bounded operations configuration inspection', () => {
  it('keeps the manifest page-size maximum aligned with the record-page contract', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { maximum?: number }> } };
    };

    expect(manifest.contributes.configuration.properties['jsonlView.pageSize']?.maximum)
      .toBe(RECORD_PAGE_LIMITS.maxRowsPerPage);
  });

  it('inspects the fixed key set and only emits guard-valid scope projections', () => {
    const inspect = vi.fn<OperationsConfigurationInspector>(() => undefined);
    const snapshot = readOperationsConfiguration(inspect);

    expect(isOperationsConfigurationSnapshot(snapshot)).toBe(true);
    expect(snapshot.entries.map((candidate) => candidate.key)).toEqual(OPERATIONS_CONFIGURATION_KEYS);
    expect(inspect.mock.calls.map(([key]) => key)).toEqual([
      ...OPERATIONS_CONFIGURATION_KEYS.slice(0, 7),
      'jsonlview.telemetry.otlp.enabled',
      'jsonlView.telemetry.otlp.endpoint',
      'jsonlview.telemetry.otlp.endpoint',
      ...OPERATIONS_CONFIGURATION_KEYS.slice(8),
    ]);
    expect(snapshot.entries.every((candidate) => Object.values(candidate.scopes).every((slot) => slot.state === 'unset'))).toBe(true);
  });

  it('preserves all ordinary scopes and false rather than treating it as absent', () => {
    const snapshot = readOperationsConfiguration((key) => key === 'jsonlView.profile.autoDetect'
      ? { defaultValue: true, globalValue: false, workspaceValue: true, workspaceFolderValue: false }
      : undefined);

    expect(entry(snapshot, 'jsonlView.profile.autoDetect').scopes).toEqual({
      default: { state: 'value', value: true },
      global: { state: 'value', value: false },
      workspace: { state: 'value', value: true },
      folder: { state: 'value', value: false },
    });
  });

  it('uses legacy OTLP global values only when canonical global values are undefined', () => {
    const values: Record<string, OperationsConfigurationInspection> = {
      'jsonlView.telemetry.otlp.enabled': { defaultValue: true, globalValue: false, workspaceValue: true, workspaceFolderValue: true },
      'jsonlview.telemetry.otlp.enabled': { globalValue: true },
      'jsonlView.telemetry.otlp.endpoint': { defaultValue: '', workspaceValue: 'private-workspace', workspaceFolderValue: 'private-folder' },
      'jsonlview.telemetry.otlp.endpoint': { globalValue: 'private-legacy-endpoint' },
    };
    const inspect = vi.fn((key: string) => values[key]);
    const snapshot = readOperationsConfiguration(inspect);

    expect(entry(snapshot, 'jsonlView.telemetry.otlp.enabled').scopes).toEqual({
      default: { state: 'value', value: true },
      global: { state: 'value', value: false },
      workspace: { state: 'unset' },
      folder: { state: 'unset' },
    });
    expect(entry(snapshot, 'jsonlView.telemetry.otlp.endpoint').scopes).toEqual({
      default: { state: 'unset' }, global: { state: 'configured-hidden' }, workspace: { state: 'unset' }, folder: { state: 'unset' },
    });
    expect(inspect).not.toHaveBeenCalledWith('jsonlview.telemetry.otlp.enabled');
    expect(inspect).toHaveBeenCalledWith('jsonlview.telemetry.otlp.endpoint');
    expect(JSON.stringify(snapshot)).not.toContain('private-');
  });

  it.each([false, 0, null, '', 'bad'])('does not fall back from defined canonical OTLP enabled value %j', (value) => {
    const inspect = vi.fn((key: string) => key === 'jsonlView.telemetry.otlp.enabled' ? { globalValue: value } : { globalValue: true });
    const slot = entry(readOperationsConfiguration(inspect), 'jsonlView.telemetry.otlp.enabled').scopes.global;

    expect(slot).toEqual(value === false ? { state: 'value', value: false } : { state: 'invalid' });
    expect(inspect).not.toHaveBeenCalledWith('jsonlview.telemetry.otlp.enabled');
  });

  it.each([
    ['jsonlView.pageSize', 20, RECORD_PAGE_LIMITS.maxRowsPerPage],
    ['jsonlView.hydration.maxBytes', 65_536, 4_194_304],
    ['jsonlView.hydration.fullMaxBytes', 1_048_576, 268_435_456],
    ['jsonlView.hydration.pageMaxBytes', 1_048_576, 268_435_456],
  ] as const)('bounds %s values including zero and non-finite numbers', (key, minimum, maximum) => {
    for (const value of [minimum, maximum]) {
      const snapshot = readOperationsConfiguration((candidate) => candidate === key ? { globalValue: value } : undefined);
      expect(entry(snapshot, key).scopes.global).toEqual({ state: 'value', value });
    }
    for (const value of [0, minimum - 1, maximum + 1, minimum + 0.5, Number.NaN, Number.POSITIVE_INFINITY, `${minimum}`, null]) {
      const snapshot = readOperationsConfiguration((candidate) => candidate === key ? { globalValue: value } : undefined);
      expect(entry(snapshot, key).scopes.global).toEqual({ state: 'invalid' });
    }
  });

  it('restricts the scanner mode to its finite enum', () => {
    const snapshot = readOperationsConfiguration((key) => key === 'jsonlView.native.newlineScanner'
      ? { defaultValue: 'off', globalValue: 'auto', workspaceValue: 'on', workspaceFolderValue: 'private-mode' }
      : undefined);

    expect(entry(snapshot, 'jsonlView.native.newlineScanner').scopes).toEqual({
      default: { state: 'value', value: 'off' }, global: { state: 'value', value: 'auto' },
      workspace: { state: 'value', value: 'on' }, folder: { state: 'invalid' },
    });
    expect(JSON.stringify(snapshot)).not.toContain('private-mode');
  });

  it('projects sensitive shapes without traversing or serializing their values', () => {
    const secretRecord = Object.defineProperty({}, 'command', { get: () => { throw new Error('private-record'); } });
    const snapshot = readOperationsConfiguration((key) => {
      if (key === 'jsonlView.telemetry.otlp.endpoint' || key === 'jsonlView.acp.command') {
        return { defaultValue: '', globalValue: 'private-sensitive', workspaceValue: 0, workspaceFolderValue: undefined };
      }
      if (key === 'jsonlView.acp.profiles' || key === 'jsonlView.sessionNavigator.sources') {
        return { defaultValue: [], globalValue: [secretRecord], workspaceValue: 'private-invalid', workspaceFolderValue: null };
      }
      return undefined;
    });

    for (const key of ['jsonlView.acp.command', 'jsonlView.acp.profiles', 'jsonlView.sessionNavigator.sources'] as const) {
      expect(entry(snapshot, key).scopes.default).toEqual({ state: 'unset' });
      expect(entry(snapshot, key).scopes.global).toEqual({ state: 'configured-hidden' });
      expect(entry(snapshot, key).scopes.workspace).toEqual({ state: 'invalid' });
    }
    expect(entry(snapshot, 'jsonlView.telemetry.otlp.endpoint').scopes.global).toEqual({ state: 'configured-hidden' });
    expect(JSON.stringify(snapshot)).not.toContain('private-');
    expect(JSON.stringify(snapshot)).not.toContain('command":');
  });

  it('ignores OTLP workspace and folder values even when no global value is configured', () => {
    const snapshot = readOperationsConfiguration((key) => key.startsWith('jsonlView.telemetry.otlp.')
      ? { workspaceValue: true, workspaceFolderValue: 'private-destination' }
      : undefined);

    for (const key of ['jsonlView.telemetry.otlp.enabled', 'jsonlView.telemetry.otlp.endpoint'] as const) {
      expect(entry(snapshot, key).scopes).toEqual({
        default: { state: 'unset' }, global: { state: 'unset' }, workspace: { state: 'unset' }, folder: { state: 'unset' },
      });
    }
  });

  it('checks cancellation before the first inspection', () => {
    const controller = new AbortController();
    controller.abort('private-abort-reason');
    const inspect = vi.fn(() => undefined);

    expect(() => readOperationsConfiguration(inspect, controller.signal)).toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(inspect).not.toHaveBeenCalled();
  });

  it('stops inspection immediately when cancellation occurs during a read', () => {
    const controller = new AbortController();
    const inspect = vi.fn(() => { controller.abort('private-abort-reason'); return undefined; });

    expect(() => readOperationsConfiguration(inspect, controller.signal)).toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('replaces inspector errors with a safe error and stops further reads', () => {
    const inspect = vi.fn(() => { throw new Error('private-inspector-body'); });

    expect(() => readOperationsConfiguration(inspect)).toThrow('Operations configuration inspection failed.');
    expect(inspect).toHaveBeenCalledTimes(1);
    try {
      readOperationsConfiguration(inspect);
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain('private-inspector-body');
      expect(error).not.toHaveProperty('cause');
    }
  });
});
