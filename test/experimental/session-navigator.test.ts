import * as fsPromises from 'node:fs/promises';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogStore, createSessionNavigatorProvider, discoverDefaultSources, mergeSourceSettings, parseAuthorizedSources, RevealIntentRegistry, sourceIdFor } from '../../src/experimental';
import { CatalogStore as CatalogStoreCompatibilityPath } from '../../src/experimental/session-navigator/catalog-store';
import { collectFiles } from '../../src/experimental/session-navigator/file-scan';
import { claudeFingerprint, collectClaudeFiles } from '../../src/experimental/session-navigator/claude-metadata';
import { MetadataBudget } from '../../src/experimental/session-navigator/provider-metadata';
import { DEFAULT_SESSION_NAVIGATOR_BUDGET } from '../../src/experimental/session-navigator/types';
import { SourceControllerRegistry } from '../../src/experimental/session-navigator/source-controller-registry';
import type { AuthorizedSourceSetting, SessionNavigatorProvider } from '../../src/experimental';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, lstat: vi.fn(actual.lstat), readdir: vi.fn(actual.readdir) };
});

const cleanup: string[] = [];
const originalLstat = vi.mocked(fsPromises.lstat).getMockImplementation()!;
const originalReaddir = vi.mocked(fsPromises.readdir).getMockImplementation()!;

afterEach(async () => {
  vi.mocked(fsPromises.lstat).mockImplementation(originalLstat);
  vi.mocked(fsPromises.readdir).mockImplementation(originalReaddir);
  while (cleanup.length > 0) {
    const path = cleanup.pop();
    if (path !== undefined) await rm(path, { recursive: true, force: true });
  }
});

