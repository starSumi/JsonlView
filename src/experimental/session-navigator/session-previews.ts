import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as vscode from 'vscode';
import type { TemporaryPreviewStatus } from '@shared/types';

export const MAX_SESSION_PREVIEWS = 20;
const MAX_BYTES = 1_048_576;
const MAX_DEFAULT_FILENAME_LENGTH = 120;
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/gu;
const RESERVED_FILENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
interface NodeIdentity { readonly dev: number; readonly ino: number }
interface FileIdentity extends NodeIdentity { readonly size: number; readonly mtimeMs: number }
interface SaveDestination { readonly uri: vscode.Uri; readonly parent: string; readonly parentIdentity: NodeIdentity }
export interface SessionPreview {
  readonly id: string;
  readonly createdAt: number;
  readonly recordCount: number;
  readonly sizeBytes: number;
  readonly sourceUri: vscode.Uri;
  /** Saved means a permanent copy exists; sourceUri is still temporary. */
  readonly status: 'temporary' | 'saving' | 'saved';
  readonly savedUri?: vscode.Uri;
}
export type PreviewSaveOutcome = 'cancelled' | 'failed' | 'saved' | 'saved-open-failed';
export type CompletedPreviewSaveOutcome = Extract<PreviewSaveOutcome, 'saved' | 'saved-open-failed'>;
interface OwnedPreview { metadata: SessionPreview; identity: FileIdentity; saving?: Promise<PreviewSaveOutcome> }
const sameNode = (current: NodeIdentity, expected: NodeIdentity): boolean => current.dev === expected.dev && current.ino === expected.ino;
const matchesFile = (current: Stats, expected: FileIdentity): boolean => current.isFile() && !current.isSymbolicLink() && sameNode(current, expected) && current.size === expected.size && current.mtimeMs === expected.mtimeMs;
const pathKey = (path: string): string => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);

async function readCanonicalDirectory(path: string): Promise<NodeIdentity> {
  if (pathKey(await realpath(path)) !== pathKey(path)) throw new Error('directory changed');
  const current = await lstat(path);
  if (!current.isDirectory() || current.isSymbolicLink()) throw new Error('invalid directory');
  return { dev: current.dev, ino: current.ino };
}

async function assertDestinationParent(destination: SaveDestination): Promise<void> {
  if (!sameNode(await readCanonicalDirectory(destination.parent), destination.parentIdentity)) throw new Error('destination parent changed');
}

/** Derive a bounded, portable filename for a temporary preview Save As dialog. */
export function derivePreviewFilename(sourceUri: vscode.Uri, previewId = ''): string {
  const identity = previewId.replace(/[^a-z0-9_-]/giu, '').slice(0, 16);
  const fallback = `jsonlview-preview${identity === '' ? '' : '-' + identity}.jsonl`;
  const raw = basename(sourceUri.fsPath).trim();
  if (raw === '') return fallback;
  const sanitized = raw.replace(INVALID_FILENAME_CHARS, '-').replace(/[ .]+$/u, '').trim();
  if (sanitized === '' || sanitized === '.' || sanitized === '..' || RESERVED_FILENAME.test(sanitized)) return fallback;
  const extensionMatch = sanitized.match(/(\.jsonl|\.ndjson)$/iu);
  const extension = extensionMatch?.[1] ?? '.jsonl';
  const stem = (extensionMatch === null ? sanitized.replace(/\.[^.]*$/u, '') : sanitized.slice(0, -extension.length)).replace(/[ .]+$/u, '');
  const boundedStem = stem.slice(0, Math.max(1, MAX_DEFAULT_FILENAME_LENGTH - extension.length)).replace(/[ .]+$/u, '');
  return boundedStem === '' ? fallback : boundedStem + extension;
}

export type PreviewOpenHook = (uri: vscode.Uri) => ((opened: boolean) => void) | undefined;
/** In-memory metadata and exact ownership for this extension-host session only. */
export class SessionPreviews implements vscode.Disposable {
  readonly #items = new Map<string, OwnedPreview>();
  readonly #listeners = new Set<() => void>();
  readonly #savedListeners = new Set<(uri: vscode.Uri, outcome: CompletedPreviewSaveOutcome) => void>();
  readonly #lifetime = new AbortController();
  #directory: string | undefined;
  #directoryIdentity: NodeIdentity | undefined;
  #creating: Promise<unknown> = Promise.resolve();
  #disposal: Promise<void> | undefined;

