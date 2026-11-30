import { createRequire } from 'node:module';
import { Script, runInNewContext } from 'node:vm';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { getMcpOpsHtml } from '../../../src/extension/views/mcp-ops-html';
import { isOpsRequest } from '../../../src/shared/contracts/mcp-ops';

function bootstrap(html: string) {
  const sent: unknown[] = [];
  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/u.exec(html)![1]!;
  new Script(script);
  const element = { addEventListener() {}, value: '', dataset: {} };
  const context = { document: { getElementById: () => element, querySelectorAll: () => [] },
    window: { addEventListener() {} }, acquireVsCodeApi: () => ({ postMessage: (value: unknown) => sent.push(JSON.parse(JSON.stringify(value))) }) };
  runInNewContext(script, context);
  return sent;
}

describe('secure local MCP Ops HTML', () => {
  it('uses nonce CSP, no network/resources/forms, text-only runtime rendering and keyboard controls', () => {
    const html = getMcpOpsHtml('a'.repeat(32));
    const nonce = /script-src 'nonce-([^']+)'/u.exec(html)![1]!;
    expect(html).toContain(`style nonce="${nonce}"`);
    expect(html).toContain(`script nonce="${nonce}"`);
    expect(html).toContain("default-src 'none'; connect-src 'none'");
    expect(html).toContain("base-uri 'none'; form-action 'none'");
    expect(html).toContain(':focus-visible');
    expect(html).toContain('@media(max-width:520px)');
    expect(html).toContain('role="status"');
    expect(html).not.toMatch(/innerHTML|https?:\/\/|src=|href=|navigator\.clipboard|fetch\(/u);
    expect(html).not.toContain('SYNTHETIC DATA');
    expect(isOpsRequest(bootstrap(html)[0])).toBe(true);
    expect(getMcpOpsHtml('a'.repeat(32))).not.toContain(`script nonce="${nonce}"`);
    expect(() => getMcpOpsHtml('<script>')).toThrow();
  });

  it('runs the actual inline model/guards after production bundle minification', async () => {
    const result = await build({ entryPoints: [resolve('src/extension/views/mcp-ops-html.ts')],
      bundle: true, platform: 'node', target: 'node22', format: 'cjs', minify: true, write: false, tsconfig: resolve('tsconfig.json') });
    const module = { exports: {} as { getMcpOpsHtml(generation: string): string } };
    runInNewContext(result.outputFiles[0]!.text, { module, exports: module.exports, require: createRequire(import.meta.url) });
    const html = module.exports.getMcpOpsHtml('b'.repeat(32));
    expect(isOpsRequest(bootstrap(html)[0])).toBe(true);
  });
});
