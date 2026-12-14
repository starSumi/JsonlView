import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const retryableTransportCodes = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);

function isRetryableTransportFailure(error) {
  return (error instanceof DOMException && error.name === 'TimeoutError')
    || retryableTransportCodes.has(error?.code)
    || retryableTransportCodes.has(error?.cause?.code);
}

export async function waitRegistryVisibility(url, ready, options = {}) {
  const request = options.request ?? fetch;
  const pause = options.pause ?? delay;
  const attempts = options.attempts ?? 20;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response;
    let payload;
    try {
      response = await request(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
      if (response.ok) payload = await response.json();
    } catch (error) {
      if (!isRetryableTransportFailure(error)) throw error;
      if (attempt < attempts) await pause(15_000);
      continue;
    }
    if (response.ok) {
      if (ready(payload)) return payload;
    } else if (![404, 408, 429, 500, 502, 503, 504].includes(response.status)) {
      throw new Error(`Registry visibility returned HTTP ${response.status}`);
    }
    if (attempt < attempts) await pause(15_000);
  }
  throw new Error('Registry visibility deadline exceeded; publication may have succeeded. Reconcile before retrying publication.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [name, version, tag] = process.argv.slice(2);
  if (!/^@[a-z0-9._~-]+\/[a-z0-9._~-]+$/.test(name ?? '') || !version || !tag) {
    throw new Error('Expected scoped npm name, exact version and dist-tag');
  }
  await waitRegistryVisibility(`https://registry.npmjs.org/${encodeURIComponent(name)}`, (payload) =>
    payload.name === name && payload.versions?.[version]?.version === version && payload['dist-tags']?.[tag] === version);
}
