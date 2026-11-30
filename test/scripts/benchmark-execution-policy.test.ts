import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);

it('keeps raw benchmark measurements separate from the synchronous profile probe and mounts no exporter', async () => {
  const scratch = await mkdtemp(resolve('node_modules', 'execution-policy-benchmark-'));
  const source = join(scratch, 'synthetic.jsonl');
  const fixture = '{"record":1}\n{"record":2}\n';
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.end();
  });
  try {
    await writeFile(source, fixture);
    await new Promise<void>((resolveListening, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolveListening);
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected a TCP listener');
    const env = {
      ...process.env,
      JSONLVIEW_ARTIFACT_DIR: scratch,
      JSONLVIEW_EXECUTION_POLICY: 'diagnostic',
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `http://127.0.0.1:${address.port}/v1/metrics`,
    };
    const invoke = async (...args: string[]) => {
      const { stdout } = await run(process.execPath, ['scripts/benchmark-engine.mjs', '--file', source, ...args],
        { cwd: process.cwd(), env, timeout: 10_000 });
      return JSON.parse(stdout);
    };
    const raw = await invoke('--no-query', '--page-samples', '1', '--page-warmup', '0');
    expect(raw.runtime).toMatchObject({ executionPolicy: 'benchmark', scanner: 'off' });
    expect(raw.timings).not.toHaveProperty('profileProbe');
    expect(raw.result.indexedRecords).toBe('2');
    const probe = await invoke('--profile-probe');
    expect(probe).toMatchObject({ executionPolicy: 'benchmark', scanner: 'on', openWithDetectionMs: expect.any(Number) });
    expect(typeof probe.status).toBe('string');
    expect(probe.status).not.toBe('pending');
    expect(probe).not.toHaveProperty('memory');
    expect(requests).toBe(0);
    expect(await readFile(source, 'utf8')).toBe(fixture);
    expect(await readdir(join(scratch, 'benchmarks'))).toEqual([]);
  } finally {
    server.close();
    await rm(scratch, { recursive: true, force: true });
  }
}, 25_000);
