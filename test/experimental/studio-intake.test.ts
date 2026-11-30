import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { SessionNavigatorService } from '../../src/experimental/session-navigator/session-navigator-service';
import { RevealIntentRegistry } from '../../src/experimental/session-navigator/reveal-intents';
import { runStudioIntake, type StudioIntakeCallbacks, type StudioIntakeSourceActions } from '../../src/experimental/session-navigator/studio-intake';

const host = vi.hoisted(() => ({ picker: vi.fn(), validateUri: vi.fn(), validateText: vi.fn(), lstat: vi.fn(), update: vi.fn() }));
vi.mock('vscode', () => ({
  EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  Uri: { parse: (value: string) => ({ fsPath: value.slice('file:///'.length), toString: () => value }) },
  window: { showOpenDialog: host.picker },
  workspace: { getConfiguration: () => ({ inspect: () => undefined, get: (_key: string, fallback: unknown) => fallback, update: host.update }) },
}));
vi.mock('node:fs/promises', async (importOriginal) => ({ ...await importOriginal<typeof import('node:fs/promises')>(), lstat: host.lstat }));
vi.mock('../../src/experimental/session-navigator/source-intake', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/experimental/session-navigator/source-intake')>(),
  validateLocalSourceUri: host.validateUri,
  validatePastedJsonl: host.validateText,
}));

function uri(value = 'large.jsonl'): vscode.Uri {
  return { fsPath: value, toString: () => `file:///${value}` } as vscode.Uri;
}
function ports(): { callbacks: StudioIntakeCallbacks; actions: StudioIntakeSourceActions } {
  return { callbacks: { openSourceReference: vi.fn(async () => true), importText: vi.fn(async () => true) },
    actions: { authorizeFile: vi.fn(async () => true), chooseFolder: vi.fn(async () => {}) } };
}
beforeEach(() => {
  vi.clearAllMocks();
  host.validateUri.mockImplementation(async () => uri());
  host.lstat.mockResolvedValue({ isFile: () => true, isSymbolicLink: () => false, size: 8 * 1024 * 1024 * 1024 });
});

describe('Studio native intake adapter', () => {
  it('keeps a failed source recheck path out of both Studio intake entry points', async () => {
    const { callbacks, actions } = ports();
    const navigator = new SessionNavigatorService({ globalStorageUri: uri(), globalState: { get: (_key: string, fallback: unknown) => fallback } } as vscode.ExtensionContext, new RevealIntentRegistry());
    const signal = new AbortController().signal;
    const message = { intakeProtocolVersion: 1, type: 'preview-uris', uris: ['file:///large.jsonl'] } as const;
    const filesystemError = new Error('ENOENT: C:/synthetic-private/large.jsonl');
    try {
      host.lstat.mockRejectedValueOnce(filesystemError);
      await expect(runStudioIntake(message, signal, () => true, callbacks, actions)).rejects.toThrow(/^Could not access the selected local file or folder\.$/);
      host.lstat.mockRejectedValueOnce(filesystemError);
      await expect(navigator.handleStudioIntake(message, signal, () => true, callbacks)).rejects.toThrow(/^Could not access the selected local file or folder\.$/);
      expect(callbacks.openSourceReference).not.toHaveBeenCalled();
    } finally {
      navigator.dispose();
    }
  });

  it('passes a large original dropped file to the material owner without a preview read or inferred grant', async () => {
    const { callbacks, actions } = ports();
    const signal = new AbortController().signal;
    const result = await runStudioIntake({ intakeProtocolVersion: 1, type: 'preview-uris', uris: ['file:///large.jsonl'] }, signal, () => true, callbacks, actions);
    expect(result.state).toBe('success');
    expect(callbacks.openSourceReference).toHaveBeenCalledWith(expect.objectContaining({ fsPath: 'large.jsonl' }), 'studio-drop', signal, expect.any(Function));
    expect(actions.authorizeFile).not.toHaveBeenCalled();
    expect(callbacks.importText).not.toHaveBeenCalled();
    expect(host.validateText).not.toHaveBeenCalled();
    expect(host.picker).not.toHaveBeenCalled();
  });

  it('keeps exact pasted whitespace and CRLF bytes in the managed-material callback', async () => {
    const { callbacks, actions } = ports();
    const text = ' {"a":"界"}\r\n{"b":2}\n';
    const signal = new AbortController().signal;
    await runStudioIntake({ intakeProtocolVersion: 1, type: 'import-jsonl', text }, signal, () => true, callbacks, actions);
    expect(host.validateText).toHaveBeenCalledWith(text);
    expect(callbacks.importText).toHaveBeenCalledWith(text, signal, expect.any(Function));
    expect(callbacks.openSourceReference).not.toHaveBeenCalled();
  });

  it('keeps file-picker authorization before source registration and suppresses cancelled picker completion', async () => {
    const { callbacks, actions } = ports();
    host.picker.mockResolvedValue([uri()]);
    const lifetime = new AbortController();
    await runStudioIntake({ intakeProtocolVersion: 1, type: 'pick-files' }, lifetime.signal, () => true, callbacks, actions);
    expect(actions.authorizeFile).toHaveBeenCalledTimes(1);
    expect(callbacks.openSourceReference).toHaveBeenCalledWith(expect.objectContaining({ fsPath: 'large.jsonl' }), 'studio-pick', lifetime.signal, expect.any(Function));
    expect(vi.mocked(actions.authorizeFile).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(callbacks.openSourceReference).mock.invocationCallOrder[0]!);

    vi.mocked(callbacks.openSourceReference).mockClear();
    host.picker.mockImplementation(async () => { lifetime.abort(); return [uri()]; });
    await runStudioIntake({ intakeProtocolVersion: 1, type: 'pick-files' }, lifetime.signal, () => true, callbacks, actions);
    expect(callbacks.openSourceReference).not.toHaveBeenCalled();
  });

  it('does not open a source when currentness is lost during authorization', async () => {
    const { callbacks, actions } = ports();
    let current = true;
    host.picker.mockResolvedValue([uri()]);
    vi.mocked(actions.authorizeFile).mockImplementation(async () => { current = false; return true; });
    const result = await runStudioIntake({ intakeProtocolVersion: 1, type: 'pick-files' }, new AbortController().signal, () => current, callbacks, actions);
    expect(result.state).toBe('idle');
    expect(callbacks.openSourceReference).not.toHaveBeenCalled();
  });

  it('refuses malformed text before any material callback and rejects non-regular files', async () => {
    const { callbacks, actions } = ports();
    host.validateText.mockImplementationOnce(() => { throw new Error('Invalid JSONL.'); });
    await expect(runStudioIntake({ intakeProtocolVersion: 1, type: 'import-jsonl', text: '{' }, new AbortController().signal, () => true, callbacks, actions)).rejects.toThrow('Invalid JSONL.');
    expect(callbacks.importText).not.toHaveBeenCalled();
    host.lstat.mockResolvedValueOnce({ isFile: () => false, isSymbolicLink: () => false });
    const result = await runStudioIntake({ intakeProtocolVersion: 1, type: 'preview-uris', uris: ['file:///large.jsonl'] }, new AbortController().signal, () => true, callbacks, actions);
    expect(result.state).toBe('error');
    expect(callbacks.openSourceReference).not.toHaveBeenCalled();
  });
});

