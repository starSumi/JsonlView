import React from 'react';
import { OperationsConsole, OperationsNavigation, projectOperationsReader, useOperationsConfiguration,
  type OperationsConfigurationTransport, type OperationsTab } from '@features/operations-console';
import type { StudioReaderToolsPresentation } from '@features/studio-reader/presentation';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import { canReadSnapshot, type WorkspaceState } from '@webview/state';
import type { ActiveAppDrawer } from './app-shell-state';
import type { StudioWorkspaceRoute } from './studio-workspace-state';

/** Reader-bound shell composition; feature and protocol owners retain execution. */
export function useReaderOperations(options: {
  readonly workspace: WorkspaceState;
  readonly currentState: React.RefObject<WorkspaceState>;
  readonly client: VsCodeMessageClient;
  readonly embedded: boolean;
  readonly dataEnabled: boolean;
  readonly route: StudioWorkspaceRoute | null;
  readonly tools: StudioReaderToolsPresentation | undefined;
  readonly readable: () => boolean;
  readonly openDrawer: (drawer: ActiveAppDrawer) => void;
}) {
  const [nativeSection, setNativeSection] = React.useState<OperationsTab>('overview');
  const active = options.embedded ? options.tools?.canUse('operations') === true
    : options.dataEnabled && options.route === 'operations';
  const latest = React.useRef({ ...options, active });
  latest.current = { ...options, active };
  const transport = React.useMemo<OperationsConfigurationTransport>(() => ({
    getIdentity: () => {
      const live = latest.current;
      const summary = live.currentState.current.summary;
      const identity = live.client.session;
      if (!live.active || !live.readable() || !summary || (live.embedded && !live.tools?.isCurrent())
        || summary.snapshot.documentId !== identity.documentId || summary.snapshot.generation !== identity.generation
        || summary.snapshot.epoch !== identity.epoch) return undefined;
      return identity;
    },
    read: payload => latest.current.client.send('GET_OPERATIONS_CONFIGURATION', payload),
    cancel: requestId => { latest.current.client.cancelRequest(requestId); },
  }), []);
  const identity = options.workspace.summary && canReadSnapshot(options.workspace.invalidationReason)
    && (!options.embedded || options.tools?.isCurrent()) ? options.workspace.summary.snapshot : undefined;
  const configuration = useOperationsConfiguration({ transport, identity, active });
  const section = options.tools?.operationsSection ?? nativeSection;
  const selectSection = options.tools?.selectOperationsSection ?? setNativeSection;
  const prefix = options.embedded ? 'studio-operations' : 'native-operations';
  const openDiagnostics = (): void => {
    const live = latest.current;
    if (!live.active || !live.readable()) return;
    if (live.embedded) { if (live.tools?.isCurrent()) live.tools.openDiagnostics?.(); }
    else live.openDrawer('diagnostics');
  };
  return {
    receive: configuration.receive,
    navigation: <OperationsNavigation section={section} onSectionChange={selectSection} idPrefix={prefix} />,
    content: <OperationsConsole section={section} reader={projectOperationsReader(identity && active ? options.workspace : undefined)}
      configuration={configuration.configuration} onRefreshConfiguration={identity && active ? configuration.refresh : undefined}
      onCancelConfiguration={configuration.cancel} idPrefix={prefix} actions={identity && active ? { onOpenDiagnostics: openDiagnostics } : undefined} />,
    openConfiguration: (): void => { selectSection('configuration'); options.openDrawer('operations'); },
  };
}
