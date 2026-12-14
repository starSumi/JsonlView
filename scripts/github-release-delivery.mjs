import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { downloadAndVerifyApprovedDelivery, verifyCommissionRun } from './release-delivery-proof.mjs';

const shaPattern = /^[a-f0-9]{40}$/;
const num = '(?:0|[1-9][0-9]*)';
const identifier = `(?:${num}|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)`;
const versionPattern = new RegExp(`^(${num})\\.(${num})\\.(${num})(-(${identifier})(\\.${identifier})*)?$`);
const targets = ['open-vsx', 'marketplace'];
const environment = 'github-release';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function requireRelease(condition, reason) {
  if (!condition) throw new Error(reason);
}

export function releaseIdentity({ version, tag, revision, dispatchSha }) {
  requireRelease(typeof version === 'string' && versionPattern.test(version) && !/\s/.test(version)
    && tag === `v${version}`, 'Tag must equal v plus the exact commissioned SemVer (no build metadata)');
  requireRelease(shaPattern.test(revision ?? '') && shaPattern.test(dispatchSha ?? ''),
    'Reviewed candidate and dispatch SHA must both be full commit SHAs');
  return { version, tag, revision, prerelease: version.includes('-') };
}

export async function requireCandidateAncestor(client, revision, dispatchSha) {
  const comparison = await client.json(`/compare/${revision}...${dispatchSha}`);
  requireRelease(['ahead', 'identical'].includes(comparison.status)
    && comparison.merge_base_commit?.sha === revision,
  'Commissioned candidate must be an ancestor of the reviewed dispatch SHA');
}

function compareStable(left, right) {
  const rightParts = right.split('.');
  for (const [index, part] of left.split('.').entries()) {
    const difference = BigInt(part) - BigInt(rightParts[index]);
    if (difference !== 0n) return difference > 0n ? 1 : -1;
  }
  return 0;
}

export function githubClient(repository, token, request = fetch) {
  requireRelease(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) && !repository.includes('..') && token,
    'Missing GitHub repository or workflow token');
  const root = `https://api.github.com/repos/${repository}`;
  const headers = { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' };
  const send = (url, options) => request(url, { signal: AbortSignal.timeout(120_000), redirect: 'error', ...options });
  async function json(path, { method = 'GET', payload, missing = false, anonymous = false } = {}) {
    const response = await send(`${root}${path}`, {
      method,
      headers: { ...(anonymous ? {} : headers), Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    if (missing && response.status === 404) return null;
    requireRelease(response.ok, `GitHub ${method} ${path} failed (HTTP ${response.status}); inspect remote state before retry`);
    return response.json();
  }
  async function paginate(path) {
    const result = [];
    for (let page = 1; page <= 100; page += 1) {
      const items = await json(`${path}?per_page=100&page=${page}`);
      requireRelease(Array.isArray(items), 'Unexpected GitHub list response');
      result.push(...items);
      if (items.length < 100) return result;
    }
    throw new Error('GitHub list exceeds scan limit; no publication decision made');
  }
  const downloadUrl = (tag, name) => `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
  return {
    json,
    paginate,
    async upload(id, asset) {
      const url = `https://uploads.github.com/repos/${repository}/releases/${id}/assets?name=${encodeURIComponent(asset.name)}`;
      const response = await send(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: asset.bytes });
      requireRelease(response.status === 201, `GitHub asset upload returned HTTP ${response.status}; inspect the draft before retry`);
    },
    async download(tag, asset, draft) {
      if (!draft) return send(downloadUrl(tag, asset.name), { redirect: 'follow' });
      const response = await send(`${root}/releases/assets/${asset.id}`, {
        redirect: 'manual', headers: { ...headers, Accept: 'application/octet-stream' },
      });
      if (response.status !== 302) return response;
      const location = new URL(response.headers.get('location'));
      requireRelease(location.protocol === 'https:' && !location.username && !location.password,
        'Unexpected GitHub asset redirect');
      return send(location, { redirect: 'follow' });
    },
  };
}

export async function requireProtectedEnvironment(client) {
  const path = `/environments/${environment}`;
  const settings = await client.json(path);
  requireRelease(settings.name === environment && settings.can_admins_bypass === false
    && settings.protection_rules?.some((rule) => rule.type === 'required_reviewers'
      && rule.prevent_self_review === false && rule.reviewers?.some((reviewer) =>
        reviewer.type === 'User' && reviewer.reviewer?.login === 'starSumi'))
    && settings.deployment_branch_policy?.custom_branch_policies === true
    && settings.deployment_branch_policy.protected_branches === false,
  'Configure github-release with starSumi as required reviewer, self-review allowed, no admin bypass, and a main-only branch policy');
  const policy = await client.json(`${path}/deployment-branch-policies?per_page=100`);
  requireRelease(policy.total_count === 1 && policy.branch_policies?.length === 1
    && policy.branch_policies[0].type === 'branch' && policy.branch_policies[0].name === 'main',
  'github-release must allow exactly the main branch and no tags');
}

