import { describe, expect, it } from 'vitest';
import { queryStudioGeometry } from '../../src/webview/features/record-query/query-studio-placement';

describe('Query Studio reader containment', () => {
  it('clamps pointer and keyboard positions to a canvas with a nonzero origin', () => {
    const bounds = { left: 312, top: 96, width: 950, height: 650 };
    expect(queryStudioGeometry(bounds, { width: 640, height: 430 }, { x: -500, y: -100 }))
      .toEqual({ left: 320, top: 104, width: 640, height: 430, x: 8, y: 8 });
    expect(queryStudioGeometry(bounds, { width: 640, height: 430 }, { x: 9000, y: 9000 }))
      .toEqual({ left: 614, top: 308, width: 640, height: 430, x: 302, y: 212 });
  });

  it.each([0, 6, 78, 248, 520])('shrinks to a %ipx canvas without enforcing the normal minimum outside it', (width) => {
    const bounds = { left: 40, top: 80, width, height: 160 };
    const result = queryStudioGeometry(bounds, { width: 640, height: 430 }, { x: 30, y: 30 });
    expect(result.left).toBeGreaterThanOrEqual(bounds.left);
    expect(result.top).toBeGreaterThanOrEqual(bounds.top);
    expect(result.left + result.width).toBeLessThanOrEqual(bounds.left + bounds.width);
    expect(result.top + result.height).toBeLessThanOrEqual(bounds.top + bounds.height);
  });

  it('reclamps an existing position after source and detail drawers reduce the canvas', () => {
    const result = queryStudioGeometry({ left: 312, top: 90, width: 400, height: 500 },
      { width: 640, height: 430 }, { x: 560, y: 340 });
    expect(result).toEqual({ left: 320, top: 152, width: 384, height: 430, x: 8, y: 62 });
  });

  it('maximizes within the reader while retaining the caller normal size and point', () => {
    const size = { width: 640, height: 430 };
    const point = { x: 200, y: 70 };
    expect(queryStudioGeometry({ left: 312, top: 90, width: 900, height: 600 }, size, point, true))
      .toEqual({ left: 320, top: 98, width: 884, height: 584, x: 8, y: 8 });
    expect(size).toEqual({ width: 640, height: 430 });
    expect(point).toEqual({ x: 200, y: 70 });
  });
});
