import { isDeepStrictEqual } from 'node:util';
import { compareBundleInventories } from './bundle-integrity.mjs';

const schema = 'jsonlview.isolated-vsix-reload.v2';
const profileScope = 'isolated-production-vsix';
const sha256 = /^[0-9a-f]{64}$/;

export function verifyIsolatedReload(input, preflightVsix, vsix) {
  const { receipt, sha256: receiptSha256 } = input ?? {};
  const reject = (reason) => ({ status: 'rejected', reason });
  if (typeof receiptSha256 !== 'string' || !sha256.test(receiptSha256)
    || receipt?.schema !== schema || receipt.profileScope !== profileScope || receipt.synthetic !== true
    || receipt.activeWindowReloaded !== true || receipt.syntheticFixturesUnchanged !== true || receipt.cleanupPassed !== true
    || typeof receipt.host?.executableSha256 !== 'string' || !sha256.test(receipt.host.executableSha256)
    || !/^[0-9a-f]{40}$/.test(receipt.host.commit ?? '') || !/^\d+\.\d+\.\d+$/.test(receipt.host.version ?? '')) {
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
  if (commandId !== 'workbench.action.reloadWindow' || typeof targetBefore !== 'string' || targetBefore.length === 0
    || targetBefore !== targetAfter || ![beforeEpoch, requestedAt, afterEpoch].every(Number.isFinite)
    || !(beforeEpoch > 0 && beforeEpoch < requestedAt && requestedAt <= afterEpoch)) {
    return reject('window or renderer epochs');
  }
  const { before, after } = receipt.activation ?? {};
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
  return { status: 'verified', schema, profileScope, sha256: receiptSha256 };
}
