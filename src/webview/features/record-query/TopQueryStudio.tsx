import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';
import { Braces, Grip, History, Maximize2, Minimize2, PanelLeft, Pin, Play, RefreshCw, RotateCcw, Search, UnfoldHorizontal, X } from 'lucide-react';
import type { RecordQueryControlsProps } from './RecordQueryControls';
import { RecordQueryControls } from './RecordQueryControls';
import { RunQueryAction } from './RunQueryAction';
import type { QueryHistoryEntry } from './query-history';
import { QUERY_TEMPLATES, defaultQueryTemplateDraft, parseQueryTemplate,
  queryTemplateDraftFromQuery, type QueryTemplateDraft, type QueryTemplateSlot } from './query-template';
import { textPredicate } from './query-condition';
import type { QueryMode } from '@webview/state';
import { validateQueryDraft, type QueryDraftOwner } from './query-draft';
import { queryStudioShortcut } from './query-studio-keyboard';
import { useQueryStudioLightDismiss } from './use-query-studio-light-dismiss';
import { useNativePopoverAnchor } from './use-native-popover-anchor';
import type { QueryStudioPlacement } from './query-studio-placement';
import { useQueryStudioPlacement } from './use-query-studio-placement';

export interface QueryStudioPreset {
  readonly id: string;
  readonly label: string;
  readonly query: string;
}

export interface QueryStudioSize {
  readonly width: number;
  readonly height: number;
}

// These values are the selected prototype baseline; S0 has not frozen settings.
export const QUERY_STUDIO_DEFAULT_SIZE: QueryStudioSize = { width: 640, height: 430 };
export const QUERY_STUDIO_SIZE_LIMITS = {
  minWidth: 480,
  maxWidth: 1100,
  minHeight: 320,
  maxHeight: 800,
  step: 20,
} as const;

export function clampQueryStudioSize(size: QueryStudioSize): QueryStudioSize {
  const width = Number.isFinite(size.width) ? Math.round(size.width) : QUERY_STUDIO_DEFAULT_SIZE.width;
  const height = Number.isFinite(size.height) ? Math.round(size.height) : QUERY_STUDIO_DEFAULT_SIZE.height;
  return {
    width: Math.max(QUERY_STUDIO_SIZE_LIMITS.minWidth, Math.min(QUERY_STUDIO_SIZE_LIMITS.maxWidth, width)),
    height: Math.max(QUERY_STUDIO_SIZE_LIMITS.minHeight, Math.min(QUERY_STUDIO_SIZE_LIMITS.maxHeight, height)),
  };
}

export function stepQueryStudioSize(
  size: QueryStudioSize,
  dimension: 'width' | 'height',
  direction: -1 | 1,
): QueryStudioSize {
  const delta = direction * QUERY_STUDIO_SIZE_LIMITS.step;
  return clampQueryStudioSize({
    ...size,
    [dimension]: size[dimension] + delta,
  });
}

/** Small, provider-neutral query starters. Selecting one edits the input only. */
export const QUERY_STUDIO_PRESETS: readonly QueryStudioPreset[] = [
  { id: 'errors', label: 'Errors', query: 'error' },
  { id: 'tool-calls', label: 'Tool calls', query: 'tool' },
  { id: 'assistant', label: 'Assistant', query: 'assistant' },
];

export function applyQueryStudioPreset(
  queryControls: Pick<RecordQueryControlsProps, 'onSearchChange'>,
  preset: QueryStudioPreset,
): void {
  queryControls.onSearchChange(preset.query);
}

export interface TopQueryStudioProps {
  readonly idSuffix?: string;
  /** Omitted by legacy anchored callers. Placement changes presentation only. */
  readonly placement?: QueryStudioPlacement;
  readonly onPlacementChange?: (placement: QueryStudioPlacement) => void;
  readonly canvasRef?: React.RefObject<HTMLElement | null>;
  readonly suspended?: boolean;
  readonly open: boolean;
  readonly keepMounted?: boolean;
  readonly pinned: boolean;
  readonly size: QueryStudioSize;
  readonly maximized: boolean;
  readonly queryControls: RecordQueryControlsProps;
  readonly sourceFeedback?: React.ReactNode;
  readonly history: readonly QueryHistoryEntry[];
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
  readonly onTogglePin: () => void;
  readonly onSizeChange: (size: QueryStudioSize) => void;
  readonly onToggleMaximize: () => void;
  readonly onClose: () => void;
  readonly queryMode?: QueryMode;
  readonly draftOwner?: QueryDraftOwner;
  readonly draftOwnerActive?: boolean;
  readonly onRun: (query?: string, mode?: QueryMode, owner?: QueryDraftOwner) => void;
  readonly onCancel: () => void;
  readonly resetRevision?: number;
  readonly onClearQuery?: () => void;
  readonly onRefresh?: () => void;
  readonly refreshDisabled?: boolean;
  readonly onHistoryDraftSelect?: (entry: QueryHistoryEntry, owner: QueryDraftOwner) => void;
  readonly onDraftChanged?: () => void;
  /** Compatibility only. History is staged locally and this callback is never invoked. */
  readonly onHistorySelect: (entry: QueryHistoryEntry) => void;
}

