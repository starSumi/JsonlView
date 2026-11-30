import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error JavaScript release helper intentionally has no emitted declaration file.
import { NPM_PUBLIC_ASSETS, NPM_PUBLIC_DOCUMENTS, NPM_PUBLIC_FILES, stageNpmPublicAssets } from '../../scripts/prepare-npm-package.mjs';
// @ts-expect-error JavaScript release helper intentionally has no emitted declaration file.
import { projectArtifactReadme, VSIX_PUBLIC_ASSETS } from '../../scripts/vsix-package-policy.mjs';
// @ts-expect-error JavaScript release helper has no emitted declaration file.
import { extractReferencedAssets } from '../../scripts/check-public-surface.mjs';

const temporaryDirectories: string[] = [];
const oneAssetReadme = '![Timeline](docs/assets/codex-timeline-exec.png)';
const unapprovedAsset = 'docs/assets/unapproved.png';

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function createAssetFixture() {
  const fixture = await mkdtemp(join(tmpdir(), 'jsonl-view-npm-assets-'));
  temporaryDirectories.push(fixture);
  const source = join(fixture, 'source');
  const staging = join(fixture, 'staging');
  await mkdir(join(source, 'docs/assets'), { recursive: true });
  for (const asset of [...VSIX_PUBLIC_ASSETS, unapprovedAsset]) {
    await writeFile(join(source, asset), asset, 'utf8');
  }
  return { source, staging };
}

