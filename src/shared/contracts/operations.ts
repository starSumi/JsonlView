/**
 * Bounded read-only Operations configuration projection.
 * This DTO carries no authorization grant or sensitive configuration value.
 */
import { RECORD_PAGE_LIMITS } from '../record-page-limits';

export const OPERATIONS_CONFIGURATION_SCHEMA = 'jsonlview.operations-configuration' as const;
export const OPERATIONS_CONFIGURATION_VERSION = 1 as const;

export const OPERATIONS_CONFIGURATION_KEYS = [
  'jsonlView.pageSize',
  'jsonlView.hydration.maxBytes',
  'jsonlView.hydration.fullMaxBytes',
  'jsonlView.hydration.pageMaxBytes',
  'jsonlView.profile.autoDetect',
  'jsonlView.native.newlineScanner',
  'jsonlView.telemetry.otlp.enabled',
  'jsonlView.telemetry.otlp.endpoint',
  'jsonlView.acp.command',
  'jsonlView.acp.profiles',
  'jsonlView.sessionNavigator.sources',
] as const;

export type OperationsConfigurationKey = typeof OPERATIONS_CONFIGURATION_KEYS[number];
export type OperationsConfigurationScope = 'default' | 'global' | 'workspace' | 'folder';
export const OPERATIONS_CONFIGURATION_SCOPES: readonly OperationsConfigurationScope[] = [
  'default', 'global', 'workspace', 'folder',
];

type NumericConfigurationKey =
  | 'jsonlView.pageSize'
  | 'jsonlView.hydration.maxBytes'
  | 'jsonlView.hydration.fullMaxBytes'
  | 'jsonlView.hydration.pageMaxBytes';
type BooleanConfigurationKey = 'jsonlView.profile.autoDetect' | 'jsonlView.telemetry.otlp.enabled';
type EnumConfigurationKey = 'jsonlView.native.newlineScanner';
type SensitiveConfigurationKey =
  | 'jsonlView.telemetry.otlp.endpoint'
  | 'jsonlView.acp.command'
  | 'jsonlView.acp.profiles'
  | 'jsonlView.sessionNavigator.sources';

export type SafeConfigurationValueFor<Key extends OperationsConfigurationKey> =
  Key extends NumericConfigurationKey ? number
    : Key extends BooleanConfigurationKey ? boolean
      : Key extends EnumConfigurationKey ? 'off' | 'auto' | 'on'
        : never;

export type OperationsConfigurationSlotFor<Key extends OperationsConfigurationKey> =
  Key extends SensitiveConfigurationKey
    ? { readonly state: 'unset' | 'invalid' | 'configured-hidden' }
    : { readonly state: 'unset' | 'invalid' }
      | { readonly state: 'value'; readonly value: SafeConfigurationValueFor<Key> };

export type OperationsConfigurationEntry = {
  [Key in OperationsConfigurationKey]: {
    readonly key: Key;
    readonly scopes: Readonly<Record<OperationsConfigurationScope, OperationsConfigurationSlotFor<Key>>>;
  }
}[OperationsConfigurationKey];

export interface OperationsConfigurationSnapshot {
  readonly schema: typeof OPERATIONS_CONFIGURATION_SCHEMA;
  readonly version: typeof OPERATIONS_CONFIGURATION_VERSION;
  readonly entries: readonly OperationsConfigurationEntry[];
}

export interface OperationsConfigurationRequest {
  readonly version: 1;
}

export interface OperationsConfigurationReply {
  readonly version: 1;
  readonly snapshot: OperationsConfigurationSnapshot;
}

export function isOperationsConfigurationRequest(value: unknown): value is OperationsConfigurationRequest {
  return hasExactKeys(value, ['version']) && value.version === 1;
}

export function isOperationsConfigurationReply(value: unknown): value is OperationsConfigurationReply {
  return hasExactKeys(value, ['version', 'snapshot']) && value.version === 1
    && isOperationsConfigurationSnapshot(value.snapshot);
}

