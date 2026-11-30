import { useEffect, useId, useRef, useState } from 'react';
import type { RecordRef } from '@shared/types';
import { recordRefKey } from '@webview/record-identity';
import type { WaterfallBrush } from './waterfall-focus';
import { resolveWaterfallFocus } from './waterfall-focus';
import type { PageWaterfallModel, WaterfallDomainRange, WaterfallMode } from './waterfall-model';
import { WaterfallCursorControls, WaterfallModeControls, WaterfallRangeControls, WaterfallUnlocatedControls } from './page-waterfall-controls';
import { WaterfallPlot } from './page-waterfall-plot';
import { sameWaterfallRef, waterfallCursor, waterfallSpanLabel, WATERFALL_MODE_LABELS } from './waterfall-presentation';
import { controlledWaterfallActions, type WaterfallViewLease } from './waterfall-actions';

/** The App hook owns these values; this view never duplicates brush/zoom state. */
export interface WaterfallInteractionState {
  readonly modelKey: string;
  readonly committedBrush: WaterfallBrush | null;
  readonly draftBrush: WaterfallBrush | null;
  readonly viewport: WaterfallDomainRange | null;
  readonly chartCursorSpanId?: string;
}

export interface PageWaterfallProps {
  readonly model: PageWaterfallModel | null;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly interaction: WaterfallInteractionState;
  readonly canInteract: boolean;
  readonly selectedRef?: RecordRef;
  readonly visibleSpanIds: ReadonlySet<string>;
  readonly preferenceNotice?: string;
  readonly onModeChange: (mode: WaterfallMode) => void;
  readonly onBrush: (brush: WaterfallBrush | null, phase: 'draft' | 'commit' | 'cancel') => void;
  readonly onCursorChange: (modelKey: string, spanId: string | undefined) => void;
  readonly onActivateRecord: (modelKey: string, ref: RecordRef) => void;
}

/** Collapsed never reads model, builds a model or mounts the measuring/plot subtree. */
export function PageWaterfall(props: PageWaterfallProps) {
  const id = useId();
  return <section className={`page-waterfall${props.expanded ? '' : ' is-collapsed'}`} aria-label="Current page overview" data-expanded={props.expanded}>
    <div className="waterfall-heading">
      <button type="button" className="waterfall-expand" aria-expanded={props.expanded} aria-controls={id}
        onClick={() => props.onExpandedChange(!props.expanded)}>
        <span aria-hidden="true">{props.expanded ? '⌄' : '›'}</span> Page overview
      </button>
      <span className="waterfall-preference-notice" role="status" title={props.preferenceNotice}>{props.preferenceNotice}</span>
      {!props.expanded ? null : <span className="waterfall-scope-note">Current query page · source records stay unchanged</span>}
    </div>
    {!props.expanded ? null : <div id={id} className="waterfall-body jv-scroll-pane">
      {props.model === null || props.interaction.modelKey !== props.model.modelKey
        ? <p className="waterfall-status">Overview is waiting for an accepted, active page.</p>
        : <ExpandedWaterfall key={props.model.modelKey} props={props} model={props.model} />}
    </div>}
  </section>;
}

function ExpandedWaterfall({ props: input, model }: { readonly props: PageWaterfallProps; readonly model: PageWaterfallModel }) {
  const lease = useRef<WaterfallViewLease>({ current: input });
  lease.current.current = input;
  useEffect(() => { lease.current.current = input; return () => { lease.current.current = null; }; }, [input]);
  const props = controlledWaterfallActions(input, lease.current, model.modelKey);
  const [candidates, setCandidates] = useState<readonly string[]>([]);
  const cursor = waterfallCursor(model, props.interaction.chartCursorSpanId, props.selectedRef);
  const focus = resolveWaterfallFocus(model, props.interaction.committedBrush);
  const selectionOutside = props.selectedRef !== undefined && !model.nodes.some((node) => sameWaterfallRef(node.ref, props.selectedRef));
  const issueOccurrences = new Map<string, number>();
  const status = `${focus === null ? 'No range focus' : `${focus.inside.size} rows in range; ${focus.unknown.size} unknown`}.
    ${cursor === undefined ? 'No chart record' : `Chart cursor: ${waterfallSpanLabel(cursor)}`}`;
  if (model.nodes.length === 0) return <p className="waterfall-status">No records on the current page.</p>;
  return <>
    <div className="waterfall-toolbar"><WaterfallModeControls props={props} model={model} /><WaterfallRangeControls props={props} model={model} /></div>
    <div className="waterfall-coverage">{model.coverage.totalRows} rows · {model.coverage.timeLocatedRows} with recorded time · {model.coverage.durationWithoutAnchorRows} unanchored durations
      {model.requestedMode === model.effectiveMode ? null : <span> · {WATERFALL_MODE_LABELS[model.requestedMode]} unavailable; showing {WATERFALL_MODE_LABELS[model.effectiveMode]}</span>}
    </div>
    <WaterfallPlot props={props} model={model} onCandidates={setCandidates} />
    <WaterfallCursorControls props={props} model={model} candidates={candidates} onClearCandidates={() => setCandidates([])} />
    <WaterfallUnlocatedControls props={props} model={model} />
    <div className="waterfall-notes">
      <span>{model.effectiveMode === 'sequence' ? 'Sequence uses the current displayed row order.'
        : model.effectiveMode === 'duration' ? 'Gaps are compressed; overlaps are retained. This is not summed execution time.'
          : 'Recorded clocks may differ across machines. Event points do not prove execution intervals.'}</span>
      {model.coverage.pairedGroups === 0 ? null : <span>Call/result gaps can include queueing, transport and recording overhead.</span>}
      {model.issues.length === 0 ? null : <details><summary>{model.issues.length} timing observations</summary>
        <ul className="waterfall-issues jv-scroll-pane">{model.issues.map((issue) => {
          const identity = JSON.stringify([issue.code, issue.refs.map(recordRefKey)]);
          const occurrence = issueOccurrences.get(identity) ?? 0;
          issueOccurrences.set(identity, occurrence + 1);
          return <li key={JSON.stringify([identity, occurrence])}>
            {issue.code}: {issue.refs.map((ref) => `#${ref.ordinal}`).join(', ')}
          </li>;
        })}</ul></details>}
      {selectionOutside ? <span>Selected detail is outside the current page.</span> : null}
      {!props.canInteract ? <span>Overview interactions are paused.</span> : null}
    </div>
    <span className="visually-hidden" aria-live="polite" aria-atomic="true">{status}</span>
  </>;
}
