import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { verifyIsolatedReload } from './isolated-reload-evidence.mjs';
import { buildPromotionJoin } from './promotion-join-contract.mjs';
import { getExtensionTarget, getReleaseTargets } from './release-targets.mjs';

const digestPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)){2}(?:-[0-9A-Za-z.-]+)?$/;
const npmName = getReleaseTargets().npm.name;
const tarball = 'jsonl-view-npm.tgz';
const targets = ['open-vsx', 'marketplace'];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

function requireProof(condition, reason) {
  if (!condition) throw new Error(reason);
}

export function npmEvidenceName(run, { revision, repository, runId }) {
  return officialArtifactName(run, { revision, repository, runId }, 'npm-publish.yml', 'jsonlview-npm-release');
}

export function candidateEvidenceName(run, { revision, repository, runId }) {
  return officialArtifactName(run, { revision, repository, runId }, 'extension-publish.yml', 'jsonlview-extension-release');
}

function officialArtifactName(run, { revision, repository, runId }, workflow, prefix) {
  requireProof(/^[1-9]\d*$/.test(runId ?? '') && String(run.id) === runId
    && Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0
    && run.path === `.github/workflows/${workflow}`
    && run.head_repository?.full_name === repository && run.head_branch === 'main'
    && /^[a-f0-9]{40}$/.test(revision ?? '') && run.head_sha === revision
    && run.event === 'workflow_dispatch' && run.status === 'completed' && run.conclusion === 'success',
  'Evidence must come from a successful dispatch of the official workflow at this main revision');
  return `${prefix}-${runId}-${run.run_attempt}`;
}

function candidateRunFromApproval(approval) {
  const candidateRun = approval?.candidateRun;
  requireProof(typeof candidateRun?.id === 'string' && /^[1-9]\d*$/.test(candidateRun.id)
    && Number.isSafeInteger(candidateRun.attempt) && candidateRun.attempt > 0,
  'Approval must pin the exact candidate run ID and attempt');
  return candidateRun;
}

function readApproval(approval, approvalSha) {
  requireProof(digestPattern.test(approvalSha ?? '') && typeof approval === 'string'
    && sha256(approval) === approvalSha, 'Missing approval envelope or reviewed SHA-256 does not match');
  return JSON.parse(approval);
}

function fetchOfficialRun(repository, runId, execute) {
  requireProof(/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') && /^[1-9]\d*$/.test(runId ?? ''),
    'Invalid evidence repository or run ID');
  return JSON.parse(execute('gh', ['api', `repos/${repository}/actions/runs/${runId}`], { encoding: 'utf8' }));
}

function downloadRunArtifact(repository, runId, artifact, directory, execute) {
  execute('gh', ['run', 'download', runId, '--repo', repository, '--name', artifact, '--dir', directory],
    { stdio: ['ignore', 'ignore', 'inherit'] });
}

export async function downloadAndVerifyApprovedDelivery(inputs, { repository, execute = execFileSync }) {
  const { directory, revision, approval, approvalSha } = inputs;
  const { id, attempt } = candidateRunFromApproval(readApproval(approval, approvalSha));
  const run = fetchOfficialRun(repository, id, execute);
  const artifact = candidateEvidenceName(run, { revision, repository, runId: id });
  requireProof(run.run_attempt === attempt, 'Approved candidate attempt is not the current successful attempt');
  await mkdir(directory);
  downloadRunArtifact(repository, id, artifact, directory, execute);
  return verifyApprovedDelivery(inputs);
}

export async function verifyCommissionRun(proof, runId, { repository, execute = execFileSync, expectedAttempt }) {
  const candidateRun = candidateRunFromApproval(proof);
  requireProof(digestPattern.test(proof.approvalSha ?? ''), 'Commission requires a reviewed approval SHA-256');
  const run = fetchOfficialRun(repository, runId, execute);
  const artifact = officialArtifactName(run, { revision: proof.revision, repository, runId },
    'extension-publish.yml', 'jsonlview-release-commission');
  requireProof(expectedAttempt === undefined || run.run_attempt === expectedAttempt,
    'Previously verified commission attempt is no longer the current successful attempt');
  const directory = await mkdtemp(join(tmpdir(), 'jsonlview-release-commission-'));
  downloadRunArtifact(repository, runId, artifact, directory, execute);
  const receipt = await readJson(join(directory, 'commission-proof.json'));
  const commissionRun = { id: runId, attempt: run.run_attempt };
  requireProof(isDeepStrictEqual(receipt, {
    schemaVersion: 1, revision: proof.revision, approvalSha: proof.approvalSha, candidateRun, commissionRun,
  }), 'Commission receipt does not match the exact revision, approval digest, candidate run/attempt, and commission run/attempt');
  return commissionRun;
}

