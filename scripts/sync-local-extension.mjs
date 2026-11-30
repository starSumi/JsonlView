import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { artifactDirectory } from './artifact-directory.mjs';
import { resolvePnpmInvocation } from './package-manager-invocation.mjs';
import { assertOutsideTree, assertPathsDoNotOverlap, isWithin, pathsOverlap } from './path-boundary.mjs';
import { inspectVsixArchive } from './vsix-archive-integrity.mjs';
import { DISTRIBUTION_FILES } from './bundle-integrity.mjs';
import { getReleaseTargets, resolveExtensionTarget } from './release-targets.mjs';

const execFile = promisify(execFileCallback);
const root = resolve(import.meta.dirname, '..');
const SEMVER = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)){2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PUBLISHER = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

if (isMainModule()) await main();

/**
 * Build and, only with --install, install a reviewed local VSIX candidate.
 * This command intentionally has no npm, GitHub, Open VSX, or Marketplace
 * write path. Public promotion is a separate, protected operation.
 */
async function main() {
  const options = parseArgs(process.argv.slice(2));
  const releaseTarget = options.target === undefined ? undefined : await resolveExtensionTarget(options.target);
  if (releaseTarget !== undefined && options.publisher !== undefined && options.publisher !== releaseTarget.publisher) {
    throw new Error(`publisher override differs from release target ${releaseTarget.key}`);
  }
  const publisher = releaseTarget?.publisher ?? options.publisher;
  if (publisher === undefined || !PUBLISHER.test(publisher)) throw new Error('--publisher or --target is required');
  if (options.version === undefined || !SEMVER.test(options.version)) {
    throw new Error('--version is required and must be a semver version');
  }

  const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
  const output = resolve(options.out ?? artifactDirectory('local-extension', `${publisher}-${options.version}-${stamp}.vsix`));
  const manifestPath = resolve(options.manifest ?? `${output}.sync.json`);
  await assertOutsideTree(root, output, 'local VSIX output');
  await assertOutsideTree(root, manifestPath, 'local sync manifest');
  assertPathsDoNotOverlap(output, manifestPath, 'local VSIX output and sync manifest cannot overlap');
  if (options.vsix !== undefined) {
    assertPathsDoNotOverlap(resolve(options.vsix), manifestPath, 'input VSIX and local sync manifest cannot overlap');
  }
  await assertOutputReady(output, options.replace);
  await assertOutputReady(manifestPath, options.replace);

  const sourcePackage = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  let extensionName = releaseTarget?.name ?? sourcePackage.name;
  if (typeof extensionName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(extensionName)) {
    throw new Error(`package.json has an invalid extension name: ${String(extensionName)}`);
  }
  let extensionId = `${publisher}.${extensionName}`;
  const phases = [];
  let artifact = output;
  let candidateBundleDigests;

  if (options.vsix !== undefined) {
    artifact = resolve(options.vsix);
    await assertOutsideTree(root, artifact, 'input VSIX');
    await assertRegularFile(artifact, 'input VSIX');
    const archive = await inspectVsixArchive(artifact);
    const identity = archive.identity.package;
    extensionName = identity.name;
    extensionId = `${identity.publisher}.${identity.name}`;
    if (identity.publisher !== publisher || identity.version !== options.version) {
      throw new Error(`input VSIX identity differs from requested ${publisher}.*@${options.version}`);
    }
    if (releaseTarget !== undefined && (identity.name !== releaseTarget.name || identity.displayName !== releaseTarget.displayName)) {
      throw new Error(`input VSIX identity differs from release target ${releaseTarget.key}`);
    }
    candidateBundleDigests = Object.fromEntries(archive.bundle.files.map((file) => [`dist/${file.path}`, file.sha256]));
    phases.push({ name: 'candidate', status: 'provided' });
  } else {
    phases.push({ name: 'candidate', status: 'building' });
    await run('pnpm', ['package:vsix'], {
      env: {
        JSONLVIEW_VSIX_OUTPUT: output,
        JSONLVIEW_VSIX_MANIFEST: manifestPath,
        JSONLVIEW_VSIX_PUBLISHER: publisher,
        JSONLVIEW_VSIX_VERSION: options.version,
        ...(releaseTarget === undefined ? {} : { JSONLVIEW_VSIX_TARGET: releaseTarget.key }),
      },
    });
    phases[phases.length - 1].status = 'built';
    const archive = await inspectVsixArchive(artifact);
    candidateBundleDigests = bundleDigestsFromArchive(archive);
  }

  const artifactDigest = await digestFile(artifact);
  const bundleDigests = candidateBundleDigests ?? await digestBundles();
  const report = {
    schemaVersion: 1,
    operation: 'local-extension-sync',
    createdAt: new Date().toISOString(),
    source: await gitState(),
    candidate: {
      path: '<external>/' + artifact.split(/[\\/]/).pop(),
      bytes: artifactDigest.bytes,
      sha256: artifactDigest.sha256,
      extensionId,
      name: extensionName,
      publisher,
      version: options.version,
      bundleSha256: bundleDigests,
    },
    vscode: {
      requested: options.install,
      code: options.code ?? 'auto',
      status: options.install ? 'pending' : 'not-requested',
      reloadRequired: false,
    },
    phases,
    publication: 'local-install only; npm/GitHub/Open VSX/Marketplace require separate release authorization',
  };

  if (options.install) {
    const scope = await resolveInstallScope(options);
    const runtime = await resolveCodeRuntime(options.code, scope);
    report.vscode.code = runtime.codeCmd;
    const codeVersion = await readCodeVersion(runtime);
    const before = await scanInstalledExtensions(runtime);
    const conflicts = findInstalledTargetConflicts(before, extensionId, extensionName);
    if (conflicts.length > 0) {
      report.vscode.status = 'blocked-conflict';
      report.vscode.conflicts = scope === undefined ? conflicts : conflicts.map(({ name, version }) => ({ name, version }));
      await writeAtomic(manifestPath, report);
      throw new Error(`another publisher owns the same extension name; remove it explicitly before installing ${extensionId}: ${conflicts.map((entry) => entry.name).join(', ')}`);
    }
    phases.push({ name: 'install', status: 'installing' });
    if (scope !== undefined) {
      report.vscode.status = 'unverified';
      report.vscode.scope = scope.identity;
      await writeAtomic(manifestPath, report);
    }
    await runCode(runtime, ['--install-extension', artifact, '--force']);
    const located = await locateInstalledExtension(runtime, extensionId, options.version);
    const installedManifest = join(located, 'package.json');
    if (scope !== undefined) {
      await assertOutsideTree(root, join(located, 'dist'), 'isolated installed bundle');
      await assertRegularFile(installedManifest, 'isolated installed manifest');
    }
    const installedPackage = JSON.parse(await readFile(installedManifest, 'utf8'));
    if (installedPackage.name !== extensionName || installedPackage.publisher !== publisher || installedPackage.version !== options.version) {
      throw new Error(`installed extension identity mismatch at ${located}`);
    }
    const installedBundles = await digestBundlesAt(located);
    for (const [name, expected] of Object.entries(bundleDigests)) {
      if (expected !== undefined && installedBundles[name] !== expected) {
        throw new Error(`installed bundle digest mismatch for ${name}`);
      }
    }
    const after = await scanInstalledExtensions(runtime);
    const verifiedEntries = after.filter((entry) => entry.registered !== false
      && entry.name.toLowerCase() === extensionId.toLowerCase()
      && entry.version === options.version);
    if (verifiedEntries.length === 0 || (scope !== undefined && (verifiedEntries.length !== 1 || verifiedEntries[0].path !== located))) {
      throw new Error(`VS Code did not report ${extensionId}@${options.version} after installation`);
    }
    report.vscode = {
      requested: true,
      code: runtime.codeCmd,
      codeVersion,
      status: 'installed',
      extensionPath: '<vscode-extension-root>/' + located.split(/[\\/]/).pop(),
      extensionId,
      version: options.version,
      bundleSha256: installedBundles,
      conflicts,
      reloadRequired: true,
      activeWindowReloaded: false,
      ...(scope === undefined ? {} : { scope: scope.identity }),
    };
    phases[phases.length - 1].status = 'verified';
  }

  await writeAtomic(manifestPath, report);
  console.log(JSON.stringify({ ok: true, output: artifact, manifest: manifestPath, status: report.vscode.status, reloadRequired: report.vscode.reloadRequired }, null, 2));
}

export function parseArgs(args) {
  const input = [...args];
  if (input[0] === '--') input.shift();
  const parsed = {
    publisher: process.env.JSONLVIEW_VSCODE_PUBLISHER?.trim(),
    version: process.env.JSONLVIEW_VSCODE_VERSION?.trim(),
    target: process.env.JSONLVIEW_VSIX_TARGET?.trim(),
    code: process.env.JSONLVIEW_VSCODE_CODE_CMD?.trim(),
    vsix: undefined,
    out: undefined,
    manifest: undefined,
    install: false,
    replace: false,
  };
  const scopeFlags = new Set();
  for (let index = 0; index < input.length; index += 1) {
    const key = input[index];
    if (key === '--install') {
      parsed.install = true;
      continue;
    }
    if (key === '--replace') {
      parsed.replace = true;
      continue;
    }
    const value = input[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${key} requires a value`);
    if (key === '--publisher') parsed.publisher = value;
    else if (key === '--version') parsed.version = value;
    else if (key === '--target') parsed.target = value;
    else if (key === '--code') parsed.code = value;
    else if (key === '--vsix') parsed.vsix = value;
    else if (key === '--out') parsed.out = value;
    else if (key === '--manifest') parsed.manifest = value;
    else if (key === '--user-data-dir' || key === '--extensions-dir') {
      if (scopeFlags.has(key)) throw new Error(`duplicate ${key}`);
      scopeFlags.add(key);
      if (key === '--user-data-dir') parsed.userDataDir = value;
      else parsed.extensionsDir = value;
    }
    else throw new Error(`unknown argument: ${key}`);
    index += 1;
  }
  if (scopeFlags.size > 0) {
    if (!parsed.install) throw new Error('isolated VS Code scope requires --install');
    if (parsed.userDataDir === undefined || parsed.extensionsDir === undefined) {
      throw new Error('isolated VS Code scope requires both --user-data-dir and --extensions-dir');
    }
    if (!input.includes('--code') || !parsed.code || !isAbsolute(parsed.code)) throw new Error('isolated VS Code scope requires explicit --code with an absolute path');
  }
  if (parsed.target !== undefined && !['open-vsx', 'marketplace'].includes(parsed.target)) {
    throw new Error(`invalid extension release target: ${parsed.target}`);
  }
  return parsed;
}

export function findInstalledTargetConflicts(installed, extensionId, extensionName) {
  const alternateIds = new Set(Object.values(getReleaseTargets().extensions)
    .map((target) => `${target.publisher}.${target.name}`.toLowerCase())
    .filter((id) => id !== extensionId.toLowerCase()));
  return installed.filter((entry) => entry.registered !== false
    && entry.name.toLowerCase() !== extensionId.toLowerCase()
    && (alternateIds.has(entry.name.toLowerCase())
      || entry.name.toLowerCase().endsWith(`.${extensionName.toLowerCase()}`)));
}

export function bundleDigestsFromArchive(archive) {
  return Object.fromEntries(archive.bundle.files.map((file) => [`dist/${file.path}`, file.sha256]));
}

async function resolveInstallScope(options) {
  if (options.userDataDir === undefined) return undefined;
  if (!isAbsolute(options.userDataDir) || !isAbsolute(options.extensionsDir)) throw new Error('isolated VS Code roots must be absolute');
  const userDataDir = await assertOutsideTree(root, options.userDataDir, 'isolated VS Code user data');
  const extensionsDir = await assertOutsideTree(root, options.extensionsDir, 'isolated VS Code extensions');
  if (pathsOverlap(userDataDir, extensionsDir)) throw new Error('isolated VS Code roots must not overlap');
  for (const directory of [userDataDir, extensionsDir]) {
    if (!(await lstat(directory)).isDirectory()) throw new Error('isolated VS Code roots must be existing directories');
  }
  if (process.env.VSCODE_PORTABLE) throw new Error('VSCODE_PORTABLE overrides the requested isolated VS Code roots');
  const args = ['--user-data-dir', userDataDir, '--extensions-dir', extensionsDir];
  return { args, userDataDir, extensionsDir, identity: { kind: 'isolated', argumentsSha256: createHash('sha256').update(JSON.stringify(args)).digest('hex') } };
}

async function resolveCodeRuntime(explicit, scope) {
  const candidates = (scope === undefined ? [
    explicit,
    process.env.JSONLVIEW_VSCODE_CODE_CMD,
    'D:\\Program Files\\vscode\\Microsoft VS Code\\bin\\code.cmd',
    process.env.LOCALAPPDATA === undefined ? undefined : join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
    process.env.ProgramFiles === undefined ? undefined : join(process.env.ProgramFiles, 'Microsoft VS Code', 'bin', 'code.cmd'),
  ] : [explicit]).filter((value) => typeof value === 'string' && value.trim().length > 0);
  let codeCmd;
  for (const candidate of candidates) {
    try {
      const details = await lstat(resolve(candidate));
      if (details.isFile() && !details.isSymbolicLink()) {
        codeCmd = resolve(candidate);
        break;
      }
    } catch {
      // Try the next registered installation.
    }
  }
  if (codeCmd === undefined) throw new Error('portable VS Code code.cmd was not found; pass --code <path>');
  const binDirectory = dirname(codeCmd);
  const appRoot = resolve(binDirectory, '..');
  if (scope !== undefined) {
    await assertOutsideTree(root, codeCmd, 'isolated VS Code executable shim');
    const portable = await lstat(join(appRoot, 'data')).catch((error) => {
      if (error?.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (portable !== undefined) throw new Error('VS Code portable data overrides the requested isolated roots');
  }
  const electron = resolve(appRoot, 'Code.exe');
  await assertRegularFile(electron, 'VS Code executable');
  const script = await readFile(codeCmd, 'utf8');
  const matches = [...new Set([...script.matchAll(/%~dp0\.\.\\(?:([\w.-]+)\\)?resources\\app\\out\\cli\.js/gi)]
    .map((match) => resolve(appRoot, match[1] ?? '.', 'resources', 'app', 'out', 'cli.js')))];
  let cli;
  if (scope !== undefined && matches.length !== 1) throw new Error('isolated VS Code shim must identify exactly one CLI script');
  if (matches.length === 1) cli = matches[0];
  if (scope !== undefined && !(await isRegularFile(cli))) throw new Error('isolated VS Code shim CLI script is unavailable');
  if (cli === undefined || !(await isRegularFile(cli))) {
    // Portable installations may use a versioned folder not referenced by the
    // shim. Keep the search shallow and deterministic.
    for (const entry of await readdir(appRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = resolve(appRoot, entry.name, 'resources', 'app', 'out', 'cli.js');
      if (await isRegularFile(candidate)) {
        cli = candidate;
        break;
      }
    }
  }
  if (cli === undefined) throw new Error(`VS Code CLI script was not found beside ${codeCmd}`);
  if (scope !== undefined) await assertOutsideTree(root, cli, 'isolated VS Code CLI script');
  return { codeCmd, electron, cli, appRoot, scope };
}

async function runCode(runtime, args) {
  if (runtime.scope !== undefined) await assertIsolatedCliRegistry(runtime.scope);
  const result = await execFile(runtime.electron, [runtime.cli, ...(runtime.scope?.args ?? []), ...args], {
    cwd: root,
    windowsHide: true,
    env: isolatedCodeEnvironment(process.env, runtime.scope !== undefined),
    maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout ?? '';
}

function isolatedCodeEnvironment(environment, isolated) {
  const env = { ...environment, ELECTRON_RUN_AS_NODE: '1' };
  if (isolated) {
    for (const key of Object.keys(env)) {
      if (/^VSCODE_(?:IPC_HOOK_CLI|EXTENSIONS|PORTABLE|APPDATA|DEV)$/i.test(key)) delete env[key];
    }
  }
  return env;
}

async function locateInstalledExtension(runtime, extensionId, version) {
  const matches = (await scanInstalledExtensions(runtime))
    .filter((entry) => entry.name.toLowerCase() === extensionId.toLowerCase() && entry.version === version);
  if (matches.length === 0) throw new Error(`VS Code could not locate installed extension ${extensionId}`);
  const registered = matches.filter((entry) => entry.registered !== false);
  if (registered.length > 1) throw new Error(`multiple registered copies of ${extensionId}@${version} were found; remove stale copies before continuing`);
  if (runtime.scope !== undefined && (registered.length !== 1 || registered[0].path === undefined)) throw new Error(`isolated VS Code did not register a contained copy of ${extensionId}@${version}`);
  return (registered[0] ?? matches[0]).path;
}

async function scanInstalledExtensions(runtime) {
  if (runtime.scope !== undefined) return scanIsolatedExtensions(runtime);
  const roots = extensionRoots(runtime);
  const entries = [];
  const seen = new Set();
  for (const rootPath of roots) {
    const registeredPaths = await readRegisteredPaths(rootPath);
    let directories;
    try {
      directories = await readdir(rootPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const directory of directories) {
      if (!directory.isDirectory()) continue;
      const path = resolve(rootPath, directory.name);
      if (seen.has(path.toLowerCase())) continue;
      seen.add(path.toLowerCase());
      try {
        const manifest = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
        if (typeof manifest.name !== 'string' || typeof manifest.publisher !== 'string' || typeof manifest.version !== 'string') continue;
        entries.push({
          name: `${manifest.publisher}.${manifest.name}`,
          version: manifest.version,
          path,
          registered: registeredPaths === undefined ? undefined : registeredPaths.has(path.toLowerCase()),
        });
      } catch {
        // An incomplete/stale directory is ignored unless it has a valid manifest.
      }
    }
  }
  return entries;
}

async function scanIsolatedExtensions(runtime) {
  const inventory = await runCode(runtime, ['--list-extensions', '--show-versions']);
  return readIsolatedExtensionInventory(runtime.scope.extensionsDir, inventory);
}

export async function readIsolatedExtensionInventory(scopeRoot, inventory) {
  const listed = inventory.split(/\r?\n/).map((line) => /^([\w-]+\.[\w-]+)@([^\s]+)$/.exec(line.trim())).filter(Boolean);
  const registered = await readIsolatedRegisteredPaths(scopeRoot);
  const installed = new Map();
  for (const path of registered ?? []) {
    const manifestPath = join(path, 'package.json');
    if (!(await isRegularFile(manifestPath))) continue;
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const key = `${manifest.publisher}.${manifest.name}@${manifest.version}`.toLowerCase();
    const matches = installed.get(key) ?? [];
    matches.push(path);
    installed.set(key, matches);
  }
  return listed.flatMap(([, name, version]) => {
    const matches = installed.get(`${name}@${version}`.toLowerCase()) ?? [];
    return matches.length === 0 ? [{ name, version, registered: true }] : matches.map((path) => ({ name, version, path, registered: true }));
  });
}

export async function assertIsolatedCliRegistry(scope) {
  const legacy = await assertOutsideTree(root, join(scope.userDataDir, 'User', 'extensions.json'), 'isolated VS Code legacy registry');
  if (await readIsolatedRegisteredPaths(scope.extensionsDir) !== undefined) return;
  const existing = await lstat(legacy).catch((error) => {
    if (error?.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing !== undefined) throw new Error('isolated VS Code legacy extension registry migration is not supported');
}

async function readIsolatedRegisteredPaths(scopeRoot) {
  const rootPath = await assertOutsideTree(root, scopeRoot, 'isolated VS Code extensions');
  const registry = await assertOutsideTree(root, join(rootPath, 'extensions.json'), 'isolated VS Code registry');
  const details = await lstat(registry).catch((error) => {
    if (error?.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (details === undefined) return undefined;
  if (!details.isFile() || details.isSymbolicLink()) throw new Error('isolated VS Code registry must be a regular file');
  const entries = JSON.parse(await readFile(registry, 'utf8'));
  if (!Array.isArray(entries)) throw new Error('invalid isolated VS Code registry');
  const paths = new Set();
  for (const entry of entries) {
    const relativeLocation = entry?.relativeLocation;
    const absoluteLocation = entry?.location?.fsPath ?? entry?.location?.path;
    const location = typeof relativeLocation === 'string' && relativeLocation.length > 0 && !isAbsolute(relativeLocation)
      ? resolve(rootPath, relativeLocation)
      : typeof absoluteLocation === 'string' && isAbsolute(absoluteLocation) ? resolve(absoluteLocation) : undefined;
    if (location === undefined || !isWithin(rootPath, location) || dirname(location) !== rootPath) {
      throw new Error('isolated VS Code registry contains an invalid or outside extension location');
    }
    paths.add(await assertOutsideTree(root, location, 'isolated installed extension'));
  }
  return paths;
}

async function readRegisteredPaths(rootPath) {
  try {
    const value = JSON.parse(await readFile(join(rootPath, 'extensions.json'), 'utf8'));
    if (!Array.isArray(value)) return undefined;
    const paths = new Set();
    for (const entry of value) {
      const location = entry?.location;
      const candidate = typeof location?.fsPath === 'string'
        ? location.fsPath
        : typeof location?.path === 'string' && location.path.length > 0
          ? location.path
          : typeof entry?.relativeLocation === 'string'
            ? join(rootPath, entry.relativeLocation)
            : undefined;
      if (candidate) paths.add(resolve(candidate).toLowerCase());
    }
    return paths;
  } catch {
    return undefined;
  }
}

function extensionRoots(runtime) {
  const roots = [
    process.env.VSCODE_EXTENSIONS,
    resolve(runtime.appRoot, '..', '.vscode', 'extensions'),
    resolve(runtime.appRoot, 'extensions'),
    process.env.USERPROFILE === undefined ? undefined : resolve(process.env.USERPROFILE, '.vscode', 'extensions'),
  ].filter((value) => typeof value === 'string' && value.length > 0);
  return [...new Set(roots.map((value) => resolve(value)))];
}

async function readCodeVersion(runtime) {
  try {
    const manifest = JSON.parse(await readFile(resolve(dirname(runtime.cli), '..', 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function digestBundles() {
  const result = {};
  for (const name of DISTRIBUTION_FILES.map((file) => `dist/${file}`)) {
    const path = resolve(root, name);
    if (await isRegularFile(path)) result[name] = (await digestFile(path)).sha256;
  }
  return result;
}

async function digestBundlesAt(directory) {
  const result = {};
  for (const name of DISTRIBUTION_FILES.map((file) => `dist/${file}`)) {
    const path = join(directory, name);
    if (await isRegularFile(path)) result[name] = (await digestFile(path)).sha256;
  }
  return result;
}

async function digestFile(path) {
  const details = await lstat(path);
  if (!details.isFile() || details.isSymbolicLink()) throw new Error(`expected a regular file: ${path}`);
  const bytes = await readFile(path);
  return { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function gitState() {
  const [sha, status, diff] = await Promise.all([
    runGit(['rev-parse', 'HEAD']),
    runGit(['status', '--porcelain=v1', '--untracked-files=all']),
    runGit(['diff', '--no-ext-diff', '--binary', 'HEAD']),
  ]);
  return sourceStateFromGitOutputs(sha, status, diff);
}

export function sourceStateFromGitOutputs(sha, status, diff) {
  const shaText = Buffer.isBuffer(sha) ? sha.toString('utf8') : String(sha);
  const statusBuffer = Buffer.isBuffer(status) ? status : Buffer.from(String(status));
  const diffBuffer = Buffer.isBuffer(diff) ? diff : Buffer.from(String(diff));
  return {
    sha: shaText.trim(),
    clean: statusBuffer.toString('utf8').trim().length === 0,
    statusSha256: createHash('sha256').update(statusBuffer).digest('hex'),
    diffSha256: createHash('sha256').update(diffBuffer).digest('hex'),
  };
}

async function runGit(args) {
  const result = await execFile('git', args, { cwd: root, windowsHide: true, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? '');
}

async function writeAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function assertOutputReady(path, replace) {
  try {
    const details = await lstat(path);
    if (details.isSymbolicLink() || !details.isFile()) throw new Error(`output must be a regular file: ${path}`);
    if (!replace) throw new Error(`output already exists; pass --replace for an intentional overwrite: ${path}`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

async function assertRegularFile(path, label) {
  if (!(await isRegularFile(path))) throw new Error(`${label} is missing or not a regular file: ${path}`);
}

async function isRegularFile(path) {
  try {
    const details = await lstat(path);
    return details.isFile() && !details.isSymbolicLink();
  } catch {
    return false;
  }
}

async function run(command, args, options = {}) {
  const invocation = command === 'pnpm' ? resolvePnpmInvocation() : { command, prefix: [] };
  const result = await execFile(invocation.command, [...invocation.prefix, ...args], {
    cwd: root,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    ...(options.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
}

function isMainModule() {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href;
}
