import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  applyQueryStudioPreset,
  clampQueryStudioSize,
  QUERY_STUDIO_PRESETS,
  stepQueryStudioSize,
  TopQueryStudio,
  type TopQueryStudioProps,
} from '../../src/webview/features/record-query/TopQueryStudio';
import { QUERY_TEMPLATES } from '../../src/webview/features/record-query/query-template';

function render(overrides: Partial<TopQueryStudioProps> = {}): string {
  const props: TopQueryStudioProps = {
    open: false,
    pinned: false,
    size: { width: 640, height: 430 },
    maximized: false,
    queryControls: {
      query: '', searchDisabled: false, sortDirection: 'asc', descendingDisabled: false,
      descendingDisabledReason: '', onSortDirectionChange: vi.fn(), onSearchSubmit: vi.fn(),
      onSearchChange: vi.fn(), onSearchClear: vi.fn(), filterActive: false, filterableColumns: [],
      filterColumnId: '', filterOperator: 'contains', filterOperators: [{ value: 'contains', label: 'Contains', needsValue: true }],
      filterValue: '', filterCaseSensitive: false, onFilterColumnChange: vi.fn(), onFilterOperatorChange: vi.fn(),
      onFilterValueChange: vi.fn(), onFilterCaseSensitiveChange: vi.fn(), onFilterSubmit: vi.fn(), onFilterClear: vi.fn(),
    },
    history: [], pending: false, disabled: false, onToggle: vi.fn(), onTogglePin: vi.fn(), onSizeChange: vi.fn(),
    draftOwner: { startupId: 'test-runtime', documentId: 'doc', generation: 'g1', epoch: 1 }, draftOwnerActive: true,
    onToggleMaximize: vi.fn(), onClose: vi.fn(), onRun: vi.fn(), onCancel: vi.fn(), onHistorySelect: vi.fn(),
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(TopQueryStudio, props));
}

