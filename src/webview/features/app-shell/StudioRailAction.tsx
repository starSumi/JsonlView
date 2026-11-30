import React from 'react';
import { CircleAlert, createLucideIcon, FileText, Files, History, Layers, MessageSquare, Network, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { studioWorkspaceLabels, type StudioWorkspaceRoute } from './studio-workspace-state';

const SquareTerminalIcon = createLucideIcon('SquareTerminalIcon', [
  ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2', key: 'frame' }],
  ['path', { d: 'm7 9 3 3-3 3', key: 'prompt' }],
  ['path', { d: 'M12 15h5', key: 'cursor' }],
]);
const ImportSourceIcon = createLucideIcon('ImportSource', [
  ['path', { d: 'M11 3v11m-4-4 4 4 4-4M4 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6m1-11v6m-3-3h6', key: 'tray' }],
]);

const icons = { sessions: MessageSquare, collections: Layers, previews: Files, document: FileText,
  history: History, import: ImportSourceIcon, query: SquareTerminalIcon, operations: SlidersHorizontal, mcp: Network, diagnostics: CircleAlert };

/** Shared presentation only; the owning shell retains actions, focus and availability. */
export function StudioRailAction({ route, icon: Icon = icons[route], ...props }: Omit<React.ComponentProps<'button'>, 'children'> & {
  readonly route: StudioWorkspaceRoute;
  readonly icon?: LucideIcon;
}): React.JSX.Element {
  return <button type="button" className="studio-rail-action" aria-label={studioWorkspaceLabels[route]} {...props}>
    <Icon size={17} aria-hidden="true" /><span className="studio-rail-label">{studioWorkspaceLabels[route]}</span>
  </button>;
}
