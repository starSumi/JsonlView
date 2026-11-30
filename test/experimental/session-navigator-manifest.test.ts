import { access, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const manifestUrl = new URL('../../package.json', import.meta.url);
const readManifest = async () => JSON.parse(await readFile(manifestUrl, 'utf8'));
const navigationAliases = [
  'jsonlView.sessionNavigator.collections.create',
  'jsonlView.sessionNavigator.openImportCanvas',
  'jsonlView.sessionNavigator.collections.refresh',
  'jsonlView.sessionNavigator.enable',
  'jsonlView.sessionNavigator.settings',
  'jsonlView.sessionNavigator.addSource',
  'jsonlView.sessionNavigator.authorizeAgent',
  'jsonlView.sessionNavigator.source.files',
  'jsonlView.sessionNavigator.source.folder',
  'jsonlView.sessionNavigator.source.paste',
  'jsonlView.sessionNavigator.source.authorizeDetected',
  'jsonlView.sessionNavigator.sort',
  'jsonlView.sessionNavigator.refresh',
  'jsonlView.sessionNavigator.sortActivity',
  'jsonlView.sessionNavigator.sortCreated',
  'jsonlView.sessionNavigator.sortTitle',
  'jsonlView.sessionNavigator.addSourceFromClipboard',
];
describe('Navigator native entry and SPA contribution boundary', () => {
  it('ships one welcome action and retains the direct editor-title Sessions entry', async () => {
    const manifest = await readManifest();
    const icon = 'images/agent-sessions-activitybar.svg';
    expect(manifest.contributes.viewsContainers).toEqual({ activitybar: [{ id: 'jsonlViewSessionNavigator', title: 'JsonlView', icon }] });
    expect(manifest.contributes.views).toEqual({ jsonlViewSessionNavigator: [{ id: 'jsonlView.sessionsEntry', name: 'Agent Sessions', icon, visibility: 'visible' }] });
    expect(manifest.contributes.viewsWelcome).toEqual([{ view: 'jsonlView.sessionsEntry',
      contents: 'Browse agent sessions in JsonlView.\n[Open Agent Sessions Workbench](command:jsonlView.sessionNavigator.openSessionsWorkbench)' }]);
    expect(manifest.files).toContain(icon);
    expect(await readFile(new URL(`../../${icon}`, import.meta.url), 'utf8')).toContain('viewBox="0 0 24 24"');
    expect(manifest.contributes.menus['view/title']).toBeUndefined();
    expect(manifest.contributes.commands.find((item: { command: string }) => item.command === 'jsonlView.sessionNavigator.openSessionsWorkbench'))
      .toMatchObject({ icon: '$(list-tree)' });
    expect(manifest.contributes.menus['editor/title']).toContainEqual({
      command: 'jsonlView.sessionNavigator.openSessionsWorkbench', when: 'activeCustomEditorId == jsonlView.editor', group: 'navigation@1',
    });
  });

  it('retains exactly the deprecated navigation-only aliases and retires native business commands', async () => {
    const manifest = await readManifest();
    const commands = manifest.contributes.commands.filter((item: { command: string }) => /^jsonlView\.(?:sessionNavigator|previews)\./u.test(item.command));
    expect(commands.map((item: { command: string }) => item.command).sort()).toEqual([
      ...navigationAliases,
      'jsonlView.sessionNavigator.mcpCapability', 'jsonlView.sessionNavigator.open', 'jsonlView.sessionNavigator.openSessionsWorkbench',
    ].sort());
    expect(new Set(commands.map((item: { command: string }) => item.command)).size).toBe(20);
    expect(commands.filter((item: { command: string }) => item.command.includes('.open')).every((item: { title: string }) => item.title.includes('Sessions'))).toBe(true);
    const menuItems = Object.entries(manifest.contributes.menus).filter(([name]) => name !== 'editor/title').flatMap(([,items]) => items as { command: string; when?: string }[]);
    expect(menuItems.filter(item => /jsonlView\.(?:sessionNavigator|previews)\./u.test(item.command)))
      .toEqual(navigationAliases.map(command => ({ command, when: 'false' })));
    expect(manifest.contributes.menus['view/item/context']).toEqual([]);
  });

  it('ships headless services and removes runnable native tree, drag/drop, picker, and import panel adapters', async () => {
    for (const name of ['session-navigator-service.ts', 'collections-metadata-service.ts', 'source-intake.ts', 'session-previews.ts']) {
      const source = await readFile(new URL('../../src/experimental/session-navigator/' + name, import.meta.url), 'utf8');
      expect(source).not.toMatch(/TreeDataProvider|TreeItem|TreeDragAndDropController|createTreeView|registerTreeDataProvider|showQuickPick|showInputBox|show(?:Information|Warning|Error)Message|createWebviewPanel/u);
    }
    for (const name of ['tree-provider.ts', 'collections-tree-provider.ts', 'source-tree-provider.ts', 'recent-previews.ts',
      'session-navigator-drag-and-drop.ts', 'source-intake-quickpick.ts', 'source-intake-html.ts', 'source-drop-view.ts']) {
      await expect(access(new URL('../../src/experimental/session-navigator/' + name, import.meta.url))).rejects.toThrow();
    }
  });

  it('registers only direct Sessions navigation and never opens or controls a native Sidebar during activation or JSONL open', async () => {
    const extension = await readFile(new URL('../../src/extension/extension.ts', import.meta.url), 'utf8');
    const routing = await readFile(new URL('../../src/extension/views/sessions-workbench-provider.ts', import.meta.url), 'utf8');
    expect(extension).toContain('...registerSessionsNavigationCommands(');
    expect(extension).toContain("await vscode.commands.executeCommand('vscode.openWith', target, 'jsonlView.editor')");
    for (const source of [extension, routing]) {
      expect(source).not.toMatch(/registerWebviewViewProvider|createNavigatorVisibilityHandler|SessionsWorkbenchLauncher|workbench\.view\.|(?:close|toggle|focus)Side[Bb]ar|jsonlView\.sessionNavigator\.focus/u);
    }
    await expect(access(new URL('../../src/extension/views/sessions-workbench-launcher.ts', import.meta.url))).rejects.toThrow();
  });

  it('retains source settings and durable sorting while leaving resource open/export actions intact', async () => {
    const manifest = await readManifest();
    const properties = manifest.contributes.configuration.properties;
    expect(properties['jsonlView.sessionNavigator.hideArchivedCollectionSessions']).toMatchObject({ type: 'boolean', default: false });
    expect(properties['jsonlView.sessionNavigator.sources']).toBeDefined();
    expect(properties['jsonlView.sessionNavigator.sort']).toBeDefined();
    expect(manifest.contributes.menus['editor/title']).toEqual([
      { command: 'jsonlView.sessionNavigator.openSessionsWorkbench', when: 'activeCustomEditorId == jsonlView.editor', group: 'navigation@1' },
      { command: 'jsonlView.exportRawSource', when: 'activeCustomEditorId == jsonlView.editor', group: 'export@1' },
      { command: 'jsonlView.exportRawRecords', when: 'activeCustomEditorId == jsonlView.editor', group: 'export@2' },
    ]);
    expect(manifest.contributes.menus['explorer/context'].find((item: { command: string }) => item.command === 'jsonlView.open'))
      .toMatchObject({ when: 'resourceExtname == .jsonl || resourceExtname == .ndjson', group: 'navigation@1' });
    expect(manifest.contributes.customEditors).toEqual(expect.arrayContaining([expect.objectContaining({ viewType: 'jsonlView.editor' })]));
  });

  it('retains MCP capability inspection without introducing a transport', async () => {
    const manifest = await readManifest();
    expect(manifest.contributes.commands.find((item: { command: string }) => item.command === 'jsonlView.sessionNavigator.mcpCapability'))
      .toMatchObject({ icon: '$(symbol-interface)' });
    expect(Object.keys(manifest.contributes.configuration.properties).some(key => /mcp.*transport|transport.*mcp/iu.test(key))).toBe(false);
  });
});
