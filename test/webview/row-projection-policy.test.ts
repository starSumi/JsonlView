import { describe, expect, it } from 'vitest';
import { legacyRowProjectionPlan, rowProjectionPlanCovers, resolveRowProjectionPlan } from '../../src/shared/row-projection';
import { pageWaterfallEligible, rowProjectionPlanForView } from '../../src/webview/features/record-query/row-projection-policy';

describe('row projection policy', () => {
  it('requests Dataset scenes from its Profile before any view toggle and keeps neutral profiles out of Agent lanes', () => {
    for (const displayMode of ['table', 'conversation'] as const) {
      expect(rowProjectionPlanForView('table', displayMode, 'dataset')).toEqual({ conversation: true, dataset: true });
    }
    expect(pageWaterfallEligible('dataset')).toBe(false);
    expect(pageWaterfallEligible('generic')).toBe(false);
    expect(pageWaterfallEligible(undefined)).toBe(false);
    expect(pageWaterfallEligible('codex-rollout')).toBe(true);
    expect(pageWaterfallEligible('opentelemetry')).toBe(true);
  });
  it('requests only the optional scenes consumed by the active view', () => {
    expect(rowProjectionPlanForView('table', 'table', 'generic'))
      .toEqual({ conversation: false, dataset: false });
    expect(rowProjectionPlanForView('timeline', 'table', 'generic'))
      .toEqual({ conversation: false, dataset: false });
    expect(rowProjectionPlanForView('insights', 'table', 'generic'))
      .toEqual({ conversation: false, dataset: true });
    expect(rowProjectionPlanForView('insights', 'conversation', 'generic'))
      .toEqual({ conversation: true, dataset: true });
    expect(rowProjectionPlanForView('insights', 'table', 'codex-rollout'))
      .toEqual({ conversation: false, dataset: false });
  });

  it.each([undefined, 'generic', 'codex-rollout'])('keeps the Dataset Table lens opt-in for profile %s', (profileId) => {
    expect(rowProjectionPlanForView('table', 'table', profileId))
      .toEqual({ conversation: false, dataset: false });
    expect(rowProjectionPlanForView('table', 'table', profileId, false))
      .toEqual({ conversation: false, dataset: false });
    expect(rowProjectionPlanForView('table', 'conversation', profileId, false))
      .toEqual({ conversation: true, dataset: false });
  });

  it.each([
    ['table', undefined],
    ['table', 'generic'],
    ['conversation', undefined],
    ['conversation', 'generic'],
  ] as const)('requests both scenes for the enabled Dataset Table lens in %s mode with profile %s', (displayMode, profileId) => {
    expect(rowProjectionPlanForView('table', displayMode, profileId, true))
      .toEqual({ conversation: true, dataset: true });
  });

  it.each(['codex-rollout', 'unknown-profile'])('does not fabricate dataset capability for profile %s', (profileId) => {
    expect(rowProjectionPlanForView('table', 'table', profileId, true))
      .toEqual({ conversation: false, dataset: false });
    expect(rowProjectionPlanForView('table', 'conversation', profileId, true))
      .toEqual({ conversation: true, dataset: false });
  });

  it.each(['timeline', 'schema', 'problems'] as const)('ignores the Dataset Table lens on the %s tab', (tab) => {
    expect(rowProjectionPlanForView(tab, 'table', 'generic', true))
      .toEqual({ conversation: false, dataset: false });
    expect(rowProjectionPlanForView(tab, 'conversation', 'generic', true))
      .toEqual({ conversation: true, dataset: false });
  });

  it.each([
    { profileId: undefined, dataset: true },
    { profileId: 'generic', dataset: true },
    { profileId: 'codex-rollout', dataset: false },
  ])('preserves legacy Insights and Conversation behavior for profile $profileId', ({ profileId, dataset }) => {
    expect(rowProjectionPlanForView('insights', 'table', profileId, true))
      .toEqual({ conversation: false, dataset });
    expect(rowProjectionPlanForView('insights', 'conversation', profileId, true))
      .toEqual({ conversation: true, dataset });
  });

  it('treats legacy pages as fully covered and compares explicit page capabilities', () => {
    const legacy = legacyRowProjectionPlan('generic');
    expect(legacy).toEqual({ conversation: true, dataset: true });
    expect(rowProjectionPlanCovers(legacy, { conversation: false, dataset: true })).toBe(true);
    expect(rowProjectionPlanCovers({ conversation: false, dataset: false },
      { conversation: false, dataset: true })).toBe(false);
    expect(resolveRowProjectionPlan(undefined, 'codex-rollout'))
      .toEqual({ conversation: true, dataset: false });
  });
});
