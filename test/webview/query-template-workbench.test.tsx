import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TopQueryStudio, type TopQueryStudioProps } from '../../src/webview/features/record-query/TopQueryStudio';
import { RunQueryAction } from '../../src/webview/features/record-query/RunQueryAction';
import { defaultQueryTemplateDraft, serializeQueryTemplate } from '../../src/webview/features/record-query/query-template';

const owner = { startupId: 'attachment-A', documentId: 'doc', generation: 'g1', epoch: 1 };
const templateQuery = serializeQueryTemplate(defaultQueryTemplateDraft('combined'));

function propsFor(overrides: Partial<TopQueryStudioProps> = {}): TopQueryStudioProps {
  return {
    open: true, placement: 'docked', pinned: true, size: { width: 640, height: 430 }, maximized: false,
    queryControls: {
      query: templateQuery, searchDisabled: false, sortDirection: 'asc', descendingDisabled: false,
      descendingDisabledReason: '', onSortDirectionChange: vi.fn(), onSearchSubmit: vi.fn(),
      onSearchChange: vi.fn(), onSearchClear: vi.fn(), filterActive: false, filterableColumns: [],
      filterColumnId: '', filterOperator: 'contains', filterOperators: [], filterValue: '', filterCaseSensitive: false,
      onFilterColumnChange: vi.fn(), onFilterOperatorChange: vi.fn(), onFilterValueChange: vi.fn(),
      onFilterCaseSensitiveChange: vi.fn(), onFilterSubmit: vi.fn(), onFilterClear: vi.fn(),
    },
    queryMode: 'template', draftOwner: owner, draftOwnerActive: true,
    history: [], pending: false, disabled: false, onToggle: vi.fn(), onTogglePin: vi.fn(), onSizeChange: vi.fn(),
    onToggleMaximize: vi.fn(), onClose: vi.fn(), onRun: vi.fn(), onCancel: vi.fn(), onHistorySelect: vi.fn(),
    onHistoryDraftSelect: vi.fn(), onDraftChanged: vi.fn(), ...overrides,
  };
}

function find<Props>(node: React.ReactNode, matches: (element: React.ReactElement<Record<string, unknown>>) => boolean): React.ReactElement<Props> {
  const visit = (candidate: React.ReactNode): React.ReactElement<Props> | undefined => {
    for (const element of React.Children.toArray(candidate)) {
      if (!React.isValidElement<Record<string, unknown>>(element)) continue;
      if (matches(element)) return element as React.ReactElement<Props>;
      const child = visit(element.props.children as React.ReactNode);
      if (child !== undefined) return child;
    }
    return undefined;
  };
  const element = visit(node);
  if (element === undefined) throw new Error('Expected a Query Studio control');
  return element;
}

// Existing project convention: real SSR dispatcher, captured JSX callbacks.
// No mounted effects, browser events, focus or cross-render lifetime is claimed.
function Capture({ studio, onCapture }: {
  studio: TopQueryStudioProps;
  onCapture: (tree: React.JSX.Element) => void;
}): React.JSX.Element {
  const rendered = TopQueryStudio(studio);
  onCapture(rendered);
  return rendered;
}

function capture(props: TopQueryStudioProps) {
  let tree: React.JSX.Element | undefined;
  const markup = renderToStaticMarkup(<Capture studio={props} onCapture={(rendered) => { tree = rendered; }} />);
  if (tree === undefined) throw new Error('Expected rendered Query Studio');
  const root = tree;
  return {
    markup,
    root,
    action: find<React.ComponentProps<typeof RunQueryAction>>(root, element => element.type === RunQueryAction).props,
    button: (attribute: string, value: string) => find<React.ButtonHTMLAttributes<HTMLButtonElement>>(
      root, element => element.type === 'button' && element.props[attribute] === value).props,
    input: (attribute: string, value: string) => find<React.InputHTMLAttributes<HTMLInputElement>>(
      root, element => element.type === 'input' && element.props[attribute] === value).props,
  };
}

