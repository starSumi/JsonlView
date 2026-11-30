import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { copyFrozenBundle, DISTRIBUTION_FILES, inventoryFrozenBundle } from '../../scripts/bundle-integrity.mjs';

const distributionFiles = DISTRIBUTION_FILES as readonly string[];

const temporaryDirectories: string[] = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-bundle-integrity-'));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeFrozenFiles(directory: string, { omit, extra }: { omit?: string; extra?: string } = {}) {
  await mkdir(directory, { recursive: true });
  for (const name of distributionFiles) {
    if (name !== omit) await writeFile(resolve(directory, name), `fixture:${name}`);
  }
  if (extra !== undefined) await writeFile(resolve(directory, extra), `fixture:${extra}`);
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('frozen distribution bundle inventory', () => {
  it('freezes and copies both Sessions workbench assets with the exact distribution set', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const destination = join(root, 'copy');
    await writeFrozenFiles(source);
    await mkdir(destination);

    const frozen = await inventoryFrozenBundle(source);
    const copied = await copyFrozenBundle(source, destination);

    expect(distributionFiles).toContain('sessions-workbench.js');
    expect(distributionFiles).toContain('sessions-workbench.css');
    expect(frozen.files.map((file: { path: string }) => file.path)).toEqual(distributionFiles);
    expect(copied).toEqual(frozen);
    expect((await readdir(destination)).sort()).toEqual([...distributionFiles].sort());
    for (const name of ['sessions-workbench.js', 'sessions-workbench.css']) {
      expect(await readFile(resolve(destination, name), 'utf8')).toBe(`fixture:${name}`);
      expect(frozen.files.find((file: { path: string }) => file.path === name)).toMatchObject({ path: name, bytes: `fixture:${name}`.length });
    }
  });

  it('continues to reject missing and unexpected distribution files', async () => {
    const root = await temporaryDirectory();
    const missing = join(root, 'missing');
    const extra = join(root, 'extra');
    await writeFrozenFiles(missing, { omit: 'sessions-workbench.js' });
    await writeFrozenFiles(extra, { extra: 'injected.js' });

    await expect(inventoryFrozenBundle(missing)).rejects.toThrow(/must contain exactly/u);
    await expect(inventoryFrozenBundle(extra)).rejects.toThrow(/must contain exactly/u);
  });
});
