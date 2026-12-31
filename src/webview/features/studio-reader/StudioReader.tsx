import React from 'react';
import { App, type AppProps } from '@webview/App';
import type { StudioReaderAttached } from '@shared/contracts/studio-reader';
import { createStudioReaderRuntime } from './runtime';

export function StudioReader({ attached, postMessage, onToggleSessions, sessionsVisible, leftPaneControls = 'sessions-workbench-left', active, dataActive, tools, registerQuery, detailWidthPreference, studioInspector, attachedQuery }: {
  readonly attached: StudioReaderAttached;
  readonly postMessage: (value: unknown) => void;
  readonly onToggleSessions: () => void;
  readonly sessionsVisible: boolean;
  readonly leftPaneControls?: 'sessions-workbench-left' | 'studio-drawer';
  readonly active: boolean;
  readonly dataActive: boolean;
  readonly tools: NonNullable<AppProps['studioTools']>;
  readonly registerQuery?: (open: () => void) => () => void;
  readonly attachedQuery?: AppProps['attachedQuery'];
  readonly detailWidthPreference?: AppProps['detailWidthPreference'];
  readonly studioInspector?: AppProps['studioInspector'];
}): React.JSX.Element {
  const latest = React.useRef({ onToggleSessions, sessionsVisible, active, dataActive, tools, postMessage, registerQuery });
  latest.current = { onToggleSessions, sessionsVisible, active, dataActive, tools, postMessage, registerQuery };
  const runtime = React.useMemo(() => createStudioReaderRuntime(attached, value => latest.current.postMessage(value), window, {
    get sessionsVisible() { return latest.current.sessionsVisible; },
    leftPaneControls, onToggleSessions: () => latest.current.onToggleSessions(),
    registerQuery: open => latest.current.registerQuery?.(open) ?? (() => {}),
  }, () => latest.current.active && latest.current.tools.isCurrent(),
  () => latest.current.dataActive ? 'reader' : latest.current.tools.route ?? 'paused'), [attached, leftPaneControls]);
  React.useEffect(() => () => runtime.dispose(), [runtime]);
  return <section className="studio-attached-reader" aria-label="Studio reader" data-rendered-source={attached.source.uri}
    data-attachment-id={attached.attachmentId}>
    <div className="studio-rendered-source" title={attached.source.uri}>Reading {attached.source.uri.split('/').at(-1) ?? attached.source.uri}</div>
    <App readerRuntime={runtime} readerActive={dataActive} studioTools={tools} detailWidthPreference={detailWidthPreference}
      studioInspector={studioInspector} attachedQuery={attachedQuery} />
  </section>;
}
