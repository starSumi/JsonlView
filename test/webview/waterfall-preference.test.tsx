import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppRuntime } from '../../src/webview/runtime/app-runtime';
import type { ExtensionMessage } from '../../src/shared/types';
import type { WaterfallPreferenceSnapshot } from '../../src/shared/contracts/waterfall-preference';
import { readLegacyDocumentBootstrap } from '../../src/webview/runtime/bootstrap';
import { VsCodeMessageClient } from '../../src/webview/protocol-client';
import { createStudioReaderRuntime } from '../../src/webview/features/studio-reader/runtime';
import { useWaterfallPreference } from '../../src/webview/features/record-query/use-waterfall-preference';

// Deterministic hook-unit lifecycle. The real React/DOM composition has a separate mounted smoke source.
const hook = vi.hoisted(() => ({ index: 0, values: [] as unknown[], effects: [] as Array<{
  fn: () => void | (() => void); deps: readonly unknown[] | undefined;
  previous?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined;
}> }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useRef: <T,>(initial: T) => { const index = hook.index++; hook.values[index] ??= { current: initial }; return hook.values[index] as { current: T }; },
  useState: <T,>(initial: T | (() => T)) => {
    const index = hook.index++;
    if (!(index in hook.values)) hook.values[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [hook.values[index] as T, (next: T | ((value: T) => T)) => { hook.values[index] = typeof next === 'function'
      ? (next as (value: T) => T)(hook.values[index] as T) : next; }];
  },
  useCallback: <T,>(fn: T) => fn,
  useLayoutEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = hook.index++; const prior = hook.effects[index]; hook.effects[index] = { ...prior, fn, deps };
  },
}));

function fixture(initial?: WaterfallPreferenceSnapshot) {
  const sent: Array<{ type: string; requestId: string }> = [];
  const observers = new Set<(message: ExtensionMessage) => void>();
  const observeMessage = (observer: (message: ExtensionMessage) => void): (() => void) => {
    observers.add(observer); return () => observers.delete(observer);
  };
  const runtime: AppRuntime = { session: { documentId: 'doc', generation: 'g', epoch: 1 }, startupId: 'reader', pageSize: 100,
    ...(initial ? { waterfallPreference: initial } : {}),
    api: { getState: () => undefined, setState() {}, postMessage: value => sent.push(value as (typeof sent)[number]) },
    subscribe: () => { throw new Error('transport subscription is owned by App'); } };
  const client = new VsCodeMessageClient(runtime.api, runtime.session);
  let active = true;
  const render = () => {
    hook.index = 0;
    const value = useWaterfallPreference(runtime, client, active, observeMessage);
    for (const effect of hook.effects) {
      if (!effect) continue;
      if (effect.previous && effect.deps?.every((value, index) => Object.is(value, effect.previous?.[index]))) continue;
      effect.cleanup?.(); const cleanup = effect.fn(); effect.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
      effect.previous = effect.deps;
    }
    return value;
  };
  const deliver = (snapshot: WaterfallPreferenceSnapshot, requestId = '', generation = client.session.generation) => {
    const message = { protocolVersion: 1, direction: 'host-to-webview', delivery: requestId ? 'reply' : 'broadcast',
      type: 'WATERFALL_PREFERENCE', documentId: 'doc', generation, epoch: client.session.epoch, requestId, payload: snapshot };
    const accepted = client.accept(message);
    if (accepted) for (const observer of [...observers]) observer(accepted);
  };
  return { runtime, client, sent, render, deliver, pause: () => { active = false; }, resume: () => { active = true; },
    unmount: () => { for (const effect of hook.effects) effect?.cleanup?.(); } };
}
const snapshot = (expanded: boolean, revision: number, persistence: WaterfallPreferenceSnapshot['persistence'] = 'saved'):
  WaterfallPreferenceSnapshot => ({ preference: { version: 1, expanded }, revision, persistence });

