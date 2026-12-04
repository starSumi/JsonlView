import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const modules = ['tokens', 'scrollbars', 'base', 'layout', 'app-shell', 'studio-workspaces', 'collection-rows', 'workspace-header', 'record-query', 'page-waterfall', 'waterfall-table', 'query-studio', 'views', 'record-lineage', 'document-graph', 'insights-transition', 'source-intake', 'operations-console', 'accessibility'] as const;
const root = new URL('../../src/webview/', import.meta.url);
const sourceHashes: Record<(typeof modules)[number], string> = {
  tokens: '6719b2b4c380052cef9c9be098848cc5bddd149ac68e7b209fb0f168992eaa4d',
  scrollbars: 'a4e379fcb093c628b0d4f1546e74f222682d466f2719706cda8d2bcc66cb4873',
  base: 'a13a976e32f7451279e752feab48ad138304d1c830c02b16acc3136a4497ca53',
  layout: '3d599129bd287fd2640595a3739dd974ed17c494cf35fbc3a64dac74dcfbee22',
  // Shared compact tree, row-end action states and container-aware left splitter belong to app-shell (ADR-092).
  'app-shell': '352202489ea9c63866a8f388b328850d3e10ea851161b8a86c341b47f9bcc1cf',
  // Native overlays start at their body grid row without a second tab inset; cascade and theme tokens stay owned here.
  'studio-workspaces': 'e7fd839a3e98e0d2bad4945aef9db473f74acbeeaaef915ca2251de18ca91e70',
  'collection-rows': '88ead7d59c2a5d030d9ab9e9a01da6773bae0987c17712240b0a41d3ff0daa9c',
  'workspace-header': 'e29d4b00d949dd45b31f05a27486173977438a1f3346308f949f2ce45f19fe77',
  'record-query': '9bbd028632df8e647318d82ef0e72061ef580046bddc280565415ddc3eaaf251',
  // Controlled SVG presentation and Table focus marks have separate, explicit owners.
  'page-waterfall': 'efc13e28fd23d390b383eb26d19c83b91f685e5c0303fcbae04d4102cebe4d51',
  'waterfall-table': '8de3700cfcbd8cf994c4296ad1bab090b81ece328edb7c980e2668c661fc1a5f',
  'query-studio': 'a4a9fa94f1abc2aa9cf7d41adde2f0f6c81b38ce62e872928d1f2f235f88d9e9',
  views: '2436508443325cb7f23af5903bd8ee909ae2da1fcf074a5366c7c0d9eaeccbb0',
  'record-lineage': '3cabc17b454cf0d956daf4d4d8a177f76b10fc5428244b3284232f602a89fae7',
  'document-graph': 'e9ef9949f5bbb6cd9952a95d7e26eb0d4de48d4acf9eb07fe890745f6ee1900e',
  'insights-transition': '0758789e148eb68169a1ff74e169a707e017251d8ee75770358f70a5fa64d8fc',
  'source-intake': 'e78c9a13a3d01b00885f5c907e5f5f5363b92f7dd7e003687dd28400dc4276b8',
  'operations-console': '9c1760c4892b2f4f122a8d30f2ebdceb079e08bb09f1524108324821fe20d652',
  accessibility: 'f7e30f2314980bcaab48238ddd3a44ac2570c5ec7b0e8ed946a8993afafa293f',
};

function parseTopLevelBlocks(source: string): string[] {
  const blocks: string[] = [];
  let blockStart = 0;
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf('{', index);
    if (open < 0) break;
    let cursor = open + 1;
    let depth = 1;
    let quote = '';
    let comment = false;
    while (cursor < source.length && depth > 0) {
      const current = source[cursor] ?? '';
      const next = source[cursor + 1] ?? '';
      if (comment) {
        if (current === '*' && next === '/') {
          comment = false;
          cursor += 2;
          continue;
        }
        cursor += 1;
        continue;
      }
      if (quote) {
        if (current === '\\') {
          cursor += 2;
          continue;
        }
        if (current === quote) quote = '';
        cursor += 1;
        continue;
      }
      if (current === '/' && next === '*') {
        comment = true;
        cursor += 2;
        continue;
      }
      if (current === '"' || current === "'") {
        quote = current;
        cursor += 1;
        continue;
      }
      if (current === '{') depth += 1;
      if (current === '}') depth -= 1;
      cursor += 1;
    }
    expect(depth, 'unbalanced CSS block near byte ' + open).toBe(0);
    blocks.push(source.slice(blockStart, cursor).trim());
    blockStart = cursor;
    index = cursor;
  }
  expect(source.slice(blockStart).trim(), 'unexpected CSS text after final block').toBe('');
  return blocks.filter(Boolean);
}

