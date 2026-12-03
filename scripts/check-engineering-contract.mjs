import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkControlFlow } from './check-control-flow.mjs';
import { checkDeprecatedQueryDtoImports } from './check-query-dto-facade.mjs';
import { loadReleaseTargets } from './release-targets.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const requiredContractText = [
  '## Scope and Ownership',
  '## Mandatory Commands',
  '## Change Contract',
  '## Completion Levels',
  '## Decision Records',
  'external validation workspace',
  'pnpm check:agent-spec',
  'pnpm check:docs-index',
  'pnpm check:contract',
  'pnpm verify:execution-identity',
];
const adrFiles = [
  '001-format-profile-boundary.md',
  '002-generations-and-follow.md',
  '003-native-acceleration.md',
  '004-webview-rendering.md',
  '005-release-provenance.md',
  '006-claude-surface-strategies.md',
  '007-source-backed-format-discovery.md',
  '008-promotion-synchronization.md',
  '009-automatic-update-boundary.md',
  '010-toolchain-baseline.md',
  '011-runtime-topology-and-refactor-shape.md',
  '012-registry-extension-identities.md',
  '013-bounded-mixed-code-highlighting.md',
  '014-large-module-boundary-governance.md',
  '015-changelog-ci-guard.md',
  '016-otlp-metrics-and-columnar-format-gates.md',
];
const adrFields = [
  '## Pressure',
  '## Invariant',
  '## Owner',
  '## Alternatives',
  '## Probe',
  '## Decision',
  '## Evidence',
  '## Boundary',
  '## Revisit Trigger',
  '## Rollback',
];
const pinnedWorkflowActions = [
  {
    file: '.github/workflows/ci.yml',
    action: 'pnpm/action-setup',
    // v6.1.1 is an annotated tag; pin the peeled commit so GitHub receives an
    // immutable commit reference rather than the tag object itself.
    sha: '73e46992e05b19abd31f2f3c20e0e7370d762115',
  },
  {
    file: '.github/workflows/maintenance.yml',
    action: 'pnpm/action-setup',
    sha: '73e46992e05b19abd31f2f3c20e0e7370d762115',
  },
  {
    file: '.github/workflows/extension-publish.yml',
    action: 'pnpm/action-setup',
    sha: '73e46992e05b19abd31f2f3c20e0e7370d762115',
  },
  {
    file: '.github/workflows/npm-publish.yml',
    action: 'pnpm/action-setup',
    sha: '73e46992e05b19abd31f2f3c20e0e7370d762115',
  },
  {
    file: '.github/workflows/codeql.yml',
    action: 'github/codeql-action/init',
    sha: '915412ff23e8b7659517e607487dbeae018f2934',
  },
  {
    file: '.github/workflows/codeql.yml',
    action: 'github/codeql-action/analyze',
    sha: '915412ff23e8b7659517e607487dbeae018f2934',
  },
];

const failures = [];
const controlFlowTargets = {
  'src/experimental/session-navigator/source-intake.ts': [
    'MAX_IF_DEPTH', 'NO_NESTED_TERNARY', 'NO_DIRECT_MESSAGE_MATCH', 'NO_EMPTY_CATCH',
  ],
  'src/webview/state.ts': ['MAX_IF_DEPTH', 'NO_EMPTY_CATCH', 'NO_DIRECT_MESSAGE_MATCH'],
};
for (const { file, line, rule } of await checkControlFlow(root, controlFlowTargets)) {
  failures.push(`${file}:${line} [${rule}]`);
}
const queryDtoImports = await checkDeprecatedQueryDtoImports();
for (const violation of queryDtoImports.violations) {
  failures.push(`${violation.file}:${violation.line} imports deprecated ${violation.specifier}; use @shared/contracts/query-dto`);
}
const text = async (relativePath) => readFile(join(root, relativePath), 'utf8');
const exists = async (relativePath) => {
  try {
    await access(join(root, relativePath));
    return true;
  } catch {
    return false;
  }
};

