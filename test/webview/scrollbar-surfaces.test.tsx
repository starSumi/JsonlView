import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../src/webview/features/app-shell';
import { StudioInspectorPanel } from '../../src/webview/features/app-shell/StudioInspectorPanel';
import { DetailDrawer } from '../../src/webview/detail-drawer';
import type { StudioInspectorPresentation } from '../../src/webview/features/studio-reader/presentation';
import { ColumnChooser } from '../../src/webview/features/record-query/ColumnChooser';
import { HighlightedCode } from '../../src/webview/widgets/detail-drawer/code-syntax';

// SSR cannot target a DOM portal. Render the real strip in place to inspect its
// semantics; browser acceptance separately checks placement and native scrolling.
vi.mock('react-dom', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: React.ReactNode) => children,
}));

function presentation(sessionSelected: boolean): StudioInspectorPresentation {
  return { tabsHost: {} as HTMLElement, recordHost: null, recordVisible: !sessionSelected,
    sessionSelected, register: vi.fn(() => vi.fn()), openRecord: vi.fn(), close: vi.fn(),
    selectRecord: vi.fn(), selectSession: vi.fn() };
}

function sessionTab(markup: string): string {
  const button = markup.match(/<button\b[^>]*id="record-detail-views-tab-session"[^>]*>[\s\S]*?<\/button>/u)?.[0];
  expect(button).toBeDefined();
  return button!;
}

function expectInfo(button: string): void {
  expect(button).toContain('title="Session info"');
  expect(button).toMatch(/<svg[^>]*width="14"[^>]*height="14"[^>]*stroke="currentColor"[^>]*class="lucide lucide-info"[^>]*aria-hidden="true"/u);
  expect(button).toMatch(/^<button\b[^<>]*><svg\b[^<>]*>(?:<\/?(?:circle|path)\b[^<>]*>)*<\/svg>Session info<\/button>$/u);
}

describe('native scrollbar surface composition', () => {
  it('styles the existing embedded command and session viewport without adding a scroll wrapper', () => {
    const markup = renderToStaticMarkup(<AppShell activeDrawer="sessions" onToggleDrawer={vi.fn()}
      onCloseDrawer={vi.fn()} onOpenQuery={vi.fn()} drawerContent={<p>Bounded sessions</p>}>
      <p>Existing reader</p>
    </AppShell>);
    expect(markup).toMatch(/<nav[^>]*class="studio-rail jv-scroll-hover"/u);
    expect(markup).toMatch(/<div[^>]*class="studio-drawer-content jv-scroll-hover"[^>]*data-session-tree-viewport/u);
    expect(markup).toContain('Existing reader');
  });

  it('keeps native popover and bounded code scroll owners on their original elements', () => {
    const columns = renderToStaticMarkup(<ColumnChooser columns={[]} schema={[]} selectedRecordIds={new Set()}
      visibility={{}} recordColumnLimit={64} schemaComplete={true} schemaLoadFailed={false}
      onRetrySchema={vi.fn()} onVisibilityChange={vi.fn()} />);
    expect(columns).toMatch(/<div[^>]*class="columns-popover column-chooser jv-scroll-popover"/u);
    expect(columns).toContain('<details');
    const code = renderToStaticMarkup(<HighlightedCode source="const value = 1;" language="javascript" ariaLabel="Bounded code" />);
    expect(code).toContain('<pre class="content-code jv-scroll-pane" role="group" aria-label="Bounded code">');
  });

  it.each([false, true])('keeps the attached Session info icon decorative and its selected state unchanged (%s)', (selected) => {
    const inspector = presentation(selected);
    const markup = renderToStaticMarkup(<DetailDrawer studioInspector={inspector} loading={false} activeTab="raw"
      onTabChange={vi.fn()} onRequestFull={vi.fn()} onClose={vi.fn()} />);
    const button = sessionTab(markup);
    expectInfo(button);
    expect(button).toContain(`class="${selected ? 'is-active' : ''}"`);
    expect(button).toContain(`aria-selected="${selected}"`);
    expect(button).toContain('aria-controls="record-detail-views-panel-session"');
    expect(markup.match(/role="tab"/gu)).toHaveLength(6);
    expect(markup).toContain('class="detail-tabs jv-scroll-hover"');
    expect(inspector.selectSession).not.toHaveBeenCalled();
    expect(inspector.selectRecord).not.toHaveBeenCalled();
    expect(inspector.close).not.toHaveBeenCalled();
  });

  it('retains Session info after reader retirement with five disabled record tabs and the same name', () => {
    const markup = renderToStaticMarkup(<StudioInspectorPanel visible={true} hasReader={false} onClose={vi.fn()}>
      <p>Catalog metadata</p>
    </StudioInspectorPanel>);
    expectInfo(sessionTab(markup));
    expect(sessionTab(markup)).toContain('class="is-active"');
    expect(sessionTab(markup)).toContain('aria-selected="true"');
    expect(markup.match(/role="tab"/gu)).toHaveLength(6);
    expect(markup.match(/disabled=""/gu)).toHaveLength(5);
    expect(markup).toMatch(/class="sessions-workbench-detail-content jv-scroll-pane"[^>]*>[^<]*<p>Catalog metadata/u);
  });
});
