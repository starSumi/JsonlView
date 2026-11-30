import { resolveExecutionPolicy, type ExecutionPolicyMode, type JsonlViewExecutionPolicy } from '@shared/execution-policy';
import { MAX_HYDRATION_LIMITS } from '@shared/hydration-limits';
import { readOtlpSettings, type OtlpSettings, type OtlpSettingInspector } from './observability/composite-observability-sink';

export const EXECUTION_POLICY_SETTING = 'jsonlView.executionPolicy';

interface HostExecutionPolicy {
  readonly mode: ExecutionPolicyMode;
  readonly policy: JsonlViewExecutionPolicy;
  readonly otlp: OtlpSettings;
}

const NO_OTLP = Object.freeze({ enabled: false, endpoint: '' });

export function readMachineExecutionPolicy(inspect: OtlpSettingInspector) {
  const configured = inspect(EXECUTION_POLICY_SETTING)?.globalValue;
  return { ...resolveExecutionPolicy(configured), explicitlyConfigured: configured !== undefined };
}

export function readHostExecutionPolicy(inspect: OtlpSettingInspector): HostExecutionPolicy {
  const { mode, policy, explicitlyConfigured } = readMachineExecutionPolicy(inspect);
  const otlp = !explicitlyConfigured || policy.telemetrySink === 'otlp-metadata-only'
    ? readOtlpSettings(inspect)
    : NO_OTLP;
  return { mode, policy, otlp };
}

export function readDocumentExecutionOptions(policy: JsonlViewExecutionPolicy, inspect: OtlpSettingInspector) {
  const explicit = (key: string): unknown => {
    const setting = inspect(key);
    if (setting?.workspaceFolderValue !== undefined) return setting.workspaceFolderValue;
    if (setting?.workspaceValue !== undefined) return setting.workspaceValue;
    return setting?.globalValue;
  };
  const bytes = (key: string, field: keyof typeof MAX_HYDRATION_LIMITS): number => {
    const value = explicit(key);
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_HYDRATION_LIMITS[field]
      ? value : policy.engine[field];
  };
  const scanner = explicit('jsonlView.native.newlineScanner');
  return {
    newlineScanner: scanner === undefined ? policy.engine.newlineScanner : scanner === 'auto' || scanner === 'on' ? scanner : 'off',
    maxRecordBytes: bytes('jsonlView.hydration.maxBytes', 'maxRecordBytes'),
    pageHydrationMaxBytes: bytes('jsonlView.hydration.pageMaxBytes', 'pageHydrationMaxBytes'),
    fullRecordMaxBytes: bytes('jsonlView.hydration.fullMaxBytes', 'fullRecordMaxBytes'),
    autoDetectProfiles: explicit('jsonlView.profile.autoDetect') !== false,
    deferProfileDetection: policy.deferProfileDetection,
  };
}