const agents = await text('AGENTS.md');
for (const marker of requiredContractText) {
  if (!agents.includes(marker)) failures.push(`AGENTS.md missing: ${marker}`);
}

for (const directory of ['report', 'showcase', 'harness']) {
  if (await exists(directory)) failures.push(`transient directory must stay in sibling harness: ${directory}`);
}

// Git ignore rules must not become a hiding place for release candidates or
// credentials. Build output such as dist/ remains allowed, but root-level
// installable bundles and authentication material belong in the harness or in
// an external release environment.
try {
  const rootEntries = await readdir(root, { withFileTypes: true });
  const forbiddenIgnored = rootEntries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((entry) => /^(?:[^/\\]+\.(?:vsix|tgz|provenance\.json)|\.env(?:\..*)?|\.npmrc|[^/\\]+\.(?:pem|key|p12|pfx))$/i.test(entry));
  for (const entry of forbiddenIgnored) {
    failures.push(`ignored release or credential material must stay outside product checkout: ${entry}`);
  }
} catch (error) {
  failures.push(`unable to inspect root release/credential material: ${error instanceof Error ? error.message : String(error)}`);
}

if (!(await exists('docs/decisions/README.md'))) failures.push('docs/decisions/README.md is missing');
for (const file of adrFiles) {
  const relative = join('docs/decisions', file);
  if (!(await exists(relative))) {
    failures.push(`decision record is missing: ${relative}`);
    continue;
  }
  const content = await text(relative);
  for (const field of adrFields) {
    if (!content.includes(field)) failures.push(`${relative} missing: ${field}`);
  }
}

for (const pin of pinnedWorkflowActions) {
  if (!(await exists(pin.file))) {
    failures.push(`workflow is missing: ${pin.file}`);
    continue;
  }
  const workflow = await text(pin.file);
  const escapedAction = pin.action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const references = [...workflow.matchAll(new RegExp(`uses:\\s*${escapedAction}@([^\\s#]+)`, 'g'))]
    .map((match) => match[1]);
  if (references.length === 0) {
    failures.push(`${pin.file} has no ${pin.action} action reference`);
    continue;
  }
  for (const reference of references) {
    if (!/^[0-9a-f]{40}$/i.test(reference ?? '') || reference.toLowerCase() !== pin.sha) {
      failures.push(`${pin.file} must pin ${pin.action} to commit ${pin.sha}`);
    }
  }
}

const packageJson = JSON.parse(await text('package.json'));
for (const script of ['typecheck', 'test', 'test:coverage', 'build', 'verify:execution-identity', 'agent-spec-lint', 'check:agent-spec', 'check:docs-index', 'docs:index', 'docs:index:generate', 'check:contract', 'check:architecture', 'check:typescript-erasable', 'check:typescript-gates', 'check:typescript-tests', 'check:biome', 'check:changelog', 'check:cargo-notices', 'generate:cargo-notices', 'check:runtime-notices', 'discover:producers', 'native:clippy', 'release:preflight', 'check:release-lineage', 'promotion:plan', 'promotion:join', 'sync:local', 'package:npm', 'package:vsix:candidate', 'verify:vsix-targets']) {
  if (typeof packageJson.scripts?.[script] !== 'string') failures.push(`package.json missing script: ${script}`);
}

for (const helper of ['scripts/check-agent-spec.mjs', 'scripts/check-docs-index.mjs', 'scripts/check-doc-metadata.mjs', 'scripts/document-metadata.mjs', 'scripts/docs-index.mjs', 'scripts/generate-doc-index.mjs', 'scripts/check-typescript-gates.mjs', 'scripts/react-compiler.mjs', 'scripts/react-compiler-smoke.mjs', 'scripts/npm-tarball-integrity.mjs', 'scripts/vsix-archive-integrity.mjs', 'scripts/verify-candidate-pair.mjs', 'scripts/verify-vsix-targets.mjs', 'scripts/release-targets.mjs', 'scripts/promotion-join.mjs', 'scripts/check-release-lineage.mjs', 'scripts/license-policy.mjs', 'scripts/check-changelog.mjs']) {
  if (!(await exists(helper))) failures.push(`release helper is missing: ${helper}`);
}

