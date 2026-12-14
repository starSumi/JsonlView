import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { waitRegistryVisibility } from '../../scripts/wait-registry-visibility.mjs';

const transportFailures = [
  new DOMException('request timed out', 'TimeoutError'),
  ...['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET']
    .map((code) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })),
];

test('recognized transport failures recover within the request budget', async () => {
  for (const failure of transportFailures) {
    let requests = 0;
    const pauses = [];
    const result = await waitRegistryVisibility('https://registry.example/package', () => true, {
      attempts: 2,
      request: async () => { if (++requests === 1) throw failure; return Response.json({ visible: true }); },
      pause: async (milliseconds) => { pauses.push(milliseconds); },
    });
    assert.deepEqual(result, { visible: true });
    assert.equal(requests, 2);
    assert.deepEqual(pauses, [15_000]);
  }
});

test('transport exhaustion requires reconciliation and does not pause after the last request', async () => {
  let requests = 0;
  let pauses = 0;
  await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => true, {
    attempts: 3,
    request: async () => { requests++; throw transportFailures[1]; },
    pause: async () => { pauses++; },
  }), /publication may have succeeded.*Reconcile before retrying publication/);
  assert.equal(requests, 3);
  assert.equal(pauses, 2);
});

test('transport failure during body consumption retries', async () => {
  let requests = 0;
  await waitRegistryVisibility('https://registry.example/package', () => true, {
    attempts: 2,
    request: async () => ++requests === 1
      ? { ok: true, json: async () => { throw transportFailures[0]; } }
      : Response.json({}),
    pause: async () => {},
  });
  assert.equal(requests, 2);
});

test('unknown request errors, TLS failures, redirects and malformed JSON fail immediately', async () => {
  const failures = [new TypeError('fetch failed'), new DOMException('cancelled', 'AbortError'),
    ...['ERR_TLS_CERT_ALTNAME_INVALID', 'UND_ERR_REDIRECT', 'ENOTFOUND', 'EACCES']
      .map((code) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })),
  ];
  for (const failure of failures) {
    await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => true, {
      request: async () => { throw failure; }, pause: async () => assert.fail('must not retry'),
    }), (error) => error === failure);
  }
  await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => true, {
    request: async () => new Response('invalid JSON'), pause: async () => assert.fail('must not retry'),
  }), SyntaxError);
});

test('predicate exceptions never retry even with a recognized transport code', async () => {
  for (const failure of transportFailures) {
    await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => { throw failure; }, {
      request: async () => Response.json({}), pause: async () => assert.fail('must not retry'),
    }), (error) => error === failure);
  }
});

test('authorization HTTP statuses never retry', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => true, {
      request: async () => new Response('', { status }), pause: async () => assert.fail('must not retry'),
    }), new RegExp(`HTTP ${status}`));
  }
});

test('Open VSX workflow receipts distinguish exact-version failure and identity mismatch', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/extension-publish.yml', import.meta.url), 'utf8');
  const start = workflow.indexOf('          const report = { schemaVersion: 1, ok: false, registry: \'open-vsx\'');
  const end = workflow.indexOf('          await writeFile(process.env.AUDIT', start);
  assert.ok(start >= 0 && end > start);
  const body = workflow.slice(start, end).replace(
    "const { waitRegistryVisibility } = await import('./scripts/wait-registry-visibility.mjs');", '',
  );
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('readFile', 'createHash', 'waitRegistryVisibility', 'execFile', 'process', `${body}\nreturn report;`);
  const candidate = Buffer.from('synthetic VSIX');
  const identity = { publisher: 'publisher', name: 'extension', version: '0.2.14' };
  const manifest = {
    package: identity, artifact: { sha256: createHash('sha256').update(candidate).digest('hex') },
    releaseTarget: { registry: 'open-vsx', extensionId: 'publisher.extension' },
  };
  for (const scenario of ['authorization', 'exhaustion', 'identity']) {
    let exactRequests = 0;
    const report = await execute(
      async (path) => path === 'manifest' ? JSON.stringify(manifest) : path === 'candidate' ? candidate : identity.version,
      createHash,
      (url, ready) => waitRegistryVisibility(url, ready, {
        attempts: 2, pause: async () => {},
        request: async () => {
          if (!url.endsWith('/0.2.14')) return Response.json({ allVersions: { '0.2.14': {} } });
          exactRequests++;
          if (scenario === 'authorization') return new Response('', { status: 403 });
          if (scenario === 'exhaustion') return new Response('', { status: 404 });
          return Response.json({ namespace: identity.publisher, name: identity.name, version: 'other' });
        },
      }),
      async () => assert.fail('must not download after failed readback'),
      { env: { MANIFEST: 'manifest', CANDIDATE: 'candidate', VERSION_FILE: 'version' } },
    );
    assert.equal(report.ok, false);
    assert.equal(report.status, scenario === 'identity' ? 'exact-version-identity-mismatch' : 'exact-version-api-failed');
    assert.equal(exactRequests, scenario === 'exhaustion' ? 2 : 1);
  }
});

test('waits for indexing after an accepted publication without issuing writes', async () => {
  const responses = [new Response('', { status: 404 }), Response.json({}), Response.json({ version: '0.2.14' })];
  const requests = [];
  const result = await waitRegistryVisibility('https://registry.example/package', (payload) => payload.version === '0.2.14', {
    request: async (url, options) => { requests.push(options); return responses.shift(); },
    pause: async () => {}, attempts: 3,
  });
  assert.equal(result.version, '0.2.14');
  assert.equal(requests.length, 3);
  assert.ok(requests.every((options) => options.method === undefined && options.redirect === 'error'));
});

test('stops on authorization failures without consuming the retry budget', async () => {
  await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => true, {
    request: async () => new Response('', { status: 403 }),
    pause: async () => assert.fail('must not retry'),
  }), /HTTP 403/);
});

test('exhausted indexing remains ambiguous and cannot trigger another publication', async () => {
  await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => false, {
    request: async () => Response.json({}), pause: async () => {}, attempts: 2,
  }), /Reconcile before retrying publication/);
});

test('an identity mismatch stops immediately rather than waiting for different bytes', async () => {
  await assert.rejects(waitRegistryVisibility('https://registry.example/package', () => { throw new Error('identity mismatch'); }, {
    request: async () => Response.json({ version: 'other' }), pause: async () => assert.fail('must not retry'),
  }), /identity mismatch/);
});
