import { describe, expect, it, vi } from 'vitest';
import type { DocumentSummary, ExtensionMessage } from '../../src/shared/types';
import { PROTOCOL_VERSION } from '../../src/shared/types';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import { createInitialState, workspaceReducer, type WorkspaceState } from '../../src/webview/state';
import { acceptedWaterfallScope } from '../../src/webview/features/record-query/accepted-page';
import { DocumentController } from '../../src/extension/document-controller';
import { IntegratedJsonlSession } from '../../src/extension/integrated-session/integrated-session';

vi.mock('vscode', () => {
  const disposable = () => ({ dispose() {} });
  return {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    RelativePattern: class {},
    window: { tabGroups: { activeTabGroup: { activeTab: undefined, viewColumn: 1 },
      onDidChangeTabs: disposable, onDidChangeTabGroups: disposable,
    } },
    workspace: {
      getConfiguration: () => ({
        get: (_key: string, fallback: unknown) => fallback,
        inspect: () => undefined,
      }),
      createFileSystemWatcher: () => ({ dispose() {},
        onDidChange: disposable, onDidCreate: disposable, onDidDelete: disposable }),
    },
  };
});

import { JsonlViewDocument, JsonlViewProvider } from '../../src/extension/extension';

describe('document profile publication', () => {
  it.each([
    ['native', 'codex-rollout'], ['studio', 'codex-rollout'],
    ['native', 'generic'], ['studio', 'generic'],
  ] as const)('publishes the deferred profile owner before progress for %s with next profile %s', async (surface, nextProfileId) => {
    let selected: DocumentSummary = {
      snapshot: { documentId: 'document', generation: 'generation', epoch: 0,
        uri: 'file:///synthetic.jsonl', scheme: 'file', sizeBytes: '3', mtimeMs: 0,
        prefixFingerprint: 'synthetic', observedAt: '2026-01-01T00:00:00Z' },
      profileId: 'generic', profileVersion: '1', profileEpoch: 1, profileSuggestions: [],
      indexedBytes: '3', indexedRecords: '1', indexingComplete: true, validRecords: '1', problemRecords: '0',
    };
    let progress: ((summary: DocumentSummary) => void | Promise<void>) | undefined;
    const session = { getSummary: () => selected, getProfileColumns: () => [],
      onProgress: (listener: typeof progress) => { progress = listener; return () => {}; },
      onFollowMode: () => () => {}, dispose: async () => {},
    };
    const Constructor = JsonlViewDocument as unknown as { new(uri: unknown, port: unknown): JsonlViewDocument };
    const document = new Constructor({ fsPath: '/synthetic.jsonl' }, session);
    let state = createInitialState();
    const client = new VsCodeMessageClient({ postMessage() {} },
      { documentId: 'document', generation: 'generation', epoch: 0 });
    const receive = (message: ExtensionMessage) => {
      const accepted = client.accept(message);
      if (accepted) state = workspaceReducer(state, { type: 'MESSAGE_RECEIVED', message: accepted });
    };
    const ready = client.send('READY', {});
    receive({ protocolVersion: 1, type: 'OPENED', direction: 'host-to-webview', delivery: 'reply',
      documentId: 'document', generation: 'generation', epoch: 0, requestId: ready.id, payload: selected });
    const rows = client.send('GET_ROWS', { limit: 20 });
    receive({ protocolVersion: 1, type: 'ROWS', direction: 'host-to-webview', delivery: 'reply',
      documentId: 'document', generation: 'generation', epoch: 0, requestId: rows.id, payload: {
        columns: [], rows: [{ ref: { generation: 'generation', ordinal: '0', byteStart: '0', byteEndExclusive: '2',
          contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: 'synthetic' }],
        anchorOrdinal: '0', hasBefore: false, hasAfter: false, indexedRecords: '1', totalRecords: '1',
      } });
    const initialRows = state.rows;
    expect(acceptedWaterfallScope(state, 'reader')?.profileEpoch).toBe(1);
    const delivered: ExtensionMessage[] = [];
    const publishedProfiles: Array<{ id: string | undefined; epoch: number | undefined }> = [];
    const channel = { postMessage: async (message: ExtensionMessage) => {
      delivered.push(message); receive(message);
      if (message.type === 'PROFILE_CHANGED') publishedProfiles.push({ id: state.summary?.profileId, epoch: state.summary?.profileEpoch });
      return true;
    } };
    const registration = surface === 'studio' ? document.addMessageChannel(channel) : document.addPanel({ webview: channel } as never);
    try {
      selected = { ...selected, profileId: nextProfileId, profileEpoch: 2 };
      if (!progress) throw new Error('Document did not register its progress owner');
      await progress(selected);
      // The real reducer must accept the new profile before the full summary.
      // Publishing just INDEX_PROGRESS strands an already accepted first page.
      expect(delivered.map(message => message.type)).toEqual(['PROFILE_CHANGED', 'INDEX_PROGRESS']);
      expect(publishedProfiles).toEqual([{ id: nextProfileId, epoch: 2 }]);
      expect(delivered[0]).toMatchObject({ payload: { profileId: nextProfileId, profileVersion: '1', profileEpoch: 2 } });
      expect(state.rows).toBe(initialRows);
      expect(state.acceptedRowsRevision).toBe(1);
      expect(acceptedWaterfallScope(state, 'reader')).toBeUndefined();
      delivered.length = 0;
      await progress(selected);
      expect(delivered.map(message => message.type)).toEqual(['INDEX_PROGRESS']);
    } finally {
      registration.dispose(); document.dispose();
    }
  });

  it.each([undefined, 1] as const)('does not publish a captured background summary after an explicit profile wins during delivery (initial profile epoch %s)', async initialProfileEpoch => {
    let selected: DocumentSummary = {
      snapshot: { documentId: 'document', generation: 'generation', epoch: 1,
        uri: 'file:///fixture.jsonl', scheme: 'file', sizeBytes: '10', mtimeMs: 0,
        prefixFingerprint: 'fixture', observedAt: '2026-01-01T00:00:00Z' },
      profileId: 'codex', profileVersion: '1', profileSuggestions: [],
      ...(initialProfileEpoch === undefined ? {} : { profileEpoch: initialProfileEpoch }),
      indexedBytes: '10', indexedRecords: '1', indexingComplete: true, validRecords: '1', problemRecords: '0',
    };
    let progress: ((summary: DocumentSummary) => void | Promise<void>) | undefined;
    const session = {
      getSummary: () => selected, getProfileColumns: () => [],
      onProgress: (listener: typeof progress) => { progress = listener; return () => {}; },
      onFollowMode: () => () => {}, dispose: async () => {},
      setProfile: async (profileId: string) => {
        selected = { ...selected, profileId,
          ...(selected.profileEpoch === undefined ? {} : { profileEpoch: selected.profileEpoch + 1 }) };
        return selected;
      },
    };
    const open = vi.spyOn(IntegratedJsonlSession, 'open').mockResolvedValue(session as never);
    const provider = new JsonlViewProvider({ subscriptions: [] } as never, {} as never, async () => {}, undefined);
    const document = await provider.openCustomDocument({ scheme: 'file', fsPath: '/fixture.jsonl' } as never,
      {} as never, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as never);
    try {
      let state: WorkspaceState = { ...createInitialState(), summary: selected };
      const client = new VsCodeMessageClient({ postMessage: () => {} },
        { documentId: 'document', generation: 'generation', epoch: 1 });
      const delivered: ExtensionMessage[] = [];
      let release: (() => void) | undefined;
      const paused = new Promise<void>((resolve) => { release = resolve; });
      const channel = { postMessage: async (message: ExtensionMessage) => {
        delivered.push(message);
        const accepted = client.accept(message);
        if (accepted !== undefined) state = workspaceReducer(state, { type: 'MESSAGE_RECEIVED', message: accepted });
        if (message.type === 'PROFILE_CHANGED' && message.payload.profileId === 'generic') await paused;
        return true;
      } };
      document.addPanel({ webview: channel } as never);
      const controller = new DocumentController(session as never, channel);
      selected = { ...selected, profileId: 'generic',
        ...(initialProfileEpoch === undefined ? {} : { profileEpoch: initialProfileEpoch + 1 }) };
      const background = progress?.(selected);
      await Promise.resolve();
      expect(state.summary?.profileId).toBe('generic');
      expect(state.summary?.profileEpoch).toBe(initialProfileEpoch === undefined ? undefined : initialProfileEpoch + 1);
      const pending = client.send('SET_PROFILE', { profileId: 'codex' });
      state = workspaceReducer(state, { type: 'REQUEST_SENT', request: pending });
      await controller.handleMessage({ protocolVersion: PROTOCOL_VERSION, type: 'SET_PROFILE',
        documentId: 'document', generation: 'generation', epoch: 1, requestId: pending.id,
        payload: { profileId: 'codex' } });
      release?.();
      await background;
      expect(selected.profileId).toBe('codex');
      expect(state.summary?.profileId).toBe('codex');
      expect(state.summary?.profileEpoch).toBe(initialProfileEpoch === undefined ? undefined : initialProfileEpoch + 2);
      expect(delivered.filter((message) => message.type === 'INDEX_PROGRESS')
        .map((message) => message.payload.profileId)).toEqual(['codex']);
      expect(delivered.filter((message) => message.type === 'INDEX_PROGRESS')
        .map((message) => message.payload.profileEpoch)).toEqual([initialProfileEpoch === undefined ? undefined : initialProfileEpoch + 2]);
    } finally {
      document.dispose();
      open.mockRestore();
    }
  });
});
