import { describe, expect, it } from 'vitest';
import { getWebviewHtml } from '../../src/extension/webview-html';
import type { SnapshotIdentity } from '../../src/shared/types';
import { JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION } from '../../src/shared/contracts/errors';

const snapshot: SnapshotIdentity = {
  documentId: 'document&lt;unsafe',
  generation: 'generation"unsafe',
  uri: 'file:///fixture.jsonl?value=<unsafe>',
  scheme: 'file',
  sizeBytes: '10',
  mtimeMs: 1,
  prefixFingerprint: 'abc',
  observedAt: '2026-08-30T00:00:00Z',
};

describe('getWebviewHtml', () => {
  it('adds an escaped optional native activation seed without changing legacy HTML or CSP', () => {
    const webview = { cspSource: 'vscode-webview://unit-test', asWebviewUri: (uri: unknown) => uri };
    const extensionUri = { path: '/jsonl-view', with: ({ path }: { path: string }) => ({ toString: () => path }) };
    const activation = { version: 1, viewId: 'ad640cbd-7fd7-4d68-83d7-c434572eb771', revision: 2 } as const;
    const html = getWebviewHtml(webview as never, extensionUri as never, snapshot, 100, 'asc', 'native-boot', undefined, undefined, activation);
    const encoded = html.match(/data-native-document-activation="([^"]+)"/u)![1]!;
    expect(JSON.parse(encoded.replaceAll('&quot;', '"'))).toEqual(activation);
    expect(html).toContain("default-src 'none'");
    expect(getWebviewHtml(webview as never, extensionUri as never, snapshot)).not.toContain('data-native-document-activation=');
  });

  it('keeps executable code nonce-bound while allowing virtualization style attributes', () => {
    const webview = {
      cspSource: 'vscode-webview://unit-test',
      asWebviewUri: (uri: { toString(): string }) => uri,
    };
    const vscodeUri = {
      path: '/jsonl-view',
      with: ({ path }: { path: string }) => ({ toString: () => `vscode-extension://${path}` }),
    };

    const html = getWebviewHtml(webview as never, vscodeUri as never, snapshot, 250, 'desc', 'boot-1');

    expect(html).toContain("default-src 'none'");
    expect(html).toContain("style-src-elem vscode-webview://unit-test");
    expect(html).toContain("style-src-attr 'unsafe-inline'");
    expect(html).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'/);
    expect(html).not.toContain("script-src 'unsafe-inline'");
    expect(html).toContain('data-generation="generation&quot;unsafe"');
    expect(html).toContain('data-startup-id="boot-1"');
    expect(html).toContain('data-runtime-identity="{&quot;extensionId&quot;:&quot;unknown&quot;');
    expect(html).not.toContain('data-uri="file:///fixture.jsonl?value=<unsafe>"');
    expect(html).toContain('data-page-size="250"');
    expect(html).toContain('data-row-order="desc"');
    expect(html).toContain(`type: 'JSONLVIEW_DIAGNOSTIC', diagnosticProtocolVersion: ${JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION}`);
    expect(html).toContain('UnhandledRejection');
  });

  it('does not broaden the bounded style exception to scripts or style elements', () => {
    const webview = {
      cspSource: 'vscode-webview://unit-test',
      asWebviewUri: (uri: { toString(): string }) => uri,
    };
    const vscodeUri = {
      path: '/jsonl-view',
      with: ({ path }: { path: string }) => ({ toString: () => `vscode-extension://${path}` }),
    };

    const html = getWebviewHtml(webview as never, vscodeUri as never, snapshot);

    expect(html).toContain("style-src-elem vscode-webview://unit-test");
    expect(html).toContain("style-src-attr 'unsafe-inline'");
    expect(html).not.toContain("style-src 'unsafe-inline'");
    expect(html).not.toContain("script-src 'unsafe-inline'");
    expect(html.match(/<script nonce="[^"]+"/gu)).toHaveLength(2);
  });
});