for (const config of ['config/agent-spec.json', 'config/docs-index.json', 'config/docs-metadata.json', 'config/webview-architecture.json']) {
  if (!(await exists(config))) failures.push('project governance manifest is missing: ' + config);
}
for (const config of ['tsconfig.json', 'tsconfig.erasable-syntax.json', 'tsconfig.declaration-gate.json', 'tsconfig.tests.json']) {
  if (!(await exists(config))) failures.push('TypeScript gate config is missing: ' + config);
}

try {
  const releaseTargets = await loadReleaseTargets();
  if (releaseTargets.sourceManifest.name !== packageJson.name) failures.push('release target source name differs from package.json');
  if (releaseTargets.sourceManifest.publisher !== packageJson.publisher) failures.push('release target source publisher differs from package.json');
  const openVsx = releaseTargets.extensions['open-vsx'];
  const marketplace = releaseTargets.extensions.marketplace;
  if (openVsx.name !== packageJson.name || openVsx.publisher !== packageJson.publisher) {
    failures.push('Open VSX target must preserve the source manifest update chain');
  }
  if (`${marketplace.publisher}.${marketplace.name}`.toLowerCase() === `${openVsx.publisher}.${openVsx.name}`.toLowerCase()) {
    failures.push('Marketplace and Open VSX extension targets must be distinct');
  }
  const contributionIds = [
    ...(packageJson.contributes?.commands ?? []).map((entry) => entry.command),
    ...(packageJson.contributes?.customEditors ?? []).map((entry) => entry.viewType),
    ...Object.keys(packageJson.contributes?.configuration?.properties ?? {}),
  ];
  for (const id of releaseTargets.sharedContributionIds) {
    if (!contributionIds.includes(id)) failures.push(`release target shared contribution is missing from package.json: ${id}`);
  }
  for (const id of contributionIds) {
    if (!releaseTargets.sharedContributionIds.includes(id)) failures.push(`package.json contribution is missing from the release target contract: ${id}`);
  }
  if (releaseTargets.coInstallSupported !== false) failures.push('target VSIX files cannot claim co-install support while contribution ids are shared');
} catch (error) {
  failures.push(`release target contract is invalid: ${error instanceof Error ? error.message : String(error)}`);
}

if (!Array.isArray(packageJson.files) || packageJson.files.length === 0) {
  failures.push('package.json must define an explicit npm files allowlist');
} else if (packageJson.files.some((entry) => /^(src|test|scripts|\.github|native\/jsonl-core\/src)(\/|$)/.test(entry))) {
  failures.push('package.json files allowlist includes development-only content');
}

const notices = await text('THIRD-PARTY-NOTICES.txt');
for (const [name, version] of Object.entries(packageJson.dependencies ?? {})) {
  if (!notices.includes(`${name} ${version}`)) {
    failures.push(`THIRD-PARTY-NOTICES.txt is missing direct runtime dependency: ${name}@${version}`);
  }
}
if (notices.trim().length === 0) failures.push('THIRD-PARTY-NOTICES.txt is empty or malformed');

const nativeDeclaration = await text('native/jsonl-core/index.d.ts');
for (const signature of [
  'export declare function abiVersion(): number;',
  'export declare function capabilities(): number;',
  'export declare function scanLf(input: Uint8Array, start: number, limit: number): Uint32Array;',
  'export declare function mcpManagerCapability(): number;',
  'export declare class McpManager',
]) {
  if (!nativeDeclaration.includes(signature)) failures.push(`native/jsonl-core/index.d.ts is missing: ${signature}`);
}

if (failures.length > 0) {
  console.error(JSON.stringify({ ok: false, failures }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ ok: true, checked: { adrFiles: adrFiles.length, requiredContractMarkers: requiredContractText.length } }));
}
