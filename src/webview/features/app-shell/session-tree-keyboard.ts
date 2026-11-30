export interface SessionTreeNode {
  readonly id: string;
  readonly children?: readonly SessionTreeNode[];
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly activate: () => void;
  readonly toggle?: ((expanded: boolean) => void) | undefined;
}
export interface VisibleSessionTreeNode extends SessionTreeNode {
  readonly parentId?: string | undefined;
  readonly level: number;
  readonly posInSet: number;
  readonly setSize: number;
}

/** The bounded catalog's rendered order is also its keyboard order. */
export function projectSessionTree(nodes: readonly SessionTreeNode[], includeHidden = false): VisibleSessionTreeNode[] {
  const result: VisibleSessionTreeNode[] = [];
  const visit = (siblings: readonly SessionTreeNode[], parentId: string | undefined, level: number): void => {
    siblings.forEach((node, index) => {
      result.push({ ...node, parentId, level, posInSet: index + 1, setSize: siblings.length });
      if (node.children && (includeHidden || node.expanded)) visit(node.children, node.id, level + 1);
    });
  };
  visit(nodes, undefined, 1);
  return result;
}

export function reconcileSessionTreeFocus(id: string | undefined, visible: readonly VisibleSessionTreeNode[], previous: readonly VisibleSessionTreeNode[]): string | undefined {
  const visibleIds = new Set(visible.map(node => node.id));
  const ancestors = new Map(previous.map(node => [node.id, node.parentId]));
  let candidate = id;
  while (candidate !== undefined) {
    if (visibleIds.has(candidate)) return candidate;
    candidate = ancestors.get(candidate);
  }
  return visible[0]?.id;
}

export function sessionTreeNavigation(key: string, current: VisibleSessionTreeNode, visible: readonly VisibleSessionTreeNode[]):
  { readonly focus?: string | undefined; readonly expand?: boolean | undefined } | undefined {
  const index = visible.findIndex(node => node.id === current.id);
  switch (key) {
    case 'ArrowDown': return { focus: visible[Math.min(visible.length - 1, index + 1)]?.id };
    case 'ArrowUp': return { focus: visible[Math.max(0, index - 1)]?.id };
    case 'Home': return { focus: visible[0]?.id };
    case 'End': return { focus: visible.at(-1)?.id };
    case 'ArrowRight': return current.toggle ? current.expanded ? { focus: visible[index + 1]?.parentId === current.id ? visible[index + 1]?.id : current.id } : { expand: true } : {};
    case 'ArrowLeft': return current.toggle && current.expanded ? { expand: false } : { focus: current.parentId };
    default: return undefined;
  }
}
