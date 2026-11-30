import { useLayoutEffect, useMemo, useRef } from 'react';
import type { ColumnSpec, ExtensionMessage, RowFilter } from '@shared/types';
import type { WorkspaceState } from '@webview/state';
import type { WorkspaceAction } from '@webview/state';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import type { DatasetColumnOverviewProps } from '@widgets/insights-panel';
import type { DatasetTableControlsProps } from './DatasetTableControls';
import type { RowQueryController } from './row-query-controller';
import type { PageWaterfallProps } from './PageWaterfall';
import { datasetColumnSetKey, datasetTableColumns, datasetTableDistributions, datasetTableEligible,
  datasetTablePageIdentity, datasetTableSummary, exactDatasetCategoryFilter } from './dataset-table';

export interface DatasetTableLens {
  ownerKey: object;
  eligible: boolean;
  enabled: boolean;
  disabled: boolean;
  onEnabledChange: (enabled: boolean) => boolean;
  retireForMessage: (message: ExtensionMessage) => boolean;
}

/** The accepted Profile is the sole presentation choice; Generic keeps its legacy entry. */
export function useDatasetTableLens(state: WorkspaceState, readerKey: string,
  dispatch: (action: WorkspaceAction) => void, intent: { current: boolean }): DatasetTableLens {
  const eligible = datasetTableEligible(state);
  const summary = state.summary;
  const owner = eligible ? JSON.stringify([readerKey, summary?.snapshot.documentId, summary?.snapshot.generation,
    summary?.snapshot.epoch, summary?.profileId, summary?.profileVersion, summary?.profileEpoch]) : undefined;
  const ownerKey = useMemo(() => ({ owner }), [owner]);
  const readerOwner = useRef({ readerKey, ready: true });
  if (readerOwner.current.readerKey !== readerKey) readerOwner.current = { readerKey, ready: false };
  const enabled = readerOwner.current.ready && summary?.profileId === 'dataset';
  const disabled = !eligible || !readerOwner.current.ready || state.invalidationReason !== undefined || Boolean(state.pending.profile || state.pending.rebuild);
  const current = useRef({ ownerKey, disabled, enabled });
  current.current = { ownerKey, disabled, enabled };
  useLayoutEffect(() => {
    if (readerOwner.current.readerKey === readerKey && !readerOwner.current.ready) {
      intent.current = false;
      dispatch({ type: 'SET_DISPLAY_MODE', mode: 'table' });
    }
  }, [readerKey, dispatch, intent]);
  return { ownerKey, eligible, enabled, disabled,
    retireForMessage: message => {
      if (message.type !== 'OPENED' && message.type !== 'PROFILE_CHANGED') return false;
      if (message.type === 'OPENED') readerOwner.current.ready = true;
      const live = current.current;
      // Retire captured page actions synchronously, before the accepted summary commits.
      live.disabled = true;
      intent.current = false;
      const leaving = live.enabled && message.payload.profileId !== 'dataset';
      if (leaving) dispatch({ type: 'SET_DISPLAY_MODE', mode: 'table' });
      return leaving;
    },
    onEnabledChange: next => {
      if (owner === undefined || current.current.ownerKey !== ownerKey || current.current.disabled) return false;
      return next !== current.current.enabled;
    } };
}

type DisclosurePreference = Pick<PageWaterfallProps, 'expanded' | 'onExpandedChange' | 'preferenceNotice'>;
interface Options {
  state: WorkspaceState;
  readerKey: string;
  enabled: boolean;
  preference: DisclosurePreference;
  columns: readonly ColumnSpec[];
  filterColumns: readonly ColumnSpec[];
  getActionOwner: () => object;
  canInteract: () => boolean;
  onFilter: (filter: RowFilter) => void;
  onOpenInsights: () => void;
}