export function TopQueryStudio({
  idSuffix = '',
  placement,
  onPlacementChange,
  canvasRef,
  suspended = false,
  open,
  keepMounted = false,
  pinned,
  size,
  maximized,
  queryControls,
  sourceFeedback,
  history,
  pending,
  disabled,
  onToggle,
  onTogglePin,
  onSizeChange,
  onToggleMaximize,
  onClose,
  queryMode = 'text',
  draftOwner,
  draftOwnerActive = true,
  onRun,
  onCancel,
  resetRevision,
  onClearQuery,
  onRefresh,
  refreshDisabled,
  onHistoryDraftSelect,
  onDraftChanged,
}: TopQueryStudioProps): React.JSX.Element {
  const studioRef = useRef<HTMLElement>(null);
  const [visited, setVisited] = useState(open);
  useLayoutEffect(() => { if (open) setVisited(true); }, [open]);
  const initialTemplate = queryMode === 'template' ? queryTemplateDraftFromQuery(queryControls.query) : undefined;
  const [editorMode, setEditorMode] = useState<QueryMode>(queryMode);
  const [textDraft, setTextDraft] = useState(queryControls.query);
  const [templateDraft, setTemplateDraft] = useState<QueryTemplateDraft>(initialTemplate ?? defaultQueryTemplateDraft());
  const [templateSourceError, setTemplateSourceError] = useState(queryMode === 'template' && initialTemplate === undefined
    ? 'Saved Query DSL cannot be restored. Choose a template or edit a value.' : undefined);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string>();
  const ownerKey = JSON.stringify(draftOwner === undefined ? null
    : [draftOwner.startupId, draftOwner.documentId, draftOwner.generation, draftOwner.epoch ?? null]);
  const draftKey = JSON.stringify([ownerKey, resetRevision]);
  const [editorDraftKey, setEditorDraftKey] = useState(draftKey);
  // Reset before this render can commit controls belonging to a replaced owner.
  if (editorDraftKey !== draftKey) {
    setEditorDraftKey(draftKey);
    setEditorMode(queryMode);
    setTextDraft(queryControls.query);
    setTemplateDraft(queryMode === 'template'
      ? queryTemplateDraftFromQuery(queryControls.query) ?? defaultQueryTemplateDraft()
      : defaultQueryTemplateDraft());
    setTemplateSourceError(queryMode === 'template' && queryTemplateDraftFromQuery(queryControls.query) === undefined
      ? 'Saved Query DSL cannot be restored. Choose a template or edit a value.' : undefined);
    setSelectedHistoryId(undefined);
  }
  // Read the current history selection when the applied query resets the editor.
  const clearStagedHistory = useEffectEvent(() => {
    if (selectedHistoryId !== undefined) onDraftChanged?.();
  });
  useEffect(() => {
    clearStagedHistory();
    setEditorMode(queryMode);
    setTextDraft(queryControls.query);
    setTemplateDraft(queryMode === 'template'
      ? queryTemplateDraftFromQuery(queryControls.query) ?? defaultQueryTemplateDraft()
      : defaultQueryTemplateDraft());
    setTemplateSourceError(queryMode === 'template' && queryTemplateDraftFromQuery(queryControls.query) === undefined
      ? 'Saved Query DSL cannot be restored. Choose a template or edit a value.' : undefined);
    setSelectedHistoryId(undefined);
  }, [queryMode, queryControls.query]);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const templateParse = parseQueryTemplate(templateDraft);
  const textPredicatePreview = textPredicate(textDraft);
  const textValidation = validateQueryDraft(textDraft, 'text');
  const draftInvalid = editorMode === 'template'
    ? !templateParse.ok || templateSourceError !== undefined : !textValidation.ok;
  const draftError = editorMode === 'template' ? templateSourceError ?? templateParse.error : textValidation.error;
  const runDisabled = disabled || !draftOwnerActive || draftOwner === undefined || draftInvalid
    || (editorMode === 'text' && queryControls.searchDisabled);
  const runQuery = (): void => {
    if (!open || suspended || pending || runDisabled) return;
    onRun(editorMode === 'template' ? templateParse.query : textDraft, editorMode, draftOwner);
  };
  const changeMode = (mode: QueryMode): void => {
    if (mode === editorMode) return;
    setEditorMode(mode);
    setSelectedHistoryId(undefined);
    onDraftChanged?.();
  };
  const changeSlot = (slot: QueryTemplateSlot, value: string): void => {
    setTemplateSourceError(undefined);
    setTemplateDraft((current) => ({ ...current, values: { ...current.values, [slot]: value } }));
    setSelectedHistoryId(undefined);
    onDraftChanged?.();
  };
  const selectTemplate = (template: QueryTemplateDraft['template']): void => {
    setTemplateSourceError(undefined);
    setTemplateDraft(defaultQueryTemplateDraft(template));
    setSelectedHistoryId(undefined);
    onDraftChanged?.();
  };
  const selectHistoryDraft = (entry: QueryHistoryEntry): void => {
    if (draftOwner === undefined) return;
    setEditorMode(entry.queryMode ?? 'text');
    setTextDraft(entry.query);
    setTemplateDraft(entry.queryMode === 'template'
      ? queryTemplateDraftFromQuery(entry.query) ?? defaultQueryTemplateDraft()
      : defaultQueryTemplateDraft());
    setTemplateSourceError(entry.queryMode === 'template' && queryTemplateDraftFromQuery(entry.query) === undefined
      ? 'Saved Query DSL cannot be restored. Choose a template or edit a value.' : undefined);
    setSelectedHistoryId(entry.id);
    onHistoryDraftSelect?.(entry, draftOwner);
  };
  const placementFocusRef = useRef<HTMLElement | null>(null);
  const previousOpenRef = useRef(false);
  const previousPlacementRef = useRef(placement);
  useQueryStudioLightDismiss(studioRef, toggleRef, placement === undefined && open && !suspended && !pinned, onClose);
  const { style: anchorStyle } = useNativePopoverAnchor({
    open: open && !suspended,
    maximized,
    size,
    studioRef,
    toggleRef,
    onSizeChange,
    clampSize: clampQueryStudioSize,
    nativePopover: placement !== 'docked',
    anchorToToggle: placement === undefined,
    focusOnOpen: placement === undefined,
  });
  const { onKeyDown: moveByKeyboard, ...moveByPointer } = useQueryStudioPlacement({ enabled: open && !suspended && placement === 'floating',
    maximized, size, studioRef, canvasRef });
  const resizeDragRef = useRef<{ pointerId: number; x: number; y: number; width: number; height: number;
    availableWidth: number; availableHeight: number } | undefined>(undefined);
  const startResize = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const panel = studioRef.current;
    const canvas = canvasRef?.current;
    if (!event.isPrimary || event.button !== 0 || panel == null || canvas == null) return;
    const panelRect = panel.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const inset = Math.min(8, Math.max(0, Math.min(canvasRect.width, canvasRect.height) / 2));
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      width: panelRect.width, height: panelRect.height, availableWidth: canvasRect.right - panelRect.left - inset,
      availableHeight: canvasRect.bottom - panelRect.top - inset };
  };
  const moveResize = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const drag = resizeDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    onSizeChange({ width: Math.min(drag.availableWidth, drag.width + event.clientX - drag.x),
      height: Math.min(drag.availableHeight, drag.height + event.clientY - drag.y) });
  };
  const endResize = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (resizeDragRef.current?.pointerId === event.pointerId) resizeDragRef.current = undefined;
  };
  useLayoutEffect(() => {
    const opening = open && !previousOpenRef.current;
    previousOpenRef.current = open;
    if (!opening || suspended || placement === undefined) return;
    const panel = studioRef.current;
    const control = panel?.querySelector<HTMLElement>('input:not([disabled])')
      ?? panel?.querySelector<HTMLElement>('button:not([disabled])');
    control?.focus({ preventScroll: true });
  }, [open, placement, suspended]);
  useLayoutEffect(() => {
    const changedPlacement = previousPlacementRef.current !== placement;
    previousPlacementRef.current = placement;
    if (!changedPlacement) return;
    const focus = placementFocusRef.current;
    placementFocusRef.current = null;
    if (focus?.isConnected && studioRef.current?.contains(focus)) focus.focus({ preventScroll: true });
  }, [placement]);
  const togglePlacement = (): void => {
    const focus = document.activeElement;
    placementFocusRef.current = focus instanceof HTMLElement && studioRef.current?.contains(focus) ? focus : null;
    onPlacementChange?.(placement === 'docked' ? 'floating' : 'docked');
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (!open || suspended) return;
    if (placement === undefined && maximized && event.key === 'Tab') {
      const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      } else {
        const first = focusable[0]!;
        const last = focusable.at(-1)!;
        const active = document.activeElement;
        if ((event.shiftKey && (active === first || active === event.currentTarget)) || (!event.shiftKey && active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
        }
      }
      return;
    }
    const insideStudio = event.currentTarget instanceof HTMLElement && event.currentTarget.contains(event.target as Node);
    const action = queryStudioShortcut({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing,
      insideStudio,
      pending,
      disabled: runDisabled,
    });
    // Consume modified Enter even when unavailable, so its native form submit cannot bypass the guard.
    const modifiedEnter = insideStudio && !event.nativeEvent.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey);
    if (action === undefined && !modifiedEnter) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'close') {
      onClose();
    } else if (action === 'cancel') {
      onCancel();
    } else if (action === 'run') {
      runQuery();
    }
  };

  const resizeControl = (dimension: 'width' | 'height', direction: -1 | 1): void => {
    onSizeChange(stepQueryStudioSize(size, dimension, direction));
  };

  const sizeOutput = `${size.width} by ${size.height} pixels`;

  return (
    <div className="query-studio-shell" data-query-placement={placement}>
      {placement === undefined ? <button
        type="button"
        className="query-studio-toggle"
        data-query-studio-toggle
        ref={toggleRef}
        aria-label={open ? 'Close Query Studio' : 'Open Query Studio'}
        title={open ? 'Close Query Studio' : 'Open Query Studio'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={`query-studio${idSuffix}`}
        onClick={onToggle}
      >
        <Play size={14} aria-hidden fill="currentColor" strokeWidth={0} />
      </button> : null}
      {open || (keepMounted && visited) ? (
        <section
          id={`query-studio${idSuffix}`}
          className="query-studio jv-scroll-pane"
          data-query-studio
          popover={placement === 'docked' ? undefined : 'manual'}
          data-query-placement={placement}
          hidden={!open || suspended}
          inert={!open || suspended}
          data-query-studio-maximized={maximized}
          role="dialog"
          aria-modal={placement === undefined && maximized ? true : undefined}
          aria-label="Expanded query studio"
          ref={studioRef}
          tabIndex={-1}
          style={anchorStyle as React.CSSProperties}
          onKeyDown={handleKeyDown}
        >
          <div className="query-studio-heading" {...(placement === 'floating' ? moveByPointer : undefined)}>
            {placement === 'floating' ? <button type="button" className="query-studio-drag-handle"
              aria-label="Move Query Studio with arrow keys" title="Drag or use arrow keys to move Query Studio"
              disabled={maximized} onKeyDown={moveByKeyboard}><Grip size={14} aria-hidden /><strong>Query Studio</strong></button> : <div>
              <strong>Query Studio</strong>
              <small>{placement === 'docked' ? 'Current source' : 'Build a bounded query with the current table projection.'}</small>
            </div>}
            <div className="query-studio-heading-actions">
              {placement !== undefined && onPlacementChange !== undefined ? <button type="button" className="icon-button"
                aria-label={placement === 'docked' ? 'Float Query Studio' : 'Dock Query Studio'}
                title={placement === 'docked' ? 'Float Query Studio' : 'Dock Query Studio'}
                onPointerDown={(event) => { if (event.button === 0) event.preventDefault(); }} onClick={togglePlacement}>
                {placement === 'docked' ? <UnfoldHorizontal size={14} aria-hidden /> : <PanelLeft size={14} aria-hidden />}
              </button> : placement === undefined ? <button
                type="button"
                className="icon-button query-studio-pin"
                aria-label="Keep open"
                aria-pressed={pinned}
                title="Keep open; position is not locked"
                onClick={onTogglePin}
              >
                <Pin size={14} aria-hidden />
              </button> : null}
              {placement !== 'docked' ? <button
                type="button"
                className="icon-button"
                aria-label={maximized ? 'Restore Query Studio' : 'Maximize Query Studio'}
                title={maximized ? 'Restore Query Studio' : 'Maximize Query Studio'}
                aria-pressed={maximized}
                onClick={onToggleMaximize}
              >
                {maximized ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
              </button> : null}
              <button type="button" className="icon-button" aria-label="Close Query Studio" title="Close Query Studio" onClick={onClose}>
                <X size={14} aria-hidden />
              </button>
            </div>
          </div>
          <div className="query-studio-source"><span aria-hidden="true" />
            <span>Current source</span><strong>{queryControls.searchDisabled ? 'Source unavailable' : 'Active reader'}</strong>
          </div>
          {sourceFeedback}
          <fieldset className="query-studio-mode" aria-label="Query mode">
            <button type="button" aria-pressed={editorMode === 'text'} onClick={() => changeMode('text')}>
              <Search size={13} aria-hidden /> Text
            </button>
            <button type="button" aria-pressed={editorMode === 'template'} onClick={() => changeMode('template')}>
              <Braces size={13} aria-hidden /> Query DSL
            </button>
            <button type="button" disabled aria-label="SQL mode is not enabled" title="SQL mode is not enabled">SQL</button>
          </fieldset>
          {editorMode === 'text' ? <search className="query-studio-search">
            <form className="query-studio-text-editor" onSubmit={(event) => {
              event.preventDefault();
              runQuery();
            }}>
              <label htmlFor={`studio-query-text${idSuffix}`}>Text search</label>
              <div className="query-studio-text-input"><Search size={14} aria-hidden />
                <input id={`studio-query-text${idSuffix}`} value={textDraft} maxLength={16_384} placeholder="Search current records"
                  aria-label="Search current records" disabled={queryControls.searchDisabled}
                  onChange={(event) => { setTextDraft(event.target.value); setSelectedHistoryId(undefined); onDraftChanged?.(); }} />
                {textDraft ? <button type="button" className="icon-button" aria-label="Clear text search" title="Clear text search"
                  onClick={() => { setTextDraft(''); setSelectedHistoryId(undefined); onDraftChanged?.(); }}><X size={13} aria-hidden /></button> : null}
              </div>
            </form>
          </search> : <>
            <section className="query-studio-editor" aria-label="Query DSL editor">
              <div className="query-studio-editor-heading"><span><Braces size={13} aria-hidden /> query.dsl</span><small>Fixed syntax · editable literal values</small></div>
              <fieldset className="query-studio-code" aria-label="Editable query literal slots">
                {QUERY_TEMPLATES.find((template) => template.id === templateDraft.template)?.clauses.map((clause, index) => (
                  <div className="query-studio-code-line" key={`${clause.kind}-${clause.slot}`}>
                    <span className="query-studio-line-number">{index + 1}</span>
                    <span className="query-studio-code-expression">
                      {index > 0 ? <><span className="query-studio-token-keyword">and</span>{' '}</> : null}
                      {clause.kind === 'text' ? <><span className="query-studio-token-function">text</span>(</> :
                        <><span className="query-studio-token-path">$.{clause.field}</span>{' == '}</>}
                      <span className="query-studio-token-quote">&quot;</span>
                      <input className="query-studio-slot" aria-label={`${clause.slot} literal value`}
                        data-query-slot={clause.slot} value={templateDraft.values[clause.slot]}
                        maxLength={512} spellCheck={false} autoComplete="off"
                        aria-invalid={draftInvalid && (!templateDraft.values[clause.slot].trim()
                          || templateDraft.values[clause.slot].length > 512)}
                        onChange={(event) => changeSlot(clause.slot, event.target.value)} />
                      <span className="query-studio-token-quote">&quot;</span>{clause.kind === 'text' ? ')' : null}
                    </span>
                  </div>
                ))}
              </fieldset>
              <div className="query-studio-editor-footer"><span>Escaped as JSON string literals</span><span>Tab moves between values</span></div>
            </section>
            <fieldset className="query-studio-presets" aria-label="Query templates">
              <legend className="query-studio-history-title">Templates</legend>
              {QUERY_TEMPLATES.map((template) => <button type="button" key={template.id}
                data-query-studio-template={template.id} aria-pressed={templateDraft.template === template.id}
                onClick={() => selectTemplate(template.id)}>{template.label}</button>)}
            </fieldset>
            <section className="query-studio-preview" aria-labelledby={`query-preview-title${idSuffix}`}>
              <div><strong id={`query-preview-title${idSuffix}`}>Query preview</strong><span>Read only</span></div>
              <pre className="jv-scroll-pane">{templateParse.query}</pre>
              <details><summary>Predicate</summary><pre className="jv-scroll-pane">{JSON.stringify(templateParse.predicate ?? null, null, 2)}</pre></details>
            </section>
          </>}
          <details className="query-studio-refinements">
            <summary>Current filters and row order</summary>
            <div className="query-studio-controls" data-query-editor-mode={editorMode}>
              <fieldset className="table-query-toolbar jv-scroll-hover" aria-label="Studio query controls">
                <RecordQueryControls {...queryControls} controlNamePrefix={`studio${idSuffix}`} query={textDraft}
                  onSearchChange={(query) => { setTextDraft(query); setSelectedHistoryId(undefined); onDraftChanged?.(); }}
                  onSearchClear={() => { setTextDraft(''); setSelectedHistoryId(undefined); onDraftChanged?.(); }}
                  onSearchSubmit={runQuery} />
              </fieldset>
            </div>
          </details>
          {draftInvalid ? <div className="query-studio-validation" role="alert">{draftError}</div> : null}
          <div className="query-studio-actions">
            <RunQueryAction pending={pending} disabled={runDisabled} onRun={runQuery} onCancel={onCancel} />
            {onClearQuery && <button type="button" className="query-studio-clear" disabled={disabled} onClick={onClearQuery}>
              <RotateCcw size={13} aria-hidden />Clear query
            </button>}
            {onRefresh && <button type="button" className="icon-button query-studio-refresh" aria-label="Refresh" title="Refresh source"
              disabled={refreshDisabled} onClick={onRefresh}><RefreshCw size={14} aria-hidden /></button>}
          </div>
          <div className="query-studio-status" role="status" aria-live="polite">
            {pending ? 'Scanning a bounded window…' : draftInvalid ? 'Draft needs attention' : selectedHistoryId ? 'History draft loaded · not run' : 'Ready to run'}
            {editorMode === 'text' ? <small>{JSON.stringify(textPredicatePreview ?? null)}</small> : null}
          </div>
          <fieldset className="query-studio-history">
            <legend className="query-studio-history-title"><History size={13} aria-hidden /> History</legend>
            {history.length === 0 ? <small>No queries this session</small> : history.map((entry) => (
              <button type="button" key={entry.id} title={entry.label} data-query-history-id={entry.id}
                aria-pressed={selectedHistoryId === entry.id} onClick={() => selectHistoryDraft(entry)}>
                {entry.label}
              </button>
            ))}
          </fieldset>
          {placement !== 'docked' ? <fieldset className="query-studio-size-controls" aria-label="Query Studio size controls">
            <span>Size</span>
            <button type="button" aria-label="Make Query Studio narrower" title="Make Query Studio narrower"
              disabled={maximized || size.width <= QUERY_STUDIO_SIZE_LIMITS.minWidth} onClick={() => resizeControl('width', -1)}>
              −
            </button>
            <button type="button" aria-label="Make Query Studio wider" title="Make Query Studio wider"
              disabled={maximized || size.width >= QUERY_STUDIO_SIZE_LIMITS.maxWidth} onClick={() => resizeControl('width', 1)}>
              +
            </button>
            <span className="query-studio-size-divider" aria-hidden="true" />
            <button type="button" aria-label="Make Query Studio shorter" title="Make Query Studio shorter"
              disabled={maximized || size.height <= QUERY_STUDIO_SIZE_LIMITS.minHeight} onClick={() => resizeControl('height', -1)}>
              −
            </button>
            <button type="button" aria-label="Make Query Studio taller" title="Make Query Studio taller"
              disabled={maximized || size.height >= QUERY_STUDIO_SIZE_LIMITS.maxHeight} onClick={() => resizeControl('height', 1)}>
              +
            </button>
            <output aria-label={`Query Studio size ${sizeOutput}`}>{size.width} × {size.height}</output>
          </fieldset> : null}
          {placement === 'floating' && !maximized ? <button type="button" tabIndex={-1}
            className="query-studio-resize-grip" aria-label="Drag to resize Query Studio" title="Drag to resize Query Studio"
            onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={endResize}
            onPointerCancel={endResize} onLostPointerCapture={endResize} /> : null}
        </section>
      ) : null}
    </div>
  );
}
