import {
  isOperationsConfigurationSnapshot,
  OPERATIONS_CONFIGURATION_KEYS,
  OPERATIONS_CONFIGURATION_SCHEMA,
  OPERATIONS_CONFIGURATION_VERSION,
  type OperationsConfigurationKey,
  type OperationsConfigurationSnapshot,
} from '@shared/contracts/operations';
import { RECORD_PAGE_LIMITS } from '@shared/record-page-limits';

export interface OperationsConfigurationInspection {
  readonly defaultValue?: unknown;
  readonly globalValue?: unknown;
  readonly workspaceValue?: unknown;
  readonly workspaceFolderValue?: unknown;
}

export type OperationsConfigurationInspector = (key: string) => OperationsConfigurationInspection | undefined;

type ConfigurationSlot =
  | { readonly state: 'unset' | 'invalid' | 'configured-hidden' }
  | { readonly state: 'value'; readonly value: number | boolean | 'off' | 'auto' | 'on' };

const NUMERIC_BOUNDS = {
  'jsonlView.pageSize': [20, RECORD_PAGE_LIMITS.maxRowsPerPage],
  'jsonlView.hydration.maxBytes': [65_536, 4_194_304],
  'jsonlView.hydration.fullMaxBytes': [1_048_576, 268_435_456],
  'jsonlView.hydration.pageMaxBytes': [1_048_576, 268_435_456],
} as const;

/** Read only the fixed configuration projection; never return inspection objects. */
export function readOperationsConfiguration(
  inspect: OperationsConfigurationInspector,
  signal?: AbortSignal,
): OperationsConfigurationSnapshot {
  const read = (key: string): OperationsConfigurationInspection | undefined => {
    throwIfAborted(signal);
    let result: OperationsConfigurationInspection | undefined;
    try {
      result = inspect(key);
    } catch {
      throw new Error('Operations configuration inspection failed.');
    }
    throwIfAborted(signal);
    return result;
  };

  try {
    const entries = OPERATIONS_CONFIGURATION_KEYS.map((key) => {
      const inspection = read(key);
      const machineScoped = key === 'jsonlView.telemetry.otlp.enabled' || key === 'jsonlView.telemetry.otlp.endpoint';
      let globalValue = inspection?.globalValue;
      if (machineScoped && globalValue === undefined) {
        // Match the existing OTLP reader: only an absent canonical global value
        // falls back to its legacy global value. Defaults do not mask aliases.
        globalValue = read(key.replace('jsonlView.', 'jsonlview.'))?.globalValue;
      }
      return Object.freeze({
        key,
        scopes: Object.freeze({
          default: projectSlot(key, inspection?.defaultValue),
          global: projectSlot(key, globalValue),
          workspace: projectSlot(key, machineScoped ? undefined : inspection?.workspaceValue),
          folder: projectSlot(key, machineScoped ? undefined : inspection?.workspaceFolderValue),
        }),
      });
    });
    throwIfAborted(signal);
    const snapshot: unknown = Object.freeze({
      schema: OPERATIONS_CONFIGURATION_SCHEMA,
      version: OPERATIONS_CONFIGURATION_VERSION,
      entries: Object.freeze(entries),
    });
    if (!isOperationsConfigurationSnapshot(snapshot)) throw new Error('Invalid configuration projection.');
    return snapshot;
  } catch {
    if (signal?.aborted === true) throw abortError();
    // Inspector exceptions and malformed inspection objects must not reveal
    // arbitrary setting values through error messages or causes.
    throw new Error('Operations configuration inspection failed.');
  }
}

function projectSlot(key: OperationsConfigurationKey, value: unknown): ConfigurationSlot {
  if (value === undefined) return Object.freeze({ state: 'unset' });
  if (key === 'jsonlView.telemetry.otlp.endpoint' || key === 'jsonlView.acp.command') {
    return Object.freeze({ state: typeof value !== 'string' ? 'invalid' : value.length === 0 ? 'unset' : 'configured-hidden' });
  }
  if (key === 'jsonlView.acp.profiles' || key === 'jsonlView.sessionNavigator.sources') {
    return Object.freeze({ state: !Array.isArray(value) ? 'invalid' : value.length === 0 ? 'unset' : 'configured-hidden' });
  }
  if (key === 'jsonlView.profile.autoDetect' || key === 'jsonlView.telemetry.otlp.enabled') {
    return Object.freeze(typeof value === 'boolean' ? { state: 'value', value } : { state: 'invalid' });
  }
  if (key === 'jsonlView.native.newlineScanner') {
    return Object.freeze(value === 'off' || value === 'auto' || value === 'on' ? { state: 'value', value } : { state: 'invalid' });
  }
  const [minimum, maximum] = NUMERIC_BOUNDS[key];
  return Object.freeze(typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
    ? { state: 'value', value }
    : { state: 'invalid' });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw abortError();
}

function abortError(): Error {
  const error = new Error('Operations configuration inspection cancelled.');
  error.name = 'AbortError';
  return error;
}
