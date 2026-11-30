import { describe, expect, it } from 'vitest';
import { AgentProfileRegistry, DATASET_PROFILE_ID, DatasetProfile, type GenericRecordSample } from '../../src/profiles';
import { codexFixture, genericAgentFixture, ordinaryJsonlFixture, structuredApplicationLogFixture } from './fixtures';

const context = { generation: 'dataset-generation' };
const samples = (values: readonly unknown[]): GenericRecordSample[] => values.map((value) => ({ value }));

describe('explicit Dataset profile', () => {
  it('registers the exported Dataset identity and retains duplicate/id/version guards', () => {
    const registry = new AgentProfileRegistry();
    expect(DATASET_PROFILE_ID).toBe('dataset');
    expect(registry.list().filter((profile) => profile.id === DATASET_PROFILE_ID))
      .toEqual([new DatasetProfile()]);
    expect(registry.version('dataset')).toBe('1');
    expect(registry.list().find((profile) => profile.id === 'dataset')?.displayName).toBe('Dataset');
    expect(() => registry.register(new DatasetProfile())).toThrow(/already registered/);
    expect(() => registry.register({ ...new DatasetProfile(), id: 'dataset@1', detect: () => { throw new Error(); }, project: () => { throw new Error(); } }))
      .toThrow(/id cannot contain/);
    expect(() => registry.register({ ...new DatasetProfile(), id: 'invalid-version', version: '', detect: () => { throw new Error(); }, project: () => { throw new Error(); } }))
      .toThrow(/version must be non-empty/);
  });

  it('never claims content or filename detection evidence, including recognized shapes', () => {
    const profile = new DatasetProfile();
    for (const values of [[], ordinaryJsonlFixture, [{ prompt: 'question', response: 'answer' }], codexFixture]) {
      const input = samples(values).map((sample) => ({ ...sample, sourcePathHint: 'training-dataset.jsonl' }));
      expect(profile.detect(input)).toEqual({
        profileId: 'dataset', profileVersion: '1', score: 0, reasons: [],
        requiredEvidenceMet: false, sampledRecords: input.length,
      });
    }
  });

  it('remains explicit-only at a zero threshold rather than auto-classifying ordinary data', () => {
    const registry = new AgentProfileRegistry({ includeBuiltins: false, detectionThreshold: 0 });
    registry.register(new DatasetProfile());
    const decision = registry.detect(samples(ordinaryJsonlFixture));
    expect(decision.selectedProfileId).toBe('generic');
    expect(decision.suggestions).toEqual([]);
    expect(decision.detections).toEqual([{
      profileId: 'dataset', profileVersion: '1', score: 0, reasons: [],
      requiredEvidenceMet: false, sampledRecords: ordinaryJsonlFixture.length,
    }]);
    expect(registry.project('dataset', { value: ordinaryJsonlFixture[0] }, context).profileId).toBe('dataset');
  });

  it('preserves Generic fallback and all existing Agent/log detection results', () => {
    const registry = new AgentProfileRegistry();
    const withoutDataset = new AgentProfileRegistry({ includeBuiltins: false });
    for (const profile of registry.list()) {
      if (profile.id !== 'generic' && profile.id !== 'dataset') withoutDataset.register(profile);
    }
    for (const values of [ordinaryJsonlFixture, codexFixture, genericAgentFixture, structuredApplicationLogFixture]) {
      const before = withoutDataset.detect(samples(values));
      const after = registry.detect(samples(values));
      expect({ ...after, detections: after.detections.filter((result) => result.profileId !== 'dataset') }).toEqual(before);
    }
    expect(registry.detect(samples(ordinaryJsonlFixture)).selectedProfileId).toBe('generic');
    expect(registry.detect(samples(genericAgentFixture)).selectedProfileId).toBe('generic-agent-events');
    expect(registry.detect(samples(structuredApplicationLogFixture)).selectedProfileId).toBe('structured-application-log');
  });

  it('keeps arbitrary actor/tool/model/session columns neutral with physical-root evidence', () => {
    const value = Object.freeze({
      role: 'assistant', actor: 'tool', model: 'product-label', tools: ['brush'],
      session_id: 'dataset-key', timestamp: '2026-01-01T00:00:00Z', event: 'tool_call',
    });
    const record = Object.freeze({ value });
    expect(new AgentProfileRegistry().project('dataset', record, context)).toEqual({
      profileId: 'dataset', eventKind: 'other', summary: '{role, actor, model, tools, session_id}',
      evidence: [{ field: 'summary', path: { tokens: [] } }], confidence: 'inferred',
    });
    expect(record.value).toBe(value);
    expect(value.tools).toEqual(['brush']);
  });

  it.each([null, 17, false, [], {}, ['raw', 3]].map((value) => ({ value })))
  ('preserves a neutral projection for unfamiliar physical value $value', ({ value }) => {
    const projection = new DatasetProfile().project({ value }, context);
    expect(projection).toMatchObject({ profileId: 'dataset', eventKind: 'other' });
    expect(projection.actor).toBeUndefined();
    expect(projection.model).toBeUndefined();
    expect(projection.toolCallId).toBeUndefined();
    expect(projection.summary.length).toBeGreaterThan(0);
    expect(projection.evidence).toEqual([{ field: 'summary', path: { tokens: [] } }]);
  });

  it('bounds the summary without mutating or relabelling its source content', () => {
    const value = Object.freeze({ text: 'raw\n' + 'x'.repeat(4096), role: 'assistant' });
    const projection = new DatasetProfile().project({ value }, context);
    expect(projection.summary).toBe('raw ' + 'x'.repeat(233) + '...');
    expect(projection.summary).toHaveLength(240);
    expect(projection.actor).toBeUndefined();
    expect(value.text).toHaveLength(4100);
  });
});
