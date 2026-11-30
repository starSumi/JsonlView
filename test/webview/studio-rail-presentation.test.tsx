import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../src/webview/features/app-shell/AppShell';
import { SessionsWorkbenchLayout } from '../../src/webview/sessions-workbench';
import type { StudioWorkspaceController } from '../../src/webview/features/app-shell/use-studio-workspace';

const routes = ['sessions', 'collections', 'previews', 'document'] as const;
const workspace = (): StudioWorkspaceController => ({ active: 'document', routes,
  tabState: { version: 1, opened: routes, pinned: [], active: 'document', closed: [] },
  dispatchTab: vi.fn(), documentVisible: true, activate: vi.fn(), showDocument: vi.fn(), showSessions: vi.fn() });
function nativeMarkup(): string {
  return renderToStaticMarkup(<AppShell workspace={workspace()} activeDrawer="sessions" initialLeftPaneWidth={340}
    onToggleDrawer={vi.fn()} onCloseDrawer={vi.fn()} onOpenQuery={vi.fn()}><div>Native reader</div></AppShell>);
}
function studioMarkup(query = true): string {
  return renderToStaticMarkup(<SessionsWorkbenchLayout leftOpen rightOpen={false} initialLeftPaneWidth={340}
    onToggleLeft={vi.fn()} onToggleRight={vi.fn()} onWorkspaceRoute={vi.fn()} workspaceRoute="sessions"
    {...(query ? { onOpenQuery: vi.fn() } : {})}
    sessions={<div>Bounded Sessions tree</div>} center={<div>Real reader slot</div>} detail={null} />);
}
function railButton(markup: string, label: string): string {
  const button = markup.match(new RegExp('<button[^>]*class="studio-rail-action"[^>]*aria-label="' + label + '"[^>]*>[\\s\\S]*?</button>'))?.[0];
  if (!button) throw new Error('Missing real rail button ' + label);
  return button;
}
describe('native-to-Studio command rail presentation', () => {
  it.each(['Agent Sessions', 'Collections', 'Previews', 'Import &amp; Paste', 'Query Studio'])(
    'preserves the actual native SVG glyph and size for %s after handoff', label => {
      const before = railButton(nativeMarkup(), label), after = railButton(studioMarkup(), label);
      const nativeIcon = before.match(/<svg\b[\s\S]*?<\/svg>/u)?.[0];
      const studioIcon = after.match(/<svg\b[\s\S]*?<\/svg>/u)?.[0];
      expect(nativeIcon).toMatch(/width="17" height="17"/u);
      expect(studioIcon).toBe(nativeIcon);
    });
  it('keeps navigation activation on the rail and unique layout controls in the workspace-tab row', () => {
    const markup = studioMarkup(false);
    const rail = railButton(markup, 'Agent Sessions');
    expect(rail).toContain('aria-current="page"');
    expect(rail).not.toMatch(/aria-(controls|expanded)=/u);
    const tabs = markup.slice(markup.indexOf('<div class="studio-workspace-tabs"'), markup.indexOf('<div class="sessions-workbench-grid"'));
    for (const [id, expanded] of [['sessions-workbench-left', 'true'], ['sessions-workbench-detail', 'false']]) {
      const toggle = new RegExp('<button[^>]*aria-controls="' + id + '"[^>]*aria-expanded="' + expanded + '"', 'gu');
      expect([...markup.matchAll(toggle)]).toHaveLength(1);
      expect([...tabs.matchAll(toggle)]).toHaveLength(1);
    }
    expect(railButton(markup, 'Query Studio')).toContain('disabled=""');
    expect(railButton(nativeMarkup(), 'Agent Sessions')).toContain('aria-current="page"');
  });
});
