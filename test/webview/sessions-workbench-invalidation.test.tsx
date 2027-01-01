import { Children, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionsWorkbenchRequestMessage } from '../../src/shared/contracts/sessions-workbench';
import { STUDIO_SESSION_PROVIDERS, isStudioSessionsReply, type StudioSessionsReply, type StudioSessionSelection, type StudioSessionSource, type StudioSessionRow } from '../../src/shared/contracts/studio-sessions';
import { SessionsWorkbenchApp, type SessionsWorkbenchLayout } from '../../src/webview/sessions-workbench';
import { CollectionsSection, StudioSessionsDrawer, type StudioSessionsDrawerProps } from '../../src/webview/features/app-shell/StudioSessionsDrawer';
import { sessionTreePageKey, sessionTreeSourceTarget } from '../../src/webview/features/app-shell/session-tree-pages';
import { StudioReader } from '../../src/webview/features/studio-reader/StudioReader';
import { App, type AppProps } from '../../src/webview/App';
import { StudioInspectorPanel } from '../../src/webview/features/app-shell/StudioInspectorPanel';
import type { StudioImportPanel } from '../../src/webview/features/app-shell/StudioImportPanel';

type Effect = { deps?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const hooks = vi.hoisted(() => ({ cursor: 0, dirty: false, slots: [] as unknown[],
  layoutEffects: [] as Array<() => void>, effects: [] as Array<() => void> }));
const generation = 'a'.repeat(32);

// Exercise the real workbench message producer in a bounded Node hook host.
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const same = (left?: readonly unknown[], right?: readonly unknown[]) => left !== undefined && right !== undefined
    && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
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
    const index = hooks.cursor++; const previous = hooks.slots[index] as { value: T; deps?: readonly unknown[] } | undefined;
    if (previous === undefined || !same(previous.deps, deps)) hooks.slots[index] = { value: factory(), deps };
    return (hooks.slots[index] as { value: T }).value;
  };
  const effectHook = (phase: 'layoutEffects' | 'effects') => (setup: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const index = hooks.cursor++; const previous = hooks.slots[index] as Effect | undefined;
    if (previous !== undefined && same(previous.deps, deps)) return;
    const effect: Effect = { deps }; hooks.slots[index] = effect;
    hooks[phase].push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const useEffectEvent = <Args extends readonly unknown[], Result>(callback: (...args: Args) => Result) => {
    const latest = useRef(callback);
    latest.current = callback;
    return useMemo(() => (...args: Args) => latest.current(...args), []);
  };
  const replacements = { useState, useRef, useMemo, useEffect: effectHook('effects'), useLayoutEffect: effectHook('layoutEffects'), useEffectEvent,
    useCallback: <T,>(callback: T, deps: readonly unknown[]) => useMemo(() => callback, deps) };
  return { ...react, ...replacements, default: { ...react, ...replacements } };
});

beforeEach(() => {
  hooks.cursor = 0; hooks.dirty = false; hooks.slots = []; hooks.layoutEffects = []; hooks.effects = [];
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    visibilityState: 'visible', body: { dataset: { generation, active: 'true', visible: 'true' } }, getElementById: () => null,
  }));
});

afterEach(() => {
  for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
  vi.unstubAllGlobals();
});

function fixture(leftPaneWidth = 272, saved: Record<string, unknown> = {}) {
  const sent: SessionsWorkbenchRequestMessage[] = [];
  const cancellations: unknown[] = [];
  let persisted = { studioLeftPaneWidth: leftPaneWidth, ...saved } as Record<string, unknown>;
  vi.stubGlobal('acquireVsCodeApi', () => ({ getState: () => persisted,
    setState: (value: Record<string, unknown>) => { persisted = value; },
    postMessage: (message: SessionsWorkbenchRequestMessage) => {
      if (message.type === 'SESSIONS_WORKBENCH_REQUEST') sent.push(message);
      else cancellations.push(message);
    } }));
  let view!: ReactElement<Parameters<typeof SessionsWorkbenchLayout>[0] & { sessions: ReactElement<StudioSessionsDrawerProps> }>;
  const commit = () => {
    let renders = 0;
    do {
      if (++renders > 20) throw new Error('Workbench did not settle');
      hooks.cursor = 0; hooks.dirty = false;
      view = SessionsWorkbenchApp();
      // Layout cleanup/setup runs before passive effects; both keep their real dependency slots.
      for (const effect of hooks.layoutEffects.splice(0)) effect();
      for (const effect of hooks.effects.splice(0)) effect();
    } while (hooks.dirty);
  };
  const dispatch = (value: unknown) => window.dispatchEvent(new MessageEvent('message', { data: value }));
  const reply = (request: SessionsWorkbenchRequestMessage, payload: StudioSessionsReply) => {
    dispatch({ type: 'SESSIONS_WORKBENCH_REPLY', protocolVersion: 1, generation, requestId: request.requestId, payload });
    commit();
  };
  const settle = (start = 0) => {
    let index = start;
    while (index < sent.length) {
      if (index > start + 40) throw new Error('Workbench messages did not settle');
      const request = sent[index++]!;
      const identity = { version: 1 as const, revision: request.payload.revision };
      const payload: StudioSessionsReply = request.payload.type === 'list'
        ? { ...identity, type: 'page', enabled: true, sources: [], rows: [] }
        : request.payload.type === 'collections-list' ? { ...identity, type: 'collections', metadataRevision: '4',
          collections: [{ collectionId: 'current-collection', displayName: 'Current collection', entryCount: 1 }],
          entries: request.payload.collectionId === undefined ? [] : [{ entryId: 'entry-1', collectionId: 'current-collection', referenceKind: 'file', available: false }] }
          : request.payload.type === 'previews-list' ? { ...identity, type: 'previews', previews: [] }
            : { ...identity, type: 'done', outcome: 'accepted' };
      reply(request, payload);
    }
  };
  const changed = (eventGeneration = generation, reason?: string) => dispatch({ type: 'SESSIONS_WORKBENCH_CHANGED', protocolVersion: 1,
    generation: eventGeneration, ...(reason === undefined ? {} : { reason }) });
  const state = (active: boolean, visible = active) => dispatch({ type: 'SESSIONS_WORKBENCH_STATE', protocolVersion: 1, generation, active, visible });
  const visit = (route: 'sessions' | 'collections' | 'previews' | 'mcp' | 'diagnostics' | 'import') => { view.props.onWorkspaceRoute?.(route); commit(); };
  commit(); settle();
  const remount = () => {
    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    hooks.cursor = 0; hooks.dirty = false; hooks.slots = []; hooks.layoutEffects = []; hooks.effects = []; commit();
  };
  return { sent, cancellations, commit, dispatch, reply, settle, changed, state, visit, remount, persisted: () => persisted,
    importPanel: () => (view.props.imports as ReactElement<Parameters<typeof StudioImportPanel>[0]>).props,
    layout: () => view.props, projection: () => view.props.sessions.props };
}

describe('Import request recovery', () => {
  const previewId = '01c9db06-deac-40b4-a71b-a1d061ab3533';

  function startCreate(savedLeft = true) {
    const workbench = fixture(272, { studioImportDraft: '{"test":true}\n', studioActiveDrawer: savedLeft ? 'sessions' : 'none' });
    workbench.visit('import');
    workbench.importPanel().onInspect();
    workbench.commit();
    const request = workbench.sent.find(message => message.payload.type === 'add-source')!;
    if (request.payload.type !== 'add-source' || request.payload.action !== 'create-inline-preview') throw new Error('Expected create');
    const receipt = { version: 1, revision: request.payload.revision, type: 'inline-preview-created', operationId: request.payload.operationId, previewId } as const;
    return { workbench, request, receipt };
  }

  it('checks a fresh expanded draft without submitting until its explicit Open', () => {
    const workbench = fixture(272, { studioImportDraft: '{"test":true}\n' });
    workbench.visit('import');
    workbench.importPanel().onMode(true);
    workbench.commit();
    workbench.importPanel().onInspect();
    workbench.commit();
    const review = workbench.importPanel().review!;
    expect(review.text).toBe('{"test":true}\n');
    expect(workbench.importPanel().busy).toBe(false);
    expect(workbench.sent.filter(message => message.payload.type === 'add-source' || message.payload.type === 'preview-open')).toEqual([]);
    workbench.importPanel().onOpen(review);
    workbench.commit();
    const creates = workbench.sent.filter(message => message.payload.type === 'add-source');
    expect(creates).toHaveLength(1);
    const create = creates[0]!;
    if (create.payload.type !== 'add-source' || create.payload.action !== 'create-inline-preview') throw new Error('Expected create');
    expect(create.payload.text).toBe(review.text);
    workbench.reply(create, { version: 1, revision: create.payload.revision, type: 'inline-preview-created',
      operationId: create.payload.operationId, previewId });
    expect(workbench.sent.filter(message => message.payload.type === 'preview-open').map(message => message.payload)).toEqual([
      expect.objectContaining({ previewId, target: 'temporary' }),
    ]);
  });

  it('clears an ordinarily completed draft before checking the same text in expanded Import', () => {
    const { workbench, request, receipt } = startCreate();
    workbench.reply(request, receipt);
    const open = workbench.sent.find(message => message.payload.type === 'preview-open')!;
    workbench.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
    expect(workbench.importPanel().draft).toBe('');
    expect(workbench.importPanel().review).toBeUndefined();
    expect(workbench.importPanel().busy).toBe(false);
    workbench.importPanel().onMode(true);
    workbench.commit();
    workbench.importPanel().onDraft('{"test":true}\n');
    workbench.commit();
    workbench.importPanel().onInspect();
    workbench.commit();
    expect(workbench.importPanel().review?.text).toBe('{"test":true}\n');
    expect(workbench.importPanel().busy).toBe(false);
    expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
    expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(1);
  });

  it.each(['inactive-late-done', 'navigation-late-done', 'failed-open'] as const)(
    'keeps expanded Check side-effect free after %s and reuses the exact preview only on explicit Open', cause => {
      const { workbench, request, receipt } = startCreate();
      workbench.reply(request, receipt);
      const open = workbench.sent.find(message => message.payload.type === 'preview-open')!;
      const review = workbench.importPanel().review!;
      if (cause === 'failed-open') {
        workbench.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'unavailable' });
        expect(workbench.importPanel().error).toMatch(/retry/i);
      } else {
        if (cause === 'inactive-late-done') { workbench.state(false); workbench.commit(); }
        else workbench.visit('previews');
        workbench.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
        if (cause === 'inactive-late-done') { workbench.state(true); workbench.commit(); }
        else workbench.visit('import');
      }
      workbench.importPanel().onMode(true);
      workbench.commit();
      expect(workbench.importPanel().draft).toBe(review.text);
      const allocate = vi.spyOn(crypto, 'randomUUID');
      try {
        workbench.importPanel().onInspect();
        workbench.commit();
        expect(workbench.importPanel().review).toBe(review);
        expect(workbench.importPanel().busy).toBe(false);
        expect(workbench.importPanel().error).toBeUndefined();
        expect(workbench.importPanel().status).toBeUndefined();
        expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
        expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(1);
        workbench.importPanel().onOpen(workbench.importPanel().review!);
        workbench.commit();
        expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
        const opens = workbench.sent.filter(message => message.payload.type === 'preview-open');
        expect(opens).toHaveLength(2);
        expect(opens[1]?.payload).toEqual(expect.objectContaining({ previewId, target: 'temporary' }));
        expect(opens[1]?.requestId).not.toBe(open.requestId);
        expect(allocate).not.toHaveBeenCalled();
        workbench.reply(opens[1]!, { version: 1, revision: opens[1]!.payload.revision, type: 'done', outcome: 'shown' });
        expect(workbench.importPanel().draft).toBe('');
        expect(workbench.importPanel().review).toBeUndefined();
        expect(workbench.importPanel().busy).toBe(false);
      } finally { allocate.mockRestore(); }
    },
  );

  it('checks a retained draft after an unchanged-text edit without replaying its old open', () => {
    const { workbench, request, receipt } = startCreate();
    workbench.reply(request, receipt);
    const open = workbench.sent.find(message => message.payload.type === 'preview-open')!;
    const review = workbench.importPanel().review!;
    workbench.state(false);
    workbench.commit();
    workbench.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
    workbench.state(true);
    workbench.commit();
    workbench.importPanel().onMode(true);
    workbench.commit();
    workbench.importPanel().onDraft(review.text);
    workbench.commit();
    workbench.importPanel().onInspect();
    workbench.commit();
    expect(workbench.importPanel().review?.text).toBe(review.text);
    expect(workbench.importPanel().review).not.toBe(review);
    expect(workbench.importPanel().busy).toBe(false);
    expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
    expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(1);
    workbench.importPanel().onOpen(workbench.importPanel().review!);
    workbench.commit();
    const creates = workbench.sent.filter(message => message.payload.type === 'add-source');
    expect(creates).toHaveLength(2);
    expect(creates[1]?.payload).toEqual(expect.objectContaining({ action: 'create-inline-preview', text: review.text }));
    expect(creates[1]?.payload).not.toEqual(expect.objectContaining({ operationId: receipt.operationId }));
    expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(1);
  });

  it('keeps sidebar Check automatic when retrying a retained preview', () => {
    const { workbench, request, receipt } = startCreate();
    workbench.reply(request, receipt);
    const open = workbench.sent.find(message => message.payload.type === 'preview-open')!;
    workbench.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'unavailable' });
    expect(workbench.importPanel().expanded).toBe(false);
    workbench.importPanel().onInspect();
    workbench.commit();
    expect(workbench.importPanel().busy).toBe(true);
    expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
    expect(workbench.sent.filter(message => message.payload.type === 'preview-open').map(message => message.payload)).toEqual([open.payload, open.payload]);
  });

  it.each(['creating', 'opening'] as const)('continues an already-started sidebar %s across expansion', phase => {
    const { workbench, request, receipt } = startCreate();
    if (phase === 'opening') workbench.reply(request, receipt);
    const review = workbench.importPanel().review!;
    workbench.importPanel().onMode(true);
    workbench.commit();
    if (phase === 'creating') workbench.reply(request, receipt);
    expect(workbench.importPanel().expanded).toBe(true);
    expect(workbench.importPanel().review).toBe(review);
    expect(workbench.importPanel().busy).toBe(true);
    workbench.importPanel().onInspect();
    workbench.commit();
    expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
    const opens = workbench.sent.filter(message => message.payload.type === 'preview-open');
    expect(opens).toHaveLength(1);
    expect(opens[0]?.payload).toEqual(expect.objectContaining({ previewId, target: 'temporary' }));
    expect(workbench.cancellations).toEqual([]);
    workbench.reply(opens[0]!, { version: 1, revision: opens[0]!.payload.revision, type: 'done', outcome: 'shown' });
    expect(workbench.importPanel().draft).toBe('');
    expect(workbench.importPanel().review).toBeUndefined();
    expect(workbench.importPanel().busy).toBe(false);
  });

  it.each(['leave', 'edit'] as const)('retires an already dispatched Import open on %s', cause => {
    const { workbench, request, receipt } = startCreate();
    workbench.reply(request, receipt);
    const open = workbench.sent.find(message => message.payload.type === 'preview-open')!;
    workbench.importPanel().onMode(true);
    workbench.commit();
    expect(workbench.cancellations).toEqual([]);
    if (cause === 'leave') workbench.visit('previews');
    else { workbench.importPanel().onDraft('{"new":true}'); workbench.commit(); }
    expect(workbench.cancellations).toEqual([expect.objectContaining({ type: 'SESSIONS_WORKBENCH_CANCEL', generation, requestId: open.requestId })]);
  });

  it.each(['late', 'lost'] as const)('retains the original create identity across navigation with a %s receipt', delivery => {
    const { workbench, request, receipt } = startCreate();
    workbench.visit('previews');
    if (delivery === 'late') workbench.reply(request, receipt);
    expect(workbench.sent.some(message => message.payload.type === 'preview-open')).toBe(false);
    expect(workbench.importPanel().draft).toBe('{"test":true}\n');
    workbench.visit('import');
    workbench.importPanel().onOpen(workbench.importPanel().review!);
    workbench.commit();
    const recoveryRead = workbench.sent.filter(message => message.payload.type === 'previews-list').at(-1)!;
    workbench.reply(recoveryRead, { version: 1, revision: recoveryRead.payload.revision, type: 'previews', previews: [] });
    const creates = workbench.sent.filter(message => message.payload.type === 'add-source');
    if (delivery === 'lost') {
      expect(creates).toHaveLength(2);
      expect(creates[1]?.payload).toEqual(request.payload);
      workbench.reply(creates[1]!, receipt);
    } else expect(creates).toHaveLength(1);
    expect(workbench.sent.filter(message => message.payload.type === 'preview-open').map(message => message.payload)).toEqual([expect.objectContaining({ previewId })]);
  });

  it.each([false, true])('restores expanded Import and closes without toggling the saved Sessions pane (%s)', savedLeft => {
    const frame = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', frame);
    try {
      const { workbench, request, receipt } = startCreate(savedLeft);
      const savedDrawer = workbench.persisted().studioActiveDrawer;
      workbench.reply(request, receipt);
      const open = workbench.sent.find(message => message.payload.type === 'preview-open')!;
      workbench.importPanel().onMode(true);
      workbench.commit();
      const requests = [...workbench.sent];
      const pending = workbench.importPanel();
      workbench.layout().onCollapseImport?.();
      workbench.commit();
      expect(workbench.layout().workspaceRoute).toBe('import');
      expect(workbench.importPanel().expanded).toBe(false);
      expect(workbench.importPanel().draft).toBe(pending.draft);
      expect(workbench.importPanel().review).toBe(pending.review);
      expect(workbench.importPanel().busy).toBe(true);
      expect(workbench.sent).toEqual(requests);
      expect(workbench.cancellations).toEqual([]);
      expect(workbench.persisted().studioActiveDrawer).toBe(savedDrawer);
      workbench.layout().onCloseImport?.();
      workbench.commit();
      expect(workbench.layout().workspaceRoute).toBe('sessions');
      expect(workbench.persisted().studioActiveDrawer).toBe(savedDrawer);
      expect(workbench.cancellations).toEqual([expect.objectContaining({ requestId: open.requestId })]);
      expect(frame).toHaveBeenCalledOnce();
    } finally { vi.stubGlobal('requestAnimationFrame', undefined); }
  });

  it('recovers an authorization receipt lost after commit by retrying the same grant and provider', () => {
    vi.useFakeTimers();
    try {
      const workbench = fixture();
      workbench.visit('import');
      workbench.importPanel().onChoose('file');
      workbench.commit();
      const picker = workbench.sent.find(message => message.payload.type === 'add-source')!;
      vi.advanceTimersByTime(60_000);
      workbench.commit();
      expect(workbench.importPanel().busy).toBe(true);
      workbench.reply(picker, { version: 1, revision: picker.payload.revision, type: 'source-grant',
        grant: { grantId: previewId, displayName: 'Source', sourceKind: 'file' } });
      workbench.importPanel().onGrant('generic');
      workbench.commit();
      const firstConfirm = workbench.sent.find(message => message.payload.type === 'source-grant-confirm')!;
      vi.advanceTimersByTime(30_000);
      workbench.commit();
      expect(workbench.importPanel().busy).toBe(false);
      expect(workbench.importPanel().error).toMatch(/confirm/i);
      workbench.importPanel().onGrant('codex');
      workbench.commit();
      expect(workbench.sent.filter(message => message.payload.type === 'source-grant-confirm')).toHaveLength(1);
      const recoveryRead = workbench.sent.filter(message => message.payload.type === 'list').at(-1)!;
      workbench.reply(recoveryRead, { version: 1, revision: recoveryRead.payload.revision, type: 'page', enabled: true, sources: [], rows: [] });
      const confirms = workbench.sent.filter(message => message.payload.type === 'source-grant-confirm');
      expect(confirms).toHaveLength(2);
      expect(confirms[1]?.payload).toEqual(firstConfirm.payload);
      const done = { version: 1, revision: firstConfirm.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'synthetic-added' } as const;
      workbench.reply(firstConfirm, done);
      expect(workbench.layout().workspaceRoute).toBe('import');
      workbench.reply(confirms[1]!, done);
      expect(workbench.layout().workspaceRoute).toBe('sessions');
      expect(workbench.projection().scope.sourceId).toBe('synthetic-added');
    } finally { vi.useRealTimers(); }
  });
});