export async function requireRegistryReview(client, repository, identity, receipt, digest) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/([1-9][0-9]*)#issuecomment-([1-9][0-9]*)$/.exec(receipt ?? '');
  requireRelease(match?.[0] === receipt && match[1] === repository, 'Registry review must point to a same-repository issue or PR comment');
  const comment = await client.json(`/issues/comments/${match[4]}`, { anonymous: true });
  requireRelease(comment.issue_url === `https://api.github.com/repos/${repository}/issues/${match[3]}`
    && ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(comment.author_association), 'Registry review must be a repository maintainer comment on the selected issue or PR');
  requireRelease(typeof comment.body === 'string' && sha256(comment.body) === digest, 'Registry review body differs from the reviewed SHA-256');
  const lines = comment.body.split(/\r?\n/);
  const registries = ['npm', ...targets];
  const outcomes = registries.map((target) => lines.filter((line) => line.startsWith(`${target}:`)));
  requireRelease(lines.filter((line) => line.startsWith('tag:')).join('\n') === `tag: ${identity.tag}`
    && lines.filter((line) => line.startsWith('revision:')).join('\n') === `revision: ${identity.revision}`
    && outcomes.every((matches) => matches.length === 1 && /^[a-z-]+: (verified|deferred) - \S/.test(matches[0])),
  'Registry review must record tag, revision, and one verified or explicitly deferred outcome per registry');
  return registries.filter((target, index) => outcomes[index][0].startsWith(`${target}: deferred - `));
}

export async function requireRemoteTag(client, { tag, revision }) {
  const ref = await client.json(`/git/ref/tags/${encodeURIComponent(tag)}`);
  requireRelease(ref.ref === `refs/tags/${tag}`, 'Remote did not return the exact tag ref');
  let object = ref.object;
  for (let depth = 0; object?.type === 'tag' && depth < 8; depth += 1) {
    requireRelease(shaPattern.test(object.sha) && object.sha.length === 40, 'Invalid annotated tag object SHA');
    const annotated = await client.json(`/git/tags/${object.sha}`);
    requireRelease(annotated.sha === object.sha, 'Remote annotated tag identity mismatch');
    object = annotated.object;
  }
  requireRelease(object?.type === 'commit' && object.sha === revision, 'Remote tag does not peel to the commissioned commit');
}

function validateRelease(release, identity, body) {
  requireRelease(Number.isSafeInteger(release?.id) && release.id > 0 && release.tag_name === identity.tag
    && release.name === `JsonlView ${identity.tag}` && release.body === body
    && release.prerelease === identity.prerelease && typeof release.draft === 'boolean',
  'Existing release differs from the reviewed release; no edits or replacement allowed');
}

async function verifyAssets(client, release, expected, allowMissing) {
  const missing = new Map(expected.map((asset) => [asset.name, asset]));
  for (const asset of await client.paginate(`/releases/${release.id}/assets`)) {
    const local = missing.get(asset.name);
    requireRelease(local && Number.isSafeInteger(asset.id) && asset.id > 0 && asset.state === 'uploaded'
      && asset.size === local.bytes.length && (asset.digest == null || asset.digest === `sha256:${local.sha256}`),
    'Release contains an unexpected, duplicate, incomplete or mismatched asset; no overwrite allowed');
    const response = await client.download(release.tag_name, asset, release.draft);
    requireRelease(response.ok && response.body, `Asset download failed (HTTP ${response.status})`);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      requireRelease(size <= local.bytes.length, 'Downloaded GitHub asset exceeds commissioned size');
      hash.update(chunk);
    }
    requireRelease(size === local.bytes.length && hash.digest('hex') === local.sha256,
      'Downloaded GitHub asset bytes differ from the commissioned VSIX');
    missing.delete(asset.name);
  }
  requireRelease(allowMissing || missing.size === 0, 'Release is missing commissioned assets');
  return [...missing.values()];
}

async function releaseState(client, identity) {
  const releases = await client.paginate('/releases');
  const matching = releases.filter((item) => item.tag_name === identity.tag);
  requireRelease(matching.length <= 1, 'Multiple releases claim this tag');
  const newerStable = !identity.prerelease && releases.some((item) => {
    if (item.draft || item.prerelease || item.tag_name === identity.tag) return false;
    const version = item.tag_name?.replace(/^v/, '');
    requireRelease(versionPattern.test(version ?? '') && !version.includes('-') && !/\s/.test(version),
      'Cannot order a published stable GitHub release; manual review required');
    return compareStable(version, identity.version) >= 0;
  });
  return { current: matching[0], newerStable };
}

