import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { stageNativeArtifact } from '../scripts/stage-native.mjs';

test('portable build omits missing or old native capability and removes stale owned artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jsonlview-native-stage-synthetic-'));
  const output = pathToFileURL(root + '/');
  try {
    const old = join(root, 'old.cjs');
    await writeFile(old, 'module.exports={abiVersion:()=>2,capabilities:()=>7};');
    for (const source of [new URL('missing.node', output), pathToFileURL(old)]) {
      await writeFile(new URL('jsonl_core.win32-x64-msvc.node', output), 'stale');
      await writeFile(new URL('identity.json', output), '{}');
      assert.equal(await stageNativeArtifact({ output, source, platform: 'win32', architecture: 'x64' }), false);
      assert.deepEqual(await readdir(root), ['old.cjs']);
    }
    assert.equal(await stageNativeArtifact({ output, source: pathToFileURL(old), platform: 'linux', architecture: 'x64' }), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
