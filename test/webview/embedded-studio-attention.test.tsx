import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntity, SessionCatalogPort } from '../../src/application';
import { DocumentController, type JsonlSessionPort } from '../../src/extension/document-controller';
import { EmbeddedSessions, type EmbeddedSessionsPort } from '../../src/experimental/session-navigator/embedded-sessions';
import { sourceIdFor } from '../../src/experimental/session-navigator/source-config';
import type { AuthorizedSourceSetting } from '../../src/experimental/session-navigator/types';
import type { StudioSessionsReply, StudioSessionsRequest } from '../../src/shared/contracts/studio-sessions';
import type { IntakeStatusReply } from '../../src/shared/contracts/intake';
import { STUDIO_SESSION_PROVIDERS, isStudioSessionsReply } from '../../src/shared/contracts/studio-sessions';
import { validateWebviewRequest } from '../../src/shared/contracts/webview-request';
import { createProtocolEnvelope } from '../../src/shared/transport';
import type { ExtensionMessage, WebviewOutboundRequest } from '../../src/shared/types';
import { VsCodeMessageClient, type ProtocolSession } from '../../src/webview/protocol-client';
import type { ActiveAppDrawer } from '../../src/webview/features/app-shell/app-shell-state';
import type { StudioMcpUi } from '../../src/webview/features/app-shell/StudioMcp';
import { CollectionsSection, StudioSessionsDrawer, type StudioSessionsDrawerProps } from '../../src/webview/features/app-shell/StudioSessionsDrawer';
import { useEmbeddedStudio, type EmbeddedStudioController } from '../../src/webview/features/app-shell/use-embedded-studio';
import { sessionTreePageKey, sessionTreeRows, sessionTreeSourceTarget } from '../../src/webview/features/app-shell/session-tree-pages';
import type { StudioReaderToolsPresentation } from '../../src/webview/features/studio-reader/presentation';
import { OpsStore } from '../../src/extension/mcp/ops-store';

type Effect = { deps?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const hooks = vi.hoisted(() => ({ cursor: 0, dirty: false, slots: [] as unknown[], effects: [] as Array<() => void> }));
const grantId = '22222222-2222-4222-8222-222222222222';
const operationId = '11111111-1111-4111-8111-111111111111';
// Bounded Node hook host: real producer/client/guards/Host handler, without a DOM dependency.
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => a !== undefined && b !== undefined
    && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const useState = <T,>(initial?: T | (() => T)) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [hooks.slots[index], (next: T | ((previous: T) => T)) => {
      const previous = hooks.slots[index] as T;
      const value = typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
      if (!Object.is(previous, value)) { hooks.slots[index] = value; hooks.dirty = true; }
    }] as const;
  };
  const useRef = <T,>(initial: T) => {
    const index = hooks.cursor++; hooks.slots[index] ??= { current: initial };
    return hooks.slots[index] as { current: T };
  };
  const useMemo = <T,>(factory: () => T, deps?: readonly unknown[]) => {
    const index = hooks.cursor++; const prior = hooks.slots[index] as { value: T; deps?: readonly unknown[] } | undefined;
    if (prior === undefined || !same(prior.deps, deps)) hooks.slots[index] = { value: factory(), deps };
    return (hooks.slots[index] as { value: T }).value;
  };
  const useEffect = (setup: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const index = hooks.cursor++; const previous = hooks.slots[index] as Effect | undefined;
    if (previous !== undefined && same(previous.deps, deps)) return;
    const effect: Effect = { deps }; hooks.slots[index] = effect;
    hooks.effects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const replacements = { useState, useRef, useMemo, useEffect, useLayoutEffect: useEffect,
    useCallback: <T,>(callback: T, deps: readonly unknown[]) => useMemo(() => callback, deps) };
  return { ...react, ...replacements, default: { ...react, ...replacements } };
});

beforeEach(() => {
  hooks.cursor = 0; hooks.dirty = false; hooks.slots = []; hooks.effects = [];
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', getElementById: () => null }));
});
afterEach(() => {
  for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
  vi.unstubAllGlobals();
});

function HookHost(...args: Parameters<typeof useEmbeddedStudio>): EmbeddedStudioController {
  return useEmbeddedStudio(...args);
}

function fixture(leftPaneWidth?: number, readerTools?: StudioReaderToolsPresentation, initialRoute?: 'sessions' | 'collections' | 'previews', provider?: AuthorizedSourceSetting['provider']) {
  const settings: AuthorizedSourceSetting[] = [
    { provider: provider ?? 'codex', rootUri: 'file:///synthetic-codex-a' },
    { provider: provider ?? 'codex', rootUri: 'file:///synthetic-codex-b' },
    { provider: provider ?? 'claude', rootUri: 'file:///synthetic-claude' },
  ];
  let authorized = settings;
  const entities = settings.map((setting, index) => ({ sourceId: sourceIdFor(setting), generation: 'catalog-1',
    nativeId: `thread-${index}`, kind: 'session', label: `Synthetic ${index}`, provider: setting.provider } as CatalogEntity));
  const store = {
    listSources: () => entities.map(entity => ({ sourceId: entity.sourceId, generation: entity.generation,
      entityCount: 1, label: 'Synthetic source', capturedAt: '2026-11-15T00:00:00Z' })),
    getSourcePageState: () => ({ generation: 'catalog-1' }),
    getEntity: (sourceId: string, nativeId: string) => entities.find(entity => entity.sourceId === sourceId && entity.nativeId === nativeId),
    getChildrenPage: vi.fn((sourceId: string) => ({ generation: 'catalog-1', entities: entities.filter(entity => entity.sourceId === sourceId) })),
    hasChildren: () => false,
  } as unknown as SessionCatalogPort;
  let enabled = true;
  const port: EmbeddedSessionsPort = { isDisposed: () => false, isEnabled: () => enabled, settings: () => enabled ? authorized : [], registeredSettings: () => authorized,
    store: vi.fn(async () => store), status: () => undefined, checkedAt: () => undefined,
    visibleEntities: async rows => rows, refresh: vi.fn(async () => 'accepted' as const),
    loadMore: vi.fn<EmbeddedSessionsPort['loadMore']>().mockRejectedValue(new Error('Unexpected pagination')),
    open: vi.fn(async () => 'shown'),
    collections: vi.fn(async (_viewId, request) => request.type === 'connect'
      ? { version: 1 as const, revision: request.revision, type: 'source-grant' as const, grant: { grantId, displayName: 'Local Codex', sourceKind: 'agent' as const, providerId: 'codex' as const } }
      : request.type === 'source-grant-confirm'
        ? { version: 1 as const, revision: request.revision, type: 'done' as const, outcome: 'accepted' as const, selectedSourceId: entities[1]!.sourceId }
        : { version: 1 as const, revision: request.revision, type: 'done' as const, outcome: 'cancelled' as const }),
    enable: vi.fn(async () => { enabled = true; return true; }), attentionChanged: vi.fn() };
  const host = new EmbeddedSessions(port); host.attach('panel', true, true);
  const sent: WebviewOutboundRequest[] = [];
  let identity: ProtocolSession = { documentId: 'doc', generation: 'reader-1', epoch: 1 };
  let client = new VsCodeMessageClient({ postMessage: message => sent.push(message) }, identity);
  let drawer: ActiveAppDrawer = 'sessions'; let controller!: EmbeddedStudioController; let consumed = 0;
  let workspaceRoute = initialRoute;
  const results: Array<{ request: StudioSessionsRequest; reply: StudioSessionsReply }> = [];
  const commit = () => {
    let renders = 0;
    do {
      if (++renders > 20) throw new Error('Hook did not settle');
      hooks.cursor = 0; hooks.dirty = false;
      controller = HookHost(client, drawer, identity, next => {
        drawer = typeof next === 'function' ? next(drawer) : next; hooks.dirty = true;
      }, leftPaneWidth === undefined ? undefined : { leftPaneWidth, disabled: readerTools !== undefined, readerTools,
        ...(workspaceRoute === undefined ? {} : { workspaceRoute }), onNavigate: () => {} });
      for (const effect of hooks.effects.splice(0)) effect();
    } while (hooks.dirty);
  };
  const projection = () => (controller.port.drawers!.sessions as ReactElement<StudioSessionsDrawerProps>).props;
  const deliver = (wire: Extract<WebviewOutboundRequest, { type: 'SESSIONS_REQUEST' }>, reply: StudioSessionsReply) => {
    expect(isStudioSessionsReply(reply)).toBe(true);
    const accepted = client.accept(createProtocolEnvelope({ type: 'SESSIONS_RESULT', direction: 'host-to-webview', delivery: 'reply',
      documentId: wire.documentId, generation: wire.generation, ...(wire.epoch === undefined ? {} : { epoch: wire.epoch }),
      requestId: wire.requestId, payload: reply }));
    if (accepted === undefined) return false;
    expect(controller.receive(accepted)).toBe(true); commit(); return true;
  };
  const deliverIntake = (wire: Extract<WebviewOutboundRequest, { type: 'STUDIO_INTAKE' }>, reply: IntakeStatusReply) => {
    const accepted = client.accept(createProtocolEnvelope({ type: 'STUDIO_INTAKE_RESULT', direction: 'host-to-webview', delivery: 'reply',
      documentId: wire.documentId, generation: wire.generation, ...(wire.epoch === undefined ? {} : { epoch: wire.epoch }),
      requestId: wire.requestId, payload: reply }));
    if (accepted === undefined) return false;
    expect(controller.receive(accepted)).toBe(true); commit(); return true;
  };
  const changed = (eventIdentity = identity, reason?: string) => {
    const accepted = client.accept(createProtocolEnvelope({ type: 'SESSIONS_CHANGED', direction: 'host-to-webview', delivery: 'broadcast',
      ...eventIdentity, requestId: '', payload: { version: 1, ...(reason === undefined ? {} : { reason }) } }));
    if (accepted === undefined) return false;
    expect(controller.receive(accepted)).toBe(true); commit(); return true;
  };
  const flush = async () => {
    let count = 0;
    while (consumed < sent.length) {
      if (++count > 100) throw new Error('Message loop did not settle');
      const wire = sent[consumed++]!;
      if (wire.type !== 'SESSIONS_REQUEST') continue;
      const validated = validateWebviewRequest(wire);
      expect(validated.ok).toBe(true);
      if (validated.request?.type !== 'SESSIONS_REQUEST') throw new Error('Invalid Sessions producer envelope');
      const request = validated.request.payload;
      const reply = await host.handle('panel', request, new AbortController().signal, () => true);
      results.push({ request, reply }); deliver(wire, reply);
    }
  };
  const requests = () => sent.filter((wire): wire is Extract<WebviewOutboundRequest, { type: 'SESSIONS_REQUEST' }> => wire.type === 'SESSIONS_REQUEST');
  const noStale = () => expect(results.filter(({ reply }) => reply.type === 'done' && reply.outcome === 'stale')).toEqual([]);
  const declaredBeforeUse = () => {
    let declaration: Extract<StudioSessionsRequest, { type: 'attention' }> | undefined;
    for (const { payload } of requests()) {
      if (payload.type === 'attention') { declaration = payload; continue; }
      expect(declaration?.active).toBe(true);
      if (payload.type === 'list' && declaration !== undefined) {
        expect(payload.scope).toMatchObject({ provider: declaration.scope.provider, sort: declaration.scope.sort });
        if (payload.scope.sourceId !== undefined) expect(settings.some(setting => sourceIdFor(setting) === payload.scope.sourceId)).toBe(true);
      } else expect(payload.scope).toEqual(declaration?.scope);
      expect(payload.revision).toBe(declaration?.revision);
    }
  };
  commit();
  return { host, port, get client() { return client; }, ui: () => controller.port, entities, sent, results, projection, commit, flush, requests, noStale, declaredBeforeUse, deliver, deliverIntake, changed,
    receive: (message: ExtensionMessage) => { expect(controller.receive(message)).toBe(true); commit(); },
    revoke: () => { authorized = []; },
    disable: () => { enabled = false; },
    drawer: (next: ActiveAppDrawer) => { drawer = next; commit(); },
    route: (next: typeof workspaceRoute) => { workspaceRoute = next; commit(); },
    visibility: (visible: boolean) => {
      Object.assign(document, { visibilityState: visible ? 'visible' : 'hidden' });
      host.setPanelState('panel', true, visible); document.dispatchEvent(new Event('visibilitychange')); commit();
    },
    identity: (next: ProtocolSession) => { identity = next; client.setSession(next); commit(); },
    remount: () => {
      host.setPanelState('panel', false, false);
      for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
      hooks.cursor = 0; hooks.dirty = false; hooks.slots = []; hooks.effects = [];
      consumed = sent.length;
      host.setPanelState('panel', true, true);
      client = new VsCodeMessageClient({ postMessage: message => sent.push(message) }, identity);
      commit();
    },
  };
}

