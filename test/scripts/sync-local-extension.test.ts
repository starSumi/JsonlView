import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error JavaScript CLI module intentionally does not emit declarations.
import { assertIsolatedCliRegistry, bundleDigestsFromArchive, findInstalledTargetConflicts, parseArgs, readIsolatedExtensionInventory, sourceStateFromGitOutputs } from '../../scripts/sync-local-extension.mjs';
import { describe, expect, it } from 'vitest';

describe('local extension sync arguments', () => {
  it('rejects in-checkout VSIX output before packaging or installation', () => {
    const script = fileURLToPath(new URL('../../scripts/sync-local-extension.mjs', import.meta.url));
    const output = join(dirname(dirname(script)), '..synthetic-sync-output', 'candidate.vsix');
    const result = spawnSync(process.execPath, [
      '--permission', '--allow-fs-read=*', script,
      '--publisher', 'Synthetic', '--version', '1.0.0', '--out', output,
    ], { encoding: 'utf8', timeout: 10_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('local VSIX output must be outside the product checkout');
  });

  it('refuses to use the candidate artifact as its own receipt', () => {
    const script = fileURLToPath(new URL('../../scripts/sync-local-extension.mjs', import.meta.url));
    const candidate = join(tmpdir(), 'jsonlview-synthetic-input.vsix');
    const result = spawnSync(process.execPath, [script, '--publisher', 'Synthetic', '--version', '1.0.0',
      '--vsix', candidate, '--manifest', candidate, '--replace'], { encoding: 'utf8', timeout: 10_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('input VSIX and local sync manifest cannot overlap');
  });

  it('accepts the pnpm separator and keeps installation explicit', () => {
    expect(parseArgs([
      '--',
      '--publisher', 'Sumi-Sophia',
      '--version', '0.1.10',
      '--code', 'D:/Program Files/vscode/Microsoft VS Code/bin/code.cmd',
      '--install',
    ])).toMatchObject({
      publisher: 'Sumi-Sophia',
      version: '0.1.10',
      code: 'D:/Program Files/vscode/Microsoft VS Code/bin/code.cmd',
      install: true,
    });
  });

  it('does not turn a candidate preparation into an install by default', () => {
    expect(parseArgs(['--publisher', 'Sumi-Sophia', '--version', '0.1.10'])).toMatchObject({
      publisher: 'Sumi-Sophia',
      version: '0.1.10',
      install: false,
    });
  });

  it('parses a registry target without requiring a manual publisher override', () => {
    expect(parseArgs(['--target', 'marketplace', '--version', '0.2.1'])).toMatchObject({
      target: 'marketplace',
      version: '0.2.1',
      install: false,
    });
  });

  it('blocks the alternate registry ID even though its extension name differs', () => {
    expect(findInstalledTargetConflicts([
      { name: 'Sumi-Sophia.jsonl-view', version: '0.2.1', registered: true },
      { name: 'other.viewer', version: '1.0.0', registered: true },
    ], 'Sumi-Sophia.jsonlview-data-studio', 'jsonlview-data-studio')).toEqual([
      expect.objectContaining({ name: 'Sumi-Sophia.jsonl-view' }),
    ]);
  });

  it('rejects a second separator instead of silently widening the command', () => {
    expect(() => parseArgs(['--', '--', '--publisher', 'Sumi-Sophia'])).toThrow(/requires a value/i);
  });

  it('requires explicit named roots and executable for an isolated install', () => {
    const roots = ['--user-data-dir', resolve('synthetic/user-data'), '--extensions-dir', resolve('synthetic/extensions')];
    const code = ['--code', resolve('synthetic/bin/code.cmd')];
    expect(parseArgs(['--install', ...code, ...roots])).toMatchObject({
      userDataDir: roots[1],
      extensionsDir: roots[3],
    });
    expect(() => parseArgs(['--install', ...roots])).toThrow(/explicit --code/i);
    expect(() => parseArgs(['--install', ...code, ...roots.slice(0, 2)])).toThrow(/both.*--extensions-dir/i);
    expect(() => parseArgs(['--install', ...code, ...roots, ...roots.slice(0, 2)])).toThrow(/duplicate --user-data-dir/i);
  });

  it('does not attribute a listed version to an unregistered or outside copy', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'jsonlview-extensions-'));
    try {
      const scoped = join(fixture, 'isolated');
      const decoy = join(scoped, 'decoy');
      const outside = join(fixture, 'outside');
      const manifest = JSON.stringify({ publisher: 'Synthetic', name: 'viewer', version: '1.0.0' });
      for (const extension of [decoy, outside]) {
        await mkdir(extension, { recursive: true });
        await writeFile(join(extension, 'package.json'), manifest);
      }
      const registry = join(scoped, 'extensions.json');
      const listed = 'Synthetic.viewer@1.0.0\r\n';
      expect(await readIsolatedExtensionInventory(scoped, listed)).toEqual([{ name: 'Synthetic.viewer', version: '1.0.0', registered: true }]);
      await writeFile(registry, JSON.stringify([{ location: { fsPath: outside } }]));
      await expect(readIsolatedExtensionInventory(scoped, listed)).rejects.toThrow(/outside extension location/);
      await writeFile(registry, '{}');
      await expect(readIsolatedExtensionInventory(scoped, listed)).rejects.toThrow(/invalid isolated VS Code registry/);
      await writeFile(registry, JSON.stringify([{ relativeLocation: 'decoy' }]));
      expect(await readIsolatedExtensionInventory(scoped, '')).toEqual([]);
      expect(await readIsolatedExtensionInventory(scoped, listed)).toEqual([{ name: 'Synthetic.viewer', version: '1.0.0', registered: true, path: decoy }]);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('blocks implicit migration of the isolated default profile legacy registry', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'jsonlview-vscode-migration-'));
    try {
      const userDataDir = join(fixture, 'profile');
      const extensionsDir = join(fixture, 'extensions');
      const user = join(userDataDir, 'User');
      await mkdir(user, { recursive: true });
      await mkdir(extensionsDir);
      const scope = { userDataDir, extensionsDir };
      await expect(assertIsolatedCliRegistry(scope)).resolves.toBeUndefined();
      await writeFile(join(user, 'extensions.json'), '[]');
      await expect(assertIsolatedCliRegistry(scope)).rejects.toThrow(/legacy extension registry migration/);
      await writeFile(join(extensionsDir, 'extensions.json'), '[]');
      await expect(assertIsolatedCliRegistry(scope)).resolves.toBeUndefined();
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('normalizes buffered git output without losing the source-state hashes', () => {
    const state = sourceStateFromGitOutputs(
      Buffer.from('abc\n'),
      Buffer.from(' M README.md\n'),
      Buffer.from('diff-bytes'),
    );
    expect(state.sha).toBe('abc');
    expect(state.clean).toBe(false);
    expect(state.statusSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(state.diffSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('binds install verification to the freshly packaged archive bundle', () => {
    expect(bundleDigestsFromArchive({ bundle: { files: [
      { path: 'execution-identity.json', sha256: 'identity' },
      { path: 'webview.js', sha256: 'webview' },
      { path: 'sessions-workbench.css', sha256: 'workbench-css' },
      { path: 'sessions-workbench.js', sha256: 'workbench-js' },
    ] } })).toEqual({
      'dist/execution-identity.json': 'identity',
      'dist/webview.js': 'webview',
      'dist/sessions-workbench.css': 'workbench-css',
      'dist/sessions-workbench.js': 'workbench-js',
    });
  });
});
