import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { bundleInventoryDigest, DISTRIBUTION_FILES } from '../../scripts/bundle-integrity.mjs';
// @ts-expect-error JavaScript CLI module intentionally does not emit declarations.
import { buildPromotionJoin, buildPromotionPlan, parseArgs } from '../../scripts/promotion-plan.mjs';
// @ts-expect-error JavaScript release helper intentionally does not emit declarations.
import { computeVsixPairSha256 } from '../../scripts/verify-vsix-targets.mjs';
// @ts-expect-error JavaScript release gate intentionally does not emit declarations.
import { projectVsixPairCheck } from '../../scripts/release-preflight.mjs';

const source = {
  gitSha: 'a'.repeat(40),
  gitState: 'clean',
  statusSha256: 'b'.repeat(64),
  diffSha256: 'c'.repeat(64),
};

function fixtures() {
  const pair = {
    schemaVersion: 1,
    ok: true,
    version: '0.1.10',
    targets: {
      openVsx: { key: 'open-vsx', registry: 'open-vsx', extensionId: 'Sumi-Sophia.jsonl-view', name: 'jsonl-view', displayName: 'JsonlView', publisher: 'Sumi-Sophia', version: '0.1.10', sha256: 'd'.repeat(64), preservesUpdateChain: true },
      marketplace: { key: 'marketplace', registry: 'visual-studio-marketplace', extensionId: 'Sumi-Sophia.jsonlview-data-studio', name: 'jsonlview-data-studio', displayName: 'JsonlView Data Studio', publisher: 'Sumi-Sophia', version: '0.1.10', sha256: 'f'.repeat(64), preservesUpdateChain: false },
    },
    sharedPayload: { files: 89, nativeSha256: '1'.repeat(64), bundleSha256: '2'.repeat(64) },
    allowedIdentityDifferences: ['extension.vsixmanifest', 'extension/package.json'],
  };
  return {
    preflight: { ok: true, mode: 'public-release', checks: { git: { revision: source.gitSha, gitState: source.gitState, statusSha256: source.statusSha256, diffSha256: source.diffSha256, remoteConfigured: true }, package: { name: 'jsonl-view', publisher: 'Sumi-Sophia', version: '0.1.10', private: false, license: 'MIT', repository: 'github.com/starsumi/jsonlview' }, npmCandidate: { approvedName: '@sumi-labs/jsonl-view', integrity: true, clean: true, tarball: { bytes: 100, sha256: 'e'.repeat(64) } }, vsixCandidate: { integrity: true, actualBytes: 200, actualSha256: 'd'.repeat(64), target: { key: 'open-vsx', registry: 'open-vsx', extensionId: 'Sumi-Sophia.jsonl-view', displayName: 'JsonlView', preservesUpdateChain: true } }, vsixPair: projectVsixPairCheck(pair, 'open-vsx'), nativeProvenance: { ok: true, committedBinaryChecked: true, contractEqual: true, behaviorEqual: true } }, failures: [] as Array<{ check: string }> },
    local: { source: { sha: source.gitSha, clean: true, statusSha256: source.statusSha256, diffSha256: source.diffSha256 }, candidate: { name: 'jsonl-view', publisher: 'Sumi-Sophia', version: '0.1.10', sha256: 'd'.repeat(64), extensionId: 'Sumi-Sophia.jsonl-view' }, vscode: { status: 'installed', activeWindowReloaded: true, reloadRequired: false } },
    vsix: { source, package: { name: 'jsonl-view', publisher: 'Sumi-Sophia', version: '0.1.10', private: false, license: 'MIT' }, artifact: { bytes: 200, sha256: 'd'.repeat(64) } },
    npm: { source, package: { name: '@sumi-labs/jsonl-view', publisher: 'Sumi-Sophia', version: '0.1.10', private: false, license: 'MIT' }, tarball: { bytes: 100, sha256: 'e'.repeat(64) } },
  };
}

