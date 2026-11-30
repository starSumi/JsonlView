import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, win32 } from 'node:path';
import type { MaterialResult } from '@application/materials';
import { MaterialSqliteLock } from './sqlite-lock';

const PROBE_DIRECTORY_PREFIX = '.jsonlview-material-lock-probe-';
const CHILD_READY_TIMEOUT_MS = 2_000;
const CHILD_EXIT_TIMEOUT_MS = 2_000;
const CHILD_SOURCE = `
const { DatabaseSync } = require('node:sqlite');
let database;
try {
  database = new DatabaseSync(process.argv[1], { timeout: 0 });
  database.exec('PRAGMA busy_timeout = 0');
  if (process.argv[2] === 'hold' || process.argv[2] === 'reader') {
    database.exec(process.argv[2] === 'reader' ? 'BEGIN' : 'BEGIN IMMEDIATE');
    if (process.argv[2] === 'reader') database.prepare('SELECT name FROM sqlite_schema').all();
    process.stdout.write('locked\\n');
    process.stdin.once('data', () => {
      database.exec('ROLLBACK');
      database.close();
    });
  } else {
    try {
      database.exec('BEGIN IMMEDIATE');
      database.exec('ROLLBACK');
      process.stdout.write('acquired\\n');
      process.exitCode = 1;
    } catch (error) {
      if (error?.errcode !== 5 && error?.errcode !== 6) throw error;
      process.stdout.write('busy\\n');
      database.close();
    }
  }
} catch (error) {
  process.stderr.write(JSON.stringify({ code: error?.errcode ?? error?.code ?? 'ERR' }) + '\\n');
  try { database?.close(); } catch { /* Keep the original child failure. */ }
  process.exitCode = 1;
}
`;

/** Prove that this extension-host runtime and storage path share SQLite locks across processes. */
export async function probeMaterialLockCapability(
  storageRoot: string,
  signal: AbortSignal,
): Promise<MaterialResult<'verified'>> {
  let probeDirectory: string | undefined;
  let canonicalRoot: string | undefined;
  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    const storageInfo = await lstat(storageRoot);
    if (!storageInfo.isDirectory() || storageInfo.isSymbolicLink() || isUncStoragePath(storageRoot)) {
      return { ok: false, code: 'unsupported' };
    }
    canonicalRoot = await realpath(storageRoot);
    probeDirectory = await mkdtemp(join(canonicalRoot, PROBE_DIRECTORY_PREFIX));

    const databasePath = join(probeDirectory, 'probe.sqlite');
    const lock = new MaterialSqliteLock(databasePath);
    const initialized = await lock.acquire('writer', signal);
    if (!initialized.ok) return initialized;
    initialized.value.release();

    child = spawn(process.execPath, ['-e', CHILD_SOURCE, databasePath, 'hold'], {
      cwd: canonicalRoot,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await waitForChildMessage(child, 'locked', signal);

    const contested = await lock.acquire('writer', signal);
    if (contested.ok) {
      contested.value.release();
      return { ok: false, code: 'unsupported' };
    }
    if (contested.code !== 'busy') return contested;

    child.stdin.end('release\n');
    const exited = await waitForChildExit(child, signal);
    if (!exited) return { ok: false, code: 'unsupported' };

    const recovered = await lock.acquire('writer', signal);
    if (!recovered.ok) return recovered.code === 'busy' ? { ok: false, code: 'unsupported' } : recovered;
    const heldByParent = recovered.value;
    let childContention: string;
    let childExited: boolean;
    try {
      child = spawn(process.execPath, ['-e', CHILD_SOURCE, databasePath, 'try'], {
        cwd: canonicalRoot,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      childContention = await waitForChildMessage(child, 'busy', signal);
      childExited = await waitForChildExit(child, signal);
    } finally {
      heldByParent.release();
    }
    if (childExited) child = undefined;
    if (childContention !== 'busy' || !childExited) return { ok: false, code: 'unsupported' };

    child = spawn(process.execPath, ['-e', CHILD_SOURCE, databasePath, 'reader'], {
      cwd: canonicalRoot,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await waitForChildMessage(child, 'locked', signal);
    for (const mode of ['reader', 'writer'] as const) {
      const compatible = await lock.acquire(mode, signal);
      if (!compatible.ok) return compatible;
      compatible.value.release();
    }
    const deletion = await lock.acquire('delete', signal);
    if (deletion.ok) {
      deletion.value.release();
      return { ok: false, code: 'unsupported' };
    }
    if (deletion.code !== 'busy') return deletion;
    child.stdin.end('release\n');
    if (!await waitForChildExit(child, signal)) return { ok: false, code: 'unsupported' };
    const deletionAfterRelease = await lock.acquire('delete', signal);
    if (!deletionAfterRelease.ok) return deletionAfterRelease;
    deletionAfterRelease.value.release();
    return { ok: true, value: 'verified' };
  } catch {
    return { ok: false, code: signal.aborted ? 'cancelled' : 'unavailable' };
  } finally {
    if (child !== undefined && child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill();
      try { await waitForChildExit(child, new AbortController().signal); } catch { /* Best-effort termination of this probe's child only. */ }
    }
    if (probeDirectory !== undefined && canonicalRoot !== undefined
      && dirname(probeDirectory) === canonicalRoot
      && basename(probeDirectory).startsWith(PROBE_DIRECTORY_PREFIX)) {
      try { await rm(probeDirectory, { recursive: true, force: true }); } catch { /* Keep probe failures bounded. */ }
    }
  }
}

function isUncStoragePath(path: string): boolean {
  if (process.platform !== 'win32') return false;
  const normalized = win32.normalize(path);
  return normalized.startsWith('\\\\') || normalized.startsWith('\\?\\UNC\\');
}

function waitForChildMessage(child: ChildProcessWithoutNullStreams, expected: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => finish(new Error('probe child did not acquire SQLite lock')), CHILD_READY_TIMEOUT_MS);
    const onAbort = () => finish(new Error('probe cancelled'));
    const onData = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const line = output.split('\n', 1)[0];
      if (output.includes('\n')) finish(undefined, line);
    };
    const onError = (error: Error) => finish(error);
    const onExit = (code: number | null) => finish(new Error(`probe child exited before lock handshake: ${code ?? 'signal'}`));
    const finish = (error?: Error, line?: string) => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      child.stdout.off('data', onData);
      child.off('error', onError);
      child.off('exit', onExit);
      if (error === undefined && line === expected) resolve(line);
      else reject(error ?? new Error('probe child returned an unexpected lock result'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', onData);
    child.once('error', onError);
    child.once('exit', onExit);
    if (signal.aborted) onAbort();
  });
}

function waitForChildExit(child: ChildProcessWithoutNullStreams, signal: AbortSignal): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode === 0);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => finish(false), CHILD_EXIT_TIMEOUT_MS);
    const onAbort = () => finish(false);
    const onExit = (code: number | null) => finish(code === 0);
    const finish = (exited: boolean) => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      child.off('exit', onExit);
      resolve(exited);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('exit', onExit);
    if (signal.aborted) onAbort();
  });
}
