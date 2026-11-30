import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IntegratedJsonlSession,
  type IntegratedSessionOptions,
} from '../../../src/extension/integrated-session/integrated-session';
import { genericAgentFixture } from '../../profiles/fixtures';
import { resolveRowProjectionPlan } from '../../../src/shared/row-projection';

const directories: string[] = [];
const sessions: IntegratedJsonlSession[] = [];
const signal = () => new AbortController().signal;

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.dispose()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function openSource(source: string, options: Partial<Omit<IntegratedSessionOptions, 'uri'>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'jsonl-dataset-profile-'));
  directories.push(directory);
  const path = join(directory, 'records.jsonl');
  await writeFile(path, source);
  const session = await IntegratedJsonlSession.open(path, {
    uri: pathToFileURL(path).href,
    autoDetectProfiles: false,
    backgroundIndexing: false,
    ...options,
  });
  sessions.push(session);
  return { path, session };
}

describe('Dataset profile session integration', () => {
  it('offers manual Dataset with detection disabled and returns ten ordinary records without Agent columns', async () => {
    const records = Array.from({ length: 10 }, (_, index) => ({
      code: index, group: index % 2 === 0 ? 'even' : 'odd', score: index + 0.5,
      model: 'product-label', tools: index % 3,
    }));
    const source = records.map((record) => JSON.stringify(record)).join('\n');
    const { path, session } = await openSource(source);
    const before = session.getSummary();
    expect(before.profileId).toBe('generic');
    expect(before.profileSuggestions).toContainEqual({ id: 'dataset', displayName: 'Dataset', score: 0, reasons: [] });
    const selected = await session.setProfile('dataset', signal());
    expect(selected).toMatchObject({ profileId: 'dataset', profileVersion: '1', profileEpoch: before.profileEpoch! + 1 });
    expect(selected.snapshot).toEqual(before.snapshot);
    expect(session.getProfileColumns()).toEqual([]);
    const page = await session.getRows({ limit: 10 }, signal());
    await session.setProfile('generic', signal());
    const generic = await session.getRows({ limit: 10 }, signal());
    await session.setProfile('dataset', signal());
    expect(page.rows.map((row) => row.ref)).toEqual(generic.rows.map((row) => row.ref));
    expect(page.rows.map((row) => row.ref.ordinal)).toEqual(records.map((_, index) => String(index)));
    expect(page.columns).toEqual(generic.columns);
    expect(page.columns.length).toBeGreaterThan(0);
    expect(page.columns.every((column) => column.source === 'record' && column.path !== undefined)).toBe(true);
    expect(page.columns.map((column) => column.label)).toEqual(expect.arrayContaining(['code', 'group', 'score', 'model', 'tools']));
    const score = page.columns.find((column) => column.label === 'score')!;
    expect(page.rows.map((row) => row.cells.find((cell) => cell.columnId === score.id)?.value))
      .toEqual(records.map((record) => record.score));
    for (const row of page.rows) {
      expect(row.profile).toMatchObject({ profileId: 'dataset', eventKind: 'other' });
      expect(row.profile?.actor).toBeUndefined();
      expect(row.profile?.model).toBeUndefined();
      expect(row.profile?.toolCallId).toBeUndefined();
      expect(row.dataset).toMatchObject({ valid: true, scene: 'unknown', target: 'unknown', issues: ['unknown-scene'] });
      expect(row.dataset?.tokens).toEqual({ sequences: [], declared: [], mismatch: false });
    }
    const detail = await session.getDetail(page.rows[0]!.ref, false, signal());
    expect(detail.value).toEqual(records[0]);
    expect(detail.rawPreview).toBe(JSON.stringify(records[0]));
    expect(await readFile(path, 'utf8')).toBe(source);
  });

  it('retains legacy Dataset scenes and honors every explicit projection combination', async () => {
    const { session } = await openSource(JSON.stringify({ prompt: 'Question', response: 'Answer' }));
    await session.setProfile('dataset', signal());
    const legacy = await session.getRows({ limit: 1 }, signal());
    expect(legacy.projection).toBeUndefined();
    expect(resolveRowProjectionPlan(legacy.projection, 'dataset')).toEqual({ conversation: true, dataset: true });
    expect(legacy.rows[0]?.dataset).toMatchObject({ scene: 'instruction', target: 'present' });
    expect(legacy.rows[0]?.conversation?.parts.length).toBeGreaterThan(0);
    for (const projection of [
      { conversation: false, dataset: false },
      { conversation: true, dataset: false },
      { conversation: false, dataset: true },
      { conversation: true, dataset: true },
    ]) {
      const page = await session.getRows({ limit: 1, projection }, signal());
      expect(page.projection).toEqual(projection);
      expect(page.rows[0]?.ref).toEqual(legacy.rows[0]?.ref);
      expect(page.rows[0]?.dataset !== undefined).toBe(projection.dataset);
      expect(page.rows[0]?.conversation !== undefined).toBe(projection.conversation);
    }
  });

  it('preserves malformed, array, scalar, empty-object and oversized physical rows and source bytes', async () => {
    const source = ['{invalid', '[1,2]', '{}', '42', JSON.stringify({ text: 'x'.repeat(1024) })].join('\n');
    const { path, session } = await openSource(source, { maxRecordBytes: 64 });
    const generic = await session.getRows({ limit: 10 }, signal());
    await session.setProfile('dataset', signal());
    const page = await session.getRows({ limit: 10 }, signal());
    expect(page.rows.map((row) => row.ref)).toEqual(generic.rows.map((row) => row.ref));
    expect(page.rows.map((row) => row.ref.ordinal)).toEqual(['0', '1', '2', '3', '4']);
    expect(page.rows.map((row) => row.ref.parseState)).toEqual(['invalid_json', 'valid', 'valid', 'valid', 'oversized']);
    expect(page.rows.map((row) => row.dataset?.valid)).toEqual([false, false, true, false, false]);
    expect(page.rows[0]?.problems).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'INVALID_JSON' })]));
    expect(page.rows[4]?.problems).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OVERSIZED_RECORD' })]));
    expect(page.rows[2]?.dataset).toMatchObject({ scene: 'unknown', target: 'unknown' });
    expect(await readFile(path, 'utf8')).toBe(source);
  });

  it('keeps empty input readable without inventing records or observations', async () => {
    const { session } = await openSource('');
    await session.setProfile('dataset', signal());
    const page = await session.getRows({ limit: 10 }, signal());
    expect(page.rows).toEqual([]);
    expect(page.columns).toEqual([]);
    expect(page.indexedRecords).toBe('0');
    expect(page.projection).toBeUndefined();
    expect(resolveRowProjectionPlan(page.projection, 'dataset')).toEqual({ conversation: true, dataset: true });
  });

  it('switches Dataset and true Agent semantics through existing profile epochs and respects cancellation', async () => {
    const { session } = await openSource(genericAgentFixture.map((record) => JSON.stringify(record)).join('\n'));
    await session.setProfile('dataset', signal());
    const dataset = session.getSummary();
    const neutral = await session.getRows({ limit: 10 }, signal());
    expect(neutral.rows.every((row) => row.profile?.actor === undefined)).toBe(true);
    await session.setProfile('generic-agent-events', signal());
    const agent = await session.getRows({ limit: 10 }, signal());
    expect(session.getSummary().profileEpoch).toBe(dataset.profileEpoch! + 1);
    expect(agent.rows[0]?.profile).toMatchObject({ eventKind: 'message', actor: 'user' });
    expect(agent.rows[0]?.dataset).toBeUndefined();
    expect(agent.columns.some((column) => column.source === 'profile' && column.id === 'actor')).toBe(true);
    expect(agent.rows.map((row) => row.ref)).toEqual(neutral.rows.map((row) => row.ref));

    await session.setProfile('dataset', signal());
    const beforeCancel = session.getSummary();
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(session.setProfile('generic', cancelled.signal)).rejects.toThrow(/cancel/i);
    await expect(session.getRows({ limit: 10 }, cancelled.signal)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(session.getSummary()).toEqual(beforeCancel);
    expect((await session.getRows({ limit: 10 }, signal())).rows.every((row) => row.profile?.actor === undefined)).toBe(true);
  });

  it('retains explicit Dataset across a source epoch and rejects old physical references', async () => {
    const { path, session } = await openSource('{"code":1}');
    await session.setProfile('dataset', signal());
    const before = session.getSummary();
    const page = await session.getRows({ limit: 10 }, signal());
    await appendFile(path, '\n{"code":2}');
    const rebuilt = await session.rebuild(signal());
    expect(rebuilt.profileId).toBe('dataset');
    expect(rebuilt.snapshot.generation).not.toBe(before.snapshot.generation);
    expect(rebuilt.snapshot.epoch).toBe(before.snapshot.epoch! + 1);
    await expect(session.getDetail(page.rows[0]!.ref, false, signal())).rejects.toMatchObject({ code: 'INVALID_RECORD_REF' });
    const current = await session.getRows({ limit: 10 }, signal());
    expect(current.rows.map((row) => row.ref.ordinal)).toEqual(['0', '1']);
    expect(current.rows.every((row) => row.ref.generation === rebuilt.snapshot.generation)).toBe(true);
    expect(current.columns.every((column) => column.source === 'record')).toBe(true);
  });
});
