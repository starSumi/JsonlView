import { describe, expect, it } from 'vitest';
import { initialStudioWorkspaceTabs, restoreStudioWorkspaceRoute, studioWorkspaceNeedsCatalog, studioWorkspaceShowsSessions } from '../../src/webview/features/app-shell/studio-workspace-state';

describe('Studio workspace presentation', () => {
  it('restores bounded known destinations without source authority', () => {
    expect(restoreStudioWorkspaceRoute('collections')).toBe('collections');
    expect(restoreStudioWorkspaceRoute('mcp')).toBe('mcp');
    expect(restoreStudioWorkspaceRoute('operations')).toBe('operations');
    for (const value of [undefined, null, {}, 'source-path', { route: 'document' }]) expect(restoreStudioWorkspaceRoute(value)).toBeUndefined();
    expect(initialStudioWorkspaceTabs('history', ['mcp', 'mcp', 'unknown', { grant: true }]))
      .toEqual(['sessions', 'collections', 'previews', 'document', 'mcp', 'history']);
  });

  it('uses one Sessions context for its workspace and the document', () => {
    expect(studioWorkspaceShowsSessions('sessions')).toBe(true);
    expect(studioWorkspaceShowsSessions('document')).toBe(true);
    expect(studioWorkspaceNeedsCatalog('document', true)).toBe(true);
    expect(studioWorkspaceNeedsCatalog('document', false)).toBe(false);
    expect(studioWorkspaceNeedsCatalog('sessions', false)).toBe(true);
    for (const route of ['collections', 'previews', 'mcp', 'import', 'query', 'history', 'diagnostics', 'operations'] as const) {
      expect(studioWorkspaceShowsSessions(route)).toBe(false);
      expect(studioWorkspaceNeedsCatalog(route, true)).toBe(false);
    }
  });
});
