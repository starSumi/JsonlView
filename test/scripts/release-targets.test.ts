import { describe, expect, it } from 'vitest';

// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { loadReleaseTargets, validateReleaseTargets } from '../../scripts/release-targets.mjs';
// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { computeVsixPairSha256, verifyVsixTargetEvidence } from '../../scripts/verify-vsix-targets.mjs';
// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { assertCanonicalNpmName, booleanOrNull } from '../../scripts/prepare-npm-package.mjs';
// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { approvedNpmNameIssue } from '../../scripts/release-preflight.mjs';

const sharedFiles = [
  { path: 'extension/dist/extension.cjs', bytes: 10, sha256: '1'.repeat(64) },
  { path: 'extension/native/jsonl-core/jsonl_core.win32-x64-msvc.node', bytes: 11, sha256: '2'.repeat(64) },
  { path: 'extension/package.json', bytes: 12, sha256: '3'.repeat(64) },
  { path: 'extension.vsixmanifest', bytes: 13, sha256: '4'.repeat(64) },
];
const candidateRevision = 'a'.repeat(40);
const formatDoc = 'docs/format-and-profile-boundaries.md';
const formatUrl = `https://github.com/starSumi/JsonlView/blob/${candidateRevision}/${formatDoc}`;
const candidateReadme = `![Timeline](https://raw.githubusercontent.com/starSumi/JsonlView/${candidateRevision}/docs/assets/codex-timeline-exec.png)\n\n[Supported formats](${formatUrl})`;

function archive(
  name: string,
  displayName: string,
  files = sharedFiles,
  packageOverrides: Record<string, unknown> = {},
  manifestSuffix = '',
) {
  const packageJson = {
    name,
    displayName,
    publisher: 'Sumi-Sophia',
    version: '0.2.1',
    main: './dist/extension.cjs',
    engines: { vscode: '^1.136.0' },
    contributes: { commands: [{ command: 'jsonlView.open' }] },
    ...packageOverrides,
  };
  return {
    identity: { package: { name, displayName, publisher: 'Sumi-Sophia', version: '0.2.1' } },
    artifact: { sha256: '5'.repeat(64) },
    native: { sha256: '2'.repeat(64) },
    bundle: { sha256: '1'.repeat(64) },
    files,
    metadata: {
      packageJson: JSON.stringify(packageJson),
      vsixManifest: `<PackageManifest><Metadata><Identity Language="en-US" Id="${name}" Version="0.2.1" Publisher="Sumi-Sophia" /><DisplayName>${displayName}</DisplayName><Categories>Other</Categories>${manifestSuffix}</Metadata></PackageManifest>`,
      readme: candidateReadme,
    },
  };
}