  public onDidChange(listener: () => void): vscode.Disposable {
    this.#listeners.add(listener);
    return { dispose: () => { this.#listeners.delete(listener); } };
  }
  /** Fires once after the verified copy's open attempt settles; the listener owns follow-up UI. */
  public onDidSave(listener: (uri: vscode.Uri, outcome: CompletedPreviewSaveOutcome) => void): vscode.Disposable {
    this.#savedListeners.add(listener);
    return { dispose: () => { this.#savedListeners.delete(listener); } };
  }
  public list(): readonly SessionPreview[] { return [...this.#items.values()].map((item) => item.metadata); }
  public get(uri: vscode.Uri): SessionPreview | undefined { return this.find(uri)?.metadata; }
  public status(uri: vscode.Uri): TemporaryPreviewStatus | undefined {
    const item = this.get(uri);
    return item === undefined ? undefined : { status: item.status, recordCount: item.recordCount, sizeBytes: item.sizeBytes, savedCopy: item.savedUri !== undefined };
  }
  private find(uri: vscode.Uri): OwnedPreview | undefined {
    return [...this.#items.values()].find((item) => item.metadata.sourceUri.toString() === uri.toString());
  }
  private emit(): void { for (const listener of this.#listeners) { try { listener(); } catch { /* An observer cannot change ownership. */ } } }
  private update(item: OwnedPreview, patch: Partial<SessionPreview>): void {
    item.metadata = Object.freeze({ ...item.metadata, ...patch }); this.emit();
  }

  public create(text: string, recordCount: number, signal: AbortSignal): Promise<SessionPreview | undefined> {
    const operation = this.#creating.then(async () => {
      if (signal.aborted || this.#lifetime.signal.aborted) return undefined;
      if (this.#items.size >= MAX_SESSION_PREVIEWS) throw new Error('This session already has 20 previews. Save As keeps a permanent copy; existing previews remain available until this VS Code session ends.');
      if (!Number.isSafeInteger(recordCount) || recordCount < 1 || recordCount > 10_000 || Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('The preview exceeds the paste limits.');
      if (this.#directory === undefined) {
        this.#directory = await mkdtemp(join(tmpdir(), 'jsonlview-intake-'));
        this.#directoryIdentity = await lstat(this.#directory);
      }
      if (!await this.ownsDirectory()) throw new Error('The temporary preview directory is no longer available.');
      const id = randomUUID();
      const sourceUri = vscode.Uri.file(join(this.#directory, 'preview-' + id + '.jsonl'));
      let handle: FileHandle | undefined;
      let item: OwnedPreview | undefined;
      try {
        handle = await open(sourceUri.fsPath, 'wx', 0o600);
        item = { identity: await handle.stat(), metadata: Object.freeze({ id, createdAt: Date.now(), recordCount, sizeBytes: Buffer.byteLength(text, 'utf8'), sourceUri, status: 'temporary' }) };
        this.#items.set(id, item);
        await handle.writeFile(text, { encoding: 'utf8' });
        item.identity = await handle.stat();
        await handle.close(); handle = undefined;
        if (signal.aborted || this.#lifetime.signal.aborted) { await this.remove(id); return undefined; }
        this.emit(); return item.metadata;
      } catch {
        if (handle !== undefined) {
          if (item !== undefined) item.identity = await handle.stat().catch(() => item!.identity);
          await handle.close().catch(() => {});
        }
        if (item !== undefined) await this.remove(id);
        throw new Error('Could not create the temporary preview.');
      }
    });
    this.#creating = operation.catch(() => {});
    return operation;
  }

  public async reopen(id: string, beforeOpen?: PreviewOpenHook, isCurrent: () => boolean = () => true): Promise<boolean> {
    const item = this.#items.get(id);
    if (item === undefined || this.#lifetime.signal.aborted) return false;
    let finish: ReturnType<PreviewOpenHook>;
    try {
      await this.readOwned(item);
      if (this.#lifetime.signal.aborted || !isCurrent()) return false;
      finish = beforeOpen?.(item.metadata.sourceUri);
      await vscode.commands.executeCommand('vscode.openWith', item.metadata.sourceUri, 'jsonlView.editor');
      finish?.(true);
      return true;
    } catch { finish?.(false); return false; }
  }

  public saveAs(uri: vscode.Uri, isCurrent: () => boolean = () => true, beforeOpen?: PreviewOpenHook): Promise<PreviewSaveOutcome> {
    const item = this.find(uri);
    if (item === undefined || this.#lifetime.signal.aborted || !isCurrent()) return Promise.resolve('cancelled');
    if (item.saving !== undefined) return item.saving;
    const previous = item.metadata.status;
    let complete!: (outcome: PreviewSaveOutcome) => void;
    const operation = new Promise<PreviewSaveOutcome>((resolve) => { complete = resolve; }).finally(() => {
      delete item.saving;
      if (item.metadata.status === 'saving') this.update(item, { status: previous });
    });
    item.saving = operation;
    this.update(item, { status: 'saving' });
    void this.save(item, isCurrent, beforeOpen).then(complete, () => complete('failed'));
    return operation;
  }

  private async chooseDestination(item: OwnedPreview): Promise<vscode.Uri | undefined> {
    const signal = this.#lifetime.signal;
    if (signal.aborted) return undefined;
    const filename = derivePreviewFilename(item.metadata.sourceUri, item.metadata.id);
    const directory = this.#directory === undefined ? tmpdir() : dirname(this.#directory);
    const dialog = Promise.resolve(vscode.window.showSaveDialog({
      title: 'Save temporary preview as',
      saveLabel: 'Save As',
      defaultUri: vscode.Uri.file(join(directory, filename)),
      filters: { 'JSONL / NDJSON': ['jsonl', 'ndjson'] },
    }));
    return new Promise((complete, reject) => {
      const aborted = (): void => complete(undefined);
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      void dialog.then((value) => { signal.removeEventListener('abort', aborted); complete(value); }, (error: unknown) => { signal.removeEventListener('abort', aborted); reject(error); });
    });
  }

  private async resolveValidatedDestination(item: OwnedPreview, destination: vscode.Uri): Promise<SaveDestination> {
    if (destination.scheme !== 'file' || destination.authority !== '' || destination.query !== '' || destination.fragment !== '' || !isAbsolute(destination.fsPath) || /^[\\/]{2}/u.test(destination.fsPath)) throw new Error('invalid target');
    const parent = await realpath(dirname(destination.fsPath));
    const targetPath = join(parent, basename(destination.fsPath));
    if (/^[\\/]{2}/u.test(parent) || pathKey(dirname(targetPath)) !== pathKey(parent) || pathKey(targetPath) === pathKey(item.metadata.sourceUri.fsPath)) throw new Error('invalid target');
    if (this.#directory !== undefined) {
      const within = relative(pathKey(this.#directory), pathKey(targetPath));
      if (within === '' || (within !== '..' && !within.startsWith('..' + sep) && !isAbsolute(within))) throw new Error('temporary target');
    }
    return { uri: vscode.Uri.file(targetPath), parent, parentIdentity: await readCanonicalDirectory(parent) };
  }

  private async save(item: OwnedPreview, isCurrent: () => boolean, beforeOpen?: PreviewOpenHook): Promise<PreviewSaveOutcome> {
    let destination: vscode.Uri;
    try {
      const selected = await this.chooseDestination(item);
      if (selected === undefined || this.#lifetime.signal.aborted || !isCurrent()) return 'cancelled';
      const target = await this.resolveValidatedDestination(item, selected);
      if (this.#lifetime.signal.aborted || !isCurrent()) return 'cancelled';
      const bytes = await this.readOwned(item);
      if (this.#lifetime.signal.aborted || !isCurrent()) return 'cancelled';
      await assertDestinationParent(target);
      if (this.#lifetime.signal.aborted || !isCurrent()) return 'cancelled';
      // From this point, finish the write even if a tab closes. Cleanup drains it.
      await this.writeExclusive(target, bytes);
      destination = target.uri;
      this.update(item, { status: 'saved', savedUri: destination });
    } catch {
      return 'failed';
    }
    if (!this.#lifetime.signal.aborted && isCurrent()) {
      let finish: ReturnType<PreviewOpenHook>;
      try {
        finish = beforeOpen?.(destination);
        const opening = Promise.resolve(vscode.commands.executeCommand('vscode.openWith', destination, 'jsonlView.editor')).then(
          () => { finish?.(true); return true; }, () => { finish?.(false); return false; });
        const signal = this.#lifetime.signal;
        const opened = await new Promise<boolean | undefined>((complete) => {
          const aborted = (): void => complete(undefined);
          signal.addEventListener('abort', aborted, { once: true });
          if (signal.aborted) aborted();
          void opening.then((value) => { signal.removeEventListener('abort', aborted); complete(value); });
        });
        if (opened === false) throw new Error('open failed');
      }
      catch {
        finish?.(false);
        if (!this.#lifetime.signal.aborted && isCurrent()) {
          this.publishSaved(destination, 'saved-open-failed');
        }
        return 'saved-open-failed';
      }
    }
    if (!this.#lifetime.signal.aborted && isCurrent()) this.publishSaved(destination, 'saved');
    return 'saved';
  }

  private publishSaved(uri: vscode.Uri, outcome: CompletedPreviewSaveOutcome): void {
    for (const listener of this.#savedListeners) {
      try { listener(uri, outcome); } catch { /* A follow-up action cannot change a verified save. */ }
    }
  }

  private async readOwned(item: OwnedPreview): Promise<Buffer> {
    if (!await this.ownsDirectory()) throw new Error('unavailable');
    const path = item.metadata.sourceUri.fsPath;
    if (!matchesFile(await lstat(path), item.identity)) throw new Error('changed');
    const handle = await open(path, 'r');
    try {
      if (!matchesFile(await handle.stat(), item.identity)) throw new Error('changed');
      const buffer = Buffer.alloc(item.metadata.sizeBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      const bytes = buffer.subarray(0, length);
      if (bytes.length !== item.metadata.sizeBytes || !matchesFile(await handle.stat(), item.identity) || !await this.ownsDirectory() || !matchesFile(await lstat(path), item.identity)) throw new Error('changed');
      return bytes;
    } finally { await handle.close(); }
  }

  private async writeExclusive(destination: SaveDestination, bytes: Buffer): Promise<void> {
    const path = destination.uri.fsPath;
    const handle = await open(path, 'wx+', 0o600);
    try {
      const created = await handle.stat();
      if (!created.isFile() || created.size !== 0) throw new Error('invalid new file');
      await assertDestinationParent(destination);
      if (!matchesFile(await lstat(path), created)) throw new Error('destination changed');
      await handle.writeFile(bytes);
      await handle.sync();
      const owned = await handle.stat();
      const check = Buffer.alloc(bytes.length);
      let length = 0;
      while (length < check.length) {
        const { bytesRead } = await handle.read(check, length, check.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length !== bytes.length || owned.size !== bytes.length || !check.equals(bytes) || !matchesFile(await handle.stat(), owned)) throw new Error('write verification failed');
      await assertDestinationParent(destination);
      if (!matchesFile(await lstat(path), owned)) throw new Error('write verification failed');
    } finally {
      await handle.close().catch(() => {});
    }
  }

  public async remove(id: string): Promise<void> {
    const item = this.#items.get(id);
    if (item === undefined || !await this.ownsDirectory()) return;
    try {
      if (!matchesFile(await lstat(item.metadata.sourceUri.fsPath), item.identity)) return;
      await unlink(item.metadata.sourceUri.fsPath); this.#items.delete(id); this.emit();
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { this.#items.delete(id); this.emit(); } }
  }
  private async ownsDirectory(): Promise<boolean> {
    if (this.#directory === undefined || this.#directoryIdentity === undefined) return false;
    try {
      return sameNode(await readCanonicalDirectory(this.#directory), this.#directoryIdentity);
    } catch { return false; }
  }
  public dispose(): Promise<void> {
    if (this.#disposal !== undefined) return this.#disposal;
    this.#lifetime.abort();
    this.#disposal = (async () => {
      await this.#creating;
      await Promise.allSettled([...this.#items.values()].flatMap((item) => item.saving === undefined ? [] : [item.saving]));
      for (const id of this.#items.keys()) await this.remove(id);
      if (await this.ownsDirectory()) { try { await rmdir(this.#directory!); } catch { /* Non-recursive, best effort only. */ } }
      this.#listeners.clear();
      this.#savedListeners.clear();
    })();
    return this.#disposal;
  }
}
