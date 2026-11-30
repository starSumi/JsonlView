import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';

export function resolveNpmInvocation() {
  const runtimeDirectory = dirname(process.execPath);
  const candidates = [
    resolve(runtimeDirectory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    resolve(runtimeDirectory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const cli = candidates.find(isRegularFile);
  if (cli === undefined) {
    throw new Error(`npm CLI was not found in the active Node runtime: ${candidates.join(', ')}`);
  }
  return { command: process.execPath, prefix: [cli] };
}

export function resolvePnpmInvocation() {
  const activeCli = process.env.npm_execpath?.trim();
  const home = process.env.PNPM_HOME?.trim();
  const candidates = [
    activeCli !== undefined && /pnpm/i.test(basename(activeCli)) ? activeCli : undefined,
    home === undefined ? undefined : resolve(home, '..', 'pnpm', 'bin', 'pnpm.cjs'),
    resolve(dirname(process.execPath), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && isRegularFile(candidate)) {
      // npm_execpath may point at pnpm.exe on Windows. Passing that binary as
      // a Node script produces the MZ/SyntaxError failure seen by nested
      // package commands. Execute native binaries directly; only JavaScript
      // CLIs go through the active Node runtime.
      const extension = extname(candidate).toLowerCase();
      if (extension === '.exe') return { command: candidate, prefix: [] };
      if (process.platform === 'win32' && (extension === '.cmd' || extension === '.bat')) continue;
      return { command: process.execPath, prefix: [candidate] };
    }
  }

  if (process.platform !== 'win32') return { command: 'pnpm', prefix: [] };
  const executable = findWindowsExecutable('pnpm');
  if (executable !== undefined) return { command: executable, prefix: [] };
  const shimExecutable = findWindowsShimExecutable('pnpm');
  if (shimExecutable !== undefined) return { command: shimExecutable, prefix: [] };
  const bundledCli = findWindowsBundledCli('pnpm');
  if (bundledCli !== undefined) return { command: process.execPath, prefix: [bundledCli] };
  throw new Error('pnpm CLI could not be resolved without invoking a shell shim');
}

function findWindowsShimExecutable(name) {
  try {
    const output = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true });
    for (const entry of output.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
      if (!/\.(?:cmd|bat)$/i.test(entry) || !isRegularFile(entry)) continue;
      let source;
      try { source = readFileSync(entry, 'utf8'); } catch { continue; }
      const target = source.match(/&\s*"([^"]+\.exe)"/i)?.[1];
      if (target === undefined) continue;
      const expanded = target.replace(/%~dp0/ig, dirname(entry));
      const candidate = resolve(expanded);
      if (isRegularFile(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function findWindowsExecutable(name) {
  try {
    const output = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true });
    return output.split(/\r?\n/).map((entry) => entry.trim())
      .find((entry) => entry.toLowerCase().endsWith('.exe') && isRegularFile(entry));
  } catch {
    return undefined;
  }
}

function findWindowsBundledCli(name) {
  try {
    const output = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true });
    for (const entry of output.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
      const base = dirname(entry);
      const candidate = resolve(base, 'node_modules', name, 'bin', `${name}.cjs`);
      if (isRegularFile(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isRegularFile(path) {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}
