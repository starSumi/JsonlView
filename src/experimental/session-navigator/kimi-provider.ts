import { createHash } from 'node:crypto';
import { lstat, open, opendir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NavigationBudget, NavigationEntity, NavigationRelation } from '../navigation-contract';
import { isMetadataRecord, MetadataBudget, metadataText } from './provider-metadata';
import { sourceIdFor } from './source-config';
import { SessionSourceChangedError } from './provider-errors';
import { inventoryKimiServerJournals, type KimiServerJournalEntry, readKimiServerMetadata, resolveKimiServerEvents } from './kimi-server-journal';
import { DEFAULT_SESSION_NAVIGATOR_BUDGET, type AuthorizedSourceSetting, type NavigatorLocation, type NavigatorSnapshot, type SessionNavigatorBudget, type SessionNavigatorProvider, type SessionNavigatorScanResult } from './types';

const MAX_INVENTORY = 4_096;
const MAX_DIRECTORY_ENTRIES = 16_384;
const MAX_STATE_BYTES = 64 * 1_024;
const KIMI_INDEX_DIRECTORIES = new Set(['.index-cache', '.index-dirty']);
interface WireEntry { kind: 'wire'; sessionKey: string; agentId: string; relativePath: string; statePath?: string; activityMs: number; signature: string }
type SessionEntry = WireEntry | KimiServerJournalEntry;
interface Inventory { entries: SessionEntry[]; fingerprint: string; partial: boolean }
interface Discovery { entries: number; partial: boolean; budget: MetadataBudget }
interface ProbeFlight { readonly signal: AbortSignal; readonly result: Promise<Inventory> }
interface ProbedInventory { readonly signal: AbortSignal; readonly inventory: Inventory }

/** Authorized homes read state metadata; explicit server roots sample journal metadata only. */
export class KimiSessionNavigatorProvider implements SessionNavigatorProvider {
  public readonly provider = 'kimi' as const;
  public readonly sourceId: string;
  public readonly rootUri: string;
  private readonly rootPath: string;
  #probedInventory: ProbedInventory | undefined;
  #probeFlight: ProbeFlight | undefined;

  public constructor(setting: AuthorizedSourceSetting) {
    const root = new URL(setting.rootUri);
    if (root.protocol !== 'file:') throw new Error('Session navigator sources must use file URIs.');
    this.rootUri = setting.rootUri;
    this.rootPath = fileURLToPath(root);
    this.sourceId = sourceIdFor(setting);
  }