describe('V07 authoritative Import recovery', () => {
  const previewId = 'a0a8cff5-8ff3-4301-987d-a5901ed7f3be';

  function startRecoveryCreate() {
    const workbench = fixture(272, { studioImportDraft: '{"recovery":true}\n' });
    workbench.visit('import');
    workbench.importPanel().onInspect();
    workbench.commit();
    const request = workbench.sent.find(message => message.payload.type === 'add-source')!;
    if (request.payload.type !== 'add-source' || request.payload.action !== 'create-inline-preview') throw new Error('Expected inline create');
    const receipt = { version: 1, revision: request.payload.revision, type: 'inline-preview-created', operationId: request.payload.operationId, previewId } as const;
    return { workbench, request, receipt };
  }

  function startRecoveryConfirm() {
    const workbench = fixture();
    workbench.visit('import');
    workbench.importPanel().onChoose('file');
    workbench.commit();
    const picker = workbench.sent.find(message => message.payload.type === 'add-source')!;
    workbench.reply(picker, { version: 1, revision: picker.payload.revision, type: 'source-grant',
      grant: { grantId: previewId, displayName: 'Synthetic recovery source', sourceKind: 'file' } });
    workbench.importPanel().onGrant('generic');
    workbench.commit();
    const request = workbench.sent.find(message => message.payload.type === 'source-grant-confirm')!;
    return { workbench, request };
  }

  it('requires a successful current Previews read before retrying an unknown create with its original identity', () => {
    vi.useFakeTimers();
    try {
      const { workbench, request, receipt } = startRecoveryCreate();
      const start = workbench.sent.length;
      vi.advanceTimersByTime(30_000);
      workbench.commit();
      const retry = () => { workbench.importPanel().onOpen(workbench.importPanel().review!); workbench.commit(); };
      retry();
      expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
      const firstRead = workbench.sent.slice(start).find(message => message.payload.type === 'previews-list');
      expect(firstRead).toBeDefined();
      if (!firstRead) throw new Error('Unknown create must reconcile Previews before retry');
      workbench.reply(firstRead, { version: 1, revision: firstRead.payload.revision, type: 'done', outcome: 'failed' });
      retry();
      expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
      const freshRead = workbench.sent.filter(message => message.payload.type === 'previews-list').at(-1)!;
      expect(freshRead.requestId).not.toBe(firstRead.requestId);
      // An old read's late success cannot unlock the newer recovery owner.
      workbench.reply(firstRead, { version: 1, revision: firstRead.payload.revision, type: 'previews', previews: [] });
      expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
      workbench.reply(freshRead, { version: 1, revision: freshRead.payload.revision, type: 'previews', previews: [] });
      retry();
      const creates = workbench.sent.filter(message => message.payload.type === 'add-source');
      expect(creates).toHaveLength(2);
      expect(creates[1]!.payload).toEqual(request.payload);
      expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(0);
      workbench.reply(creates[1]!, receipt);
      expect(workbench.sent.filter(message => message.payload.type === 'preview-open').map(message => message.payload)).toEqual([
        expect.objectContaining({ previewId, target: 'temporary' }),
      ]);
    } finally { vi.useRealTimers(); }
  });

  it('requires a successful current Sessions read before retrying an unknown confirmation with its original grant and provider', () => {
    vi.useFakeTimers();
    try {
      const { workbench, request } = startRecoveryConfirm();
      const start = workbench.sent.length;
      vi.advanceTimersByTime(30_000);
      workbench.commit();
      const retry = () => { workbench.importPanel().onGrant('codex'); workbench.commit(); };
      retry();
      expect(workbench.sent.filter(message => message.payload.type === 'source-grant-confirm')).toHaveLength(1);
      const firstRead = workbench.sent.slice(start).find(message => message.payload.type === 'list');
      expect(firstRead).toBeDefined();
      if (!firstRead) throw new Error('Unknown confirmation must reconcile Sessions before retry');
      workbench.reply(firstRead, { version: 1, revision: firstRead.payload.revision, type: 'done', outcome: 'failed' });
      retry();
      expect(workbench.sent.filter(message => message.payload.type === 'source-grant-confirm')).toHaveLength(1);
      const freshRead = workbench.sent.filter(message => message.payload.type === 'list').at(-1)!;
      expect(freshRead.requestId).not.toBe(firstRead.requestId);
      workbench.reply(firstRead, { version: 1, revision: firstRead.payload.revision, type: 'page', enabled: true, sources: [], rows: [] });
      expect(workbench.sent.filter(message => message.payload.type === 'source-grant-confirm')).toHaveLength(1);
      workbench.reply(freshRead, { version: 1, revision: freshRead.payload.revision, type: 'page', enabled: true, sources: [], rows: [] });
      retry();
      const confirms = workbench.sent.filter(message => message.payload.type === 'source-grant-confirm');
      expect(confirms).toHaveLength(2);
      expect(confirms[1]!.payload).toEqual(request.payload);
      expect(workbench.layout().workspaceRoute).toBe('import');
      workbench.reply(confirms[1]!, { version: 1, revision: confirms[1]!.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'synthetic-recovered' });
      expect(workbench.layout().workspaceRoute).toBe('sessions');
      expect(workbench.projection().scope.sourceId).toBe('synthetic-recovered');
    } finally { vi.useRealTimers(); }
  });

  it('does not revive a timed-out confirmation continuation when its original receipt arrives late', () => {
    vi.useFakeTimers();
    try {
      const { workbench, request } = startRecoveryConfirm();
      vi.advanceTimersByTime(30_000);
      workbench.commit();
      workbench.reply(request, { version: 1, revision: request.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'synthetic-late' });
      expect(workbench.layout().workspaceRoute).toBe('import');
      expect(workbench.projection().scope.sourceId).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  for (const kind of ['create', 'confirm'] as const) {
    it.each(['wrong-generation', 'wrong-request', 'wrong-revision', 'wrong-payload', 'incomplete-payload', 'failed-read', 'read-timeout', 'projection-change'] as const)(
      `keeps unknown ${kind} blocked after %s and permits an explicit fresh-read recovery`, fault => {
        vi.useFakeTimers();
        try {
          const { workbench, request } = kind === 'create' ? startRecoveryCreate() : startRecoveryConfirm();
          const mutationType = kind === 'create' ? 'add-source' : 'source-grant-confirm';
          const readType = kind === 'create' ? 'previews-list' : 'list';
          const retry = () => {
            if (kind === 'create') workbench.importPanel().onOpen(workbench.importPanel().review!);
            else workbench.importPanel().onGrant('codex');
            workbench.commit();
          };
          const start = workbench.sent.length;
          vi.advanceTimersByTime(30_000); workbench.commit();
          retry();
          const read = workbench.sent.slice(start).find(message => message.payload.type === readType)!;
          expect(read).toBeDefined();
          const success = kind === 'create'
            ? { version: 1, revision: read.payload.revision, type: 'previews', previews: [] } as const
            : { version: 1, revision: read.payload.revision, type: 'page', enabled: true, sources: [], rows: [] } as const;
          if (fault === 'projection-change') { workbench.changed(); workbench.commit(); }
          if (fault !== 'read-timeout') {
            workbench.dispatch({ type: 'SESSIONS_WORKBENCH_REPLY', protocolVersion: 1,
              generation: fault === 'wrong-generation' ? 'b'.repeat(32) : generation,
              requestId: fault === 'wrong-request' ? crypto.randomUUID() : read.requestId,
              payload: fault === 'wrong-revision' ? { ...success, revision: read.payload.revision + 1 }
                : fault === 'wrong-payload' ? { version: 1, revision: read.payload.revision, type: 'done', outcome: 'accepted' }
                  : fault === 'incomplete-payload' ? { version: 1, revision: read.payload.revision, type: 'previews' }
                    : fault === 'failed-read' ? { version: 1, revision: read.payload.revision, type: 'done', outcome: 'failed' } : success });
            workbench.commit();
          }
          expect(workbench.sent.filter(message => message.payload.type === mutationType)).toHaveLength(1);
          expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(0);
          vi.advanceTimersByTime(30_000); workbench.commit();
          retry();
          const fresh = workbench.sent.filter(message => message.payload.type === readType).at(-1)!;
          expect(fresh.requestId).not.toBe(read.requestId);
          expect(workbench.sent.filter(message => message.payload.type === mutationType)).toHaveLength(1);
          workbench.reply(fresh, { ...success, revision: fresh.payload.revision });
          const mutations = workbench.sent.filter(message => message.payload.type === mutationType);
          expect(mutations).toHaveLength(2);
          expect(mutations[1]!.payload).toEqual(request.payload);
        } finally { vi.useRealTimers(); }
      },
    );
  }

  it('keeps expanded Check free of create and open after the unknown-create read succeeds', () => {
    vi.useFakeTimers();
    try {
      const { workbench, request } = startRecoveryCreate();
      vi.advanceTimersByTime(30_000); workbench.commit();
      workbench.importPanel().onMode(true); workbench.commit();
      workbench.importPanel().onInspect(); workbench.commit();
      const read = workbench.sent.filter(message => message.payload.type === 'previews-list').at(-1)!;
      workbench.reply(read, { version: 1, revision: read.payload.revision, type: 'previews', previews: [] });
      workbench.importPanel().onInspect(); workbench.commit();
      expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
      expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(0);
      workbench.importPanel().onOpen(workbench.importPanel().review!); workbench.commit();
      const creates = workbench.sent.filter(message => message.payload.type === 'add-source');
      expect(creates).toHaveLength(2);
      expect(creates[1]!.payload).toEqual(request.payload);
    } finally { vi.useRealTimers(); }
  });

  it('waits for its correlated successful read before opening a late exact receipt and ignores an unrelated list success', () => {
    vi.useFakeTimers();
    try {
      const { workbench, request, receipt } = startRecoveryCreate();
      vi.advanceTimersByTime(30_000); workbench.commit();
      const read = workbench.sent.filter(message => message.payload.type === 'previews-list').at(-1)!;
      workbench.reply(request, receipt);
      const unrelated = workbench.sent.filter(message => message.payload.type === 'previews-list').at(-1)!;
      expect(unrelated.requestId).not.toBe(read.requestId);
      workbench.importPanel().onOpen(workbench.importPanel().review!); workbench.commit();
      expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(0);
      workbench.reply(unrelated, { version: 1, revision: unrelated.payload.revision, type: 'previews', previews: [] });
      expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(0);
      workbench.reply(read, { version: 1, revision: read.payload.revision, type: 'previews', previews: [] });
      expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
      expect(workbench.sent.filter(message => message.payload.type === 'preview-open').map(message => message.payload)).toEqual([
        expect.objectContaining({ previewId, target: 'temporary' }),
      ]);
    } finally { vi.useRealTimers(); }
  });

  it.each(['leave', 'inactive', 'scope', 'remount'] as const)(
    'retires a queued confirmation recovery after %s before late list and confirmation receipts', cause => {
      vi.useFakeTimers();
      try {
        const { workbench, request } = startRecoveryConfirm();
        vi.advanceTimersByTime(30_000); workbench.commit();
        workbench.importPanel().onGrant('generic'); workbench.commit();
        const read = workbench.sent.filter(message => message.payload.type === 'list').at(-1)!;
        if (cause === 'leave') workbench.visit('previews');
        else if (cause === 'inactive') { workbench.state(false); workbench.commit(); }
        else if (cause === 'scope') { workbench.projection().onScope({ provider: 'codex', sort: 'activity' }); workbench.commit(); }
        else workbench.remount();
        const route = workbench.layout().workspaceRoute;
        workbench.reply(read, { version: 1, revision: read.payload.revision, type: 'page', enabled: true, sources: [], rows: [] });
        workbench.reply(request, { version: 1, revision: request.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'synthetic-retired' });
        expect(workbench.sent.filter(message => message.payload.type === 'source-grant-confirm')).toHaveLength(1);
        expect(workbench.layout().workspaceRoute).toBe(route);
        expect(workbench.projection().scope.sourceId).not.toBe('synthetic-retired');
      } finally { vi.useRealTimers(); }
    },
  );

  it.each(['edit', 'leave', 'inactive', 'scope', 'remount'] as const)(
    'does not revive an unknown create owner after %s when the list and creation receipts arrive late', cause => {
      vi.useFakeTimers();
      try {
        const { workbench, request, receipt } = startRecoveryCreate();
        const start = workbench.sent.length;
        vi.advanceTimersByTime(30_000);
        workbench.commit();
        const read = workbench.sent.slice(start).find(message => message.payload.type === 'previews-list');
        expect(read).toBeDefined();
        if (!read) throw new Error('Expected unknown-create recovery read');
        if (cause === 'edit') { workbench.importPanel().onDraft('{"replacement":true}\n'); workbench.commit(); }
        else if (cause === 'leave') workbench.visit('sessions');
        else if (cause === 'inactive') { workbench.state(false); workbench.commit(); }
        else if (cause === 'scope') { workbench.projection().onScope({ provider: 'codex', sort: 'activity' }); workbench.commit(); }
        else workbench.remount();
        const route = workbench.layout().workspaceRoute;
        const draft = workbench.importPanel().draft;
        workbench.reply(read, { version: 1, revision: read.payload.revision, type: 'previews', previews: [] });
        workbench.reply(request, receipt);
        expect(workbench.sent.filter(message => message.payload.type === 'add-source')).toHaveLength(1);
        expect(workbench.sent.filter(message => message.payload.type === 'preview-open')).toHaveLength(0);
        expect(workbench.layout().workspaceRoute).toBe(route);
        expect(workbench.importPanel().draft).toBe(draft);
        expect(workbench.importPanel().busy).toBe(false);
      } finally { vi.useRealTimers(); }
    },
  );
});

function infoTarget(provider: 'codex' | 'kimi' | 'pi', suffix: string = provider, catalogGeneration = 'catalog-1') {
  const source: StudioSessionSource = { sourceId: 'synthetic-' + suffix, provider, label: 'Synthetic ' + suffix + ' source',
    generation: catalogGeneration, count: 2, status: 'cached', hasMore: false,
    reference: { providerId: provider, sourceId: 'synthetic-' + suffix, nativeId: '@source', referenceKind: 'source' } };
  const row: StudioSessionRow = { sourceId: source.sourceId, generation: source.generation, nativeId: 'synthetic-target',
    providerId: provider, label: 'Synthetic ' + suffix + ' target', kind: 'session', hasChildren: false, activityAt: '2026-01-01T00:00:00Z' };
  return { source, row, selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId },
    scope: { provider, sourceId: source.sourceId, sort: 'activity' as const } };
}
function infoPage(f: ReturnType<typeof fixture>, sources: readonly StudioSessionSource[], rows: readonly StudioSessionRow[], nextCursor?: string) {
  const request = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
  f.reply(request, { version: 1, revision: request.payload.revision, type: 'page', enabled: true, sources, rows,
    ...(nextCursor === undefined ? {} : { nextCursor }) });
  return request;
}

describe('Ledger Source Info', () => {
  it('opens accepted catalog details locally and preserves direct session open', () => {
    const workbench = fixture(272, { studioWorkbenchDetailOpen: false });
    const target = infoTarget('codex');
    workbench.projection().onScope(target.scope); workbench.commit();
    infoPage(workbench, [target.source], [target.row]);

    const messageCount = workbench.sent.length;
    workbench.projection().onSourceInfo!(target.source); workbench.commit();
    const detail = renderToStaticMarkup(workbench.layout().detail);
    expect(workbench.layout().rightOpen).toBe(true);
    expect(workbench.sent).toHaveLength(messageCount);
    expect(detail).toContain(target.source.label);
    expect(detail).toContain('<dt>Cached sessions</dt><dd>2</dd>');
    expect(detail).toContain('<dt>Last checked</dt><dd>Unknown</dd>');
    expect(detail).toContain('<dt>Physical identity</dt><dd>Unavailable in the catalog</dd>');

    workbench.projection().onAction({ type: 'open', selected: target.selected }); workbench.commit();
    expect(workbench.sent.filter(message => message.payload.type === 'open').at(-1)?.payload).toMatchObject({ selected: target.selected });
    expect(renderToStaticMarkup(workbench.layout().detail)).not.toContain('Source Info');
  });

  it.each(['revoke', 'generation change'])('retires Source Info and rejects a stale action after %s', change => {
    const workbench = fixture();
    const target = infoTarget('codex');
    workbench.projection().onScope(target.scope); workbench.commit();
    infoPage(workbench, [target.source], [target.row], 'source-info-next');
    const showSourceInfo = workbench.projection().onSourceInfo!;
    showSourceInfo(target.source); workbench.commit();
    expect(renderToStaticMarkup(workbench.layout().detail)).toContain(target.source.label);

    if (change === 'revoke') {
      workbench.changed(generation, 'authority'); workbench.commit();
    } else {
      workbench.projection().onNext(); workbench.commit();
      const replacement = infoTarget('codex', 'codex', 'catalog-2');
      infoPage(workbench, [replacement.source], [replacement.row]);
    }
    showSourceInfo(target.source); workbench.commit();
    expect(renderToStaticMarkup(workbench.layout().detail)).not.toContain('Source Info');
  });
});

function externalInfoTarget(f: ReturnType<typeof fixture>, target: ReturnType<typeof infoTarget>) {
  f.dispatch({ protocolVersion: 1, direction: 'host-to-webview', delivery: 'broadcast', type: 'OPEN_EMBEDDED_SESSIONS',
    documentId: 'synthetic-studio', generation, requestId: '', payload: { version: 1,
      presentation: { section: 'sessions', scope: target.scope, leftPaneWidth: 272 } } });
  f.commit();
}
function attachInfoTarget(f: ReturnType<typeof fixture>, target: ReturnType<typeof infoTarget>, revision = 1) {
  const address = { generation, attachmentId: '00000000-0000-4000-8000-' + String(revision).padStart(12, '0'), navigationRevision: revision };
  const source = { uri: 'file:///synthetic-' + revision + '.jsonl', documentId: 'synthetic-doc-' + revision,
    generation: 'synthetic-physical-' + revision, epoch: 1, pageSize: 100 };
  f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_ATTACHED', source }); f.commit();
  const shown = { ...address, protocolVersion: 1, type: 'STUDIO_READER_SHOWN', selected: target.selected,
    source: { documentId: source.documentId, generation: source.generation, epoch: source.epoch } };
  return { shown, show() { f.dispatch(shown); f.commit(); } };
}
function visibleSessionInfo(f: ReturnType<typeof fixture>) {
  f.layout().inspector!.selectSession(); f.commit();
  const layout = f.layout();
  const html = renderToStaticMarkup(<StudioInspectorPanel inspector={layout.inspector} visible hasReader={layout.hasReader ?? false}
    source={layout.readerSource} onClose={() => {}}>{layout.detail}</StudioInspectorPanel>);
  for (const id of ['sessions-workbench-detail', 'record-detail-views-panel-session']) {
    const opening = html.match(new RegExp('<[^>]+id="' + id + '"[^>]*>'))?.[0];
    expect(opening).toBeDefined(); expect(opening).not.toMatch(/\s(?:hidden|inert)(?:=|\s|>)/u);
  }
  return html;
}

describe('Session info target identity in the visible Inspector branch', () => {
  it.each(['before', 'after'] as const)('resolves the exact cold SHOWN target with an authorized page arriving %s SHOWN', order => {
    const f = fixture(); const target = infoTarget('kimi'); externalInfoTarget(f, target);
    if (order === 'before') infoPage(f, [target.source], [target.row]);
    const attached = attachInfoTarget(f, target); const requests = f.sent.length;
    expect(f.projection().currentSession).toBeUndefined(); attached.show();
    expect(f.projection().currentSession).toEqual(target.selected); expect(f.sent).toHaveLength(requests);
    if (order === 'after') infoPage(f, [target.source], [target.row]);
    const html = visibleSessionInfo(f);
    expect(html).toContain('Selected session metadata'); expect(html).toContain(target.row.label);
    expect(html).toContain(target.source.label); expect(html).toContain('<dd>kimi</dd>');
    expect(html).toContain('<dd>session</dd>'); expect(html).toContain(target.row.activityAt);
    expect(html).not.toContain('No session selected');
  });

  it('retires completed Codex metadata when a newer external Kimi handoff begins, before its SHOWN', () => {
    const f = fixture(); const old = infoTarget('codex'); const next = infoTarget('kimi');
    f.projection().onScope(old.scope); f.commit(); infoPage(f, [old.source], [old.row]);
    f.projection().onAction({ type: 'open', selected: old.selected }); f.commit();
    const oldOpen = f.sent.filter(message => message.payload.type === 'open').at(-1)!;
    const previous = attachInfoTarget(f, old); previous.show();
    f.reply(oldOpen, { version: 1, revision: oldOpen.payload.revision, type: 'done', outcome: 'shown' });
    expect(visibleSessionInfo(f)).toContain(old.row.label); externalInfoTarget(f, next);
    expect(visibleSessionInfo(f)).not.toContain(old.row.label); expect(visibleSessionInfo(f)).not.toContain(old.source.label);
    attachInfoTarget(f, next, 2).show(); previous.show(); infoPage(f, [next.source], [next.row]);
    const html = visibleSessionInfo(f);
    expect(html).toContain(next.row.label); expect(html).toContain(next.source.label);
    expect(html).not.toContain(old.row.label); expect(html).not.toContain('<dd>codex</dd>');
    expect(f.projection().currentSession).toEqual(next.selected);
  });

  it('keeps an off-page target honestly unavailable until its exact row arrives, without scanning', () => {
    const f = fixture(); const target = infoTarget('kimi');
    externalInfoTarget(f, target); infoPage(f, [target.source], [], 'synthetic-next-page');
    attachInfoTarget(f, target).show(); const requests = f.sent.length; const absent = visibleSessionInfo(f);
    expect(absent).toContain('Session info unavailable'); expect(absent).not.toContain(target.row.label);
    expect(absent).not.toContain(target.source.label); expect(absent).not.toContain('<dt>Provider</dt>');
    expect(f.sent).toHaveLength(requests);
    f.projection().onNext(); f.commit(); infoPage(f, [target.source], [target.row]);
    expect(visibleSessionInfo(f)).toContain(target.row.label);
  });

  it('resolves a confirmed child only from an accepted matching branch page', () => {
    const f = fixture(); const target = infoTarget('kimi');
    const parent = { ...target.row, nativeId: 'synthetic-parent', label: 'Synthetic parent', hasChildren: true };
    externalInfoTarget(f, target); infoPage(f, [target.source], [parent]); attachInfoTarget(f, target).show();
    expect(visibleSessionInfo(f)).not.toContain(parent.label);
    f.projection().onBranch!({ ...parent, sort: 'activity' }); f.commit(); infoPage(f, [target.source], [target.row]);
    expect(visibleSessionInfo(f)).toContain(target.row.label);
  });

  it('clears resolved fields on an authorized generation change without rebinding the same native ID', () => {
    const f = fixture(); const target = infoTarget('codex');
    f.projection().onScope(target.scope); f.commit(); infoPage(f, [target.source], [target.row], 'generation-next');
    f.projection().onAction({ type: 'open', selected: target.selected }); f.commit();
    const open = f.sent.filter(message => message.payload.type === 'open').at(-1)!;
    f.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
    expect(visibleSessionInfo(f)).toContain(target.row.label); f.projection().onNext(); f.commit();
    const replacement = infoTarget('codex', 'codex', 'catalog-2');
    replacement.row = { ...replacement.row, label: 'Synthetic replacement generation' };
    infoPage(f, [replacement.source], [replacement.row]); const html = visibleSessionInfo(f);
    expect(html).not.toContain(target.row.label); expect(html).not.toContain(replacement.row.label);
    expect(html).toContain('Session info unavailable');
  });

  it('resolves a restored same-session generation only after its new authorized physical SHOWN', () => {
    const f = fixture(); const target = infoTarget('codex');
    f.projection().onScope(target.scope); f.commit(); infoPage(f, [target.source], [target.row], 'restore-next');
    f.projection().onAction({ type: 'open', selected: target.selected }); f.commit();
    const open = f.sent.filter(message => message.payload.type === 'open').at(-1)!;
    const old = attachInfoTarget(f, target); old.show();
    f.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
    expect(visibleSessionInfo(f)).toContain(target.row.label);
    f.projection().onNext(); f.commit(); const restored = infoTarget('codex', 'codex', 'catalog-2');
    restored.row = { ...restored.row, label: 'Synthetic restored generation' };
    infoPage(f, [restored.source], [restored.row]); old.show();
    const waiting = visibleSessionInfo(f);
    expect(waiting).not.toContain(target.row.label); expect(waiting).not.toContain(restored.row.label);
    expect(waiting).toContain('Session info unavailable');
    attachInfoTarget(f, restored, 2).show();
    const html = visibleSessionInfo(f);
    expect(html).toContain(restored.row.label); expect(html).toContain('<dd>codex</dd>'); expect(html).not.toContain(target.row.label);
  });

  it.each(['newer explicit open', 'authority invalidation'] as const)('does not carry an old confirmed owner into a restored generation after %s', replacement => {
    const f = fixture(); const target = infoTarget('codex');
    f.projection().onScope(target.scope); f.commit(); infoPage(f, [target.source], [target.row], 'restore-counter-next');
    f.projection().onAction({ type: 'open', selected: target.selected }); f.commit();
    const open = f.sent.filter(message => message.payload.type === 'open').at(-1)!;
    const old = attachInfoTarget(f, target); old.show();
    f.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'shown' });
    f.projection().onNext(); f.commit(); const restored = infoTarget('codex', 'codex', 'catalog-2');
    restored.row = { ...restored.row, label: 'Synthetic restored old owner' };
    const next = { ...restored.row, nativeId: 'synthetic-newer-b', label: 'Synthetic newer generation B' };
    infoPage(f, [restored.source], [restored.row, next]);
    expect(visibleSessionInfo(f)).toContain('Session info unavailable');
    if (replacement === 'newer explicit open') { f.projection().onAction({ type: 'open', selected: next }); f.commit(); }
    else { f.changed(generation, 'authority'); f.commit(); infoPage(f, [restored.source], [restored.row, next]); }
    const requests = f.sent.length; old.show(); attachInfoTarget(f, restored, 2).show();
    const html = visibleSessionInfo(f);
    expect(html).not.toContain(target.row.label); expect(html).not.toContain(restored.row.label);
    if (replacement === 'newer explicit open') expect(html).toContain(next.label);
    else expect(html).not.toContain(next.label);
    expect(f.sent).toHaveLength(requests);
  });

  it('does not restore revoked fields from late page or physical SHOWN messages', () => {
    const f = fixture(); const target = infoTarget('codex');
    f.projection().onScope(target.scope); f.commit(); infoPage(f, [target.source], [target.row], 'revoked-next');
    f.projection().onAction({ type: 'open', selected: target.selected }); f.commit();
    const attached = attachInfoTarget(f, target); attached.show(); expect(visibleSessionInfo(f)).toContain(target.row.label);
    f.projection().onNext(); f.commit(); const late = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
    f.changed(generation, 'authority'); f.commit();
    f.reply(late, { version: 1, revision: late.payload.revision, type: 'page', enabled: true, sources: [target.source], rows: [target.row] });
    attached.show(); const html = visibleSessionInfo(f);
    expect(html).not.toContain(target.row.label); expect(html).not.toContain(target.source.label);
    expect(f.projection().currentSession).toBeUndefined();
  });

  it('preserves a newer explicit Studio open intent against an older current-reader SHOWN', () => {
    const f = fixture(); const target = infoTarget('codex');
    const next = { ...target.row, nativeId: 'synthetic-next', label: 'Synthetic newer explicit selection' };
    f.projection().onScope(target.scope); f.commit(); infoPage(f, [target.source], [target.row, next]);
    const old = attachInfoTarget(f, target); old.show();
    f.projection().onAction({ type: 'open', selected: next }); f.commit(); old.show();
    const html = visibleSessionInfo(f);
    expect(html).toContain(next.label); expect(html).not.toContain(target.row.label);
    expect(f.projection().currentSession).toEqual(target.selected);
  });

  it('preserves local B started after external A presentation but before A attaches', () => {
    const f = fixture(); const target = infoTarget('kimi');
    const next = { ...target.row, nativeId: 'synthetic-local-b', label: 'Synthetic local B after presentation' };
    externalInfoTarget(f, target); infoPage(f, [target.source], [target.row, next]);
    f.projection().onAction({ type: 'open', selected: next }); f.commit();
    attachInfoTarget(f, target).show();
    const html = visibleSessionInfo(f);
    expect(html).toContain(next.label); expect(html).not.toContain(target.row.label);
    expect(f.projection().currentSession).toEqual(target.selected);
  });

  it('retains the newer explicit owner after B settles before late external A attaches', () => {
    const f = fixture(); const target = infoTarget('kimi');
    const next = { ...target.row, nativeId: 'synthetic-settled-b', label: 'Synthetic settled explicit B' };
    externalInfoTarget(f, target); infoPage(f, [target.source], [target.row, next]);
    f.projection().onAction({ type: 'open', selected: next }); f.commit();
    const open = f.sent.filter(message => message.payload.type === 'open').at(-1)!;
    f.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'accepted' });
    infoPage(f, [target.source], [target.row, next]);
    attachInfoTarget(f, target).show();
    const html = visibleSessionInfo(f);
    expect(html).toContain(next.label); expect(html).not.toContain(target.row.label);
    expect(f.projection().currentSession).toEqual(target.selected);
  });

  it('does not bind late SHOWN from the pre-handoff attachment to a newer external target', () => {
    const f = fixture(); const target = infoTarget('kimi');
    const older = { ...target, row: { ...target.row, nativeId: 'synthetic-older-a', label: 'Synthetic older reader A' },
      selected: { ...target.selected, nativeId: 'synthetic-older-a' } };
    const old = attachInfoTarget(f, older); // Physically attached, but its reveal has not completed.
    externalInfoTarget(f, target); infoPage(f, [target.source], [older.row, target.row]);
    old.show();
    expect(visibleSessionInfo(f)).not.toContain(older.row.label);
    expect(f.projection().currentSession).toEqual(older.selected); // Physical-current semantics stay independent.
    attachInfoTarget(f, target, 2).show();
    const html = visibleSessionInfo(f);
    expect(html).toContain(target.row.label); expect(html).not.toContain(older.row.label);
  });
});

