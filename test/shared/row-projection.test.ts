import { describe, expect, it } from 'vitest';
import { legacyRowProjectionPlan, resolveRowProjectionPlan, rowProjectionPlanCovers } from '../../src/shared/row-projection';

describe('Dataset row projection compatibility', () => {
  it.each([undefined, 'generic', 'dataset'])('retains legacy bounded scenes for %s', (profileId) => {
    expect(legacyRowProjectionPlan(profileId)).toEqual({ conversation: true, dataset: true });
    expect(resolveRowProjectionPlan(undefined, profileId)).toEqual({ conversation: true, dataset: true });
  });

  it.each(['generic-agent-events', 'codex-rollout', 'structured-application-log', 'future-agent'])
  ('keeps other profiles outside legacy dataset scenes: %s', (profileId) => {
    expect(legacyRowProjectionPlan(profileId)).toEqual({ conversation: true, dataset: false });
  });

  it.each([
    { conversation: false, dataset: false },
    { conversation: true, dataset: false },
    { conversation: false, dataset: true },
    { conversation: true, dataset: true },
  ])('honors the exact explicit plan %j for every profile', (requested) => {
    for (const profileId of [undefined, 'generic', 'dataset', 'generic-agent-events']) {
      const resolved = resolveRowProjectionPlan(requested, profileId);
      expect(resolved).toEqual(requested);
      expect(resolved).not.toBe(requested);
      expect(rowProjectionPlanCovers(resolved, requested)).toBe(true);
    }
  });

  it('requires the available page to actually cover Dataset scenes', () => {
    expect(rowProjectionPlanCovers({ conversation: true, dataset: false }, { conversation: true, dataset: true })).toBe(false);
    expect(rowProjectionPlanCovers({ conversation: false, dataset: true }, { conversation: true, dataset: true })).toBe(false);
    expect(rowProjectionPlanCovers({ conversation: true, dataset: true }, { conversation: false, dataset: true })).toBe(true);
  });
});