const NUMERIC_BOUNDS: Readonly<Record<NumericConfigurationKey, readonly [number, number]>> = {
  'jsonlView.pageSize': [20, RECORD_PAGE_LIMITS.maxRowsPerPage],
  'jsonlView.hydration.maxBytes': [65_536, 4_194_304],
  'jsonlView.hydration.fullMaxBytes': [1_048_576, 268_435_456],
  'jsonlView.hydration.pageMaxBytes': [1_048_576, 268_435_456],
};

const SENSITIVE_KEYS = new Set<SensitiveConfigurationKey>([
  'jsonlView.telemetry.otlp.endpoint',
  'jsonlView.acp.command',
  'jsonlView.acp.profiles',
  'jsonlView.sessionNavigator.sources',
]);

/** Validates and bounds a value-free configuration projection before rendering. */
export function isOperationsConfigurationSnapshot(value: unknown): value is OperationsConfigurationSnapshot {
  try {
    if (!hasExactKeys(value, ['schema', 'version', 'entries'])) return false;
    const snapshot = value as Record<string, unknown>;
    if (snapshot.schema !== OPERATIONS_CONFIGURATION_SCHEMA
      || snapshot.version !== OPERATIONS_CONFIGURATION_VERSION
      || !Array.isArray(snapshot.entries)
      || snapshot.entries.length !== OPERATIONS_CONFIGURATION_KEYS.length) return false;
    if (!hasDenseDataArray(snapshot.entries)) return false;

    const seen = new Set<string>();
    for (let index = 0; index < snapshot.entries.length; index += 1) {
      if (!Object.hasOwn(snapshot.entries, index)) return false;
      const entry = snapshot.entries[index];
      if (!hasExactKeys(entry, ['key', 'scopes'])) return false;
      const record = entry as Record<string, unknown>;
      if (typeof record.key !== 'string'
        || !OPERATIONS_CONFIGURATION_KEYS.includes(record.key as OperationsConfigurationKey)
        || seen.has(record.key)) return false;
      seen.add(record.key);
      if (!hasExactKeys(record.scopes, OPERATIONS_CONFIGURATION_SCOPES)) return false;
      const scopes = record.scopes as Record<OperationsConfigurationScope, unknown>;
      for (const scope of OPERATIONS_CONFIGURATION_SCOPES) {
        if (!isSlotForKey(record.key as OperationsConfigurationKey, scopes[scope])) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isSlotForKey(key: OperationsConfigurationKey, value: unknown): boolean {
  const stateOnly = hasExactKeys(value, ['state']);
  const withValue = hasExactKeys(value, ['state', 'value']);
  if (!stateOnly && !withValue) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.state !== 'string') return false;
  if (record.state === 'unset' || record.state === 'invalid') return stateOnly;
  if (record.state === 'configured-hidden') {
    return stateOnly && SENSITIVE_KEYS.has(key as SensitiveConfigurationKey);
  }
  if (record.state !== 'value' || SENSITIVE_KEYS.has(key as SensitiveConfigurationKey) || !withValue) return false;

  const candidate = record.value;
  if (key === 'jsonlView.pageSize' || key === 'jsonlView.hydration.maxBytes'
    || key === 'jsonlView.hydration.fullMaxBytes' || key === 'jsonlView.hydration.pageMaxBytes') {
    const [minimum, maximum] = NUMERIC_BOUNDS[key];
    return typeof candidate === 'number' && Number.isSafeInteger(candidate)
      && candidate >= minimum && candidate <= maximum;
  }
  if (key === 'jsonlView.profile.autoDetect' || key === 'jsonlView.telemetry.otlp.enabled') {
    return typeof candidate === 'boolean';
  }
  return key === 'jsonlView.native.newlineScanner'
    && (candidate === 'off' || candidate === 'auto' || candidate === 'on');
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length || ownKeys.some(key => typeof key !== 'string')) return false;
  return keys.every(key => {
    if (!Object.hasOwn(value, key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && descriptor.enumerable && 'value' in descriptor;
  });
}

function hasDenseDataArray(value: readonly unknown[]): boolean {
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) return false;
  }
  const length = Object.getOwnPropertyDescriptor(value, 'length');
  return length !== undefined && !length.enumerable && 'value' in length;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