describe('npm public content policy', () => {
  it('includes only the user-facing format document and shared public assets', async () => {
    const readme = await readFile(resolve(import.meta.dirname, '../../README.md'), 'utf8');
    const manifest = JSON.parse(await readFile(resolve(import.meta.dirname, '../../package.json'), 'utf8')) as { files: string[] };
    expect(NPM_PUBLIC_DOCUMENTS).toEqual(['docs/format-and-profile-boundaries.md']);
    expect(NPM_PUBLIC_ASSETS).toBe(VSIX_PUBLIC_ASSETS);
    expect([...NPM_PUBLIC_ASSETS].sort()).toEqual(extractReferencedAssets(readme));
    for (const retiredAsset of [
      'docs/assets/claude-diff.png',
      'docs/assets/paste-jsonl-source.png',
      'docs/assets/pi-system-prompt.png',
      'docs/assets/rollout-event-insights.png',
      'docs/assets/session-navigator-opt-in.png',
    ]) {
      expect(NPM_PUBLIC_ASSETS).not.toContain(retiredAsset);
      expect(NPM_PUBLIC_FILES).not.toContain(retiredAsset);
      expect(manifest.files).not.toContain(retiredAsset);
    }
    expect(NPM_PUBLIC_ASSETS).toEqual(expect.arrayContaining(extractReferencedAssets(readme)));
    expect(NPM_PUBLIC_FILES.filter((path: string) => path.startsWith('docs/'))).toEqual([
      ...NPM_PUBLIC_DOCUMENTS,
      ...NPM_PUBLIC_ASSETS,
    ]);
    expect(manifest.files.filter((path) => path.startsWith('docs/'))).toEqual([
      ...NPM_PUBLIC_DOCUMENTS,
      ...NPM_PUBLIC_ASSETS,
    ]);
    expect(NPM_PUBLIC_FILES).not.toContain('docs/decisions');
    expect(NPM_PUBLIC_FILES).not.toContain('docs/assets');
    expect(manifest.files).not.toContain('docs/metadata');
    expect(manifest.files).not.toContain('docs/roadmap.yaml');
  });

  it('stages only the approved showcase assets', async () => {
    const { source, staging } = await createAssetFixture();
    await stageNpmPublicAssets(source, staging, oneAssetReadme);

    const stagedAssets = (await readdir(join(staging, 'docs/assets'))).map((name) => `docs/assets/${name}`).sort();
    expect(stagedAssets).toEqual([...NPM_PUBLIC_ASSETS].sort());
    for (const asset of stagedAssets) {
      await expect(readFile(join(staging, asset), 'utf8')).resolves.toBe(asset);
    }
  });

  it('rejects a missing required source asset even if the README does not reference it', async () => {
    const { source, staging } = await createAssetFixture();
    const missing = join(source, 'docs/assets/codex-timeline-exec.png');
    await rm(missing);

    await expect(stageNpmPublicAssets(source, staging, '# No showcase image referenced'))
      .rejects.toThrow(`npm showcase asset is missing: ${missing}`);
  });

  it('rejects a README reference to an unapproved asset even if the file exists', async () => {
    const { source, staging } = await createAssetFixture();
    const readme = `${oneAssetReadme}\n![Unapproved](${unapprovedAsset})`;

    await expect(stageNpmPublicAssets(source, staging, readme))
      .rejects.toThrow(`npm README asset is outside the explicit public allowlist: ${unapprovedAsset}`);
    await expect(readdir(staging)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps retained README links local and projects excluded docs to the pinned repository commit', async () => {
    const readme = await readFile(resolve(import.meta.dirname, '../../README.md'), 'utf8');
    const projected = projectArtifactReadme(readme, {
      repositoryUrl: 'https://github.com/starSumi/JsonlView.git',
      commitSha: 'a'.repeat(40),
      allowedPaths: NPM_PUBLIC_FILES.filter((path: string) => path.startsWith('docs/')),
    });

    expect(projected).toContain('[format and profile boundaries](docs/format-and-profile-boundaries.md)');
    expect(projected).toContain('](docs/assets/codex-timeline-exec.png)');
    expect(projected).toContain('[ADR-072](https://github.com/starSumi/JsonlView/blob/'
      + `${'a'.repeat(40)}/docs/decisions/072-scoped-raw-export-recovery.md)`);
    expect(projected).toContain('[Acceleration roadmap](https://github.com/starSumi/JsonlView/blob/'
      + `${'a'.repeat(40)}/docs/acceleration-roadmap.md)`);
    expect(projected).not.toMatch(/\]\(docs\/(?:decisions|metadata|reliability|security)\//u);
    const localDocumentationTargets = [...projected.matchAll(/\]\((docs\/[^)\s]+)/gu)].map((match) => match[1]);
    expect(localDocumentationTargets.length).toBeGreaterThan(0);
    expect(localDocumentationTargets.every((target) => NPM_PUBLIC_FILES.includes(target))).toBe(true);
  });

  it('fails closed when an excluded README image or unstable repository identity cannot be projected', () => {
    const allowedPaths = ['docs/format-and-profile-boundaries.md'];
    expect(() => projectArtifactReadme('![private](docs/assets/private.png)', {
      repositoryUrl: 'https://github.com/starSumi/JsonlView',
      commitSha: 'a'.repeat(40),
      allowedPaths,
    })).toThrow(/image outside the artifact allowlist/u);
    expect(() => projectArtifactReadme('[decision](docs/decisions/001.md)', {
      repositoryUrl: 'https://example.com/JsonlView',
      commitSha: 'a'.repeat(40),
      allowedPaths,
    })).toThrow(/HTTPS GitHub/u);
    expect(() => projectArtifactReadme('[decision](docs/decisions/001.md)', {
      repositoryUrl: 'https://github.com/starSumi/JsonlView',
      commitSha: 'short-sha',
      allowedPaths,
    })).toThrow(/40-character source commit SHA/u);
  });

  it('keeps VS Code packaging scoped to the same docs and image allowlist', async () => {
    const ignore = await readFile(resolve(import.meta.dirname, '../../.vscodeignore'), 'utf8');
    const rules = ignore.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    expect(rules).toContain('docs/**');
    expect(rules).toContain('!docs/');
    expect(rules).toContain('!docs/format-and-profile-boundaries.md');
    expect(rules).toContain('!docs/assets/');
    expect(rules).toContain('docs/assets/**');
    expect(rules.filter((line) => line.startsWith('!docs/assets/'))).toEqual([
      '!docs/assets/',
      ...NPM_PUBLIC_ASSETS.map((asset: string) => `!${asset}`),
    ]);
  });
});