describe('release target contract', () => {
  it('loads distinct registry coordinates and preserves the Open VSX update identity', async () => {
    const contract = await loadReleaseTargets();
    expect(validateReleaseTargets(contract)).toEqual([]);
    expect(contract.extensions['open-vsx']).toMatchObject({ name: 'jsonl-view', preservesUpdateChain: true });
    expect(contract.extensions.marketplace).toMatchObject({ name: 'jsonlview-data-studio', preservesUpdateChain: false });
    expect(contract.coInstallSupported).toBe(false);
    expect(validateReleaseTargets({
      ...contract,
      extensions: { ...contract.extensions, marketplace: { ...contract.extensions.marketplace, name: 'jsonl-view-studio' } },
    })).toContain('extensions.marketplace id must remain Sumi-Sophia.jsonlview-data-studio');
    expect(validateReleaseTargets({
      ...contract,
      extensions: {
        ...contract.extensions,
        'open-vsx': { ...contract.extensions['open-vsx'], registry: 'visual-studio-marketplace' },
      },
    })).toContain('extensions.open-vsx.registry must be open-vsx');
    expect(validateReleaseTargets({
      ...contract,
      extensions: { ...contract.extensions, extra: contract.extensions.marketplace },
    })).toContain('extensions keys must be exactly marketplace, open-vsx');
    expect(() => assertCanonicalNpmName('@sumi-labs/jsonl-view')).not.toThrow();
    expect(() => assertCanonicalNpmName('@other/jsonl-view')).toThrow(/release target contract/i);
    expect(approvedNpmNameIssue('@sumi-labs/jsonl-view')).toBeUndefined();
    expect(approvedNpmNameIssue('@other/jsonl-view')).toMatch(/release target contract/i);
  });

  it('rejects metadata drift outside the two permitted identity fields', async () => {
    const contract = await loadReleaseTargets();
    const packageDrift = verifyVsixTargetEvidence({
      openVsx: archive('jsonl-view', 'JsonlView'),
      marketplace: archive('jsonlview-data-studio', 'JsonlView Data Studio', sharedFiles, { main: './dist/other.cjs' }),
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
    });
    expect(packageDrift.failures).toContain('extension/package.json differs outside allowed registry identity fields');

    const manifestDrift = verifyVsixTargetEvidence({
      openVsx: archive('jsonl-view', 'JsonlView'),
      marketplace: archive('jsonlview-data-studio', 'JsonlView Data Studio', sharedFiles, {}, '<Extra>drift</Extra>'),
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
    });
    expect(manifestDrift.failures).toContain('extension.vsixmanifest differs outside allowed registry identity fields');
  });

  it('accepts target VSIX files only when all non-identity entries match', async () => {
    const contract = await loadReleaseTargets();
    const result = verifyVsixTargetEvidence({
      openVsx: archive('jsonl-view', 'JsonlView'),
      marketplace: archive('jsonlview-data-studio', 'JsonlView Data Studio'),
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
    });
    expect(result).toMatchObject({ ok: true, failures: [] });
    expect(result.pairSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.pairSha256).toBe(computeVsixPairSha256(result));
    expect(computeVsixPairSha256({
      ...result,
      targets: {
        ...result.targets,
        marketplace: { ...result.targets.marketplace, sha256: '9'.repeat(64) },
      },
    })).not.toBe(result.pairSha256);
  });

  it.each([
    ['relative source link', '![Timeline](docs/assets/codex-timeline-exec.png)'],
    ['floating revision', candidateReadme.replace(candidateRevision, 'main')],
    ['different commit', candidateReadme.replace(candidateRevision, 'b'.repeat(40))],
  ])('rejects an equally broken target pair with a %s', async (_label, readme) => {
    const contract = await loadReleaseTargets();
    const openVsx = archive('jsonl-view', 'JsonlView');
    const marketplace = archive('jsonlview-data-studio', 'JsonlView Data Studio');
    const result = verifyVsixTargetEvidence({
      openVsx: { ...openVsx, metadata: { ...openVsx.metadata, readme } },
      marketplace: { ...marketplace, metadata: { ...marketplace.metadata, readme } },
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
      expectedRevision: candidateRevision,
    });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(['Registry VSIX README image must use an allowlisted public asset pinned to the candidate commit.']);
  });

  it.each([formatDoc, formatUrl.replace(candidateRevision, 'main'), formatUrl.replace(candidateRevision, 'b'.repeat(40)), ''])('rejects an identical target pair with an unpinned or missing format link (%s)', async (href) => {
    const contract = await loadReleaseTargets();
    const readme = candidateReadme.replace(formatUrl, href);
    const openVsx = archive('jsonl-view', 'JsonlView');
    const marketplace = archive('jsonlview-data-studio', 'JsonlView Data Studio');
    const result = verifyVsixTargetEvidence({
      openVsx: { ...openVsx, metadata: { ...openVsx.metadata, readme } },
      marketplace: { ...marketplace, metadata: { ...marketplace.metadata, readme } },
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
      expectedRevision: candidateRevision,
    });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(['Registry VSIX README format document must link to the candidate commit.']);
  });

  it('rejects shared payload drift and incorrect target identity', async () => {
    const contract = await loadReleaseTargets();
    const drifted = sharedFiles.map((file) => file.path.endsWith('extension.cjs')
      ? { ...file, sha256: 'f'.repeat(64) }
      : file);
    const result = verifyVsixTargetEvidence({
      openVsx: archive('jsonl-view', 'JsonlView'),
      marketplace: archive('jsonl-view', 'JsonlView Data Studio', drifted),
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
    });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(expect.arrayContaining([
      'Marketplace extension name differs from the release target contract',
      'non-identity archive entry differs between targets: extension/dist/extension.cjs',
    ]));
  });

  it('rejects top-level native and bundle digest drift explicitly', async () => {
    const contract = await loadReleaseTargets();
    const nativeDrift = verifyVsixTargetEvidence({
      openVsx: archive('jsonl-view', 'JsonlView'),
      marketplace: { ...archive('jsonlview-data-studio', 'JsonlView Data Studio'), native: { sha256: 'f'.repeat(64) } },
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
    });
    expect(nativeDrift.failures).toContain('native payload digest differs between targets');

    const bundleDrift = verifyVsixTargetEvidence({
      openVsx: archive('jsonl-view', 'JsonlView'),
      marketplace: { ...archive('jsonlview-data-studio', 'JsonlView Data Studio'), bundle: { sha256: 'e'.repeat(64) } },
    }, {
      openVsxTarget: { key: 'open-vsx', ...contract.extensions['open-vsx'] },
      marketplaceTarget: { key: 'marketplace', ...contract.extensions.marketplace },
    });
    expect(bundleDrift.failures).toContain('production bundle digest differs between targets');
  });

  it('keeps unperformed native comparisons distinct from false comparisons', () => {
    expect(booleanOrNull(undefined)).toBeNull();
    expect(booleanOrNull(false)).toBe(false);
    expect(booleanOrNull(true)).toBe(true);
  });
});