describe('Sessions projection admission', () => {
  it('C37 composes a second Pi branch read with exact Host authorization while retaining the first root', async () => {
    const f = fixture(undefined, undefined, undefined, 'pi'); await f.flush();
    const a = f.entities[0]!; const b = f.entities[1]!;
    f.projection().onScope({ provider: 'all', sourceId: a.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    const before = f.requests().length; const source = f.projection().sources.find(item => item.sourceId === b.sourceId)!;
    const target = sessionTreeSourceTarget(source, 'activity'); f.projection().onBranch!(target); f.commit(); await f.flush();
    expect(f.projection().scope.sourceId).toBe(a.sourceId); expect(f.projection().rows).toMatchObject([{ sourceId: a.sourceId }]);
    expect(f.projection().branchPages![sessionTreePageKey(target)]?.rows).toMatchObject([{ sourceId: b.sourceId }]);
    expect(f.requests().slice(before).every(wire => wire.payload.type === 'list')).toBe(true);
    expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.enable).not.toHaveBeenCalled(); expect(f.port.open).not.toHaveBeenCalled();
    f.revoke(); f.projection().onBranch!(target); f.commit(); await f.flush();
    expect(sessionTreeRows(f.projection().rows, f.projection().branchPages ?? {})).toEqual([]);
  });

  it.each(['accepted', 'shown', 'failed', 'stale', 'cancelled', 'unavailable'] as const)(
    'retains native continuation rows and the attention revision through catalog-page plus %s', async outcome => {
      const f = fixture(388); await f.flush();
      const source = f.projection().sources[0]!;
      f.projection().onScope({ provider: source.provider, sourceId: source.sourceId, sort: 'activity' }); f.commit(); await f.flush();
      const sources = f.projection().sources; const rows = f.projection().rows;
      f.projection().onRoot(); f.commit();
      let list = f.requests().at(-1)!;
      f.deliver(list, { version: 1, revision: list.payload.revision, type: 'page', enabled: true, sources, rows, nextCursor: 'old-root-cursor' });
      f.projection().onNext(); f.commit(); list = f.requests().at(-1)!;
      f.deliver(list, { version: 1, revision: list.payload.revision, type: 'page', enabled: true, sources, rows, nextCursor: 'old-next-cursor' });
      f.projection().onAction({ type: 'load-more', selected: { sourceId: source.sourceId, generation: source.generation } }); f.commit();
      const action = f.requests().at(-1)!; const start = f.requests().length;
      const before = f.projection();
      f.changed(undefined, 'catalog-page'); f.changed(undefined, 'catalog-page');
      expect(f.projection().rows).toBe(before.rows); expect(f.projection().sources).toMatchObject(before.sources.map(({ status: _status, ...source }) => source));
      expect(f.projection().catalogState).toBe('known');
      expect(f.requests()).toHaveLength(start);
      f.deliver(action, { version: 1, revision: action.payload.revision, type: 'done', outcome });
      const queries = f.requests().slice(start).filter(wire => wire.payload.type === 'list');
      expect(queries).toHaveLength(1);
      expect(queries[0]!.payload).toMatchObject({ type: 'list', revision: action.payload.revision, scope: before.scope });
      expect(queries[0]!.payload).not.toHaveProperty('cursor'); expect(queries[0]!.payload).not.toHaveProperty('parent');
      expect(f.requests().slice(start).some(wire => wire.payload.type === 'attention' || wire.payload.type === 'open')).toBe(false);
      const nextSource = { ...source, generation: 'catalog-2' };
      f.deliver(queries[0]!, { version: 1, revision: action.payload.revision, type: 'page', enabled: true,
        sources: sources.map(item => item.sourceId === source.sourceId ? nextSource : item), rows: rows.map(row => ({ ...row, generation: nextSource.generation })) });
      expect(f.projection()).toMatchObject({ busy: false, hasPrevious: false, catalogState: 'known' });
      expect(f.projection().status).toBe(outcome === 'accepted' || outcome === 'shown' ? undefined : `Session action: ${outcome}.`);
      expect(f.requests().slice(start).filter(wire => wire.payload.type === 'list')).toHaveLength(1);
      expect(f.projection().currentSession).toBeUndefined();
    });

  it.each(['failed', 'stale', 'cancelled', 'unavailable'] as const)('settles native non-commit %s without reading or reopening', async outcome => {
    const f = fixture(); await f.flush(); const before = f.projection(); const source = before.sources[0]!;
    f.projection().onAction({ type: 'load-more', selected: { sourceId: source.sourceId, generation: source.generation } }); f.commit();
    const action = f.requests().at(-1)!; const start = f.requests().length;
    f.deliver(action, { version: 1, revision: action.payload.revision, type: 'done', outcome });
    expect(f.requests()).toHaveLength(start); expect(f.projection().rows).toBe(before.rows);
    expect(f.projection()).toMatchObject({ busy: false, status: `Session action: ${outcome}.` });
  });

  it('coalesces native page/hint delivery during a fresh root read and rejects it after authority', async () => {
    const f = fixture(); await f.flush(); f.changed(undefined, 'catalog-page');
    const read = f.requests().at(-1)!; const start = f.requests().length;
    f.changed(undefined, 'catalog-hint'); f.changed(undefined, 'catalog-page');
    expect(f.requests()).toHaveLength(start);
    f.changed(undefined, 'future-unknown');
    expect(f.projection().rows).toEqual([]);
    f.deliver(read, { version: 1, revision: read.payload.revision, type: 'page', enabled: true, sources: [], rows: [] });
    expect(f.projection().rows).toEqual([]); expect(f.projection().catalogState).toBe('loading');
  });

  it('retries native current root once when a later page event overtakes an in-flight root', async () => {
    const f = fixture(); await f.flush(); f.changed(undefined, 'catalog-page'); const old = f.requests().at(-1)!;
    const start = f.requests().length; f.changed(undefined, 'catalog-page'); expect(f.requests()).toHaveLength(start);
    f.deliver(old, { version: 1, revision: old.payload.revision, type: 'done', outcome: 'stale' });
    const fresh = f.requests().at(-1)!;
    expect(fresh).not.toBe(old); expect(fresh.payload).toMatchObject({ type: 'list', revision: old.payload.revision });
    expect(fresh.payload).not.toHaveProperty('cursor'); expect(fresh.payload).not.toHaveProperty('parent');
    expect(f.requests().slice(start)).toHaveLength(1);
    f.deliver(fresh, { version: 1, revision: fresh.payload.revision, type: 'done', outcome: 'failed' });
    expect(f.requests().slice(start)).toHaveLength(1); expect(f.projection().busy).toBe(false);
  });

  it('redeclares a user route intent during native continuation without changing the left cohort', async () => {
    const f = fixture(388, undefined, 'sessions'); await f.flush();
    const before = f.projection(); const source = before.sources[0]!;
    f.projection().onAction({ type: 'load-more', selected: { sourceId: source.sourceId, generation: source.generation } }); f.commit();
    const action = f.requests().at(-1)!; const start = f.requests().length;
    f.route('collections');
    expect(f.requests().slice(start).find(wire => wire.payload.type === 'attention')?.payload).toMatchObject({
      type: 'attention', active: true, scope: before.scope, revision: action.payload.revision + 1,
    });
    expect(f.projection().rows).toBe(before.rows); expect(f.projection().sources).toBe(before.sources);
    expect(f.projection().busy).toBe(false);
    expect(f.deliver(action, { version: 1, revision: action.payload.revision, type: 'done', outcome: 'shown' })).toBe(false);
    expect(f.requests().slice(start).some(wire => wire.payload.type === 'open')).toBe(false);
  });

  it('admits a newer native B open while A continuation is pending and cancels the older action owner', async () => {
    const f = fixture(388); await f.flush(); const sources = f.projection().sources;
    const roots = sources.slice(0, 2).map((source, index) => ({ sourceId: source.sourceId, providerId: source.provider, generation: source.generation,
      nativeId: `new-${index}`, label: `New ${index}`, kind: 'session', hasChildren: false }));
    f.projection().onRoot(); f.commit(); let wire = f.requests().at(-1)!;
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources, rows: roots });
    f.projection().onAction({ type: 'load-more', selected: { sourceId: sources[0]!.sourceId, generation: sources[0]!.generation } }); f.commit();
    const a = f.requests().at(-1)!; f.changed(undefined, 'catalog-page');
    const b = roots[1]!;
    f.projection().onAction({ type: 'open', selected: { sourceId: b.sourceId, generation: b.generation, nativeId: b.nativeId } }); f.commit();
    wire = f.requests().at(-1)!;
    expect(wire.payload).toMatchObject({ type: 'open', selected: { sourceId: b.sourceId, generation: b.generation, nativeId: b.nativeId } });
    expect(f.deliver(a, { version: 1, revision: a.payload.revision, type: 'done', outcome: 'shown' })).toBe(false);
    expect(f.projection().busy).toBe(true); expect(f.projection().currentSession).toBeUndefined();
  });

  it('retains a native page notification off the Sessions route until a fresh root can be requested', async () => {
    const f = fixture(388, undefined, 'sessions'); await f.flush(); const before = f.projection();
    f.projection().onRoot(); f.commit(); let wire = f.requests().at(-1)!;
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: before.sources, rows: before.rows, nextCursor: 'old-root' });
    f.projection().onNext(); f.commit(); wire = f.requests().at(-1)!;
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: before.sources, rows: before.rows, nextCursor: 'older-root' });
    f.drawer('none'); f.route('collections'); const start = f.requests().length;
    f.changed(undefined, 'catalog-page');
    expect(f.requests()).toHaveLength(start);
    f.route('sessions'); const fresh = f.requests().at(-1)!;
    expect(fresh.payload).toMatchObject({ type: 'list' });
    expect(fresh.payload).not.toHaveProperty('cursor'); expect(fresh.payload).not.toHaveProperty('parent');
  });

  it('resumes native page branch restoration after attention suspends the in-flight current root', async () => {
    const f = fixture(); await f.flush(); const source = f.projection().sources[0]!;
    f.projection().onScope({ provider: source.provider, sourceId: source.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    const row = { ...f.projection().rows[0]!, hasChildren: true };
    f.projection().onRoot(); f.commit(); let wire = f.requests().at(-1)!;
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows: [row] });
    f.projection().onChildren(row); f.commit(); wire = f.requests().at(-1)!;
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows: [{ ...row, nativeId: 'child' }] });
    f.changed(undefined, 'catalog-page'); f.visibility(false); f.visibility(true); wire = f.requests().at(-1)!;
    expect(wire.payload).toMatchObject({ type: 'list' }); expect(wire.payload).not.toHaveProperty('cursor');
    const current = { ...source, generation: 'next-g' };
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [current], rows: [{ ...row, generation: current.generation }] });
    expect(f.requests().at(-1)!.payload).toMatchObject({ type: 'list', parent: {
      sourceId: source.sourceId, generation: current.generation, nativeId: row.nativeId,
    } });
    expect(f.requests().at(-1)!.payload).not.toHaveProperty('cursor');
  });

  it.each(['stale', 'cancelled', 'failed'] as const)('settles only the matching branch on %s and continues the sibling queue', async outcome => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    f.projection().onScope({ provider: source.provider, sourceId: source.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    const roots = ['a', 'b'].map(nativeId => ({ ...f.projection().rows[0]!, nativeId, label: nativeId, hasChildren: true }));
    f.projection().onRoot(); f.commit(); let wire = f.requests().at(-1)!;
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows: roots });
    const a = { ...roots[0]!, sort: 'activity' as const }; const b = { ...roots[1]!, sort: 'activity' as const };
    f.projection().onBranch!(a); f.commit(); wire = f.requests().at(-1)!;
    f.projection().onBranch!(b); f.commit();
    f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'done', outcome });
    expect(f.projection().branchPages?.[sessionTreePageKey(a)]).toMatchObject({ busy: false, status: `Branch: ${outcome}.` });
    expect(f.projection().branchPages?.[sessionTreePageKey(b)]).toMatchObject({ busy: true });
    const next = f.requests().at(-1)!;
    f.deliver(next, { version: 1, revision: next.payload.revision, type: 'page', enabled: true, sources: [source], rows: [{ ...roots[1]!, nativeId: 'child-b' }] });
    expect(f.projection().branchPages?.[sessionTreePageKey(b)]?.busy).toBe(false);
    expect(f.projection().rows).toEqual(roots);
    f.projection().onBranch!(b, Array.from({ length: 12 }, (_, index) => `cursor-${index}`)); f.commit();
    expect(f.projection().branchPages?.[sessionTreePageKey(b)]?.cursors).toHaveLength(8);
    expect(f.requests().at(-1)?.payload).toMatchObject({ parent: { nativeId: 'b' }, cursor: 'cursor-11' });
  });

  it('bounds queued pages and reuses a collapsed cache slot without expanding request fanout', async () => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    f.projection().onScope({ provider: source.provider, sourceId: source.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    const roots = Array.from({ length: 33 }, (_, index) => ({ ...f.projection().rows[0]!, nativeId: `parent-${index}`, label: `Parent ${index}`, hasChildren: true }));
    f.projection().onRoot(); f.commit(); const root = f.requests().at(-1)!;
    f.deliver(root, { version: 1, revision: root.payload.revision, type: 'page', enabled: true, sources: [source], rows: roots });
    const before = f.requests().length;
    for (const row of roots) { f.projection().onBranch!({ ...row, sort: 'activity' }); f.commit(); }
    expect(f.requests()).toHaveLength(before + 1);
    expect(Object.keys(f.projection().branchPages ?? {})).toHaveLength(32);
    f.projection().onBranchCollapse!({ ...roots[0]!, sort: 'activity' }); f.commit();
    f.projection().onBranch!({ ...roots[32]!, sort: 'activity' }); f.commit();
    expect(Object.keys(f.projection().branchPages ?? {})).toHaveLength(32);
    expect(f.requests()).toHaveLength(before + 2);
    expect(f.projection().rows).toEqual(roots);
  });

  it('serializes sibling expansions, retires collapsed late replies and leaves root paging independent', async () => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    const scope = { provider: source.provider, sourceId: source.sourceId, sort: 'activity' as const };
    f.projection().onScope(scope); f.commit(); await f.flush();
    const roots = ['parent-a', 'parent-b', 'local-aggregate'].map(nativeId => ({ ...f.projection().rows[0]!, nativeId, label: nativeId, hasChildren: true }));
    const deliver = (wire: ReturnType<typeof f.requests>[number], rows: typeof roots, nextCursor?: string) => f.deliver(wire, {
      version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows, ...(nextCursor ? { nextCursor } : {}) });
    f.projection().onRoot(); f.commit(); deliver(f.requests().at(-1)!, roots, 'root-next');
    const a = { ...roots[0]!, sort: scope.sort }; const b = { ...roots[1]!, sort: scope.sort };
    f.projection().onBranch!(a); f.commit(); const first = f.requests().at(-1)!;
    f.projection().onBranch!(b); f.commit();
    expect(f.requests().at(-1)).toBe(first);
    expect(f.projection().branchPages?.[sessionTreePageKey(a)]?.busy).toBe(true);
    expect(f.projection().branchPages?.[sessionTreePageKey(b)]?.busy).toBe(true);
    f.projection().onBranchCollapse!(a); f.commit(); const second = f.requests().at(-1)!;
    expect(second).not.toBe(first); expect(second.payload).toMatchObject({ parent: { nativeId: 'parent-b' } });
    expect(deliver(first, [{ ...roots[0]!, nativeId: 'late-a' }])).toBe(false);
    deliver(second, [{ ...roots[1]!, nativeId: 'child-b' }], 'b-next');
    expect(f.projection().branchPages?.[sessionTreePageKey(a)]).toMatchObject({ open: false, busy: false, rows: [] });
    expect(f.projection().branchPages?.[sessionTreePageKey(b)]).toMatchObject({ busy: false, rows: [{ nativeId: 'child-b' }] });
    f.projection().onBranch!(b, [undefined, 'b-next']); f.commit(); const late = f.requests().at(-1)!;
    f.projection().onNext(); f.commit(); const next = f.requests().at(-1)!;
    expect(next.payload).toMatchObject({ type: 'list', cursor: 'root-next' }); expect(next.payload).not.toHaveProperty('parent');
    expect(deliver(late, [{ ...roots[1]!, nativeId: 'obsolete-b' }])).toBe(false);
    deliver(next, [{ ...roots[0]!, nativeId: 'new-root' }]);
    expect(f.projection().rows).toMatchObject([{ nativeId: 'new-root' }]);
    expect(f.projection().branchPages).toEqual({});
  });

  it('keeps other source pages when expanding a source and purges revoked branches before late replies', async () => {
    const f = fixture(); await f.flush();
    const before = f.projection();
    const source = before.sources[1]!;
    const target = sessionTreeSourceTarget(source, before.scope.sort);
    f.projection().onBranch!(target); f.commit();
    const wire = f.requests().at(-1)!;
    expect(wire.payload).toMatchObject({ type: 'list', scope: { ...before.scope, sourceId: source.sourceId } });
    expect(f.projection().scope).toEqual(before.scope);
    await f.flush();
    expect(Object.keys(f.projection().branchPages ?? {})).toHaveLength(2);
    expect(f.projection().sources).toHaveLength(3);
    expect(f.projection().sources.map(item => item.sourceId)).toEqual(before.sources.map(item => item.sourceId));
    f.projection().onBranch!(target, [undefined]); f.commit(); const late = f.requests().at(-1)!;
    f.revoke(); f.changed(undefined, 'authority');
    expect(f.projection().branchPages).toEqual({}); expect(f.projection().rows).toEqual([]);
    expect(f.deliver(late, { version: 1, revision: late.payload.revision, type: 'page', enabled: true, sources: before.sources,
      rows: [{ providerId: source.provider, sourceId: source.sourceId, generation: source.generation, nativeId: 'revoked', kind: 'session', label: 'Revoked synthetic', hasChildren: false }] })).toBe(false);
    expect(f.projection().branchPages).toEqual({});
  });

  it('retains root parents and local aggregates when a child page arrives', async () => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    const scope = { provider: source.provider, sourceId: source.sourceId, sort: 'activity' as const };
    f.projection().onScope(scope); f.commit(); await f.flush();
    const base = f.projection().rows[0]!;
    const roots = ['parent-a', 'parent-b', 'local-aggregate'].map(nativeId => ({ ...base, nativeId, label: nativeId, hasChildren: true }));
    f.projection().onRoot(); f.commit();
    const rootRequest = f.requests().at(-1)!;
    f.deliver(rootRequest, { version: 1, revision: rootRequest.payload.revision, type: 'page', enabled: true,
      sources: [source], rows: roots, nextCursor: 'root-next' });
    f.projection().onChildren(roots[0]!); f.commit();
    const branchRequest = f.requests().at(-1)!;
    expect(branchRequest.payload).toMatchObject({ type: 'list', scope, parent: {
      sourceId: source.sourceId, generation: base.generation, nativeId: 'parent-a' } });
    f.deliver(branchRequest, { version: 1, revision: branchRequest.payload.revision, type: 'page', enabled: true,
      sources: [source], rows: [{ ...base, nativeId: 'child-a', label: 'child-a', hasChildren: true }], nextCursor: 'children-next' });
    expect(f.projection().rows).toEqual(roots);
    expect(f.projection()).toMatchObject({ scope, nested: false, hasNext: true, hasPrevious: false });
    f.projection().onNext(); f.commit();
    expect(f.requests().at(-1)!.payload).toMatchObject({ type: 'list', scope, cursor: 'root-next' });
    expect(f.requests().at(-1)!.payload).not.toHaveProperty('parent');
  });

  it('releases projection refresh ownership when the protocol replaces source identity before replies', async () => {
    const f = fixture(); await f.flush();
    f.changed();
    // setSession retires protocol pending IDs before attention can cancel their UI owners.
    f.identity({ documentId: 'doc', generation: 'reader-2', epoch: 2 });
    await f.flush();
    f.changed(); await f.flush();
    expect(f.projection().catalogState).toBe('known');
    expect(f.projection().sources.length).toBeGreaterThan(0);
    expect(f.projection().busy).toBe(false);
  });

  it.each(['drawer', 'identity', 'remount'] as const)('retires every independent projection on %s and rejects late replies', async change => {
    const f = fixture(); await f.flush();
    const before = f.requests().length;
    f.projection().onCollectionList?.('collection-a');
    f.projection().onCollectionDestinationsList?.();
    f.projection().onPreviewList?.(); f.commit();
    const reads = f.requests().slice(before);
    const previousClient = f.client;
    expect(previousClient.hasPending('sessions-collections')).toBe(true);
    expect(previousClient.hasPending('sessions-collection-destinations')).toBe(true);
    expect(previousClient.hasPending('sessions-previews')).toBe(true);
    if (change === 'drawer') f.drawer('history');
    else if (change === 'identity') f.identity({ documentId: 'doc', generation: 'reader-2', epoch: 2 });
    else f.remount();
    for (const lane of ['sessions-collections', 'sessions-collection-destinations', 'sessions-previews'] as const) expect(previousClient.hasPending(lane)).toBe(false);
    for (const wire of reads) expect(f.deliver(wire, { version: 1, revision: wire.payload.revision, type: 'done', outcome: 'cancelled' })).toBe(false);
  });

  it('replaces only the same projection target while keeping native action ownership', async () => {
    const f = fixture(); await f.flush();
    f.projection().onAction({ type: 'refresh' }); f.commit();
    const before = f.requests().length;
    f.projection().onCollectionList?.('collection-a');
    f.projection().onCollectionDestinationsList?.();
    f.projection().onPreviewList?.(); f.commit();
    const [oldCollection, destination, preview] = f.requests().slice(before);
    f.projection().onCollectionList?.('collection-b'); f.commit();
    expect(f.deliver(oldCollection!, { version: 1, revision: oldCollection!.payload.revision, type: 'collections', metadataRevision: '1', collections: [], entries: [] })).toBe(false);
    expect(f.deliver(destination!, { version: 1, revision: destination!.payload.revision, type: 'collections', metadataRevision: '2', collections: [], entries: [] })).toBe(true);
    expect(f.deliver(preview!, { version: 1, revision: preview!.payload.revision, type: 'previews', previews: [] })).toBe(true);
    expect(f.client.hasPending('sessions-action')).toBe(true);
    expect(f.client.hasPending('sessions-collections')).toBe(true);
  });

  it('replays catalog invalidation through real admission after overlapping projection reads settle', async () => {
    const f = fixture(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementation(async (_viewId, request) => request.type === 'previews-list'
      ? { version: 1, revision: request.revision, type: 'previews', previews: [] }
      : { version: 1, revision: request.revision, type: 'collections', metadataRevision: '1', collections: [], entries: [] });
    // Only Sessions requests use this reader port; the engine is outside this regression.
    const session = { getSummary: () => ({ snapshot: { documentId: 'doc', generation: 'reader-1', epoch: 1 } }) } as unknown as JsonlSessionPort;
    const admission = new DocumentController(session, { postMessage: async message => {
      if (message.type === 'SESSIONS_RESULT') {
        const wire = f.requests().find(candidate => candidate.requestId === message.requestId)!;
        f.deliver(wire, message.payload);
      }
      return true;
    } }, { onSessionsRequest: (request, signal, current) => f.host.handle('panel', request, signal, current) });
    let consumed = f.requests().length;
    const drain = async () => {
      let passes = 0;
      while (consumed < f.requests().length) {
        if (++passes > 10) throw new Error('Projection requests did not settle');
        const batch = f.requests().slice(consumed); consumed += batch.length;
        await Promise.all(batch.map(wire => admission.handleMessage(wire)));
      }
    };
    try {
      f.changed(); await drain();
      // A second invalidation must replay, even after all side projections overlapped.
      f.changed(); await drain();
      expect(f.projection().catalogState).toBe('known');
      expect(f.projection().sources.length).toBeGreaterThan(0);
      expect(f.projection().busy).toBe(false);
      expect(f.client.hasPending('sessions-action')).toBe(false);
    } finally { admission.dispose(); }
  });
});

