import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StudioSessionsDrawer } from '../../src/webview/features/app-shell/StudioSessionsDrawer';

describe('Sessions tree keyboard contract', () => {
  it('exposes one primary tab stop and true tree hierarchy without activating a row', () => {
    const onAction = vi.fn();
    const markup = renderToStaticMarkup(<StudioSessionsDrawer scope={{ provider: 'all', sort: 'activity' }}
      enabled sources={[]} rows={[]} busy={false} hasNext={false} hasPrevious={false} nested={false}
      onScope={vi.fn()} onAction={onAction} onNext={vi.fn()} onPrevious={vi.fn()} onChildren={vi.fn()} onRoot={vi.fn()} />);
    expect(markup).toContain('role="tree"');
    expect(markup).toContain('role="treeitem"');
    expect(markup).toContain('aria-level="1"');
    expect(markup).toContain('aria-posinset="1"');
    expect(markup).toContain('aria-setsize="4"');
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
    expect(markup).not.toContain('aria-activedescendant');
    expect(onAction).not.toHaveBeenCalled();
  });
});
