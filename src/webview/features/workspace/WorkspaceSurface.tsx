import { useMemo, useRef } from 'react';
import { Activity, BarChart3, Braces, CircleAlert, Table2 } from 'lucide-react';
import { StudioRecordSurface } from '@features/studio-reader/StudioRecordSurface';
import type { StudioInspectorPresentation } from '@features/studio-reader/presentation';
import type React from 'react';
import type { DatasetSampleSummary } from '@shared/dataset-analysis';
import type { BfclV3SampleSummary } from '@shared/bfcl-v3-insights';
import type { OpenTelemetrySampleSummary } from '@shared/otel-insights';
import type {
  ColumnSpec,
  InsightDimension,
  InsightScope,
  RecordRef,
  RowProjection,
} from '@shared/types';
import { DatasetColumnOverview, InsightsPanel, type DatasetColumnOverviewProps } from '@widgets/insights-panel';
import { DetailDrawer, shouldShowPreviousDetail } from '@widgets/detail-drawer';
import {
  RecordQueryBanner,
  RecordTable,
  PageWaterfall,
  DatasetTableControls,
  type DatasetTableControlsProps,
  type PageWaterfallBinding,
  isPhysicalOrdinalSort,
  pageWaterfallEligible,
} from '@features/record-query';
import type { GridFocusBridge } from '@features/record-query/RecordTable';
import type { RevealMessage } from '@features/record-query/reveal-controller';
import { GRID_HEADER_HEIGHT, GRID_ROW_HEIGHT } from '@features/record-query/viewport-anchor';
import { WorkspacePageControls } from './WorkspacePageControls';
import type { DetailSplitterHandlers } from '@features/detail-splitter';
import type { workspaceProblems } from './projections';
import type { WorkspaceState, WorkspaceTab, DetailTab } from '@webview/state';
import { ProblemsView, SchemaView, TimelineView } from '@webview/views';
import { projectRecordLineage } from '@features/record-lineage/model';
import type { LineageViewProps } from '@features/record-lineage/LineageView';

export const workspaceViewTabs: ReadonlyArray<{
  id: WorkspaceTab;
  label: string;
  icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;
}> = [
  { id: 'table', label: 'Table', icon: Table2 },
  { id: 'timeline', label: 'Timeline', icon: Activity },
  { id: 'schema', label: 'Schema', icon: Braces },
  { id: 'problems', label: 'Problems', icon: CircleAlert },
  { id: 'insights', label: 'Insights', icon: BarChart3 },
];

// Keep ordinary renders from restarting RecordTable's physical viewport restoration after a reveal seek.
const DEFAULT_RECORD_SORT = { columnId: '__ordinal', direction: 'asc' } as const;

