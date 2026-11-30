import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MaterialAdmissionTickets, materialPayloadDigest } from '@extension/materials/admission-tickets';
import { validateManagedPaste } from '@extension/materials/intake';
import { MaterialMutationQueue } from '@extension/materials/mutation-queue';

describe('material managed intake', () => {
  it.each(['\uFEFF{"内容":"中文"}\r\n{"value":2}', '{"text":"a"}\n', '{"value":2}'])('preserves exact bytes and delimiters: %j', (text) => {
    const result = validateManagedPaste(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Buffer.from(result.value.bytes).equals(Buffer.from(text))).toBe(true);
    expect(result.value.sha256).toBe(createHash('sha256').update(text).digest('hex'));
  });
  it('rejects blank/malformed rows and surrogate replacement', () => {
    for (const text of ['', '\n', '{}\n\n{}', '{', '{"x":"\uD800"}']) expect(validateManagedPaste(text).ok).toBe(false);
  });
  it('caps bytes and physical rows independently', () => {
    expect(validateManagedPaste('{"x":"' + '中'.repeat(400_000) + '"}')).toEqual({ ok: false, code: 'capacity' });
    expect(validateManagedPaste('{}\n'.repeat(10_001))).toEqual({ ok: false, code: 'capacity' });
    const result = validateManagedPaste('{}\n'.repeat(10_000));
    expect(result.ok && result.value.rowCount).toBe(10_000);
  });
});

describe('Host material admission', () => {
  const binding = { viewId: randomUUID(), epoch: randomUUID(), kind: 'save-as' as const, payloadDigest: materialPayloadDigest(['material', '1']) };
  it('rejects arbitrary IDs, changed payload, view and epoch; retires accepted tickets', () => {
    const tickets = new MaterialAdmissionTickets();
    expect(tickets.check('00000000-0000-4000-8000-000000000000', binding).ok).toBe(false);
    const issued = tickets.issue(binding);
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    const id = issued.value.operationId;
    expect(tickets.check(id, { ...binding, epoch: '2' }).ok).toBe(false);
    expect(tickets.check(id, { ...binding, viewId: 'other' }).ok).toBe(false);
    expect(tickets.check(id, { ...binding, payloadDigest: materialPayloadDigest(['changed']) }).ok).toBe(false);
    expect(tickets.check(id, binding)).toEqual({ ok: true, value: { consumed: false } });
    tickets.consume(id, binding);
    expect(tickets.check(id, binding)).toEqual({ ok: true, value: { consumed: true } });
    tickets.retire(binding.viewId);
    expect(tickets.check(id, binding).ok).toBe(false);
  });
  it('bounds live ticket memory and issues a distinct ID after view retirement', () => {
    const tickets = new MaterialAdmissionTickets();
    const ids = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const issued = tickets.issue(binding);
      if (issued.ok) ids.add(issued.value.operationId);
    }
    expect(ids.size).toBe(5);
    expect(tickets.issue(binding)).toEqual({ ok: false, code: 'capacity' });
    tickets.retire(binding.viewId);
    const fresh = tickets.issue(binding);
    expect(fresh.ok && !ids.has(fresh.value.operationId)).toBe(true);
  });
});

describe('material mutation queue', () => {
  it('hands ownership past a cancelled waiter when completion and abort share the same turn', async () => {
    const queue = new MaterialMutationQueue();
    let completeA!: (result: {ok:true;value:string}) => void;
    const order: string[] = [];
    const a = queue.run(() => new Promise<{ok:true;value:string}>(resolve => { completeA=resolve; }), new AbortController().signal);
    const controller = new AbortController();
    const b = queue.run(async () => { order.push('b'); return {ok:true,value:'b'}; }, controller.signal);
    const c = queue.run(async () => { order.push('c'); return {ok:true,value:'c'}; }, new AbortController().signal);
    completeA({ok:true,value:'a'});
    controller.abort();
    expect(await Promise.all([a,b,c])).toEqual([{ok:true,value:'a'},{ok:false,code:'cancelled'},{ok:true,value:'c'}]);
    expect(order).toEqual(['c']);
    expect(await queue.run(async () => ({ok:true,value:'after'}), new AbortController().signal)).toEqual({ok:true,value:'after'});
  });
  it('admits one active plus four waiting and cancels queued work before effects', async () => {
    const queue = new MaterialMutationQueue();
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let active = 0;
    let peak = 0;
    let effects = 0;
    const effect = async () => {
      effects++; active++; peak = Math.max(peak, active);
      await gate; active--;
      return { ok: true as const, value: undefined };
    };
    const aborted = new AbortController();
    const tasks = [queue.run(effect, new AbortController().signal), queue.run(effect, aborted.signal)];
    for (let i = 0; i < 3; i++) tasks.push(queue.run(effect, new AbortController().signal));
    expect(await queue.run(effect, new AbortController().signal)).toEqual({ ok: false, code: 'busy' });
    aborted.abort(); release();
    const results = await Promise.all(tasks);
    expect(results[1]).toEqual({ ok: false, code: 'cancelled' });
    expect(effects).toBe(4); expect(peak).toBe(1);
  });
});
