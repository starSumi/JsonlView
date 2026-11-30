const SHA256 = /^[0-9a-f]{64}$/i;

export function buildPromotionJoin({ openVsx, marketplace, createdAt = new Date().toISOString() }) {
  const blockers = [];
  for (const [key, plan] of [['open-vsx', openVsx], ['marketplace', marketplace]]) {
    if (plan?.schemaVersion !== 2 || plan?.operation !== 'promotion-plan') blockers.push(`${key} input is not a version 2 promotion plan`);
    if (plan?.readyForPromotion !== true) blockers.push(`${key} promotion plan is not green`);
    if (plan?.candidate?.extensionTarget !== key) blockers.push(`${key} promotion plan targets ${String(plan?.candidate?.extensionTarget)}`);
  }
  const openPair = stringOrUndefined(openVsx?.candidate?.vsixPairSha256);
  const marketplacePair = stringOrUndefined(marketplace?.candidate?.vsixPairSha256);
  if (openPair === undefined || marketplacePair === undefined
    || !SHA256.test(openPair) || !SHA256.test(marketplacePair)) {
    blockers.push('promotion plans are missing valid paired-VSIX fingerprints');
  } else if (openPair.toLowerCase() !== marketplacePair.toLowerCase()) {
    blockers.push('promotion plans were produced from different VSIX pairs');
  }
  for (const [label, openValue, marketplaceValue] of [
    ['source commit', openVsx?.source?.gitSha, marketplace?.source?.gitSha],
    ['source status', openVsx?.source?.statusSha256, marketplace?.source?.statusSha256],
    ['source diff', openVsx?.source?.diffSha256, marketplace?.source?.diffSha256],
    ['version', openVsx?.candidate?.version, marketplace?.candidate?.version],
    ['npm name', openVsx?.candidate?.npmName, marketplace?.candidate?.npmName],
    ['npm tarball', openVsx?.candidate?.npmTarballSha256, marketplace?.candidate?.npmTarballSha256],
  ]) {
    if (typeof openValue !== 'string' || typeof marketplaceValue !== 'string'
      || openValue.toLowerCase() !== marketplaceValue.toLowerCase()) {
      blockers.push(`promotion plans have different ${label} evidence`);
    }
  }
  return {
    schemaVersion: 1,
    operation: 'promotion-join',
    createdAt,
    readyForPromotion: blockers.length === 0,
    blockers,
    pairSha256: openPair?.toLowerCase() ?? marketplacePair?.toLowerCase() ?? null,
    source: {
      gitSha: stringOrUndefined(openVsx?.source?.gitSha) ?? null,
      statusSha256: validDigestOrNull(openVsx?.source?.statusSha256),
      diffSha256: validDigestOrNull(openVsx?.source?.diffSha256),
    },
    candidate: {
      version: stringOrUndefined(openVsx?.candidate?.version) ?? null,
      npmName: stringOrUndefined(openVsx?.candidate?.npmName) ?? null,
      npmTarballSha256: validDigestOrNull(openVsx?.candidate?.npmTarballSha256),
    },
    targets: {
      openVsx: summarizeJoinedPlan(openVsx),
      marketplace: summarizeJoinedPlan(marketplace),
    },
  };
}

function summarizeJoinedPlan(plan) {
  return {
    extensionTarget: plan?.candidate?.extensionTarget ?? null,
    version: plan?.candidate?.version ?? null,
    vsixSha256: validDigestOrNull(plan?.candidate?.vsixSha256),
    pairSha256: validDigestOrNull(plan?.candidate?.vsixPairSha256),
  };
}

function validDigestOrNull(value) {
  return typeof value === 'string' && SHA256.test(value) ? value.toLowerCase() : null;
}

function stringOrUndefined(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}
