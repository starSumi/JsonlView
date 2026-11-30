import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntakeStatusReply, SourceDropMessage } from '../../src/shared/contracts/intake';
import { createProtocolEnvelope } from '../../src/shared/transport';
import type { ExtensionMessage, WebviewOutboundRequest } from '../../src/shared/types';
import type { ActiveAppDrawer } from '../../src/webview/features/app-shell/app-shell-state';
import { useEmbeddedStudio, type EmbeddedStudioController } from '../../src/webview/features/app-shell/use-embedded-studio';
import { useStudioDrop } from '../../src/webview/features/app-shell/use-studio-drop';
import { VsCodeMessageClient, type ProtocolSession } from '../../src/webview/protocol-client';

type Effect = { deps?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const hooks = vi.hoisted(() => ({ cursor: 0, dirty: false, slots: [] as unknown[], effects: [] as Array<() => void> }));
// Compose the same hooks as App, with controlled event delivery and no DOM claim.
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  hooks.cursor = 0; hooks.dirty = false; hooks.slots = []; hooks.effects = [];
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
  vi.unstubAllGlobals();
});

type IntakeWire = Extract<WebviewOutboundRequest, { type: 'STUDIO_INTAKE' }>;
function EmbeddedHost(...args: Parameters<typeof useEmbeddedStudio>): EmbeddedStudioController {
  return useEmbeddedStudio(...args);
}
function DropHost(...args: Parameters<typeof useStudioDrop>): ReturnType<typeof useStudioDrop> {
  return useStudioDrop(...args);
}
const grant: IntakeStatusReply = { intakeProtocolVersion: 1, type: 'status', state: 'idle', text: 'Confirm source access.',
  sourceGrant: { grantId: '22222222-2222-4222-8222-222222222222', displayName: 'Synthetic source', sourceKind: 'agent', providerId: 'codex' },
  sourceGrantOperationId: '11111111-1111-4111-8111-111111111111' };

function fixture(initialDrawer: ActiveAppDrawer = 'import') {
  const sent: WebviewOutboundRequest[] = [];
  let identity: ProtocolSession = { documentId: 'doc', generation: 'reader-1', epoch: 1 };
  const client = new VsCodeMessageClient({ postMessage: message => sent.push(message) }, identity);
  const dropped = vi.fn<(payload: SourceDropMessage) => void>();
  let drawer = initialDrawer;
  let controller!: EmbeddedStudioController;
  let feedback!: ReturnType<typeof useStudioDrop>;
  let mounted = true;
  const commit = () => {
    if (!mounted) return;
    let renders = 0;
    do {
      if (++renders > 20) throw new Error('Hook did not settle');
      hooks.cursor = 0; hooks.dirty = false;
      controller = EmbeddedHost(client, drawer, identity, next => {
        drawer = typeof next === 'function' ? next(drawer) : next; hooks.dirty = true;
      });
      const onDropIntake = Object.assign((payload: SourceDropMessage) => { dropped(payload); controller.port.onDropIntake?.(payload); }, controller.port.onDropIntake);
      feedback = DropHost(onDropIntake, () => { drawer = 'import'; hooks.dirty = true; });
      for (const effect of hooks.effects.splice(0)) effect();
    } while (hooks.dirty);
  };
  const deliver = (wire: IntakeWire, payload: IntakeStatusReply): boolean => {
    const accepted = client.accept(clientReply(wire, payload));
    if (accepted === undefined) return false;
    const handled = controller.receive(accepted); commit(); return handled;
  };
  commit();
  return { client, sent, dropped, commit, deliver, receive: (message: ExtensionMessage) => { controller.receive(message); commit(); },
    ui: () => controller.port, feedback: () => feedback, drawer: () => drawer,
    intakes: () => sent.filter((wire): wire is IntakeWire => wire.type === 'STUDIO_INTAKE'),
    show: (next: ActiveAppDrawer) => { drawer = next; commit(); },
    identity: () => { identity = { ...identity, generation: 'reader-2', epoch: 2 }; client.setSession(identity); commit(); },
    dispose: () => {
      mounted = false;
      for (const slot of hooks.slots) { const effect = slot as Effect | undefined; effect?.cleanup?.(); if (effect?.cleanup) effect.cleanup = undefined; }
    },
    drop: (file: File) => {
      const event = Object.assign(new Event('drop', { cancelable: true }), {
        dataTransfer: { files: [file], types: ['Files'], getData: () => '' },
      });
      window.dispatchEvent(event); commit(); return event;
    },
  };
}