async function verifyPreflights(directory, { revision, version, npmSha, vsix, source, pairSha, isolatedReloads }) {
  const manifest = await readJson(join(directory, 'npm-manifest.json'));
  requireProof(manifest.package?.name === npmName && manifest.package?.version === version
    && manifest.tarball?.sha256 === npmSha, 'npm manifest does not bind this identity and tarball');
  for (const key of targets) {
    const report = await readJson(join(directory, `preflight-${key}.json`));
    const { git, npmCandidate, vsixCandidate, vsixPair } = report.checks ?? {};
    requireProof(report.ok === true && report.mode === 'public-release'
      && git?.revision === revision && git.gitState === 'clean'
      && npmCandidate?.package?.name === npmName && npmCandidate.package.version === version
      && npmCandidate.tarball?.sha256 === npmSha && vsixCandidate?.target?.key === key,
    `${key} public preflight does not bind this candidate`);
    if (vsix) {
      requireProof(git.statusSha256 === source.statusSha256 && git.diffSha256 === source.diffSha256
        && vsixCandidate.artifactSha256 === vsix[key]
        && vsixPair?.ok === true && vsixPair.pairSha256 === pairSha,
      `${key} public preflight does not bind the approved VSIX pair`);
    }
    if (isolatedReloads?.has(key)) {
      const approved = isolatedReloads.get(key);
      requireProof(approved?.status === 'verified', `${key} plan lacks a verified isolated reload receipt`);
      const vsixManifest = await readJson(join(directory, `${key}-manifest.json`));
      const verified = verifyIsolatedReload(approved, vsixCandidate, vsixManifest);
      requireProof(vsixCandidate.actualSha256 === vsix[key] && vsixManifest.source?.gitSha === revision
        && vsixManifest.package?.version === version && verified.status === 'verified' && isDeepStrictEqual(verified, approved),
      `${key} plan does not prove an isolated reload receipt for the exact hosted VSIX`);
    }
  }
}

export async function verifyApprovedDelivery({ directory, revision, version, approval, approvalSha }) {
  const envelope = readApproval(approval, approvalSha);
  const { openVsx, marketplace, promotionJoin } = envelope;
  const candidateRun = candidateRunFromApproval(envelope);
  const proof = buildPromotionJoin({ openVsx, marketplace, createdAt: promotionJoin?.createdAt });
  requireProof(proof.readyForPromotion && isDeepStrictEqual(proof, promotionJoin),
    'The approved join does not match the two green promotion plans');
  const source = proof.source;
  const npmSha = proof.candidate.npmTarballSha256;
  requireProof(/^[a-f0-9]{40}$/.test(revision ?? '') && source.gitSha === revision
    && source.statusSha256 && source.diffSha256 && versionPattern.test(version ?? '')
    && proof.candidate.version === version && proof.candidate.npmName === npmName && npmSha,
  'Promotion proof does not match this revision and package identity');
  const vsix = {};
  const isolatedReloads = new Map();
  for (const [key, plan] of [['open-vsx', openVsx], ['marketplace', marketplace]]) {
    const target = getExtensionTarget(key);
    const local = plan.targets?.localVsCode;
    const extensionId = `${target.publisher}.${target.name}`;
    const digest = plan.candidate.vsixSha256;
    requireProof(plan.source.gitState === 'clean' && plan.candidate.approvedNpmName === npmName
      && plan.candidate.publisher === target.publisher && plan.candidate.extensionName === target.name
      && digestPattern.test(digest ?? '') && local?.status === 'accepted'
      && local.evidence?.status === 'installed'
      && (local.reloadEvidence === 'isolated-receipt'
        || (local.reloadEvidence === 'manifest' && local.evidence.activeWindowReloaded === true))
      && local.evidence?.extensionId?.toLowerCase() === extensionId.toLowerCase()
      && local.evidence.version === version && local.evidence.sha256 === digest,
    `${key} plan does not prove local acceptance of the exact target with an active-window reload readback manifest or isolated reload receipt`);
    if (local.reloadEvidence === 'isolated-receipt') isolatedReloads.set(key, local.isolatedReload);
    vsix[key] = digest;
  }
  await verifyPreflights(directory, { revision, version, npmSha, vsix, source, pairSha: proof.pairSha256, isolatedReloads });
  requireProof(await readFile(join(directory, 'version.txt'), 'utf8') === version,
    'Candidate version file does not match the approved version');
  for (const [file, digest] of [[tarball, npmSha], ...targets.map((key) => [`${key}.vsix`, vsix[key]])]) {
    requireProof(sha256(await readFile(join(directory, file))) === digest, `${file} differs from the approved bytes`);
  }
  return { revision, version, npmName, npmSha, approvalSha, candidateRun };
}