describe('webview stylesheet architecture', () => {
  it('keeps the stylesheet import order explicit', () => {
    const entry = readFileSync(new URL('styles.css', root), 'utf8');
    const imports = entry.split(String.fromCharCode(10)).filter((line) => line.startsWith('@import ')).map((line) => line.slice("@import './styles/".length).replace(".css';", ''));
    expect(imports).toEqual([...modules]);
  });

  it('keeps complete source rule blocks unique across the stylesheet modules', () => {
    const seen = new Map<string, string>();
    for (const module of modules) {
      const source = readFileSync(new URL('styles/' + module + '.css', root), 'utf8');
      expect(createHash('sha256').update(source).digest('hex'), module + ': stylesheet content changed').toBe(sourceHashes[module]);
      const blocks = parseTopLevelBlocks(source);
      expect(blocks.length, module).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(seen.get(block), module + ': duplicate rule block').toBeUndefined();
        seen.set(block, module);
      }
      if (module === 'source-intake') expect(blocks).toHaveLength(5);
    }
  });

  it('keeps diagnostic banners above modal detail drawers', () => {
    const source = readFileSync(new URL('styles/workspace-header.css', root), 'utf8');
    expect(source).toMatch(/\.workspace-banner\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*10;/su);
  });

  it('routes JSON syntax colors through semantic theme tokens and forced-color system colors', () => {
    const tokens = readFileSync(new URL('styles/tokens.css', root), 'utf8');
    const views = readFileSync(new URL('styles/views.css', root), 'utf8');
    const accessibility = readFileSync(new URL('styles/accessibility.css', root), 'utf8');
    const declarations = [...tokens.matchAll(/--jv-json-[\w-]+:\s*([\s\S]*?);/gu)];

    expect(declarations).toHaveLength(6);
    expect(declarations.map((match) => match[0])).toEqual(expect.arrayContaining([
      expect.stringContaining('--jv-json-key:'),
      expect.stringContaining('--jv-json-string:'),
      expect.stringContaining('--jv-json-number:'),
      expect.stringContaining('--jv-json-boolean:'),
      expect.stringContaining('--jv-json-null:'),
      expect.stringContaining('--jv-json-punctuation:'),
    ]));
    expect(declarations.map((match) => match[1]).join(' ')).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/iu);
    expect([tokens, views, accessibility].join(' ')).not.toContain('--vscode-debugTokenExpression-');
    const tokenKinds = ['key', 'string', 'number', 'boolean', 'null', 'punctuation'];
    for (const kind of tokenKinds) {
      expect(views).toMatch(new RegExp(`\\.json-token-${kind}\\s*\\{[^}]*color:\\s*var\\(--jv-json-${kind}\\);`, 'u'));
      expect(views).toContain(`.data-grid-row.is-selected .json-token-${kind}`);
      expect(views).toContain(`.data-grid-cell.is-active-cell .json-token-${kind}`);
      expect(accessibility).toContain(`.json-token-${kind}`);
      expect(accessibility).toContain(`.data-grid-row.is-selected .json-token-${kind}`);
      expect(accessibility).toContain(`.data-grid-cell.is-active-cell .json-token-${kind}`);
    }
    for (const kind of ['string', 'integer', 'number', 'boolean', 'null']) {
      expect(accessibility).toContain(`.kind-${kind}`);
    }
    expect(accessibility).toContain('.tree-kind');
    expect(views).toMatch(/\.kind-string\s*\{\s*color:\s*var\(--jv-json-string\);\s*\}/u);
    expect(views).toMatch(/\.kind-integer,\s*\.kind-number\s*\{\s*color:\s*var\(--jv-json-number\);\s*\}/u);
    expect(views).toMatch(/\.kind-boolean\s*\{\s*color:\s*var\(--jv-json-boolean\);\s*\}/u);
    expect(views).toMatch(/\.kind-null\s*\{\s*color:\s*var\(--jv-json-null\);\s*\}/u);
    expect(views).toMatch(/\.data-grid-row\.is-selected \.cell-text\[data-json-kind\][\s\S]*?\.data-grid-cell\.is-active-cell \.json-token-key[\s\S]*?color:\s*inherit;/u);
    expect(accessibility).toMatch(/\.json-token-key,[\s\S]*?\.cell-text\[data-json-kind\][\s\S]*?color:\s*CanvasText;/u);
    expect(accessibility).toMatch(/\.data-grid-cell\.is-active-cell \.cell-text\[data-json-kind\][\s\S]*?color:\s*CanvasText;/u);
    expect(accessibility).toMatch(/\.data-grid-row\.is-selected \.json-token-key,[\s\S]*?\.cell-text\[data-json-kind\][\s\S]*?color:\s*HighlightText;/u);
  });
});