describe('promotion plan', () => {
  function isolatedFixture() {
    const input = fixtures();
    const build = { extensionId: 'Sumi-Sophia.build-id', extensionVersion: '0.1.10', buildMode: 'production',
      sourceState: 'clean', sourceRevision: source.gitSha, manifestSha256: '1'.repeat(64) };
    const files = (DISTRIBUTION_FILES as string[]).map(path => ({ path, bytes: 1, sha256: '2'.repeat(64) }));
    const bundle = { files, sha256: bundleInventoryDigest(files) };
    const runtimeIdentity = { extensionId: input.local.candidate.extensionId, extensionVersion: '0.1.10', extensionMode: 'production' };
    const receipt = {
      schema: 'jsonlview.isolated-vsix-reload.v2', profileScope: 'isolated-production-vsix', synthetic: true,
      activeWindowReloaded: true, syntheticFixturesUnchanged: true, cleanupPassed: true,
      host: { executableSha256: '3'.repeat(64), commit: '4'.repeat(40), version: '1.143.1' },
      candidate: { vsixSha256: input.vsix.artifact.sha256, manifestSha256: build.manifestSha256, buildExtensionId: build.extensionId,
        installed: { extensionId: runtimeIdentity.extensionId, version: runtimeIdentity.extensionVersion,
          bundles: Object.fromEntries(files.map(({ path, sha256 }) => [`dist/${path}`, sha256])) } },
      window: { commandId: 'workbench.action.reloadWindow', targetBefore: 'window', targetAfter: 'window',
        beforeEpoch: 1000, requestedAt: 2000, afterEpoch: 3000 },
      activation: { before: { time: new Date(1500).toISOString(), executionIdentity: { ...build }, runtimeIdentity: { ...runtimeIdentity } },
        after: { time: new Date(3500).toISOString(), executionIdentity: { ...build }, runtimeIdentity: { ...runtimeIdentity } } },
    };
    input.local.vscode.activeWindowReloaded = false;
    return {
      ...input,
      preflight: { ...input.preflight, checks: { ...input.preflight.checks,
        vsixCandidate: { ...input.preflight.checks.vsixCandidate, bundleSha256: bundle.sha256 } } },
      vsix: { ...input.vsix, source: { ...source, executionIdentity: build }, bundle },
      reloadReceipt: { receipt, sha256: createHash('sha256').update(JSON.stringify(receipt)).digest('hex') },
    };
  }

  it('accepts an independently recheckable isolated reload without changing the installer readback', () => {
    const input = isolatedFixture();
    const plan = buildPromotionPlan(input);
    const isolated = plan.targets.localVsCode.isolatedReload;
    expect(isolated).toMatchObject({ status: 'verified', schema: 'jsonlview.isolated-vsix-reload.v2',
      profileScope: 'isolated-production-vsix' });
    expect(isolated.receipt.window.targetBefore).toMatch(/^[a-f0-9]{64}$/);
    expect(isolated.receipt.window.targetAfter).toBe(isolated.receipt.window.targetBefore);
    expect(isolated.receipt.window.targetBefore).not.toBe(input.reloadReceipt.receipt.window.targetBefore);
    expect(isolated.sha256).toBe(createHash('sha256').update(JSON.stringify(isolated.receipt)).digest('hex'));
    expect(plan.targets.localVsCode.reloadEvidence).toBe('isolated-receipt');
    expect(plan.targets.localVsCode.evidence.activeWindowReloaded).toBe(false);
    expect(plan.readyForPromotion).toBe(true);
  });

  it('does not let an isolated reload replace installation evidence', () => {
    const input = isolatedFixture();
    const plan = buildPromotionPlan({ ...input, local: { ...input.local, vscode: { ...input.local.vscode, status: 'failed' } } });
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.targets.localVsCode.status).not.toBe('accepted');
  });

  it.each([
    ['archive', (receipt) => { receipt.candidate.vsixSha256 = '6'.repeat(64); }],
    ['manifest', (receipt) => { receipt.candidate.manifestSha256 = '6'.repeat(64); }],
    ['bundle', (receipt) => { receipt.candidate.installed.bundles['dist/webview.js'] = '6'.repeat(64); }],
    ['scope', (receipt) => { receipt.profileScope = 'active-window'; }],
    ['window', (receipt) => { receipt.window.targetAfter = 'different-window'; }],
    ['epoch', (receipt) => { receipt.window.afterEpoch = 1000; }],
    ['activation', (receipt) => { receipt.activation.after.time = receipt.activation.before.time; }],
    ['mode', (receipt) => { receipt.activation.after.runtimeIdentity.extensionMode = 'development'; }],
    ['unexpected data', (receipt) => { Object.assign(receipt, { unexpected: 'do not transport' }); }],
  ] satisfies Array<[string, (receipt: ReturnType<typeof isolatedFixture>['reloadReceipt']['receipt']) => void]>)('rejects mismatched isolated reload %s', (_name, modify) => {
    const input = isolatedFixture();
    modify(input.reloadReceipt.receipt);
    input.reloadReceipt.sha256 = createHash('sha256').update(JSON.stringify(input.reloadReceipt.receipt)).digest('hex');
    input.local.vscode.activeWindowReloaded = true;
    const plan = buildPromotionPlan(input);
    expect(plan.targets.localVsCode.isolatedReload.status).toBe('rejected');
    expect(plan.readyForPromotion).toBe(false);
  });

  it('joins one clean candidate set and leaves every public target pending authorization', () => {
    const plan = buildPromotionPlan(fixtures());
    expect(plan.readyForPromotion).toBe(true);
    expect(plan.publication).toMatch(/plan-only/);
    expect(plan.authorization).toMatchObject({ required: true, supplied: false });
    expect(plan.targets.github.status).toBe('pending-authorization');
    expect(plan.targets.localVsCode.reloadEvidence).toBe('manifest');
    expect(plan.targets.npm.publicationAttempted).toBe(false);
    expect(plan.targets.openVsx.readbackRequired).toBe(true);
    expect(plan.targets.marketplace.status).toBe('not-applicable');
    expect(plan.candidate.approvedNpmName).toBe('@sumi-labs/jsonl-view');
    expect(plan.candidate.vsixPairSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('blocks a dirty or failed preflight and never upgrades target status', () => {
    const input = fixtures();
    input.preflight.ok = false;
    input.preflight.checks.git.gitState = 'dirty';
    input.preflight.failures = [{ check: 'git.clean' }];
    input.local.source.clean = false;
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.blockers).toEqual(expect.arrayContaining([
      expect.stringContaining('preflight is not green'),
      expect.stringContaining('local.source.gitState is not clean'),
    ]));
    expect(plan.targets.github.status).toBe('blocked-by-gate');
    expect(plan.authorization.supplied).toBe(false);
  });

  it('creates a Marketplace-only plan for the alternate extension coordinate', () => {
    const input = fixtures();
    input.preflight.checks.vsixCandidate.target = {
      key: 'marketplace',
      registry: 'visual-studio-marketplace',
      extensionId: 'Sumi-Sophia.jsonlview-data-studio',
      displayName: 'JsonlView Data Studio',
      preservesUpdateChain: false,
    };
    input.preflight.checks.vsixPair.selectedTarget = 'marketplace';
    input.preflight.checks.vsixPair.selected = { ...input.preflight.checks.vsixPair.targets.marketplace, sha256: 'd'.repeat(64) };
    input.preflight.checks.vsixPair.targets.marketplace.sha256 = 'd'.repeat(64);
    input.preflight.checks.vsixPair.pairSha256 = computeVsixPairSha256(input.preflight.checks.vsixPair);
    input.local.candidate.name = 'jsonlview-data-studio';
    input.local.candidate.extensionId = 'Sumi-Sophia.jsonlview-data-studio';
    input.vsix.package.name = 'jsonlview-data-studio';
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(true);
    expect(plan.candidate.extensionTarget).toBe('marketplace');
    expect(plan.targets.marketplace.status).toBe('pending-authorization');
    expect(plan.targets.openVsx.status).toBe('not-applicable');
    expect(plan.targets.npm.status).toBe('not-applicable');
  });

  it('rejects stale preflight artifact digests and target-key confusion', () => {
    const input = fixtures();
    input.preflight.checks.vsixCandidate.actualSha256 = 'f'.repeat(64);
    input.preflight.checks.vsixCandidate.target.extensionId = 'Sumi-Sophia.jsonlview-data-studio';
    input.preflight.checks.npmCandidate.tarball.sha256 = 'a'.repeat(64);
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.blockers).toEqual(expect.arrayContaining([
      'VSIX sidecar digest differs from the exact artifact approved by preflight',
      'preflight extension target differs from the canonical release target contract',
      'npm tarball digest differs from the exact artifact approved by preflight',
    ]));
  });

  it('rejects drift in the update-chain contract', () => {
    const input = fixtures();
    input.preflight.checks.vsixCandidate.target.preservesUpdateChain = false;
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.blockers).toContain('preflight extension target differs from the canonical release target contract');
  });

  it('blocks identity and artifact drift instead of silently publishing a different package', () => {
    const input = fixtures();
    input.npm.package.version = '0.1.11';
    input.vsix.artifact.sha256 = 'e'.repeat(64);
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.blockers).toEqual(expect.arrayContaining([
      'version differs between candidate manifests',
      expect.stringContaining('different digests'),
    ]));
  });

  it('rejects a package scope that was not approved by preflight', () => {
    const input = fixtures();
    input.npm.package.name = '@other/jsonl-view';
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.blockers).toEqual(expect.arrayContaining([
      'npm candidate name differs from the preflight approved package identity',
    ]));
  });

  it('rejects canonical npm drift even when candidate and approval drift together', () => {
    const input = fixtures();
    input.npm.package.name = '@other/jsonl-view';
    input.preflight.checks.npmCandidate.approvedName = '@other/jsonl-view';
    const plan = buildPromotionPlan(input);
    expect(plan.readyForPromotion).toBe(false);
    expect(plan.blockers).toEqual(expect.arrayContaining([
      'npm candidate name differs from the canonical release target contract',
      'preflight approved npm name differs from the canonical release target contract',
    ]));
  });

  it('joins only target plans produced from the same VSIX pair', () => {
    const openInput = fixtures();
    const openPlan = buildPromotionPlan(openInput);
    const marketInput = fixtures();
    marketInput.preflight.checks.vsixCandidate.target = {
      key: 'marketplace', registry: 'visual-studio-marketplace', extensionId: 'Sumi-Sophia.jsonlview-data-studio', displayName: 'JsonlView Data Studio', preservesUpdateChain: false,
    };
    marketInput.preflight.checks.vsixPair.selectedTarget = 'marketplace';
    marketInput.preflight.checks.vsixPair.selected = marketInput.preflight.checks.vsixPair.targets.marketplace;
    marketInput.preflight.checks.vsixCandidate.actualSha256 = 'f'.repeat(64);
    marketInput.local.candidate = { ...marketInput.local.candidate, name: 'jsonlview-data-studio', extensionId: 'Sumi-Sophia.jsonlview-data-studio', sha256: 'f'.repeat(64) };
    marketInput.vsix.package.name = 'jsonlview-data-studio';
    marketInput.vsix.artifact.sha256 = 'f'.repeat(64);
    const marketPlan = buildPromotionPlan(marketInput);
    expect(buildPromotionJoin({ openVsx: openPlan, marketplace: marketPlan }).readyForPromotion).toBe(true);

    const incompatible = structuredClone(marketPlan);
    incompatible.candidate.vsixPairSha256 = '9'.repeat(64);
    const joined = buildPromotionJoin({ openVsx: openPlan, marketplace: incompatible });
    expect(joined.readyForPromotion).toBe(false);
    expect(joined.blockers).toContain('promotion plans were produced from different VSIX pairs');
  });

  it('accepts exactly one pnpm separator and rejects a second one', () => {
    expect(parseArgs(['--', '--preflight', 'preflight.json', '--local-manifest', 'local.json', '--vsix-manifest', 'vsix.json', '--npm-manifest', 'npm.json'])).toMatchObject({
      preflight: 'preflight.json',
      localManifest: 'local.json',
    });
    expect(() => parseArgs(['--', '--', '--preflight', 'preflight.json'])).toThrow(/requires a value|unknown argument/i);
  });

  it('keeps the coordinator plan-only so a future edit cannot add implicit publication', async () => {
    const source = await readFile(new URL('../../scripts/promotion-plan.mjs', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\b(?:execFile|spawn|fetch)\b/);
    expect(source).not.toMatch(/(?:npm\s+publish|git\s+push|ovsx\s+publish|vsce\s+publish)/i);
  });
});

