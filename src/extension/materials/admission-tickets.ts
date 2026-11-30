import { createHash, randomUUID } from 'node:crypto';
import type { MaterialPayloadDigest, MaterialResult } from '@application/materials';

export interface MaterialAdmissionBinding {
  readonly viewId: string;
  readonly epoch: string;
  readonly kind: 'import-reference' | 'import-managed' | 'save-as' | 'delete';
  readonly payloadDigest: MaterialPayloadDigest;
}

interface Ticket { readonly binding: MaterialAdmissionBinding; consumed: boolean }

/** Host-only tickets. Client UUID syntax alone can never authorize admission. */
export class MaterialAdmissionTickets {
  private readonly tickets = new Map<string, Ticket>();

  public issue(binding: MaterialAdmissionBinding): MaterialResult<{ readonly operationId: string }> {
    if (!validBinding(binding)) return { ok: false, code: 'invalid-input' };
    if (this.tickets.size >= 5) return { ok: false, code: 'capacity' };
    const operationId = randomUUID();
    this.tickets.set(operationId, { binding: Object.freeze({ ...binding }), consumed: false });
    return { ok: true, value: { operationId } };
  }

  public check(operationId: string, binding: MaterialAdmissionBinding): MaterialResult<{ readonly consumed: boolean }> {
    const ticket = this.tickets.get(operationId);
    if (!ticket || !validBinding(binding) || !sameBinding(ticket.binding, binding)) return { ok: false, code: 'invalid-input' };
    return { ok: true, value: { consumed: ticket.consumed } };
  }

  /** Call only after accepted-intent commit. Never release a ticket on ambiguous commit. */
  public consume(operationId: string, binding: MaterialAdmissionBinding): MaterialResult<undefined> {
    const checked = this.check(operationId, binding);
    if (!checked.ok) return checked;
    const ticket = this.tickets.get(operationId);
    if (!ticket) return { ok: false, code: 'invalid-input' };
    ticket.consumed = true;
    return { ok: true, value: undefined };
  }

  public retire(viewId: string): void {
    for (const [id, ticket] of this.tickets) if (ticket.binding.viewId === viewId) this.tickets.delete(id);
  }

  public settle(operationId: string): void { this.tickets.delete(operationId); }
}

/** The Host constructs the ordered payload, never trusts a client-supplied digest. */
export function materialPayloadDigest(parts: readonly (string | number | null)[]): MaterialPayloadDigest {
  return createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex') as MaterialPayloadDigest;
}

function validBinding(binding: MaterialAdmissionBinding): boolean {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
  return typeof binding.viewId === 'string' && uuid.test(binding.viewId)
    && typeof binding.epoch === 'string' && uuid.test(binding.epoch)
    && ['import-reference', 'import-managed', 'save-as', 'delete'].includes(binding.kind)
    && /^[a-f0-9]{64}$/u.test(binding.payloadDigest);
}

function sameBinding(left: MaterialAdmissionBinding, right: MaterialAdmissionBinding): boolean {
  return left.viewId === right.viewId && left.epoch === right.epoch && left.kind === right.kind && left.payloadDigest === right.payloadDigest;
}