export function requireMarketplaceReadbackState(report) {
  requireProof(['version-visible-unverified', 'already-present'].includes(report?.status),
    'Marketplace publication did not reach a publish/readback state');
}

export function requireDistTag(version, tag) {
  requireProof(versionPattern.test(version ?? '') && ['latest', 'beta', 'next', 'canary'].includes(tag)
    && !(tag === 'latest' && version.includes('-')), 'Invalid version or dist-tag combination');
}

export async function verifyNpmPromotion({ directory, registryDirectory, revision, version, tag }) {
  requireDistTag(version, tag);
  const gate = await readJson(join(directory, 'delivery-proof.json'));
  const prior = await readJson(join(directory, 'npm-artifact-readback.json'));
  const npmSha = sha256(await readFile(join(directory, tarball)));
  requireProof(gate.revision === revision && gate.version === version && gate.npmSha === npmSha
    && digestPattern.test(gate.approvalSha ?? '') && prior.schemaVersion === 1 && prior.registry === 'npmjs'
    && prior.ok === true && prior.status === 'sha256-match'
    && prior.target?.name === npmName && prior.target.version === version
    && prior.candidate?.sha256 === npmSha && prior.registryArtifact?.sha256 === npmSha,
  'Prior official publication did not verify this approved tarball against npm');
  await verifyPreflights(directory, { revision, version, npmSha });
  if (registryDirectory === undefined) return;
  const metadata = await readJson(join(registryDirectory, 'npm-pack-metadata.json'));
  requireProof(Array.isArray(metadata) && metadata.length === 1 && metadata[0]?.name === npmName
    && metadata[0]?.version === version && /^[A-Za-z0-9_.@+-]+\.tgz$/.test(metadata[0]?.filename ?? ''),
  'Fresh npm readback did not return the exact package and version');
  requireProof(sha256(await readFile(join(registryDirectory, metadata[0].filename))) === npmSha,
    'Fresh npm registry bytes differ from the approved publication');
}

export async function verifyCommissionedNpmPromotion(inputs, options) {
  requireProof(inputs.registryDirectory, 'Fresh npm registry readback is required');
  await verifyNpmPromotion(inputs);
  const gate = await readJson(join(inputs.directory, 'delivery-proof.json'));
  const commissionRun = candidateRunFromApproval({ candidateRun: gate.commissionRun });
  await verifyCommissionRun(gate, commissionRun.id, { ...options, expectedAttempt: commissionRun.attempt });
}

async function main([command, directory, registryDirectory]) {
  const revision = process.env.GITHUB_SHA;
  const repository = process.env.GITHUB_REPOSITORY;
  if (command === 'commission' || command === 'download-commissioned') {
    const { version } = await readJson(new URL('../package.json', import.meta.url));
    const approval = process.env.RELEASE_APPROVAL;
    const approvalSha = process.env.RELEASE_APPROVAL_SHA;
    const proof = await downloadAndVerifyApprovedDelivery({ directory, revision, version, approval, approvalSha }, { repository });
    if (command === 'commission') {
      const commissionRun = candidateRunFromApproval({ candidateRun: {
        id: process.env.GITHUB_RUN_ID, attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
      } });
      const receipt = { schemaVersion: 1, revision, approvalSha, candidateRun: proof.candidateRun, commissionRun };
      await writeFile(registryDirectory, `${JSON.stringify(receipt)}\n`, { flag: 'wx' });
    } else {
      const commissionRun = await verifyCommissionRun(proof, process.env.COMMISSION_RUN_ID, { repository });
      console.log(JSON.stringify({ ...proof, commissionRun }));
    }
  } else if (command === 'marketplace') {
    requireMarketplaceReadbackState(await readJson(directory));
  } else if (command === 'npm-evidence-name') {
    console.log(npmEvidenceName(await readJson(directory), { revision, repository: process.env.GITHUB_REPOSITORY,
      runId: process.env.EVIDENCE_RUN_ID }));
  } else if (command === 'promote' || command === 'prior-npm') {
    const inputs = { directory, registryDirectory, revision, version: process.env.NPM_VERSION, tag: process.env.NPM_DIST_TAG };
    if (command === 'promote') await verifyCommissionedNpmPromotion(inputs, { repository });
    else await verifyNpmPromotion(inputs);
  } else {
    throw new Error('Unknown delivery proof operation');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof SyntaxError ? 'Invalid delivery evidence JSON' : error.message);
    process.exitCode = 1;
  });
}
