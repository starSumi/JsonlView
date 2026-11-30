import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { probeMaterialLockCapability } from '@extension/materials/lock-capability-probe';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('material SQLite lock capability probe', () => {
  it('proves bidirectional cross-process exclusion and removes only its probe files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-lock-capability-'));
    roots.push(root);

    expect(await probeMaterialLockCapability(root, new AbortController().signal)).toEqual({ ok: true, value: 'verified' });
    expect(await readdir(root)).toEqual([]);
  });

  it('does not create probe files when admission is already cancelled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-lock-capability-'));
    roots.push(root);
    const controller = new AbortController();
    controller.abort();

    expect(await probeMaterialLockCapability(root, controller.signal)).toEqual({ ok: false, code: 'cancelled' });
    expect(await readdir(root)).toEqual([]);
  });

  it('cancels during a live cross-process probe and releases its exact artifacts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-lock-capability-'));
    roots.push(root);
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(), 80);
    try {
      expect(await probeMaterialLockCapability(root, controller.signal)).toEqual({ ok: false, code: 'cancelled' });
      expect(await readdir(root)).toEqual([]);
    } finally { clearTimeout(abort); }
  });
});