describe('standalone Sessions typed invalidation', () => {
  it('C37 retains the physical reader and selected root while browsing a second same-label Pi source', () => {
    const f = fixture(); const pi = infoTarget('pi', 'pi-a'); const a = { ...pi.source, label: 'pi: agent' };
    const b = { ...a, sourceId: 'synthetic-pi-b', reference: { providerId: 'pi' as const, sourceId: 'synthetic-pi-b', nativeId: '@source', referenceKind: 'source' as const } };
    const row = pi.row;
    f.projection().onScope({ provider: 'all', sourceId: a.sourceId, sort: 'activity' }); f.commit();
    const root = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
    const page: StudioSessionsReply = { version: 1, revision: root.payload.revision, type: 'page', enabled: true, sources: [a, b], rows: [row] };
    expect(isStudioSessionsReply(page)).toBe(true); f.reply(root, page);
    expect(f.projection().sources).toEqual([a, b]); expect(f.projection().rows).toEqual([row]); expect(f.projection().busy).toBe(false);
    const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
    const attached = attachInfoTarget(f, { ...pi, selected }); attached.show();
    const target = sessionTreeSourceTarget(b, 'activity'); const before = f.sent.length;
    f.projection().onBranch!(target); f.commit();
    const requests = f.sent.slice(before); expect(requests).toHaveLength(1); const branch = requests[0]!;
    expect(branch.requestId).not.toBe(root.requestId);
    expect(branch.payload).toMatchObject({ type: 'list', scope: { sourceId: b.sourceId } });
    f.reply(branch, { version: 1, revision: branch.payload.revision, type: 'page', enabled: true, sources: [a, b], rows: [{ ...row, sourceId: b.sourceId }] });
    expect(f.projection().scope.sourceId).toBe(a.sourceId); expect(f.projection().rows).toEqual([row]);
    expect(f.projection().branchPages![sessionTreePageKey(target)]?.rows[0]?.sourceId).toBe(b.sourceId);
    expect(f.projection().currentSession).toEqual(selected); expect(f.layout().hasReader).toBe(true);
    expect(f.sent.slice(before).every(request => request.payload.type === 'list')).toBe(true);
    f.changed(undefined, 'catalog-refresh'); f.commit();
    const refresh = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
    const next = { ...a, generation: 'catalog-2' };
    f.reply(refresh, { version: 1, revision: refresh.payload.revision, type: 'page', enabled: true, sources: [next, b], rows: [] });
    expect(f.layout().hasReader).toBe(true); expect(f.projection().currentSession).toEqual(selected);
  });

  it.each(['accepted', 'shown', 'failed', 'stale', 'cancelled', 'unavailable'] as const)(
    'retains the continuation cohort and coalesces catalog-page with %s completion', outcome => {
      const f = fixture(388);
      const source = { sourceId: 'page-source', provider: 'claude' as const, label: 'Synthetic continuation source', generation: 'page-g1',
        count: 4, status: 'cached' as const, hasMore: true,
        reference: { providerId: 'claude' as const, sourceId: 'page-source', nativeId: '@source', referenceKind: 'source' as const } };
      const scope = { provider: 'claude' as const, sourceId: source.sourceId, sort: 'activity' as const };
      const row = { sourceId: source.sourceId, providerId: source.provider, generation: source.generation,
        nativeId: 'parent-a', label: 'Synthetic A', kind: 'session', hasChildren: true };
      const lastList = () => f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
      const replyPage = (wire: SessionsWorkbenchRequestMessage) => f.reply(wire, { version: 1, revision: wire.payload.revision,
        type: 'page', enabled: true, sources: [source], rows: [row], nextCursor: 'old-root-cursor' });
      f.projection().onScope(scope); f.commit(); replyPage(lastList());
      f.projection().onNext(); f.commit(); replyPage(lastList());
      const selected = { sourceId: source.sourceId, generation: source.generation, nativeId: row.nativeId };
      const address = { generation, attachmentId: '11111111-1111-4111-8111-111111111111', navigationRevision: 1, protocolVersion: 1 };
      const physical = { uri: 'file:///synthetic-page-a.jsonl', documentId: 'page-doc-a', generation: 'physical-page-a', pageSize: 100 };
      f.dispatch({ ...address, type: 'STUDIO_READER_ATTACHED', source: physical }); f.commit();
      f.dispatch({ ...address, type: 'STUDIO_READER_SHOWN', selected,
        source: { documentId: physical.documentId, generation: physical.generation } }); f.commit();
      const before = f.projection(); const attached = (f.layout().center as ReactElement<{ attached?: unknown }>).props.attached;
      f.projection().onAction({ type: 'load-more', selected: { sourceId: source.sourceId, generation: source.generation } }); f.commit();
      const action = f.sent.at(-1)!; const start = f.sent.length;
      f.changed(undefined, 'catalog-page'); f.commit(); f.changed(undefined, 'catalog-page'); f.commit();
      expect(f.projection().rows).toBe(before.rows); expect(f.projection().sources).toMatchObject(before.sources.map(({ status: _status, ...source }) => source));
      expect(f.projection()).toMatchObject({ scope, currentSession: selected });
      expect(f.projection().navigationRevision).toBe(before.navigationRevision);
      expect(f.layout()).toMatchObject({ initialLeftPaneWidth: 388, leftOpen: true });
      expect((f.layout().center as ReactElement<{ attached?: unknown }>).props.attached).toBe(attached);
      expect(f.sent).toHaveLength(start);
      f.reply(action, { version: 1, revision: action.payload.revision, type: 'done', outcome });
      const queries = f.sent.slice(start).filter(wire => wire.payload.type === 'list');
      expect(queries).toHaveLength(1);
      expect(queries[0]!.payload).toMatchObject({ type: 'list', scope, revision: action.payload.revision });
      expect(queries[0]!.payload).not.toHaveProperty('cursor'); expect(queries[0]!.payload).not.toHaveProperty('parent');
      expect(f.sent.slice(start).some(wire => wire.payload.type === 'attention' || wire.payload.type === 'open')).toBe(false);
      const currentSource = { ...source, generation: 'page-g2', count: 6, hasMore: false };
      f.reply(queries[0]!, { version: 1, revision: action.payload.revision, type: 'page', enabled: true,
        sources: [currentSource], rows: [{ ...row, generation: currentSource.generation }] });
      expect(f.projection()).toMatchObject({ busy: false, hasPrevious: false, currentSession: selected });
      expect(f.projection().rows[0]!.generation).toBe(currentSource.generation);
      expect(f.layout().status).toBe(outcome === 'accepted' || outcome === 'shown' ? undefined : `Session action: ${outcome}.`);
      expect(f.sent.slice(start).filter(wire => wire.payload.type === 'list')).toHaveLength(1);
    });

  it.each(['failed', 'stale', 'cancelled', 'unavailable'] as const)('finishes non-committed %s without a directory read or automatic open', outcome => {
    const f = fixture(); const before = f.projection();
    f.projection().onAction({ type: 'load-more', selected: { sourceId: 'synthetic-source', generation: 'catalog-1' } }); f.commit();
    const action = f.sent.at(-1)!; const start = f.sent.length;
    f.reply(action, { version: 1, revision: action.payload.revision, type: 'done', outcome });
    expect(f.sent.slice(start)).toEqual([]); expect(f.projection().rows).toBe(before.rows);
    expect(f.projection().busy).toBe(false); expect(f.layout().status).toBe(`Session action: ${outcome}.`);
  });

  it('coalesces page and hint notifications into the owned fresh root read, while authority still wins', () => {
    const f = fixture();
    f.changed(undefined, 'catalog-page'); f.commit();
    const read = f.sent.at(-1)!; const start = f.sent.length;
    expect(read.payload).toMatchObject({ type: 'list' });
    f.changed(undefined, 'catalog-hint'); f.commit(); f.changed(undefined, 'catalog-page'); f.commit();
    expect(f.sent).toHaveLength(start);
    f.changed(undefined, 'future-unknown'); f.commit();
    expect(f.sent.length).toBeGreaterThan(start); expect(f.projection().rows).toEqual([]);
    const fresh = f.sent.at(-1)!;
    f.reply(read, { version: 1, revision: read.payload.revision, type: 'page', enabled: true, sources: [], rows: [] });
    expect(f.sent.at(-1)).toBe(fresh);
  });

  it('retries one fresh root after another page commits while its older root settles stale', () => {
    const f = fixture(); f.changed(undefined, 'catalog-page'); f.commit(); const old = f.sent.at(-1)!;
    const start = f.sent.length; f.changed(undefined, 'catalog-page'); f.commit();
    expect(f.sent).toHaveLength(start);
    f.reply(old, { version: 1, revision: old.payload.revision, type: 'done', outcome: 'stale' });
    const fresh = f.sent.at(-1)!;
    expect(fresh).not.toBe(old); expect(fresh.payload).toMatchObject({ type: 'list', revision: old.payload.revision });
    expect(fresh.payload).not.toHaveProperty('cursor'); expect(fresh.payload).not.toHaveProperty('parent');
    expect(f.sent.slice(start)).toHaveLength(1);
    f.reply(fresh, { version: 1, revision: fresh.payload.revision, type: 'done', outcome: 'failed' });
    expect(f.sent.slice(start)).toHaveLength(1); expect(f.projection().busy).toBe(false);
  });

  it('advances the Host attention fence on a user route change during continuation without resetting the tree', () => {
    const f = fixture(388); const before = f.projection();
    f.projection().onAction({ type: 'load-more', selected: { sourceId: 'synthetic-source', generation: 'catalog-1' } }); f.commit();
    const action = f.sent.at(-1)!; const start = f.sent.length;
    f.visit('collections');
    const attention = f.sent.slice(start).find(wire => wire.payload.type === 'attention');
    expect(attention?.payload).toMatchObject({ type: 'attention', active: true, scope: before.scope, revision: action.payload.revision + 1 });
    expect(f.projection().rows).toBe(before.rows); expect(f.projection().sources).toBe(before.sources);
    expect(f.layout()).toMatchObject({ initialLeftPaneWidth: 388, leftOpen: true, workspaceRoute: 'collections' });
    f.reply(action, { version: 1, revision: action.payload.revision, type: 'done', outcome: 'shown' });
    expect(f.sent.slice(start).some(wire => wire.payload.type === 'open')).toBe(false);
    expect(f.projection().busy).toBe(false);
  });

  it('admits a newer unchanged-source B open while A continuation is pending and ignores the older completion', () => {
    const f = fixture();
    const sources = ['a', 'b'].map(sourceId => ({ sourceId, provider: 'claude' as const, label: sourceId, generation: 'catalog-1', count: 2,
      status: 'cached' as const, hasMore: true, reference: { providerId: 'claude' as const, sourceId, nativeId: '@source', referenceKind: 'source' as const } }));
    const roots = sources.map(source => ({ sourceId: source.sourceId, providerId: source.provider, generation: source.generation,
      nativeId: `session-${source.sourceId}`, label: source.label, kind: 'session', hasChildren: false }));
    f.projection().onRoot(); f.commit(); const root = f.sent.at(-1)!;
    f.reply(root, { version: 1, revision: root.payload.revision, type: 'page', enabled: true, sources, rows: roots });
    f.projection().onAction({ type: 'load-more', selected: { sourceId: 'a', generation: 'catalog-1' } }); f.commit(); const a = f.sent.at(-1)!;
    f.changed(undefined, 'catalog-page'); f.commit();
    f.projection().onAction({ type: 'open', selected: { sourceId: 'b', generation: 'catalog-1', nativeId: 'session-b' } }); f.commit();
    const b = f.sent.at(-1)!;
    expect(b.payload).toMatchObject({ type: 'open', selected: { sourceId: 'b', generation: 'catalog-1', nativeId: 'session-b' } });
    const count = f.sent.length;
    f.reply(a, { version: 1, revision: a.payload.revision, type: 'done', outcome: 'shown' });
    expect(f.sent).toHaveLength(count); expect(f.projection().busy).toBe(true); expect(f.projection().currentSession).toBeUndefined();
  });

  it('retains a hidden page notification until the tree can issue its fresh root read', () => {
    const f = fixture();
    const source = { sourceId: 'hidden-a', provider: 'claude' as const, label: 'Hidden source', generation: 'catalog-1', count: 3,
      status: 'cached' as const, hasMore: true, reference: { providerId: 'claude' as const, sourceId: 'hidden-a', nativeId: '@source', referenceKind: 'source' as const } };
    f.projection().onScope({ provider: 'all', sourceId: source.sourceId, sort: 'activity' }); f.commit();
    const reply = () => { const wire = f.sent.at(-1)!; f.reply(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true,
      sources: [source], rows: [], nextCursor: 'obsolete-root-cursor' }); };
    reply(); f.projection().onNext(); f.commit(); reply();
    const resources = f.sent.length; f.visit('collections'); f.settle(resources);
    f.layout().onToggleLeft(); f.commit(); const start = f.sent.length;
    f.changed(undefined, 'catalog-page'); f.commit();
    expect(f.sent).toHaveLength(start);
    f.visit('sessions'); const fresh = f.sent.at(-1)!;
    expect(fresh.payload).toMatchObject({ type: 'list' });
    expect(fresh.payload).not.toHaveProperty('cursor'); expect(fresh.payload).not.toHaveProperty('parent');
  });

  it('retains an off-page expanded locator with an explicit retry and only restores it after a current root reaches it', () => {
    const f = fixture();
    const source = { sourceId: 'off-page', provider: 'claude' as const, label: 'Off-page source', generation: 'old-g', count: 8,
      status: 'cached' as const, hasMore: true, reference: { providerId: 'claude' as const, sourceId: 'off-page', nativeId: '@source', referenceKind: 'source' as const } };
    const row = { sourceId: source.sourceId, providerId: source.provider, generation: source.generation,
      nativeId: 'off-page-parent', label: 'Parent', kind: 'session', hasChildren: true };
    const list = () => f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
    const page = (sources: typeof source[], rows: typeof row[], nextCursor?: string) => { const wire = list(); f.reply(wire, {
      version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources, rows, ...(nextCursor ? { nextCursor } : {}) }); };
    f.projection().onScope({ provider: 'all', sourceId: source.sourceId, sort: 'activity' }); f.commit(); page([source], [row]);
    f.projection().onChildren(row); f.commit(); page([source], [{ ...row, nativeId: 'child' }]);
    f.changed(undefined, 'catalog-page'); f.commit();
    const current = { ...source, generation: 'new-g' }; const root = list(); page([current], [], 'fresh-next');
    expect(list()).toBe(root); expect(f.projection().busy).toBe(false);
    expect(f.layout().status).toMatch(/outside this page.*retry/);
    f.projection().onNext(); f.commit(); page([current], [{ ...row, generation: current.generation }]);
    expect(list().payload).toMatchObject({ parent: { sourceId: source.sourceId, generation: current.generation, nativeId: row.nativeId } });
    expect(list().payload).not.toHaveProperty('cursor');
  });

  it.each([false, true])('rebuilds only reachable affected expanded branches, including suspended page reads: %s', suspended => {
    const f = fixture();
    const makeSource = (sourceId: string) => ({ sourceId, provider: 'claude' as const, label: sourceId, generation: `${sourceId}-g1`,
      count: 8, status: 'cached' as const, hasMore: true,
      reference: { providerId: 'claude' as const, sourceId, nativeId: '@source', referenceKind: 'source' as const } });
    const a = makeSource('a'); const b = makeSource('b');
    const makeRow = (source: typeof a, nativeId: string) => ({ sourceId: source.sourceId, providerId: source.provider,
      generation: source.generation, nativeId, label: nativeId, kind: 'session', hasChildren: true });
    const roots = [makeRow(a, 'parent-a'), makeRow(b, 'parent-b')]; const child = makeRow(a, 'child-a');
    const lastList = () => f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
    const page = (wire: SessionsWorkbenchRequestMessage, rows: typeof roots, sources = [a, b], nextCursor?: string) => f.reply(wire, {
      version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources, rows, ...(nextCursor ? { nextCursor } : {}) });
    f.projection().onRoot(); f.commit(); page(lastList(), roots);
    const targetA = { ...roots[0]!, sort: 'activity' as const }; const targetB = { ...roots[1]!, sort: 'activity' as const };
    f.projection().onBranch!(targetA); f.commit(); page(lastList(), [child], [a, b], 'old-a-cursor');
    f.projection().onBranch!({ ...child, sort: 'activity' }); f.commit(); page(lastList(), [makeRow(a, 'grandchild-a')]);
    f.projection().onBranch!(targetB); f.commit(); page(lastList(), [makeRow(b, 'child-b')]);
    const unaffected = f.projection().branchPages![sessionTreePageKey(targetB)];
    f.projection().onBranch!(targetA, [undefined, 'old-a-cursor']); f.commit(); const old = lastList();
    f.changed(undefined, 'catalog-page'); f.commit(); let fresh = lastList();
    if (suspended) { f.state(false); f.commit(); f.state(true); f.commit(); fresh = lastList(); }
    expect(fresh).not.toBe(old); expect(fresh.payload).not.toHaveProperty('cursor'); expect(fresh.payload).not.toHaveProperty('parent');
    const nextA = { ...a, generation: 'a-g2' }; const nextRoots = [{ ...roots[0]!, generation: nextA.generation }, roots[1]!];
    page(fresh, nextRoots, [nextA, b]);
    const rebuild = lastList();
    expect(rebuild.payload).toMatchObject({ type: 'list', parent: { sourceId: a.sourceId, generation: nextA.generation, nativeId: 'parent-a' } });
    expect(rebuild.payload).not.toHaveProperty('cursor');
    expect(f.projection().branchPages![sessionTreePageKey(targetB)]).toMatchObject({ rows: unaffected!.rows, cursors: unaffected!.cursors, open: true, busy: false });
    page(old, [makeRow(a, 'late-old-a')]);
    expect(lastList()).toBe(rebuild);
    page(rebuild, [{ ...child, generation: nextA.generation }], [nextA, b]);
    const nested = lastList();
    expect(nested.payload).toMatchObject({ parent: { sourceId: a.sourceId, generation: nextA.generation, nativeId: child.nativeId } });
    expect(nested.payload).not.toHaveProperty('cursor');
    page(nested, [{ ...makeRow(a, 'grandchild-a'), generation: nextA.generation }], [nextA, b]);
    expect(f.projection().branchPages![sessionTreePageKey(targetB)]).toMatchObject({ rows: unaffected!.rows, cursors: unaffected!.cursors, open: true, busy: false });
    expect(Object.values(f.projection().branchPages!).some(branch => branch.target.sourceId === a.sourceId && branch.target.generation === a.generation)).toBe(false);
  });

  it.each(STUDIO_SESSION_PROVIDERS)('browses the cached %s page before opening its exact authorized selection', provider => {
    const f = fixture();
    const source = { provider, sourceId: `${provider}-normal`, label: 'Synthetic registered source', generation: 'catalog-current', status: 'cached' as const, count: 1, hasMore: false,
      reference: { providerId: provider, sourceId: `${provider}-normal`, nativeId: '@source', referenceKind: 'source' as const } };
    const row = { providerId: provider, sourceId: source.sourceId, generation: source.generation, nativeId: 'exact-session', label: 'Synthetic selected session', kind: 'session' as const, hasChildren: false };
    f.projection().onScope({ provider, sort: 'activity' }); f.commit();
    const root = f.sent.at(-1)!;
    expect(root.payload.type).toBe('list');
    f.reply(root, { version: 1, revision: root.payload.revision, type: 'page', enabled: true, sources: [source], rows: [] });
    expect(f.projection().sources[0]!.count).toBe(1); expect(f.projection().rows).toEqual([]);
    expect(f.sent.some(request => request.payload.type === 'open')).toBe(false);
    f.projection().onScope({ provider: 'all', sourceId: source.sourceId, sort: 'activity' }); f.commit();
    const browse = f.sent.at(-1)!;
    expect(browse.payload.type).toBe('list');
    f.reply(browse, { version: 1, revision: browse.payload.revision, type: 'page', enabled: true, sources: [source], rows: [row] });
    f.projection().onAction({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } }); f.commit();
    const opened = f.sent.filter(request => request.payload.type === 'open').at(-1)!;
    expect(opened.payload).toMatchObject({ selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId }, scope: { sourceId: source.sourceId } });
    expect(f.sent.some(request => request.payload.type === 'connect' || request.payload.type === 'refresh')).toBe(false);
  });

  it.each(STUDIO_SESSION_PROVIDERS.filter(provider => provider !== 'generic'))('explains unavailable %s discovery without directing users to settings', providerId => {
    const f = fixture();
    const start = f.sent.length;
    f.projection().onAction({ type: 'connect', providerId, operationId: '11111111-1111-4111-8111-111111111111' }); f.commit();
    const attention = f.sent.at(-1)!;
    f.reply(attention, { version: 1, revision: attention.payload.revision, type: 'done', outcome: 'accepted' });
    const connect = f.sent.at(-1)!;
    expect(connect.payload.type).toBe('connect');
    f.reply(connect, { version: 1, revision: connect.payload.revision, type: 'done', outcome: 'unavailable', reason: 'source-unavailable' });
    expect(f.projection().busy).toBe(false);
    expect(f.projection().sourceGrant).toBeUndefined();
    expect(f.layout().status).toMatch(/source|provider/iu);
    expect(f.layout().status).not.toMatch(/settings/iu);
    expect(f.sent.slice(start).some(request => request.payload.type === 'refresh' || request.payload.type === 'open')).toBe(false);
  });

  it.each([undefined, 'grant-invalid', 'grant-expired'] as const)('distinguishes refused source confirmation (%s) from unavailable discovery', reason => {
    const f = fixture();
    const operationId = '11111111-1111-4111-8111-111111111111';
    const grantId = '22222222-2222-4222-8222-222222222222';
    const start = f.sent.length;
    f.projection().onAction({ type: 'connect', providerId: 'pi', operationId }); f.commit();
    const attention = f.sent.at(-1)!;
    f.reply(attention, { version: 1, revision: attention.payload.revision, type: 'done', outcome: 'accepted' });
    const connect = f.sent.at(-1)!;
    f.reply(connect, { version: 1, revision: connect.payload.revision, type: 'source-grant', grant: { grantId, displayName: 'Synthetic Pi', sourceKind: 'agent', providerId: 'pi' } });
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'pi', operationId }); f.commit();
    const confirm = f.sent.at(-1)!;
    f.reply(confirm, { version: 1, revision: confirm.payload.revision, type: 'done', outcome: 'unavailable', ...(reason === undefined ? {} : { reason }) });
    expect(f.projection().busy).toBe(false);
    expect(f.layout().status).toMatch(/authoriz|confirm/iu);
    if (reason === 'grant-expired') expect(f.layout().status).toContain('expired');
    expect(f.layout().status).not.toMatch(/settings/iu);
    expect(f.sent.slice(start).some(request => request.payload.type === 'refresh' || request.payload.type === 'open')).toBe(false);
  });

  it.each(['attention', 'enable', 'refresh'] as const)('reports the actual %s failure after source confirmation', phase => {
    const f = fixture();
    f.projection().onScope({ provider: 'pi', sort: 'activity' }); f.commit();
    const initial = f.sent.at(-1)!;
    f.reply(initial, { version: 1, revision: initial.payload.revision, type: 'page', enabled: phase !== 'enable', sources: [], rows: [] });
    const operationId = '11111111-1111-4111-8111-111111111111';
    const grantId = '22222222-2222-4222-8222-222222222222';
    f.projection().onAction({ type: 'connect', providerId: 'pi', operationId }); f.commit();
    const attention = f.sent.at(-1)!;
    f.reply(attention, { version: 1, revision: attention.payload.revision, type: 'done', outcome: 'accepted' });
    const connect = f.sent.at(-1)!;
    f.reply(connect, { version: 1, revision: connect.payload.revision, type: 'source-grant', grant: { grantId, displayName: 'Synthetic Pi', sourceKind: 'agent', providerId: 'pi' } });
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'pi', operationId }); f.commit();
    const confirm = f.sent.at(-1)!;
    f.reply(confirm, { version: 1, revision: confirm.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'confirmed-pi-source' });
    let failed = f.sent.at(-1)!;
    expect(failed.payload.type).toBe('attention');
    if (phase !== 'attention') {
      f.reply(failed, { version: 1, revision: failed.payload.revision, type: 'done', outcome: 'accepted' });
      failed = f.sent.at(-1)!;
    }
    expect(failed.payload.type).toBe(phase);
    const beforeFailure = f.sent.length;
    f.reply(failed, { version: 1, revision: failed.payload.revision, type: 'done', outcome: 'failed' });
    expect(f.sent).toHaveLength(beforeFailure); expect(f.projection().busy).toBe(false);
    expect(f.layout().status).toMatch(phase === 'attention' ? /granted.*activat/iu : phase === 'enable' ? /remain disabled/iu : /refresh failed/iu);
    expect(f.layout().status).not.toMatch(/settings|discover|confirm source authorization/iu);
  });

  it('keeps a valid empty cached history separate from discovery and refresh failures', () => {
    const f = fixture();
    const source = { sourceId: 'empty-pi-source', provider: 'pi' as const, label: 'Synthetic empty history', generation: 'empty-current', count: 0, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'pi' as const, sourceId: 'empty-pi-source', nativeId: '@source', referenceKind: 'source' as const } };
    f.projection().onScope({ provider: 'all', sourceId: source.sourceId, sort: 'activity' }); f.commit();
    const request = f.sent.at(-1)!;
    f.reply(request, { version: 1, revision: request.payload.revision, type: 'page', enabled: true, sources: [source], rows: [] });
    expect(f.projection().rows).toEqual([]); expect(f.layout().status).toBeUndefined();
    expect(renderToStaticMarkup(<StudioSessionsDrawer {...f.projection()} />)).toContain('No sessions in this page.');
  });

  it.each([
    { entry: 'connect', enabled: true, invalidation: 'before' }, { entry: 'connect', enabled: false, invalidation: 'before' },
    { entry: 'agent-add', enabled: true, invalidation: 'before' }, { entry: 'agent-add', enabled: false, invalidation: 'before' },
    { entry: 'connect', enabled: true, invalidation: 'pending' }, { entry: 'connect', enabled: false, invalidation: 'pending' },
  ] as const)('browses the confirmed Claude source after $entry with enabled=$enabled and change=$invalidation', ({ entry, enabled, invalidation }) => {
    const f = fixture();
    const old = { sourceId: 'claude-old', provider: 'claude' as const, label: 'Unavailable synthetic Claude A', generation: 'unscanned',
      count: 0, status: 'unscanned' as const, hasMore: false,
      reference: { providerId: 'claude' as const, sourceId: 'claude-old', nativeId: '@source', referenceKind: 'source' as const } };
    const source = { ...old, sourceId: 'claude-current', label: 'Synthetic Claude B', generation: 'catalog-b', status: 'cached' as const, count: 1,
      reference: { ...old.reference, sourceId: 'claude-current' } };
    const row = { sourceId: source.sourceId, providerId: 'claude' as const, generation: source.generation,
      nativeId: 'claude-session-b', label: 'Synthetic local session', kind: 'session' as const, hasChildren: false };
    f.projection().onScope({ provider: 'all', sourceId: old.sourceId, sort: 'activity' }); f.commit();
    const initial = f.sent.at(-1)!;
    f.reply(initial, { version: 1, revision: initial.payload.revision, type: 'page', enabled, sources: [old], rows: [] });
    const operationId = '11111111-1111-4111-8111-111111111111';
    const grantId = '22222222-2222-4222-8222-222222222222';
    let index = f.sent.length;
    f.projection().onAction(entry === 'connect' ? { type: 'connect', providerId: 'claude', operationId }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId }); f.commit();
    while (index < f.sent.length) {
      const request = f.sent[index++]!;
      if (request.payload.type === 'attention') f.reply(request, { version: 1, revision: request.payload.revision, type: 'done', outcome: 'accepted' });
      else {
        expect(request.payload).toMatchObject({ providerId: 'claude', operationId });
        f.reply(request, { version: 1, revision: request.payload.revision, type: 'source-grant', grant: { grantId, displayName: 'Synthetic Claude B', sourceKind: 'agent', providerId: 'claude' } });
      }
    }
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    if (invalidation === 'before') { f.changed(); f.commit(); }
    expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'claude', operationId }); f.commit();
    const confirmation = f.sent[index++]!;
    if (invalidation === 'pending') {
      f.changed(); f.commit();
      expect(f.projection().sourceGrant?.grantId).toBe(grantId);
    }
    f.reply(confirmation, { version: 1, revision: confirmation.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: source.sourceId });
    let refreshed = false; let enableCount = 0;
    while (index < f.sent.length) {
      if (index > 40) throw new Error('Claude connection did not settle');
      const request = f.sent[index++]!; const type = request.payload.type;
      if (type === 'refresh') { expect(request.payload.scope.sourceId).toBe(source.sourceId); refreshed = true; }
      if (type === 'enable') enableCount++;
      f.reply(request, type === 'list' ? { version: 1, revision: request.payload.revision, type: 'page', enabled: enabled || enableCount > 0,
        sources: [old, source], rows: refreshed && request.payload.scope.sourceId === source.sourceId ? [row] : [] }
        : { version: 1, revision: request.payload.revision, type: 'done', outcome: 'accepted' });
    }
    expect(refreshed).toBe(true);
    expect(enableCount).toBe(enabled ? 0 : 1);
    expect(f.projection().scope.sourceId).toBe(source.sourceId);
    expect(f.projection().rows).toEqual([row]);
    expect(f.projection().sourceGrant).toBeUndefined();
  });

  it.each([
    { entry: 'connect', settlement: 'cancelled' }, { entry: 'agent-add', settlement: 'cancelled' },
    { entry: 'connect', settlement: 'unavailable' }, { entry: 'agent-add', settlement: 'unavailable' },
    { entry: 'connect', settlement: 'stale' }, { entry: 'agent-add', settlement: 'stale' },
  ] as const)('stops Claude $entry after $settlement consent', ({ entry, settlement }) => {
    const f = fixture(); const scope = f.projection().scope;
    const operationId = '11111111-1111-4111-8111-111111111111';
    const grantId = '22222222-2222-4222-8222-222222222222';
    const start = f.sent.length;
    f.projection().onAction(entry === 'connect' ? { type: 'connect', providerId: 'claude', operationId }
      : { type: 'add-source', action: 'agent', providerId: 'claude', operationId }); f.commit();
    const attention = f.sent.at(-1)!;
    f.reply(attention, { version: 1, revision: attention.payload.revision, type: 'done', outcome: 'accepted' });
    const connection = f.sent.at(-1)!;
    expect(connection.payload).toMatchObject({ type: 'connect', operationId, providerId: 'claude' });
    f.reply(connection, { version: 1, revision: connection.payload.revision, type: 'source-grant',
      grant: { grantId, displayName: 'Synthetic Claude', sourceKind: 'agent', providerId: 'claude' } });
    f.projection().onAction(settlement === 'cancelled' ? { type: 'source-grant-cancel', grantId, operationId }
      : { type: 'source-grant-confirm', grantId, providerId: 'claude', operationId }); f.commit();
    const confirmation = f.sent.at(-1)!;
    if (settlement === 'stale') { f.state(false); f.commit(); }
    f.reply(confirmation, { version: 1, revision: confirmation.payload.revision, type: 'done',
      outcome: settlement === 'stale' ? 'accepted' : settlement,
      ...(settlement === 'stale' ? { selectedSourceId: 'claude-confirmed' } : {}) });
    expect(f.sent.slice(start).filter(request => request.payload.type === 'enable' || request.payload.type === 'refresh')).toEqual([]);
    expect(f.projection().scope).toEqual(scope);
    if (settlement !== 'stale') {
      expect(f.projection().sourceGrant).toBeUndefined();
      expect(f.projection().busy).toBe(false);
    }
  });

  it.each(['file', 'folder', 'preview'] as const)('keeps %s authorization separate from provider browsing', entry => {
    const f = fixture(); const scope = f.projection().scope; const start = f.sent.length;
    const operationId = '11111111-1111-4111-8111-111111111111';
    const grantId = '22222222-2222-4222-8222-222222222222';
    if (entry === 'preview') f.projection().onPreviewAddAsSource?.('33333333-3333-4333-8333-333333333333');
    else f.projection().onAction({ type: 'add-source', action: entry, operationId });
    f.commit();
    const registration = f.sent.at(-1)!;
    expect(registration.payload.type).toBe(entry === 'preview' ? 'preview-add-as-source' : 'add-source');
    f.reply(registration, { version: 1, revision: registration.payload.revision, type: 'source-grant',
      grant: { grantId, displayName: 'Synthetic generic source', sourceKind: entry === 'folder' ? 'folder' : 'file', providerId: 'generic' } });
    const confirmedOperation = f.projection().sourceGrantOperationId!;
    expect(confirmedOperation).toBeTruthy();
    f.projection().onAction({ type: 'source-grant-confirm', grantId, providerId: 'generic', operationId: confirmedOperation }); f.commit();
    const confirmation = f.sent.at(-1)!;
    f.reply(confirmation, { version: 1, revision: confirmation.payload.revision, type: 'done', outcome: 'accepted', selectedSourceId: 'generic-registered' });
    expect(f.projection().sourceGrant).toBeUndefined(); expect(f.projection().scope).toEqual(scope);
    expect(f.sent.slice(start).filter(request => request.payload.type === 'enable' || request.payload.type === 'refresh' || request.payload.type === 'connect')).toEqual([]);
  });

  it.each(['mcp', 'diagnostics', 'collections'] as const)('activates Sessions before opening a concrete session from %s', route => {
    const f = fixture();
    const source = { sourceId: 'source', provider: 'codex' as const, label: 'Synthetic source', generation: 'catalog-1',
      count: 1, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'codex' as const, sourceId: 'source', nativeId: '@source', referenceKind: 'source' as const } };
    const row = { sourceId: source.sourceId, providerId: 'codex' as const, generation: source.generation,
      nativeId: 'session-b', label: 'Session B', kind: 'session' as const, hasChildren: false };
    f.projection().onScope({ provider: 'codex', sourceId: source.sourceId, sort: 'activity' }); f.commit();
    const request = f.sent.filter(value => value.payload.type === 'list').at(-1)!;
    f.reply(request, { version: 1, revision: request.payload.revision, type: 'page', enabled: true, sources: [source], rows: [row] });
    f.visit(route);
    f.projection().onAction({ type: 'open', selected: { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId } });
    f.commit();
    expect(f.layout().workspaceRoute).toBe('sessions');
    expect(f.sent.at(-1)!.payload.type).toBe('open');
    f.dispatch({ type: 'STUDIO_READER_ATTACHED', protocolVersion: 1, generation,
      attachmentId: '00000000-0000-4000-8000-000000000002', navigationRevision: 2,
      source: { uri: 'file:///synthetic-b.jsonl', documentId: 'doc-b', generation: 'physical-b', epoch: 3, pageSize: 100 } }); f.commit();
    expect((f.layout().center as ReactElement<Parameters<typeof StudioReader>[0]>).props.dataActive).toBe(true);
  });

  it('enables Query for the shown reader even after the catalog clears its current row', () => {
    const f = fixture();
    const address = { generation, attachmentId: '00000000-0000-4000-8000-000000000003', navigationRevision: 3 };
    const source = { uri: 'file:///synthetic-query.jsonl', documentId: 'query-doc', generation: 'query-physical', epoch: 1, pageSize: 100 };
    f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_ATTACHED', source }); f.commit();
    expect(f.layout().onOpenQuery).toBeUndefined();

    f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_SHOWN',
      selected: { sourceId: 'source', generation: 'catalog-1', nativeId: 'session-query' },
      source: { documentId: source.documentId, generation: source.generation, epoch: source.epoch } }); f.commit();
    expect(f.layout().onOpenQuery).toBeTypeOf('function');
    expect(f.projection().currentSession?.nativeId).toBe('session-query');

    f.changed(undefined, 'catalog-refresh'); f.commit();
    const list = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
    f.reply(list, { version: 1, revision: list.payload.revision, type: 'page', enabled: false, sources: [], rows: [] });
    expect(f.projection().currentSession).toBeUndefined();
    expect(f.layout().onOpenQuery).toBeTypeOf('function');

    f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_RETIRED', reason: 'unavailable' }); f.commit();
    expect(f.layout().onOpenQuery).toBeUndefined();
  });

  it('activates Sessions for a concrete Collection reference open intent', () => {
    const f = fixture(); f.visit('collections');
    f.projection().onCollectionOpen?.({ available: true, collectionId: 'current-collection', entryId: 'entry-1', referenceKind: 'session',
      providerId: 'codex', sourceId: 'source', nativeId: 'session-b', label: 'Session B', generation: 'catalog-1' }); f.commit();
    expect(f.layout().workspaceRoute).toBe('sessions');
    expect(f.sent.at(-1)!.payload).toMatchObject({ type: 'collection-open', selected: { collectionId: 'current-collection', entryId: 'entry-1' } });
  });

  it.each(['file', 'source'] as const)('keeps the Collections route when its %s reference opens through the native owner', referenceKind => {
    const f = fixture(); f.visit('collections');
    f.projection().onCollectionOpen?.({ available: true, collectionId: 'current-collection', entryId: 'entry-1', referenceKind,
      providerId: 'generic', sourceId: 'source', nativeId: 'native-reference', label: 'Synthetic reference', generation: 'catalog-1' }); f.commit();
    expect(f.layout().workspaceRoute).toBe('collections');
    expect(f.sent.at(-1)!.payload).toMatchObject({ type: 'collection-open', selected: { collectionId: 'current-collection', entryId: 'entry-1' } });
  });

  it('keeps shell geometry across fresh attachments and rejects stale presentation writers and unregister', () => {
    const f = fixture();
    const attach = (revision: number) => {
      const address = { generation, attachmentId: '00000000-0000-4000-8000-' + String(revision).padStart(12, '0'), navigationRevision: revision };
      f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_ATTACHED',
        source: { uri: 'file:///studio-a.jsonl', documentId: 'doc-' + revision, generation: 'physical-' + revision, epoch: 3, pageSize: 100 } }); f.commit();
      const child = f.layout().center as ReactElement<Parameters<typeof StudioReader>[0]>;
      expect(child.key).toBe(address.attachmentId);
      expect(child.props.detailWidthPreference).toBeUndefined(); // Geometry has one shell writer.
      expect(child.props.studioInspector).toBe(f.layout().inspector!.presentation);
      return { address, presentation: child.props.studioInspector! };
    };
    const a = attach(1);
    const aActions = { open: vi.fn(), close: vi.fn() };
    const unregisterA = a.presentation.register(aActions);
    f.layout().inspector!.setWidth(328); f.commit();
    a.presentation.openRecord(); f.commit();
    expect(f.layout().inspector!.sessionSelected).toBe(false);
    const b = attach(2);
    expect(f.layout().inspector!.width).toBe(328);
    const bActions = { open: vi.fn(), close: vi.fn() };
    const unregisterB = b.presentation.register(bActions);
    unregisterA();
    b.presentation.close(); f.commit();
    expect(bActions.close).toHaveBeenCalledTimes(1);
    expect(aActions.close).not.toHaveBeenCalled();
    f.layout().inspector!.toggle(); f.commit();
    expect(bActions.open).toHaveBeenCalledTimes(1);
    a.presentation.close(); a.presentation.selectSession(); f.commit();
    expect(f.layout().rightOpen).toBe(true);
    expect(f.layout().inspector!.sessionSelected).toBe(false);
    f.layout().inspector!.setWidth(Number.NaN); f.commit();
    expect(f.layout().inspector!.width).toBe(328);
    f.dispatch({ ...b.address, protocolVersion: 1, type: 'STUDIO_READER_RETIRED', reason: 'superseded' }); f.commit();
    unregisterB(); b.presentation.openRecord(); f.commit();
    expect(f.layout().hasReader).toBe(false);
    const freshA = attach(3);
    expect(f.layout().inspector!.width).toBe(328);
    const child = f.layout().center as ReactElement<Parameters<typeof StudioReader>[0]>;
    const savedHooks = { cursor: hooks.cursor, dirty: hooks.dirty, slots: hooks.slots,
      layoutEffects: hooks.layoutEffects, effects: hooks.effects };
    Object.assign(hooks, { cursor: 0, dirty: false, slots: [], layoutEffects: [], effects: [] });
    try {
      const section = StudioReader(child.props) as ReactElement<{ children: unknown }>;
      const app = Children.toArray(section.props.children as ReactElement[]).find(node => isValidElement(node) && node.type === App) as ReactElement<AppProps>;
      expect(app.props.studioInspector).toBe(freshA.presentation);
      expect(app.props.readerRuntime?.api.getState()).toBeUndefined();
      expect(app.props.readerRuntime?.session.documentId).toBe('doc-3');
    } finally { Object.assign(hooks, savedHooks); }
    expect(f.persisted()).not.toHaveProperty('detailWidth');
    f.remount();
    expect(f.layout().inspector!.width).toBe(328);
  });

  it('serializes siblings, rejects a collapsed late branch and retires branch owners before root paging', () => {
    const f = fixture();
    const source = { sourceId: 'tree-source', provider: 'codex' as const, label: 'Synthetic tree source', generation: 'tree-g1',
      count: 8, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'codex' as const, sourceId: 'tree-source', nativeId: '@source', referenceKind: 'source' as const } };
    const scope = { provider: 'codex' as const, sourceId: source.sourceId, sort: 'activity' as const };
    const roots = ['parent-a', 'parent-b', 'local-aggregate'].map(nativeId => ({ sourceId: source.sourceId, providerId: source.provider,
      generation: source.generation, nativeId, label: nativeId, kind: 'session', hasChildren: true }));
    const list = () => f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
    const page = (wire: ReturnType<typeof list>, rows: typeof roots, nextCursor?: string) => f.reply(wire, {
      version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows, ...(nextCursor ? { nextCursor } : {}) });
    f.projection().onScope(scope); f.commit(); page(list(), roots, 'root-next');
    const a = { ...roots[0]!, sort: scope.sort }; const b = { ...roots[1]!, sort: scope.sort };
    f.projection().onBranch!(a); f.commit(); const first = list();
    f.projection().onBranch!(b); f.commit(); expect(list()).toBe(first);
    f.projection().onBranchCollapse!(a); f.commit(); const second = list();
    page(first, [{ ...roots[0]!, nativeId: 'late-a' }]);
    expect(f.projection().branchPages?.[sessionTreePageKey(a)]).toMatchObject({ open: false, busy: false, rows: [] });
    page(second, [{ ...roots[1]!, nativeId: 'child-b' }], 'b-next');
    expect(f.projection().rows).toEqual(roots);
    f.projection().onBranch!(b, [undefined, 'b-next']); f.commit(); const late = list();
    f.projection().onNext(); f.commit(); const next = list();
    expect(next.payload).toMatchObject({ cursor: 'root-next' }); expect(next.payload).not.toHaveProperty('parent');
    page(late, [{ ...roots[1]!, nativeId: 'late-b' }]);
    page(next, [{ ...roots[0]!, nativeId: 'next-root' }]);
    expect(f.projection().rows).toMatchObject([{ nativeId: 'next-root' }]);
    expect(f.projection().branchPages).toEqual({});
  });

  it('retains root parents and local aggregates when a child page arrives', () => {
    const f = fixture();
    const source = { sourceId: 'tree-source', provider: 'codex' as const, label: 'Synthetic tree source', generation: 'tree-g1',
      count: 8, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'codex' as const, sourceId: 'tree-source', nativeId: '@source', referenceKind: 'source' as const } };
    const scope = { provider: 'codex' as const, sourceId: source.sourceId, sort: 'activity' as const };
    const roots = ['parent-a', 'parent-b', 'local-aggregate'].map(nativeId => ({ sourceId: source.sourceId, providerId: source.provider,
      generation: source.generation, nativeId, label: nativeId, kind: 'session', hasChildren: true }));
    f.projection().onScope(scope); f.commit();
    const rootRequest = f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
    f.reply(rootRequest, { version: 1, revision: rootRequest.payload.revision, type: 'page', enabled: true,
      sources: [source], rows: roots, nextCursor: 'root-next' });
    f.projection().onChildren(roots[0]!); f.commit();
    const branchRequest = f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
    f.reply(branchRequest, { version: 1, revision: branchRequest.payload.revision, type: 'page', enabled: true,
      sources: [source], rows: [{ ...roots[0]!, nativeId: 'child-a', label: 'child-a' }], nextCursor: 'children-next' });
    expect(f.projection().rows).toEqual(roots);
    expect(f.projection()).toMatchObject({ scope, nested: false, hasNext: true, hasPrevious: false });
    f.projection().onNext(); f.commit();
    const nextRootRequest = f.sent.filter(wire => wire.payload.type === 'list').at(-1)!;
    expect(nextRootRequest.payload).toMatchObject({ type: 'list', scope, cursor: 'root-next' });
    expect(nextRootRequest.payload).not.toHaveProperty('parent');
  });

  it('keeps the acknowledged reader and bounded tree while hint refresh waits for the current open', () => {
    const f = fixture();
    const source = { sourceId: 'source', provider: 'codex' as const, label: 'Authorized source', generation: 'catalog-1',
      count: 2, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'codex' as const, sourceId: 'source', nativeId: '@source', referenceKind: 'source' as const } };
    const row = { sourceId: source.sourceId, providerId: 'codex' as const, generation: source.generation,
      nativeId: 'a', label: 'A', kind: 'session' as const, hasChildren: true };
    const scope = { provider: 'codex' as const, sourceId: source.sourceId, sort: 'activity' as const };
    const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
    const page = () => { const wire = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
      f.reply(wire, { version: 1, revision: wire.payload.revision, type: 'page', enabled: true, sources: [source], rows: [row], nextCursor: 'page-2' }); };
    f.projection().onScope(scope); f.commit(); page();
    f.projection().onChildren(row); f.commit(); page();
    f.projection().onNext(); f.commit(); page();
    const address = { generation, attachmentId: '11111111-1111-4111-8111-111111111111', navigationRevision: 1, protocolVersion: 1 };
    const physical = { uri: 'file:///synthetic-a.jsonl', documentId: 'doc-a', generation: 'physical-a', epoch: 4, pageSize: 100 };
    f.dispatch({ ...address, type: 'STUDIO_READER_ATTACHED', source: physical }); f.commit();
    const shown = { ...address, type: 'STUDIO_READER_SHOWN', selected,
      source: { documentId: physical.documentId, generation: physical.generation, epoch: physical.epoch } };
    f.dispatch(shown); f.commit();
    f.projection().onAction({ type: 'open', selected }); f.commit();
    const open = f.sent.at(-1)!; const before = f.sent.length;
    const current = f.projection();
    const attached = (f.layout().center as ReactElement<{ attached?: unknown }>).props.attached;
    f.changed(undefined, 'catalog-hint'); f.commit();
    f.changed(undefined, 'catalog-hint'); f.commit();
    expect(f.sent).toHaveLength(before);
    expect(f.projection()).toMatchObject({ scope, nested: false, hasPrevious: true, currentSession: selected });
    expect(f.projection().navigationRevision).toBe(current.navigationRevision);
    expect(f.projection().rows).toBe(current.rows); expect(f.projection().sources).toBe(current.sources);
    expect((f.layout().center as ReactElement<{ attached?: unknown }>).props.attached).toBe(attached);
    f.reply(open, { version: 1, revision: open.payload.revision, type: 'done', outcome: 'failed' });
    const fresh = f.sent.slice(before);
    expect(fresh.map(message => message.payload.type)).toEqual(['list']);
    expect(fresh[0]!.payload).toMatchObject({ scope, cursor: 'page-2', revision: open.payload.revision });
    expect(fresh[0]!.payload).not.toHaveProperty('parent');
    expect(f.sent.filter(message => message.payload.type === 'open')).toEqual([open]);
    expect(f.projection().currentSession).toEqual(selected);
    f.dispatch(shown); f.commit(); expect(f.projection().currentSession).toEqual(selected);
    f.changed(undefined, 'future-unknown'); f.commit();
    expect(f.projection().currentSession).toBeUndefined(); expect(f.projection().rows).toEqual([]);
    expect((f.layout().center as ReactElement<{ attached?: unknown }>).props.attached).toBeUndefined();
  });

  it('accepts only the exact current attachment physical SHOWN confirmation without a destination open request', () => {
    const f = fixture();
    const address = { generation, attachmentId: '11111111-1111-4111-8111-111111111111', navigationRevision: 1 };
    const source = { uri: 'file:///studio-b.jsonl', documentId: 'doc-b', generation: 'physical-b', epoch: 3, pageSize: 100 };
    const selected = { sourceId: 'catalog-source', generation: 'catalog-2', nativeId: 'b' };
    const attached = { ...address, protocolVersion: 1, type: 'STUDIO_READER_ATTACHED', source };
    const shown = { ...address, protocolVersion: 1, type: 'STUDIO_READER_SHOWN', selected,
      source: { documentId: source.documentId, generation: source.generation, epoch: source.epoch } };
    const start = f.sent.length;
    f.dispatch(shown); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
    f.dispatch(attached); f.commit();
    f.dispatch({ ...shown, source: { ...shown.source, generation: 'wrong-physical' } }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
    f.dispatch(shown); f.commit();
    expect(f.projection().currentSession).toEqual(selected);
    expect(f.sent).toHaveLength(start);
    f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_RETIRED', reason: 'superseded' }); f.commit();
    expect(f.projection().currentSession).toEqual(selected);
    const b = { ...address, attachmentId: '22222222-2222-4222-8222-222222222222', navigationRevision: 2 };
    f.dispatch({ ...attached, ...b }); f.commit();
    expect(f.projection().currentSession).toEqual(selected);
    f.dispatch({ ...shown, selected: { ...selected, nativeId: 'stale-a' } }); f.commit();
    expect(f.projection().currentSession).toEqual(selected);
    f.dispatch({ ...shown, ...b, selected: { ...selected, nativeId: 'new-b' } }); f.commit();
    expect(f.projection().currentSession?.nativeId).toBe('new-b');
    f.dispatch({ ...address, protocolVersion: 1, type: 'STUDIO_READER_RETIRED', reason: 'unavailable' }); f.commit();
    expect(f.projection().currentSession?.nativeId).toBe('new-b');
    f.dispatch({ ...b, protocolVersion: 1, type: 'STUDIO_READER_RETIRED' }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
    f.dispatch({ ...shown, ...b }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
    const c = { ...b, attachmentId: '33333333-3333-4333-8333-333333333333', navigationRevision: 3 };
    f.dispatch({ ...attached, ...c }); f.commit();
    f.dispatch({ ...shown, ...c }); f.commit();
    expect(f.projection().currentSession).toEqual(selected);
    f.changed(); f.commit();
    f.dispatch({ ...shown, ...c }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
    f.dispatch({ ...attached, ...c }); f.commit();
    f.dispatch({ ...shown, ...c }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
  });

  it.each(['attached', 'attachment missed', 'supersession missed'] as const)('clears the previous current row when its replacement retires (%s)', delivery => {
    const f = fixture();
    const address = { generation, attachmentId: '11111111-1111-4111-8111-111111111111', navigationRevision: 1 };
    const source = { uri: 'file:///studio-a.jsonl', documentId: 'doc-a', generation: 'physical-a', epoch: 3, pageSize: 100 };
    const selected = { sourceId: 'catalog-source', generation: 'catalog-2', nativeId: 'a' };
    const attached = { ...address, protocolVersion: 1, type: 'STUDIO_READER_ATTACHED', source };
    const shown = { ...address, protocolVersion: 1, type: 'STUDIO_READER_SHOWN', selected,
      source: { documentId: source.documentId, generation: source.generation, epoch: source.epoch } };
    const retired = { ...address, protocolVersion: 1, type: 'STUDIO_READER_RETIRED' };
    const replacement = { ...address, attachmentId: '22222222-2222-4222-8222-222222222222', navigationRevision: 2 };
    f.dispatch(attached); f.commit();
    f.dispatch(shown); f.commit();
    if (delivery !== 'supersession missed') { f.dispatch({ ...retired, reason: 'superseded' }); f.commit(); }
    if (delivery === 'attached') { f.dispatch({ ...attached, ...replacement }); f.commit(); }
    expect(f.projection().currentSession).toEqual(selected);

    f.dispatch({ ...retired, ...replacement, reason: 'unavailable' }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
    expect((f.layout().center as ReactElement<{ attached?: unknown }>).props.attached).toBeUndefined();
    f.dispatch({ ...attached, ...replacement }); f.commit();
    f.dispatch({ ...shown, ...replacement }); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
  });

  it('accepts the real open shown result and retains the confirmed current row through pending, failed and cancelled replacements', () => {
    const f = fixture();
    const source = { sourceId: 'source', provider: 'codex' as const, label: 'Authorized source', generation: 'catalog-1',
      count: 2, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'codex' as const, sourceId: 'source', nativeId: '@source', referenceKind: 'source' as const } };
    const rows = ['a', 'b'].map(nativeId => ({ sourceId: source.sourceId, providerId: 'codex' as const,
      generation: source.generation, nativeId, label: nativeId, kind: 'session' as const, hasChildren: false }));
    f.projection().onScope({ provider: 'codex', sourceId: source.sourceId, sort: 'activity' }); f.commit();
    const page = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
    f.reply(page, { version: 1, revision: page.payload.revision, type: 'page', enabled: true, sources: [source], rows });
    const select = (index: number) => {
      const row = rows[index]!;
      const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
      f.projection().onAction({ type: 'open', selected }); f.commit();
      return { request: f.sent.at(-1)!, selected };
    };
    let revision = 0;
    const physicallyShow = (selected: StudioSessionSelection) => {
      const address = { generation, attachmentId: crypto.randomUUID(), navigationRevision: ++revision, protocolVersion: 1 };
      const physical = { uri: 'file:///studio-' + selected.nativeId + '.jsonl', documentId: 'doc-' + selected.nativeId, generation: 'physical-' + selected.nativeId, pageSize: 100 };
      f.dispatch({ ...address, type: 'STUDIO_READER_ATTACHED', source: physical }); f.commit();
      f.dispatch({ ...address, type: 'STUDIO_READER_SHOWN', selected,
        source: { documentId: physical.documentId, generation: physical.generation } }); f.commit();
    };
    const a = select(0);
    expect(f.projection().currentSession).toBeUndefined();
    f.reply(a.request, { version: 1, revision: a.request.payload.revision, type: 'done', outcome: 'shown' });
    expect(f.layout().status).toBeUndefined();
    expect(f.projection().currentSession).toBeUndefined();
    physicallyShow(a.selected);
    expect(f.projection().currentSession).toEqual(a.selected);
    for (const outcome of ['failed', 'cancelled'] as const) {
      const b = select(1);
      expect(f.projection().currentSession).toEqual(a.selected);
      f.reply(b.request, { version: 1, revision: b.request.payload.revision, type: 'done', outcome });
      expect(f.projection().currentSession).toEqual(a.selected);
      expect(f.layout().status).toBe(`Session action: ${outcome}.`);
      expect(f.projection().status).toBeUndefined();
    }
    const b = select(1);
    f.reply(b.request, { version: 1, revision: b.request.payload.revision, type: 'done', outcome: 'shown' });
    expect(f.layout().status).toBeUndefined();
    expect(f.projection().currentSession).toEqual(a.selected);
    physicallyShow(b.selected);
    expect(f.projection().currentSession).toEqual(b.selected);
    f.changed(); f.commit();
    expect(f.projection().currentSession).toBeUndefined();
  });

  it.each([true, false])('keeps the persistent Studio left pane %s across A/B session opens and physical attachments', leftOpen => {
    const f = fixture(388, { studioActiveDrawer: leftOpen ? 'sessions' : 'none' });
    const source = { sourceId: 'source', provider: 'codex' as const, label: 'Authorized source', generation: 'catalog-1',
      count: 2, status: 'cached' as const, hasMore: false,
      reference: { providerId: 'codex' as const, sourceId: 'source', nativeId: '@source', referenceKind: 'source' as const } };
    const rows = ['a', 'b'].map(nativeId => ({ sourceId: source.sourceId, providerId: 'codex' as const,
      generation: source.generation, nativeId, label: nativeId, kind: 'session' as const, hasChildren: false }));
    f.projection().onScope({ provider: 'codex', sourceId: source.sourceId, sort: 'activity' }); f.commit();
    const page = f.sent.filter(message => message.payload.type === 'list').at(-1)!;
    f.reply(page, { version: 1, revision: page.payload.revision, type: 'page', enabled: true, sources: [source], rows });
    const assertLeft = () => {
      expect(f.layout()).toMatchObject({ leftOpen, initialLeftPaneWidth: 388 });
      expect(f.projection().treeVisible).toBe(leftOpen);
      expect(f.projection().rows).toBe(rows);
      expect(f.persisted()).toMatchObject({ studioActiveDrawer: leftOpen ? 'sessions' : 'none', studioLeftPaneWidth: 388 });
    };
    assertLeft();
    for (const [index, row] of rows.entries()) {
      const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
      f.projection().onAction({ type: 'open', selected }); f.commit();
      const request = f.sent.at(-1)!;
      expect(request.payload).toMatchObject({ type: 'open', selected });
      assertLeft();
      const address = { generation, attachmentId: crypto.randomUUID(), navigationRevision: index + 1, protocolVersion: 1 };
      const physical = { uri: `file:///studio-${row.nativeId}.jsonl`, documentId: `doc-${row.nativeId}`, generation: `physical-${row.nativeId}`, pageSize: 100 };
      f.dispatch({ ...address, type: 'STUDIO_READER_ATTACHED', source: physical }); f.commit();
      assertLeft();
      f.dispatch({ ...address, type: 'STUDIO_READER_SHOWN', selected,
        source: { documentId: physical.documentId, generation: physical.generation } }); f.commit();
      expect(f.projection().currentSession).toEqual(selected);
      f.reply(request, { version: 1, revision: request.payload.revision, type: 'done', outcome: 'shown' });
      assertLeft();
    }
  });

  it('restores this panel left and metadata detail visibility with its width after content reconstruction', () => {
    const f = fixture(410);
    f.layout().onToggleLeft(); f.layout().onToggleRight(); f.commit();
    f.layout().onLeftPaneWidthChange?.(388); f.commit();
    expect(f.persisted()).toEqual({ studioLeftPaneWidth: 388, studioActiveDrawer: 'none', studioWorkbenchDetailOpen: false, studioWorkspaceRoute: 'sessions',
      studioInspectorSession: true, studioInspectorWidth: 480,
      studioWorkspaceTabState: { version: 1, opened: ['sessions', 'collections', 'previews', 'import'], pinned: [], active: 'sessions' } });
    f.remount();
    expect(f.layout()).toMatchObject({ leftOpen: false, rightOpen: false, initialLeftPaneWidth: 388 });
  });

  it('persists a valid empty workspace set and does not inject defaults or closed history on remount', () => {
    const f = fixture();
    f.layout().onWorkspaceTabAction?.({ type: 'close', route: 'sessions', mode: 'all' }); f.commit();
    expect(f.layout().workspaceRoute).toBeNull();
    expect(f.layout().workspaceTabState?.closed).toHaveLength(4);
    expect(f.persisted().studioWorkspaceTabState).toEqual({ version: 1, opened: [], pinned: [], active: null });
    f.remount();
    expect(f.layout().workspaceRoute).toBeNull();
    expect(f.layout().workspaceTabState).toEqual({ version: 1, opened: [], pinned: [], active: null, closed: [] });
    f.layout().onWorkspaceRoute?.('import'); f.commit();
    expect(f.layout().workspaceRoute).toBe('import');
    expect(f.layout().workspaceTabState?.opened).toEqual(['import']);
  });

  it('projects persisted order and protected pins through bulk close and route-only reopen', () => {
    const f = fixture(272, { studioWorkspaceTabState: { version: 1,
      opened: ['previews', 'collections', 'sessions', 'import'], pinned: ['previews'], active: 'collections' } });
    expect(f.layout().workspaceTabState?.opened).toEqual(['previews', 'collections', 'sessions', 'import']);
    f.layout().onWorkspaceTabAction?.({ type: 'close', route: 'collections', mode: 'all' }); f.commit();
    expect(f.layout().workspaceTabState?.opened).toEqual(['previews']);
    expect(f.layout().workspaceRoute).toBe('previews');
    f.layout().onWorkspaceTabAction?.({ type: 'reopen' }); f.commit();
    expect(f.layout().workspaceTabState?.opened).toEqual(['previews', 'collections']);
    expect(f.layout().workspaceTabState?.pinned).toEqual(['previews']);
    expect(f.layout().workspaceRoute).toBe('collections');
    expect(f.persisted().studioWorkspaceTabState).toEqual({ version: 1,
      opened: ['previews', 'collections'], pinned: ['previews'], active: 'collections' });
  });

  it('drops native-only routes from the standalone tab presentation without opening substitutes', () => {
    const f = fixture(272, { studioWorkspaceTabState: { version: 1,
      opened: ['query', 'document', 'history', 'sessions'], pinned: ['document'], active: 'query' } });
    expect(f.layout().workspaceTabState).toEqual({ version: 1, opened: ['sessions'], pinned: [], active: 'sessions', closed: [] });
  });

  it('retains the left Navigator and its page through right close-active, bulk and empty states', () => {
    const f = fixture(388);
    const rows = f.projection().rows;
    const treeRequests = () => f.sent.filter(message => message.payload.type === 'attention' || message.payload.type === 'list');
    const before = treeRequests();
    f.visit('collections');
    f.layout().onWorkspaceTabAction?.({ type: 'close', route: 'collections', mode: 'current' }); f.commit();
    f.layout().onWorkspaceTabAction?.({ type: 'close', route: 'previews', mode: 'others' }); f.commit();
    f.layout().onWorkspaceTabAction?.({ type: 'close', route: 'previews', mode: 'all' }); f.commit();
    expect(f.layout()).toMatchObject({ leftOpen: true, initialLeftPaneWidth: 388, workspaceRoute: null });
    expect(f.projection().treeVisible).toBe(true);
    expect(f.projection().rows).toBe(rows);
    expect(treeRequests()).toEqual(before);
    expect(f.persisted()).toMatchObject({ studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388 });
    f.remount();
    expect(f.layout()).toMatchObject({ leftOpen: true, initialLeftPaneWidth: 388, workspaceRoute: null });
    expect(f.projection().treeVisible).toBe(true);
  });

  it('keeps right read and mutation correlation when the independent left Navigator is opened and closed', () => {
    const f = fixture(388, { studioActiveDrawer: 'none', studioWorkspaceTabState: {
      version: 1, opened: ['collections'], pinned: [], active: 'collections' } });
    f.projection().onScope?.({ provider: 'codex', sourceId: 'selected-source', sort: 'title' }); f.commit();
    f.projection().onCollectionList?.('held-collection'); f.commit();
    const read = f.sent.at(-1)!;
    const before = f.sent.length;
    f.layout().onToggleLeft(); f.commit();
    f.layout().onToggleLeft(); f.commit();
    expect(f.layout().workspaceRoute).toBe('collections');
    expect(f.sent.slice(before).map(message => message.payload.type)).toEqual(['list']);
    f.reply(read, { version: 1, revision: read.payload.revision, type: 'collections', metadataRevision: '42',
      collections: [{ collectionId: 'held-collection', displayName: 'Held collection', entryCount: 1 }],
      entries: [{ entryId: 'held-entry', collectionId: 'held-collection', referenceKind: 'file', available: false }] });
    expect(f.projection().collections).toMatchObject({ busy: false, metadataRevision: '42', selectedCollectionId: 'held-collection' });
    expect(f.projection().collections?.entries.map(entry => entry.entryId)).toEqual(['held-entry']);
    f.projection().onCollectionMutation?.({ action: 'createCollection', displayName: 'One mutation' }); f.commit();
    const action = f.sent.at(-1)!;
    f.layout().onToggleLeft(); f.commit(); f.layout().onToggleLeft(); f.commit();
    f.reply(action, { version: 1, revision: action.payload.revision, type: 'done', outcome: 'cancelled' });
    expect(f.projection().collections).toMatchObject({ busy: false, status: 'Collection action: cancelled.' });
    expect(f.sent.filter(message => message.payload.type === 'collection-mutate')).toHaveLength(1);
  });
  it('includes the current pane preference only with a standalone session open', () => {
    const f = fixture(410);
    const selected = { sourceId: 'source', generation: 'catalog-1', nativeId: 'session' };
    f.projection().onAction({ type: 'open', selected }); f.commit();
    expect(f.sent.at(-1)!.payload).toMatchObject({ type: 'open', selected, presentation: { leftPaneWidth: 410 } });
    expect(f.sent.filter(message => message.payload.type !== 'open').every(message => !('presentation' in message.payload))).toBe(true);
  });
  it('refreshes the current bounded root after CHANGED and loads sibling pages when visited', () => {
    const f = fixture();
    const initial = f.sent.length; f.visit('collections'); f.settle(initial);
    f.projection().onCollectionList?.('current-collection'); f.commit(); f.settle(f.sent.length - 1);
    const start = f.sent.length;
    f.changed(); f.commit();
    expect(f.sent.slice(start).map(message => message.payload.type)).toEqual(['list', 'collections-list']);
    expect(f.sent[start + 1]!.payload).toMatchObject({ collectionId: 'current-collection' });
    expect(f.projection().collections?.selectedCollection).toBeUndefined();
    expect(f.projection().collections?.entries).toEqual([]);
    f.settle(start);
    expect(f.projection().collections?.selectedCollectionId).toBe('current-collection');
    expect(f.projection().collections?.selectedCollection).toEqual({ collectionId: 'current-collection', displayName: 'Current collection', entryCount: 1 });
    const markup = renderToStaticMarkup(<CollectionsSection state={f.projection().collections!} />);
    expect(markup).toContain('Current collection');
    expect(markup).not.toContain('No collections yet');
    const previews = f.sent.length; f.visit('previews');
    expect(f.sent.slice(previews).map(message => message.payload.type)).toEqual(['previews-list']);
    f.settle(previews);
    const sessions = f.sent.length; f.visit('sessions');
    expect(f.sent.slice(sessions).map(message => message.payload.type)).toEqual([]);
    f.settle(sessions);
  });

  it.each([['sessions', 'list'], ['collections', 'collections-list'], ['previews', 'previews-list']] as const)(
    'marks hidden %s changes dirty, handles the host visibility race, and refreshes once on return', (route, readType) => {
    const f = fixture(); const initial = f.sent.length; f.visit(route); f.settle(initial); const start = f.sent.length;
    f.state(false); f.changed(); f.changed();
    expect(f.sent).toHaveLength(start);
    f.commit();
    expect(f.sent.slice(start).map(message => message.payload.type)).toEqual(['attention']);
    const resume = f.sent.length;
    f.state(true); f.changed();
    expect(f.sent).toHaveLength(resume);
    f.commit();
    expect(f.sent.slice(resume).map(message => message.payload.type)).toEqual(route === 'sessions' ? ['attention', 'list'] : ['attention', 'list', readType]);
    f.settle(resume);
  });

  it('ignores a previous panel generation and malformed invalidations', () => {
    const f = fixture(); const start = f.sent.length;
    f.changed('b'.repeat(32));
    f.dispatch({ type: 'SESSIONS_WORKBENCH_CHANGED', protocolVersion: 1, generation, active: true });
    f.commit();
    expect(f.sent).toHaveLength(start);
  });

  it('defers invalidation while a mutation is pending without retiring its reply', () => {
    const f = fixture(); const start = f.sent.length;
    f.projection().onCollectionMutation?.({ action: 'createCollection', displayName: 'Synthetic collection' });
    f.commit();
    const mutation = f.sent.at(-1)!;
    f.changed(); f.commit();
    expect(f.sent.slice(start).map(message => message.payload.type)).toEqual(['collection-mutate']);
    f.reply(mutation, { version: 1, revision: mutation.payload.revision, type: 'done', outcome: 'accepted' });
    expect(f.sent.slice(start + 1).map(message => message.payload.type)).toContain('list');
    expect(f.sent.slice(start + 1).map(message => message.payload.type)).toContain('collections-list');
    expect(f.projection().collections?.status).toBeUndefined();
    f.settle(start + 1);
    const previews = f.sent.length; f.visit('previews');
    expect(f.sent.slice(previews).map(message => message.payload.type)).toEqual(['previews-list']);
    f.settle(previews);
  });

  it('clears old authorized labels immediately and rejects an old read while a mutation blocks refresh', () => {
    const f = fixture();
    f.projection().onCollectionList?.('current-collection'); f.commit();
    const old = f.sent.at(-1)!;
    f.projection().onCollectionMutation?.({ action: 'setAlias', collectionId: 'current-collection', entryId: 'entry-1', displayAlias: 'New alias' }); f.commit();
    const mutation = f.sent.at(-1)!;
    f.changed(); f.commit();
    expect(f.projection().collections?.collections).toEqual([]);
    expect(f.projection().collections?.entries).toEqual([]);
    f.reply(old, { version: 1, revision: old.payload.revision, type: 'collections', metadataRevision: '3', collections: [], entries: [{
      entryId: 'entry-1', collectionId: 'current-collection', referenceKind: 'session', available: true,
      providerId: 'codex', sourceId: 'private-source', nativeId: 'private-id', label: 'Private label', displayAlias: 'Private alias',
    }] });
    expect(JSON.stringify(f.projection())).not.toContain('Private');
    f.reply(mutation, { version: 1, revision: mutation.payload.revision, type: 'done', outcome: 'accepted' });
    f.settle(f.sent.indexOf(mutation) + 1);
    const current = f.sent.length; f.visit('collections');
    expect(f.sent.slice(current).map(message => message.payload.type)).toEqual(['collections-list']);
    expect(f.sent.at(-1)!.payload).not.toHaveProperty('collectionId');
    f.settle(current);
    expect(renderToStaticMarkup(<CollectionsSection state={f.projection().collections!} />)).toContain('Current collection');
  });
});
