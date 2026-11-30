import type { WorkspaceState } from './state';

export function canReadSnapshot(reason: WorkspaceState['invalidationReason']): boolean {
  return reason === undefined || reason === 'append';
}

export function nextInvalidationReason(
  current: WorkspaceState['invalidationReason'],
  observed: NonNullable<WorkspaceState['invalidationReason']>,
): NonNullable<WorkspaceState['invalidationReason']> {
  return observed === 'append' && (current === 'truncate' || current === 'replace' || current === 'delete')
    ? current
    : observed;
}
