import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { locateNativeBinary } from './verify-native-provenance.mjs';
import { copyFrozenBundle, compareBundleInventories, inventoryFrozenBundle } from './bundle-integrity.mjs';
import { assertExecutionIdentityMatchesSource, verifyBuiltExecutionIdentityForSource } from './execution-identity.mjs';
import { compareVsixArchiveIdentity, inspectVsixArchive } from './vsix-archive-integrity.mjs';
import { assertOutsideTree, assertPathsDoNotOverlap, isWithin } from './path-boundary.mjs';
import { resolveExtensionTarget } from './release-targets.mjs';
import { extractReferencedAssets } from './check-public-surface.mjs';
import { findVsixPolicyViolations, projectArtifactReadme, VSIX_PUBLIC_ASSETS, VSIX_PUBLIC_FILES } from './vsix-package-policy.mjs';

const execFile = promisify(execFileCallback);
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

if (isMainModule()) await main();

async function main() {
const options = parseArguments(process.argv.slice(2));
const sourceState = await readGitState();
const sourceDateEpoch = parseOptionalSourceDateEpoch(process.env.SOURCE_DATE_EPOCH);
const nativeBinary = await locateNativeBinary(options.native);
const nativeDirectory = dirname(nativeBinary);
const declaration = resolve(nativeDirectory, 'index.d.ts');
const frozenDist = resolve(options.dist);
await assertRegularFile(nativeBinary, 'native candidate');
await assertRegularFile(declaration, 'native candidate declaration');
await assertOutsideCheckout(frozenDist, 'frozen dist');
const executionIdentity = await verifyBuiltExecutionIdentityForSource({ rootDirectory: root, distDirectory: frozenDist });
const frozenBundle = await inventoryFrozenBundle(frozenDist);

const output = resolve(options.out);
await assertOutsideCheckout(output, 'VSIX output');
if (options.manifest !== undefined) {
  assertPathsDoNotOverlap(
    output,
    resolve(options.manifest),
    `VSIX manifest must not overlap the VSIX output: ${options.manifest}`,
  );
}
await assertOutputReady(output, options.replace);
await mkdir(dirname(output), { recursive: true });

let staging;
let removeStaging = false;
try {
  if (options.staging === undefined) {
    staging = await mkdtemp(resolve(process.env.TEMP ?? process.env.TMP ?? '.', 'jsonlview-vsix-'));
    removeStaging = true;
  } else {
    staging = resolve(options.staging);
    await assertOutsideCheckout(staging, 'VSIX staging');
    await mkdir(staging, { recursive: true });
    await assertDirectoryEmpty(staging);
  }

  const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const readme = await readFile(resolve(root, 'README.md'), 'utf8');
  const releaseTarget = options.target === undefined ? undefined : await resolveExtensionTarget(options.target);
  const projectedReadme = projectArtifactReadme(readme, {
    repositoryUrl: packageJson.repository?.url,
    commitSha: sourceState.sha,
    allowedPaths: [...VSIX_PUBLIC_FILES, ...VSIX_PUBLIC_ASSETS],
    registryVsix: releaseTarget !== undefined,
  });
  for (const file of VSIX_PUBLIC_FILES) {
    if (file === 'README.md') continue;
    await cp(resolve(root, file), resolve(staging, file));
  }
  await writeFile(resolve(staging, 'README.md'), projectedReadme, 'utf8');
  if (releaseTarget !== undefined) {
    if (options.publisher !== undefined && options.publisher !== releaseTarget.publisher) {
      throw new Error(`publisher override differs from release target ${releaseTarget.key}`);
    }
    packageJson.name = releaseTarget.name;
    packageJson.displayName = releaseTarget.displayName;
    packageJson.publisher = releaseTarget.publisher;
  } else if (options.publisher !== undefined) {
    packageJson.publisher = options.publisher;
  }
  if (options.version !== undefined) packageJson.version = options.version;
  if (typeof packageJson.icon !== 'string' || !VSIX_PUBLIC_FILES.includes(packageJson.icon.trim())) {
    throw new Error(`VSIX icon must be one of the explicit public files: ${packageJson.icon ?? '<missing>'}`);
  }
  // npm keeps its own allowlist in the source manifest. VSIX staging is
  // assembled independently from the explicit policy above.
  delete packageJson.files;
  await writeFile(resolve(staging, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');
  await mkdir(resolve(staging, 'dist'), { recursive: true });
  const stagedBundle = await copyFrozenBundle(frozenDist, resolve(staging, 'dist'));
  await mkdir(resolve(staging, 'native/jsonl-core'), { recursive: true });
  await cp(resolve(root, 'native/jsonl-core/package.json'), resolve(staging, 'native/jsonl-core/package.json'));
  await cp(declaration, resolve(staging, 'native/jsonl-core/index.d.ts'));
  const stagedNativeBinary = resolve(staging, 'native/jsonl-core', 'jsonl_core.win32-x64-msvc.node');
  await cp(nativeBinary, stagedNativeBinary);
  const stagedNativeSha256 = hash(stagedNativeBinary);
  await stagePublicShowcaseAssets(root, staging, readme);
  await cp(resolve(root, 'third_party/licenses'), resolve(staging, 'third_party/licenses'), { recursive: true });

  const stagingFiles = await inventoryStagingFiles(staging);
  const stagingViolations = findVsixPolicyViolations(stagingFiles);
  if (stagingViolations.length > 0) {
    throw new Error(`VSIX staging contains files outside the explicit allowlist: ${stagingViolations.join(', ')}`);
  }

  // Invoke the package's Node entrypoint directly. Calling the Windows .cmd
  // shim through child_process.execFile produces EINVAL on some Node builds
  // and makes shell quoting part of the release boundary.
  const vsce = resolve(root, 'node_modules/@vscode/vsce/vsce');
  await execFile(process.execPath, [vsce,
    'package',
    '--no-dependencies',
    '--allow-missing-repository',
    '--no-rewrite-relative-links',
    '--out',
    output,
  ], {
    cwd: staging,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    // vsce uses the standard SOURCE_DATE_EPOCH contract to fix ZIP mtimes and
    // entry order. Preserve the caller environment; the default is deliberate
    // absence so packaging does not invent a release timestamp.
    env: buildVsceEnvironment(process.env),
  });

  const archive = await inspectVsixArchive(output, {
    expectedReadmeSha256: createHash('sha256').update(projectedReadme, 'utf8').digest('hex'),
  });
  const embeddedNative = archive.native;
  const embeddedBundle = archive.bundle;
  const archiveIdentityIssues = compareVsixArchiveIdentity(archive.identity, packageJson, 'staged package');
  if (archiveIdentityIssues.length > 0) {
    throw new Error(`finished VSIX identity differs from staging: ${archiveIdentityIssues.join(', ')}`);
  }
  if (embeddedNative.sha256 !== stagedNativeSha256) {
    throw new Error('finished VSIX native addon differs from the frozen staging copy');
  }
  const bundleIssues = compareBundleInventories(frozenBundle, stagedBundle, embeddedBundle);
  if (bundleIssues.length > 0) throw new Error(`finished VSIX bundle differs from frozen staging: ${bundleIssues.join(', ')}`);
  const afterPackageState = await readGitState();
  assertGitStateStable(sourceState, afterPackageState);
  await assertExecutionIdentityMatchesSource(root, executionIdentity, { requireCleanProduction: true });
  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: {
      gitSha: sourceState.sha,
      gitState: sourceState.gitState,
      statusSha256: sourceState.statusSha256,
      diffSha256: sourceState.diffSha256,
      root: '<workspace>',
      executionIdentity,
    },
    reproducibility: {
      sourceDateEpoch: sourceDateEpoch ?? null,
      sourceDateEpochSource: sourceDateEpoch === undefined ? 'unset' : 'environment',
    },
    package: {
      name: packageJson.name ?? null,
      displayName: packageJson.displayName ?? null,
      publisher: packageJson.publisher ?? null,
      version: packageJson.version ?? null,
      private: typeof packageJson.private === 'boolean' ? packageJson.private : null,
      license: packageJson.license ?? null,
      repository: packageJson.repository ?? null,
    },
    archiveIdentity: archive.identity,
    releaseTarget: releaseTarget === undefined ? null : {
      key: releaseTarget.key,
      registry: releaseTarget.registry,
      extensionId: `${releaseTarget.publisher}.${releaseTarget.name}`,
      preservesUpdateChain: releaseTarget.preservesUpdateChain,
    },
    native: {
      candidateSha256: stagedNativeSha256,
      embeddedSha256: embeddedNative.sha256,
      embeddedBytes: embeddedNative.bytes,
      embeddedEntry: embeddedNative.entry,
      candidatePath: '<external>/jsonl_core.win32-x64-msvc.node',
    },
    bundle: embeddedBundle,
    artifact: {
      path: '<external>/' + output.split(/[\\/]/).pop(),
      bytes: archive.artifact.bytes,
      sha256: archive.artifact.sha256,
    },
    publication: 'staging-only; promotion requires the release gate and registry readback',
  };
  if (options.manifest !== undefined) {
    const manifestPath = resolve(options.manifest);
    await assertOutsideCheckout(manifestPath, 'VSIX manifest');
    await assertOutputReady(manifestPath, options.replace);
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify({ ok: true, output, manifest: options.manifest, ...manifest.artifact }, null, 2));
} finally {
  if (removeStaging && staging !== undefined) await rm(staging, { recursive: true, force: true });
}

}

export function parseArguments(args) {
  args = stripLeadingScriptSeparator(args);
  const parsed = {
    native: undefined,
    dist: undefined,
    out: undefined,
    manifest: undefined,
    staging: undefined,
    target: undefined,
    publisher: undefined,
    version: undefined,
    replace: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === '--replace') {
      parsed.replace = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${key} requires a value`);
    if (key === '--native') parsed.native = value;
    else if (key === '--dist') parsed.dist = value;
    else if (key === '--out') parsed.out = value;
    else if (key === '--manifest') parsed.manifest = value;
    else if (key === '--staging') parsed.staging = value;
    else if (key === '--target') parsed.target = value;
    else if (key === '--publisher') parsed.publisher = value;
    else if (key === '--version') parsed.version = value;
    else throw new Error(`unknown argument: ${key}`);
    index += 1;
  }
  if (parsed.native === undefined || parsed.dist === undefined || parsed.out === undefined) throw new Error('--native, --dist, and --out are required');
  if (parsed.target !== undefined && !['open-vsx', 'marketplace'].includes(parsed.target)) {
    throw new Error(`invalid extension release target: ${parsed.target}`);
  }
  if (parsed.publisher !== undefined && !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(parsed.publisher)) {
    throw new Error(`invalid VS Code publisher: ${parsed.publisher}`);
  }
  if (parsed.version !== undefined && !/^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)){2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(parsed.version)) {
    throw new Error(`invalid extension version: ${parsed.version}`);
  }
  return parsed;
}

/**
 * pnpm can forward its script separator as argv[0] on some invocation forms.
 * Consume exactly one leading separator; a second one remains invalid input
 * and is reported by the parser instead of being silently discarded.
 */
export function stripLeadingScriptSeparator(args) {
  return args[0] === '--' ? args.slice(1) : args;
}

/**
 * Build the child environment for vsce. The standard reproducible-builds
 * override is validated when supplied and deliberately remains absent by
 * default; this helper never invents a timestamp from the wall clock.
 */
export function buildVsceEnvironment(environment = process.env) {
  const childEnvironment = { ...environment };
  if (environment.SOURCE_DATE_EPOCH !== undefined) {
    childEnvironment.SOURCE_DATE_EPOCH = parseSourceDateEpoch(environment.SOURCE_DATE_EPOCH);
  } else {
    delete childEnvironment.SOURCE_DATE_EPOCH;
  }
  return childEnvironment;
}

export function parseOptionalSourceDateEpoch(value) {
  return value === undefined ? undefined : parseSourceDateEpoch(value);
}

export function parseSourceDateEpoch(value, label = 'SOURCE_DATE_EPOCH') {
  const normalized = String(value).trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(label + ' must be a non-negative Unix epoch in seconds');
  }
  const epoch = Number(normalized);
  if (!Number.isSafeInteger(epoch)) {
    throw new Error(label + ' is outside the safe integer range');
  }
  return String(epoch);
}

function isMainModule() {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href;
}

export async function stagePublicShowcaseAssets(sourceDirectory, stagingDirectory, readme) {
  // The root README can reference any subset of the required showcase assets.
  for (const asset of extractReferencedAssets(readme)) {
    if (!VSIX_PUBLIC_ASSETS.includes(asset)) {
      throw new Error(`VSIX README asset is outside the explicit public allowlist: ${asset}`);
    }
  }
  for (const asset of VSIX_PUBLIC_ASSETS) {
    const sourceAsset = resolve(sourceDirectory, asset);
    if (!isWithin(sourceDirectory, sourceAsset) || sourceAsset === sourceDirectory) {
      throw new Error(`VSIX showcase asset must stay inside the product checkout: ${asset}`);
    }
    await assertRegularFile(sourceAsset, 'VSIX showcase asset');
    const stagedAsset = resolve(stagingDirectory, asset);
    await mkdir(dirname(stagedAsset), { recursive: true });
    await cp(sourceAsset, stagedAsset);
  }
}

async function assertRegularFile(path, label) {
  const details = await lstat(path);
  if (!details.isFile() || details.isSymbolicLink()) throw new Error(`${label} must be a regular file: ${path}`);
}

async function assertOutsideCheckout(path, label) {
  await assertOutsideTree(root, path, label);
}

async function assertOutputReady(path, replace) {
  try {
    const details = await lstat(path);
    if (details.isSymbolicLink() || !details.isFile()) throw new Error(`VSIX output must be a regular file: ${path}`);
    if (!replace) throw new Error(`VSIX output already exists; pass --replace only for an intentional overwrite: ${path}`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

async function assertDirectoryEmpty(path) {
  const entries = await readdir(path);
  if (entries.length > 0) throw new Error(`VSIX staging directory must be empty: ${path}`);
}

async function inventoryStagingFiles(directory, prefix = '') {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = `${prefix}${entry.name}`.replaceAll('\\', '/');
    if (entry.isDirectory()) {
      files.push(...await inventoryStagingFiles(resolve(directory, entry.name), `${relativePath}/`));
    } else if (entry.isFile()) {
      files.push(relativePath);
    } else {
      throw new Error(`VSIX staging contains a non-regular entry: ${relativePath}`);
    }
  }
  return files;
}

function hash(path) {
  // This helper is only called for a bounded native candidate.
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

async function readGitState() {
  try {
    const [shaResult, statusResult, diffResult] = await Promise.all([
      execFile('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true }),
      execFile('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd: root,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      }),
      execFile('git', ['diff', '--no-ext-diff', '--binary', 'HEAD'], {
        cwd: root,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer: 256 * 1024 * 1024,
      }),
    ]);
    const status = typeof statusResult.stdout === 'string'
      ? Buffer.from(statusResult.stdout, 'utf8')
      : Buffer.from(statusResult.stdout);
    const diff = Buffer.isBuffer(diffResult.stdout) ? diffResult.stdout : Buffer.from(diffResult.stdout);
    return {
      sha: shaResult.stdout.trim(),
      gitState: status.toString('utf8').trim().length === 0 ? 'clean' : 'dirty',
      statusSha256: createHash('sha256').update(status).digest('hex'),
      diffSha256: createHash('sha256').update(diff).digest('hex'),
    };
  } catch {
    return {
      sha: 'unavailable',
      gitState: 'unknown',
      statusSha256: 'unavailable',
      diffSha256: 'unavailable',
    };
  }
}

function assertGitStateStable(before, after) {
  for (const field of ['sha', 'gitState', 'statusSha256', 'diffSha256']) {
    if (before[field] !== after[field]) {
      throw new Error(`source changed while packaging (git ${field} drifted); rebuild the candidate from a frozen checkout.`);
    }
  }
}
