import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { compareBundleInventories } from './bundle-integrity.mjs';

const schema = 'jsonlview.isolated-vsix-reload.v2';
const profileScope = 'isolated-production-vsix';
const sha256 = /^[0-9a-f]{64}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const hasKeys = (value, keys) => value != null && typeof value === 'object'
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

export function isolatedReloadDigest(receipt) {
  return createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
}

export function prepareIsolatedReload(input, preflightVsix, vsix) {
  const local = checkIsolatedReload(input, preflightVsix, vsix, /^[A-Za-z0-9._:-]{1,128}$/);
  if (local.status !== 'verified') return local;
  const salt = randomBytes(32);
  const opaqueTarget = (target) => createHmac('sha256', salt).update(target).digest('hex');
  const { window } = local.receipt;
  const receipt = { ...local.receipt, window: { ...window,
    targetBefore: opaqueTarget(window.targetBefore), targetAfter: opaqueTarget(window.targetAfter) } };
  return { ...local, receipt, sha256: isolatedReloadDigest(receipt) };
}

export function verifyIsolatedReload(input, preflightVsix, vsix) {
  return checkIsolatedReload(input, preflightVsix, vsix, sha256);
}

function checkIsolatedReload(input, preflightVsix, vsix, targetPattern) {
  const { receipt, sha256: receiptSha256 } = input ?? {};
  const reject = (reason) => ({ status: 'rejected', reason });
  if (!hasKeys(receipt, ['schema', 'profileScope', 'synthetic', 'activeWindowReloaded', 'syntheticFixturesUnchanged',
    'cleanupPassed', 'host', 'candidate', 'window', 'activation'])
    || !hasKeys(receipt.host, ['executableSha256', 'commit', 'version'])
    || !hasKeys(receipt.candidate, ['vsixSha256', 'buildExtensionId', 'manifestSha256', 'installed'])
    || !hasKeys(receipt.candidate.installed, ['extensionId', 'version', 'bundles'])
    || !hasKeys(receipt.window, ['commandId', 'targetBefore', 'targetAfter', 'beforeEpoch', 'requestedAt', 'afterEpoch'])
    || !hasKeys(receipt.activation, ['before', 'after'])
    || typeof receiptSha256 !== 'string' || !sha256.test(receiptSha256)
    || receipt?.schema !== schema || receipt.profileScope !== profileScope || receipt.synthetic !== true
    || receipt.activeWindowReloaded !== true || receipt.syntheticFixturesUnchanged !== true || receipt.cleanupPassed !== true
    || typeof receipt.host?.executableSha256 !== 'string' || !sha256.test(receipt.host.executableSha256)
    || typeof receipt.host.commit !== 'string' || !/^[0-9a-f]{40}$/.test(receipt.host.commit)
    || typeof receipt.host.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(receipt.host.version)) {
    return reject('schema, scope, host or completion checks');
  }

  const expectedVsixSha256 = preflightVsix?.actualSha256;
  const build = vsix?.source?.executionIdentity;
  const installed = receipt.candidate?.installed;
  const version = vsix?.package?.version;
  const extensionId = preflightVsix?.target?.extensionId;
  if (preflightVsix?.integrity !== true || typeof expectedVsixSha256 !== 'string' || !sha256.test(expectedVsixSha256)
    || vsix?.artifact?.sha256 !== expectedVsixSha256 || receipt.candidate?.vsixSha256 !== expectedVsixSha256
    || typeof extensionId !== 'string' || extensionId !== `${vsix.package?.publisher}.${vsix.package?.name}`
    || installed?.extensionId !== extensionId || typeof version !== 'string' || installed.version !== version
    || build?.buildMode !== 'production' || build.sourceState !== 'clean' || build.sourceRevision !== vsix.source.gitSha
    || typeof build.extensionId !== 'string' || typeof build.manifestSha256 !== 'string' || !sha256.test(build.manifestSha256)
    || build.extensionVersion !== version || receipt.candidate?.buildExtensionId !== build.extensionId
    || receipt.candidate?.manifestSha256 !== build.manifestSha256) {
    return reject('VSIX or execution identity');
  }
  if (compareBundleInventories(vsix.bundle).length > 0 || vsix.bundle.sha256 !== preflightVsix.bundleSha256
    || !isDeepStrictEqual(installed.bundles, Object.fromEntries(vsix.bundle.files.map(({ path, sha256: digest }) => [`dist/${path}`, digest])))) {
    return reject('installed bundle inventory');
  }

  const { commandId, targetBefore, targetAfter, beforeEpoch, requestedAt, afterEpoch } = receipt.window ?? {};
  if (commandId !== 'workbench.action.reloadWindow' || typeof targetBefore !== 'string' || !targetPattern.test(targetBefore)
    || targetBefore !== targetAfter || ![beforeEpoch, requestedAt, afterEpoch].every(Number.isFinite)
    || !(beforeEpoch > 0 && beforeEpoch < requestedAt && requestedAt <= afterEpoch)) {
    return reject('window or renderer epochs');
  }
  const { before, after } = receipt.activation ?? {};
  if (![before, after].every((activation) => hasKeys(activation, ['time', 'executionIdentity', 'runtimeIdentity'])
    && typeof activation.time === 'string' && timestamp.test(activation.time))) {
    return reject('activation shape or timestamp format');
  }
  const beforeTime = Date.parse(before?.time);
  const afterTime = Date.parse(after?.time);
  if (!(beforeEpoch <= beforeTime && beforeTime < requestedAt && afterEpoch <= afterTime)) {
    return reject('activation timestamps');
  }
  const runtime = { extensionId, extensionVersion: version, extensionMode: 'production' };
  for (const activation of [before, after]) {
    if (!isDeepStrictEqual(activation.executionIdentity, build) || !isDeepStrictEqual(activation.runtimeIdentity, runtime)) {
      return reject('production activation identities');
    }
  }
  if (isolatedReloadDigest(receipt) !== receiptSha256) return reject('receipt digest');
  return { status: 'verified', schema, profileScope, sha256: receiptSha256, receipt };
}
