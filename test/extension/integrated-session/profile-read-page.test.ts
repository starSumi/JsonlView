import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { JsonlFileEngine } from '../../../src/engine';
import { IntegratedJsonlSession } from '../../../src/extension/integrated-session/integrated-session';
import { keyPath } from '../../../src/shared/types';
import { createLocalExactSnapshotIndex } from '../../../src/infrastructure/navigator/local-exact-snapshot-index';

const content = 'Caf\u00e9 question';
const unknownType = 'future_provider_record';

const profileCases = [
  {
    profileId: 'claude-code-session', actor: 'user', detectionPrefix: [{
      type: 'assistant', sessionId: 'synthetic-session', uuid: 'synthetic-reply',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Synthetic reply' }] },
    }], record: {
      type: 'user', sessionId: 'synthetic-session', uuid: 'synthetic-message',
      message: { role: 'user', content },
    },
  },
  {
    profileId: 'codex-rollout', actor: 'assistant', detectionPrefix: [{
      type: 'session_meta', timestamp: '2026-08-30T00:00:00Z', payload: {
        id: 'synthetic-session', timestamp: '2026-08-30T00:00:00Z', cwd: 'C:/synthetic',
        originator: 'codex-cli', cli_version: '0.1.0',
      },
    }, {
      type: 'turn_context', timestamp: '2026-08-30T00:00:01Z', payload: {
        turn_id: 'synthetic-turn', cwd: 'C:/synthetic', model: 'synthetic-model',
      },
    }], record: {
      type: 'response_item', payload: {
        type: 'message', role: 'assistant', content: [{ type: 'output_text', text: content }],
      },
    },
  },
  {
    profileId: 'pi-coding-agent', actor: 'user', detectionPrefix: [{
      type: 'session', version: 3, id: 'synthetic-session',
      timestamp: '2026-08-30T00:00:00Z', cwd: 'C:/synthetic',
    }, {
      type: 'message', id: 'synthetic-reply', parentId: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Synthetic reply' }] },
    }], record: {
      type: 'message', id: 'synthetic-message', parentId: null,
      message: { role: 'user', content: [{ type: 'text', text: content }] },
    },
  },
  {
    profileId: 'kimi-code-session', actor: 'user', detectionPrefix: [{
      type: 'metadata', protocol_version: '1.5', created_at: 1792123200000,
    }], record: {
      type: 'context.append_message', time: 1792123200001, agentId: 'main', message: {
        id: 'synthetic-message', role: 'user', content: [{ type: 'text', text: content }],
        toolCalls: [], origin: { kind: 'user' },
      },
    },
  },
];