describe('session navigator source boundary', () => {
  it.each([
    ['codex', 'CODEX_HOME', '.codex', 'sessions', true],
    ['claude', 'CLAUDE_CONFIG_DIR', '.claude', 'projects', true],
    ['pi', 'PI_CODING_AGENT_SESSION_DIR', '.pi/agent', 'sessions', true],
    ['kimi', 'KIMI_CODE_HOME', '.kimi-code', 'sessions', true],
    ['gemini', 'GEMINI_HOME', '.gemini', 'sessions', false],
    ['opencode', 'OPENCODE_HOME', '.opencode', 'projects', false],
    ['agentsview', 'AGENTSVIEW_HOME', '.agentsview', 'internal', false],
  ] as const)('keeps %s explicit-root failures distinct from blank input and valid empty history', async (provider, envKey, fallback, marker, hasDefault) => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-discovery-contract-')); cleanup.push(root);
    const homeDirectory = join(root, 'home');
    await mkdir(join(homeDirectory, ...fallback.split('/'), marker), { recursive: true });
    const discover = (value?: string) => discoverDefaultSources({ homeDirectory, env: value === undefined ? {} : { [envKey]: value } }).find(source => source.provider === provider);
    for (const value of [undefined, '', '   ']) {
      expect(discover(value)?.rootUri).toBe(hasDefault ? pathToFileURL(join(homeDirectory, ...fallback.split('/'))).toString() : undefined);
    }
    expect(discover(join(root, 'missing-explicit-root'))).toBeUndefined();
    expect(discover('https://unsupported.invalid/root')).toBeUndefined();
    const wrongShape = join(root, 'wrong-shape'); await mkdir(wrongShape);
    expect(discover(wrongShape)).toBeUndefined();
    const emptyHistory = join(root, 'valid-empty-history'); await mkdir(join(emptyHistory, marker), { recursive: true });
    expect(discover(emptyHistory)?.rootUri).toBe(pathToFileURL(emptyHistory).toString());
    // These are root/consent capabilities, not simulated native transcripts.
    expect(discoverDefaultSources({ homeDirectory, env: { [envKey]: emptyHistory } }).some(source => source.provider === 'generic')).toBe(false);
  });

  it('keeps source navigation available and retires the native business views', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
      contributes: {
        views?: Record<string, Array<{ id: string }>>;
        commands: Array<{ command: string }>;
      };
    };
    expect(manifest.contributes.views?.jsonlViewSessionNavigator?.map(view => view.id)).toEqual(['jsonlView.sessionsEntry']);
    expect(manifest.contributes.commands).toContainEqual(expect.objectContaining({ command: 'jsonlView.sessionNavigator.open' }));
  });

  it('consumes reveal intents once and clears stale targets explicitly', () => {
    const registry = new RevealIntentRegistry({ ttlMs: 1_000, now: () => 100 });
    const intent = { sourceId: 'source-1', catalogGeneration: 'g-1', nativeId: 'event-1', anchorOrdinal: '4' } as const;
    const uri = 'file:///synthetic/events.jsonl';
    const ticket = registry.set(uri, intent);
    expect(ticket.taken).toBe(false);
    const pending = registry.take(uri)!;
    expect(pending).toEqual({ ...intent, kind: 'session-reveal', intentId: expect.stringMatching(/^\S{1,128}$/u), expiresAt: 1_100,
      retired: expect.any(AbortSignal), complete: expect.any(Function), isAuthorized: expect.any(Function) });
    expect(ticket.taken).toBe(true);
    expect(pending.isAuthorized()).toBe(true);
    expect(pending.retired.aborted).toBe(false);
    expect(registry.take(uri)).toBeUndefined();
    registry.clear(uri);
    expect(pending.isAuthorized()).toBe(false);
    expect(pending.retired.aborted).toBe(true);
    registry.set('file:///synthetic/other.jsonl', intent);
    registry.clear('file:///synthetic/other.jsonl');
    expect(registry.take('file:///synthetic/other.jsonl')).toBeUndefined();
    registry.set(uri, intent);
    const replacement = registry.take(uri)!;
    expect(replacement.intentId).not.toBe(pending.intentId);
    registry.clearAll();
    expect(replacement.retired.aborted).toBe(true);
  });

  it('bounds pending reveal intents by TTL and least-recent insertion order', async () => {
    let now = 0;
    const registry = new RevealIntentRegistry({ maxPending: 2, ttlMs: 10, now: () => now });
    const first = { sourceId: 'source-1', catalogGeneration: 'g-1', nativeId: 'first', anchorOrdinal: '0' } as const;
    const second = { ...first, nativeId: 'second' } as const;
    const third = { ...first, nativeId: 'third' } as const;
    const evicted = registry.set('file:///synthetic/first.jsonl', first);
    registry.set('file:///synthetic/second.jsonl', second);
    const expired = registry.set('file:///synthetic/third.jsonl', third);

    expect(registry.take('file:///synthetic/first.jsonl')).toBeUndefined();
    now = 9;
    const pending = registry.take('file:///synthetic/second.jsonl')!;
    expect(pending).toEqual({ ...second, kind: 'session-reveal', intentId: expect.stringMatching(/^\S{1,128}$/u), expiresAt: 10,
      retired: expect.any(AbortSignal), complete: expect.any(Function), isAuthorized: expect.any(Function) });
    expect(pending.isAuthorized()).toBe(true);
    now = 10;
    expect(pending.isAuthorized()).toBe(false);
    expect(registry.take('file:///synthetic/third.jsonl')).toBeUndefined();
    expect(pending.retired.aborted).toBe(true);
    await expect(evicted.result).resolves.toEqual({ kind: 'session-reveal', outcome: 'superseded', anchorOrdinal: first.anchorOrdinal });
    await expect(expired.result).resolves.toEqual({ kind: 'session-reveal', outcome: 'no-view', anchorOrdinal: third.anchorOrdinal });
  });

  it('aborts only controllers owned by the invalidated source', () => {
    const registry = new SourceControllerRegistry();
    const first = new AbortController();
    const second = new AbortController();
    registry.add('source-a', first);
    registry.add('source-b', second);

    registry.abortSource('source-a');

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    registry.delete('source-a', first);
    expect(registry.sourceIds()).toEqual(['source-b']);
  });

  it('accepts only explicit file URI settings and derives opaque source ids', () => {
    const settings = parseAuthorizedSources([
      { provider: 'codex', rootUri: 'file:///E:/synthetic/sessions' },
      { provider: 'codex', rootUri: 'file:///E:/synthetic/sessions' },
      { provider: 'unknown', rootUri: 'file:///E:/synthetic/other' },
      { provider: 'claude', rootUri: 'https://example.invalid/private' },
      { provider: 'codex', rootUri: 'file://server/share/.codex' },
      { provider: 'claude', rootUri: 'file:///E:/synthetic/claude', stateRootUri: 'file://server/share/state.sqlite' },
    ]);
    expect(settings).toEqual([{ provider: 'codex', rootUri: 'file:///E:/synthetic/sessions' }]);
    expect(sourceIdFor(settings[0]!)).toMatch(/^codex-[a-f0-9]{24}$/u);
    expect(JSON.stringify(settings)).not.toContain('private');
  });

  it('retains separately authorized Codex, Pi, and Kimi roots while deduplicating repeat additions', () => {
    const codex = { provider: 'codex', rootUri: 'file:///E:/synthetic/codex' } as const;
    const pi = { provider: 'pi', rootUri: 'file:///E:/synthetic/pi' } as const;
    const kimi = { provider: 'kimi', rootUri: 'file:///E:/synthetic/kimi-code' } as const;
    expect(parseAuthorizedSources([codex, pi, kimi, pi])).toEqual([codex, pi, kimi]);
  });

  it('discovers provider-owned default roots from their standard environment paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-defaults-'));
    cleanup.push(root);
    const codexHome = join(root, 'codex-home');
    const codexStateHome = join(root, 'codex-state');
    const claudeHome = join(root, 'claude-home');
    const piHome = join(root, 'pi-home');
    await import('node:fs/promises').then(async ({ mkdir }) => {
      await mkdir(join(codexHome, 'sessions'), { recursive: true });
      await mkdir(codexStateHome, { recursive: true });
      await mkdir(join(claudeHome, 'projects'), { recursive: true });
      await mkdir(join(piHome, 'sessions'), { recursive: true });
    });
    await writeFile(join(codexStateHome, 'state_5.sqlite'), '', 'utf8');

    const discovered = discoverDefaultSources({
      env: { CODEX_HOME: codexHome, CODEX_SQLITE_HOME: codexStateHome, CLAUDE_CONFIG_DIR: claudeHome, PI_CODING_AGENT_DIR: piHome },
      homeDirectory: join(root, 'unused-home'),
    });
    expect(discovered.map((setting) => setting.provider)).toEqual(['codex', 'claude', 'pi']);
    expect(discovered.map((setting) => setting.rootUri)).toEqual([
      pathToFileURL(codexHome).toString(),
      pathToFileURL(claudeHome).toString(),
      pathToFileURL(piHome).toString(),
    ]);
    expect(discovered[0]?.stateRootUri).toBe(pathToFileURL(codexStateHome).toString());
    const merged = mergeSourceSettings([
      { provider: 'codex', rootUri: pathToFileURL(join(codexHome, 'sessions')).toString() },
    ], discovered);
    expect(merged.filter((setting) => setting.provider === 'codex')).toEqual([discovered[0]]);
    const override = { provider: 'codex' as const, rootUri: discovered[0]!.rootUri, stateRootUri: pathToFileURL(join(root, 'custom-state')).toString() };
    expect(mergeSourceSettings([override], discovered)[0]).toEqual(override);
    expect(sourceIdFor({ provider: 'codex', rootUri: override.rootUri })).toBe(sourceIdFor({ provider: 'codex', rootUri: override.rootUri, stateRootUri: override.rootUri }));
    expect(parseAuthorizedSources([{ ...override, stateRootUri: 'https://invalid.example' }])).toEqual([]);
    const missingState = join(root, 'missing-state');
    expect(discoverDefaultSources({ env: { CODEX_HOME: codexHome, CODEX_SQLITE_HOME: missingState }, homeDirectory: root })[0]?.stateRootUri).toBe(pathToFileURL(missingState).toString());
    const customPiSessions = join(root, 'custom-pi-sessions');
    await mkdir(customPiSessions, { recursive: true });
    await writeFile(join(customPiSessions, 'session.jsonl'), JSON.stringify({ type: 'session', id: 'custom-pi', timestamp: '2026-10-09T00:00:00.000Z', cwd: 'E:/work' }), 'utf8');
    expect(discoverDefaultSources({ env: { PI_CODING_AGENT_DIR: join(root, 'unused-pi-agent'), PI_CODING_AGENT_SESSION_DIR: customPiSessions }, homeDirectory: join(root, 'unused-home') }).find((setting) => setting.provider === 'pi')?.rootUri).toBe(pathToFileURL(customPiSessions).toString());
  });

  it('discovers all four standard provider roots inside an explicit home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-four-provider-home-'));
    cleanup.push(root);
    const homeDirectory = join(root, 'synthetic-home');
    const codex = join(homeDirectory, '.codex');
    const claude = join(homeDirectory, '.claude');
    const pi = join(homeDirectory, '.pi', 'agent');
    const kimi = join(homeDirectory, '.kimi-code');
    await Promise.all([
      mkdir(join(codex, 'sessions'), { recursive: true }),
      mkdir(join(claude, 'projects'), { recursive: true }),
      mkdir(join(pi, 'sessions'), { recursive: true }),
      mkdir(join(kimi, 'sessions'), { recursive: true }),
      mkdir(join(homeDirectory, '.kimi', 'sessions'), { recursive: true }),
    ]);

    expect(discoverDefaultSources({ env: {}, homeDirectory })).toEqual([
      { provider: 'codex', rootUri: pathToFileURL(codex).toString(), stateRootUri: pathToFileURL(codex).toString() },
      { provider: 'claude', rootUri: pathToFileURL(claude).toString() },
      { provider: 'pi', rootUri: pathToFileURL(pi).toString() },
      { provider: 'kimi', rootUri: pathToFileURL(kimi).toString() },
    ]);
    expect(discoverDefaultSources({ env: {}, homeDirectory: join(root, 'missing-home') })).toEqual([]);
  });

  it('does not inspect or authorize UNC paths from provider environment overrides', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-unc-source-'));
    cleanup.push(root);
    const discovered = discoverDefaultSources({
      env: { CODEX_HOME: '\\\\server\\share\\.codex', CODEX_SQLITE_HOME: '\\\\server\\share\\state' },
      homeDirectory: join(root, 'missing-home'),
    });
    expect(discovered).toEqual([]);
    expect(parseAuthorizedSources([{ provider: 'codex', rootUri: 'file://server/share/.codex' }])).toEqual([]);
  });

  it('discovers generic agent homes only from explicit environment roots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-generic-agent-defaults-'));
    cleanup.push(root);
    const gemini = join(root, 'gemini');
    const opencode = join(root, 'opencode');
    const agentsview = join(root, 'agentsview');
    await mkdir(join(gemini, 'sessions'), { recursive: true });
    await mkdir(join(opencode, 'projects'), { recursive: true });
    await mkdir(join(agentsview, 'internal'), { recursive: true });
    const discovered = discoverDefaultSources({
      env: { GEMINI_HOME: gemini, OPENCODE_HOME: opencode, AGENTSVIEW_HOME: agentsview },
      homeDirectory: join(root, 'unused-home'),
    });
    expect(discovered.map((setting) => setting.provider)).toEqual(['gemini', 'opencode', 'agentsview']);
    expect(discoverDefaultSources({ env: {}, homeDirectory: root }).some((setting) => ['gemini', 'opencode', 'agentsview'].includes(setting.provider))).toBe(false);
  });

  it('projects pi session headers without transcript bodies and preserves fork parents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-pi-native-'));
    cleanup.push(root);
    const sessions = join(root, 'sessions');
    await mkdir(sessions, { recursive: true });
    const parent = join(sessions, '2026-10-09T00-00-00Z_parent.jsonl');
    const child = join(sessions, '2026-10-09T00-01-00Z_child.jsonl');
    await writeFile(parent, [
      JSON.stringify({ type: 'session', version: 3, id: 'parent', timestamp: '2026-10-09T00:00:00.000Z', cwd: 'E:/work' }),
      JSON.stringify({ type: 'session_info', id: 'info-parent', parentId: 'parent', timestamp: '2026-10-09T00:00:01.000Z', name: 'Parent task' }),
      JSON.stringify({ type: 'message', id: 'm-parent', parentId: 'parent', timestamp: '2026-10-09T00:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: 'private parent transcript' }] } }),
    ].join('\n'), 'utf8');
    await writeFile(child, [
      JSON.stringify({ type: 'session', version: 3, id: 'child', timestamp: '2026-10-09T00:01:00.000Z', cwd: 'E:/work', parentSession: parent }),
      JSON.stringify({ type: 'session_info', id: 'info-child', parentId: 'child', timestamp: '2026-10-09T00:01:01.000Z', name: 'Child task' }),
      JSON.stringify({ type: 'message', id: 'm-child', parentId: 'child', timestamp: '2026-10-09T00:01:02.000Z', message: { role: 'user', content: [{ type: 'text', text: 'private child transcript' }] } }),
    ].join('\n'), 'utf8');

    const setting: AuthorizedSourceSetting = { provider: 'pi', rootUri: pathToFileURL(root).toString() };
    const result = await createSessionNavigatorProvider(setting).scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 30, maxFiles: 10, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    expect(result.snapshot.entities).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeId: 'parent', vendorTitle: 'Parent task', relationship: 'root' }),
      expect.objectContaining({ nativeId: 'child', vendorTitle: 'Child task', relationship: 'fork', parentNativeId: 'parent' }),
    ]));
    expect(result.snapshot.relations).toEqual(expect.arrayContaining([expect.objectContaining({ fromNativeId: 'child', toNativeId: 'parent', kind: 'parent' })]));
    expect(result.snapshot.entities).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeId: 'child', firstMessagePreview: 'private child transcript' }),
    ]));
    expect(result.snapshot.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeId: 'parent', relativePath: join('sessions', '2026-10-09T00-00-00Z_parent.jsonl') }),
    ]));
    expect(JSON.stringify(result.snapshot)).not.toContain(parent);
  });

  it('targets the Pi sessions subtree when the agent home has unrelated install trees', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-pi-agent-home-'));
    cleanup.push(root);
    await mkdir(join(root, 'sessions'), { recursive: true });
    await mkdir(join(root, 'install', 'releases', 'nested'), { recursive: true });
    await writeFile(join(root, 'install', 'releases', 'nested', 'ignored.jsonl'), '{"type":"not-a-session"}', 'utf8');
    await writeFile(join(root, 'sessions', 'active.jsonl'), JSON.stringify({ type: 'session', version: 3, id: 'active-pi', timestamp: '2026-10-19T00:00:00.000Z', cwd: 'E:/work' }), 'utf8');

    const readdirMock = vi.mocked(fsPromises.readdir);
    const originalReaddir = readdirMock.getMockImplementation();
    if (originalReaddir === undefined) throw new Error('readdir mock implementation is unavailable');
    readdirMock.mockImplementation(async (directory, options) => {
      if (String(directory).endsWith('install')) await new Promise((resolve) => setTimeout(resolve, 900));
      return originalReaddir(directory, options);
    });
    const budget = { maxEntities: 10, maxRelations: 10, maxRecords: 30, maxFiles: 10, maxBytes: 100_000, maxMilliseconds: 100 } as const;
    const broadScan = await collectFiles(root, new AbortController().signal, budget, Date.now());
    expect(broadScan).toEqual([]);
    let result: Awaited<ReturnType<SessionNavigatorProvider['scan']>> | undefined;
    try {
      result = await createSessionNavigatorProvider({ provider: 'pi', rootUri: pathToFileURL(root).toString() }).scan(new AbortController().signal, budget);
    } finally {
      readdirMock.mockImplementation(originalReaddir);
    }
    if (result === undefined) throw new Error('Pi scan did not return a result');
    expect(result.snapshot.entities.map((entity) => entity.nativeId)).toEqual(['active-pi']);
    expect(result.snapshot.locations[0]?.relativePath).toBe(join('sessions', 'active.jsonl'));
  });

  it('does not fall back to rollout rows when Codex metadata is absent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-no-state-'));
    cleanup.push(root);
    await writeFile(join(root, 'rollout.jsonl'), JSON.stringify({ type: 'event_msg', id: 'not-a-session' }));
    const provider = createSessionNavigatorProvider({ provider: 'codex', rootUri: pathToFileURL(root).toString() });
    await expect(provider.scan(new AbortController().signal, { maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000 })).rejects.toThrow('state database was not found');
  });

  it('scans bounded metadata and preserves locations without exposing message bodies', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-navigator-'));
    cleanup.push(root);
    const file = join(root, 'rollout.jsonl');
    await writeFile(file, [
      JSON.stringify({ type: 'session_meta', id: 'session-1', title: 'Synthetic session', prompt: 'private body' }),
      JSON.stringify({ type: 'subagent', id: 'agent-1', parentId: 'session-1', status: 'ready', message: { text: 'private body' } }),
      JSON.stringify({ type: 'event_msg', id: 'event-1', parentId: 'agent-1', summary: 'tool completed' }),
    ].join('\n'), 'utf8');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const provider = createSessionNavigatorProvider(setting);
    const result = await provider.scan(new AbortController().signal, {
      maxEntities: 20, maxRelations: 20, maxRecords: 20, maxFiles: 4, maxBytes: 1_000_000, maxMilliseconds: 2_000,
    });
    expect(result.snapshot.sourceId).toBe(sourceIdFor(setting));
    expect(result.snapshot.entities.map((entity) => entity.nativeId)).toEqual(['session-1', 'agent-1', 'event-1']);
    expect(result.snapshot.relations).toEqual(expect.arrayContaining([expect.objectContaining({ fromNativeId: 'agent-1', toNativeId: 'session-1', kind: 'parent' })]));
    expect(JSON.stringify(result.snapshot)).not.toContain('private body');
    expect(result.snapshot.locations).toEqual(expect.arrayContaining([expect.objectContaining({ relativePath: 'rollout.jsonl', rowOrdinal: '1' })]));
  });

  it('persists a derived catalog and restores it after reopening', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-'));
    cleanup.push(root);
    const sourceRoot = join(root, 'source');
    const dbPath = join(root, 'catalog.sqlite');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(sourceRoot));
    const file = join(sourceRoot, 'events.ndjson');
    await writeFile(file, JSON.stringify({ type: 'session', id: 's-1', title: 'Persisted' }), 'utf8');
    const setting: AuthorizedSourceSetting = { provider: 'claude', rootUri: pathToFileURL(sourceRoot).toString() };
    const sourceId = sourceIdFor(setting);
    const provider = createSessionNavigatorProvider(setting);
    const scan = await provider.scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    const first = await CatalogStore.open(dbPath);
    first.syncSources([setting]);
    const stored = first.replaceSnapshot(sourceId, { ...scan.snapshot, truncated: true, truncatedReason: 'record_limit' }, scan.fingerprint);
    expect(stored.sourceGeneration).toBe('g-1');
    expect(first.listSources()[0]).toMatchObject({ sourceId, provider: 'claude', entityCount: 1 });
    first.close();

    const reopened = await CatalogStore.open(dbPath);
    expect(reopened.listSources()[0]).toMatchObject({ sourceId, generation: 'g-1', entityCount: 1, truncated: true });
    const children = reopened.getChildren(sourceId);
    expect(children.map((entity) => entity.nativeId)).toEqual(['s-1']);
    expect(reopened.getLocation({ sourceId, generation: 'g-1', nativeId: 's-1' })).toMatchObject({ relativePath: 'events.ndjson', rowOrdinal: '0' });
    expect(reopened.getLocation({ sourceId, generation: 'g-0', nativeId: 's-1' })).toBeUndefined();
    reopened.replaceSnapshot(sourceId, { ...scan.snapshot, truncated: false }, scan.fingerprint);
    expect(reopened.listSources()[0]?.truncated).toBe(false);
    reopened.close();
  });

  it('opens a legacy catalog through the compatibility path and preserves its snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-legacy-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const { DatabaseSync } = await import('node:sqlite');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec("CREATE TABLE catalog_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL); INSERT INTO catalog_meta VALUES ('schema_version', '2'); CREATE TABLE sources (source_id TEXT PRIMARY KEY NOT NULL, provider TEXT NOT NULL, label TEXT NOT NULL, root_uri TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0, captured_at TEXT, fingerprint TEXT, update_available INTEGER NOT NULL DEFAULT 0); CREATE TABLE entities (source_id TEXT NOT NULL, generation TEXT NOT NULL, native_id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, parent_native_id TEXT, updated_at TEXT, status TEXT, confidence TEXT NOT NULL, opaque_ref TEXT, PRIMARY KEY (source_id, generation, native_id)); CREATE TABLE entity_labels (source_id TEXT NOT NULL, native_id TEXT NOT NULL, product_title TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (source_id, native_id)); CREATE TABLE relations (source_id TEXT NOT NULL, generation TEXT NOT NULL, from_native_id TEXT NOT NULL, to_native_id TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (source_id, generation, from_native_id, to_native_id, kind)); CREATE TABLE locations (source_id TEXT NOT NULL, generation TEXT NOT NULL, native_id TEXT NOT NULL, relative_path TEXT NOT NULL, row_ordinal TEXT NOT NULL, PRIMARY KEY (source_id, generation, native_id)); INSERT INTO sources(source_id, provider, label, root_uri, generation, captured_at, fingerprint) VALUES ('legacy-source', 'generic', 'generic: archive', 'file:///synthetic/archive', 1, '2026-10-01T00:00:00.000Z', 'legacy-fingerprint'); INSERT INTO entities(source_id, generation, native_id, kind, label, confidence) VALUES ('legacy-source', 'g-1', 'legacy-session', 'session', 'Legacy session', 'source'); INSERT INTO locations(source_id, generation, native_id, relative_path, row_ordinal) VALUES ('legacy-source', 'g-1', 'legacy-session', 'archive.jsonl', '7');");
    legacy.close();

    const reopened = await CatalogStoreCompatibilityPath.open(dbPath);
    expect(reopened.listSources()).toMatchObject([{ sourceId: 'legacy-source', generation: 'g-1', entityCount: 1 }]);
    expect(reopened.getChildrenPage('legacy-source', undefined, 'activity', { limit: 1 }).entities).toMatchObject([
      { nativeId: 'legacy-session', label: 'Legacy session', generation: 'g-1', provider: 'generic' },
    ]);
    expect(reopened.getLocation({ sourceId: 'legacy-source', generation: 'g-1', nativeId: 'legacy-session' })).toEqual({
      nativeId: 'legacy-session', relativePath: 'archive.jsonl', rowOrdinal: '7',
    });
    reopened.close();
  });

  it('rolls back catalog schema changes when metadata migration fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-migration-failure-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const { DatabaseSync } = await import('node:sqlite');
    const legacy = new DatabaseSync(dbPath);
    try {
      legacy.exec("CREATE TABLE catalog_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL); INSERT INTO catalog_meta VALUES ('schema_version', '2'); CREATE TABLE source_registry (source_id TEXT PRIMARY KEY NOT NULL);");
      await expect(CatalogStore.open(dbPath)).rejects.toThrow();
      expect(legacy.prepare('SELECT name FROM sqlite_schema WHERE type = ? ORDER BY name').all('table'))
        .toEqual([{ name: 'catalog_meta' }, { name: 'source_registry' }]);
      expect(legacy.prepare('SELECT value FROM catalog_meta').get()).toEqual({ value: '2' });
    } finally {
      legacy.close();
    }
  });

  it.each(['replaceSnapshot', 'appendSnapshot'] as const)('rolls back %s when the stored source identity differs', async (writeSnapshot) => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-readback-failure-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const { DatabaseSync } = await import('node:sqlite');
    const store = await CatalogStore.open(dbPath);
    const observer = new DatabaseSync(dbPath);
    try {
      const setting = { provider: 'generic', rootUri: pathToFileURL(root).toString() } as const;
      const sourceId = sourceIdFor(setting);
      const snapshot = {
        sourceId, schemaVersion: 1, provider: 'generic', sourceGeneration: 'g-0', snapshotId: 'initial',
        capturedAt: '2026-10-01T00:00:00.000Z', redaction: 'metadata-only',
        entities: [], relations: [], locations: [], truncated: false,
      } as const;
      store.syncSources([setting]);
      store.replaceSnapshot(sourceId, snapshot, 'original');
      observer.exec("CREATE TRIGGER alter_fingerprint AFTER UPDATE OF generation ON sources BEGIN UPDATE sources SET fingerprint = 'unexpected' WHERE source_id = NEW.source_id; END;");

      expect(() => store[writeSnapshot](sourceId, snapshot, 'replacement')).toThrow('Catalog snapshot readback mismatch');
      expect(store.getSourcePageState(sourceId)).toMatchObject({ generation: 'g-1', fingerprint: 'original' });
      expect(observer.prepare('SELECT generation, fingerprint FROM sources WHERE source_id = ?').get(sourceId))
        .toEqual({ generation: 1, fingerprint: 'original' });
    } finally {
      observer.close();
      store.close();
    }
  });

  it('keeps exact personal files in the metadata plane while Navigator scanning is disabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-metadata-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const file = join(root, 'personal.jsonl');
    await writeFile(file, JSON.stringify({ prompt: 'body must remain in the source file' }) + '\n', 'utf8');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(file).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);

    store.reconcileSourceMetadata([{
      sourceId, providerId: 'generic', sourceKind: 'exact_file', canonicalUri: setting.rootUri,
      displayLabel: 'personal.jsonl', configRevision: 'config-1', authorizationState: 'authorized',
    }], false);

    expect(store.getSourceMetadata(sourceId)).toMatchObject({
      sourceId, sourceKind: 'exact_file', canonicalUri: setting.rootUri,
      authorizationState: 'authorized', metadataState: 'ready', entityScanState: 'disabled',
    });
    expect(store.getCheckpoint(sourceId, 'metadata')).toMatchObject({ plane: 'metadata', state: 'ready', configRevision: 'config-1' });
    expect(store.getCheckpoint(sourceId, 'entity')).toMatchObject({ plane: 'entity', state: 'disabled' });
    expect(JSON.stringify(store.listSourceMetadata())).not.toContain('body must remain in the source file');
    store.close();
  });

  it('removes revoked metadata while disabled without starting an entity scan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-revoke-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const first = await CatalogStore.open(dbPath);
    const sourceId = 'generic-revoked-source';
    const input = {
      sourceId, providerId: 'generic' as const, sourceKind: 'exact_file' as const, canonicalUri: 'file:///E:/synthetic/revoked.jsonl',
      displayLabel: 'revoked.jsonl', configRevision: 'config-1', authorizationState: 'authorized' as const,
    };
    first.reconcileSourceMetadata([input], false);
    expect(first.getSourceMetadata(sourceId)).toMatchObject({ entityScanState: 'disabled' });
    first.close();

    const reopened = await CatalogStore.open(dbPath);
    reopened.reconcileSourceMetadata([], false);
    expect(reopened.getSourceMetadata(sourceId)).toBeUndefined();
    expect(reopened.getCheckpoint(sourceId, 'metadata')).toBeUndefined();
    expect(reopened.getCheckpoint(sourceId, 'entity')).toBeUndefined();
    reopened.close();
  });

  it('reads bounded catalog child pages with a generation-bound keyset cursor', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-pages-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    store.syncSources([setting]);
    const entity = (nativeId: string, activityAt: string) => ({ sourceId, nativeId, kind: 'session' as const, label: nativeId, activityAt, confidence: 'source' as const });
    store.replaceSnapshot(sourceId, {
      schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-1', snapshotId: 'scan-1', capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: false,
      entities: [entity('a', '2026-10-08T00:04:00.000Z'), entity('b', '2026-10-08T00:03:00.000Z'), entity('c', '2026-10-08T00:02:00.000Z'), entity('d', '2026-10-08T00:01:00.000Z')], relations: [], locations: [],
    }, 'fingerprint-1');
    const first = store.getChildrenPage(sourceId, undefined, 'activity', { limit: 2 });
    expect(first.entities.map((item) => item.nativeId)).toEqual(['a', 'b']);
    expect(first.nextCursor).toBeDefined();
    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error('expected a continuation cursor');
    const second = store.getChildrenPage(sourceId, undefined, 'activity', { limit: 2, cursor });
    expect(second.entities.map((item) => item.nativeId)).toEqual(['c', 'd']);
    expect(second.nextCursor).toBeUndefined();
    const cancelled = new AbortController();
    cancelled.abort();
    expect(() => store.getChildrenPage(sourceId, undefined, 'activity', { signal: cancelled.signal })).toThrow('cancelled');
    store.replaceSnapshot(sourceId, { schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-2', snapshotId: 'scan-2', capturedAt: '2026-10-08T00:05:00.000Z', redaction: 'metadata-only', truncated: false, entities: [], relations: [], locations: [] }, 'fingerprint-2');
    expect(() => store.getChildrenPage(sourceId, undefined, 'activity', { limit: 2, cursor })).toThrow('stale');
    store.close();
  });

  it('keeps title cursors in SQLite NOCASE form for non-ASCII titles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-title-pages-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    store.syncSources([setting]);
    const entity = (nativeId: string, label: string) => ({ sourceId, nativeId, kind: 'session' as const, label, confidence: 'source' as const });
    store.replaceSnapshot(sourceId, {
      schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-1', snapshotId: 'scan-1', capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: false,
      entities: [entity('a', 'a'), entity('o', 'o')], relations: [], locations: [],
    }, 'fingerprint-title');
    store.setProductTitle(sourceId, 'a', 'Älpha');
    store.setProductTitle(sourceId, 'o', 'Ömega');
    const first = store.getChildrenPage(sourceId, undefined, 'title', { limit: 1 });
    expect(first.entities.map((item) => item.nativeId)).toEqual(['a']);
    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error('expected a title continuation cursor');
    const second = store.getChildrenPage(sourceId, undefined, 'title', { limit: 1, cursor });
    expect(second.entities.map((item) => item.nativeId)).toEqual(['o']);
    store.close();
  });

  it('rejects an aborted or stale continuation before catalog publication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-guard-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    store.syncSources([setting]);
    const base = { sourceId, nativeId: 'base', kind: 'session' as const, label: 'base', confidence: 'source' as const };
    store.replaceSnapshot(sourceId, { schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-1', snapshotId: 'scan-1', capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: true, nextCursor: 'cursor-1', entities: [base], relations: [], locations: [] }, 'fingerprint-1');
    const cancelled = new AbortController();
    cancelled.abort();
    expect(() => store.appendSnapshot(sourceId, { schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-2', snapshotId: 'scan-2', capturedAt: '2026-10-08T00:01:00.000Z', redaction: 'metadata-only', truncated: false, entities: [], relations: [], locations: [] }, 'fingerprint-1', { expectedGeneration: 'g-1', expectedCursor: 'cursor-1', expectedFingerprint: 'fingerprint-1', signal: cancelled.signal })).toThrow('cancelled');
    expect(() => store.appendSnapshot(sourceId, { schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-2', snapshotId: 'scan-2', capturedAt: '2026-10-08T00:01:00.000Z', redaction: 'metadata-only', truncated: false, entities: [], relations: [], locations: [] }, 'fingerprint-1', { expectedGeneration: 'g-0', expectedCursor: 'cursor-1', expectedFingerprint: 'fingerprint-1' })).toThrow('stale');
    expect(store.getSourcePageState(sourceId)).toMatchObject({ generation: 'g-1', nextCursor: 'cursor-1' });
    store.close();
  });

  it('marks only the expected continuation for refresh and keeps the committed snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-invalidate-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    try {
      store.syncSources([setting]);
      const snapshot = {
        schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-1', snapshotId: 'scan-1',
        capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: true, nextCursor: 'cursor-1',
        entities: [{ sourceId, nativeId: 'kept', kind: 'session', label: 'Kept', confidence: 'source' }], relations: [],
        locations: [{ nativeId: 'kept', relativePath: 'kept.jsonl', rowOrdinal: '2' }],
      } as const;
      const previous = store.replaceSnapshot(sourceId, snapshot, 'fingerprint-1');
      const current = store.replaceSnapshot(sourceId, snapshot, 'fingerprint-1');

      const expected = { generation: current.sourceGeneration, cursor: 'cursor-1', fingerprint: 'fingerprint-1' };
      expect(store.invalidateContinuationIfCurrent(sourceId, { ...expected, generation: previous.sourceGeneration })).toBe(false);
      expect(store.invalidateContinuationIfCurrent(sourceId, { ...expected, cursor: 'other-cursor' })).toBe(false);
      expect(store.invalidateContinuationIfCurrent(sourceId, { ...expected, fingerprint: 'other-fingerprint' })).toBe(false);
      expect(store.getSourcePageState(sourceId)).toMatchObject({ generation: current.sourceGeneration, nextCursor: 'cursor-1' });
      expect(store.listSources()[0]?.updateAvailable).toBe(false);

      expect(store.invalidateContinuationIfCurrent(sourceId, expected)).toBe(true);
      expect(store.getSourcePageState(sourceId)).toMatchObject({ generation: current.sourceGeneration, fingerprint: 'fingerprint-1' });
      expect(store.getSourcePageState(sourceId)?.nextCursor).toBeUndefined();
      expect(store.listSources()[0]).toMatchObject({ generation: current.sourceGeneration, entityCount: 1, updateAvailable: true, truncated: true });
      expect(store.getSnapshot(sourceId)).toMatchObject({
        sourceGeneration: current.sourceGeneration, truncated: true, entities: [{ nativeId: 'kept' }],
        locations: [{ nativeId: 'kept', relativePath: 'kept.jsonl', rowOrdinal: '2' }],
      });
    } finally {
      store.close();
    }
  });

  it('orders by provider activity by default and keeps product titles separate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-order-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    store.syncSources([setting]);
    store.replaceSnapshot(sourceId, {
      schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'scan-1', snapshotId: 'snapshot-1',
      capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: false,
      entities: [
        { sourceId, nativeId: 'old', kind: 'session', label: 'Old', vendorTitle: 'Old', titleSource: 'provider', startedAt: '2026-10-01T00:00:00.000Z', activityAt: '2026-10-02T00:00:00.000Z', relationship: 'root', confidence: 'source' },
        { sourceId, nativeId: 'new', kind: 'session', label: 'New', vendorTitle: 'New', titleSource: 'provider', startedAt: '2026-10-01T00:00:00.000Z', activityAt: '2026-10-07T00:00:00.000Z', relationship: 'root', confidence: 'source' },
      ],
      relations: [],
      locations: [
        { nativeId: 'old', relativePath: 'old.jsonl', rowOrdinal: '0' },
        { nativeId: 'new', relativePath: 'new.jsonl', rowOrdinal: '0' },
      ],
    }, 'fingerprint-1');
    expect(store.getChildren(sourceId).map((entity) => entity.nativeId)).toEqual(['new', 'old']);
    expect(store.getChildren(sourceId, undefined, 'title').map((entity) => entity.nativeId)).toEqual(['new', 'old']);
    store.setProductTitle(sourceId, 'old', 'Pinned investigation');
    expect(store.getChildren(sourceId, undefined, 'title').map((entity) => entity.label)).toEqual(['New', 'Pinned investigation']);
    expect(store.getChildren(sourceId, undefined, 'title')[1]).toMatchObject({ productTitle: 'Pinned investigation', vendorTitle: 'Old', titleSource: 'provider' });
    store.clearProductTitle(sourceId, 'old');
    store.close();
  });

  it('reconciles parent edges when a continuation page arrives after its child', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-page-relations-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    store.syncSources([setting]);
    const entity = (nativeId: string, relationship: 'root' | 'subagent', parentNativeId?: string) => ({
      sourceId, nativeId, kind: 'thread' as const, label: nativeId, relationship, confidence: 'source' as const,
      ...(parentNativeId === undefined ? {} : { parentNativeId }),
    });
    store.replaceSnapshot(sourceId, { schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'page-1', snapshotId: 'page-1', capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: true, nextCursor: 'v1:fixture:1', entities: [entity('child', 'subagent')], relations: [{ sourceId, fromNativeId: 'child', toNativeId: 'parent', kind: 'parent' }], locations: [{ nativeId: 'child', relativePath: 'child.jsonl', rowOrdinal: '0' }] }, 'v1:fixture');
    store.appendSnapshot(sourceId, { schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'page-2', snapshotId: 'page-2', capturedAt: '2026-10-08T00:01:00.000Z', redaction: 'metadata-only', truncated: false, entities: [entity('parent', 'root')], relations: [], locations: [{ nativeId: 'parent', relativePath: 'parent.jsonl', rowOrdinal: '0' }] }, 'v1:fixture');
    expect(store.getChildren(sourceId).map((item) => item.nativeId)).toEqual(['parent']);
    expect(store.getChildren(sourceId, 'parent').map((item) => item.nativeId)).toEqual(['child']);
    store.close();
  });

  it('rolls back an incremental catalog page when its row violates the catalog contract', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-page-rollback-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const store = await CatalogStore.open(dbPath);
    store.syncSources([setting]);
    const entity = { sourceId, nativeId: 'existing', kind: 'thread' as const, label: 'Existing', relationship: 'root' as const, confidence: 'source' as const };
    store.replaceSnapshot(sourceId, {
      schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'page-1', snapshotId: 'page-1',
      capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only', truncated: true, nextCursor: 'v1:fixture:1',
      entities: [entity], relations: [], locations: [{ nativeId: 'existing', relativePath: 'existing.jsonl', rowOrdinal: '0' }],
    }, 'v1:fixture');
    const invalidPage = {
      schemaVersion: 1, provider: 'generic', sourceId, sourceGeneration: 'page-2', snapshotId: 'page-2',
      capturedAt: '2026-10-08T00:01:00.000Z', redaction: 'metadata-only', truncated: false, entities: [{ ...entity, nativeId: 'invalid', kind: undefined }],
      relations: [], locations: [{ nativeId: 'invalid', relativePath: 'invalid.jsonl', rowOrdinal: '0' }],
    } as never;
    expect(() => store.appendSnapshot(sourceId, invalidPage, 'v1:fixture')).toThrow();
    expect(store.getSnapshot(sourceId)).toMatchObject({ sourceGeneration: 'g-1', entities: [expect.objectContaining({ nativeId: 'existing' })] });
    expect(store.listSources()[0]).toMatchObject({ generation: 'g-1', truncated: true, nextCursor: 'v1:fixture:1' });
    store.close();
  });

  it('reads Codex state metadata and spawn edges without writing the provider database', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-codex-native-'));
    cleanup.push(root);
    const sessions = join(root, 'sessions');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(sessions));
    const rollout = join(sessions, 'rollout-2026-10-08T00-00-00-child.jsonl');
    await writeFile(rollout, JSON.stringify({ private: 'body' }), 'utf8');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(root, 'state_5.sqlite'));
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, title TEXT NOT NULL, preview TEXT NOT NULL,
        recency_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT NOT NULL, child_thread_id TEXT PRIMARY KEY, status TEXT NOT NULL);
    `);
    db.prepare('INSERT INTO threads(id, rollout_path, created_at, updated_at, title, preview, recency_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('root-1', join(sessions, 'root.jsonl'), 1_000, 1_100, 'Root title', 'root preview', 1_200);
    db.prepare('INSERT INTO threads(id, rollout_path, created_at, updated_at, title, preview, recency_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('child-1', rollout, 1_300, 1_500, '', 'child preview', 1_600);
    db.prepare('INSERT INTO thread_spawn_edges(parent_thread_id, child_thread_id, status) VALUES (?, ?, ?)').run('root-1', 'child-1', 'open');
    db.close();

    const setting: AuthorizedSourceSetting = { provider: 'codex', rootUri: pathToFileURL(root).toString() };
    const result = await createSessionNavigatorProvider(setting).scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    expect(result.snapshot.entities).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeId: 'child-1', firstMessagePreview: 'child preview', relationship: 'subagent', parentNativeId: 'root-1' }),
    ]));
    expect(result.snapshot.relations).toEqual(expect.arrayContaining([expect.objectContaining({ fromNativeId: 'child-1', toNativeId: 'root-1', kind: 'parent' })]));
    expect(JSON.stringify(result.snapshot)).not.toContain('private');

    const stateFileSetting: AuthorizedSourceSetting = { provider: 'codex', rootUri: pathToFileURL(join(root, 'state_5.sqlite')).toString() };
    const stateFileResult = await createSessionNavigatorProvider(stateFileSetting).scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    expect(stateFileResult.snapshot.entities).toEqual(expect.arrayContaining([expect.objectContaining({ nativeId: 'child-1', relationship: 'subagent' })]));

    const stateHome = join(root, 'separate-state');
    await mkdir(stateHome);
    await copyFile(join(root, 'state_5.sqlite'), join(stateHome, 'state_5.sqlite'));
    await writeFile(join(root, 'session_index.jsonl'), JSON.stringify({ thread_id: 'child-1', thread_name: 'Title in provider home' }));
    const separated = createSessionNavigatorProvider({ ...setting, stateRootUri: pathToFileURL(stateHome).toString() });
    const separatedResult = await separated.scan(new AbortController().signal, { maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000 });
    expect(separatedResult.snapshot.entities).toEqual(expect.arrayContaining([expect.objectContaining({ nativeId: 'child-1', vendorTitle: 'Title in provider home' })]));
    const legacy = createSessionNavigatorProvider({ provider: 'codex', rootUri: pathToFileURL(sessions).toString() });
    const legacyResult = await legacy.scan(new AbortController().signal, { maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000 });
    expect(legacyResult.snapshot.entities).toEqual(expect.arrayContaining([expect.objectContaining({ nativeId: 'child-1', vendorTitle: 'Title in provider home' })]));
  });

  it('pages Codex threads by a bounded raw-row cursor instead of raising the first-load limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-codex-pages-'));
    cleanup.push(root);
    const sessions = join(root, 'sessions');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(sessions));
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(root, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, recency_at INTEGER NOT NULL, title TEXT NOT NULL, preview TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);');
    for (const [id, recency] of [['s-1', 3000], ['s-2', 2000], ['s-3', 1000]] as const) {
      const file = join(sessions, id + '.jsonl');
      await writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id } }), 'utf8');
      db.prepare('INSERT INTO threads(id, rollout_path, created_at, updated_at, recency_at, title, preview) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, file, recency, recency, recency, id, id + ' preview');
    }
    db.close();
    const provider = createSessionNavigatorProvider({ provider: 'codex', rootUri: pathToFileURL(root).toString() });
    const budget = { maxEntities: 2, maxRelations: 8, maxRecords: 3, maxFiles: 8, maxBytes: 100_000, maxMilliseconds: 2_000 };
    const first = await provider.scanPage!(new AbortController().signal, budget);
    expect(first.snapshot.entities.map((entity) => entity.nativeId)).toEqual(['s-1', 's-2']);
    expect(first.nextCursor).toMatch(/^v1:[a-f0-9]+:2$/u);
    const second = await provider.scanPage!(new AbortController().signal, budget, first.nextCursor);
    expect(second.snapshot.entities.map((entity) => entity.nativeId)).toEqual(['s-3']);
    expect(second.nextCursor).toBeUndefined();
  });

  it('anchors parent and child Codex threads to their own session metadata in a shared rollout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-codex-shared-rollout-'));
    cleanup.push(root);
    const sessions = join(root, 'sessions');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(sessions));
    const rollout = join(sessions, 'rollout-shared.jsonl');
    await writeFile(rollout, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'root-1' } }),
      JSON.stringify({ type: 'session_meta', payload: { id: 'child-1', forked_from_ordinal_exclusive: 0 } }),
    ].join('\n'), 'utf8');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(root, 'state_5.sqlite'));
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, title TEXT NOT NULL, preview TEXT NOT NULL,
        recency_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT NOT NULL, child_thread_id TEXT PRIMARY KEY, status TEXT NOT NULL);
    `);
    for (const row of [
      ['root-1', 1_000, 1_100, 'Root title', 'root preview', 1_200],
      ['child-1', 1_300, 1_500, '', 'child preview', 1_600],
    ] as const) {
      db.prepare('INSERT INTO threads(id, rollout_path, created_at, updated_at, title, preview, recency_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(row[0], rollout, row[1], row[2], row[3], row[4], row[5]);
    }
    db.prepare('INSERT INTO thread_spawn_edges(parent_thread_id, child_thread_id, status) VALUES (?, ?, ?)').run('root-1', 'child-1', 'open');
    db.close();

    const result = await createSessionNavigatorProvider({ provider: 'codex', rootUri: pathToFileURL(root).toString() }).scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 20, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    expect(result.snapshot.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeId: 'root-1', relativePath: join('sessions', 'rollout-shared.jsonl'), rowOrdinal: '0' }),
      expect.objectContaining({ nativeId: 'child-1', relativePath: join('sessions', 'rollout-shared.jsonl'), rowOrdinal: '1' }),
    ]));
  });

  it('detects WAL-only commits and reads committed metadata without checkpointing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-wal-'));
    cleanup.push(root);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(root, 'state_5.sqlite'));
    try {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE threads (id TEXT, rollout_path TEXT, updated_at INTEGER, title TEXT);');
      db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run('s1', join(root, 's1.jsonl'), 1000, 'Before');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const provider = createSessionNavigatorProvider({ provider: 'codex', rootUri: pathToFileURL(root).toString() });
      const before = await provider.probe(new AbortController().signal);
      const mainBytes = await readFile(join(root, 'state_5.sqlite'));
      db.exec("UPDATE threads SET title='After', updated_at=2000");
      expect(await readFile(join(root, 'state_5.sqlite'))).toEqual(mainBytes);
      expect(await provider.probe(new AbortController().signal)).not.toBe(before);
      const snapshot = await provider.scan(new AbortController().signal, { maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000 });
      expect(snapshot.snapshot.entities[0]?.vendorTitle).toBe('After');
      expect(await readFile(join(root, 'state_5.sqlite'))).toEqual(mainBytes);
    } finally { db.close(); }
  });

  it('cancels a scan before it reads a source', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-cancel-'));
    cleanup.push(root);
    const controller = new AbortController();
    controller.abort();
    const provider = createSessionNavigatorProvider({ provider: 'generic', rootUri: pathToFileURL(root).toString() });
    await expect(provider.scan(controller.signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 10, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000,
    })).rejects.toThrow('cancelled');
  });

  it('keeps Claude message UUIDs out of the session identity graph', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-claude-session-'));
    cleanup.push(root);
    await writeFile(join(root, 'session.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: 'session-1', id: 'message-1', parentUuid: 'message-0', customTitle: 'Claude session' }),
      JSON.stringify({ type: 'assistant', sessionId: 'session-1', id: 'message-2', parentUuid: 'message-1', summary: 'message summary' }),
    ].join('\n'), 'utf8');
    const result = await createSessionNavigatorProvider({ provider: 'claude', rootUri: pathToFileURL(root).toString() }).scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 20, maxFiles: 4, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    expect(result.snapshot.entities.map((entity) => entity.nativeId)).toEqual(['session-1']);
    expect(result.snapshot.relations).toEqual([]);
  });

  it('links Claude Agent-tool transcripts under their parent session directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-claude-subagents-'));
    cleanup.push(root);
    const parentId = 'parent-session-1';
    const parentDir = join(root, parentId);
    const subagentsDir = join(parentDir, 'subagents');
    await mkdir(subagentsDir, { recursive: true });
    await writeFile(join(root, parentId + '.jsonl'), JSON.stringify({
      type: 'user', sessionId: parentId, timestamp: '2026-10-08T03:00:00.000Z', customTitle: 'Parent session',
    }), 'utf8');
    await writeFile(join(subagentsDir, 'agent-worker-1.jsonl'), JSON.stringify({
      type: 'user', sessionId: 'worker-session', agentId: 'worker-1', isSidechain: true,
      timestamp: '2026-10-08T03:01:00.000Z', message: { role: 'user', content: 'child task' },
    }), 'utf8');

    const result = await createSessionNavigatorProvider({ provider: 'claude', rootUri: pathToFileURL(root).toString() }).scan(new AbortController().signal, {
      maxEntities: 10, maxRelations: 10, maxRecords: 20, maxFiles: 10, maxBytes: 100_000, maxMilliseconds: 2_000,
    });
    expect(result.snapshot.entities).toEqual(expect.arrayContaining([
      expect.objectContaining({ nativeId: parentId, relationship: 'root' }),
      expect.objectContaining({ nativeId: `subagent:${parentId}:worker-1`, relationship: 'subagent', parentNativeId: parentId }),
    ]));
    expect(result.snapshot.relations).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromNativeId: `subagent:${parentId}:worker-1`, toNativeId: parentId, kind: 'parent' }),
    ]));
  });

  it('pages Claude transcripts by activity without rescanning an unbounded entity set', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-claude-pages-'));
    cleanup.push(root);
    for (const [id, timestamp] of [['claude-1', '2026-10-08T03:00:00.000Z'], ['claude-2', '2026-10-08T02:00:00.000Z'], ['claude-3', '2026-10-08T01:00:00.000Z']] as const) {
      await writeFile(join(root, id + '.jsonl'), JSON.stringify({ type: 'user', sessionId: id, timestamp, message: { role: 'user', content: id } }), 'utf8');
    }
    const provider = createSessionNavigatorProvider({ provider: 'claude', rootUri: pathToFileURL(root).toString() });
    const budget = { maxEntities: 20, maxRelations: 20, maxRecords: 20, maxFiles: 2, maxBytes: 100_000, maxMilliseconds: 2_000 };
    const first = await provider.scanPage!(new AbortController().signal, budget);
    expect(first.snapshot.entities).toHaveLength(2);
    expect(first.nextCursor).toMatch(/^v1:[a-f0-9]+:2$/u);
    const second = await provider.scanPage!(new AbortController().signal, budget, first.nextCursor);
    expect(second.snapshot.entities).toHaveLength(1);
    expect([...first.snapshot.entities, ...second.snapshot.entities].map((entity) => entity.nativeId)).toHaveLength(3);
    expect(second.nextCursor).toBeUndefined();
  });

  it('keeps Claude page fingerprints stable when the source exceeds the discovery cap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-claude-large-pages-'));
    cleanup.push(root);
    const rootInfo = await fsPromises.lstat(root);
    const fileInfo = {
      isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
      size: 1, mtimeMs: 1_700_000_000_000,
    } as unknown as Awaited<ReturnType<typeof fsPromises.lstat>>;
    const entries = Array.from({ length: 8_193 }, (_, index) => ({
      name: 'session-' + String(index).padStart(5, '0') + '.jsonl',
      isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
    })) as unknown as Awaited<ReturnType<typeof fsPromises.readdir>>;
    vi.mocked(fsPromises.lstat).mockImplementation(async (path) => String(path) === root ? rootInfo : fileInfo);
    vi.mocked(fsPromises.readdir).mockResolvedValue(entries);
    const limits = { ...DEFAULT_SESSION_NAVIGATOR_BUDGET, maxMilliseconds: 30_000 };
    const first = await collectClaudeFiles(root, new MetadataBudget(limits, new AbortController().signal));
    const second = await collectClaudeFiles(root, new MetadataBudget(limits, new AbortController().signal), 64);
    const terminal = await collectClaudeFiles(root, new MetadataBudget(limits, new AbortController().signal), 8_192);

    expect(first.allFiles).toHaveLength(second.allFiles.length);
    expect(claudeFingerprint(first.allFiles)).toBe(claudeFingerprint(second.allFiles));
    expect(terminal.files).toHaveLength(1);
    expect(terminal.hasMore).toBe(false);
  });

  it('rejects a replacement based on an older generation after another catalog writer commits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'jsonlview-session-catalog-replace-cas-'));
    cleanup.push(root);
    const dbPath = join(root, 'catalog.sqlite');
    const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: pathToFileURL(root).toString() };
    const sourceId = sourceIdFor(setting);
    const first = await CatalogStore.open(dbPath);
    const second = await CatalogStore.open(dbPath);
    first.syncSources([setting]);
    const snapshot = (label: string) => ({
      schemaVersion: 1 as const, provider: 'generic' as const, sourceId, sourceGeneration: label, snapshotId: label,
      capturedAt: '2026-10-08T00:00:00.000Z', redaction: 'metadata-only' as const, truncated: false,
      entities: [{ sourceId, nativeId: label, kind: 'session' as const, label, confidence: 'source' as const }], relations: [], locations: [],
    });
    const initial = first.getSourcePageState(sourceId);
    if (initial === undefined) throw new Error('expected source state');
    second.replaceSnapshot(sourceId, snapshot('newer'), 'fingerprint-newer', { expectedGeneration: initial.generation });
    expect(() => first.replaceSnapshot(sourceId, snapshot('stale'), 'fingerprint-stale', { expectedGeneration: initial.generation })).toThrow('stale');
    expect(first.getSnapshot(sourceId)?.entities.map((entity) => entity.nativeId)).toEqual(['newer']);
    first.close();
    second.close();
  });
});
