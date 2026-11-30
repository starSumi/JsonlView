import { describe, expect, it, vi } from 'vitest';
import { EXECUTION_POLICIES } from '@shared/execution-policy';
import { EXECUTION_POLICY_SETTING, readDocumentExecutionOptions, readHostExecutionPolicy } from '../../src/extension/execution-policy-configuration';
import { createCompositeObservabilitySink, startCompositeObservabilitySink, type OtlpConfigurationInspection } from '../../src/extension/observability/composite-observability-sink';
import { appendExecutionPolicyTrace } from '../../src/extension/observability/output-log';

const enabledKey = 'jsonlView.telemetry.otlp.enabled';
const endpointKey = 'jsonlView.telemetry.otlp.endpoint';
const approvedEndpoint = 'https://metrics.example.test/v1/metrics';
const workspaceEndpoint = 'https://workspace.example.test/v1/metrics';

function inspector(values: Record<string, OtlpConfigurationInspection>) {
  return (key: string) => values[key];
}

describe('execution policy host projection', () => {
  it('emits only the scoped policy receipt for diagnostic mode', () => {
    const appendLine = vi.fn();
    for (const mode of ['production', 'diagnostic', 'benchmark'] as const) {
      const policy = EXECUTION_POLICIES[mode];
      const settings = readDocumentExecutionOptions(policy, inspector({
        'jsonlView.native.newlineScanner': { globalValue: 'off' },
      }));
      appendExecutionPolicyTrace({ appendLine }, policy.policyTrace, mode, settings);
    }
    expect(appendLine).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(
      '[execution-policy.trace] mode=diagnostic scanner=off rowBytes=1048576 pageBytes=8388608 detailBytes=16777216 autoDetect=true deferredDetection=true',
    ));
  });
  it('uses portable deferred defaults and retains only the explicit legacy OTLP opt-in when unset', () => {
    const policy = readHostExecutionPolicy(inspector({
      [EXECUTION_POLICY_SETTING]: { defaultValue: 'production' },
      [enabledKey.toLowerCase()]: { globalValue: true },
      [endpointKey.toLowerCase()]: { globalValue: approvedEndpoint },
    }));
    expect(policy).toEqual({ mode: 'production', policy: EXECUTION_POLICIES.production, otlp: { enabled: true, endpoint: approvedEndpoint } });
    expect(policy.policy).toMatchObject({ engine: { newlineScanner: 'off', maxRecordBytes: 1_048_576,
      pageHydrationMaxBytes: 8_388_608, fullRecordMaxBytes: 16_777_216 }, deferProfileDetection: true, policyTrace: false });
    expect(readHostExecutionPolicy(inspector({})).otlp.enabled).toBe(false);
  });

  it.each(['production', 'benchmark', 'unrecognized'])('disables OTLP for explicit %s with machine opt-in', mode => {
    const host = readHostExecutionPolicy(inspector({
      [EXECUTION_POLICY_SETTING]: { globalValue: mode },
      [enabledKey]: { globalValue: true },
      [endpointKey]: { globalValue: approvedEndpoint },
    }));
    expect(host.mode).toBe(mode === 'benchmark' ? 'benchmark' : 'production');
    expect(host.otlp).toEqual({ enabled: false, endpoint: '' });
  });

  it('cannot trigger or redirect the exporter with workspace and folder values, and revokes on mode changes', async () => {
    const values: Record<string, OtlpConfigurationInspection> = {
      [EXECUTION_POLICY_SETTING]: { workspaceValue: 'diagnostic', workspaceFolderValue: 'diagnostic' },
      [enabledKey]: { workspaceValue: true },
      [endpointKey]: { workspaceValue: workspaceEndpoint, workspaceFolderValue: workspaceEndpoint },
    };
    const readHost = () => readHostExecutionPolicy(inspector(values));
    expect(readHost().mode).toBe('production');
    const readSettings = () => readHost().otlp;
    const revoke = vi.fn();
    const createMetricSink = vi.fn(() => ({ recordMetric: vi.fn(), revoke, shutdown: vi.fn(async () => {}) }));
    const sink = createCompositeObservabilitySink({ settings: readSettings(), createMetricSink });
    let changed = () => {};
    const lifecycle = startCompositeObservabilitySink(sink, listener => {
      changed = listener;
      return { dispose() {} };
    }, readSettings);
    try {
      await lifecycle.ready;
      expect(createMetricSink).not.toHaveBeenCalled();
      values[EXECUTION_POLICY_SETTING] = { globalValue: 'diagnostic' };
      values[enabledKey] = { globalValue: true };
      changed();
      await sink.configure(readSettings());
      expect(createMetricSink).not.toHaveBeenCalled();
      values[endpointKey] = { globalValue: 'http://metrics.example.test/v1/metrics', workspaceValue: workspaceEndpoint };
      changed();
      await sink.configure(readSettings());
      expect(createMetricSink).not.toHaveBeenCalled();
      values[endpointKey] = { globalValue: approvedEndpoint, workspaceFolderValue: workspaceEndpoint };
      changed();
      await sink.configure(readSettings());
      expect(createMetricSink.mock.calls).toEqual([[approvedEndpoint]]);
      values[EXECUTION_POLICY_SETTING] = { globalValue: 'benchmark', workspaceValue: 'diagnostic' };
      changed();
      expect(revoke).toHaveBeenCalledOnce();
    } finally {
      lifecycle.subscription.dispose();
      await sink.dispose();
    }
  });

  it('projects only valid explicit overrides, with engine hard ceilings and existing detection opt-out', () => {
    const policy = EXECUTION_POLICIES.diagnostic;
    expect(readDocumentExecutionOptions(policy, inspector({
      'jsonlView.native.newlineScanner': { defaultValue: 'off' },
    }))).toMatchObject({ newlineScanner: 'auto', deferProfileDetection: true, autoDetectProfiles: true });
    expect(readDocumentExecutionOptions(policy, inspector({
      'jsonlView.native.newlineScanner': { globalValue: 'on', workspaceValue: 'auto', workspaceFolderValue: 'off' },
      'jsonlView.hydration.maxBytes': { globalValue: 65_536 },
      'jsonlView.hydration.fullMaxBytes': { workspaceValue: 268_435_457 },
      'jsonlView.hydration.pageMaxBytes': { workspaceValue: 1_048_576 },
      'jsonlView.profile.autoDetect': { workspaceValue: false },
    }))).toEqual({ newlineScanner: 'off', maxRecordBytes: 65_536, fullRecordMaxBytes: 16_777_216,
      pageHydrationMaxBytes: 1_048_576, autoDetectProfiles: false, deferProfileDetection: true });
    expect(readDocumentExecutionOptions(EXECUTION_POLICIES.benchmark, inspector({})))
      .toMatchObject({ newlineScanner: 'on', deferProfileDetection: false });
    expect(readDocumentExecutionOptions(policy, inspector({
      'jsonlView.native.newlineScanner': { globalValue: 'invalid' },
    })).newlineScanner).toBe('off');
  });
});
