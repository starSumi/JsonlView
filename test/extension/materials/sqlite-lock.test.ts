import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { MaterialSqliteLock } from '@extension/materials/sqlite-lock';

const roots: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-material-lock-'));
  roots.push(root);
  const path = join(root, 'lock.sqlite');
  const lock = new MaterialSqliteLock(path);
  const initialized = await lock.acquire('writer', new AbortController().signal);
  expect(initialized.ok).toBe(true);
  if (initialized.ok) initialized.value.release();
  return { path, lock };
}

async function externalLock(path: string, mode: 'writer' | 'reader') {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1], { timeout: 0 });
    db.exec(process.argv[2] === 'writer' ? 'BEGIN IMMEDIATE' : 'BEGIN');
    db.prepare('SELECT singleton FROM lock_anchor').get();
    process.stdout.write('locked\\n');
    setInterval(() => {}, 1000);
  `, path, mode], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => { resolve(); });
    child.once('error', reject);
    child.once('exit', (code) => { reject(new Error('Lock child exited: ' + code)); });
  });
  return child;
}

describe('material kernel-backed SQLite lock', () => {
  it('bounds cross-process writer contention with asynchronous polls, releases after process death', async () => {
    const { path, lock } = await fixture();
    const child = await externalLock(path, 'writer');
    let ticks = 0;
    const heartbeat = setInterval(() => { ticks++; }, 5);
    const start = performance.now();
    const blocked = await lock.acquire('writer', new AbortController().signal);
    clearInterval(heartbeat);
    expect(blocked).toEqual({ ok: false, code: 'busy' });
    expect(performance.now() - start).toBeLessThan(550);
    expect(ticks).toBeGreaterThan(10);
    child.kill(); await once(child, 'exit');
    const next = await lock.acquire('writer', new AbortController().signal);
    expect(next.ok).toBe(true);
    if (next.ok) { next.value.release(); next.value.release(); }
  });
  it('shared reader blocks deletion without preventing another reader', async () => {
    const { path, lock } = await fixture();
    const child = await externalLock(path, 'reader');
    const reader = await lock.acquire('reader', new AbortController().signal);
    expect(reader.ok).toBe(true);
    expect(await lock.acquire('delete', new AbortController().signal)).toEqual({ ok: false, code: 'busy' });
    if (reader.ok) reader.value.release();
    child.kill(); await once(child, 'exit');
    const deletion = await lock.acquire('delete', new AbortController().signal);
    expect(deletion.ok).toBe(true);
    if (deletion.ok) deletion.value.release();
  });
  it('refuses foreign schema without changing logical rows or owner metadata', async () => {
    const { path, lock } = await fixture();
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE foreign_data (value TEXT); INSERT INTO foreign_data VALUES(\'retained\')'); db.close();
    expect(await lock.acquire('writer', new AbortController().signal)).toEqual({ ok: false, code: 'unavailable' });
    const read = new DatabaseSync(path, { readOnly: true });
    expect(read.prepare('SELECT value FROM foreign_data').get()?.value).toBe('retained'); read.close();
  });
  it('cancels a blocked admission without effects', async () => {
    const { path, lock } = await fixture();
    await externalLock(path, 'writer');
    const controller = new AbortController();
    setTimeout(() => { controller.abort(); }, 20);
    expect(await lock.acquire('writer', controller.signal)).toEqual({ ok: false, code: 'cancelled' });
  });
});
