import React from 'react';
import { confirmsStudioReader, isStudioReaderEnvelope, sameStudioReaderAddress, type StudioReaderAttached, type StudioReaderShown } from '@shared/contracts/studio-reader';
import type { StudioReaderTool, StudioReaderToolsPresentation } from '@features/studio-reader/presentation';
import type { StudioWorkspaceRoute } from './studio-workspace-state';
import { OperationsNavigation, type OperationsTab } from '@features/operations-console';

export function useEmbeddedStudioReader(attachmentGeneration: string | undefined, onShow: () => void) {
  const [attachedSession, setAttachedSession] = React.useState<StudioReaderAttached>();
  const [confirmedSession, setConfirmedSession] = React.useState<StudioReaderShown>();
  const attachedAddress = React.useRef<StudioReaderAttached | undefined>(undefined);
  const attachedRevision = React.useRef(0);
  const clearAttachedSession = React.useCallback(() => {
    attachedAddress.current = undefined;
    setAttachedSession(undefined);
    setConfirmedSession(undefined);
  }, []);
  const showAttachedSession = React.useEffectEvent(onShow);

  React.useEffect(() => {
    if (attachmentGeneration === undefined) return;
    const receive = ({ data }: MessageEvent<unknown>): void => {
      if (!isStudioReaderEnvelope(data) || data.generation !== attachmentGeneration) return;
      if (data.type === 'STUDIO_READER_ATTACHED' && data.navigationRevision > attachedRevision.current) {
        attachedRevision.current = data.navigationRevision;
        attachedAddress.current = data;
        setAttachedSession(data);
        showAttachedSession();
      } else if (data.type === 'STUDIO_READER_SHOWN') {
        const attached = attachedAddress.current;
        if (attached !== undefined && data.navigationRevision === attachedRevision.current && confirmsStudioReader(data, attached)) {
          setConfirmedSession(data);
        }
      } else if (data.type === 'STUDIO_READER_RETIRED') {
        attachedRevision.current = Math.max(attachedRevision.current, data.navigationRevision);
        if (attachedAddress.current && sameStudioReaderAddress(attachedAddress.current, data)) {
          attachedAddress.current = undefined;
          setAttachedSession(undefined);
        }
        if (data.reason !== 'superseded') {
          setConfirmedSession(current => current && sameStudioReaderAddress(current, data) ? undefined : current);
        }
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [attachmentGeneration]);

  return { attachedSession, attachedAddress, currentSession: confirmedSession?.selected, clearAttachedSession };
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
