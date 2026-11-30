export type QueryStudioPlacement = 'docked' | 'floating';

export interface QueryStudioPoint {
  readonly x: number;
  readonly y: number;
}

export interface QueryStudioBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Available canvas space wins over the normal panel minimum, even in tiny panes. */
export function queryStudioGeometry(bounds: QueryStudioBounds, size: { width: number; height: number },
  point: QueryStudioPoint, maximized = false): QueryStudioBounds & QueryStudioPoint {
  const inset = Math.min(8, Math.max(0, Math.min(bounds.width, bounds.height) / 2));
  const availableWidth = Math.max(0, bounds.width - inset * 2);
  const availableHeight = Math.max(0, bounds.height - inset * 2);
  const width = maximized ? availableWidth : Math.min(Math.max(0, size.width), availableWidth);
  const height = maximized ? availableHeight : Math.min(Math.max(0, size.height), availableHeight);
  const x = maximized ? inset : Math.max(inset, Math.min(point.x, bounds.width - width - inset));
  const y = maximized ? inset : Math.max(inset, Math.min(point.y, bounds.height - height - inset));
  return { left: bounds.left + x, top: bounds.top + y, width, height, x, y };
}