describe('Studio MCP diagnostics routing', () => {
  it('uses the attached reader MCP owner while its catalog stays disabled and rejects retired actions', () => {
    let current = true; let tool = 'mcp';
    const f = fixture(280, { mcpHost: null, diagnosticsHost: null, route: 'mcp',
      isCurrent: () => current, canUse: route => current && tool === route, openMcp: vi.fn() });
    const requests = () => f.sent.filter(wire => wire.type === 'STUDIO_MCP_REQUEST');
    expect(requests().map(wire => wire.payload.action)).toEqual(['snapshot']);
    expect(f.sent.filter(wire => wire.type === 'SESSIONS_REQUEST')).toEqual([]);
    const request = requests()[0]!; const snapshot = new OpsStore().snapshot();
    const accepted = f.client.accept(createProtocolEnvelope({ type: 'STUDIO_MCP_RESULT', direction: 'host-to-webview', delivery: 'reply',
      documentId: request.documentId, generation: request.generation, epoch: request.epoch!, requestId: request.requestId,
      payload: { version: 1, action: 'snapshot', outcome: 'accepted', snapshot,
        access: { revision: 1, trusted: true, grantedCount: 0, contentEnabledCount: 0 } } }));
    expect(accepted).toBeDefined(); f.receive(accepted!);
    const ui = (f.ui().mcpDiagnostics as ReactElement<{ ui: StudioMcpUi }>).props.ui;
    expect(ui.snapshot).toEqual(snapshot); expect(ui.status).toContain('Observation:');
    ui.request({ version: 1, action: 'refresh' }); f.commit();
    expect(requests().map(wire => wire.payload.action)).toEqual(['snapshot', 'refresh']);
    tool = 'diagnostics'; f.commit();
    expect(f.client.hasPending('mcp-observation')).toBe(false);
    const count = f.sent.length;
    ui.request({ version: 1, action: 'grant' }); expect(f.sent).toHaveLength(count);
    tool = 'mcp'; current = false;
    ui.request({ version: 1, action: 'copy' }); expect(f.sent).toHaveLength(count);
    expect(f.sent.filter(wire => wire.type === 'SESSIONS_REQUEST')).toEqual([]);
  });

  it('stops observations outside diagnostics and keeps explicit Host actions pending', () => {
    const f = fixture();
    const actions = () => f.sent.flatMap(wire => wire.type === 'STUDIO_MCP_REQUEST' ? [wire.payload.action] : []);
    const broadcast = { direction: 'host-to-webview', delivery: 'broadcast', documentId: 'doc', generation: 'reader-1', epoch: 1, requestId: '' } as const;
    const receive = (wire: unknown) => {
      const message = f.client.accept(wire);
      expect(message).toBeDefined();
      f.receive(message!);
    };
    const open = createProtocolEnvelope({ ...broadcast, type: 'OPEN_STUDIO_MCP', payload: { version: 1 } });
    const changed = createProtocolEnvelope({ ...broadcast, type: 'STUDIO_MCP_CHANGED', payload: { version: 1, revision: 3 } });

    expect(actions()).toEqual([]);
    receive(changed);
    expect(actions()).toEqual([]);

    receive(open);
    expect(actions()).toEqual(['snapshot']);
    receive(open);
    expect(actions()).toEqual(['snapshot', 'refresh']);

    const { ui } = (f.ui().mcpDiagnostics as ReactElement<{ ui: StudioMcpUi }>).props;
    ui.request({ version: 1, action: 'grant' });
    f.commit();
    expect(f.client.hasPending('mcp-observation')).toBe(true);
    expect(f.client.hasPending('mcp-action')).toBe(true);

    f.drawer('sessions');
    expect(f.client.hasPending('mcp-observation')).toBe(false);
    expect(f.client.hasPending('mcp-action')).toBe(true);
    receive(changed);
    expect(actions()).toEqual(['snapshot', 'refresh', 'grant']);

    f.drawer('mcp');
    expect(actions()).toEqual(['snapshot', 'refresh', 'grant', 'snapshot']);
  });
});

