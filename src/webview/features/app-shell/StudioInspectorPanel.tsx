import React from 'react';
import { Info, X } from 'lucide-react';
import type { useStudioInspector } from './use-studio-inspector';

export type StudioInspector = ReturnType<typeof useStudioInspector>;

export function StudioInspectorPanel({ inspector, visible, hasReader, source, children, onClose }: {
  readonly inspector?: StudioInspector | undefined;
  readonly visible: boolean;
  readonly hasReader: boolean;
  readonly source?: string | undefined;
  readonly children: React.ReactNode;
  readonly onClose: () => void;
}): React.JSX.Element {
  const session = !hasReader || (inspector?.sessionSelected ?? true);
  return <aside id="sessions-workbench-detail" className="sessions-workbench-detail" aria-label="Inspector" hidden={!visible} inert={!visible}>
    <header className="sessions-workbench-inspector-heading">
      <div className="sessions-workbench-inspector-tabs jv-scroll-hover" ref={inspector?.setTabsHost}>
        {!hasReader ? <div className="detail-tabs jv-scroll-hover" role="tablist" aria-label="Detail views">
          {['Tree', 'Raw', 'Derived', 'Bytes', 'Lineage'].map(label => <button type="button" role="tab" aria-selected={false} disabled key={label}>{label}</button>)}
          <button type="button" className="is-active" role="tab" id="record-detail-views-tab-session" aria-selected={true} title="Session info"
            aria-controls="record-detail-views-panel-session" onClick={inspector?.selectSession}><Info size={14} aria-hidden />Session info</button>
        </div> : null}
      </div>
      <button type="button" className="icon-button" title="Close Inspector" aria-label="Close Inspector" onClick={onClose}><X size={16} aria-hidden="true" /></button>
    </header>
    <div className="sessions-workbench-record-content" hidden={session} inert={session}>
      <div className="studio-inspector-source">{hasReader ? `Record · ${source?.split('/').at(-1) ?? 'Attached reader'}` : 'Record unavailable'}</div>
      <div className="sessions-workbench-record-host" ref={inspector?.setRecordHost} />
      {!hasReader ? <div className="sessions-workbench-detail-empty">No reader is attached. Select a session to inspect its records.</div> : null}
    </div>
    {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the scrollable tabpanel needs a keyboard focus stop when its metadata has no interactive content. */}
    <div tabIndex={0} id="record-detail-views-panel-session" role="tabpanel" aria-labelledby="record-detail-views-tab-session"
      className="sessions-workbench-detail-content jv-scroll-pane" hidden={!session} inert={!session}>{children}</div>
  </aside>;
}
