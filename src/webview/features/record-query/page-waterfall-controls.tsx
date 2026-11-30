import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { recordRefKey } from '@webview/record-identity';
import type { PageWaterfallProps } from './PageWaterfall';
import { normalizeWaterfallRange } from './waterfall-layout';
import type { PageWaterfallModel } from './waterfall-model';
import {
  moveWaterfallCursor, waterfallAxisLabel, waterfallCursor, waterfallSpanDescription, waterfallSpanLabel,
  WATERFALL_MODE_LABELS,
} from './waterfall-presentation';

interface ControlsProps {
  readonly props: PageWaterfallProps;
  readonly model: PageWaterfallModel;
  readonly candidates: readonly string[];
  readonly onClearCandidates: () => void;
}

export function WaterfallModeControls({ props, model }: Pick<ControlsProps, 'props' | 'model'>) {
  const name = useId();
  return <fieldset className="waterfall-modes" disabled={!props.canInteract}>
    <legend className="visually-hidden">Overview mode</legend>
    {(['sequence', 'actual', 'duration'] as const).map((mode) => <label key={mode}
      title={model.capabilities[mode].available ? WATERFALL_MODE_LABELS[mode]
        : mode === 'actual' ? 'No located source time on this page' : 'No positive source interval on this page'}>
      <input type="radio" name={name} value={mode} checked={model.effectiveMode === mode}
        disabled={!model.capabilities[mode].available} onChange={() => props.onModeChange(mode)} />
      <span>{WATERFALL_MODE_LABELS[mode]}</span>
    </label>)}
  </fieldset>;
}

export function WaterfallCursorControls({ props, model, candidates, onClearCandidates }: ControlsProps) {
  const options = candidates.length > 1 ? model.spans.filter((span) => candidates.includes(span.id)) : model.spans;
  const resolved = waterfallCursor(model, props.interaction.chartCursorSpanId, props.selectedRef);
  const cursor = options.find((span) => span.id === resolved?.id);
  const cursorId = cursor?.id ?? '';
  const change = (id: string | undefined) => { if (props.canInteract) props.onCursorChange(model.modelKey, id); };
  const shift = (direction: number | 'first' | 'last') => change(moveWaterfallCursor({ spans: options }, cursor?.id, direction));
  const keys = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1
      : event.key === 'Home' ? 'first' : event.key === 'End' ? 'last' : null;
    if (direction === null || !props.canInteract || event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    event.stopPropagation();
    shift(direction);
  };
  return <fieldset className="waterfall-cursor-controls" aria-label="Chart record" onKeyDown={keys}>
    <button type="button" aria-label="Previous chart record" disabled={!props.canInteract || cursor === undefined || options[0]?.id === cursor.id} onClick={() => shift(-1)}>‹</button>
    <label><span className="visually-hidden">{candidates.length > 1 ? 'Overlapping chart records' : 'Chart record'}</span>
      <select value={cursorId} disabled={!props.canInteract || options.length === 0} onChange={(event) => change(event.currentTarget.value || undefined)}>
        {cursorId === '' ? <option value="">Choose a record</option> : null}
        {options.map((span) => <option key={span.id} value={span.id}>{waterfallSpanLabel(span)}</option>)}
      </select></label>
    <button type="button" aria-label="Next chart record" disabled={!props.canInteract || cursor === undefined || options.at(-1)?.id === cursor.id} onClick={() => shift(1)}>›</button>
    <button type="button" disabled={!props.canInteract || cursor === undefined}
      onClick={() => { if (cursor !== undefined && props.canInteract) props.onActivateRecord(model.modelKey, cursor.primaryRef); }}>
      {cursor?.partnerRef === undefined ? 'Inspect record' : 'Inspect call'}</button>
    {cursor?.partnerRef === undefined ? null : <button type="button" disabled={!props.canInteract}
      onClick={() => { if (cursor.partnerRef !== undefined && props.canInteract) props.onActivateRecord(model.modelKey, cursor.partnerRef); }}>Inspect result</button>}
    {candidates.length > 1 ? <><span>{candidates.length} overlapping records</span>
      <button type="button" disabled={!props.canInteract} onClick={onClearCandidates}>All chart records</button></> : null}
    {cursor === undefined ? null : <span className="waterfall-cursor-description" title={waterfallSpanDescription(cursor)}>{waterfallSpanDescription(cursor)}</span>}
  </fieldset>;
}