function delayedFile(name = 'synthetic.jsonl') {
  const bytes = deferred<ArrayBuffer>();
  const arrayBuffer = vi.fn(() => bytes.promise);
  const slice = vi.fn(() => ({ arrayBuffer }));
  return { ...bytes, arrayBuffer, slice, file: { name, size: 24, slice } as unknown as File };
}

async function settle(f: ReturnType<typeof fixture>) {
  // Drain the owned promise chain; no timer, retry, or external I/O advances it.
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); f.commit();
}

describe('Import intake lifetime', () => {
  it.each(['onChooseFiles', 'onChooseFolder'] as const)('retires a delayed %s reply on close without reopening or resuming', async action => {
    const f = fixture(); f.ui()[action]?.(); f.commit();
    const wire = f.intakes()[0]!;
    const reply = deferred<IntakeStatusReply>();
    const completion = reply.promise.then(payload => f.deliver(wire, payload));
    f.show('none'); reply.resolve(grant); await completion;
    expect(f.drawer()).toBe('none');
    expect(f.intakes()).toHaveLength(1);
    expect(f.dropped).not.toHaveBeenCalled();
    expect(f.client.hasPending('studio')).toBe(false);
    expect(f.ui().intakeStatus?.state).not.toBe('busy');
  });

  it('suppresses a delayed byte-read callback and feedback after close', async () => {
    const f = fixture(); const read = delayedFile();
    expect(f.drop(read.file).defaultPrevented).toBe(true);
    expect(read.arrayBuffer).toHaveBeenCalledOnce();
    f.show('none'); read.resolve(new TextEncoder().encode('{"old":true}').buffer); await settle(f);
    expect(f.dropped).not.toHaveBeenCalled();
    expect(f.intakes()).toEqual([]);
    expect(f.drawer()).toBe('none');
    expect(f.feedback().notice).toBe('');
  });

  it('ignores an obsolete read rejection after close', async () => {
    const f = fixture(); const read = delayedFile(); f.drop(read.file); f.show('none');
    read.reject(new Error('Synthetic stale read failure')); await settle(f);
    expect(f.feedback().notice).toBe('');
    expect(f.dropped).not.toHaveBeenCalled();
    expect(f.drawer()).toBe('none');
  });

  it.each(['close', 'dispose', 'identity'] as const)('suppresses picker completion after %s', async end => {
    const f = fixture(); f.ui().onChooseFiles?.(); f.commit(); const old = f.intakes()[0]!;
    if (end === 'close') f.show('none'); else if (end === 'dispose') f.dispose(); else f.identity();
    const drawer = f.drawer();
    expect(f.deliver(old, grant)).toBe(false);
    expect(f.drawer()).toBe(drawer);
    expect(f.dropped).not.toHaveBeenCalled();
    expect(f.intakes()).toHaveLength(1);
  });

  it.each(['dispose', 'identity'] as const)('suppresses byte-read completion after %s', async end => {
    const f = fixture(); const read = delayedFile(); f.drop(read.file);
    if (end === 'dispose') f.dispose(); else f.identity();
    const drawer = f.drawer();
    read.resolve(new TextEncoder().encode('{"old":true}').buffer); await settle(f);
    expect(f.dropped).not.toHaveBeenCalled();
    expect(f.intakes()).toEqual([]);
    expect(f.drawer()).toBe(drawer);
  });

  it('keeps a reopened picker current when the previous picker completes late', () => {
    const f = fixture(); f.ui().onChooseFiles?.(); f.commit(); const old = f.intakes()[0]!;
    f.show('none'); f.show('import'); f.ui().onChooseFiles?.(); f.commit();
    expect(f.intakes()).toHaveLength(2); const current = f.intakes()[1]!;
    expect(f.deliver(old, grant)).toBe(false);
    expect(f.drawer()).toBe('import');
    expect(f.client.hasPending('studio')).toBe(true);
    expect(f.deliver(current, grant)).toBe(true);
    expect(f.drawer()).toBe('sessions');
  });

  it('fences a correlated picker reply already dequeued before close', () => {
    const f = fixture(); f.ui().onChooseFiles?.(); f.commit(); const wire = f.intakes()[0]!;
    const message = clientReply(wire, grant);
    const accepted = f.client.accept(message)!;
    expect(accepted).toBeDefined();
    f.show('none'); f.receive(accepted);
    expect(f.drawer()).toBe('none');
    expect(f.intakes()).toHaveLength(1);
    expect(f.ui().intakeStatus).toBeUndefined();
  });

  it('allows a new read after reopen while fencing the previous read and its finally', async () => {
    const f = fixture(); const old = delayedFile('old.jsonl'); const current = delayedFile('current.jsonl');
    f.drop(old.file); f.show('none'); f.show('import'); f.drop(current.file);
    expect(current.arrayBuffer).toHaveBeenCalledOnce();
    old.resolve(new TextEncoder().encode('{"old":true}').buffer); await settle(f);
    expect(f.dropped).not.toHaveBeenCalled();
    const extra = delayedFile('busy.jsonl'); f.drop(extra.file);
    expect(extra.arrayBuffer).not.toHaveBeenCalled();
    current.resolve(new TextEncoder().encode('{"current":true}').buffer); await settle(f);
    expect(f.dropped).toHaveBeenCalledExactlyOnceWith({ intakeProtocolVersion: 1, type: 'import-jsonl', text: '{"current":true}' });
    expect(f.intakes()).toHaveLength(1);
    expect(f.drawer()).toBe('import');
  });

  it('retains ordinary drops from a closed drawer and a current successful import', async () => {
    const f = fixture('none'); const read = delayedFile(); f.drop(read.file);
    read.resolve(new TextEncoder().encode('{"valid":true}').buffer); await settle(f);
    expect(f.drawer()).toBe('import');
    expect(f.dropped).toHaveBeenCalledOnce();
    expect(f.intakes()).toHaveLength(1);
    expect(f.deliver(f.intakes()[0]!, { intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Source opened.' })).toBe(true);
    f.show('none');
    expect(f.ui().intakeStatus).toMatchObject({ state: 'success', text: 'Source opened.' });
    expect(f.client.session).toEqual({ documentId: 'doc', generation: 'reader-1', epoch: 1 });
    expect(f.sent.filter(wire => wire.type === 'CANCEL')).toEqual([]);
  });

  it('preserves acknowledgement ownership for an already completed Host import on close', () => {
    const f = fixture(); f.ui().onPasteJsonl?.('{"committed":true}'); f.commit();
    const wire = f.intakes()[0]!;
    expect(f.deliver(wire, { intakeProtocolVersion: 1, type: 'status', state: 'success', text: 'Source opened.',
      operationId: '33333333-3333-4333-8333-333333333333', material: {
        schema: 'jsonlview.material', version: 1, materialId: '44444444-4444-4444-8444-444444444444', revision: '1', sizeBytes: null,
        displayName: 'synthetic.jsonl', storage: 'source-reference', origin: 'studio-paste', availability: 'unknown',
        history: { state: 'durable', receiptId: '33333333-3333-4333-8333-333333333333' }, saveAttempt: { state: 'idle' },
        verifiedCopyCount: 0, savedCopy: false, copyReceipts: [],
      } })).toBe(true);
    f.show('none');
    expect(f.client.hasPending('materials-ack')).toBe(true);
    expect(f.ui().intakeStatus).toMatchObject({ state: 'success', text: 'Source opened.' });
    expect(f.sent.filter(message => message.type === 'MATERIAL_ACK')).toHaveLength(1);
    expect(f.sent.filter(message => message.type === 'CANCEL')).toEqual([]);
    expect(f.intakes()).toHaveLength(1);
  });
});

function clientReply(wire: IntakeWire, payload: IntakeStatusReply) {
  return createProtocolEnvelope({ type: 'STUDIO_INTAKE_RESULT', direction: 'host-to-webview', delivery: 'reply',
    documentId: wire.documentId, generation: wire.generation, ...(wire.epoch === undefined ? {} : { epoch: wire.epoch }), requestId: wire.requestId, payload });
}
