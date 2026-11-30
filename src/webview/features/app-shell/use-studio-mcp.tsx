import React from 'react';
import type { ExtensionMessage } from '@shared/types';
import type { OpsSnapshot } from '@shared/contracts/mcp-ops';
import { studioMcpIsObservation, type StudioMcpAccess, type StudioMcpRequest } from '@shared/contracts/studio-mcp';
import type { VsCodeMessageClient } from '../../protocol-client';
import type { ActiveAppDrawer } from './app-shell-state';
import type { StudioMcpUi } from './StudioMcp';
import { StudioMcpObservation } from './studio-mcp-observation';

const outcomes = {
  accepted: 'Host action completed.', cancelled: 'Host action cancelled.', denied: 'Access denied. Review the configured source and workspace trust.',
  busy: 'Another Host action is pending.', failed: 'Host action failed. Revoke and check the source before granting again.',
  copied: 'Sanitized diagnostics copied (up to 64 KiB).', unavailable: 'Source or Host observation unavailable. Revoke and review the configured source.',
  evicted: 'The selected event was evicted from memory.', resync: 'Observation revision changed. A full snapshot was loaded; select the event again.',
} as const;

/** Shares the existing reader client. It never owns source, query or detail state. */
export function useStudioMcp(client: VsCodeMessageClient, activeDrawer: string,
  summary: { documentId: string; generation: string; epoch?: number } | undefined,
  setActiveDrawer: React.Dispatch<React.SetStateAction<ActiveAppDrawer>>, admit?: () => boolean) {
  const [snapshot, setSnapshot] = React.useState<OpsSnapshot>();
  const [access, setAccess] = React.useState<StudioMcpAccess>();
  const [status, setStatus] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const [visible, setVisible] = React.useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  React.useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const [detail, setDetail] = React.useState<StudioMcpUi['detail']>();
  const owned = React.useRef(new Map<string, StudioMcpRequest>());
  const diagnosticsOpen = activeDrawer === 'mcp';
  const admission = React.useRef(admit);
  admission.current = admit;
  const requestsEnabled = diagnosticsOpen && visible && summary?.epoch !== undefined && (admit?.() ?? true);
  const canRequest = React.useRef(false);
  canRequest.current = requestsEnabled;
  const key = summary === undefined ? '' : `${summary.documentId}\u0000${summary.generation}\u0000${summary.epoch ?? ''}`;
  const lifecycleKey = React.useRef(key);
  const cancel = React.useCallback((lane: 'mcp-observation' | 'mcp-action') => {
    for (const id of client.cancel(lane)) owned.current.delete(id);
  }, [client]);
  const request = React.useCallback((payload: StudioMcpRequest) => {
    if (!canRequest.current || !(admission.current?.() ?? true)) return;
    const observation = studioMcpIsObservation(payload);
    // Observation refresh cannot cancel a pending native grant confirmation.
    if (!observation && client.hasPending('mcp-action')) {
      if (payload.action !== 'revoke') return;
      cancel('mcp-action');
    }
    if (observation) cancel('mcp-observation');
    const pending = client.send('STUDIO_MCP_REQUEST', payload);
    owned.current.set(pending.id, payload);
    if (!observation) { setBusy(true); setStatus('Waiting for the Host action…'); }
  }, [client, cancel]);
  const observation = React.useMemo(() => new StudioMcpObservation(
    () => request({ version: 1, action: 'snapshot' }), () => cancel('mcp-observation')), [request, cancel]);
  React.useEffect(() => {
    const identityChanged = lifecycleKey.current !== key;
    lifecycleKey.current = key;
    if (identityChanged) {
      setSnapshot(undefined); setAccess(undefined); setDetail(undefined); setStatus(undefined); setBusy(false);
    }
    return () => {
      if (lifecycleKey.current !== key) return;
      cancel('mcp-observation'); cancel('mcp-action'); owned.current.clear();
    };
  }, [key, cancel]);
  React.useEffect(() => {
    observation.setContext(key, requestsEnabled);
    return () => observation.dispose();
  }, [requestsEnabled, key, observation]);
  const receive = (message: ExtensionMessage): boolean => {
    if (message.type === 'STUDIO_MCP_CHANGED') {
      if (canRequest.current) observation.invalidate(message.payload);
      return true;
    }
    if (message.type === 'OPEN_STUDIO_MCP') {
      setActiveDrawer('mcp');
      if (diagnosticsOpen) request({ version: 1, action: 'refresh' });
      return true;
    }
    const pending = owned.current.get(message.requestId);
    if (pending === undefined) return false;
    if (message.type !== 'STUDIO_MCP_RESULT' && message.type !== 'ERROR') return false;
    owned.current.delete(message.requestId);
    if (!studioMcpIsObservation(pending)) setBusy(false);
    if (message.type === 'ERROR') { observation.failed(); setStatus('MCP action was refused for this editor lifecycle. Refresh observation before retrying.'); return true; }
    const reply = message.payload;
    observation.acceptSnapshot(reply.snapshot);
    setAccess(previous => previous !== undefined && previous.revision > reply.access.revision ? previous : reply.access);
    setSnapshot(previous => previous !== undefined && previous.revision > reply.snapshot.revision ? previous : reply.snapshot);
    setDetail(previous => reply.action === 'detail' ? { localEventId: reply.localEventId, event: reply.event }
      : previous?.event !== null && previous?.event !== undefined && !reply.snapshot.recentEvents.some(event => event.localEventId === previous.localEventId)
        ? { localEventId: previous.localEventId, event: null } : previous);
    if (reply.action !== 'snapshot' || !client.hasPending('mcp-action')) setStatus(reply.action === 'snapshot' || reply.action === 'refresh'
      ? `Observation: ${reply.snapshot.availability} · ${reply.snapshot.runtimeState}.` : outcomes[reply.outcome]);
    return true;
  };
  const ui: StudioMcpUi = { snapshot, access, status, busy, detail, request };
  return { ui, receive };
}
