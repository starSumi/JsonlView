import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildVisibleJsonTree, JsonTree, JSON_TREE_ROOT_ID } from '../../src/webview/json-tree';

describe('bounded interactive JSON tree model', () => {
  it('expands only nodes explicitly present in the expansion set', () => {
    const value = { nested: { answer: 42 }, name: 'session' };
    const rootOnly = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
    const nestedId = rootOnly.rows.find((row) => row.label === 'nested')?.id;

    expect(rootOnly.rows.map((row) => row.label)).toEqual(['$', 'nested', 'name']);
    expect(nestedId).toBeDefined();
    expect(rootOnly.rows.find((row) => row.label === 'nested')?.expanded).toBe(false);

    const withNested = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, nestedId!]));
    expect(withNested.rows.map((row) => row.label)).toEqual(['$', 'nested', 'answer', 'name']);
    expect(withNested.rows.find((row) => row.label === 'answer')?.preview).toBe('42');
  });

  it.each(['\\ud800', '\\udbff', '\\udc00', '\\udfff'])('preserves a parsed lone surrogate key and its value when expanding %s', escapeText => {
    const source = `{"${escapeText}":{"value":"${escapeText}"}}`;
    const value = JSON.parse(source) as Record<string, { value: string }>;
    const key = Object.keys(value)[0]!;
    const root = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
    const row = root.rows[1]!;

    expect(row.label).toBe(key);
    expect(row.expanded).toBe(false);
    const expanded = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, row.id]));
    expect(expanded.rows.map(item => item.label)).toEqual(['$', key, 'value']);
    expect(expanded.rows[1]?.expanded).toBe(true);
    expect(expanded.rows[2]?.copyValue).toBe(key);
    expect(JSON.stringify(value)).toBe(source);
    expect(buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID])).rows).toEqual(root.rows);
  });

  it.each(['', 'ordinary', 'a/b:key', '%ud800', '\\ud800', '"\\ud800"', '\ufffd', '\ud83d\ude00', 'a\u0000b', "!'()*"])(
    'retains the existing row identity for the encodable key %j', key => {
      const value = { [key]: [true] };
      const root = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
      const row = root.rows[1]!;
      expect(row.label).toBe(key);
      expect(row.id).toBe(`$/key:${encodeURIComponent(key)}`);
      const expanded = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, row.id]));
      expect(expanded.rows[2]?.id).toBe(`${row.id}/index:0`);
      expect(expanded.rows[2]?.copyValue).toBe('true');
    },
  );

  it('keeps surrogate, replacement, percent-like, escape-like and path-shaped siblings independently expandable', () => {
    const keys = ['\ud800', '\udfff', '%ud800', '%udfff', '\\ud800', '\\udfff', '\ufffd', '/', ':', '%2F', 'key:x', 'index:0',
      '[0]', '', 'a/b', 'a%2Fb', 'a\\b', '\ud83d\ude00', '\ud800a', 'a\ud800', '\ud800\ud800', '\ud800\udc00', '\udc00\ud800'];
    const value = JSON.parse(JSON.stringify(Object.fromEntries(keys.map((key, index) => [key, { leaf: index }])))) as Record<string, unknown>;
    const root = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
    const siblings = root.rows.slice(1);
    expect(siblings.map(row => row.label)).toEqual(keys);
    expect(new Set(siblings.map(row => row.id)).size).toBe(keys.length);

    for (const [index, selected] of siblings.entries()) {
      const expanded = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, selected.id]));
      expect(expanded.rows.filter(row => row.depth === 1).map(row => row.id)).toEqual(siblings.map(row => row.id));
      expect(expanded.rows.filter(row => row.depth === 1 && row.expanded).map(row => row.label)).toEqual([selected.label]);
      expect(expanded.rows.filter(row => row.depth === 2).map(row => row.copyValue)).toEqual([String(index)]);
    }
    expect(Object.keys(value)).toEqual(keys);
  });

  it('gives every lone UTF-16 surrogate a distinct identity without changing labels or copy values', () => {
    const keys = Array.from({ length: 0x800 }, (_, index) => String.fromCharCode(0xd800 + index));
    const value = JSON.parse(JSON.stringify(Object.fromEntries(keys.map(key => [key, key])))) as Record<string, string>;
    const tree = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]), { maxChildren: keys.length, maxNodes: keys.length + 1 });
    const rows = tree.rows.slice(1);

    expect(rows.map(row => row.label)).toEqual(keys);
    expect(rows.map(row => row.copyValue)).toEqual(keys);
    expect(new Set(rows.map(row => row.id)).size).toBe(keys.length);
    expect(Object.keys(value)).toEqual(keys);
  });

  it('enforces visible node and child budgets', () => {
    const value = { values: Array.from({ length: 1_000 }, (_, index) => ({ index })) };
    const root = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
    const valuesId = root.rows.find((row) => row.label === 'values')!.id;
    const result = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, valuesId]), {
      maxNodes: 12,
      maxChildren: 5,
    });

    expect(result.rows.length).toBeLessThanOrEqual(12);
    expect(result.rows.filter((row) => /^\[\d+\]$/.test(row.label))).toHaveLength(5);
    expect(result.limited).toBe(true);
  });

  it('stops expansion at the configured depth', () => {
    const value = { one: { two: { three: true } } };
    const first = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
    const oneId = first.rows.find((row) => row.label === 'one')!.id;
    const second = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, oneId]));
    const twoId = second.rows.find((row) => row.label === 'two')!.id;
    const result = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID, oneId, twoId]), { maxDepth: 2 });
    const two = result.rows.find((row) => row.label === 'two');

    expect(two?.expandable).toBe(false);
    expect(two?.limited).toBe(true);
    expect(two?.preview).toContain('depth limit');
    expect(result.rows.some((row) => row.label === 'three')).toBe(false);
  });

  it('does not recurse through circular values', () => {
    const value: { self?: unknown } = {};
    value.self = value;
    const root = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]));
    const self = root.rows.find((row) => row.label === 'self');

    expect(self?.preview).toBe('[Circular]');
    expect(self?.expandable).toBe(false);
  });

  it('renders expandable nodes with tree accessibility state', () => {
    const markup = renderToStaticMarkup(React.createElement(JsonTree, {
      value: { nested: { value: true }, flag: true },
    }));

    expect(markup).toContain('role="tree"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('aria-label="Collapse $"');
    expect(markup).toContain('aria-label="Expand nested"');
    expect(markup).toContain('json-token-key');
    expect(markup).toContain('json-token-boolean');
  });

  it('marks long primitive previews and exposes the complete value for copying', () => {
    const value = { message: 'x'.repeat(300) };
    const result = buildVisibleJsonTree(value, new Set([JSON_TREE_ROOT_ID]), { maxPreviewChars: 32 });
    const message = result.rows.find((row) => row.label === 'message');

    expect(message?.previewTruncated).toBe(true);
    expect(message?.copyValue).toBe('x'.repeat(300));
    expect(message?.preview).toBe(JSON.stringify('x'.repeat(32)));

    const markup = renderToStaticMarkup(React.createElement(JsonTree, { value }));
    expect(markup).toContain('aria-label="Copy message"');
    expect(markup).toContain('class="tree-truncation-badge"');
    expect(markup).toContain('aria-label="Preview limited"');
  });
});