export interface WorkspaceSurfaceProps {
  datasetTable?: DatasetTableControlsProps | undefined;
  datasetOverview?: DatasetColumnOverviewProps | undefined;
  waterfall?: PageWaterfallBinding | undefined;
  studioInspector?: StudioInspectorPresentation | undefined;
  lineageRows?: readonly RowProjection[] | undefined;
  lineageControls?: Omit<LineageViewProps, 'projection' | 'unavailableReason' | 'onSelectRecord'> | undefined;
  onSelectLineageRecord?: ((ref: RecordRef) => void) | undefined;
  lineageNotice?: string | undefined;
  revealTarget?: RevealMessage | undefined;
  onRevealRendered?: ((requestId: string, ordinal: string) => void) | undefined;
  state: WorkspaceState;
  workspaceRef: React.RefObject<HTMLDivElement | null>;
  queryCanvasRef?: React.RefObject<HTMLElement | null>;
  workspaceStyle: React.CSSProperties | undefined;
  getPanelProps: (id: WorkspaceTab) => React.HTMLAttributes<HTMLElement>;
  clientDocumentId: string;
  tableColumns: ColumnSpec[];
  partialBannerIdentity: string | undefined;
  timelineRows: RowProjection[];
  problemPage: ReturnType<typeof workspaceProblems>;
  gridFocusBridgeRef: React.MutableRefObject<GridFocusBridge | undefined>;
  showPrimaryInsights: boolean;
  showInsightsTransitionStatus: boolean;
  showRowsProjectionFailure: boolean;
  showBfclInsights: boolean;
  showOpenTelemetryInsights: boolean;
  snapshotReadable: boolean;
  datasetSummary: DatasetSampleSummary | undefined;
  datasetProjectionAvailable: boolean;
  bfclSummary: BfclV3SampleSummary | undefined;
  opentelemetrySummary: OpenTelemetrySampleSummary | undefined;
  insightsRequestError: string | undefined;
  showPageControls: boolean;
  canAdvancePage: boolean;
  pageInput: string;
  pageRange: string;
  drawerOpen: boolean;
  overlayDetail: boolean;
  drawerId: string;
  displayedDetailWidth: number;
  detailWidthMin: number;
  detailWidthMax: number;
  detailWidthText: string;
  detailSplitter: DetailSplitterHandlers;
  onRequestDetail: (ref: RecordRef, full?: boolean, select?: boolean) => void;
  onColumnWidthChange: (columnId: string, width: number | undefined) => void;
  onColumnOrderChange: (order: string[]) => void;
  onReadingAnchor: (ref?: RecordRef) => void;
  onViewportAnchor: (ref: RecordRef) => void;
  onTailVisible: (ref: RecordRef) => void;
  onManualTailVisible: (ref: RecordRef) => boolean;
  onReturnToLatest: () => void;
  onSelectProblem: (ordinal: string) => void;
  onContinueProblems: () => void;
  onRetryRows: () => void;
  onRetryPage?: (() => void) | undefined;
  onInsightDimensionChange: (dimension: InsightDimension) => void;
  onInsightScopeChange: (scope: InsightScope) => void;
  onInsightRefresh: () => void;
  onPreviousPage: () => void;
  onNextPage: () => void;
  onJumpToPage: () => void;
  onPageInputFocus: () => void;
  onPageInputChange: (value: string) => void;
  onPageInputKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onPageInputBlur: () => void;
  onDetailTabChange: (tab: DetailTab) => void;
  canNavigatePrevious: boolean;
  canNavigateNext: boolean;
  onNavigatePrevious: () => void;
  onNavigateNext: () => void;
  onDetailInteraction: () => void;
  onRequestFull: () => void;
  onOpenRecordText?: () => void;
  onCloseDetail: () => void;
  onDetailDoubleClick: () => void;
}

/**
 * Presentation-only workspace body. App remains the owner of state, effects,
 * protocol clients, query controllers, hydration, and viewport transactions.
 */
