import { lstat, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  create: vi.fn(), info: vi.fn(), open: vi.fn(), post: vi.fn(), reveal: vi.fn(),
  receive: undefined as undefined | ((message: unknown) => void),
  close: undefined as undefined | (() => void),
  html: '', title: '',
}));
const openSource = vi.hoisted(() => vi.fn<typeof import('node:fs/promises').open>());
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  openSource.mockImplementation(actual.open);
  return { ...actual, open: openSource };
});
function fileUri(path: string): vscode.Uri {
  return { scheme: 'file', authority: '', query: '', fragment: '', fsPath: path, toString: () => pathToFileURL(path).toString() } as vscode.Uri;
}
vi.mock('vscode', () => ({
  Uri: {
    file: (path: string) => fileUri(path),
    parse: (value: string) => {
      const url = new URL(value);
      return { scheme: url.protocol.slice(0, -1), authority: url.host, query: url.search.slice(1), fragment: url.hash.slice(1),
        fsPath: url.protocol === 'file:' && url.host === '' ? fileURLToPath(url) : url.pathname,
        toString: () => value };
    },
  },
  ViewColumn: { Active: -1 },
  window: { createWebviewPanel: host.create, showInformationMessage: host.info },
  env: { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } },
  commands: { executeCommand: host.open },
}));

import { parseSourceIntakeMessage, SOURCE_INTAKE_MAX_BYTES, SourcePreviewService, validateLocalSourceUri, validatePastedJsonl } from '../../src/experimental/session-navigator/source-intake';
import { createIntakeFocusMessage, createIntakeStatusReply, isIntakeFocusMessage, isIntakeMessage, isIntakeStatusReply, validateIntakeMessage } from '../../src/shared/contracts/intake';
import type { SessionPreviews } from '../../src/experimental/session-navigator/session-previews';

let directory: string;
let intake: SourcePreviewService;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'jsonlview-spa-intake-'));
  intake = new SourcePreviewService();
  host.open.mockReset().mockResolvedValue(undefined); host.create.mockClear(); host.info.mockClear();
});
afterEach(async () => { await intake.dispose(); await rm(directory, { recursive: true, force: true }); });

