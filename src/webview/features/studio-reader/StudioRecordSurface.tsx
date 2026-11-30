import type React from 'react';
import { createPortal } from 'react-dom';
import type { StudioInspectorPresentation } from './presentation';

export function StudioRecordSurface({ inspector, children }: {
  readonly inspector?: StudioInspectorPresentation | undefined;
  readonly children: React.ReactNode;
}): React.ReactNode {
  return inspector ? inspector.recordHost ? createPortal(children, inspector.recordHost) : null : children;
}