export function WaterfallRangeControls({ props, model }: Pick<ControlsProps, 'props' | 'model'>) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const input = props.interaction.draftBrush ?? props.interaction.committedBrush;
  const range = input?.modelKey === model.modelKey ? normalizeWaterfallRange(input.range, model.domain) ?? model.domain : model.domain;
  const change = (part: 'start' | 'end', value: number) => {
    if (!props.canInteract || !Number.isFinite(value)) return;
    const next = part === 'start' ? { start: Math.max(model.domain.start, Math.min(value, range.end)), end: range.end }
      : { start: range.start, end: Math.min(model.domain.end, Math.max(value, range.start)) };
    props.onBrush({ modelKey: model.modelKey, range: next }, 'draft');
  };
  const cancel = () => { props.onBrush({ modelKey: model.modelKey, range }, 'cancel'); setOpen(false); toggle.current?.focus(); };
  const keys = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault(); event.stopPropagation(); cancel();
  };
  return <fieldset className="waterfall-range-controls" aria-label="Chart range" onKeyDown={keys}>
    <button type="button" ref={toggle} aria-expanded={open} aria-controls={id} disabled={!props.canInteract}
      onClick={() => { if (open) cancel(); else setOpen(true); }}>Select range</button>
    <button type="button" disabled={!props.canInteract || (props.interaction.committedBrush === null && props.interaction.draftBrush === null)}
      onClick={() => props.onBrush(null, 'commit')}>Clear focus</button>
    {!open ? null : <div id={id} className="waterfall-range-editor">
      <label>Range start<input type="range" min={model.domain.start} max={range.end} step="any" value={range.start}
        disabled={!props.canInteract} aria-valuetext={waterfallAxisLabel(range.start, model.effectiveMode)} onChange={(event) => change('start', event.currentTarget.valueAsNumber)} /></label>
      <label>Range end<input type="range" min={range.start} max={model.domain.end} step="any" value={range.end}
        disabled={!props.canInteract} aria-valuetext={waterfallAxisLabel(range.end, model.effectiveMode)} onChange={(event) => change('end', event.currentTarget.valueAsNumber)} /></label>
      <output>{waterfallAxisLabel(range.start, model.effectiveMode)} to {waterfallAxisLabel(range.end, model.effectiveMode)}</output>
      <button type="button" disabled={!props.canInteract} onClick={() => { props.onBrush({ modelKey: model.modelKey, range }, 'commit'); setOpen(false); toggle.current?.focus(); }}>Apply range</button>
      <button type="button" disabled={!props.canInteract} onClick={cancel}>Cancel range</button>
    </div>}
  </fieldset>;
}

export function WaterfallUnlocatedControls({ props, model }: Pick<ControlsProps, 'props' | 'model'>) {
  const [choice, setChoice] = useState('');
  const unplaced = new Set(model.unplacedRefs.map(recordRefKey));
  const unknown = model.nodes.filter((node) => unplaced.has(recordRefKey(node.ref)));
  const current = unknown.find((node) => recordRefKey(node.ref) === (props.selectedRef === undefined ? '' : recordRefKey(props.selectedRef)));
  const selected = unknown.find((node) => node.occurrenceId === choice) ?? current ?? unknown[0];
  if (unknown.length === 0) return null;
  return <fieldset className="waterfall-unlocated" aria-label="Unlocated records">
    <span>{unknown.length} records have no position in this mode</span>
    {current === undefined ? null : <span>Selected record has no recorded position.</span>}
    <label><span className="visually-hidden">Unlocated record</span><select value={selected?.occurrenceId ?? ''} disabled={!props.canInteract}
      onChange={(event) => setChoice(event.currentTarget.value)}>{unknown.map((node) =>
      <option key={node.occurrenceId} value={node.occurrenceId}>#{node.ref.ordinal} · {node.label.slice(0, 120)}</option>)}</select></label>
    <button type="button" disabled={!props.canInteract || selected === undefined}
      onClick={() => { if (selected !== undefined && props.canInteract) props.onActivateRecord(model.modelKey, selected.ref); }}>Inspect unlocated record</button>
    <button type="button" disabled={!props.canInteract} onClick={() => props.onModeChange('sequence')}>Show in sequence</button>
  </fieldset>;
}
