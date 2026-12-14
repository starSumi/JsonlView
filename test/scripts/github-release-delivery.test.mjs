import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { deliverRelease, githubClient, releaseIdentity, requireCandidateAncestor, requireProtectedEnvironment, requireRegistryReview,
  requireRemoteTag } from '../../scripts/github-release-delivery.mjs';

const revision = 'a'.repeat(40);
const repository = 'starSumi/JsonlView';
const body = 'Reviewed notes';
const candidate = (version = '0.2.13') => releaseIdentity({ version, revision, dispatchSha: revision, tag: `v${version}` });
const assets = ['open-vsx', 'marketplace'].map((target) => {
  const bytes = Buffer.from(target);
  return { name: `JsonlView-0.2.13-${target}.vsix`, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
});

function fixture(identity = candidate()) {
  const writes = [];
  const downloads = [];
  const state = { latest: null, tagSha: revision, releases: [], uploaded: [], publicCorruption: false };
  const record = (draft) => ({ id: 1, tag_name: identity.tag, name: `JsonlView ${identity.tag}`, body, draft, prerelease: identity.prerelease });
  const stage = (asset) => state.uploaded.push({ id: state.uploaded.length + 1, name: asset.name, state: 'uploaded',
    size: asset.bytes.length, digest: `sha256:${asset.sha256}`, bytes: asset.bytes });
  const client = {
    async json(path, options) {
      if (path.startsWith('/git/ref/')) return { ref: `refs/tags/${identity.tag}`, object: { type: 'commit', sha: state.tagSha } };
      if (path === '/releases/latest') {
        assert.equal(options.anonymous, true);
        return state.latest;
      }
      if (path.startsWith('/releases/tags/')) {
        assert.equal(options.anonymous, true);
        return state.releases.find((release) => release.tag_name === identity.tag && !release.draft);
      }
      writes.push([path, options]);
      if (path === '/releases' && options.method === 'POST') {
        assert.equal(options.payload.draft, true);
        assert.equal(options.payload.target_commitish, revision);
        assert.equal(options.payload.make_latest, 'false');
        const draft = record(true);
        state.releases.push(draft);
        return draft;
      }
      assert.equal(path, '/releases/1');
      assert.equal(options.method, 'PATCH');
      assert.equal(options.payload.draft, false);
      assert.equal(options.payload.make_latest, identity.prerelease ? 'false' : 'true');
      state.releases[0].draft = false;
      if (options.payload.make_latest === 'true') state.latest = state.releases[0];
      return state.releases[0];
    },
    async paginate(path) { return path === '/releases' ? state.releases : state.uploaded; },
    async upload(id, asset) { writes.push(['upload', id, asset.name]); stage(asset); },
    async download(tag, asset, draft) {
      downloads.push([tag, asset.name, draft]);
      return new Response(!draft && state.publicCorruption ? Buffer.alloc(asset.size) : asset.bytes);
    },
  };
  return { state, client, writes, downloads, record, stage };
}

test('validates exact version and full candidate and dispatch SHAs', () => {
  assert.equal(candidate('0.2.13-rc.10').prerelease, true);
  for (const invalid of ['00.2.13', '0.2.13+build', '0.2.13-rc.01', '0.2.13-rc..1', '0.2.13\n']) {
    assert.throws(() => candidate(invalid), /exact commissioned SemVer/);
  }
  assert.throws(() => releaseIdentity({ ...candidate(), tag: 'v0.2.9', dispatchSha: revision }), /exact commissioned SemVer/);
  assert.throws(() => releaseIdentity({ ...candidate(), dispatchSha: 'main' }), /dispatch SHA/);
  assert.equal(releaseIdentity({ ...candidate(), dispatchSha: 'b'.repeat(40) }).revision, revision);
});

test('allows commissioned ancestors but rejects divergent and newer candidate commits', async () => {
  const dispatchSha = 'b'.repeat(40);
  for (const status of ['ahead', 'identical']) {
    await requireCandidateAncestor({ json: async (path) => {
      assert.equal(path, `/compare/${revision}...${dispatchSha}`);
      return { status, merge_base_commit: { sha: revision } };
    } }, revision, dispatchSha);
  }
  for (const comparison of [
    { status: 'behind', merge_base_commit: { sha: dispatchSha } },
    { status: 'diverged', merge_base_commit: { sha: revision } },
    { status: 'ahead', merge_base_commit: { sha: dispatchSha } },
  ]) {
    await assert.rejects(requireCandidateAncestor({ json: async () => comparison }, revision, dispatchSha), /ancestor/);
  }
});

test('peels annotated tags and rejects wrong commits or non-commit objects', async () => {
  const tagSha = 'b'.repeat(40);
  const tagClient = (object) => ({ async json(path) {
    if (path === `/git/tags/${tagSha}`) return { sha: tagSha, object };
    assert.equal(path, '/git/ref/tags/v0.2.13');
    return { ref: 'refs/tags/v0.2.13', object: { type: 'tag', sha: tagSha } };
  } });
  await requireRemoteTag(tagClient({ type: 'commit', sha: revision }), candidate());
  for (const object of [{ type: 'commit', sha: tagSha }, { type: 'blob', sha: revision }, { type: 'tag', sha: tagSha }]) {
    await assert.rejects(requireRemoteTag(tagClient(object), candidate()), /peel/);
  }
});

test('fails closed for missing or unprotected environment and permissive branch policies', async () => {
  const settings = { name: 'github-release', can_admins_bypass: false, protection_rules: [
    { type: 'required_reviewers', prevent_self_review: false, reviewers: [{ type: 'User', reviewer: { login: 'starSumi' } }] },
  ], deployment_branch_policy: { custom_branch_policies: true, protected_branches: false } };
  const policy = { total_count: 1, branch_policies: [{ type: 'branch', name: 'main' }] };
  const client = { json: async (path) => path.endsWith('per_page=100') ? policy : settings };
  await requireProtectedEnvironment(client);
  settings.protection_rules[0].prevent_self_review = true;
  await assert.rejects(requireProtectedEnvironment(client), /self-review allowed/);
  settings.protection_rules[0].prevent_self_review = false;
  settings.protection_rules[0].reviewers[0].reviewer.login = 'another-reviewer';
  await assert.rejects(requireProtectedEnvironment(client), /starSumi as required reviewer/);
  settings.protection_rules[0].reviewers[0].reviewer.login = 'starSumi';
  policy.branch_policies[0].type = 'tag';
  await assert.rejects(requireProtectedEnvironment(client), /allow exactly the main branch/);
  settings.can_admins_bypass = true;
  await assert.rejects(requireProtectedEnvironment(client), /no admin bypass/);
  await assert.rejects(requireProtectedEnvironment({ json: async () => { throw new Error('HTTP 404'); } }), /404/);
});

test('requires public maintainer attestation with exactly one disposition per registry', async () => {
  const url = `https://github.com/${repository}/pull/1#issuecomment-2`;
  const receipt = { issue_url: `https://api.github.com/repos/${repository}/issues/1`, author_association: 'OWNER',
    body: `tag: v0.2.13\nrevision: ${revision}\nnpm: verified - readback\nopen-vsx: verified - readback\nmarketplace: deferred - owner and reason` };
  const client = { async json(path, options) {
    assert.equal(path, '/issues/comments/2');
    assert.equal(options.anonymous, true);
    return receipt;
  } };
  const digest = () => createHash('sha256').update(receipt.body).digest('hex');
  assert.deepEqual(await requireRegistryReview(client, repository, candidate(), url, digest()), ['marketplace']);
  await assert.rejects(requireRegistryReview(client, repository, candidate('0.2.14'), url, digest()), /record tag/);
  const oldDigest = digest();
  receipt.body += '\nmarketplace: deferred - owner and reason';
  await assert.rejects(requireRegistryReview(client, repository, candidate(), url, oldDigest), /reviewed SHA-256/);
  await assert.rejects(requireRegistryReview(client, repository, candidate(), url, digest()), /one verified or explicitly deferred/);
  receipt.author_association = 'NONE';
  await assert.rejects(requireRegistryReview(client, repository, candidate(), url, digest()), /maintainer comment/);
});

test('creates a SHA-bound draft, verifies both staged and public downloads, and retries read-only', async () => {
  const { state, client, writes, downloads } = fixture();
  const result = await deliverRelease(client, candidate(), body, assets);
  assert.equal(result.latest, true);
  assert.equal(state.releases[0].draft, false);
  assert.deepEqual(writes.map(([path]) => path), ['/releases', 'upload', 'upload', '/releases/1']);
  assert.deepEqual(downloads.map((entry) => entry[2]), [true, true, false, false]);
  writes.length = 0;
  assert.deepEqual(await deliverRelease(client, candidate(), body, assets), result);
  assert.deepEqual(writes, []);
  state.latest = { id: 2, tag_name: 'v0.2.14', draft: false, prerelease: false };
  state.releases.push(state.latest);
  assert.equal((await deliverRelease(client, candidate(), body, assets)).latest, false);
  assert.deepEqual(writes, []);
});

test('resumes only missing assets on matching draft; rejects incomplete, unexpected and wrong bytes', async () => {
  const resumed = fixture();
  resumed.state.releases.push(resumed.record(true));
  resumed.stage(assets[0]);
  await deliverRelease(resumed.client, candidate(), body, assets);
  assert.deepEqual(resumed.writes.map(([path]) => path), ['upload', '/releases/1']);
  const mutations = [
    (asset) => { asset.name = 'commission-proof.json'; },
    (asset) => { asset.state = 'starter'; },
    (asset) => { asset.bytes = Buffer.alloc(asset.size); },
  ];
  for (const mutate of mutations) {
    const conflict = fixture();
    conflict.state.releases.push(conflict.record(true));
    conflict.stage(assets[0]);
    mutate(conflict.state.uploaded[0]);
    await assert.rejects(deliverRelease(conflict.client, candidate(), body, assets), /no overwrite|bytes differ/);
    assert.deepEqual(conflict.writes, []);
  }
});

test('fails on missing published assets, divergent notes or remote tag without writing', async () => {
  const published = fixture();
  published.state.releases.push(published.record(false));
  await assert.rejects(deliverRelease(published.client, candidate(), body, assets), /missing commissioned assets/);
  await assert.rejects(deliverRelease(published.client, candidate(), 'Other notes', assets), /no edits/);
  published.state.tagSha = 'b'.repeat(40);
  await assert.rejects(deliverRelease(published.client, candidate(), body, assets), /peel/);
  assert.deepEqual(published.writes, []);
});

test('does not publish older stable tags or make prereleases latest', async () => {
  const stable = fixture();
  stable.state.releases.push({ id: 2, tag_name: 'v0.3.0', draft: false, prerelease: false });
  await assert.rejects(deliverRelease(stable.client, candidate(), body, assets), /backfill/);
  assert.deepEqual(stable.writes, []);
  const identity = candidate('0.2.13-rc.1');
  const preview = fixture(identity);
  preview.state.latest = { id: 2, tag_name: 'v0.2.8', draft: false, prerelease: false };
  assert.equal((await deliverRelease(preview.client, identity, body, assets)).latest, false);
  assert.equal(preview.state.latest.tag_name, 'v0.2.8');
});

test('reports ambiguous publication or corrupt public bytes without modifying published assets on retry', async () => {
  const { state, client, writes } = fixture();
  const json = client.json;
  client.json = async (path, options) => {
    const result = await json(path, options);
    if (options?.method === 'PATCH') throw new Error('connection reset');
    return result;
  };
  await assert.rejects(deliverRelease(client, candidate(), body, assets), /connection reset/);
  state.publicCorruption = true;
  writes.length = 0;
  await assert.rejects(deliverRelease(client, candidate(), body, assets), /bytes differ/);
  assert.deepEqual(writes, []);
  state.publicCorruption = false;
  assert.equal((await deliverRelease(client, candidate(), body, assets)).latest, true);
  assert.deepEqual(writes, []);
});

test('uses anonymous asset readback and does not forward the draft API token to redirects', async () => {
  const requests = [];
  const asset = { ...assets[0], id: 5 };
  const client = githubClient(repository, 'test-token', async (url, options) => {
    requests.push([String(url), options]);
    const requestUrl = new URL(url);
    if (requestUrl.origin === 'https://api.github.com'
      && requestUrl.pathname === `/repos/${repository}/releases/assets/${asset.id}`
      && options.headers.Accept === 'application/octet-stream') {
      return new Response(null, { status: 302, headers: { Location: 'https://release-assets.githubusercontent.com/signed' } });
    }
    return new Response('{}', { status: options.method === 'POST' ? 201 : 200 });
  });
  await client.upload(1, asset);
  await client.download(candidate().tag, asset, true);
  await client.download(candidate().tag, asset, false);
  await client.json('/releases/latest', { anonymous: true });
  assert.match(requests[0][0], /^https:\/\/uploads\.github\.com\//);
  assert.equal(requests[0][1].headers['Content-Type'], 'application/octet-stream');
  assert.equal(requests[1][1].headers.Authorization, 'Bearer test-token');
  assert.equal(requests[2][1].headers, undefined);
  assert.equal(requests[3][1].headers, undefined);
  assert.equal(requests[4][1].headers.Authorization, undefined);
});