describe('Query template workbench callback and projection boundary', () => {
  it('runs canonical DSL once with the owner of the displayed draft', () => {
    const props = propsFor();
    const rendered = capture(props);
    expect(rendered.action.disabled).toBe(false);
    expect(props.onRun).not.toHaveBeenCalled();
    rendered.action.onRun();
    expect(props.onRun).toHaveBeenCalledExactlyOnceWith(templateQuery, 'template', owner);
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('stages history with its captured owner without executing or applying active filters', () => {
    const entry = { id: 'history-A', query: '$.role == "assistant"', queryMode: 'template' as const,
      filters: [{ columnId: 'status', source: 'profile' as const, operator: 'eq' as const, value: 'ready' }],
      label: 'Assistant history' };
    const props = propsFor({ history: [entry] });
    const rendered = capture(props);
    rendered.button('data-query-history-id', entry.id).onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(props.onHistoryDraftSelect).toHaveBeenCalledExactlyOnceWith(entry, owner);
    expect(props.onHistorySelect).not.toHaveBeenCalled();
    expect(props.onRun).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(props.queryControls.onSearchChange).not.toHaveBeenCalled();
    expect(props.queryControls.onFilterSubmit).not.toHaveBeenCalled();
  });

  it('selects a template and edits literal slots without running or cancelling', () => {
    const props = propsFor();
    const rendered = capture(props);
    rendered.button('data-query-studio-template', 'role').onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    rendered.input('data-query-slot', 'text').onChange?.({ target: { value: 'new draft' } } as React.ChangeEvent<HTMLInputElement>);
    expect(props.onDraftChanged).toHaveBeenCalledTimes(2);
    expect(props.onRun).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(props.queryControls.onSearchSubmit).not.toHaveBeenCalled();
  });

  it.each(['text("")', `text("${'x'.repeat(513)}")`, 'text("unterminated)'])('disables Run for an invalid displayed draft: %s', (query) => {
    const base = propsFor();
    const props = { ...base, queryControls: { ...base.queryControls, query } };
    const rendered = capture(props);
    expect(rendered.markup).toContain('role="alert"');
    expect(rendered.action.disabled).toBe(true);
    rendered.action.onRun();
    expect(props.onRun).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('refuses Run for an inactive or absent owner even with a valid template', () => {
    const inactive = propsFor({ draftOwnerActive: false, suspended: true });
    const hidden = capture(inactive);
    expect(hidden.action.disabled).toBe(true);
    expect(hidden.input('data-query-slot', 'text').value).toBe('error');
    expect(hidden.markup).toContain('hidden=""');
    expect(hidden.markup).toContain('inert=""');
    hidden.action.onRun();
    expect(inactive.onRun).not.toHaveBeenCalled();
    const { draftOwner: _owner, ...absent } = propsFor();
    const unavailable = capture(absent);
    expect(unavailable.action.disabled).toBe(true);
    unavailable.action.onRun();
    expect(absent.onRun).not.toHaveBeenCalled();
  });

  it('refuses a suspended rendered Run callback even while the draft owner remains active', () => {
    const props = propsFor({ suspended: true, draftOwnerActive: true });
    capture(props).action.onRun();
    expect(props.onRun).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('shows text-budget validation instead of silently refusing an over-limit text Run', () => {
    const base = propsFor({ queryMode: 'text' });
    const props = { ...base, queryControls: { ...base.queryControls, query: 'x'.repeat(16_385) } };
    const rendered = capture(props);
    expect(rendered.markup).toContain('role="alert"');
    expect(rendered.action.disabled).toBe(true);
    rendered.action.onRun();
    expect(props.onRun).not.toHaveBeenCalled();
  });

  it('submits template-looking ordinary search as explicit text and keeps SQL disabled', () => {
    const props = propsFor({ queryMode: 'text' });
    const rendered = capture(props);
    const search = find<{ children: React.ReactNode }>(rendered.root, element => element.type === 'search');
    const form = find<React.FormHTMLAttributes<HTMLFormElement>>(search.props.children, element => element.type === 'form');
    type SubmitEvent = Parameters<NonNullable<typeof form.props.onSubmit>>[0];
    const preventDefault = vi.fn();
    // The captured handler only uses preventDefault from the event.
    const event: Pick<SubmitEvent, 'preventDefault'> = { preventDefault };
    expect(props.onRun).not.toHaveBeenCalled();
    form.props.onSubmit?.(event as SubmitEvent);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(props.onRun).toHaveBeenCalledExactlyOnceWith(templateQuery, 'text', owner);
    expect(rendered.button('aria-label', 'SQL mode is not enabled').disabled).toBe(true);
  });
});
