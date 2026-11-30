import { readFileSync, readdirSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';

const styles = ['tokens', 'scrollbars', 'base', 'layout', 'workspace-header', 'record-query', 'views', 'insights-transition', 'source-intake', 'accessibility']
  .map((module) => readFileSync(new URL('../../src/webview/styles/' + module + '.css', import.meta.url), 'utf8'))
  .join('\n');

function cssBlock(selector: string): string {
  const start = styles.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = styles.indexOf('\n}', start);
  expect(end).toBeGreaterThan(start);
  return styles.slice(start, end);
}

describe('record grid presentation styles', () => {
  it('keeps BFCL insights in a bounded vertical scroll region', () => {
    const scrollRegion = cssBlock('.bfcl-insights-scroll');
    expect(scrollRegion).toContain('min-height: 0;');
    expect(scrollRegion).toContain('overflow-y: auto;');
  });

  it('gives the sticky header an opaque isolated paint layer', () => {
    const header = cssBlock('.data-grid-header');
    expect(header).toContain('isolation: isolate;');
    expect(header).toContain('z-index: 4;');
    expect(header).toContain('background: var(--vscode-editor-background);');
  });

  it('has one parseable scrollbar appearance owner without changing container geometry', () => {
    const root = new URL('../../src/webview/styles/', import.meta.url);
    const scrollbar = readFileSync(new URL('scrollbars.css', root), 'utf8');
    expect(transformSync(scrollbar, { loader: 'css' }).warnings).toEqual([]);
    expect(scrollbar).not.toMatch(/(?:^|[;{\s])(?:overflow(?:-[xy])?|scrollbar-gutter|contain|forced-color-adjust)\s*:/u);
    for (const file of readdirSync(root).filter(name => name.endsWith('.css') && name !== 'scrollbars.css')) {
      expect(readFileSync(new URL(file, root), 'utf8'), file).not.toMatch(/scrollbar-(?:width|color)\s*:|::-webkit-scrollbar/u);
    }
    for (const [primitive, width, height] of [['hover', 5, 4], ['grid', 8, 8], ['popover', 6, 6]] as const) {
      const block = cssBlock(`.jv-scroll-${primitive}`);
      expect(block).toContain(`--jv-sb-w: ${width}px;`);
      expect(block).toContain(`--jv-sb-h: ${height}px;`);
    }
    expect(cssBlock('.jv-scroll-grid')).toContain('--jv-sb-horizontal: transparent;');
    expect(cssBlock('.jv-scroll-grid')).not.toContain('--jv-sb-idle: transparent;');
    expect(cssBlock('.jv-scroll-grid::-webkit-scrollbar-thumb:horizontal')).toContain('background-color: var(--jv-sb-horizontal);');
    expect(scrollbar).toContain('.jv-scroll-grid::-webkit-scrollbar-thumb:horizontal:active');
  });

  it('updates effective colors on the scroll owner for discovery and clears them through the existing idle rules', () => {
    expect(cssBlock('.jv-scroll-hover')).toContain('--jv-sb-idle: transparent;');
    expect(cssBlock('.jv-scroll-hover:hover')).toContain('--jv-sb-idle: var(--jv-sb-thumb);');
    expect(cssBlock('.jv-scroll-grid')).toContain('--jv-sb-horizontal: transparent;');
    expect(cssBlock('.jv-scroll-grid:hover')).toContain('--jv-sb-horizontal: var(--jv-sb-thumb);');
    const focus = cssBlock(':is(.jv-scroll-hover, .jv-scroll-grid, .jv-scroll-pane, .jv-scroll-popover):focus-within');
    expect(focus).toContain('--jv-sb-idle: var(--jv-sb-thumb-hover);');
    expect(focus).toContain('--jv-sb-horizontal: var(--jv-sb-thumb-hover);');
    const native = readFileSync(new URL('../../src/webview/styles/scrollbars.css', import.meta.url), 'utf8')
      .split('@supports not selector(::-webkit-scrollbar)')[0]!;
    // A matching owner pseudo-class alone can leave the native part unchanged.
    // Keep container state on its semantic properties, not only on the part.
    expect(native).not.toMatch(/:(?:hover|focus-within)\)?::-webkit-scrollbar/u);
    expect(cssBlock(':is(.jv-scroll-hover, .jv-scroll-grid, .jv-scroll-pane, .jv-scroll-popover)::-webkit-scrollbar-thumb'))
      .toContain('background-color: var(--jv-sb-idle);');
  });

  it('retains native thumb hover and active priority after container discovery', () => {
    const thumbHover = cssBlock('.jv-scroll-grid::-webkit-scrollbar-thumb:horizontal:hover');
    const thumbActive = cssBlock('.jv-scroll-grid::-webkit-scrollbar-thumb:horizontal:active');
    expect(thumbHover).toContain('background-color: var(--jv-sb-thumb-hover);');
    expect(thumbActive).toContain('background-color: var(--jv-sb-thumb-active);');
    expect(thumbActive).toContain('border-width: 1px;');
    expect(styles.indexOf(thumbActive)).toBeGreaterThan(styles.indexOf(thumbHover));
    expect(styles.indexOf(thumbHover)).toBeGreaterThan(styles.indexOf('.jv-scroll-grid:hover {'));
  });

  it('isolates non-auto standard fallback and gives forced-color variables enough specificity to override hidden thumbs', () => {
    const source = readFileSync(new URL('../../src/webview/styles/scrollbars.css', import.meta.url), 'utf8');
    const fallbackAt = source.indexOf('@supports not selector(::-webkit-scrollbar)');
    const forcedAt = source.indexOf('@media (forced-colors: active)');
    expect(fallbackAt).toBeGreaterThan(0);
    expect(source.slice(0, fallbackAt)).toContain('scrollbar-width: auto;');
    expect(source.slice(0, fallbackAt)).toContain('scrollbar-color: auto;');
    expect(source.slice(0, fallbackAt)).not.toContain('scrollbar-width: thin;');
    expect(source.slice(fallbackAt, forcedAt)).toMatch(/@media \(forced-colors: none\)[\s\S]*scrollbar-width: thin;/u);
    const forced = source.slice(forcedAt);
    expect(forced).toContain(':is(.jv-scroll-hover, .jv-scroll-grid, .jv-scroll-pane, .jv-scroll-popover)');
    expect(forced).not.toContain(':where(');
    for (const [variable, color] of Object.entries({ thumb: 'CanvasText', 'thumb-hover': 'Highlight', 'thumb-active': 'Highlight', idle: 'CanvasText', horizontal: 'CanvasText' })) {
      expect(forced).toContain(`--jv-sb-${variable}: ${color};`);
    }
    expect(forced).not.toContain('transparent');
    expect(forced).not.toContain('scrollbar-color:');
  });

  it('keeps pointer-active cells quiet and reserves the focus ring for keyboard entry', () => {
    const activeCell = cssBlock('.data-grid-scroll .is-active-cell');
    expect(activeCell).toContain('background: transparent;');
    expect(activeCell).toContain('outline: none;');
    expect(activeCell).toContain('box-shadow: none;');

    const keyboardCell = cssBlock('.data-grid-scroll:focus-visible .is-active-cell');
    expect(keyboardCell).toContain('outline: 1px solid var(--vscode-focusBorder);');
  });
});
