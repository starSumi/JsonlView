import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bundleInventoryDigest, DISTRIBUTION_FILES } from '../../scripts/bundle-integrity.mjs';
import { buildPromotionJoin } from '../../scripts/promotion-join-contract.mjs';
import { downloadAndVerifyApprovedDelivery, npmEvidenceName, verifyApprovedDelivery, verifyCommissionedNpmPromotion, verifyCommissionRun, verifyNpmPromotion } from '../../scripts/release-delivery-proof.mjs';
import { getExtensionTarget, getReleaseTargets } from '../../scripts/release-targets.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const revision = 'a'.repeat(40);
const version = '1.2.3';
const name = getReleaseTargets().npm.name;
const npmBytes = 'fixture npm archive';
const npmSha = hash(npmBytes);
const packageIdentity = { name, version };
const source = { gitSha: revision, gitState: 'clean', statusSha256: hash(''), diffSha256: hash('') };
const pairSha256 = hash('fixture pair');

function approve(openVsx, marketplace, promotionJoin = buildPromotionJoin({ openVsx, marketplace })) {
  const approval = JSON.stringify({ candidateRun: { id: '42', attempt: 3 }, openVsx, marketplace, promotionJoin });
  return { approval, approvalSha: hash(approval) };
}

async function fixture(context) {
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-delivery-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const json = (file, value) => writeFile(join(directory, file), JSON.stringify(value));
  const plans = {};
  for (const key of ['open-vsx', 'marketplace']) {
    const target = getExtensionTarget(key);
    const vsixSha256 = hash(key);
    plans[key] = {
      schemaVersion: 2, operation: 'promotion-plan', readyForPromotion: true, source,
      candidate: { extensionTarget: key, extensionName: target.name, publisher: target.publisher, version,
        npmName: name, approvedNpmName: name, npmTarballSha256: npmSha, vsixPairSha256: pairSha256, vsixSha256 },
      targets: { localVsCode: { status: 'accepted', reloadEvidence: 'manifest', evidence: {
        extensionId: `${target.publisher}.${target.name}`, version, sha256: vsixSha256,
        status: 'installed', activeWindowReloaded: true,
      } } },
    };
    await writeFile(join(directory, `${key}.vsix`), key);
    await json(`preflight-${key}.json`, { ok: true, mode: 'public-release', checks: {
      git: { ...source, revision }, npmCandidate: { package: packageIdentity, tarball: { sha256: npmSha } },
      vsixCandidate: { target: { key }, artifactSha256: vsixSha256 }, vsixPair: { ok: true, pairSha256 },
    } });
  }
  const approval = approve(plans['open-vsx'], plans.marketplace);
  await json('npm-manifest.json', { package: packageIdentity, tarball: { sha256: npmSha } });
  await writeFile(join(directory, 'jsonl-view-npm.tgz'), npmBytes);
  await writeFile(join(directory, 'version.txt'), version);
  return { directory, json, plans, inputs: { directory, revision, version, ...approval } };
}

test('publication binds both preflights and all three approved archives', async (context) => {
  const { inputs, directory } = await fixture(context);
  assert.equal((await verifyApprovedDelivery(inputs)).npmSha, npmSha);
  for (const [file, original] of [['jsonl-view-npm.tgz', npmBytes], ['open-vsx.vsix', 'open-vsx'], ['marketplace.vsix', 'marketplace']]) {
    await writeFile(join(directory, file), 'rebuilt archive with different bytes');
    await assert.rejects(verifyApprovedDelivery(inputs), /differs from the approved bytes/);
    await writeFile(join(directory, file), original);
  }
});

test('publication rejects missing proof, altered pin, stale source, forged join, and no local acceptance', async (context) => {
  const { inputs, plans, json } = await fixture(context);
  const open = plans['open-vsx'];
  await assert.rejects(verifyApprovedDelivery({ ...inputs, approval: '' }), /reviewed SHA-256/);
  await assert.rejects(verifyApprovedDelivery({ ...inputs, approvalSha: hash('other receipt') }), /reviewed SHA-256/);
  await assert.rejects(verifyApprovedDelivery({ ...inputs, revision: 'b'.repeat(40) }), /revision and package identity/);
  const forged = { ...buildPromotionJoin({ openVsx: open, marketplace: plans.marketplace }), pairSha256: hash('wrong pair') };
  await assert.rejects(verifyApprovedDelivery({ ...inputs, ...approve(open, plans.marketplace, forged) }), /approved join/);
  open.targets.localVsCode.evidence.activeWindowReloaded = false;
  await assert.rejects(verifyApprovedDelivery({ ...inputs, ...approve(open, plans.marketplace) }), /local acceptance/);
  await json('preflight-marketplace.json', { ok: false });
  await assert.rejects(verifyApprovedDelivery(inputs), /marketplace public preflight/);
});

