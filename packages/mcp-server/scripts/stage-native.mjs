import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// This private workspace build carries its exact safety prerequisite with the CLI.
// Runtime lookup never walks out of the built package or consults a user path.
export async function stageNativeArtifact({ output, source, platform = process.platform, architecture = process.arch }) {
  await mkdir(output, { recursive: true });
  // Remove only these owned outputs: a stale qualified addon must never survive a portable build.
  await Promise.all(['jsonl_core.win32-x64-msvc.node', 'identity.json'].map(name => rm(new URL(name, output), { force: true })));
  if (platform !== 'win32' || architecture !== 'x64') return false;
  let bytes;
  try {
    const module = createRequire(import.meta.url)(fileURLToPath(source));
    if (module.abiVersion() !== 2 || (module.capabilities() & 8) !== 8 || typeof module.MetadataPathLease !== 'function') return false;
    bytes = await readFile(source);
  } catch { return false; }
  await copyFile(source, new URL('jsonl_core.win32-x64-msvc.node', output));
  await writeFile(new URL('identity.json', output), JSON.stringify({ schema: 'jsonlview.metadata-lease-artifact.v1',
    platform: 'win32', architecture: 'x64', abi: 2, capability: 8,
    sha256: createHash('sha256').update(bytes).digest('hex') }) + '\n');
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await stageNativeArtifact({ output: new URL('../dist/native/', import.meta.url),
    source: new URL('../../../native/jsonl-core/jsonl_core.win32-x64-msvc.node', import.meta.url) });
}
