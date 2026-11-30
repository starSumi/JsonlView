import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { TextDecoder } from 'node:util';
import * as vscode from 'vscode';
import { hasJsonlExtension } from './source-intake-contract';
import { INTAKE_PROTOCOL_VERSION, validateIntakeMessage, type IntakeMessage } from '../../shared/contracts/intake';
import { SOURCE_INTAKE_MAX_BYTES } from './source-intake-limits';
import { checkStudioImportText, studioImportTextError } from '../../shared/contracts/studio-import-text';
import { SessionPreviews } from './session-previews';
import type { SessionPreview } from './session-previews';

export { SOURCE_INTAKE_MAX_BYTES, SOURCE_INTAKE_MAX_RECORDS } from './source-intake-limits';

/** Host-facing error adapter over the shared, stateless intake contract. */
export function parseSourceIntakeMessage(value: unknown): IntakeMessage {
  const result = validateIntakeMessage(value);
  if (result.ok) return result.message;
  if (result.error === 'unsupported-version') {
    throw new Error('This Import panel uses an unsupported protocol version. Close and reopen the panel.');
  }
  if (result.error === 'oversized') {
    throw new Error('JSONL preview is limited to 1 MiB. Choose Files to open a larger local source.');
  }
  throw new Error('Invalid or oversized source request.');
}

/** Validation preserves the exact content; blank or malformed records are never discarded. */
export function validatePastedJsonl(text: string): number {
  const result = checkStudioImportText(text);
  if (!result.ok) throw new Error(studioImportTextError(result));
  return result.records;
}

/** Only explicit local filesystem paths enter source authorization; no remote/command URI resolution. */
export async function validateLocalSourceUri(value: string): Promise<vscode.Uri> {
  return (await resolveLocalSource(value)).uri;
}

export function rejectSourceAccess(cause: unknown): never {
  const error = new Error('Could not access the selected local file or folder.');
  if (typeof cause === 'object' && cause !== null && 'code' in cause
    && (cause.code === 'ENOENT' || cause.code === 'ENOTDIR')) {
    throw Object.assign(error, { code: cause.code });
  }
  throw error;
}

async function resolveLocalSource(value: string): Promise<{ uri: vscode.Uri; stat: BigIntStats }> {
  if (value.length === 0 || value.length > 8_192 || /[\u0000-\u001f]/u.test(value)) throw new Error('Choose a local file or folder.');
  const uri = vscode.Uri.parse(value, true);
  if (uri.scheme !== 'file' || uri.authority !== '' || uri.query !== '' || uri.fragment !== ''
    || !isAbsolute(uri.fsPath) || /^[\\/]{2}/u.test(uri.fsPath)
    || /[\u0000-\u001f]/u.test(uri.fsPath)) throw new Error('Only local file and folder URIs are supported.');
  const stat = await lstat(uri.fsPath, { bigint: true }).catch(rejectSourceAccess);
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error('Choose a regular file or folder, not a symbolic link or device.');
  // Resolve parent junctions/symlinks before the root's explicit authorization dialog.
  const canonical = await realpath(uri.fsPath).catch(rejectSourceAccess);
  if (/^[\\/]{2}/u.test(canonical)) throw new Error('Only local file and folder URIs are supported.');
  return { uri: vscode.Uri.file(canonical), stat };
}

class PreviewSourceError extends Error {}

const sourceChanged = 'The source changed during preview. Choose the file again.';
const sourceOversized = 'Dropped previews are limited to 1 MiB. Choose Files to open a larger source.';

function assertPreviewSource(expected: BigIntStats, actual: BigIntStats): void {
  if (!actual.isFile() || expected.ino === 0n || expected.dev !== actual.dev || expected.ino !== actual.ino
    || expected.size !== actual.size || expected.mtimeNs !== actual.mtimeNs || expected.ctimeNs !== actual.ctimeNs) {
    throw new PreviewSourceError(sourceChanged);
  }
}