async function loadPrivateMetadata(f: ReturnType<typeof fixture>) {
  let revoked = false;
  vi.mocked(f.port.collections!).mockImplementation(async (_viewId, request) => {
    const identity = { version: 1 as const, revision: request.revision };
    if (request.type === 'collections-list') return { ...identity, type: 'collections', metadataRevision: revoked ? '8' : '7',
      collections: revoked ? [] : [{ collectionId: 'collection-private', displayName: 'Private collection label', entryCount: 1 }],
      entries: request.collectionId === undefined ? [] : revoked
        ? [{ entryId: 'entry-private', collectionId: 'collection-private', referenceKind: 'session', available: false }]
        : [{ entryId: 'entry-private', collectionId: 'collection-private', referenceKind: 'session', available: true,
          providerId: 'codex', sourceId: f.entities[0]!.sourceId, nativeId: 'private-thread', generation: 'catalog-1',
          label: 'Private session label', displayAlias: 'Private alias' }] };
    if (request.type === 'previews-list') return { ...identity, type: 'previews', previews: revoked ? [] : [
      { previewId: '33333333-3333-4333-8333-333333333333', createdAt: 1, recordCount: 1, sizeBytes: 8, status: 'saved', savedCopy: true },
    ] };
    return { ...identity, type: 'done', outcome: 'accepted' };
  });
  f.projection().onCollectionList?.(); f.commit(); await f.flush();
  f.projection().onCollectionList?.('collection-private'); f.commit(); await f.flush();
  f.projection().onCollectionDestinationsList?.(); f.commit(); await f.flush();
  f.projection().onPreviewList?.(); f.commit(); await f.flush();
  expect(f.projection().collections?.entries).toMatchObject([{ displayAlias: 'Private alias', nativeId: 'private-thread' }]);
  expect(f.projection().collectionDestinations?.collections).toHaveLength(1);
  expect(f.projection().previews).toHaveLength(1);
  return () => { revoked = true; f.revoke(); };
}

function expectPrivateMetadataCleared(f: ReturnType<typeof fixture>) {
  const projection = f.projection();
  expect(projection.sources).toEqual([]);
  expect(projection.rows).toEqual([]);
  expect(projection.collectionDestinations?.collections).toEqual([]);
  expect(projection.previews).toEqual([]);
  const metadata = JSON.stringify({ collections: projection.collections, destinations: projection.collectionDestinations, previews: projection.previews });
  for (const privateValue of ['Private collection label', 'Private session label', 'Private alias', 'private-thread']) {
    expect(metadata).not.toContain(privateValue);
  }
}