  public async probe(signal: AbortSignal): Promise<string> {
    const budget = new MetadataBudget(DEFAULT_SESSION_NAVIGATOR_BUDGET, signal);
    budget.check();
    let flight = this.#probeFlight;
    if (flight === undefined || flight.signal.aborted) {
      const result = this.inventory(budget).then(inventory => {
        budget.check();
        this.#probedInventory = { signal, inventory };
        return inventory;
      });
      flight = { signal, result };
      this.#probeFlight = flight;
    }
    try {
      const inventory = await flight.result;
      budget.check();
      return inventory.fingerprint;
    } finally {
      if (this.#probeFlight === flight) this.#probeFlight = undefined;
    }
  }

  public async scan(signal: AbortSignal, budget: SessionNavigatorBudget, expectedFingerprint?: string): Promise<SessionNavigatorScanResult> {
    return this.scanPage(signal, budget, undefined, expectedFingerprint);
  }

  public async readSnapshot(signal: AbortSignal, budget: Required<NavigationBudget>): Promise<NavigatorSnapshot> {
    return (await this.scan(signal, { ...DEFAULT_SESSION_NAVIGATOR_BUDGET, ...budget })).snapshot;
  }

  public async scanPage(signal: AbortSignal, limits: SessionNavigatorBudget, cursor?: string, expectedFingerprint?: string): Promise<SessionNavigatorScanResult> {
    const started = Date.now();
    const budget = new MetadataBudget(limits, signal);
    const cached = this.#probedInventory;
    const probedInventory = cursor === undefined && cached !== undefined && !cached.signal.aborted
      && (expectedFingerprint === undefined || cached.inventory.fingerprint === expectedFingerprint)
      ? cached.inventory : undefined;
    if (cursor === undefined) this.#probedInventory = undefined;
    const inventory = probedInventory ?? await this.inventory(budget);
    const offset = decodeCursor(cursor, inventory.fingerprint);
    if (offset > inventory.entries.length) throw new Error('Kimi navigator continuation is out of range.');
    const entities: NavigationEntity[] = [];
    const relations: NavigationRelation[] = [];
    const locations: NavigatorLocation[] = [];
    const states = new Map<string, Record<string, unknown>>();
    let consumed = 0;
    let partial = inventory.partial;
    for (const entry of inventory.entries.slice(offset, offset + Math.max(0, Math.min(limits.maxFiles, limits.maxEntities)))) {
      if (!budget.check()) break;
      const stateKey = entry.kind === 'server' ? 'server\0' + entry.journalPath + '\0' + (entry.fallbackStatePath ?? '')
        : 'wire\0' + (entry.statePath ?? entry.sessionKey);
      let state = states.get(stateKey);
      if (state === undefined) {
        if (!budget.available()) break;
        if (entry.kind === 'server') {
          const server = await readKimiServerMetadata(entry, budget);
          const legacy = entry.fallbackStatePath === undefined ? undefined : await readState(entry.fallbackStatePath, budget);
          state = { ...(legacy?.state ?? {}), ...server.state };
          partial ||= server.partial || (legacy?.partial ?? false);
        } else {
          const result = await readState(entry.statePath, budget);
          state = result.state;
          partial ||= result.partial;
        }
        states.set(stateKey, state);
      }
      if (!budget.check()) break;
      const entity = this.entity(entry, state);
      if (entity.parentNativeId !== undefined) {
        if (relations.length < limits.maxRelations) relations.push({ sourceId: this.sourceId, fromNativeId: entity.parentNativeId, toNativeId: entity.nativeId, kind: 'parent' });
        else { delete entity.parentNativeId; entity.relationship = 'orphan'; partial = true; }
      }
      entities.push(entity);
      locations.push({ nativeId: entity.nativeId, relativePath: entry.relativePath, rowOrdinal: '0' });
      consumed += 1;
    }
    budget.check();
    const hasMore = offset + consumed < inventory.entries.length;
    const nextCursor = hasMore && consumed > 0 && !inventory.partial ? 'kimi-v1:' + inventory.fingerprint + ':' + String(offset + consumed) : undefined;
    const capturedAt = new Date().toISOString();
    const generation = 'scan-' + digest(this.sourceId + '\0' + inventory.fingerprint + '\0' + String(offset) + '\0' + capturedAt);
    const truncated = partial || budget.truncated || hasMore;
    const snapshot: NavigatorSnapshot = Object.freeze({
      schemaVersion: 1, provider: this.provider, sourceId: this.sourceId, snapshotId: generation, sourceGeneration: generation, capturedAt, redaction: 'metadata-only',
      entities: Object.freeze(entities.map((entity) => Object.freeze(entity))), relations: Object.freeze(relations.map((relation) => Object.freeze(relation))), locations: Object.freeze(locations.map((location) => Object.freeze(location))), truncated,
      ...(truncated ? { truncatedReason: Date.now() - started >= limits.maxMilliseconds ? 'time_limit' as const : 'record_limit' as const } : {}),
      ...(nextCursor === undefined ? {} : { nextCursor }),
    });
    return { snapshot, fingerprint: inventory.fingerprint, ...(nextCursor === undefined ? {} : { nextCursor }) };
  }

  private entity(entry: SessionEntry, state: Record<string, unknown>): NavigationEntity {
    const main = entry.agentId === 'main';
    const agentValue = isMetadataRecord(state.agents) && Object.hasOwn(state.agents, entry.agentId) ? state.agents[entry.agentId] : undefined;
    const agent = isMetadataRecord(agentValue) ? agentValue : {};
    const parent = safeAgentId(agent.parentAgentId);
    const parentNativeId = !main && parent !== undefined && parent !== entry.agentId ? nativeId(entry.sessionKey, parent) : undefined;
    const currentTitle = main ? boundedText(state.title, 160) : undefined;
    const replaceablePlaceholder = currentTitle?.toLowerCase() === 'new session'
      && (state.titleKind === 'replaceable' || (state.titleKind === undefined && state.isCustomTitle !== true));
    const title = main ? (replaceablePlaceholder ? undefined : currentTitle) ?? boundedText(state.customTitle, 160) : undefined;
    const preview = main ? boundedText(state.lastPrompt, 240) : undefined;
    const startedAt = timestamp(state.createdAt);
    const activityAt = timestamp(state.updatedAt);
    const status = typeof state.lastTurnReason === 'string' && ['completed', 'cancelled', 'failed'].includes(state.lastTurnReason) ? state.lastTurnReason
      : entry.kind === 'server' && typeof state.status === 'string' ? state.status : undefined;
    return {
      sourceId: this.sourceId, nativeId: nativeId(entry.sessionKey, entry.agentId), kind: main ? 'session' : 'subagent',
      label: title ?? preview ?? (main ? 'Kimi session ' + digest(entry.sessionKey).slice(0, 12) : 'Kimi agent ' + entry.agentId),
      titleSource: title !== undefined ? 'provider' : preview !== undefined ? 'first-message' : 'id',
      ...(title === undefined ? {} : { vendorTitle: title }), ...(preview === undefined ? {} : { firstMessagePreview: preview }),
      ...(startedAt === undefined ? {} : { startedAt }), ...(activityAt === undefined ? {} : { activityAt, updatedAt: activityAt }),
      ...(status === undefined ? {} : { status }),
      ...(parentNativeId === undefined ? {} : { parentNativeId }),
      relationship: main ? 'root' : parentNativeId === undefined ? 'orphan' : 'subagent', confidence: 'source',
    };
  }

  private async inventory(budget: MetadataBudget): Promise<Inventory> {
    budget.check();
    if (!(await regularDirectory(this.rootPath))) throw new Error('Kimi navigator home must be a regular directory.');
    const hasHomeSessions = await regularDirectory(join(this.rootPath, 'sessions'));
    const serverEvents = await resolveKimiServerEvents(this.rootPath, hasHomeSessions);
    if (serverEvents !== undefined && !hasHomeSessions) {
      const inventory = await inventoryKimiServerJournals(this.rootPath, serverEvents, budget);
      inventory.entries.sort(compareEntries);
      return { ...inventory, fingerprint: digest(this.sourceId + '\nserver\n' + inventory.entries.map((entry) => entry.signature).join('\n')) };
    }
    const discovery: Discovery = { entries: 0, partial: false, budget };
    const entries: SessionEntry[] = [];
    const sessions = join(this.rootPath, 'sessions');
    for (const workspace of await directories(sessions, discovery, { sortByMtime: true, excludeNames: KIMI_INDEX_DIRECTORIES })) {
      for (const session of await directories(workspace, discovery, { sortByMtime: true })) {
        if (!budget.check() || entries.length >= MAX_INVENTORY) { discovery.partial = true; break; }
        const statePath = await stateFile(session);
        const state = statePath === undefined ? undefined : await regularFile(statePath);
        const sessionKey = relative(sessions, session).replaceAll('\\', '/');
        for (const agentPath of await directories(join(session, 'agents'), discovery)) {
          if (!budget.check() || entries.length >= MAX_INVENTORY) { discovery.partial = true; break; }
          const agentId = safeAgentId(relative(join(session, 'agents'), agentPath));
          if (agentId === undefined) { discovery.partial = true; continue; }
          const wirePath = join(agentPath, 'wire.jsonl');
          const wire = await regularFile(wirePath);
          if (wire === undefined) continue;
          const relativePath = relative(this.rootPath, wirePath).replaceAll('\\', '/');
          entries.push({ kind: 'wire', sessionKey, agentId, relativePath, ...(statePath === undefined ? {} : { statePath }), activityMs: Math.max(wire.mtimeMs, state?.mtimeMs ?? 0),
            signature: relativePath + '\0' + String(wire.size) + '\0' + String(wire.mtimeMs) + '\0' + (statePath === undefined ? '' : relative(this.rootPath, statePath)) + '\0' + String(state?.size) + '\0' + String(state?.mtimeMs) });
        }
      }
    }
    if (serverEvents !== undefined) {
      const journals = await inventoryKimiServerJournals(this.rootPath, serverEvents, budget);
      mergeServerJournals(entries, journals.entries);
      discovery.partial ||= journals.partial;
    }
    entries.sort(compareEntries);
    return { entries, partial: discovery.partial || budget.truncated, fingerprint: digest(this.sourceId + '\n' + entries.map((entry) => entry.signature).join('\n')) };
  }
}

function mergeServerJournals(entries: SessionEntry[], journals: readonly KimiServerJournalEntry[]): void {
  const legacyMainIndexes = new Map<string, number>();
  const canonicalSessionKeys = new Map<string, string>();
  const legacyStatePaths = new Map<string, string>();
  const legacySignatures = new Map<string, string>();
  for (const [index, entry] of entries.entries()) {
    if (entry.kind !== 'wire') continue;
    const sessionId = legacySessionId(entry.sessionKey);
    if (sessionId === undefined) continue;
    if (!canonicalSessionKeys.has(sessionId) || entry.agentId === 'main') canonicalSessionKeys.set(sessionId, entry.sessionKey);
    if (entry.statePath !== undefined && !legacyStatePaths.has(sessionId)) legacyStatePaths.set(sessionId, entry.statePath);
    if (!legacySignatures.has(sessionId) || entry.agentId === 'main') legacySignatures.set(sessionId, entry.signature);
    if (entry.agentId === 'main' && !legacyMainIndexes.has(sessionId)) legacyMainIndexes.set(sessionId, index);
  }
  for (const journal of journals) {
    const index = legacyMainIndexes.get(journal.journalSessionId);
    const canonicalSessionKey = canonicalSessionKeys.get(journal.journalSessionId) ?? journal.sessionKey;
    const fallbackStatePath = legacyStatePaths.get(journal.journalSessionId);
    const legacySignature = legacySignatures.get(journal.journalSessionId);
    if (index === undefined) {
      entries.push({ ...journal, sessionKey: canonicalSessionKey, ...(fallbackStatePath === undefined ? {} : { fallbackStatePath }),
        signature: journal.signature + '\0canonical:' + canonicalSessionKey + '\0legacy:' + (legacySignature ?? '') });
      continue;
    }
    const legacy = entries[index]!;
    const sessionKey = legacy.kind === 'wire' ? legacy.sessionKey : canonicalSessionKey;
    const statePath = legacy.kind === 'wire' ? legacy.statePath : fallbackStatePath;
    entries[index] = { ...journal, sessionKey, ...(statePath === undefined ? {} : { fallbackStatePath: statePath }),
      signature: journal.signature + '\0canonical:' + sessionKey + '\0state:' + (statePath ?? '') + '\0legacy:' + (legacySignature ?? '') };
  }
}

function legacySessionId(sessionKey: string): string | undefined {
  const segment = sessionKey.slice(sessionKey.lastIndexOf('/') + 1);
  if (!segment.startsWith('session_') || segment.length <= 'session_'.length) return undefined;
  for (const character of segment.slice('session_'.length)) {
    const code = character.charCodeAt(0);
    if (!((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || character === '_' || character === '-')) return undefined;
  }
  return segment;
}

function compareEntries(left: SessionEntry, right: SessionEntry): number { return right.activityMs - left.activityMs
  || (left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0); }

interface DirectoryOptions {
  readonly sortByMtime?: boolean;
  readonly excludeNames?: ReadonlySet<string>;
}

async function directories(path: string, discovery: Discovery, options: DirectoryOptions = {}): Promise<string[]> {
  if (!discovery.budget.check() || discovery.entries >= MAX_DIRECTORY_ENTRIES) { discovery.partial = true; return []; }
  if (!(await regularDirectory(path))) return [];
  const paths: string[] = [];
  try {
    const directory = await opendir(path);
    for await (const entry of directory) {
      if (!discovery.budget.check() || ++discovery.entries > MAX_DIRECTORY_ENTRIES) { discovery.partial = true; break; }
      if (options.excludeNames?.has(entry.name)) continue;
      if (entry.isDirectory() && !entry.isSymbolicLink()) paths.push(join(path, entry.name));
    }
  } catch { discovery.budget.check(); discovery.partial = true; }
  if (!options.sortByMtime) return paths.sort();
  const ranked = await Promise.all(paths.map(async (candidate) => ({
    path: candidate,
    mtimeMs: (await lstat(candidate).catch(() => undefined))?.mtimeMs ?? 0,
  })));
  return ranked.sort((left, right) => right.mtimeMs - left.mtimeMs
    || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)).map((item) => item.path);
}

async function regularDirectory(path: string): Promise<boolean> {
  const value = await lstat(path).catch(() => undefined);
  return value?.isDirectory() === true && !value.isSymbolicLink();
}
async function regularFile(path: string) {
  const value = await lstat(path).catch(() => undefined);
  return value?.isFile() === true && !value.isSymbolicLink() ? value : undefined;
}
async function stateFile(session: string): Promise<string | undefined> {
  const direct = join(session, 'state.json');
  if (await regularFile(direct)) return direct;
  const legacy = join(session, 'session-meta');
  if (!(await regularDirectory(legacy))) return undefined;
  const path = join(legacy, 'state.json');
  return await regularFile(path) ? path : undefined;
}

async function readState(path: string | undefined, budget: MetadataBudget): Promise<{ state: Record<string, unknown>; partial: boolean }> {
  if (path === undefined) return { state: {}, partial: true };
  budget.records += 1;
  const before = await regularFile(path);
  if (before === undefined || before.size > MAX_STATE_BYTES || before.size > budget.limits.maxBytes - budget.bytes) return { state: {}, partial: true };
  const file = await open(path, 'r').catch(() => undefined);
  if (file === undefined) return { state: {}, partial: true };
  try {
    const stat = await file.stat();
    if (stat.ino !== before.ino || stat.dev !== before.dev || stat.size !== before.size || stat.mtimeMs !== before.mtimeMs) return { state: {}, partial: true };
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    budget.bytes += bytesRead;
    if (bytesRead !== stat.size || !budget.check()) return { state: {}, partial: true };
    const after = await file.stat();
    const current = await regularFile(path);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || current?.ino !== stat.ino || current?.dev !== stat.dev) return { state: {}, partial: true };
    try {
      const state: unknown = JSON.parse(buffer.toString('utf8'));
      return isMetadataRecord(state) ? { state, partial: false } : { state: {}, partial: true };
    } catch { return { state: {}, partial: true }; }
  } finally { await file.close(); }
}

function digest(value: string): string { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function nativeId(sessionKey: string, agentId: string): string { return 'kimi:' + digest(sessionKey) + ':' + agentId; }
function safeAgentId(value: unknown): string | undefined { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(value) ? value : undefined; }
function boundedText(value: unknown, limit: number): string | undefined { return typeof value === 'string' ? metadataText(value.slice(0, limit * 4), limit) : undefined; }
function timestamp(value: unknown): string | undefined {
  const milliseconds = typeof value === 'number' ? value : typeof value === 'string' && value.length <= 64 ? Date.parse(value) : Number.NaN;
  return Number.isFinite(milliseconds) && Math.abs(milliseconds) <= 8.64e15 ? new Date(milliseconds).toISOString() : undefined;
}
function decodeCursor(cursor: string | undefined, fingerprint: string): number {
  if (cursor === undefined) return 0;
  const match = /^kimi-v1:([a-f0-9]{64}):(0|[1-9][0-9]{0,5})$/u.exec(cursor);
  if (match === null) throw new Error('Kimi navigator continuation is malformed.');
  if (match[1] !== fingerprint) throw new SessionSourceChangedError();
  return Number(match[2]);
}