describe.each([
  { command: 'plan', reportFlags: ['--preflight', '--local-manifest', '--vsix-manifest', '--npm-manifest'] },
  { command: 'join', reportFlags: ['--open-vsx', '--marketplace'] },
])('promotion $command output boundary', ({ command, reportFlags }) => {
  it('rejects a nonexistent checkout directory beginning with two dots before writing, but allows a new external output', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'jsonlview-promotion-output-'));
    const report = join(scratch, 'input.json');
    const externalOutput = join(scratch, 'reports', 'output.json');
    try {
      await writeFile(report, '{}');
      const script = fileURLToPath(new URL(`../../scripts/promotion-${command}.mjs`, import.meta.url));
      const checkout = dirname(dirname(script));
      const internalDirectory = join(checkout, `..${basename(scratch)}`);
      const run = (output: string) => spawnSync(process.execPath, [
        '--permission', '--allow-fs-read=*', `--allow-fs-write=${scratch}`,
        script, ...reportFlags.flatMap((flag) => [flag, report]), '--out', output,
      ], { encoding: 'utf8', timeout: 10_000 });

      expect(existsSync(internalDirectory)).toBe(false);
      const rejected = run(join(internalDirectory, 'output.json'));
      expect(rejected.stdout).toBe('');
      expect(rejected.stderr).toContain(`promotion ${command} output must be outside the product checkout`);
      expect(existsSync(internalDirectory)).toBe(false);

      expect(existsSync(dirname(externalOutput))).toBe(false);
      const allowed = run(externalOutput);
      expect(allowed.stderr).toBe('');
      expect(allowed.status).toBe(1);
      expect(JSON.parse(await readFile(externalOutput, 'utf8'))).toMatchObject({
        operation: `promotion-${command}`, readyForPromotion: false,
      });
    } finally {
      await rm(report, { force: true });
      if (existsSync(dirname(externalOutput))) {
        await rm(externalOutput, { force: true });
        await rmdir(dirname(externalOutput));
      }
      await rmdir(scratch);
    }
  });
});
