import React from 'react';
import { useLightDismiss } from '@webview/shared/hooks';

/** Existing native menu and shared dismissal owner, with tree-row focus return. */
export function StudioActionMenu({ children, row = false, className, onToggle }: {
  readonly children: React.ReactNode;
  readonly row?: boolean;
  readonly className?: string;
  readonly onToggle?: React.ReactEventHandler<HTMLDetailsElement>;
}): React.JSX.Element {
  const ref = React.useRef<HTMLDetailsElement>(null);
  const restoreFocus = React.useCallback(() => {
    const menu = ref.current;
    const target = menu?.closest<HTMLElement>('[data-session-tree-item]')
      ?? menu?.querySelector<HTMLElement>(':scope > summary');
    target?.focus({ preventScroll: true });
  }, []);
  useLightDismiss(ref, restoreFocus);
  return <details ref={ref} className={`studio-action-menu${row ? ' studio-row-actions' : ''}${className ? ` ${className}` : ''}`}
    onToggle={onToggle}>{children}</details>;
}

/** Metadata and actions share one measured slot, including while the trigger is hidden. */
export function StudioRowEnd({ children, metadata }: { readonly children: React.ReactNode; readonly metadata?: React.ReactNode }): React.JSX.Element {
  return <div className="studio-row-end">{children}{metadata === undefined ? null : <span className="studio-row-metadata">{metadata}</span>}</div>;
}
