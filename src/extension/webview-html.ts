import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type * as vscode from 'vscode';
import type { SnapshotIdentity } from '@shared/types';
import { RECORD_PAGE_LIMITS } from '@shared/record-page-limits';
import type { StudioNavigationBootstrap } from '@shared/contracts/studio-sessions';
import {
  JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION,
  MAX_JSONLVIEW_DIAGNOSTIC_MESSAGE_LENGTH,
  MAX_JSONLVIEW_DIAGNOSTIC_NAME_LENGTH,
} from '@shared/contracts/errors';
import { UNKNOWN_RUNTIME_IDENTITY, type RuntimeExecutionIdentity } from '@shared/execution-identity';

export function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  snapshot: SnapshotIdentity,
  pageSize = 100,
  rowOrder: 'asc' | 'desc' = 'asc',
  startupId = randomBytes(12).toString('hex'),
  runtimeIdentity: RuntimeExecutionIdentity = UNKNOWN_RUNTIME_IDENTITY,
  navigation?: StudioNavigationBootstrap,
  nativeActivation?: import('@shared/contracts/native-document-navigation').NativeDocumentActivation,
  waterfallPreference?: import('@shared/contracts/waterfall-preference').WaterfallPreferenceSnapshot,
  readerGeneration?: string,
): string {
  const nonce = randomBytes(18).toString('base64url');
  const scriptUri = webview.asWebviewUri(extensionUri.with({
    path: posix.join(extensionUri.path, 'dist', 'webview.js'),
  }));
  const styleUri = webview.asWebviewUri(extensionUri.with({
    path: posix.join(extensionUri.path, 'dist', 'webview.css'),
  }));

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src-elem ${webview.cspSource}; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
  <link rel="stylesheet" href="${styleUri}">
  <title>JsonlView</title>
</head>
<body
  data-document-id="${escapeAttribute(snapshot.documentId)}"
  data-generation="${escapeAttribute(snapshot.generation)}"
  data-startup-id="${escapeAttribute(startupId)}"
  ${waterfallPreference === undefined ? '' : `data-waterfall-preference="${escapeAttribute(JSON.stringify(waterfallPreference))}"`}
  ${nativeActivation === undefined ? '' : `data-native-document-activation="${escapeAttribute(JSON.stringify(nativeActivation))}"`}
  ${readerGeneration === undefined ? '' : `data-studio-reader-generation="${escapeAttribute(readerGeneration)}"`}
  data-runtime-identity="${escapeAttribute(JSON.stringify(runtimeIdentity))}"
  ${snapshot.epoch === undefined ? '' : `data-epoch="${String(snapshot.epoch)}"`}
  data-uri="${escapeAttribute(snapshot.uri)}"
  data-page-size="${String(Math.min(RECORD_PAGE_LIMITS.maxRowsPerPage, Math.max(20, Math.trunc(pageSize))))}"
  data-row-order="${rowOrder}"
  ${navigation === undefined ? '' : `data-session-navigation="${escapeAttribute(JSON.stringify(navigation))}"`}
>
  <div id="root"></div>
  <script nonce="${nonce}">
    (() => {
      const vscode = acquireVsCodeApi();
      window.__jsonlViewVscodeApi = vscode;
      const clean = (value, limit) => String(value || '').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, limit);
      const report = (name, message) => vscode.postMessage({ type: 'JSONLVIEW_DIAGNOSTIC', diagnosticProtocolVersion: ${JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION}, name: clean(name, ${MAX_JSONLVIEW_DIAGNOSTIC_NAME_LENGTH}) || 'Error', message: clean(message, ${MAX_JSONLVIEW_DIAGNOSTIC_MESSAGE_LENGTH}) || 'Unknown Webview error' });
      window.addEventListener('error', event => report('Error', event.message));
      window.addEventListener('unhandledrejection', event => report('UnhandledRejection', event.reason && event.reason.message ? event.reason.message : event.reason));
    })();
  </script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return character;
    }
  });
}
