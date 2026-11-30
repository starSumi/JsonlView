import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RecordRef } from '@shared/types';
import type { WorkspaceState } from '@webview/state';
import { recordRefKey, sameRecordRef } from '@webview/record-identity';
import type { AppRuntime } from '@webview/runtime/app-runtime';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import { acceptedWaterfallScope } from './accepted-page';
import { pageWaterfallEligible } from './row-projection-policy';
import type { PageWaterfallProps, WaterfallInteractionState } from './PageWaterfall';
import { buildPageWaterfall, waterfallRefKey, type PageWaterfallModel, type WaterfallMode } from './waterfall-model';
import { normalizeWaterfallRange } from './waterfall-layout';
import { planWaterfallScroll, resolveVisibleWaterfallSpans, resolveWaterfallFocus, type WaterfallFocus, type WaterfallScrollIntent } from './waterfall-focus';
import type { WaterfallTableBinding, WaterfallTableObservation } from './use-waterfall-table';
import { useWaterfallPreference, type WaterfallPreferenceObserver } from './use-waterfall-preference';

export interface PageWaterfallBinding { readonly view: PageWaterfallProps; readonly table: WaterfallTableBinding }
interface Options {
  readonly state: WorkspaceState;
  readonly runtime: AppRuntime;
  readonly client: VsCodeMessageClient;
  readonly observeMessage: (observer: WaterfallPreferenceObserver) => () => void;
  readonly active: boolean;
  readonly datasetTableLens?: boolean;
  readonly getActionOwner?: () => object;
  readonly revealPending: boolean;
  readonly onEnterReading: () => void;
  readonly onInspect: (ref: RecordRef) => void;
}
const EMPTY_VISIBLE: ReadonlySet<string> = new Set();
const emptyInteraction = (modelKey: string): WaterfallInteractionState => ({ modelKey, committedBrush: null, draftBrush: null, viewport: null });