test('protected delivery rejects assertions and installed receipts without active-window readback', async (context) => {
  const { inputs, plans } = await fixture(context);
  for (const key of ['open-vsx', 'marketplace']) {
    for (const [reloadEvidence, activeWindowReloaded] of [['operator-asserted', false], ['operator-asserted', true],
      ['manifest', false], ['manifest', undefined]]) {
      const changed = structuredClone(plans);
      const local = changed[key].targets.localVsCode;
      local.reloadEvidence = reloadEvidence;
      local.evidence.activeWindowReloaded = activeWindowReloaded;
      const approval = approve(changed['open-vsx'], changed.marketplace);
      await assert.rejects(verifyApprovedDelivery({ ...inputs, ...approval }), /active-window reload readback manifest/);
    }
  }
});

test('protected delivery independently verifies isolated receipts against each hosted candidate', async (context) => {
  const { inputs, plans, json } = await fixture(context);
  for (const key of ['open-vsx', 'marketplace']) {
    const target = getExtensionTarget(key);
    const local = plans[key].targets.localVsCode;
    const { extensionId, sha256 } = local.evidence;
    const build = { extensionId: 'fixture.shared-build-identity', extensionVersion: version, sourceRevision: revision, sourceState: 'clean',
      buildMode: 'production', manifestSha256: hash('execution identity') };
    const files = DISTRIBUTION_FILES.map((path) => ({ path, bytes: 1, sha256: hash(path) }));
    const bundle = { files, sha256: bundleInventoryDigest(files) };
    await json(`${key}-manifest.json`, { source: { ...source, executionIdentity: build }, bundle,
      artifact: { sha256 }, package: { publisher: target.publisher, name: target.name, version } });
    await json(`preflight-${key}.json`, { ok: true, mode: 'public-release', checks: {
      git: { ...source, revision }, npmCandidate: { package: packageIdentity, tarball: { sha256: npmSha } },
      vsixCandidate: { target: { key, extensionId }, artifactSha256: sha256, actualSha256: sha256,
        integrity: true, bundleSha256: bundle.sha256 }, vsixPair: { ok: true, pairSha256 },
    } });
    const runtimeIdentity = { extensionId, extensionVersion: version, extensionMode: 'production' };
    const activation = (time) => ({ time: new Date(time).toISOString(), executionIdentity: build, runtimeIdentity });
    const receipt = { schema: 'jsonlview.isolated-vsix-reload.v2', profileScope: 'isolated-production-vsix', synthetic: true,
      activeWindowReloaded: true, syntheticFixturesUnchanged: true, cleanupPassed: true,
      host: { executableSha256: hash('host'), commit: revision, version: '1.143.1' },
      candidate: { vsixSha256: sha256, buildExtensionId: build.extensionId, manifestSha256: build.manifestSha256,
        installed: { extensionId, version, bundles: Object.fromEntries(files.map((file) => [`dist/${file.path}`, file.sha256])) } },
      window: { commandId: 'workbench.action.reloadWindow', targetBefore: hash(key), targetAfter: hash(key),
        beforeEpoch: 1000, requestedAt: 2000, afterEpoch: 3000 },
      activation: { before: activation(1500), after: activation(3500) } };
    local.evidence.activeWindowReloaded = false;
    local.reloadEvidence = 'isolated-receipt';
    local.isolatedReload = { status: 'verified', schema: receipt.schema, profileScope: receipt.profileScope,
      sha256: hash(JSON.stringify(receipt)), receipt };
  }
  const delivery = (changed) => verifyApprovedDelivery({ ...inputs, ...approve(changed['open-vsx'], changed.marketplace) });
  assert.equal((await delivery(plans)).npmSha, npmSha);
  const changed = structuredClone(plans);
  const local = changed.marketplace.targets.localVsCode;
  const original = local.isolatedReload;
  for (const evidence of [{ ...original, receipt: undefined }, { ...original, sha256: hash('wrong digest') },
    plans['open-vsx'].targets.localVsCode.isolatedReload]) {
    local.isolatedReload = evidence;
    await assert.rejects(delivery(changed), /marketplace.*isolated reload receipt/);
  }
  for (const window of [{ afterEpoch: 1000 }, { targetBefore: 'raw-window', targetAfter: 'raw-window' }]) {
    const receipt = { ...original.receipt, window: { ...original.receipt.window, ...window } };
    local.isolatedReload = { ...original, receipt, sha256: hash(JSON.stringify(receipt)) };
    await assert.rejects(delivery(changed), /marketplace.*isolated reload receipt/);
  }
});

