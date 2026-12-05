import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StudioSessionsDrawer, type StudioSessionsDrawerProps } from '../../src/webview/features/app-shell/StudioSessionsDrawer';
import type { StudioSessionRow, StudioSessionSource } from '../../src/shared/contracts/studio-sessions';

const source: StudioSessionSource = {
  sourceId: 'source-tree', provider: 'codex', label: 'Authorized synthetic source', generation: 'source-g1',
  reference: { providerId: 'codex', sourceId: 'source-tree', nativeId: '@source', referenceKind: 'source' },
  status: 'cached', count: 1, hasMore: false,
};
const row: StudioSessionRow = { sourceId: source.sourceId, providerId: 'codex', nativeId: 'synthetic-session',
  generation: source.generation, label: 'Cached synthetic history', kind: 'session', hasChildren: true };
function render(overrides: Partial<StudioSessionsDrawerProps> = {}): string {
  return renderToStaticMarkup(<StudioSessionsDrawer scope={{ provider: 'all', sort: 'activity' }}
    enabled={true} sources={[]} rows={[]} busy={false} hasNext={false} hasPrevious={false} nested={false}
    onScope={vi.fn()} onAction={vi.fn()} onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()}
    {...overrides} />);
}

describe('compact shared Sessions tree projection', () => {
  it('offers refresh only for a selected authorized source', () => {
    const refresh = /<button[^>]*>Refresh source<\/button>/;
    const overview = render({ sources: [source] });
    expect(overview.match(refresh)?.[0]).toContain('disabled');
    expect(overview).toContain('>Select source</button>');
    const scope = { provider: source.provider, sourceId: source.sourceId, sort: 'activity' } as const;
    const selected = render({ scope, sources: [source] });
    expect(selected.match(refresh)?.[0]).toBe('<button type="button" class="studio-drawer-button">Refresh source</button>');
    expect(selected).not.toContain('>Select source</button>');
    expect(render({ scope }).match(refresh)?.[0]).toContain('disabled');
    expect(render({ scope, sources: [source], busy: true }).match(refresh)?.[0]).toContain('disabled');
  });

  it('keeps authorization unknown until the current catalog facts arrive', () => {
    const scope = { provider: 'codex', sourceId: source.sourceId, sort: 'activity' } as const;
    const loading = render({ scope, catalogState: 'loading', enabled: false });
    expect(loading).toContain('Loading sessions…');
    expect(loading).toContain('Availability unknown');
    expect(loading).not.toContain('Not authorized');
    expect(loading).not.toContain('Selected source unavailable');
    expect(loading).not.toContain('Sessions are disabled');
    expect(render({ scope, catalogState: 'known', sources: [source], rows: [row] })).toContain(row.label);
    const unavailable = render({ scope, catalogState: 'known' });
    expect(unavailable).toContain('Not authorized');
    expect(unavailable).toContain('Connect Codex');
    expect(unavailable).not.toContain(row.label);
  });

  it('offers a catalog reload in the SPA overview and keeps the selected source refresh', () => {
    const onRefreshList = vi.fn();
    const reload = /<button[^>]*>Refresh session list<\/button>/;
    expect(render({ sources: [source], onRefreshList }).match(reload)?.[0]).not.toContain('disabled');
    expect(render({ onRefreshList, busy: true }).match(reload)?.[0]).toContain('disabled');
    const scope = { provider: source.provider, sourceId: source.sourceId, sort: 'activity' } as const;
    const selected = render({ scope, sources: [source], onRefreshList });
    expect(selected).toContain('>Refresh source</button>');
    expect(selected).not.toMatch(reload);
  });
  it('offers default-home connectors without empty explicit-root placeholders or discovery choices', () => {
    const onAction = vi.fn(); const onScope = vi.fn();
    const markup = render({ onAction, onScope });
    for (const label of [
      'aria-label="Connect Codex"',
      'aria-label="Connect Claude"',
      'aria-label="Connect pi"',
      'aria-label="Connect Kimi Code"',
    ]) {
      expect(markup).toContain(label);
    }
    for (const label of ['Gemini', 'OpenCode', 'AgentsView', 'Generic JSONL']) expect(markup).not.toContain(label);
    for (const label of ['Add file', 'Add folder', 'Paste JSONL source…']) expect(markup).toContain(label);
    expect(markup).toContain('Not authorized');
    expect(markup).toContain('Availability not checked');
    expect(markup).not.toContain('No authorized session sources.');
    expect(markup).not.toContain('Open session in JsonlView');
    expect(onAction).not.toHaveBeenCalled();
    expect(onScope).not.toHaveBeenCalled();
  });

  it.each([
    ['gemini', 'Gemini'], ['opencode', 'OpenCode'], ['agentsview', 'AgentsView'],
  ] as const)('keeps registered %s sources and sessions usable without speculative discovery commands', (provider, label) => {
    const sourceId = `explicit-${provider}`;
    const registered = { ...source, sourceId, provider,
      reference: { ...source.reference, providerId: provider, sourceId } };
    const session = { ...row, sourceId, providerId: provider };
    const markup = render({ sources: [registered], rows: [session] });
    expect(markup).toContain(`aria-label="${label} (JSONL/NDJSON · explicit root) sources"`);
    expect(markup).toContain(registered.label);
    expect(markup).toContain(session.label);
    for (const action of ['Open session in JsonlView', 'Source actions', 'Remove source', 'Open timeline']) expect(markup).toContain(action);
    expect(markup).not.toContain(`aria-label="Connect ${label}`);
    expect(markup).not.toContain(`aria-label="Connect another ${label}`);
  });

  it.each([
    ['gemini', 'Gemini'], ['opencode', 'OpenCode'], ['agentsview', 'AgentsView'],
  ] as const)('keeps explicit-root %s import consent actionable and honestly labelled', (providerId, label) => {
    const markup = render({ sourceGrant: { grantId: `grant-${providerId}`, displayName: 'Selected explicit root',
      sourceKind: 'folder', providerId }, sourceGrantOperationId: 'operation-tree' });
    expect(markup).toContain(`aria-label="${label} (JSONL/NDJSON · explicit root) sources"`);
    for (const action of ['Selected explicit root', 'Awaiting authorization', 'Review consent', 'Authorize source']) expect(markup).toContain(action);
    expect(markup).not.toContain(`aria-label="Connect ${label}`);
    expect(markup).not.toContain('title="Open session in JsonlView"');
  });

  it('projects authorized cached rows immediately under all-sources scope without another Connect', () => {
    const cachedAt = '2026-11-20T00:00:00.000Z';
    const checkedAt = '2026-11-20T00:01:00.000Z';
    const markup = render({ sources: [{ ...source, cachedAt, checkedAt }], rows: [row] });
    expect(markup).toContain('title="Open session in JsonlView"');
    expect(markup).toContain(row.label);
    expect(markup).toContain('aria-label="Codex sources"');
    expect(markup).toContain('aria-label="Authorized synthetic source sessions"');
    expect(markup).not.toContain('aria-label="Connect Codex"');
    expect(markup).toContain('aria-label="Connect another Codex source"');
    expect(markup).toContain('Source actions');
    expect(markup).toContain('Remove source');
    expect(markup).toContain('Open timeline');
    expect(markup).toContain('File into collection');
    expect(markup).toContain('1 sessions · Cached');
    for (const text of ['Snapshot details', cachedAt, checkedAt]) expect(markup).not.toContain(text);
  });

  it('never projects orphan rows after authorization is revoked', () => {
    const markup = render({ rows: [row] });
    expect(markup).not.toContain(row.label);
    expect(markup).not.toContain('Open session in JsonlView');
    expect(markup).toContain('aria-label="Connect Codex"');
  });

  it('keeps disabled, unscanned, loading, empty and failure states distinct', () => {
    expect(render({ enabled: false })).toContain('Sessions are disabled');
    const disabled = render({ enabled: false, sources: [source], rows: [row] });
    expect(disabled).toContain('Enable sessions');
    expect(disabled).not.toContain('title="Open session in JsonlView"');
    const scoped = { sources: [source], scope: { provider: 'all' as const, sourceId: source.sourceId, sort: 'activity' as const } };
    expect(render(scoped)).toContain('No sessions in this page.');
    expect(render({ ...scoped, sources: [{ ...source, status: 'unscanned' }] })).toContain('Count unknown · not scanned');
    expect(render({ ...scoped, sources: [{ ...source, status: 'loading' }], busy: true })).toContain('Loading sessions');
    const failure = render({ ...scoped, sources: [{ ...source, status: 'error' }], status: 'Provider unavailable' });
    expect(failure).toContain('Could not load');
    expect(failure).toContain('Retry source');
    expect(failure).toContain('Provider unavailable');
    expect(failure).not.toContain('No sessions in this page.');
  });

  it('shows only supplied consent-candidate metadata without registering it as an authorized source', () => {
    const markup = render({ sourceGrant: { grantId: 'grant-tree', displayName: 'Selected synthetic candidate',
      sourceKind: 'folder', providerId: 'codex' }, sourceGrantOperationId: 'operation-tree' });
    expect(markup).toContain('Awaiting authorization');
    expect(markup).toContain('Selected synthetic candidate');
    expect(markup).toContain('Confirm source authorization');
    expect(markup).toContain('Authorize source');
    expect(markup).not.toContain('title="Open session in JsonlView"');
  });

  it('retains bounded paging, source load-more and nested-session navigation', () => {
    const markup = render({ sources: [{ ...source, hasMore: true }], rows: [row], hasNext: true, hasPrevious: true,
      nested: true, scope: { provider: 'all', sourceId: source.sourceId, sort: 'title' } });
    for (const label of ['Previous page', 'Next page', 'Load more sessions', 'Expand children', 'Back to root sessions',
      'Collections', 'Recent previews', 'Add source', 'Sort sessions']) expect(markup).toContain(label);
  });

  it('preserves absent-source and unavailable-provider Host status without inventing candidate availability', () => {
    const absent = render({ scope: { provider: 'all', sourceId: 'removed-source', sort: 'activity' },
      status: 'The selected source is no longer available.' });
    expect(absent).toContain('Selected source unavailable');
    expect(absent).toContain('The selected source is no longer available.');
    const unavailable = render({ status: 'Provider unavailable: no supported adapter in this host.' });
    expect(unavailable).toContain('Provider unavailable: no supported adapter in this host.');
    expect(unavailable).toContain('Availability not checked');
    expect(unavailable).not.toContain('Could not load');
  });
});
