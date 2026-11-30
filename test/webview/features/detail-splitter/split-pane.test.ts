import { describe, expect, it } from 'vitest';
import {
  clampDetailWidth,
  detailWidthValueText,
  DETAIL_OVERLAY_BREAKPOINT,
  isOverlayDetailWorkspace,
  maxDetailWidth,
  MIN_DETAIL_WIDTH,
  MIN_PRIMARY_WIDTH,
  resizedDetailWidth,
  SPLITTER_WIDTH,
} from '../../../../src/webview/features/detail-splitter';

describe('detail split pane sizing', () => {
  it('keeps both panes usable inside the current workspace', () => {
    expect(clampDetailWidth(50, 1200)).toBe(MIN_DETAIL_WIDTH);
    expect(clampDetailWidth(2_000, 1200)).toBe(735);
    expect(clampDetailWidth(560, 1200)).toBe(560);
    expect(clampDetailWidth(Number.NaN, 1200)).toBe(480);
    expect(maxDetailWidth(2_000)).toBe(1535);
    expect(MIN_PRIMARY_WIDTH).toBe(460);
  });

  it('switches to an overlay drawer before the split layout can starve the table', () => {
    expect(DETAIL_OVERLAY_BREAKPOINT).toBe(800);
    expect(isOverlayDetailWorkspace(DETAIL_OVERLAY_BREAKPOINT)).toBe(true);
    expect(isOverlayDetailWorkspace(DETAIL_OVERLAY_BREAKPOINT + 1)).toBe(false);
    expect(isOverlayDetailWorkspace(Number.NaN)).toBe(true);
    expect(clampDetailWidth(480, 800)).toBe(335);
    expect(clampDetailWidth(480, 801)).toBe(336);
  });

  it.each([801, 850, 900, 1200, 1600, 2000])('clamps docked details at %ipx while protecting the table', (width) => {
    const detail = clampDetailWidth(2_000, width);
    expect(detail).toBe(Math.floor(width) - MIN_PRIMARY_WIDTH - SPLITTER_WIDTH);
    expect(width - detail - SPLITTER_WIDTH).toBeGreaterThanOrEqual(MIN_PRIMARY_WIDTH);
    expect(detail).toBeGreaterThanOrEqual(MIN_DETAIL_WIDTH);
  });

  it('grows the right pane when the splitter moves left', () => {
    expect(resizedDetailWidth(560, 700, 600, 1200)).toBe(660);
    expect(resizedDetailWidth(560, 700, 820, 1200)).toBe(440);
  });

  it('uses the actual remaining space beyond the former forty percent limit', () => {
    const workspace = 1098.4;
    expect(maxDetailWidth(workspace)).toBe(633);
    expect(resizedDetailWidth(439, 700, 600, workspace)).toBe(539);
    expect(resizedDetailWidth(439, 700, -1000, workspace)).toBe(633);
    expect(workspace - maxDetailWidth(workspace) - SPLITTER_WIDTH).toBeCloseTo(460.4);
    expect(clampDetailWidth(633, 850)).toBe(385);
    expect(clampDetailWidth(633, workspace)).toBe(633);
  });

  it('announces the controlled drawer width in pixels', () => {
    expect(detailWidthValueText(480.4)).toBe('480 pixels wide');
    expect(detailWidthValueText(Number.NaN)).toBe('480 pixels wide');
  });
});
