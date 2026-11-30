import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type * as vscode from 'vscode';
import type { StudioSessionsNavigationPresentation } from '@shared/contracts/studio-sessions';

export function getSessionsWorkbenchHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  generation: string,
  active: boolean,
  visible: boolean,
  navigation?: StudioSessionsNavigationPresentation,
): string {
  if (!/^[a-f0-9]{32}$/u.test(generation)) throw new Error('Invalid Sessions workbench generation.');
  const nonce = randomBytes(18).toString('base64url');
  const scriptUri = webview.asWebviewUri(extensionUri.with({ path: posix.join(extensionUri.path, 'dist', 'sessions-workbench.js') }));
  const styleUri = webview.asWebviewUri(extensionUri.with({ path: posix.join(extensionUri.path, 'dist', 'sessions-workbench.css') }));
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src-elem ${webview.cspSource}; style-src-attr 'unsafe-inline';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${styleUri}"><title>Agent Sessions</title>
</head><body data-generation="${generation}" data-active="${String(active)}" data-visible="${String(visible)}"${navigation === undefined ? '' : ` data-studio-handoff="${JSON.stringify(navigation).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"`}>
<div id="root"></div><script nonce="${nonce}" src="${scriptUri}"></script></body></html>`;
}