describe('source intake protocol', () => {
  it('owns a bounded, explicitly versioned Host-to-Webview status contract', () => {
    const reply = createIntakeStatusReply('success', 'Opened.', true);
    expect(reply).toEqual({ intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Opened.', clearText: true });
    expect(isIntakeStatusReply(reply)).toBe(true);
    expect(isIntakeStatusReply({ type: 'status', state: 'success', text: 'old host' })).toBe(false);
    expect(isIntakeStatusReply({ ...reply, intakeProtocolVersion: 2 })).toBe(false);
    expect(isIntakeStatusReply({ ...reply, state: 'other' })).toBe(false);
    expect(isIntakeStatusReply({ ...reply, text: 'x'.repeat(4_097) })).toBe(false);
    expect(createIntakeStatusReply('error', 'x'.repeat(4_097)).text).toHaveLength(4_096);
    expect(isIntakeStatusReply({ ...reply, extra: true })).toBe(false);
    const focus = createIntakeFocusMessage();
    expect(focus).toEqual({ intakeProtocolVersion: 1, type: 'focus' });
    expect(isIntakeFocusMessage(focus)).toBe(true);
    expect(isIntakeFocusMessage({ ...focus, extra: true })).toBe(false);
    expect(isIntakeFocusMessage({ ...focus, intakeProtocolVersion: 2 })).toBe(false);
  });

  it('requires an explicit supported intake version', () => {
    expect(parseSourceIntakeMessage({ intakeProtocolVersion: 1, type: 'import-jsonl', text: '{"ok":true}' }))
      .toEqual({ intakeProtocolVersion: 1, type: 'import-jsonl', text: '{"ok":true}' });
    expect(() => parseSourceIntakeMessage({ type: 'import-jsonl', text: '{"ok":true}' })).toThrow();
    expect(() => parseSourceIntakeMessage({ intakeProtocolVersion: 2, type: 'import-jsonl', text: '{"ok":true}' })).toThrow();
    expect(() => parseSourceIntakeMessage({ intakeProtocolVersion: 2, type: 'webview-diagnostic', name: 'Error', message: 'x' })).toThrow();
  });

  it('accepts only one bounded URI in the versioned preview request', () => {
    const valid = { intakeProtocolVersion: 1, type: 'preview-uris', uris: ['file:///tmp/source.jsonl'] };
    expect(parseSourceIntakeMessage(valid)).toEqual(valid);
    expect(isIntakeMessage(valid)).toBe(true);
    expect(validateIntakeMessage(valid)).toEqual({ ok: true, message: valid });
    expect(validateIntakeMessage({ intakeProtocolVersion: 2, type: 'import-jsonl', text: '{}' })).toEqual({ ok: false, error: 'unsupported-version' });
    expect(validateIntakeMessage({ intakeProtocolVersion: 1, type: 'import-jsonl', text: 'x'.repeat(SOURCE_INTAKE_MAX_BYTES + 1) })).toEqual({ ok: false, error: 'oversized' });
    expect(validateIntakeMessage({ intakeProtocolVersion: 1, type: 'pick-files' })).toEqual({ ok: false, error: 'invalid' });
    expect(isIntakeMessage({ ...valid, uris: [] })).toBe(false);
    expect(isIntakeMessage({ ...valid, uris: ['file:///a.jsonl', 'file:///b.jsonl'] })).toBe(false);
    expect(isIntakeMessage({ ...valid, uris: ['x'.repeat(8_193)] })).toBe(false);
    expect(() => parseSourceIntakeMessage({ ...valid, uris: ['file:///a.jsonl', 'file:///b.jsonl'] })).toThrow();
    expect(() => parseSourceIntakeMessage({ ...valid, intakeProtocolVersion: 2 })).toThrow();
  });

});
describe('bounded paste validation', () => {
  it('accepts bounded diagnostics without accepting source content', () => {
    expect(parseSourceIntakeMessage({ intakeProtocolVersion: 1, type: 'webview-diagnostic', name: 'InvalidStateError', message: 'The object is in an invalid state.' })).toEqual({
      intakeProtocolVersion: 1, type: 'webview-diagnostic', name: 'InvalidStateError', message: 'The object is in an invalid state.',
    });
    expect(() => parseSourceIntakeMessage({ intakeProtocolVersion: 1, type: 'webview-diagnostic', name: 'Error', message: 'x'.repeat(513) })).toThrow();
    expect(() => parseSourceIntakeMessage({ type: 'authorize-agent', provider: 'codex' })).toThrow();
    expect(() => parseSourceIntakeMessage({ type: 'connect-agent' })).toThrow();
    expect(() => parseSourceIntakeMessage({ type: 'pick-files' })).toThrow();
  });

  it('accepts JSON values and CRLF without changing record content', () => {
    expect(validatePastedJsonl('{"event":"started"}\r\n[1,2]\r\nnull\r\n')).toBe(3);
    expect(validatePastedJsonl('"<script>never run</script>"')).toBe(1);
    expect(validatePastedJsonl(Array(10_000).fill('{}').join('\n'))).toBe(10_000);
  });

  it('rejects malformed, blank, BOM, invalid Unicode, oversized and too many records', () => {
    expect(() => validatePastedJsonl('')).toThrow('at least one');
    expect(() => validatePastedJsonl('{}\n\n{}')).toThrow('Line 2 is blank');
    expect(() => validatePastedJsonl('{}\n{"unfinished"}')).toThrow('Line 2 is not valid JSON');
    expect(() => validatePastedJsonl('\uFEFF{}')).toThrow('Line 1 is not valid JSON');
    expect(() => validatePastedJsonl('"\uD800"')).toThrow('valid Unicode');
    expect(() => validatePastedJsonl(JSON.stringify('文'.repeat(350_000)))).toThrow('1 MiB');
    expect(() => validatePastedJsonl(' '.repeat(SOURCE_INTAKE_MAX_BYTES + 1))).toThrow('1 MiB');
    expect(() => validatePastedJsonl(Array(10_001).fill('{}').join('\n'))).toThrow('10,000');
  });

  it('checks local file and folder reality while rejecting remote, command, missing and linked paths', async () => {
    const file = join(directory, 'source.jsonl');
    await writeFile(file, '{}\n');
    expect((await validateLocalSourceUri(pathToFileURL(file).toString())).fsPath).toBe(file);
    expect((await validateLocalSourceUri(pathToFileURL(directory).toString())).fsPath).toBe(directory);
    for (const uri of ['https://example.com/log.jsonl', 'command:workbench.action.closeWindow',
      'file://remote-host/share/log.jsonl', pathToFileURL(file).toString() + '?read=1', pathToFileURL(file).toString() + '#L1',
      pathToFileURL(join(directory, 'missing.jsonl')).toString()]) {
      await expect(validateLocalSourceUri(uri)).rejects.toThrow();
    }
    const junction = join(directory, 'link');
    await symlink(directory, junction, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(validateLocalSourceUri(pathToFileURL(junction).toString())).rejects.toThrow('symbolic link');
  });
});

describe('headless SPA preview owner', () => {
  it('validates and opens exact Unicode/CRLF text without native panels or business prompts', async () => {
    const text = '{"synthetic":"文😀"}\r\nnull\r\n';
    const preview = await intake.previewText(text, new AbortController().signal);
    expect(await readFile(preview!.sourceUri.fsPath, 'utf8')).toBe(text);
    expect(preview?.recordCount).toBe(2);
    expect(host.open).toHaveBeenCalledWith('vscode.openWith', preview!.sourceUri, 'jsonlView.editor');
    expect(host.create).not.toHaveBeenCalled(); expect(host.info).not.toHaveBeenCalled();
    await expect(intake.previewText('not json', new AbortController().signal)).rejects.toThrow('Line 1');
  });

  it('opens one bounded JSONL source and rejects remote/non-JSONL/oversized/invalid text before opening', async () => {
    const source = join(directory, 'source.jsonl'); await writeFile(source, '{}\n');
    const preview = await intake.previewUri(fileUri(source), new AbortController().signal);
    expect(await readFile(preview!.sourceUri.fsPath, 'utf8')).toBe('{}\n');
    for (const [name, text] of [['source.txt', '{}'], ['oversized.jsonl', ' '.repeat(SOURCE_INTAKE_MAX_BYTES + 1)], ['invalid.jsonl', 'broken']] as const) {
      const path = join(directory, name); await writeFile(path, text);
      await expect(intake.previewUri(fileUri(path), new AbortController().signal)).rejects.toThrow();
    }
    await expect(intake.previewUri(vscode.Uri.parse('https://example.com/source.jsonl'), new AbortController().signal)).rejects.toThrow();
    await expect(intake.previewUri(fileUri(join(directory, 'disappeared-private-file.jsonl')), new AbortController().signal))
      .rejects.toMatchObject({ code: 'ENOENT', message: 'Could not access the selected local file or folder.' });
    expect(host.open).toHaveBeenCalledTimes(1);
  });

  it.each(['preview', 'Line '])('masks read errors containing %j', async pattern => {
    const source = join(directory, 'source.jsonl');
    await writeFile(source, '{}');
    const stat = vi.fn().mockResolvedValue(await lstat(source, { bigint: true }));
    const close = vi.fn().mockRejectedValue(new Error('Synthetic close failure'));
    const read = vi.fn().mockRejectedValue(new Error(`${pattern} synthetic filesystem detail`));
    openSource.mockResolvedValueOnce({ stat, read, close } as unknown as Awaited<ReturnType<typeof openSource>>);
    await expect(intake.previewUri(fileUri(source), new AbortController().signal)).rejects.toThrow(
      'The dropped source could not be read as UTF-8 JSONL. Choose Files to open it directly.',
    );
    expect(read).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(host.open).not.toHaveBeenCalled();
  });

  it.each([
    [Buffer.from([0xff]), 'The dropped source could not be read as UTF-8 JSONL.'],
    ['', 'The dropped source could not be read as UTF-8 JSONL.'],
    ['{}\nbroken', 'Line 2 is not valid JSON.'],
    ['{}\n\n{}', 'Line 2 is blank.'],
    ['{}\n'.repeat(10_001), 'JSONL preview is limited to 10,000 records.'],
    [' '.repeat(SOURCE_INTAKE_MAX_BYTES + 1), 'Dropped previews are limited to 1 MiB.'],
  ] as const)('preserves the expected dropped-source diagnostic %#', async (contents, message) => {
    const source = join(directory, 'source.jsonl');
    await writeFile(source, contents);
    await expect(intake.previewUri(fileUri(source), new AbortController().signal)).rejects.toThrow(message);
    expect(host.open).not.toHaveBeenCalled();
  });

  it.each(['request', 'owner'] as const)('stops reading on %s cancellation and closes the handle', async cancelledBy => {
    const source = join(directory, 'source.jsonl');
    await writeFile(source, '{}');
    const controller = new AbortController();
    const stat = vi.fn().mockResolvedValue(await lstat(source, { bigint: true }));
    const close = vi.fn().mockResolvedValue(undefined);
    const read = vi.fn().mockImplementationOnce(async (buffer: Buffer) => {
      buffer[0] = 0xff;
      if (cancelledBy === 'request') controller.abort();
      else await intake.dispose();
      return { bytesRead: 1 };
    }).mockResolvedValue({ bytesRead: 0 });
    openSource.mockResolvedValueOnce({ stat, read, close } as unknown as Awaited<ReturnType<typeof openSource>>);

    await expect(intake.previewUri(fileUri(source), controller.signal)).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(host.open).not.toHaveBeenCalled();
  });

  it.each(['before read', 'after read'] as const)('rejects changed handle metadata %s', async stage => {
    const source = join(directory, 'source.jsonl');
    await writeFile(source, '{}');
    const approved = await lstat(source, { bigint: true });
    const stat = vi.fn().mockResolvedValue({ ...approved, isFile: () => true, mtimeNs: approved.mtimeNs + 1n });
    if (stage === 'after read') stat.mockResolvedValueOnce(approved);
    const read = vi.fn().mockResolvedValueOnce({ bytesRead: 2 }).mockResolvedValueOnce({ bytesRead: 0 });
    const close = vi.fn().mockResolvedValue(undefined);
    openSource.mockResolvedValueOnce({ stat, read, close } as unknown as Awaited<ReturnType<typeof openSource>>);

    await expect(intake.previewUri(fileUri(source), new AbortController().signal)).rejects.toThrow(
      'The source changed during preview. Choose the file again.',
    );
    expect(read).toHaveBeenCalledTimes(stage === 'before read' ? 0 : 2);
    expect(close).toHaveBeenCalledOnce();
    expect(intake.previews.list()).toEqual([]);
    expect(host.open).not.toHaveBeenCalled();
  });

  it('rejects a file over the byte limit before opening the source', async () => {
    const source = join(directory, 'source.jsonl');
    await writeFile(source, Buffer.alloc(SOURCE_INTAKE_MAX_BYTES + 1, 0x20));
    const openCount = openSource.mock.calls.length;

    await expect(intake.previewUri(fileUri(source), new AbortController().signal)).rejects.toThrow(
      'Dropped previews are limited to 1 MiB. Choose Files to open a larger source.',
    );
    expect(openSource).toHaveBeenCalledTimes(openCount);
    expect(intake.previews.list()).toEqual([]);
    expect(host.open).not.toHaveBeenCalled();
  });

  it('cancels a just-created preview before opening and drains cleanup idempotently', async () => {
    const controller = new AbortController(); const id = 'cancelled-preview';
    const previews = { create: vi.fn(async () => { controller.abort(); return { id, sourceUri: fileUri(join(directory, 'cancelled.jsonl')) }; }),
      remove: vi.fn(async () => {}), dispose: vi.fn(async () => {}) } as unknown as SessionPreviews;
    const owner = new SourcePreviewService(previews);
    expect(await owner.previewText('{}', controller.signal)).toBeUndefined();
    expect(previews.remove).toHaveBeenCalledWith(id); expect(host.open).not.toHaveBeenCalled();
    await owner.dispose(); await owner.dispose(); expect(previews.dispose).toHaveBeenCalledOnce();
  });

  it('removes a preview when editor open fails, preserving its owned cleanup boundary', async () => {
    host.open.mockRejectedValueOnce(new Error('synthetic open failure'));
    await expect(intake.previewText('{}', new AbortController().signal)).rejects.toThrow('Could not open');
    expect(intake.previews.list()).toEqual([]);
  });

  it('preserves replaced or externally edited preview files during cleanup', async () => {
    const first = (await intake.previewText('{}', new AbortController().signal))!;
    const replacement = first.sourceUri.fsPath;
    await rename(replacement, replacement + '.original'); await writeFile(replacement, 'replacement');
    const second = (await intake.previewText('{}', new AbortController().signal))!;
    await writeFile(second.sourceUri.fsPath, 'external edit');
    await intake.dispose();
    expect(await readFile(replacement, 'utf8')).toBe('replacement');
    expect(await readFile(second.sourceUri.fsPath, 'utf8')).toBe('external edit');
    await rm(dirname(replacement), { recursive: true, force: true });
  });
});
