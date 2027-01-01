import { useEffect, useRef } from 'react';
import type { OperationsTab } from '@features/operations-console';

export interface StudioInspectorActions { open(): void; close(): void }

export type StudioReaderTool = 'mcp' | 'diagnostics' | 'operations';

/** The current reader projects tools into shell-owned DOM, without publishing
 * React nodes or source state back into the parent on each render. */
export interface StudioReaderToolsPresentation {
  readonly mcpHost: HTMLElement | null;
  readonly mcpContextHost?: HTMLElement | null;
  readonly diagnosticsHost: HTMLElement | null;
  readonly operationsHost?: HTMLElement | null;
  readonly operationsSection?: OperationsTab;
  readonly route: StudioReaderTool | undefined;
  isCurrent(): boolean;
  canUse(tool: StudioReaderTool): boolean;
  openMcp(): void;
  registerMcpRefresh?(refresh: () => void): () => void;
  openDiagnostics?(): void;
  selectOperationsSection?(section: OperationsTab): void;
}

/** Placement and explicit intent only; record data stays in the reader. */
export interface StudioInspectorPresentation {
  readonly recordHost: HTMLElement | null;
  readonly tabsHost: HTMLElement | null;
  readonly recordVisible: boolean;
  readonly sessionSelected: boolean;
  register(actions: StudioInspectorActions): () => void;
  openRecord(): void;
  close(): void;
  selectRecord(): void;
  selectSession(): void;
}

export function useStudioInspectorActions(presentation: StudioInspectorPresentation | undefined,
  open: () => void, close: () => void): void {
  const latest = useRef({ open, close });
  latest.current = { open, close };
  const register = presentation?.register;
  useEffect(() => register?.({ open: () => latest.current.open(), close: () => latest.current.close() }), [register]);
}