describe('Studio source grant confirmation', () => {
  it.each([
    ['changed during publication recheck', 'unavailable'],
    ['missing during confirmation', 'unavailable'],
    ['ordinary error with the old sentinel text', 'failed'],
    ['cancelled while the source disappeared', 'cancelled'],
  ])('reports %s as %s and releases the in-flight confirmation', async (scenario, outcome) => {
    const navigator = new SessionNavigatorService({ globalStorageUri: uri(), globalState: { get: (_key: string, fallback: unknown) => fallback } } as vscode.ExtensionContext, new RevealIntentRegistry());
    const operation = { version: 1, revision: 1, operationId: 'studio-test-operation', scope: { provider: 'generic', sort: 'activity' } } as const;
    const lifetime = new AbortController();
    try {
      const prepared = await navigator.handleStudioCollections({ ...operation, type: 'add-source', action: 'drop-uri', uris: ['file:///large.jsonl'] }, lifetime.signal, () => true);
      if (prepared.type !== 'source-grant') throw new Error(`Expected a source grant, got ${prepared.type}`);
      const confirm = { ...operation, type: 'source-grant-confirm', providerId: 'generic', grantId: prepared.grant.grantId } as const;
      if (scenario === 'changed during publication recheck') {
        host.validateUri.mockResolvedValueOnce(uri()).mockResolvedValueOnce(uri('moved.jsonl'));
      } else if (scenario === 'ordinary error with the old sentinel text') {
        host.validateUri.mockRejectedValueOnce(new Error('SOURCE_UNAVAILABLE'));
      } else {
        host.lstat.mockImplementationOnce(async () => {
          if (scenario === 'cancelled while the source disappeared') lifetime.abort();
          throw Object.assign(new Error('Source no longer exists'), { code: 'ENOENT' });
        });
      }
      expect(await navigator.handleStudioCollections(confirm, lifetime.signal, () => true)).toMatchObject({ outcome });
      expect(host.update).not.toHaveBeenCalled();
      host.validateUri.mockRejectedValueOnce(new Error('Retry reached source validation'));
      expect(await navigator.handleStudioCollections(confirm, new AbortController().signal, () => true)).toMatchObject({ outcome: 'failed' });
    } finally {
      navigator.dispose();
    }
  });
});