describe('embedded Studio attention producer composed with unchanged Host scope guard', () => {
  it('clears list busy when opening a row cancels the remaining load-more', async () => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    f.projection().onScope({ provider: source.provider, sourceId: source.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    const { rows, sources } = f.projection();
    const row = rows[0]!;
    const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
    f.changed(undefined, 'catalog-refresh');
    const list = f.requests().at(-1)!;
    expect(list.payload.type).toBe('list');
    const pageTarget = { sourceId: row.sourceId, generation: row.generation };
    f.projection().onAction({ type: 'load-more', selected: pageTarget }); f.commit();
    const loadMore = f.requests().at(-1)!;
    expect(loadMore.payload.type).toBe('load-more');
    expect(f.deliver(list, { version: 1, revision: list.payload.revision, type: 'page', enabled: true, rows, sources })).toBe(true);
    expect(f.projection().busy).toBe(true);
    f.projection().onAction({ type: 'open', selected }); f.commit();
    const open = f.requests().at(-1)!;
    expect(open.payload.type).toBe('open');
    expect(f.deliver(loadMore, { version: 1, revision: loadMore.payload.revision, type: 'done', outcome: 'accepted' })).toBe(false);
    expect(f.deliver(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' })).toBe(true);
    expect(f.projection()).toMatchObject({ busy: false, currentSession: selected });
  });

  it.each([['list', 'shown'], ['open', 'shown'], ['list', 'failed'], ['open', 'failed'],
    ['list', 'error'], ['open', 'error']] as const)('settles the refreshed list when %s completes first and open returns %s', async (first, outcome) => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    f.projection().onScope({ provider: source.provider, sourceId: source.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    const { rows, sources } = f.projection();
    const row = rows[0]!;
    const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
    f.changed(undefined, 'catalog-refresh');
    const list = f.requests().at(-1)!;
    expect(list.payload.type).toBe('list');
    expect(f.projection().busy).toBe(true);
    f.projection().onAction({ type: 'open', selected }); f.commit();
    const open = f.requests().at(-1)!;
    expect(open.payload.type).toBe('open');
    const finishList = () => expect(f.deliver(list, { version: 1, revision: list.payload.revision, type: 'page', enabled: true, rows, sources })).toBe(true);
    const finishOpen = () => {
      if (outcome !== 'error') {
        expect(f.deliver(open, { version: 1, revision: open.payload.revision, type: 'done', outcome })).toBe(true);
        return;
      }
      const error = f.client.accept(createProtocolEnvelope({ type: 'ERROR', direction: 'host-to-webview', delivery: 'reply',
        documentId: open.documentId, generation: open.generation, requestId: open.requestId,
        ...(open.epoch === undefined ? {} : { epoch: open.epoch }),
        payload: { code: 'OPEN_FAILED', message: 'Unable to open session.', recoverable: true } }));
      expect(error).toBeDefined(); f.receive(error!);
    };
    if (first === 'list') finishList(); else finishOpen();
    expect(f.projection().busy).toBe(first === 'open');
    if (first === 'list') finishOpen(); else finishList();
    expect(f.projection()).toMatchObject({ busy: false, currentSession: outcome === 'shown' ? selected : undefined,
      status: outcome === 'error' ? 'Unable to open session.' : outcome === 'failed' ? 'Session action: failed.' : undefined });
  });

  it('keeps the current bounded tree and open owner through hints, then rereads the same parent and cursor', async () => {
    const f = fixture(); await f.flush();
    const source = f.projection().sources[0]!;
    const scope = { provider: source.provider, sourceId: source.sourceId, sort: 'activity' as const };
    f.projection().onScope(scope); f.commit(); await f.flush();
    const row = f.projection().rows[0]!;
    const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
    const page = (wire: ReturnType<typeof f.requests>[number], nextCursor: string) => f.deliver(wire, {
      version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows: [row], nextCursor,
    });
    f.projection().onRoot(); f.commit(); page(f.requests().at(-1)!, 'page-2');
    f.projection().onChildren(row); f.commit(); page(f.requests().at(-1)!, 'children-next');
    f.projection().onNext(); f.commit(); page(f.requests().at(-1)!, 'page-3');
    f.projection().onAction({ type: 'open', selected }); f.commit();
    const firstOpen = f.requests().at(-1)!;
    f.deliver(firstOpen, { version: 1, revision: firstOpen.payload.revision, type: 'done', outcome: 'shown' });
    expect(f.projection().currentSession).toEqual(selected);
    f.projection().onAction({ type: 'open', selected }); f.commit();
    const pendingOpen = f.requests().at(-1)!;
    const before = f.requests().length;
    const current = f.projection(); const identity = f.client.session;
    f.changed(undefined, 'catalog-hint'); f.changed(undefined, 'catalog-hint');
    expect(f.requests()).toHaveLength(before);
    expect(f.client.hasPending('sessions-action')).toBe(true);
    expect(f.client.session).toBe(identity);
    expect(f.projection()).toMatchObject({ scope, nested: false, hasPrevious: true, currentSession: selected,
      navigationRevision: current.navigationRevision });
    expect(f.projection().rows).toBe(current.rows);
    expect(f.projection().sources).toBe(current.sources);
    f.deliver(pendingOpen, { version: 1, revision: pendingOpen.payload.revision, type: 'done', outcome: 'failed' });
    expect(f.client.hasPending('sessions-action')).toBe(false);
    expect(f.projection().currentSession).toEqual(selected);
    const fresh = f.requests().slice(before);
    expect(fresh.find(wire => wire.payload.type === 'list')?.payload).toMatchObject({ scope, cursor: 'page-2' });
    expect(fresh.find(wire => wire.payload.type === 'list')?.payload).not.toHaveProperty('parent');
    expect(fresh.every(wire => ['list', 'collections-list', 'previews-list'].includes(wire.payload.type))).toBe(true);
    expect(f.requests().filter(wire => wire.payload.type === 'open')).toEqual([firstOpen, pendingOpen]);
    f.noStale();
  });

  it('keeps unknown bounded reasons destructive after actual source revocation', async () => {
    const f = fixture(); await f.flush();
    const revoke = await loadPrivateMetadata(f);
    revoke(); f.changed(undefined, 'future-unknown');
    expectPrivateMetadataCleared(f);
    await f.flush(); expectPrivateMetadataCleared(f); f.noStale();
  });

  it('renders bounded collection roots again after CHANGED and a completed alias mutation', async () => {
    const f = fixture(); await f.flush();
    await loadPrivateMetadata(f);
    f.projection().onCollectionMutation?.({ action: 'setAlias', collectionId: 'collection-private', entryId: 'entry-private', displayAlias: 'Saved alias' });
    f.commit(); f.changed(); await f.flush();
    expect(f.projection().collections?.selectedCollectionId).toBeUndefined();
    const markup = renderToStaticMarkup(<CollectionsSection state={f.projection().collections!} />);
    expect(markup).toContain('Private collection label');
    expect(markup).not.toContain('No collections yet');
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('clears revoked metadata immediately, rereads bounded projections, and rejects a late authorized collection reply', async () => {
    const f = fixture(); await f.flush();
    const revoke = await loadPrivateMetadata(f);
    f.projection().onCollectionList?.('collection-private'); f.commit();
    const old = f.requests().at(-1)!;
    const oldReply = await f.host.handle('panel', old.payload, new AbortController().signal, () => true);
    const before = f.requests().length;
    revoke(); expect(f.changed()).toBe(true);
    expectPrivateMetadataCleared(f);
    expect(f.projection().collections?.entries).toEqual([]);
    expect(f.requests().slice(before).map(wire => wire.payload.type)).toEqual(['list', 'collections-list', 'collections-list', 'previews-list']);
    // Requery retires this projection's old request before the epoch fence is needed.
    expect(f.deliver(old, oldReply)).toBe(false);
    expectPrivateMetadataCleared(f);
    expect(f.projection().collections?.entries).toEqual([]);
    await f.flush();
    expectPrivateMetadataCleared(f);
    expect(f.projection().collections?.selectedCollectionId).toBeUndefined();
    expect(f.projection().collections?.entries).toEqual([]);
    expect(f.projection()).not.toHaveProperty('detectedProviders');
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.noStale(); f.declaredBeforeUse();
  });

  it.each(['visibility', 'drawer'] as const)('clears hidden %s metadata and coalesces notifications until reactivation', async hiddenBy => {
    const f = fixture(); await f.flush();
    const revoke = await loadPrivateMetadata(f);
    if (hiddenBy === 'visibility') f.visibility(false); else f.drawer('none');
    await f.flush();
    const before = f.requests().length;
    revoke(); f.changed(); f.changed();
    expectPrivateMetadataCleared(f);
    expect(f.requests()).toHaveLength(before);
    if (hiddenBy === 'visibility') f.visibility(true); else f.drawer('sessions');
    expect(f.requests().slice(before).map(wire => wire.payload.type)).toEqual(['attention', 'list', 'collections-list', 'collections-list', 'previews-list']);
    await f.flush();
    expectPrivateMetadataCleared(f);
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.noStale();
  });

  it('defers invalidation reads while an explicit collection mutation is pending and never replays it', async () => {
    const f = fixture(); await f.flush();
    const revoke = await loadPrivateMetadata(f);
    const before = f.requests().length;
    f.projection().onCollectionMutation?.({ action: 'setAlias', collectionId: 'collection-private', entryId: 'entry-private', displayAlias: 'New alias' });
    f.commit(); const mutation = f.requests().at(-1)!;
    revoke(); f.changed();
    expectPrivateMetadataCleared(f);
    expect(f.requests().slice(before).map(wire => wire.payload.type)).toEqual(['collection-mutate']);
    await f.flush();
    expect(f.requests().slice(before).filter(wire => wire.payload.type === 'collection-mutate')).toEqual([mutation]);
    expect(f.requests().slice(before).map(wire => wire.payload.type)).toContain('previews-list');
    expect(f.projection().collections?.status).toBeUndefined();
    expectPrivateMetadataCleared(f);
    f.noStale(); f.declaredBeforeUse();
  });

  it('ignores an old projection DONE while an explicit open blocks the invalidated refresh', async () => {
    const f = fixture(); await f.flush();
    await loadPrivateMetadata(f);
    const entry = f.projection().collections!.entries[0]!;
    f.projection().onCollectionList?.(entry.collectionId); f.commit();
    const oldRead = f.requests().at(-1)!;
    f.projection().onCollectionOpen?.(entry); f.commit();
    const open = f.requests().at(-1)!;
    const beforeChanged = f.requests().length;
    f.changed();
    expect(f.requests()).toHaveLength(beforeChanged);
    expect(f.projection().collections).toMatchObject({ busy: true, entries: [] });
    expect(f.client.hasPending('sessions-action')).toBe(true);

    expect(f.deliver(oldRead, { version: 1, revision: oldRead.payload.revision, type: 'done', outcome: 'unavailable' })).toBe(true);
    expect(f.projection().collections?.busy).toBe(true);
    expect(f.projection().collections?.status).toBeUndefined();
    expect(f.requests()).toHaveLength(beforeChanged);
    expect(f.client.hasPending('sessions-action')).toBe(true);

    f.deliver(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
    const freshRead = f.requests().slice(beforeChanged).find(wire => wire.payload.type === 'collections-list')!;
    expect(freshRead).toBeDefined();
    f.deliver(freshRead, { version: 1, revision: freshRead.payload.revision, type: 'collections', metadataRevision: '8',
      collections: [{ collectionId: entry.collectionId, displayName: 'Current collection', entryCount: 0 }], entries: [] });
    expect(f.projection().collections).toMatchObject({ busy: false, metadataRevision: '8',
      collections: [{ displayName: 'Current collection' }] });
    expect(f.projection().collections?.status).toBeUndefined();
    expect(f.requests().filter(wire => wire.payload.type === 'collection-open')).toEqual([open]);
  });

  it('coalesces changes received during a refresh and discards every older metadata batch', async () => {
    const f = fixture(); await f.flush();
    const revoke = await loadPrivateMetadata(f);
    const before = f.requests().length;
    revoke(); f.changed();
    const firstBatch = f.requests().slice(before);
    f.changed(); f.changed();
    expect(f.requests().slice(before)).toHaveLength(4);
    expectPrivateMetadataCleared(f);
    await f.flush();
    expect(f.requests().slice(before)).toHaveLength(8);
    expect(f.requests().slice(before, before + 4)).toEqual(firstBatch);
    expectPrivateMetadataCleared(f);
    expect(f.projection().collections?.entries).toEqual([]);
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.noStale(); f.declaredBeforeUse();
  });

  it('preserves the pending SPA grant and explicit Connect continuation across metadata invalidation', async () => {
    const f = fixture(); await f.flush();
    const before = f.requests().length;
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    const beforeChanged = f.requests().length;
    f.changed();
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    expect(f.requests()).toHaveLength(beforeChanged);
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit(); await f.flush();
    const actions = f.requests().slice(before).map(wire => wire.payload.type);
    expect(actions.filter(type => type === 'connect')).toHaveLength(1);
    expect(actions.filter(type => type === 'source-grant-confirm')).toHaveLength(1);
    expect(actions.filter(type => type === 'refresh')).toHaveLength(1);
    expect(actions).toContain('previews-list');
    expect(f.projection().scope.sourceId).toBe(f.entities[1]!.sourceId);
    expect(f.projection().sourceGrant).toBeUndefined();
    f.noStale(); f.declaredBeforeUse();
  });

  it('cannot restore revoked metadata from an old reader generation or late reply', async () => {
    const f = fixture(); await f.flush();
    const revoke = await loadPrivateMetadata(f);
    f.projection().onCollectionList?.('collection-private'); f.commit();
    const old = f.requests().at(-1)!;
    const oldReply = await f.host.handle('panel', old.payload, new AbortController().signal, () => true);
    revoke(); f.changed();
    f.identity({ documentId: 'doc', generation: 'reader-2', epoch: 2 });
    expect(f.changed({ documentId: 'doc', generation: 'reader-1', epoch: 1 })).toBe(false);
    expect(f.deliver(old, oldReply)).toBe(false);
    expectPrivateMetadataCleared(f);
    await f.flush();
    expectPrivateMetadataCleared(f);
  });

  it('lists the first source independently without turning it into the root filter or poll target', async () => {
    const f = fixture(); await f.flush();
    f.noStale();
    expect(f.projection().scope.sourceId).toBeUndefined();
    expect(sessionTreeRows(f.projection().rows, f.projection().branchPages ?? {})).toMatchObject([{ nativeId: 'thread-0' }]);
    expect(f.projection().sources).toHaveLength(3);
    expect(f.host.sourceIds()).toEqual(new Set());
    expect(f.requests().filter(wire => wire.payload.type === 'attention').map(wire => wire.payload.revision)).toEqual([1]);
    f.noStale(); f.declaredBeforeUse();
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.projection().onScope({ ...f.projection().scope, sourceId: f.entities[0]!.sourceId }); f.commit(); await f.flush();
    for (let attempt = 0; attempt < 2; attempt++) {
      f.projection().onAction({ type: 'refresh' }); f.commit(); await f.flush();
    }
    expect(f.port.refresh).toHaveBeenCalledTimes(2);
    f.noStale(); f.declaredBeforeUse();
  });

  it('shows an actionable retry status and does not list after an explicit refresh fails', async () => {
    const f = fixture(); await f.flush();
    f.projection().onScope({ ...f.projection().scope, sourceId: f.entities[0]!.sourceId }); f.commit(); await f.flush();
    const before = f.requests().length;
    f.projection().onAction({ type: 'refresh' }); f.commit();
    const refresh = f.requests()[before]!;
    expect(refresh.payload.type).toBe('refresh');

    expect(f.deliver(refresh, { version: 1, revision: refresh.payload.revision, type: 'done', outcome: 'failed' })).toBe(true);
    expect(f.requests().slice(before).map(wire => wire.payload.type)).toEqual(['refresh']);
    expect(f.projection().status).toContain('Retry this source');
    expect(f.projection().sources.find(source => source.sourceId === refresh.payload.scope.sourceId)?.status).toBe('error');
    f.noStale(); f.declaredBeforeUse();
  });

  it.each([
    { entry: 'connect', enabled: true }, { entry: 'connect', enabled: false },
    { entry: 'agent-add', enabled: true }, { entry: 'agent-add', enabled: false },
  ] as const)('browses the confirmed Claude source after $entry with enabled=$enabled', async ({ entry, enabled }) => {
    const f = fixture(); await f.flush();
    const old = f.entities[0]!; const target = f.entities[2]!;
    if (!enabled) f.disable();
    f.projection().onScope({ provider: 'all', sourceId: old.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementation(async (_viewId, request) => request.type === 'connect' || (request.type === 'add-source' && request.action === 'agent')
      ? { version: 1, revision: request.revision, type: 'source-grant', grant: { grantId, displayName: 'Synthetic Claude B', sourceKind: 'agent', providerId: 'claude' } }
      : { version: 1, revision: request.revision, type: 'done', outcome: 'accepted', selectedSourceId: target.sourceId });
    const before = f.requests().length;
    f.projection().onAction(entry === 'connect' ? { type: 'connect', providerId: 'claude', operationId }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant).toMatchObject({ grantId, providerId: 'claude' });
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.changed();
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'claude', operationId }); f.commit(); await f.flush();
    expect(f.projection().scope.sourceId).toBe(target.sourceId);
    expect(f.port.enable).toHaveBeenCalledTimes(enabled ? 0 : 1);
    expect(f.port.refresh).toHaveBeenCalledExactlyOnceWith('panel', target.sourceId);
    expect(f.projection().rows).toMatchObject([{ providerId: 'claude', sourceId: target.sourceId, nativeId: target.nativeId }]);
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.requests().slice(before).filter(wire => wire.payload.type === 'connect' || wire.payload.type === 'add-source'))
      .toMatchObject([{ payload: { operationId, providerId: 'claude' } }]);
    f.noStale(); f.declaredBeforeUse();
  });

  it.each([
    { entry: 'connect', settlement: 'cancelled' }, { entry: 'agent-add', settlement: 'cancelled' },
    { entry: 'connect', settlement: 'unavailable' }, { entry: 'agent-add', settlement: 'unavailable' },
    { entry: 'connect', settlement: 'stale' }, { entry: 'agent-add', settlement: 'stale' },
  ] as const)('stops Claude $entry after $settlement consent', async ({ entry, settlement }) => {
    const f = fixture(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementation(async (_viewId, request) => {
      if (request.type === 'connect' || request.type === 'add-source') return { version: 1, revision: request.revision, type: 'source-grant',
        grant: { grantId, displayName: 'Synthetic Claude', sourceKind: 'agent', providerId: 'claude' } };
      const outcome = request.type === 'source-grant-cancel' ? 'cancelled' : settlement === 'unavailable' ? 'unavailable' : 'accepted';
      return { version: 1, revision: request.revision, type: 'done', outcome,
        ...(outcome === 'accepted' ? { selectedSourceId: f.entities[2]!.sourceId } : {}) };
    });
    const scope = f.projection().scope;
    f.projection().onAction(entry === 'connect' ? { type: 'connect', providerId: 'claude', operationId }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId }); f.commit(); await f.flush();
    f.projection().onAction(settlement === 'cancelled' ? { type: 'source-grant-cancel', grantId, operationId }
      : { type: 'source-grant-confirm', grantId, providerId: 'claude', operationId }); f.commit();
    if (settlement === 'stale') f.identity({ documentId: 'replacement', generation: 'replacement-1', epoch: 2 });
    await f.flush();
    expect(f.port.enable).not.toHaveBeenCalled(); expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.projection().scope).toEqual(scope);
    if (settlement !== 'stale') {
      expect(f.projection().sourceGrant).toBeUndefined();
      expect(f.projection().busy).toBe(false);
    }
  });

  it.each(['file', 'folder', 'preview'] as const)('keeps %s authorization separate from provider browsing', async entry => {
    const f = fixture(); await f.flush(); f.disable();
    const scope = f.projection().scope;
    vi.mocked(f.port.collections!).mockImplementation(async (_viewId, request) => request.type === 'source-grant-confirm'
      ? { version: 1, revision: request.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'generic-registered' }
      : request.type === 'previews-list' ? { version: 1, revision: request.revision, type: 'previews', previews: [] }
        : { version: 1, revision: request.revision, type: 'source-grant',
          grant: { grantId, displayName: 'Synthetic generic source', sourceKind: entry === 'folder' ? 'folder' : 'file', providerId: 'generic' } });
    if (entry === 'preview') f.projection().onPreviewAddAsSource?.('33333333-3333-4333-8333-333333333333');
    else f.projection().onAction({ type: 'add-source', action: entry, operationId });
    f.commit(); await f.flush();
    const confirmedOperation = f.projection().sourceGrantOperationId!;
    expect(confirmedOperation).toBeTruthy();
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'generic', operationId: confirmedOperation }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.projection().scope).toEqual(scope);
    expect(f.port.enable).not.toHaveBeenCalled(); expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it.each(STUDIO_SESSION_PROVIDERS)('browses the cached %s page before opening its exact authorized entity', async provider => {
    const f = fixture(undefined, undefined, undefined, provider);
    vi.spyOn(f.port, 'visibleEntities').mockResolvedValueOnce([]);
    await f.flush();
    const target = f.entities[1]!;
    expect(f.projection().sources.find(source => source.sourceId === target.sourceId)?.count).toBe(1);
    expect(f.projection().rows).toEqual([]);
    expect(f.port.open).not.toHaveBeenCalled();
    f.projection().onScope({ provider: 'all', sourceId: target.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    expect(f.projection().rows).toMatchObject([{ sourceId: target.sourceId, nativeId: target.nativeId }]);
    f.projection().onAction({ type: 'open', selected: { sourceId: target.sourceId, generation: target.generation, nativeId: target.nativeId } }); f.commit(); await f.flush();
    expect(f.port.open).toHaveBeenCalledOnce();
    expect(vi.mocked(f.port.open).mock.calls[0]![0]).toMatchObject({ sourceId: target.sourceId, nativeId: target.nativeId, provider });
    expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.collections).not.toHaveBeenCalled();
  });

  it.each([false, true])('retains confirmation in flight across pure authority change with enabled=%s', async enabled => {
    const f = fixture(); if (!enabled) f.disable(); await f.flush();
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    let complete!: (reply: StudioSessionsReply) => void;
    const completion = new Promise<StudioSessionsReply>(resolve => { complete = resolve; });
    vi.mocked(f.port.collections!).mockImplementationOnce(() => completion);
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit();
    const flushing = f.flush();
    f.changed();
    const confirmation = f.requests().filter(wire => wire.payload.type === 'source-grant-confirm').at(-1)!;
    complete({ version: 1, revision: confirmation.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: f.entities[1]!.sourceId });
    await flushing;
    expect(f.projection().scope.sourceId).toBe(f.entities[1]!.sourceId);
    expect(f.projection().rows).toMatchObject([{ nativeId: f.entities[1]!.nativeId }]);
    expect(f.projection().busy).toBe(false);
    expect(f.port.enable).toHaveBeenCalledTimes(enabled ? 0 : 1);
    expect(f.port.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['gemini', 'Gemini'], ['opencode', 'OpenCode'], ['agentsview', 'AgentsView'],
  ] as const)('retains registered %s JSONL source browsing while omitting unavailable explicit-root providers', async (provider, label) => {
    const f = fixture(undefined, undefined, undefined, provider); await f.flush();
    const markup = renderToStaticMarkup(<StudioSessionsDrawer {...f.projection()} />);
    expect(markup).toContain(`${label} (JSONL/NDJSON · explicit root)`);
    for (const absent of ['Gemini', 'OpenCode', 'AgentsView'].filter(other => other !== label)) expect(markup).not.toContain(absent);
    expect(markup).toContain('Synthetic 0');
    expect(markup).toContain('title="Open session in JsonlView"');
    expect(markup).not.toContain(`aria-label="Connect another ${label}`);
    expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.open).not.toHaveBeenCalled();
  });

  it.each(STUDIO_SESSION_PROVIDERS.filter(provider => provider !== 'generic'))('explains unavailable %s discovery without directing users to settings', async providerId => {
    const f = fixture(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_view, request) => ({ version: 1, revision: request.revision, type: 'done', outcome: 'unavailable', reason: 'source-unavailable' }));
    f.projection().onAction({ type: 'connect', providerId, operationId }); f.commit(); await f.flush();
    expect(f.projection().busy).toBe(false);
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.projection().status).toMatch(/source|provider/iu);
    expect(f.projection().status).not.toMatch(/settings/iu);
    expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.open).not.toHaveBeenCalled();
  });

  it.each([undefined, 'grant-invalid', 'grant-expired'] as const)('distinguishes refused source confirmation (%s) from unavailable discovery', async reason => {
    const f = fixture(); await f.flush();
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_view, request) => ({ version: 1, revision: request.revision, type: 'done', outcome: 'unavailable', ...(reason === undefined ? {} : { reason }) }));
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().busy).toBe(false);
    expect(f.projection().status).toMatch(/authoriz|confirm/iu);
    if (reason === 'grant-expired') expect(f.projection().status).toContain('expired');
    expect(f.projection().status).not.toMatch(/settings/iu);
    expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.open).not.toHaveBeenCalled();
  });

  it('reports source activation failure after consent without claiming discovery or settings failed', async () => {
    const f = fixture(); await f.flush();
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    const handle = f.host.handle.bind(f.host);
    vi.spyOn(f.host, 'handle').mockImplementation((view, request, signal, current, ...rest) => request.type === 'attention' && request.scope.sourceId === f.entities[1]!.sourceId
      ? Promise.resolve({ version: 1, revision: request.revision, type: 'done', outcome: 'stale' })
      : handle(view, request, signal, current, ...rest));
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().busy).toBe(false);
    expect(f.projection().status).toMatch(/granted|authorized/iu);
    expect(f.projection().status).toMatch(/activat/iu);
    expect(f.projection().status).not.toMatch(/settings/iu);
    expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.open).not.toHaveBeenCalled();
  });

  it.each(['enable', 'refresh'] as const)('reports the actual %s failure after source confirmation', async phase => {
    const f = fixture(); if (phase === 'enable') f.disable(); await f.flush();
    if (phase === 'enable') vi.mocked(f.port.enable).mockResolvedValueOnce(false);
    else vi.mocked(f.port.refresh).mockResolvedValueOnce('failed');
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().busy).toBe(false);
    expect(f.projection().status).toMatch(phase === 'enable' ? /remain disabled/iu : /refresh failed/iu);
    expect(f.projection().status).not.toMatch(/discover|confirm source authorization/iu);
    expect(f.port.open).not.toHaveBeenCalled();
    if (phase === 'enable') expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('keeps a valid empty cached history separate from discovery and refresh failures', async () => {
    const f = fixture();
    const store = await f.port.store();
    const sources = store.listSources();
    vi.spyOn(store, 'listSources').mockReturnValue(sources.map(source => ({ ...source, entityCount: 0 })));
    vi.spyOn(f.port, 'visibleEntities').mockResolvedValue([]);
    await f.flush();
    const target = f.entities[1]!;
    f.projection().onScope({ provider: 'all', sourceId: target.sourceId, sort: 'activity' }); f.commit(); await f.flush();
    expect(f.projection().sources.find(source => source.sourceId === target.sourceId)).toMatchObject({ count: 0, status: 'cached' });
    expect(f.projection().rows).toEqual([]); expect(f.projection().status).toBeUndefined();
    expect(renderToStaticMarkup(<StudioSessionsDrawer {...f.projection()} />)).toContain('No sessions in this page.');
    expect(f.port.collections).not.toHaveBeenCalled(); expect(f.port.refresh).not.toHaveBeenCalled(); expect(f.port.open).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'error'] as const)('keeps a pending Connect when same-revision attention settles first (%s)', outcome => {
    const f = fixture();
    const attention = f.requests().find(wire => wire.payload.type === 'attention')!;
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit();
    const connect = f.requests().find(wire => wire.payload.type === 'connect')!;
    expect(attention.payload.revision).toBe(connect.payload.revision);

    if (outcome === 'accepted') {
      expect(f.deliver(attention, { version: 1, revision: attention.payload.revision, type: 'done', outcome })).toBe(true);
    } else {
      const error = f.client.accept(createProtocolEnvelope({ type: 'ERROR', direction: 'host-to-webview', delivery: 'reply',
        documentId: attention.documentId, generation: attention.generation, requestId: attention.requestId,
        ...(attention.epoch === undefined ? {} : { epoch: attention.epoch }),
        payload: { code: 'ATTENTION_FAILED', message: 'Unable to set Sessions attention.', recoverable: true } }));
      expect(error).toBeDefined(); f.receive(error!);
    }
    expect(f.projection().busy).toBe(true);
    expect(f.projection().status).toBeUndefined();

    expect(f.deliver(connect, { version: 1, revision: connect.payload.revision, type: 'done',
      outcome: 'accepted', selectedSourceId: f.entities[1]!.sourceId })).toBe(true);
    expect(f.requests().at(-1)?.payload).toMatchObject({ type: 'attention', scope: { sourceId: f.entities[1]!.sourceId } });
  });

  it('connects, selects the confirmed source, then refreshes and lists it from one explicit browse action', async () => {
    const f = fixture(); await f.flush();
    const target = f.entities[1]!;
    const before = f.requests().length;
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().scope.sourceId).toBe(target.sourceId);
    expect(f.port.refresh).toHaveBeenCalledWith('panel', target.sourceId);
    expect(f.projection().rows).toMatchObject([{ nativeId: target.nativeId }]);
    const actions = f.requests().slice(before).map(wire => wire.payload.type);
    expect(actions.indexOf('connect')).toBeGreaterThanOrEqual(0);
    expect(actions.indexOf('attention')).toBeGreaterThan(actions.indexOf('connect'));
    expect(actions.indexOf('refresh')).toBeGreaterThan(actions.indexOf('attention'));
    expect(actions.lastIndexOf('list')).toBeGreaterThan(actions.indexOf('refresh'));
    f.noStale(); f.declaredBeforeUse();
  });

  it('cancels an opaque pending grant inside SPA without refreshing or reading a source', async () => {
    const f = fixture(); await f.flush();
    const before = f.requests().length;
    const storeCallsBefore = vi.mocked(f.port.store).mock.calls.length;
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    f.projection().onSourceGrantDismiss?.(); f.commit(); await f.flush();

    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.projection().status).toBe('Source authorization cancelled.');
    expect(f.requests().slice(before).map(wire => wire.payload)).toMatchObject([
      { type: 'connect', providerId: 'codex', operationId },
      { type: 'source-grant-cancel', grantId, operationId },
    ]);
    expect(f.requests().slice(before)).toHaveLength(2);
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.port.store).toHaveBeenCalledTimes(storeCallsBefore);
    f.noStale(); f.declaredBeforeUse();
  });

  it('refreshes the catalog after cancelling a file grant that replaced a Connect grant', async () => {
    const f = fixture(); await f.flush();
    const replacementGrantId = '33333333-3333-4333-8333-333333333333';
    const replacementOperationId = '44444444-4444-4444-8444-444444444444';

    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_viewId, request) => ({
      version: 1, revision: request.revision, type: 'source-grant',
      grant: { grantId: replacementGrantId, displayName: 'Synthetic file', sourceKind: 'file', providerId: 'generic' },
    }));
    f.projection().onAction({ type: 'add-source', action: 'file', operationId: replacementOperationId }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant?.grantId).toBe(replacementGrantId);
    f.projection().onSourceGrantDismiss?.(); f.commit(); await f.flush();
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.projection().status).toBe('Source authorization cancelled.');

    const before = f.requests().length;
    expect(f.changed()).toBe(true);
    expect(f.requests().slice(before).some(wire => wire.payload.type === 'list')).toBe(true);
  });

  it('releases Connect after a Host cancellation error so catalog invalidation can refresh', async () => {
    const f = fixture(); await f.flush();
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    f.projection().onSourceGrantDismiss?.(); f.commit();
    const cancel = f.requests().at(-1)!;
    expect(cancel.payload).toMatchObject({ type: 'source-grant-cancel', grantId, operationId });
    const error = f.client.accept(createProtocolEnvelope({ type: 'ERROR', direction: 'host-to-webview', delivery: 'reply',
      documentId: cancel.documentId, generation: cancel.generation, requestId: cancel.requestId,
      ...(cancel.epoch === undefined ? {} : { epoch: cancel.epoch }),
      payload: { code: 'CANCEL_FAILED', message: 'Unable to cancel source authorization.', recoverable: true } }));
    expect(error).toBeDefined(); f.receive(error!);
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.projection().busy).toBe(false);

    const before = f.requests().length;
    expect(f.changed()).toBe(true);
    expect(f.requests().slice(before).some(wire => wire.payload.type === 'list')).toBe(true);
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('keeps bounded destination pages separate from collection entries and submits the chosen preview destination revision', async () => {
    const f = fixture(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_viewId, request) => ({ version: 1, revision: request.revision,
      type: 'collections', metadataRevision: '7', collections: [], entries: [
        { entryId: 'entry-current', collectionId: 'collection-current', referenceKind: 'file', available: false },
      ] }));
    f.projection().onCollectionList?.('collection-current'); f.commit(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_viewId, request) => ({ version: 1, revision: request.revision,
      type: 'collections', metadataRevision: '8', collections: [{ collectionId: 'destination-1', displayName: 'First destination', entryCount: 0 }], entries: [], nextCursor: 'destination-page-2' }));
    f.projection().onCollectionDestinationsList?.(); f.commit(); await f.flush();
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_viewId, request) => ({ version: 1, revision: request.revision,
      type: 'collections', metadataRevision: '9', collections: [{ collectionId: 'destination-201', displayName: 'Later destination', entryCount: 0 }], entries: [] }));
    f.projection().onCollectionDestinationsList?.('destination-page-2'); f.commit(); await f.flush();

    expect(f.projection().collections?.selectedCollectionId).toBe('collection-current');
    expect(f.projection().collections?.entries).toMatchObject([{ entryId: 'entry-current' }]);
    expect(f.projection().collectionDestinations?.collections).toMatchObject([{ collectionId: 'destination-201' }]);
    expect(f.projection().collectionDestinations?.collections).toHaveLength(1);
    f.projection().onPreviewFileInto?.('33333333-3333-4333-8333-333333333333', 'destination-201', f.projection().collectionDestinations!.metadataRevision);
    f.commit(); await f.flush();
    expect(f.requests().at(-1)?.payload).toMatchObject({ type: 'preview-file-into', collectionId: 'destination-201', metadataRevision: '9' });
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.noStale(); f.declaredBeforeUse();
  });

  it.each(['choose-files', 'drop'] as const)('continues %s through the SPA source grant and a fresh opaque intake request', async entry => {
    const f = fixture(); await f.flush();
    f.drawer('import'); await f.flush();
    if (entry === 'choose-files') f.ui().onChooseFiles?.();
    else f.ui().onDropIntake?.({ intakeProtocolVersion: 1, type: 'preview-uris', uris: ['file:///F:/synthetic.jsonl'] });
    f.commit();
    const intakeWire = f.sent.filter((wire): wire is Extract<WebviewOutboundRequest, { type: 'STUDIO_INTAKE' }> => wire.type === 'STUDIO_INTAKE').at(-1)!;
    expect(validateWebviewRequest(intakeWire).ok).toBe(true);
    expect(f.deliverIntake(intakeWire, { intakeProtocolVersion: 1, type: 'status', state: 'idle', text: 'Confirm source access.',
      sourceGrant: { grantId, displayName: 'Synthetic source', sourceKind: 'file', providerId: 'generic' }, sourceGrantOperationId: operationId })).toBe(true);
    await f.flush();

    expect(f.projection().sourceGrant).toEqual({ grantId, displayName: 'Synthetic source', sourceKind: 'file', providerId: 'generic' });
    expect(f.projection().sourceGrantOperationId).toBe(operationId);
    const resumeIntakeId = '33333333-3333-4333-8333-333333333333';
    vi.mocked(f.port.collections!).mockImplementationOnce(async (_viewId, request) => ({ version: 1, revision: request.revision,
      type: 'done', outcome: 'accepted', resumeIntakeId }));
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'generic', operationId });
    f.commit(); await f.flush();

    const resumed = f.sent.filter((wire): wire is Extract<WebviewOutboundRequest, { type: 'STUDIO_INTAKE' }> => wire.type === 'STUDIO_INTAKE').at(-1)!;
    expect(resumed.requestId).not.toBe(intakeWire.requestId);
    expect(resumed.payload).toEqual({ intakeProtocolVersion: 1, type: 'resume-intake', intakeId: resumeIntakeId });
    expect(validateWebviewRequest(resumed).ok).toBe(true);
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.deliverIntake(resumed, { intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Source opened.' })).toBe(true);
    expect(f.ui().intakeStatus?.text).toBe('Source opened.');
    f.noStale(); f.declaredBeforeUse();
  });

  it('cancels a pending intake grant inside SPA without resuming the source import', async () => {
    const f = fixture(); await f.flush();
    f.ui().onChooseFiles?.(); f.commit();
    const intakeWire = f.sent.filter((wire): wire is Extract<WebviewOutboundRequest, { type: 'STUDIO_INTAKE' }> => wire.type === 'STUDIO_INTAKE').at(-1)!;
    f.deliverIntake(intakeWire, { intakeProtocolVersion: 1, type: 'status', state: 'idle', text: 'Confirm source access.',
      sourceGrant: { grantId, displayName: 'Synthetic source', sourceKind: 'file', providerId: 'generic' }, sourceGrantOperationId: operationId });
    f.projection().onSourceGrantDismiss?.(); f.commit(); await f.flush();

    expect(f.requests().at(-1)?.payload).toMatchObject({ type: 'source-grant-cancel', grantId, operationId });
    expect(f.sent.filter(wire => wire.type === 'STUDIO_INTAKE')).toHaveLength(1);
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.ui().intakeStatus).toMatchObject({ state: 'idle', text: 'Source intake cancelled.' });
    expect(f.port.refresh).not.toHaveBeenCalled();
  });

  it('keeps detected providers out of the SPA projection and uses the explicit global Connect flow', async () => {
    const f = fixture(); await f.flush();
    expect(f.projection()).not.toHaveProperty('detectedProviders');
    vi.mocked(f.port.collections!).mockResolvedValueOnce({ version: 1, revision: f.host.declaration('panel')!.revision, type: 'done', outcome: 'cancelled' });
    const storeCallsBefore = vi.mocked(f.port.store).mock.calls.length;
    const before = f.requests().length;
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    const flow = f.requests().slice(before).map(wire => wire.payload);
    expect(flow).toMatchObject([{ type: 'connect' }]);
    expect(flow[0]).not.toHaveProperty('provider');
    expect(flow.map(request => request.type)).toEqual(['connect']);
    expect(f.port.collections).toHaveBeenCalledWith('panel', expect.objectContaining({ type: 'connect', providerId: 'codex', operationId }), expect.any(AbortSignal), expect.any(Function));
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.port.store).toHaveBeenCalledTimes(storeCallsBefore);
    expect(f.projection().status).toContain('Could not discover or verify the provider source');
    f.noStale(); f.declaredBeforeUse();
  });

  it('keeps existing authorized sources idle while disabled, then browses only after explicit enable', async () => {
    const f = fixture(); f.disable(); await f.flush();
    expect(f.projection().sources).toHaveLength(3);
    expect(f.projection().rows).toEqual([]);
    expect(f.port.enable).not.toHaveBeenCalled();
    expect(f.port.store).not.toHaveBeenCalled();
    expect(f.port.refresh).not.toHaveBeenCalled();
    const sourceId = f.entities[0]!.sourceId;
    f.projection().onScope({ ...f.projection().scope, sourceId }); f.commit(); await f.flush();
    f.projection().onAction({ type: 'enable' }); f.commit(); await f.flush();
    expect(f.port.enable).toHaveBeenCalledTimes(1);
    expect(f.port.refresh).toHaveBeenCalledWith('panel', sourceId);
    expect(f.projection().rows).toMatchObject([{ nativeId: 'thread-0' }]);
    f.noStale(); f.declaredBeforeUse();
  });

  it('reports a partial connect when enablement readback fails and starts no refresh', async () => {
    const f = fixture(); f.disable(); await f.flush();
    const target = f.entities[1]!;
    vi.mocked(f.port.enable).mockImplementationOnce(async () => false);
    f.projection().onAction({ type: 'connect', providerId: 'codex', operationId }); f.commit(); await f.flush();
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'codex', operationId }); f.commit(); await f.flush();
    expect(f.projection().status).toContain('Sessions remain disabled');
    expect(f.projection().scope.sourceId).toBe(target.sourceId);
    expect(f.port.refresh).not.toHaveBeenCalled();
    expect(f.port.store).not.toHaveBeenCalled();
    f.noStale(); f.declaredBeforeUse();
  });

  it('hands only width plus a Host-derived current source scope from a real embedded session click', async () => {
    const f = fixture(388); await f.flush();
    const entity = f.entities[0]!;
    f.projection().onScope({ provider: 'all', sourceId: entity.sourceId, sort: 'title' }); f.commit(); await f.flush();
    f.projection().onAction({ type: 'open', selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId } });
    f.commit(); await f.flush();
    expect(f.requests().filter(request => request.payload.type === 'open').at(-1)!.payload).toMatchObject({ presentation: { leftPaneWidth: 388 } });
    expect(f.port.open).toHaveBeenCalledWith(entity, expect.any(Function), expect.any(AbortSignal),
      { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: entity.sourceId, sort: 'title' } });
    f.revoke();
    f.projection().onAction({ type: 'open', selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId } });
    f.commit(); await f.flush();
    expect(f.port.open).toHaveBeenCalledOnce();
  });

  it('redeclares source, sort and provider changes before list, refresh and direct open', async () => {
    const f = fixture(); await f.flush();
    for (const scope of [
      { provider: 'all', sourceId: f.entities[1]!.sourceId, sort: 'activity' },
      { provider: 'all', sourceId: f.entities[1]!.sourceId, sort: 'title' },
      { provider: 'claude', sourceId: f.entities[2]!.sourceId, sort: 'created' },
    ] as const) {
      const before = f.requests().length;
      f.projection().onScope(scope); f.commit(); await f.flush();
      expect(f.requests()[before]!.payload.type).toBe('attention');
      expect(f.projection().scope).toMatchObject(scope);
      f.projection().onAction({ type: 'refresh' }); f.commit(); await f.flush();
      const row = f.projection().rows[0]!;
      f.projection().onAction({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } });
      f.commit(); await f.flush();
    }
    expect(f.port.refresh).toHaveBeenCalledTimes(3);
    expect(f.port.open).toHaveBeenCalledTimes(3);
    expect(f.projection().rows).toMatchObject([{ nativeId: 'thread-2' }]);
    f.noStale(); f.declaredBeforeUse();
  });

  it('redeclares hide, collapse, reactivation and reader identity changes without hidden lists or scans', async () => {
    const f = fixture(); await f.flush();
    for (const hide of ['visibility', 'drawer'] as const) {
      const before = f.requests().length;
      if (hide === 'visibility') f.visibility(false); else f.drawer('none');
      await f.flush();
      expect(f.requests().slice(before).map(wire => wire.payload.type)).toEqual(['attention']);
      expect(f.host.sourceIds().size).toBe(0);
      if (hide === 'visibility') f.visibility(true); else f.drawer('sessions');
      await f.flush();
      expect(sessionTreeRows(f.projection().rows, f.projection().branchPages ?? {})).toMatchObject([{ nativeId: 'thread-0' }]);
    }
    const before = f.requests().length;
    f.identity({ documentId: 'doc', generation: 'reader-2', epoch: 2 }); await f.flush();
    expect(f.requests()[before]!.payload.type).toBe('attention');
    expect(f.sent.filter(wire => wire.type === 'GET_ROWS')).toEqual([]);
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.noStale(); f.declaredBeforeUse();
  });

  it('rejects a retired scope reply and keeps the Host strict against its old declaration', async () => {
    const f = fixture(); await f.flush();
    document.dispatchEvent(new Event('visibilitychange')); f.commit();
    const old = f.requests().at(-1)!;
    const reply = await f.host.handle('panel', old.payload, new AbortController().signal, () => true);
    f.projection().onScope({ ...f.projection().scope, sort: 'title' }); f.commit();
    expect(f.deliver(old, reply)).toBe(false);
    await f.flush();
    expect(await f.host.handle('panel', old.payload, new AbortController().signal, () => true)).toMatchObject({ type: 'done', outcome: 'stale' });
    expect(f.projection().scope.sort).toBe('title');
    expect(sessionTreeRows(f.projection().rows, f.projection().branchPages ?? {})).toMatchObject([{ nativeId: 'thread-0' }]);
  });

  it('returns from a destroyed Webview with a fresh hook/client and the same reader identity', async () => {
    const f = fixture(); await f.flush();
    const previousClient = f.client;
    const before = f.requests().length;
    f.remount(); await f.flush();
    expect(f.client).not.toBe(previousClient);
    expect(f.client.session).toEqual(previousClient.session);
    expect(f.requests().slice(before).filter(wire => wire.payload.type === 'attention').map(wire => wire.payload.revision)).toEqual([1]);
    f.noStale(); f.declaredBeforeUse();
    expect(sessionTreeRows(f.projection().rows, f.projection().branchPages ?? {})).toMatchObject([{ nativeId: 'thread-0' }]);
    expect(f.port.refresh).not.toHaveBeenCalled();
    f.projection().onScope({ ...f.projection().scope, sourceId: f.entities[0]!.sourceId }); f.commit(); await f.flush();
    f.projection().onAction({ type: 'refresh' }); f.commit(); await f.flush();
    const row = f.projection().rows[0]!;
    f.projection().onAction({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } });
    f.commit(); await f.flush();
    expect(f.port.refresh).toHaveBeenCalledTimes(1);
    expect(f.port.open).toHaveBeenCalledTimes(1);
    f.noStale(); f.declaredBeforeUse();
  });
});