/** Accepted-page observations and callbacks share one retiring page owner. No reads or persistence. */
export function useDatasetTableOverview(options: Options): DatasetColumnOverviewProps | undefined {
  const { state, readerKey, columns, filterColumns } = options;
  const columnSetKey = datasetColumnSetKey(columns);
  const identity = options.enabled ? datasetTablePageIdentity(state, readerKey, columnSetKey) : undefined;
  const expanded = identity !== undefined && options.preference.expanded;
  const summary = useMemo(() => identity === undefined || !expanded ? undefined : datasetTableSummary(state), [identity, expanded, state]);
  const { rows, page } = state;
  // Header observations survive disclosure; expanded cards reuse the same accepted-page analysis.
  const analysis = useMemo(() => identity === undefined ? undefined : datasetTableColumns({ rows, page }, columns),
    [identity, rows, page, columns]);
  const distributions = useMemo(() => analysis === undefined ? undefined : datasetTableDistributions(analysis, filterColumns),
    [analysis, filterColumns]);
  const admitted = identity !== undefined && options.canInteract();
  const actionOwner = options.getActionOwner();
  const current = useRef({ identity, options, expanded, admitted, actionOwner, owner: undefined as object | undefined });
  const previous = current.current;
  // Reopening the same page acquires a fresh observation owner; retired callbacks stay retired.
  const owner = previous.owner !== undefined && previous.identity === identity
    && previous.expanded === expanded && previous.admitted === admitted && previous.actionOwner === actionOwner ? previous.owner : {};
  current.current = { identity, options, expanded, admitted, actionOwner, owner };
  if (identity === undefined) return undefined;
  const retire = () => { if (current.current.owner === owner) current.current.owner = undefined; };
  const valid = () => {
    const live = current.current;
    if (live.owner !== owner || live.identity !== identity) return false;
    if (live.options.getActionOwner() !== actionOwner || !admitted || !live.options.canInteract()) { retire(); return false; }
    return true;
  };
  return { summary, expanded,
    distributions,
    columnCoverage: analysis?.coverage,
    preferenceNotice: options.preference.preferenceNotice,
    onToggle: value => {
      if (!valid()) return;
      if (value !== current.current.expanded) retire();
      current.current.options.preference.onExpandedChange(value);
    },
    onSelectCategory: (path, value) => {
      if (!valid() || analysis === undefined) return;
      const latest = current.current.options;
      const filter = exactDatasetCategoryFilter(analysis, latest.filterColumns, path, value);
      if (filter !== undefined) { retire(); latest.onFilter(filter); }
    },
    onOpenInsights: () => { if (valid()) { retire(); current.current.options.onOpenInsights(); } },
  };
}

interface PresentationOptions {
  state: WorkspaceState;
  readerKey: string;
  lens: DatasetTableLens;
  columns: readonly ColumnSpec[];
  filterColumns: readonly ColumnSpec[];
  visible: boolean;
  client: VsCodeMessageClient;
  query: RowQueryController;
  dispatch: (action: WorkspaceAction) => void;
  lensIntent: { current: boolean };
  getActionOwner: () => object;
  isActive: () => boolean;
  invalidation: () => WorkspaceState['invalidationReason'];
  revealPending: () => boolean;
  preference: DisclosurePreference;
  onProfileChange: (profileId: string) => void;
}

/** App supplies its existing lifecycle and transaction owners; this hook composes local presentation only. */
export function useDatasetTablePresentation(options: PresentationOptions): {
  controls: DatasetTableControlsProps;
  overview: DatasetColumnOverviewProps | undefined;
} {
  const { state, lens, query, dispatch } = options;
  const current = useRef(options); current.current = options;
  const admitted = () => {
    const live = current.current;
    return live.isActive() && live.invalidation() === undefined
      && !live.lens.disabled
      && !live.client.hasPending('profile') && !live.client.hasPending('rebuild')
      && live.state.summary?.snapshot.documentId === live.client.session.documentId
      && live.state.summary?.snapshot.generation === live.client.session.generation
      && live.state.summary?.snapshot.epoch === live.client.session.epoch;
  };
  const overview = useDatasetTableOverview({ state, readerKey: options.readerKey, columns: options.columns,
    filterColumns: options.filterColumns, enabled: lens.enabled && options.visible && !document.hidden, preference: options.preference,
    getActionOwner: options.getActionOwner,
    canInteract: () => current.current.lensIntent.current && admitted() && !document.hidden
      && !current.current.client.hasPending('rows') && !current.current.revealPending(),
    onFilter: filter => query.applyFilters([...query.filters, filter]),
    onOpenInsights: () => { query.pauseFollowing(undefined, { replacePage: false }); dispatch({ type: 'SET_ACTIVE_TAB', tab: 'insights' }); },
  });
  return { overview, controls: { ...lens, displayMode: state.displayMode,
    onEnabledChange: enabled => {
      if (!admitted() || current.current.lens.disabled || !lens.onEnabledChange(enabled)) return;
      query.pauseFollowing(undefined, { replacePage: false });
      if (!enabled) dispatch({ type: 'SET_DISPLAY_MODE', mode: 'table' });
      current.current.onProfileChange(enabled ? 'dataset' : 'generic');
    },
    onDisplayModeChange: mode => {
      if (!admitted() || lens.ownerKey !== current.current.lens.ownerKey || !current.current.lensIntent.current) return;
      query.pauseFollowing(undefined, { replacePage: false }); dispatch({ type: 'SET_DISPLAY_MODE', mode });
    } } };
}