describe('Top Query Studio projection', () => {
  it('keeps the closed state free of studio controls', () => {
    const markup = render();
    expect(markup).toContain('data-query-studio-toggle');
    expect(markup).not.toContain('data-query-studio=""');
  });

  it('exposes one solid Play dialog trigger with an action name for each state', () => {
    const closed = render();
    const open = render({ open: true });

    expect(closed).toContain('aria-label="Open Query Studio" title="Open Query Studio" aria-haspopup="dialog" aria-expanded="false" aria-controls="query-studio"');
    expect(closed.match(/<button /g)).toHaveLength(1);
    expect(closed).toMatch(/<svg[^>]*fill="currentColor"[^>]*stroke-width="0"[^>]*class="lucide lucide-play"/);
    expect(closed).not.toContain('lucide-sliders-horizontal');
    expect(closed).not.toContain('<span>');
    expect(closed).not.toContain('type="submit"');
    expect(open).toContain('aria-label="Close Query Studio" title="Close Query Studio" aria-haspopup="dialog" aria-expanded="true"');
  });

  it('shows an accessible Keep open pin control that does not claim fixed positioning', () => {
    const markup = render({ open: true, pinned: false });
    expect(markup).toContain('Keep open');
    expect(markup).toContain('aria-pressed="false"');
    expect(markup).toContain('position is not locked');
  });

  it('exposes the pressed state while pinned', () => {
    const markup = render({ open: true, pinned: true });
    expect(markup).toContain('aria-pressed="true"');
  });

  it('provides keyboard-focusable width and height controls with the prototype size readout', () => {
    const markup = render({ open: true });

    expect(markup).toContain('aria-label="Make Query Studio narrower"');
    expect(markup).toContain('aria-label="Make Query Studio wider"');
    expect(markup).toContain('aria-label="Make Query Studio shorter"');
    expect(markup).toContain('aria-label="Make Query Studio taller"');
    expect(markup).toContain('<fieldset class="query-studio-size-controls" aria-label="Query Studio size controls">');
    expect(markup).toContain('aria-label="Query Studio size 640 by 430 pixels"');
    expect(markup).toContain('640 × 430');
  });

  it('exposes maximize and restore as distinct accessible panel states', () => {
    expect(render({ open: true })).toContain('aria-label="Maximize Query Studio"');
    expect(render({ open: true, maximized: true })).toContain('aria-label="Restore Query Studio"');
  });

  it('marks only the maximized dialog as modal for focus containment', () => {
    expect(render({ open: true })).not.toContain('aria-modal="true"');
    expect(render({ open: true, maximized: true })).toContain('aria-modal="true"');
  });

  it('uses bounded 20-pixel keyboard steps without exceeding prototype controls', () => {
    expect(stepQueryStudioSize({ width: 640, height: 430 }, 'width', 1)).toEqual({ width: 660, height: 430 });
    expect(stepQueryStudioSize({ width: 480, height: 320 }, 'width', -1)).toEqual({ width: 480, height: 320 });
    expect(clampQueryStudioSize({ width: 1200, height: 200 })).toEqual({ width: 1100, height: 320 });
  });

  it('exposes real pending status, native cancel and session history actions', () => {
    const markup = render({
      open: true,
      pending: true,
      history: [{ id: 'deadbeef', query: 'error', queryMode: 'text', filters: [], label: 'error' }],
    });
    expect(markup).toContain('data-query-studio="true"');
    expect(markup).toContain('aria-label="Expanded query studio"');
    expect(markup).toContain('Scanning a bounded window…');
    expect(markup).toContain('role="status" aria-live="polite"');
    expect(markup).not.toContain('aria-label="Run query"');
    expect(markup).toContain('Cancel');
    expect(markup).toContain('error');
  });

  it('marks the expanded studio as a manual native popover top-layer surface', () => {
    const markup = render({ open: true });

    expect(markup).toContain('popover="manual"');
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('data-query-studio="true"');
  });

  it('preloads bounded query templates without adding an execution side effect', () => {
    const onSearchChange = vi.fn();
    const onSearchSubmit = vi.fn();
    const preset = QUERY_STUDIO_PRESETS[0]!;

    applyQueryStudioPreset({ onSearchChange }, preset);

    expect(onSearchChange).toHaveBeenCalledWith(preset.query);
    expect(onSearchSubmit).not.toHaveBeenCalled();

    const markup = render({ open: true, queryMode: 'template' });
    for (const template of QUERY_TEMPLATES) {
      expect(markup).toContain(`data-query-studio-template="${template.id}"`);
      expect(markup).toContain(template.label);
    }
  });

  it('renders the docked placement without a second header trigger or popover lifecycle', () => {
    const markup = render({ open: true, placement: 'docked', onPlacementChange: () => {} });
    expect(markup).toContain('data-query-placement="docked"');
    expect(markup).toContain('aria-label="Float Query Studio"');
    expect(markup).not.toContain('popover="manual"');
    expect(markup).not.toContain('data-query-studio-toggle');
    expect(markup).not.toContain('aria-label="Keep open"');
    expect(markup).not.toContain('Query Studio size controls');
    expect(markup.match(/aria-label="Search records"/g)).toHaveLength(1);
  });

  it('keeps a workspace-owned Query free of placement actions without a placement owner', () => {
    const markup = render({ open: true, placement: 'docked' });
    expect(markup).not.toContain('aria-label="Float Query Studio"');
    expect(markup).not.toContain('aria-label="Keep open"');
    expect(markup.match(/aria-label="Search records"/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="Close Query Studio"');
  });

  it('offers a keyboard drag handle and Dock in nonmodal floating placement', () => {
    const markup = render({ open: true, placement: 'floating', maximized: true, onPlacementChange: () => {} });
    expect(markup).toContain('aria-label="Move Query Studio with arrow keys"');
    expect(markup).toContain('aria-label="Dock Query Studio"');
    expect(markup).toContain('popover="manual"');
    expect(markup).not.toContain('aria-modal="true"');
  });
});