test('commissioning uses the exact official prepare attempt archive without rebuilding', async (context) => {
  const { inputs, directory } = await fixture(context);
  const repository = 'starSumi/JsonlView';
  const run = { id: 42, run_attempt: 3, path: '.github/workflows/extension-publish.yml', head_sha: revision,
    head_branch: 'main', head_repository: { full_name: repository }, event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success' };
  const parent = await mkdtemp(join(tmpdir(), 'jsonlview-commission-test-'));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const downloaded = join(parent, 'download');
  const calls = [];
  const execute = (binary, args) => {
    assert.equal(binary, 'gh');
    calls.push(args);
    if (args[0] === 'api') return JSON.stringify(run);
    cpSync(directory, downloaded, { recursive: true });
  };
  const args = { ...inputs, directory: downloaded };
  assert.equal((await downloadAndVerifyApprovedDelivery(args, { repository, execute })).npmSha, npmSha);
  assert.deepEqual(calls, [['api', `repos/${repository}/actions/runs/42`],
    ['run', 'download', '42', '--repo', repository, '--name', 'jsonlview-extension-release-42-3', '--dir', downloaded]]);
  const changed = JSON.parse(inputs.approval);
  delete changed.candidateRun;
  const approval = JSON.stringify(changed);
  await assert.rejects(downloadAndVerifyApprovedDelivery({ ...args, approval, approvalSha: hash(approval) },
    { repository, execute }), /pin the exact candidate run/);
  run.run_attempt = 4;
  await assert.rejects(downloadAndVerifyApprovedDelivery(args, { repository, execute }), /not the current successful attempt/);
  assert.equal(calls.length, 3);
});

test('npm evidence run must be the successful same-revision official workflow attempt', () => {
  const repository = 'starSumi/JsonlView';
  const run = { id: 42, run_attempt: 3, path: '.github/workflows/npm-publish.yml', head_sha: revision,
    head_branch: 'main', head_repository: { full_name: repository }, event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success' };
  const expected = { revision, repository, runId: '42' };
  assert.equal(npmEvidenceName(run, expected), 'jsonlview-npm-release-42-3');
  for (const changes of [{ id: 11 }, { run_attempt: 0 }, { path: '.github/workflows/ci.yml' },
    { head_sha: 'b'.repeat(40) }, { head_branch: 'not-main' }, { head_repository: { full_name: 'fork/project' } },
    { event: 'push' }, { conclusion: 'failure' }, { status: 'in_progress' }]) {
    assert.throws(() => npmEvidenceName({ ...run, ...changes }, expected), /successful dispatch/);
  }
});

function commissionFixture(proof) {
  const repository = 'starSumi/JsonlView';
  const commissionRun = { id: '43', attempt: 2 };
  const run = { id: 43, run_attempt: 2, path: '.github/workflows/extension-publish.yml', head_sha: revision,
    head_branch: 'main', head_repository: { full_name: repository }, event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success' };
  const receipt = { schemaVersion: 1, revision, approvalSha: proof.approvalSha, candidateRun: { ...proof.candidateRun }, commissionRun };
  const options = { repository, execute(binary, args) {
    assert.equal(binary, 'gh');
    if (args[0] === 'api') {
      assert.deepEqual(args, ['api', `repos/${repository}/actions/runs/43`]);
      return JSON.stringify(run);
    }
    assert.deepEqual(args.slice(0, -1), ['run', 'download', '43', '--repo', repository,
      '--name', 'jsonlview-release-commission-43-2', '--dir']);
    writeFileSync(join(args.at(-1), 'commission-proof.json'), JSON.stringify(receipt));
  } };
  return { commissionRun, run, receipt, options };
}

test('registry writes require an official successful commission for the exact release identity', async (context) => {
  const { inputs } = await fixture(context);
  const proof = await verifyApprovedDelivery(inputs);
  const { commissionRun, run, receipt, options } = commissionFixture(proof);
  assert.deepEqual(await verifyCommissionRun(proof, commissionRun.id, options), commissionRun);
  run.head_sha = 'b'.repeat(40);
  await assert.rejects(verifyCommissionRun(proof, commissionRun.id, options), /successful dispatch/);
  run.head_sha = revision;
  run.conclusion = 'failure';
  await assert.rejects(verifyCommissionRun(proof, commissionRun.id, options), /successful dispatch/);
  run.conclusion = 'success';
  for (const [field, value] of [['revision', 'b'.repeat(40)], ['approvalSha', hash('different approval')],
    ['candidateRun', { id: '42', attempt: 4 }], ['candidateRun', { id: '99', attempt: 3 }],
    ['commissionRun', { id: '43', attempt: 1 }]]) {
    const original = receipt[field];
    receipt[field] = value;
    await assert.rejects(verifyCommissionRun(proof, commissionRun.id, options), /Commission receipt does not match/);
    receipt[field] = original;
  }
  await assert.rejects(verifyCommissionRun(proof, commissionRun.id, { ...options, expectedAttempt: 1 }), /no longer the current/);
});

test('npm promotion rejects missing or unequal original and fresh registry proof', async (context) => {
  const { directory, json, inputs } = await fixture(context);
  const registryDirectory = join(directory, 'registry');
  await mkdir(registryDirectory);
  const request = { directory, registryDirectory, revision, version, tag: 'latest' };
  const prior = { schemaVersion: 1, ok: true, registry: 'npmjs', status: 'sha256-match',
    target: packageIdentity, candidate: { sha256: npmSha }, registryArtifact: { sha256: npmSha } };
  await assert.rejects(verifyNpmPromotion(request), /delivery-proof.json/);
  await json('delivery-proof.json', await verifyApprovedDelivery(inputs));
  await json('npm-artifact-readback.json', { ...prior, status: 'readback-failed' });
  await assert.rejects(verifyNpmPromotion(request), /Prior official publication/);
  await json('npm-artifact-readback.json', prior);
  await assert.rejects(verifyNpmPromotion(request), /npm-pack-metadata.json/);
  await json('registry/npm-pack-metadata.json', [{ ...packageIdentity, filename: '../candidate.tgz' }]);
  await assert.rejects(verifyNpmPromotion(request), /exact package and version/);
  await json('registry/npm-pack-metadata.json', [{ ...packageIdentity, filename: 'candidate.tgz' }]);
  await writeFile(join(registryDirectory, 'candidate.tgz'), 'different registry bytes');
  await assert.rejects(verifyNpmPromotion(request), /Fresh npm registry bytes differ/);
  await writeFile(join(registryDirectory, 'candidate.tgz'), npmBytes);
  await verifyNpmPromotion(request);
  const proof = await verifyApprovedDelivery(inputs);
  const { commissionRun, receipt, options } = commissionFixture(proof);
  await assert.rejects(verifyCommissionedNpmPromotion(request, options), /pin the exact candidate run/);
  await json('delivery-proof.json', { ...proof, commissionRun });
  await verifyCommissionedNpmPromotion(request, options);
  receipt.approvalSha = hash('different approval');
  await assert.rejects(verifyCommissionedNpmPromotion(request, options), /Commission receipt does not match/);
  await assert.rejects(verifyNpmPromotion({ ...request, version: '1.2.3-beta.1' }), /Invalid version or dist-tag/);
});

test('Marketplace receipt processing works on Node ESM and fails closed on other statuses', async (context) => {
  const { directory, json } = await fixture(context);
  const script = fileURLToPath(new URL('../../scripts/release-delivery-proof.mjs', import.meta.url));
  const receipt = join(directory, 'marketplace-publish.json');
  for (const [status, code] of [['version-visible-unverified', 0], ['already-present', 0], ['ambiguous', 1]]) {
    await json('marketplace-publish.json', { status });
    const result = spawnSync(process.execPath, [script, 'marketplace', receipt], { encoding: 'utf8' });
    assert.equal(result.status, code, result.stderr);
  }
});
