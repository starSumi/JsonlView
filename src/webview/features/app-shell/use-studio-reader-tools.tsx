import React from 'react';
import { sameStudioReaderAddress, type StudioReaderAttached } from '@shared/contracts/studio-reader';
import type { StudioReaderTool, StudioReaderToolsPresentation } from '@features/studio-reader/presentation';
import type { StudioWorkspaceRoute } from './studio-workspace-state';
import { OperationsNavigation, type OperationsTab } from '@features/operations-console';
import { useStudioReaderAttachment } from './use-studio-reader-attachment';

export function useEmbeddedStudioReader(attachmentGeneration: string | undefined, onShow: () => void) {
  const { reader: attachedSession, readerAddress: attachedAddress, currentSession, retireReader, clearConfirmation } =
    useStudioReaderAttachment(attachmentGeneration, { onAttached: onShow });
  const clearAttachedSession = React.useCallback(() => {
    retireReader();
    clearConfirmation();
  }, [retireReader, clearConfirmation]);
  return { attachedSession, attachedAddress, currentSession, clearAttachedSession };
}

interface ToolHost { readonly owner: StudioReaderAttached; readonly node: HTMLDivElement }

function toolHostRef(reader: StudioReaderAttached | undefined,
  setHost: React.Dispatch<React.SetStateAction<ToolHost | undefined>>) {
  return (node: HTMLDivElement | null): void => {
    if (!reader) return;
    setHost(previous => node ? previous?.owner === reader && previous.node === node ? previous : { owner: reader, node }
      : previous?.owner === reader ? undefined : previous);
  };
}

/** Hosts have an attachment lease; React owns portal content and its cleanup. */
export function useStudioReaderTools(reader: StudioReaderAttached | undefined,
  current: React.RefObject<StudioReaderAttached | undefined>, active: boolean,
  route: StudioWorkspaceRoute | null, navigate: (route: StudioWorkspaceRoute) => void) {
  const latest = React.useRef({ active, route, navigate });
  latest.current = { active, route, navigate };
  const [mcpHost, setMcpHost] = React.useState<ToolHost>();
  const [mcpContextHost, setMcpContextHost] = React.useState<ToolHost>();
  const [diagnosticsHost, setDiagnosticsHost] = React.useState<ToolHost>();
  const [operationsHost, setOperationsHost] = React.useState<ToolHost>();
  const [operationsSection, selectOperationsSection] = React.useState<OperationsTab>('overview');
  const isCurrent = React.useCallback(() => Boolean(reader && current.current && sameStudioReaderAddress(reader, current.current)), [reader, current]);
  const canUse = React.useCallback((tool: StudioReaderTool) => isCurrent() && latest.current.active && latest.current.route === tool, [isCurrent]);
  const openMcp = React.useCallback(() => { if (isCurrent() && latest.current.active) latest.current.navigate('mcp'); }, [isCurrent]);
  const mcpRefresh = React.useRef<(() => void) | undefined>(undefined);
  const registerMcpRefresh = React.useCallback((refresh: () => void) => {
    mcpRefresh.current = refresh;
    return () => { if (mcpRefresh.current === refresh) mcpRefresh.current = undefined; };
  }, []);
  const refreshMcp = () => { if (canUse('mcp')) mcpRefresh.current?.(); };
  const openDiagnostics = React.useCallback(() => { if (isCurrent() && latest.current.active) latest.current.navigate('diagnostics'); }, [isCurrent]);
  // Stable refs only publish on DOM mount/replacement, never on a reader render.
  const mcpRef = React.useMemo(() => toolHostRef(reader, setMcpHost), [reader]);
  const mcpContextRef = React.useMemo(() => toolHostRef(reader, setMcpContextHost), [reader]);
  const diagnosticsRef = React.useMemo(() => toolHostRef(reader, setDiagnosticsHost), [reader]);
  const operationsRef = React.useMemo(() => toolHostRef(reader, setOperationsHost), [reader]);
  const presentation: StudioReaderToolsPresentation = {
    mcpHost: isCurrent() && mcpHost && mcpHost.owner === reader ? mcpHost.node : null,
    mcpContextHost: isCurrent() && mcpContextHost && mcpContextHost.owner === reader ? mcpContextHost.node : null,
    diagnosticsHost: isCurrent() && diagnosticsHost && diagnosticsHost.owner === reader ? diagnosticsHost.node : null,
    operationsHost: isCurrent() && operationsHost && operationsHost.owner === reader ? operationsHost.node : null,
    operationsSection, selectOperationsSection,
    route: route === 'mcp' || route === 'diagnostics' || route === 'operations' ? route : undefined,
    isCurrent, canUse, openMcp, registerMcpRefresh, openDiagnostics,
  };
  const page = (tool: StudioReaderTool): React.JSX.Element => <div key={reader?.attachmentId ?? 'no-reader'}
    ref={tool === 'mcp' ? mcpRef : tool === 'operations' ? operationsRef : diagnosticsRef} data-reader-tools-host={tool}>
    {!reader ? <><p>Open a session to use {tool === 'mcp' ? 'MCP Operations' : tool === 'operations' ? 'Operations' : 'Reader diagnostics'}.</p>
      <button type="button" className="studio-drawer-button" onClick={() => navigate('sessions')}>Browse sessions</button></>
      : !active ? <p role="status">Reader tools are paused while Studio is inactive.</p> : null}
  </div>;
  const openOperationsConfiguration = (): void => { selectOperationsSection('configuration'); navigate('operations'); };
  return { presentation, mcp: page('mcp'), mcpContext: <div key={reader?.attachmentId} ref={mcpContextRef} />, refreshMcp,
    diagnostics: page('diagnostics'), operations: page('operations'),
    operationsNavigation: <OperationsNavigation section={operationsSection} onSectionChange={selectOperationsSection} idPrefix="studio-operations" />,
    openOperationsConfiguration };
}
