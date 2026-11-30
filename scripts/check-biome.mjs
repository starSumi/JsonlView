import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function lintFiles(listed, { cwd, biomeBin, run = execFileSync }) {
  const prefix = [biomeBin, 'lint', '--diagnostic-level=error'];
  // CreateProcessW allows 32767 UTF-16 units, including the terminating NUL.
  // Double every code unit for worst-case quote/backslash escaping, then allow
  // quotes and a separator per argument. Include argv[0] and leave headroom.
  const commandLimit = 30000;
  const argumentCost = value => value.length * 2 + 3;
  const prefixCost = [process.execPath, ...prefix].reduce((cost, value) => cost + argumentCost(value), 1);
  const batches = [];
  let batch = [];
  let cost = prefixCost;
  for (const path of listed) {
    const next = argumentCost(path);
    if (prefixCost + next > commandLimit) throw new Error('Biome command-line limit exceeded by a single path or CLI prefix.');
    if (cost + next > commandLimit) {
      batches.push(batch);
      batch = [];
      cost = prefixCost;
    }
    batch.push(path);
    cost += next;
  }
  if (batch.length > 0) batches.push(batch);
  let failure;
  for (const paths of batches) {
    try { run(process.execPath, [...prefix, ...paths], { cwd, stdio: 'inherit' }); }
    catch (error) { failure ??= error; }
  }
  // Keep every batch's inherited diagnostics and still fail the gate if any failed.
  if (failure !== undefined) throw failure;
}

function main() {
  const root = process.cwd();
  const baseline = process.env.BIOME_BASELINE ?? 'baseline/pre-architecture-20261009';
  // Package source/tests share the changed-file gate; package tooling remains explicit.
  const packageLintFiles = new Set([
    'packages/mcp-server/scripts/stage-native.mjs',
  ]);
  const committedDiff = (() => {
    try {
      execFileSync('git', ['rev-parse', '--verify', baseline], { cwd: root, stdio: 'ignore' });
      return execFileSync('git', ['diff', '--name-only', '--diff-filter=ACMRT', baseline + '...HEAD'], { encoding: 'utf8' });
    } catch {
      try {
        return execFileSync('git', ['diff', '--name-only', '--diff-filter=ACMRT', 'HEAD^...HEAD'], { encoding: 'utf8' });
      } catch {
        return '';
      }
    }
  })();
  const listed = committedDiff
    .split(/\r?\n/u)
    .concat(execFileSync('git', ['diff', '--name-only', '--diff-filter=ACMRT'], { encoding: 'utf8' }).split(/\r?\n/u))
    .concat(execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' }).split(/\r?\n/u))
    .map((value) => value.trim())
    .filter((value, index, values) => value.length > 0 && values.indexOf(value) === index)
    .filter((value) => (/^(src|scripts|test)[/\\]/u.test(value) || packageLintFiles.has(value)
      || (/^packages\/[^/]+\/(?:src|test)\//u.test(value)
        && !/\/(?:dist|generated|__generated__|node_modules)\//u.test(value)))
      && /\.(?:ts|tsx|mjs)$/u.test(value) && existsSync(value));

  if (listed.length === 0) {
    console.log('Biome: no changed TypeScript/JavaScript files since ' + baseline + '.');
    process.exit(0);
  }

  console.log('Biome linting ' + listed.length + ' changed file(s) since ' + baseline + '.');
  const biomeBin = fileURLToPath(new URL('../node_modules/@biomejs/biome/bin/biome', import.meta.url));
  lintFiles(listed, { cwd: root, biomeBin });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
