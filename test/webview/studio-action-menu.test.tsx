import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import type { RefObject } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioSessionRow, StudioSessionSource } from '../../src/shared/contracts/studio-sessions';

const dismiss = vi.hoisted(() => ({ register: vi.fn() }));
vi.mock('../../src/webview/shared/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/webview/shared/hooks')>(),
  useLightDismiss: dismiss.register,
}));
import { StudioActionMenu } from '../../src/webview/features/app-shell/StudioActionMenu';
import { CollectionsSection, StudioSessionsDrawer } from '../../src/webview/features/app-shell/StudioSessionsDrawer';

const source: StudioSessionSource = { sourceId: 'source-menu', provider: 'codex', label: 'Synthetic source', generation: 'source-g1',
  reference: { providerId: 'codex', sourceId: 'source-menu', nativeId: '@source', referenceKind: 'source' },
  status: 'cached', count: 1, hasMore: false };
const row: StudioSessionRow = { sourceId: source.sourceId, providerId: 'codex', nativeId: 'session-menu',
  generation: source.generation, label: 'Synthetic session', kind: 'session', hasChildren: false };

beforeEach(() => dismiss.register.mockClear());

describe('Navigator native action menu ownership', () => {
  it('composes source, session and collection actions in the same stable row-end slot', () => {
    const markup = renderToStaticMarkup(<>
      <StudioSessionsDrawer scope={{ provider: 'all', sort: 'activity' }} sources={[source]} rows={[row]}
        enabled busy={false} hasNext={false} hasPrevious={false} nested={false}
        onScope={vi.fn()} onAction={vi.fn()} onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()} />
      <CollectionsSection state={{ collections: [{ collectionId: 'collection-menu', displayName: 'Synthetic collection', entryCount: 1 }],
        selectedCollectionId: 'collection-menu', metadataRevision: 'metadata-1', cursors: [undefined], busy: false,
        entries: [{ entryId: 'entry-menu', collectionId: 'collection-menu', referenceKind: 'session', available: true,
          providerId: row.providerId, sourceId: row.sourceId, nativeId: row.nativeId, generation: row.generation, label: row.label }] }} />
    </>);
    expect(markup.match(/class="studio-row-end"/g)).toHaveLength(3);
    expect(markup.match(/class="studio-action-menu studio-row-actions/g)).toHaveLength(3);
    expect(markup).toContain('Source actions for Synthetic source');
    expect(markup).toContain('Actions for Synthetic session');
    expect(markup).toContain('Available');
    expect(dismiss.register).toHaveBeenCalledTimes(5);
  });

  it('shares collection dismissal without turning alias controls into menuitems or removing their Tab path', () => {
    const markup = renderToStaticMarkup(<CollectionsSection state={{ collections: [{ collectionId: 'collection-menu', displayName: 'Synthetic collection', entryCount: 1 }],
      selectedCollectionId: 'collection-menu', metadataRevision: 'metadata-1', cursors: [undefined], busy: false,
      entries: [{ entryId: 'entry-menu', collectionId: 'collection-menu', referenceKind: 'file', available: false }] }} />);
    expect(dismiss.register).toHaveBeenCalledOnce();
    expect(markup).not.toContain('role="menu"');
    expect(markup).not.toContain('role="menuitem"');
    expect(markup.match(/<summary[^>]*>/)?.[0]).not.toContain('tabindex="-1"');
    expect(markup).toContain('Save alias');
    expect(markup).toContain('Unavailable');
  });

  it('defines shared idle, hover, keyboard, open, touch and reduced-motion presentation', () => {
    const styles = readFileSync(new URL('../../src/webview/styles/app-shell.css', import.meta.url), 'utf8');
    expect(styles).toContain('.studio-row-end > .studio-row-actions');
    expect(styles).toContain('opacity: 0;');
    expect(styles).toContain('pointer-events: none;');
    expect(styles).toContain('transition: opacity 100ms ease;');
    expect(styles).toContain('.studio-row:focus-within > .studio-row-end');
    expect(styles).toContain('.studio-row-actions[open]');
    expect(styles).toContain('@media (hover: none)');
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('registers source, session, Add source and Connect source menus in the same light-dismiss owner', () => {
    const onAction = vi.fn();
    const markup = renderToStaticMarkup(<StudioSessionsDrawer scope={{ provider: 'all', sort: 'activity' }}
      sources={[source]} rows={[row]} enabled busy={false} hasNext={false} hasPrevious={false} nested={false}
      onScope={vi.fn()} onAction={onAction} onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()} />);
    expect(dismiss.register).toHaveBeenCalledTimes(4);
    for (const [ref, restoreFocus] of dismiss.register.mock.calls) {
      expect(ref).toHaveProperty('current');
      expect(restoreFocus).toBeTypeOf('function');
    }
    expect(markup).toContain('aria-label="Source actions for Synthetic source"');
    expect(markup).toContain('aria-label="Actions for Synthetic session"');
    expect(markup).toContain('>Add source</summary>');
    expect(markup).toContain('>Connect source…</summary>');
    expect(onAction).not.toHaveBeenCalled();
  });

  it('keeps source registration reachable without enabling sessions or starting discovery', () => {
    const onAction = vi.fn();
    const markup = renderToStaticMarkup(<StudioSessionsDrawer scope={{ provider: 'all', sort: 'activity' }}
      sources={[]} rows={[]} enabled={false} busy={false} hasNext={false} hasPrevious={false} nested={false}
      onScope={vi.fn()} onAction={onAction} onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()} />);
    expect(markup).toContain('>Add source</summary>');
    expect(markup).toContain('>Connect source…</summary>');
    expect(dismiss.register).toHaveBeenCalledTimes(2);
    expect(onAction).not.toHaveBeenCalled();
  });

  it.each([true, false])('returns Escape focus to the tree row, or the summary outside the tree (row=%s)', inTree => {
    renderToStaticMarkup(<StudioActionMenu><summary>Actions</summary><button type="button">Inside action</button></StudioActionMenu>);
    const [ref, restoreFocus] = dismiss.register.mock.calls[0] as [RefObject<HTMLDetailsElement | null>, () => void];
    const treeItem = { focus: vi.fn() };
    const summary = { focus: vi.fn() };
    const menu = { closest: vi.fn(() => inTree ? treeItem : null), querySelector: vi.fn(() => summary) };
    ref.current = menu as unknown as HTMLDetailsElement;
    restoreFocus();
    expect(menu.closest).toHaveBeenCalledWith('[data-session-tree-item]');
    expect(inTree ? treeItem.focus : summary.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(inTree ? summary.focus : treeItem.focus).not.toHaveBeenCalled();
    ref.current = null;
    expect(() => restoreFocus()).not.toThrow();
  });
});