export function WorkspaceSurface({
  datasetTable,
  datasetOverview,
  waterfall,
  studioInspector,
  lineageRows,
  lineageControls,
  onSelectLineageRecord,
  lineageNotice,
  revealTarget,
  onRevealRendered,
  state,
  workspaceRef,
  queryCanvasRef,
  workspaceStyle,
  getPanelProps,
  clientDocumentId,
  tableColumns,
  partialBannerIdentity,
  timelineRows,
  problemPage,
  gridFocusBridgeRef,
  showPrimaryInsights,
  showInsightsTransitionStatus,
  showRowsProjectionFailure,
  showBfclInsights,
  showOpenTelemetryInsights,
  snapshotReadable,
  datasetSummary,
  datasetProjectionAvailable,
  bfclSummary,
  opentelemetrySummary,
  insightsRequestError,
  showPageControls,
  canAdvancePage,
  pageInput,
  pageRange,
  drawerOpen,
  overlayDetail,
  drawerId,
  displayedDetailWidth,
  detailWidthMin,
  detailWidthMax,
  detailWidthText,
  detailSplitter,
  onRequestDetail,
  onColumnWidthChange,
  onColumnOrderChange,
  onReadingAnchor,
  onViewportAnchor,
  onTailVisible,
  onManualTailVisible,
  onReturnToLatest,
  onSelectProblem,
  onContinueProblems,
  onRetryRows,
  onRetryPage,
  onInsightDimensionChange,
  onInsightScopeChange,
  onInsightRefresh,
  onPreviousPage,
  onNextPage,
  onJumpToPage,
  onPageInputFocus,
  onPageInputChange,
  onPageInputKeyDown,
  onPageInputBlur,
  onDetailTabChange,
  canNavigatePrevious,
  canNavigateNext,
  onNavigatePrevious,
  onNavigateNext,
  onDetailInteraction,
  onRequestFull,
  onOpenRecordText,
  onCloseDetail,
  onDetailDoubleClick,
}: WorkspaceSurfaceProps): React.JSX.Element {
  const pageWaterfall = datasetTable?.enabled || !pageWaterfallEligible(state.summary?.profileId) ? undefined : waterfall;
  const problemScan = snapshotReadable ? state.problems : undefined;
  const pageRetryDisabled = !snapshotReadable || Boolean(state.pending.rebuild || state.pending.profile);
  const detailFocusScope = useRef('');
  // Publish from the parent even when this render removes the Inspector.
  detailFocusScope.current = `${clientDocumentId}:${state.summary?.snapshot.generation ?? ''}`;
  const lineageUnavailableReason = state.summary === undefined || state.page === undefined
    ? 'Lineage requires a current result page.'
    : !snapshotReadable
      ? 'The source changed. Rebuild the current page before viewing lineage.'
      : state.pending.rows || state.pending.profile
        ? 'Lineage is unavailable while the result page or profile is updating.'
        : showRowsProjectionFailure
          ? 'The current result page could not be projected.'
          : state.phase !== 'ready'
            ? 'Lineage is unavailable until the current result page is ready.'
            : state.rows.some((row) => row.ref.generation !== state.summary?.snapshot.generation)
              || (state.selectedRef !== undefined && state.selectedRef.generation !== state.summary.snapshot.generation)
                ? 'The page or selected record belongs to an older source snapshot.'
                : state.pageProjectionProfileId !== state.summary.profileId
                  ? 'The current result page was produced under a different profile.'
                : state.rows.some((row) => row.profile !== undefined && row.profile.profileId !== state.summary?.profileId)
                  ? 'The result page was produced under a different profile.'
                : state.selectedRef === undefined ? 'Select a record from the current result page.' : undefined;
  const loadingDetail = Boolean(state.pending.detail);
  const detailReadBlocked = state.detailStale || !snapshotReadable;
  const lineageRef = shouldShowPreviousDetail(state.detail, state.selectedRef, loadingDetail, detailReadBlocked)
    ? state.detail?.ref : state.selectedRef;
  const lineage = useMemo(() => state.detailTab === 'lineage' && lineageUnavailableReason === undefined && lineageRef !== undefined
    ? projectRecordLineage(lineageRows ?? state.rows, lineageRef)
    : undefined, [lineageUnavailableReason, lineageRows, lineageRef, state.detailTab, state.rows]);
  return (
    <div
      ref={workspaceRef}
      className={`workspace${drawerOpen && !studioInspector ? ' has-drawer' : ''}`}
      data-detail-layout={overlayDetail ? 'overlay' : 'docked'}
      data-preserve-table={state.activeTab === 'table' || undefined}
      style={workspaceStyle}
    >
      <section className="workspace-primary" ref={queryCanvasRef} aria-label={`${state.activeTab} view`}>
        <div {...getPanelProps('table')} className="workspace-tab-panel">
          {state.activeTab === 'table' ? <RecordQueryBanner scan={state.page?.scan} sort={state.page?.sort}
            matchedRecords={state.page?.matchedRecords} pageIdentity={partialBannerIdentity} /> : null}
          {state.activeTab === 'table' && onRetryPage !== undefined && !datasetTable?.enabled ? (
            <div className="workspace-banner record-page-retry" role="status">
              <span>The page could not be loaded.</span>
              <button type="button" disabled={pageRetryDisabled} onClick={onRetryPage}>Retry page</button>
            </div>
          ) : null}
          {state.activeTab === 'table' ? (
            <div className={`record-page-body${pageWaterfall ? ' has-page-waterfall' : ''}`}
              style={{ '--record-table-min-height': `${2 * GRID_HEADER_HEIGHT + GRID_ROW_HEIGHT}px` } as React.CSSProperties}>
              {datasetTable ? <DatasetTableControls {...datasetTable} /> : null}
              {datasetTable?.enabled
                ? datasetOverview ? <DatasetColumnOverview {...datasetOverview} />
                  : <div className="dataset-table-status" role="status">
                    {showRowsProjectionFailure ? <>Dataset page projections could not be loaded.{' '}
                      <button type="button" disabled={pageRetryDisabled}
                        onClick={onRetryRows}>Retry dataset projections</button></>
                      : 'Dataset overview unavailable while the current page projections are updating.'}
                  </div>
                : pageWaterfall ? <PageWaterfall {...pageWaterfall.view} /> : null}
              <RecordTable
                waterfall={pageWaterfall?.table}
                datasetColumns={datasetTable?.enabled ? datasetOverview : undefined}
                revealTarget={revealTarget}
                onRevealRendered={onRevealRendered}
                sessionId={clientDocumentId}
                rows={state.rows}
                columns={tableColumns}
                displayMode={state.displayMode}
                selectedOrdinal={state.selectedOrdinal}
                selectedRef={state.selectedRef}
                loading={Boolean(state.pending.rows) || (state.summary === undefined && state.error === undefined)}
                emptyTitle={state.summary === undefined && state.error !== undefined ? 'Unable to open records' : undefined}
                onSelect={onRequestDetail}
                columnWidths={state.columnWidths}
                onColumnWidthChange={onColumnWidthChange}
                sort={state.sort ?? DEFAULT_RECORD_SORT}
                onColumnOrderChange={onColumnOrderChange}
                followMode={state.followMode}
                viewportMode={state.viewportMode}
                viewportRevision={state.viewportRevision}
                latestSeq={state.latestSeq}
                latestGeneration={state.summary?.snapshot.generation}
                gridFocusBridgeRef={gridFocusBridgeRef}
                onReadingAnchor={onReadingAnchor}
                onViewportAnchor={onViewportAnchor}
                onTailVisible={onTailVisible}
                onManualTailVisible={onManualTailVisible}
              />
            </div>
          ) : null}
        </div>
        {state.followMode && (state.unseenActivity || state.viewportMode === 'reading') ? (
          <div className="new-activity" role="status">
            {state.unseenActivity ? <span>New activity</span> : null}
            <button type="button" onClick={onReturnToLatest}
              aria-label="Back to latest records"
              title="Show latest records and clear search and filters"
              disabled={Boolean(state.pending.rows) || !snapshotReadable}>
              {state.sort?.columnId === '__ordinal' && state.sort.direction === 'desc' ? '↑ Back to latest' : '↓ Back to bottom'}
            </button>
          </div>
        ) : null}
        <div {...getPanelProps('timeline')} className="workspace-tab-panel">
          {state.activeTab === 'timeline' ? (
            <TimelineView rows={timelineRows} selectedOrdinal={state.selectedOrdinal} onSelect={onRequestDetail} />
          ) : null}
        </div>
        <div {...getPanelProps('schema')} className="workspace-tab-panel">
          {state.activeTab === 'schema' ? (
            <SchemaView fields={state.schema} total={state.schemaTotal} loading={Boolean(state.pending.schema)} />
          ) : null}
        </div>
        <div {...getPanelProps('problems')} className="workspace-tab-panel">
          {state.activeTab === 'problems' ? (
            <ProblemsView
              problems={problemPage.entries}
              onSelectOrdinal={onSelectProblem}
              scope={problemPage.scope}
              rowsAvailable={problemPage.count !== undefined}
              complete={problemScan?.complete ?? false}
              hasAfter={problemScan?.hasAfter ?? false}
              onContinue={onContinueProblems}
              loading={Boolean(state.pending.problems)}
            />
          ) : null}
        </div>
        <div {...getPanelProps('insights')} className="workspace-tab-panel">
          {state.activeTab === 'insights' ? (
            <InsightsPanel
              dimension={state.insightDimension}
              scope={state.insightScope}
              disabled={!snapshotReadable || Boolean(state.pending.profile)}
              pending={Boolean(state.pending.insights)}
              result={state.insights}
              aggregateError={insightsRequestError}
              showAggregates={showPrimaryInsights}
              projectionStatus={showRowsProjectionFailure ? 'failed' : showInsightsTransitionStatus ? 'pending' : undefined}
              bfclSummary={showBfclInsights ? bfclSummary : undefined}
              opentelemetrySummary={showOpenTelemetryInsights ? opentelemetrySummary : undefined}
              datasetSummary={datasetProjectionAvailable && !state.pending.rows
                && !showBfclInsights && !showOpenTelemetryInsights ? datasetSummary : undefined}
              onDimensionChange={onInsightDimensionChange}
              onScopeChange={onInsightScopeChange}
              onRefresh={onInsightRefresh}
              onRetryProjection={onRetryRows}
            />
          ) : null}
        </div>
        <WorkspacePageControls
          visible={showPageControls}
          busy={Boolean(state.pending.rows)}
          invalidated={!snapshotReadable}
          hasBefore={state.page?.hasBefore === true}
          canAdvance={canAdvancePage}
          pageInput={pageInput}
          pageRange={pageRange}
          sortScope={state.page?.sort === undefined || isPhysicalOrdinalSort(state.page.sort) ? undefined
            : state.page.scan?.truncatedReason === undefined ? 'field' : 'partial-field'}
          onPrevious={onPreviousPage}
          onNext={onNextPage}
          onJump={onJumpToPage}
          onInputFocus={onPageInputFocus}
          onInputChange={onPageInputChange}
          onInputKeyDown={onPageInputKeyDown}
          onInputBlur={onPageInputBlur}
        />
      </section>
      {drawerOpen || studioInspector ? (
        <StudioRecordSurface inspector={studioInspector}>
          {!overlayDetail && !studioInspector ? (
            <>
              {/* biome-ignore lint/a11y/useSemanticElements: this separator is an interactive resize control, not a document rule */}
              <div
                className="detail-splitter"
                ref={detailSplitter.ref}
                role="separator"
                aria-label="Resize record detail"
                aria-orientation="vertical"
                aria-controls={drawerId}
                aria-valuemin={detailWidthMin}
                aria-valuemax={detailWidthMax}
                aria-valuenow={displayedDetailWidth}
                aria-valuetext={detailWidthText}
                tabIndex={0}
                title="Drag to resize detail"
                onPointerDown={detailSplitter.onPointerDown}
                onKeyDown={detailSplitter.onKeyDown}
                onDoubleClick={onDetailDoubleClick}
              />
            </>
          ) : null}
          <DetailDrawer
            studioInspector={studioInspector}
            id={drawerId}
            // A record inspector is a non-modal surface. The narrow layout
            // still positions it over the reader, but it must not inert the
            // app shell or place a document-wide pointer backdrop over the
            // Navigator and the table.
            modal={false}
            focusScope={detailFocusScope}
            detail={state.detail}
            selectedRef={state.selectedRef}
            loading={loadingDetail}
            readBlocked={detailReadBlocked}
            blockedOrdinal={state.blockedDetailOrdinal}
            activeTab={state.detailTab}
            onTabChange={onDetailTabChange}
            canNavigatePrevious={canNavigatePrevious}
            canNavigateNext={canNavigateNext}
            onNavigatePrevious={onNavigatePrevious}
            onNavigateNext={onNavigateNext}
            onInteraction={onDetailInteraction}
            onRequestFull={onRequestFull}
            onOpenRecordText={onOpenRecordText}
            lineage={lineage}
            lineageUnavailableReason={lineageUnavailableReason}
            onSelectLineageRecord={onSelectLineageRecord ?? ((ref) => onRequestDetail(ref, false, true))}
            lineageControls={lineageControls}
            lineageNotice={lineageNotice}
            onClose={onCloseDetail}
          />
        </StudioRecordSurface>
      ) : null}
    </div>
  );
}