it.each(profileCases)('pages $profileId and Generic without changing physical records', async ({ profileId, actor, record }) => {
  const message = JSON.stringify(record);
  const unknown = JSON.stringify({ type: unknownType, value: 'synthetic' });
  const messageBytes = Buffer.byteLength(message);
  const unknownStart = messageBytes + 2;
  const directory = await mkdtemp(join(tmpdir(), 'jsonl-view-profile-page-'));
  const path = join(directory, 'synthetic.jsonl');
  try {
    await writeFile(path, `${message}\r\n${unknown}`);
    const session = await IntegratedJsonlSession.open(path, {
      uri: pathToFileURL(path).href, backgroundIndexing: false, autoDetectProfiles: false,
    });
    try {
      const signal = new AbortController().signal;
      const request = { limit: 1, columns: [{ id: 'rawType', label: 'Raw type', source: 'record' as const, path: keyPath('type') }] };
      const selected = await session.setProfile(profileId, signal);
      expect(selected.profileId).toBe(profileId);
      const first = await session.getRows(request, signal);
      expect(first.hasAfter).toBe(true);
      expect(first.rows).toMatchObject([{
        ref: { ordinal: '0', byteStart: '0', byteEndExclusive: String(messageBytes), delimiterByteLength: 2 },
        profile: { profileId, eventKind: 'message', actor },
      }]);
      expect(first.rows[0]?.cells).toContainEqual(expect.objectContaining({ columnId: 'rawType', value: record.type }));

      await expect(session.setProfile('unregistered-profile', signal)).rejects.toThrow('Unknown Agent profile');
      expect(session.getSummary()).toMatchObject({ profileId, profileEpoch: selected.profileEpoch });
      const continuation = { ...request, anchorOrdinal: '0' };
      const next = await session.getRows(continuation, signal);
      expect(next.hasAfter).toBe(false);
      expect(next.rows).toMatchObject([{
        ref: { ordinal: '1', byteStart: String(unknownStart), byteEndExclusive: String(unknownStart + Buffer.byteLength(unknown)), delimiterByteLength: 0 },
        profile: { profileId, eventKind: 'other' },
      }]);
      expect(next.rows[0]?.cells).toContainEqual(expect.objectContaining({ columnId: 'rawType', value: unknownType }));

      expect((await session.setProfile('generic', signal)).profileId).toBe('generic');
      const genericFirst = await session.getRows(request, signal);
      const genericNext = await session.getRows(continuation, signal);
      expect(genericFirst.rows).toMatchObject([{ ref: first.rows[0]?.ref, profile: { profileId: 'generic', eventKind: 'other' } }]);
      expect(genericNext.rows).toMatchObject([{ ref: next.rows[0]?.ref, profile: { profileId: 'generic', eventKind: 'other' } }]);
      expect(genericFirst.rows[0]?.cells).toContainEqual(expect.objectContaining({ columnId: 'rawType', value: record.type }));
      expect(genericNext.rows[0]?.cells).toContainEqual(expect.objectContaining({ columnId: 'rawType', value: unknownType }));
    } finally {
      await session.dispose();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ...profileCases,
  { profileId: 'generic', actor: undefined, detectionPrefix: [], record: { type: unknownType, value: 'synthetic' } },
])('selects $profileId from content in a neutral JSONL path', async ({ profileId, actor, detectionPrefix, record }) => {
  const prefix = detectionPrefix.map((entry) => `${JSON.stringify(entry)}\r\n`).join('');
  const message = JSON.stringify(record);
  const directory = await mkdtemp(join(tmpdir(), 'jsonl-view-profile-detection-'));
  const path = join(directory, 'synthetic.jsonl');
  try {
    await writeFile(path, `${prefix}${message}`);
    const session = await IntegratedJsonlSession.open(path, {
      uri: pathToFileURL(path).href, backgroundIndexing: false,
    });
    try {
      expect(session.getSummary().profileId).toBe(profileId);
      const page = await session.getRows({ limit: detectionPrefix.length + 1, columns: [] }, new AbortController().signal);
      expect(page.rows.at(-1)).toMatchObject({
        ref: {
          ordinal: String(detectionPrefix.length), byteStart: String(Buffer.byteLength(prefix)),
          byteEndExclusive: String(Buffer.byteLength(prefix + message)), delimiterByteLength: 0,
        },
        profile: actor === undefined ? { profileId, eventKind: 'other' } : { profileId, eventKind: 'message', actor },
      });
    } finally {
      await session.dispose();
    }
  } finally {
    await rm(path, { force: true });
    await rmdir(directory);
  }
});

it.each(profileCases)('reuses $profileId positions only for explicit complete indexing', async ({ profileId, actor, detectionPrefix, record }) => {
  const directory = await mkdtemp(join(tmpdir(), 'jsonl-view-profile-cache-'));
  const path = join(directory, 'synthetic.jsonl');
  const cacheRoot = join(directory, 'cache');
  const indexPath = join(cacheRoot, 'exact-snapshot-index-v1.sqlite');
  const signal = new AbortController().signal;
  const options = { uri: pathToFileURL(path).href };
  let db: DatabaseSync | undefined;
  try {
    const prefix = detectionPrefix.map((entry) => `${JSON.stringify(entry)}\r\n`).join('');
    const message = JSON.stringify(record);
    await writeFile(path, `${prefix}${message}`);
    const coldCache = await createLocalExactSnapshotIndex(cacheRoot);
    expect(coldCache).toBeDefined();
    const cold = await JsonlFileEngine.open(path, { ...options, exactSnapshotIndex: coldCache! });
    let generation: string;
    try {
      generation = cold.getSummary().snapshot.generation;
      await cold.finishIndexing();
      db = new DatabaseSync(indexPath, { readOnly: true, timeout: 0 });
      const count = db.prepare('SELECT count(*) AS count FROM exact_snapshot_index_v1');
      expect(count.get()?.count).toBe(1);
    } finally {
      await cold.dispose();
    }
    db.close();
    const cache = (await createLocalExactSnapshotIndex(cacheRoot))!;
    const load = vi.spyOn(cache, 'load');
    const save = vi.spyOn(cache, 'save');
    const warm = await IntegratedJsonlSession.open(path, { ...options, backgroundIndexing: false, exactSnapshotIndex: cache });
    try {
      expect(warm.getSummary().profileId).toBe(profileId);
      expect(warm.getSummary().snapshot.generation).not.toBe(generation);
      const request = { limit: 1, direction: 'backward' as const, columns: [] };
      const page = await warm.getRows(request, signal);
      expect(page.rows).toMatchObject([{
        ref: {
          ordinal: String(detectionPrefix.length), generation: warm.getSummary().snapshot.generation,
          byteStart: String(Buffer.byteLength(prefix)), byteEndExclusive: String(Buffer.byteLength(prefix + message)),
          delimiterByteLength: 0,
        },
        profile: { profileId, eventKind: 'message', actor },
      }]);
      expect(load).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    } finally {
      await warm.dispose();
    }
    const explicit = await JsonlFileEngine.open(path, { ...options, exactSnapshotIndex: cache });
    try {
      expect(explicit.getSummary().snapshot.generation).not.toBe(generation);
      expect((await explicit.finishIndexing({ signal })).indexingComplete).toBe(true);
      expect(load).toHaveBeenCalledTimes(1);
      expect(load.mock.results[0]?.value).toEqual(expect.arrayContaining([
        expect.objectContaining({ firstOrdinal: 0n, recordCount: detectionPrefix.length + 1 }),
      ]));
      expect(save).not.toHaveBeenCalled();
    } finally {
      await explicit.dispose();
    }
  } finally {
    if (db?.isOpen) db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
