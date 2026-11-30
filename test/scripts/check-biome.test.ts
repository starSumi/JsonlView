import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error JavaScript CLI module intentionally does not emit declarations.
import { lintFiles } from '../../scripts/check-biome.mjs';

const temporaryDirectories: string[] = [];
const manyPaths = Array.from({ length: 1200 }, (_, index) =>
  `src/path with spaces/目录😀/${index}/a-long-feature-folder/another-owner/file-${index}.tsx`);

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function fixture(failOnBatch = 0): Promise<{ directory: string; biomeBin: string; readCalls(): Promise<string[][]> }> {
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-biome space-'));
  temporaryDirectories.push(directory);
  const biomeBin = join(directory, 'biome fixture.cjs');
  const receipt = join(directory, 'calls.jsonl');
  await writeFile(biomeBin, `const fs=require('node:fs');const receipt=${JSON.stringify(receipt)};
const call=process.argv.slice(2);fs.appendFileSync(receipt,JSON.stringify(call)+'\\n');
const count=fs.readFileSync(receipt,'utf8').trim().split('\\n').length;
if(count===${failOnBatch}){process.stderr.write('BIOME_FIXTURE_MIDDLE_FAILURE\\n');process.exitCode=17;}
`, 'utf8');
  return { directory, biomeBin, readCalls: async () => (await readFile(receipt, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]) };
}

describe('changed-file Biome invocation', () => {
  it('keeps a small selection in one shell-free invocation with unchanged arguments and options', async () => {
    const test = await fixture();
    const listed = ['src/space name.ts', 'test/目录😀.tsx', 'scripts/quote"and\\trailing\\', 'scripts/$literal&name.mjs'];
    const run = vi.fn((file: string, args: string[], options: object) => {
      expect(file).toBe(process.execPath);
      expect(options).toEqual({ cwd: test.directory, stdio: 'inherit' });
      return execFileSync(file, args, options);
    });
    lintFiles(listed, { cwd: test.directory, biomeBin: test.biomeBin, run });
    expect(run).toHaveBeenCalledOnce();
    expect(await test.readCalls()).toEqual([['lint', '--diagnostic-level=error', ...listed]]);
  });

  it('round-trips more than 32767 UTF-16 argument units through real children without dropping or duplicating paths', async () => {
    const test = await fixture();
    expect(manyPaths.join(' ').length).toBeGreaterThan(32767);
    lintFiles(manyPaths, { cwd: test.directory, biomeBin: test.biomeBin });
    const calls = await test.readCalls();
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) expect(call.slice(0, 2)).toEqual(['lint', '--diagnostic-level=error']);
    const received = calls.flatMap(call => call.slice(2));
    expect(received).toEqual(manyPaths);
    expect(new Set(received).size).toBe(manyPaths.length);
  });

  it('propagates a real middle-batch failure and its diagnostic while still linting the complete selection', async () => {
    const test = await fixture(2);
    let failure: { status?: number; stderr?: Buffer } | undefined;
    const run = (file: string, args: string[], options: object) => {
      try { return execFileSync(file, args, { ...options, stdio: 'pipe' }); }
      catch (error) { failure = error as typeof failure; throw error; }
    };
    expect(() => lintFiles(manyPaths, { cwd: test.directory, biomeBin: test.biomeBin, run })).toThrow();
    expect(failure?.status).toBe(17);
    expect(failure?.stderr?.toString()).toContain('BIOME_FIXTURE_MIDDLE_FAILURE');
    const calls = await test.readCalls();
    expect(calls.length).toBeGreaterThan(2);
    expect(calls.flatMap(call => call.slice(2))).toEqual(manyPaths);
  });

  it('rejects one unsplittable argument before starting any child', () => {
    const run = vi.fn();
    expect(() => lintFiles(['src/' + 'a'.repeat(40000) + '.ts'], { cwd: '.', biomeBin: 'biome', run })).toThrow(/command.*limit/i);
    expect(run).not.toHaveBeenCalled();
  });

  it('includes a long quoted CLI prefix in every batch budget and rejects a prefix that cannot fit', () => {
    const biomeBin = 'C:\\tool path\\' + '文😀'.repeat(2000) + '\\biome';
    const received: string[] = [];
    const run = vi.fn((file: string, args: string[]) => {
      // Independent conservative serialization check; arguments still travel as an array.
      expect([file, ...args].map(value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"').join(' ').length + 1).toBeLessThan(32767);
      expect(args.slice(0, 3)).toEqual([biomeBin, 'lint', '--diagnostic-level=error']);
      received.push(...args.slice(3));
    });
    lintFiles(manyPaths, { cwd: '.', biomeBin, run });
    expect(run.mock.calls.length).toBeGreaterThan(1);
    expect(received).toEqual(manyPaths);
    run.mockClear();
    expect(() => lintFiles(['src/small.ts'], { cwd: '.', biomeBin: 'x'.repeat(20000), run })).toThrow(/command.*limit/i);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    'packages/mcp-server/src/profiles/new-profile.ts',
    'packages/mcp-server/src/contracts/new-contract.ts',
    'packages/runtime/test/new-behavior.ts',
    'packages/new-owner/src/nested/implementation.ts',
    'packages/new-owner/test/nested/behavior.mjs',
  ])('checks a changed owned package file through the real gate: %s', async relative => {
    const directory = await mkdtemp(join(tmpdir(), 'jsonlview-biome-selection-'));
    temporaryDirectories.push(directory);
    execFileSync('git', ['init', '-q', directory]);
    await writeFile(join(directory, 'biome.json'), await readFile(new URL('../../biome.json', import.meta.url)));
    await mkdir(join(directory, 'config/biome-plugins'), { recursive: true });
    await writeFile(join(directory, 'config/biome-plugins/prefer-object-spread.grit'),
      await readFile(new URL('../../config/biome-plugins/prefer-object-spread.grit', import.meta.url)));
    const path = join(directory, relative);
    await mkdir(join(path, '..'), { recursive: true });
    // A real standard lint error must cross both selection and root config includes.
    await writeFile(path, 'export const value = 1;\nvalue = 2;\n');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/check-biome.mjs', import.meta.url))], {
      cwd: directory, encoding: 'utf8', windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('noConstAssign');
  });

  it('keeps generated package output outside changed-file lint selection', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jsonlview-biome-generated-'));
    temporaryDirectories.push(directory);
    execFileSync('git', ['init', '-q', directory]);
    for (const relative of ['packages/mcp-server/dist/generated.ts', 'packages/new-owner/src/dist/generated.ts',
      'packages/new-owner/test/generated/fixture.ts', 'packages/new-owner/src/node_modules/dependency.ts']) {
      const path = join(directory, relative);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, 'export const value = 1;\nvalue = 2;\n');
    }
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/check-biome.mjs', import.meta.url))], {
      cwd: directory, encoding: 'utf8', windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('no changed');
  });
});
