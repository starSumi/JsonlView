import { STUDIO_SESSION_TREE_BRANCH_LIMIT, STUDIO_SESSION_TREE_CURSOR_LIMIT, STUDIO_SESSION_TREE_OFFSET_LIMIT,
  type StudioSessionSelection, type StudioSessionTreePage, type StudioSessionTreePosition } from '@shared/contracts/studio-sessions';

export const sessionTreeViewport = (root: HTMLElement | null): HTMLElement | null =>
  root?.closest<HTMLElement>('[data-session-tree-viewport]') ?? null;

function treeRows(root: HTMLElement): NodeListOf<HTMLElement> {
  return root.querySelectorAll<HTMLElement>('[data-session-tree-item] > .studio-tree-content');
}

export function captureSessionTree(root: HTMLElement | null, choices: Readonly<Record<string, boolean>>): StudioSessionTreePosition {
  const branches = Object.fromEntries(Object.entries(choices).slice(-STUDIO_SESSION_TREE_BRANCH_LIMIT));
  const viewport = sessionTreeViewport(root);
  if (root === null || viewport === null) return { branches };
  const bounds = viewport.getBoundingClientRect();
  for (const row of treeRows(root)) {
    const rect = row.getBoundingClientRect();
    const id = row.parentElement?.dataset.sessionTreeItem;
    if (id === undefined || rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
    const offset = rect.top - bounds.top;
    if (Math.abs(offset) <= STUDIO_SESSION_TREE_OFFSET_LIMIT) return { branches, anchor: { id, offset } };
  }
  return { branches };
}

export function restoreSessionTreeAnchor(root: HTMLElement | null, anchor: StudioSessionTreePosition['anchor']): void {
  const viewport = sessionTreeViewport(root);
  if (root === null || viewport === null || anchor === undefined) return;
  for (const row of treeRows(root)) {
    if (row.parentElement?.dataset.sessionTreeItem !== anchor.id || row.getClientRects().length === 0) continue;
    viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset;
    return;
  }
}

export function sessionTreePage(position: StudioSessionTreePosition, cursors: readonly (string | undefined)[],
  parent: StudioSessionSelection | undefined): StudioSessionTreePage {
  return { ...position, cursors: cursors.slice(-STUDIO_SESSION_TREE_CURSOR_LIMIT).map(cursor => cursor ?? null),
    ...(parent === undefined ? {} : { parent }) };
}

export function sameSessionRow(left: StudioSessionSelection, right: StudioSessionSelection | undefined): boolean {
  return right !== undefined && left.sourceId === right.sourceId && left.generation === right.generation && left.nativeId === right.nativeId;
}
