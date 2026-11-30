import { describe, expect, it } from 'vitest';
import { effectiveLeftPaneWidth, leftPaneBounds, preferredLeftPaneWidth } from '../../src/webview/features/app-shell/left-pane-width';

describe('shared left pane width bounds', () => {
  it('uses the current container, reserves the rail, center and right detail, and never overflows', () => {
    expect(leftPaneBounds(1280, 300)).toEqual({ min: 220, max: 620, overlay: false });
    expect(leftPaneBounds(800, 300)).toEqual({ min: 220, max: 220, overlay: false });
    expect(leftPaneBounds(360)).toEqual({ min: 220, max: 288, overlay: true });
    expect(leftPaneBounds(360, 140, 760)).toEqual({ min: 180, max: 180, overlay: true });
    for (const container of [360, 800, 1280]) for (const right of [0, 140]) {
      const bounds = leftPaneBounds(container, right);
      expect(effectiveLeftPaneWidth(100_000, bounds) + right + 40).toBeLessThanOrEqual(container);
    }
  });
  it('retains a preferred width while temporary space clamps its effective width', () => {
    const preferred = 500;
    expect(effectiveLeftPaneWidth(preferred, leftPaneBounds(360))).toBe(288);
    expect(effectiveLeftPaneWidth(preferred, leftPaneBounds(1280))).toBe(500);
    expect(preferredLeftPaneWidth(undefined)).toBe(272);
    expect(preferredLeftPaneWidth(Number.NaN)).toBe(272);
    expect(preferredLeftPaneWidth(-20)).toBe(272);
    expect(preferredLeftPaneWidth('388')).toBe(272);
    expect(preferredLeftPaneWidth(Infinity)).toBe(272);
    expect(preferredLeftPaneWidth(100_000)).toBe(16_384);
    expect(preferredLeftPaneWidth(0.1)).toBe(1);
    expect(effectiveLeftPaneWidth(1, leftPaneBounds(1280))).toBe(220);
    expect(effectiveLeftPaneWidth(0, leftPaneBounds(1280))).toBe(220);
    expect(effectiveLeftPaneWidth(-500, leftPaneBounds(1280))).toBe(220);
  });
});