async function readPreviewSource(uri: vscode.Uri, expected: BigIntStats, signal: AbortSignal): Promise<{ readonly text: string; readonly records: number } | undefined> {
  if (signal.aborted) return undefined;
  const unreadable = 'The dropped source could not be read as UTF-8 JSONL. Choose Files to open it directly.';
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let text: string;
  try {
    assertPreviewSource(expected, await lstat(uri.fsPath, { bigint: true }));
    if (signal.aborted) return undefined;
    if (expected.size > BigInt(SOURCE_INTAKE_MAX_BYTES)) throw new PreviewSourceError(sourceOversized);
    const flags = process.platform === 'win32' ? constants.O_RDONLY
      : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    handle = await open(uri.fsPath, flags);
    if (signal.aborted) return undefined;
    assertPreviewSource(expected, await handle.stat({ bigint: true }));
    if (signal.aborted) return undefined;
    const buffer = Buffer.alloc(SOURCE_INTAKE_MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, length);
      if (signal.aborted) return undefined;
      if (result.bytesRead === 0) break;
      length += result.bytesRead;
    }
    if (length > SOURCE_INTAKE_MAX_BYTES) throw new PreviewSourceError(sourceOversized);
    assertPreviewSource(expected, await handle.stat({ bigint: true }));
    if (signal.aborted) return undefined;
    assertPreviewSource(expected, await lstat(uri.fsPath, { bigint: true }));
    if (signal.aborted) return undefined;
    if (BigInt(length) !== expected.size) throw new PreviewSourceError(sourceChanged);
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
  } catch (error) {
    if (signal.aborted) return undefined;
    if (error instanceof PreviewSourceError) throw error;
    throw new Error(unreadable);
  } finally {
    await handle?.close().catch(() => {});
  }
  if (signal.aborted) return undefined;
  const result = checkStudioImportText(text);
  if (!result.ok) {
    throw new Error(result.code === 'empty' || result.code === 'invalid-unicode' ? unreadable : studioImportTextError(result));
  }
  return { text, records: result.records };
}

/** Session-owned bounded preview service; interaction and recovery live in the SPA. */
export class SourcePreviewService implements vscode.Disposable {
  readonly #lifetime = new AbortController();
  #disposal: Promise<void> | undefined;
  public readonly previews: SessionPreviews;
  public constructor(previews = new SessionPreviews()) { this.previews = previews; }

  public async previewText(text: string, signal: AbortSignal): Promise<SessionPreview | undefined> {
    if (signal.aborted || this.#lifetime.signal.aborted) return undefined;
    return this.openPreview(text, validatePastedJsonl(text), signal);
  }

  public async previewUri(uri: vscode.Uri, signal: AbortSignal): Promise<SessionPreview | undefined> {
    const previewSignal = AbortSignal.any([signal, this.#lifetime.signal]);
    if (previewSignal.aborted) return undefined;
    const { uri: canonical, stat } = await resolveLocalSource(uri.toString());
    if (previewSignal.aborted) return undefined;
    if (!stat.isFile() || !hasJsonlExtension(canonical.fsPath)) throw new Error('Choose a JSONL or NDJSON file for a temporary preview.');
    const source = await readPreviewSource(canonical, stat, previewSignal);
    if (source === undefined || previewSignal.aborted) return undefined;
    return this.openPreview(source.text, source.records, previewSignal);
  }

  private async openPreview(text: string, records: number, signal: AbortSignal): Promise<SessionPreview | undefined> {
    const preview = await this.previews.create(text, records, signal);
    if (preview === undefined) return undefined;
    if (signal.aborted || this.#lifetime.signal.aborted) {
      await this.previews.remove(preview.id);
      return undefined;
    }
    try {
      await vscode.commands.executeCommand('vscode.openWith', preview.sourceUri, 'jsonlView.editor');
      return preview;
    } catch {
      await this.previews.remove(preview.id);
      throw new Error('Could not open the temporary preview.');
    }
  }

  public dispose(): Promise<void> {
    if (this.#disposal === undefined) {
      this.#lifetime.abort();
      this.#disposal = this.previews.dispose();
    }
    return this.#disposal;
  }
}