export async function deliverRelease(client, identity, body, assets) {
  await requireRemoteTag(client, identity);
  let { current, newerStable } = await releaseState(client, identity);
  const latestBefore = identity.prerelease ? await client.json('/releases/latest', { missing: true, anonymous: true }) : null;
  const publishing = !current || current.draft;
  if (publishing) {
    requireRelease(!newerStable, 'Stable GitHub delivery would backfill or move latest backwards');
    if (!current) {
      await requireRemoteTag(client, identity);
      current = await client.json('/releases', { method: 'POST', payload: {
        tag_name: identity.tag, target_commitish: identity.revision, name: `JsonlView ${identity.tag}`,
        body, draft: true, prerelease: identity.prerelease, make_latest: 'false',
      } });
      requireRelease(current.draft === true, 'GitHub did not create a draft');
    }
    validateRelease(current, identity, body);
    for (const asset of await verifyAssets(client, current, assets, true)) await client.upload(current.id, asset);
    const staged = await releaseState(client, identity);
    validateRelease(staged.current, identity, body);
    requireRelease(!staged.newerStable && staged.current.id === current.id && staged.current.draft,
      'Draft or stable release ordering changed during staging');
    await verifyAssets(client, staged.current, assets, false);
    await requireRemoteTag(client, identity);
    await client.json(`/releases/${current.id}`, { method: 'PATCH', payload: {
      draft: false, prerelease: identity.prerelease, make_latest: identity.prerelease ? 'false' : 'true',
    } });
  }
  const published = await releaseState(client, identity);
  validateRelease(published.current, identity, body);
  requireRelease(published.current.id === current.id && !published.current.draft, 'Expected release is not public');
  const publicRelease = await client.json(`/releases/tags/${encodeURIComponent(identity.tag)}`, { anonymous: true });
  validateRelease(publicRelease, identity, body);
  requireRelease(publicRelease.id === current.id && !publicRelease.draft, 'Anonymous release readback is inconsistent');
  await requireRemoteTag(client, identity);
  await verifyAssets(client, published.current, assets, false);
  const latest = await client.json('/releases/latest', { missing: true, anonymous: true });
  const isLatest = latest?.id === current.id && latest?.tag_name === identity.tag;
  requireRelease(isLatest === (!identity.prerelease && (publishing || !published.newerStable))
    && (!identity.prerelease || !publishing || latestBefore?.id === latest?.id), 'Anonymous latest-release readback is inconsistent');
  return { tag: identity.tag, revision: identity.revision, releaseId: current.id, latest: isLatest,
    assets: assets.map(({ name, sha256, bytes }) => ({ name, sha256, size: bytes.length })) };
}

async function main(mode, env) {
  requireRelease(['preflight', 'deliver'].includes(mode) && env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_REPOSITORY === 'starSumi/JsonlView',
  'Run only via the official main-branch GitHub Release dispatch');
  const version = env.RELEASE_TAG?.slice(1);
  const identity = releaseIdentity({ version, tag: env.RELEASE_TAG, revision: env.RELEASE_REVISION, dispatchSha: env.GITHUB_SHA });
  const notes = env.RELEASE_NOTES?.trim();
  requireRelease(notes && notes.length <= 12_000, 'Supply reviewed public release notes (at most 12,000 characters)');
  const repository = env.GITHUB_REPOSITORY;
  const client = githubClient(repository, env.GH_TOKEN);
  await requireCandidateAncestor(client, identity.revision, env.GITHUB_SHA);
  await requireProtectedEnvironment(client);
  await requireRemoteTag(client, identity);
  const review = () => requireRegistryReview(client, repository, identity, env.REGISTRY_REVIEW, env.REGISTRY_REVIEW_SHA);
  const deferred = await review();
  const labels = { npm: 'npm', 'open-vsx': 'Open VSX', marketplace: 'VS Code Marketplace' };
  const disclosure = deferred.length ? ` Registry delivery deferred for this release: ${deferred.map((target) => labels[target]).join(', ')}.` : '';
  const body = `${notes}\n\nThe two VSIX downloads are GitHub Release assets. npm, Open VSX, and VS Code Marketplace availability is tracked separately.${disclosure}`;
  const directory = join(await mkdtemp(join(tmpdir(), 'jsonlview-github-release-')), 'candidate');
  const proof = await downloadAndVerifyApprovedDelivery({ directory, ...identity,
    approval: env.RELEASE_APPROVAL, approvalSha: env.RELEASE_APPROVAL_SHA }, { repository });
  await verifyCommissionRun(proof, env.COMMISSION_RUN_ID, { repository });
  if (mode === 'preflight') {
    const { current, newerStable } = await releaseState(client, identity);
    if (current) validateRelease(current, identity, body);
    requireRelease(!newerStable || (current && !current.draft), 'Stable GitHub delivery would backfill or move latest backwards');
    console.log(`Verified protected GitHub delivery inputs for ${identity.tag} at ${identity.revision}`);
    return;
  }
  const assets = await Promise.all(targets.map(async (target) => {
    const bytes = await readFile(join(directory, `${target}.vsix`));
    return { name: `JsonlView-${version}-${target}.vsix`, bytes, sha256: sha256(bytes) };
  }));
  await requireProtectedEnvironment(client);
  await review();
  console.log(JSON.stringify(await deliverRelease(client, identity, body, assets)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2], process.env).catch((error) => {
    console.error(error instanceof SyntaxError ? 'Invalid GitHub delivery evidence JSON' : error.message);
    process.exitCode = 1;
  });
}