/** Page-local projection only. Data reads, selection and physical scrolling keep their existing owners. */
export function usePageWaterfall(options: Options): PageWaterfallBinding {
  const { state, runtime, client } = options;
  const [visible, setVisible] = useState(() => !document.hidden);
  useLayoutEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', update); return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const preference = useWaterfallPreference(runtime, client, options.active && visible, options.observeMessage);
  const [mode, setMode] = useState<WaterfallMode>('duration');
  const scope = useMemo(() => acceptedWaterfallScope({
    acceptedRowsRevision: state.acceptedRowsRevision, acceptedRowsIdentity: state.acceptedRowsIdentity, rows: state.rows, page: state.page,
    summary: state.summary?.snapshot.documentId === undefined ? undefined : {
      snapshot: { documentId: state.summary.snapshot.documentId, generation: state.summary.snapshot.generation,
        ...(state.summary.snapshot.epoch === undefined ? {} : { epoch: state.summary.snapshot.epoch }) },
      profileId: state.summary.profileId, profileVersion: state.summary.profileVersion, profileEpoch: state.summary.profileEpoch,
    },
  }, runtime.startupId), [state.acceptedRowsRevision,
    state.acceptedRowsIdentity, state.summary?.snapshot.documentId, state.summary?.snapshot.generation, state.summary?.snapshot.epoch,
    state.summary?.profileId, state.summary?.profileVersion, state.summary?.profileEpoch, state.rows, state.page, runtime.startupId]);
  const available = pageWaterfallEligible(state.summary?.profileId) && options.active && visible
    && state.activeTab === 'table' && state.invalidationReason === undefined
    && !state.pending.rows && !state.pending.profile && !state.pending.rebuild;
  const model = useMemo(() => {
    if (options.datasetTableLens || !preference.expanded || !available || !scope) return null;
    try { return buildPageWaterfall({ scope, rows: state.rows, requestedMode: mode }); }
    catch { return null; } // A malformed/stale bounded page cannot acquire an interactive owner.
  }, [options.datasetTableLens, preference.expanded, available, scope, state.rows, mode]);
  const revealPending = options.revealPending;
  const tableModel = revealPending ? null : model;
  const [interaction, setInteraction] = useState<WaterfallInteractionState>(() => emptyInteraction(''));
  const [observation, setObservation] = useState<WaterfallTableObservation | null>(null);
  const geometry = useRef<WaterfallTableObservation | null>(null);
  const [scrollIntent, setScrollIntent] = useState<WaterfallScrollIntent | null>(null);
  const nextIntent = useRef(0);
  const actionOwner = options.getActionOwner?.();
  const current = useRef<{ model: PageWaterfallModel | null; options: Options; focus: WaterfallFocus | null; actionOwner: object | undefined }>({ model, options, focus: null, actionOwner });
  const owned = interaction.modelKey === model?.modelKey ? interaction : emptyInteraction(model?.modelKey ?? '');
  const focus = useMemo(() => model ? resolveWaterfallFocus(model, owned.committedBrush) : null, [model, owned.committedBrush]);
  current.current = { model, options, focus, actionOwner };
  const visibleSpanIds = useMemo(() => model && observation ? resolveVisibleWaterfallSpans(model, observation) : EMPTY_VISIBLE, [model, observation]);

  useLayoutEffect(() => {
    current.current.model = revealPending ? null : model;
    setInteraction(emptyInteraction(model?.modelKey ?? '')); setObservation(null); geometry.current = null; setScrollIntent(null);
    return () => { if (current.current.model === model) current.current.model = null; };
  }, [model, revealPending]);
  useLayoutEffect(() => {
    // Only selection/model changes clear focus; a new brush must survive an older outside selection.
    const selectedFocus = current.current.focus;
    if (model && selectedFocus && state.selectedRef && selectedFocus.knownOutside.has(waterfallRefKey(model.scopeKey, state.selectedRef))) {
      setInteraction(value => value.modelKey === model.modelKey ? { ...value, committedBrush: null, draftBrush: null } : value);
    }
  }, [state.selectedRef, model]);

  const valid = () => model !== null && current.current.model === model && current.current.options.active
    && !current.current.options.datasetTableLens && !document.hidden
    && current.current.options.getActionOwner?.() === actionOwner
    && !client.hasPending('rows') && !client.hasPending('profile') && !client.hasPending('rebuild')
    && !current.current.options.revealPending
    && model.scope.documentId === client.session.documentId && model.scope.generation === client.session.generation
    && model.scope.snapshotEpoch === client.session.epoch;
  const issue = (targetRef: RecordRef, align: 'start' | 'center', reason: WaterfallScrollIntent['reason']) => {
    if (!valid() || nextIntent.current >= Number.MAX_SAFE_INTEGER) return;
    setScrollIntent({ id: ++nextIntent.current, scopeKey: model!.scopeKey, modelKey: model!.modelKey, targetRef, align, behavior: 'auto', reason });
  };
  const onVisibleRowsChange = useCallback((next: WaterfallTableObservation) => {
    const activeModel = current.current.model;
    const latest = current.current.options;
    const session = latest.client.session;
    if (!activeModel || latest.datasetTableLens || latest.revealPending || next.scopeKey !== activeModel.scopeKey
      || latest.getActionOwner?.() !== current.current.actionOwner
      || latest.client.hasPending('rows') || latest.client.hasPending('profile') || latest.client.hasPending('rebuild')
      || activeModel.scope.documentId !== session.documentId || activeModel.scope.generation !== session.generation
      || activeModel.scope.snapshotEpoch !== session.epoch) return;
    geometry.current = next;
    setObservation(previous => previous?.scopeKey === next.scopeKey && previous.refs.length === next.refs.length
      && previous.refs.every((ref, index) => sameRecordRef(ref, next.refs[index])) ? previous : next);
  }, []);
  const onUserInput = useCallback(() => { setScrollIntent(null); }, []);
  return {
    view: { model, expanded: preference.expanded, onExpandedChange: preference.onExpandedChange,
      interaction: owned, canInteract: model !== null && !options.revealPending, visibleSpanIds,
      ...(state.selectedRef ? { selectedRef: state.selectedRef } : {}),
      ...(preference.preferenceNotice ? { preferenceNotice: preference.preferenceNotice } : {}),
      onModeChange: next => { if (valid() && model!.capabilities[next]?.available) setMode(next); },
      onBrush: (brush, phase) => {
        if (!valid() || (brush !== null && brush.modelKey !== model!.modelKey)) return;
        const range = brush === null ? null : normalizeWaterfallRange(brush.range, model!.domain);
        if (brush !== null && range === null) return;
        const next = range === null ? null : { modelKey: model!.modelKey, range };
        if (phase === 'cancel') { setInteraction(value => ({ ...value, draftBrush: null })); return; }
        if (phase === 'draft') { setInteraction(value => ({ ...value, draftBrush: next })); return; }
        setInteraction(value => ({ ...value, modelKey: model!.modelKey, draftBrush: null, committedBrush: next }));
        setScrollIntent(null);
        const committed = resolveWaterfallFocus(model!, next);
        if (!committed || committed.inside.size === 0) return;
        current.current.options.onEnterReading();
        const latest = geometry.current;
        const plan = latest ? planWaterfallScroll(model!, current.current.options.state.rows, committed, latest.geometry) : null;
        const firstHit = model!.nodes.find(node => committed.inside.has(waterfallRefKey(model!.scopeKey, node.ref)));
        if (firstHit) issue(plan?.targetRef ?? firstHit.ref, plan?.align ?? 'start', 'brush-commit');
      },
      onCursorChange: (key, id) => {
        if (valid() && key === model!.modelKey && (id === undefined || model!.spans.some(span => span.id === id))) {
          setInteraction(value => { const { chartCursorSpanId: _previous, ...rest } = value;
            return id === undefined ? rest : { ...rest, chartCursorSpanId: id }; });
        }
      },
      onActivateRecord: (key, ref) => {
        if (!valid() || key !== model!.modelKey || !model!.nodes.some(node => recordRefKey(node.ref) === recordRefKey(ref))) return;
        setInteraction(value => ({ ...value, committedBrush: null, draftBrush: null }));
        current.current.options.onEnterReading(); issue(ref, 'center', 'chart-record-activation');
        current.current.options.onInspect(ref);
      } },
    table: { model: tableModel, scopeKey: tableModel?.scopeKey, modelKey: tableModel?.modelKey, focus: tableModel ? focus : null,
      scrollIntent: tableModel && scrollIntent?.modelKey === tableModel.modelKey ? scrollIntent : null, onVisibleRowsChange, onUserInput },
  };
}