describe('panel waterfall preference projection', () => {
  beforeEach(() => { hook.index = 0; hook.values = []; hook.effects = []; vi.useFakeTimers(); });
  afterEach(() => { for (const effect of hook.effects) effect?.cleanup?.(); vi.useRealTimers(); });

  it.each([undefined, false, true])('restores first-use/saved %s without any write, read or restore loop', expanded => {
    const f = fixture(expanded === undefined ? undefined : snapshot(expanded, 0));
    expect(f.render().expanded).toBe(expanded ?? false); expect(f.sent).toEqual([]);
    f.deliver(snapshot(true, 1)); expect(f.render().expanded).toBe(true); expect(f.sent).toEqual([]);
  });

  it('writes only explicit toggles, consumes own reply once, and never writes on a broadcast', () => {
    const f = fixture(); f.render().onExpandedChange(true); f.render();
    const request = f.sent[0]!; expect(request.type).toBe('SET_WATERFALL_PREFERENCE');
    expect(f.render().preferenceNotice).toContain('Saving');
    f.deliver(snapshot(true, 1)); expect(f.render().expanded).toBe(true);
    f.deliver(snapshot(true, 1), request.requestId); expect(f.render().preferenceNotice).toBeUndefined();
    f.deliver(snapshot(false, 0), request.requestId); expect(f.render().expanded).toBe(true);
    expect(f.sent.filter(value => value.type === 'SET_WATERFALL_PREFERENCE')).toHaveLength(1);
  });

  it('keeps the failed local B choice through predecessor/READY fallback broadcasts, then adopts newer successful C', () => {
    const f = fixture(snapshot(true, 1)); f.render().onExpandedChange(false); f.render();
    const id = f.sent[0]!.requestId;
    f.deliver(snapshot(true, 1)); f.deliver(snapshot(false, 2, 'failed'), id);
    expect(f.render()).toMatchObject({ expanded: false, preferenceNotice: expect.stringContaining('not saved') });
    f.deliver(snapshot(true, 1)); expect(f.render().expanded).toBe(false);
    f.deliver(snapshot(true, 3)); expect(f.render()).toMatchObject({ expanded: true, preferenceNotice: undefined });
  });

  it.each(['Query placement', 'document hidden'])('observes peer saves while %s and resumes the latest saved choice without requests', () => {
    const f = fixture(snapshot(false, 0)); const inactiveAction = f.render().onExpandedChange;
    f.pause(); f.render();
    f.deliver(snapshot(true, 2)); f.deliver(snapshot(false, 1));
    inactiveAction(false); expect(f.sent).toEqual([]);
    f.resume(); expect(f.render()).toMatchObject({ expanded: true, preferenceNotice: undefined });
    expect(f.sent).toEqual([]);
    f.unmount(); f.deliver(snapshot(false, 3)); expect(f.render().expanded).toBe(true);
  });

  it('keeps failed local intent across a pause and fallback, then adopts a newer peer success', () => {
    const f = fixture(snapshot(true, 1)); f.render().onExpandedChange(false); f.render();
    f.deliver(snapshot(false, 2, 'failed'), f.sent[0]!.requestId);
    expect(f.render().expanded).toBe(false);
    f.pause(); f.render(); f.deliver(snapshot(true, 1));
    f.resume(); expect(f.render().expanded).toBe(false);
    f.deliver(snapshot(true, 3)); expect(f.render()).toMatchObject({ expanded: true, preferenceNotice: undefined });
    expect(f.sent.filter(value => value.type === 'SET_WATERFALL_PREFERENCE')).toHaveLength(1);
  });

  it('ignores an old reply after a newer explicit toggle and a retired reader callback', () => {
    const f = fixture(); const oldCallback = f.render().onExpandedChange;
    oldCallback(true); f.render(); const oldId = f.sent[0]!.requestId;
    f.render().onExpandedChange(false); f.render();
    f.deliver(snapshot(true, 1), oldId); expect(f.render().expanded).toBe(false);
    f.client.setSession({ documentId: 'doc', generation: 'new', epoch: 2 }); f.render();
    const count = f.sent.length; oldCallback(true);
    f.deliver(snapshot(true, 9), oldId, 'g'); expect(f.render().expanded).toBe(false); expect(f.sent).toHaveLength(count);
  });

  it('marks missing completion as unsaved and stops hidden/unmounted explicit callbacks', () => {
    const f = fixture(); f.render().onExpandedChange(true); f.render();
    vi.advanceTimersByTime(5000); expect(f.render().preferenceNotice).toContain('not saved');
    const callback = f.render().onExpandedChange; f.pause(); f.render(); const count = f.sent.length;
    callback(false); expect(f.sent).toHaveLength(count);
    f.unmount(); callback(false); expect(f.sent).toHaveLength(count);
  });

  it('projects the same valid seed through native bootstrap and a real Studio address-scoped runtime', () => {
    const value = snapshot(true, 0);
    expect(readLegacyDocumentBootstrap({ waterfallPreference: JSON.stringify(value) }).waterfallPreference).toEqual(value);
    expect(readLegacyDocumentBootstrap({ waterfallPreference: '{' }).waterfallPreference?.preference.expanded).toBe(false);
    const events = new EventTarget(); const post = vi.fn();
    const studio = createStudioReaderRuntime({ type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
      generation: 'a'.repeat(32), attachmentId: '11111111-1111-4111-8111-111111111111', navigationRevision: 1,
      source: { uri: 'file:///synthetic.jsonl', documentId: 'doc', generation: 'g', epoch: 1, pageSize: 100, waterfallPreference: value } },
    post, events, { sessionsVisible: true, leftPaneControls: 'sessions-workbench-left', onToggleSessions() {} });
    expect(studio.waterfallPreference).toEqual(value); expect(post).not.toHaveBeenCalled();
    new VsCodeMessageClient(studio.api, studio.session).send('SET_WATERFALL_PREFERENCE', { version: 1, expanded: false });
    expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'STUDIO_READER_REQUEST',
      payload: expect.objectContaining({ type: 'SET_WATERFALL_PREFERENCE' }) })); studio.dispose();
  });
});
