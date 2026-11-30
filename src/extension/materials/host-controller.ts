import type {
  AuthorizedMaterial, MaterialAccessPort, MaterialCopyPort, MaterialHistoryPort, MaterialIntent,
  MaterialLocator, MaterialOpenPort, MaterialResult, MaterialSelection,
} from '@application/materials';
import type { MaterialCopyReceipt, MaterialListRequest, MaterialPage } from '@shared/contracts/materials';
import { parseMaterialListRequest } from '@shared/contracts/materials-guards';
import { MaterialAdmissionTickets, materialPayloadDigest } from './admission-tickets';
import { MaterialMutationQueue } from './mutation-queue';

export interface MaterialHostPorts {
  readonly history: MaterialHistoryPort;
  readonly access: MaterialAccessPort;
  readonly copy: MaterialCopyPort;
  readonly open: MaterialOpenPort;
  readonly chooseDestination: (selected: MaterialSelection, signal: AbortSignal) => Promise<MaterialLocator | undefined>;
  /** Host validates/canonicalizes target, reserves operation-derived stage and commits both before effects. */
  readonly acceptSaveIntent: (input: { readonly intent: MaterialIntent; readonly selected: AuthorizedMaterial;
    readonly target: MaterialLocator }, signal: AbortSignal) => ReturnType<MaterialHistoryPort['acceptIntent']>;
}

export interface MaterialSaveRequest {
  readonly selected: MaterialSelection;
  readonly operationId: string;
  readonly viewId: string;
  readonly epoch: string;
}

/** Coordination only; production durable writes remain gated in composition. */
export class MaterialHostController {
  private readonly ports: MaterialHostPorts;
  private readonly tickets = new MaterialAdmissionTickets();
  private readonly mutations = new MaterialMutationQueue();

  public constructor(ports: MaterialHostPorts) { this.ports = ports; }

  public async list(request: MaterialListRequest, signal: AbortSignal): Promise<MaterialResult<MaterialPage>> {
    const parsed = parseMaterialListRequest(request);
    if (!parsed.ok) return parsed;
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    return this.ports.history.listMaterials(parsed.value, signal);
  }

  public issueSaveAs(selected: MaterialSelection, viewId: string, epoch: string): MaterialResult<{ readonly operationId: string }> {
    if (!validSelection(selected)) return { ok: false, code: 'invalid-input' };
    return this.tickets.issue(saveBinding(selected, viewId, epoch));
  }

  public retire(viewId: string): void { this.tickets.retire(viewId); }

  public async open(selected: MaterialSelection, signal: AbortSignal): Promise<MaterialResult<{ readonly state: 'opened' }>> {
    if (!validSelection(selected)) return { ok: false, code: 'invalid-input' };
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    const frozen = Object.freeze({ ...selected });
    const authorized = await this.ports.access.authorizeAndObserve(frozen, signal);
    if (!authorized.ok) return authorized;
    if (!sameSelection(frozen, authorized.value.selected)) return { ok: false, code: 'stale-revision' };
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    return this.ports.open.openMaterial(authorized.value, signal);
  }

  public async saveAs(request: MaterialSaveRequest, signal: AbortSignal): Promise<MaterialResult<MaterialCopyReceipt>> {
    const frozen = { ...request, selected: Object.freeze({ ...request.selected }) };
    return this.mutations.run(() => this.performSaveAs(frozen, signal), signal);
  }

  private async performSaveAs(request: MaterialSaveRequest, signal: AbortSignal): Promise<MaterialResult<MaterialCopyReceipt>> {
    if (!validSelection(request.selected)) return { ok: false, code: 'invalid-input' };
    const selected = Object.freeze({ ...request.selected });
    const binding = saveBinding(selected, request.viewId, request.epoch);
    const prior = await this.ports.history.lookupOperation(request.operationId, signal);
    if (!prior.ok) return prior;
    if (prior.value.state !== 'absent') {
      if (prior.value.state === 'committed' && prior.value.material.materialId === selected.materialId) {
        const receipt = prior.value.material.copyReceipts.find((copy) => copy.operationId === request.operationId
          && copy.materialRevision === selected.expectedRevision && copy.verification === 'verified');
        if (receipt) return { ok: true, value: receipt };
      }
      return { ok: false, code: 'recovery-required' };
    }
    const ticket = this.tickets.check(request.operationId, binding);
    if (!ticket.ok) return ticket;
    if (ticket.value.consumed) return { ok: false, code: 'recovery-required' };
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    const before = await this.ports.access.authorizeAndObserve(selected, signal);
    if (!before.ok) return before;
    if (!sameSelection(selected, before.value.selected)) return { ok: false, code: 'stale-revision' };
    const target = await this.ports.chooseDestination(selected, signal);
    if (target === undefined || signal.aborted) return { ok: false, code: 'cancelled' };
    const after = await this.ports.access.authorizeAndObserve(selected, signal);
    if (!after.ok) return after;
    if (!sameAuthorized(before.value, after.value)) return { ok: false, code: 'source-changed' };
    const liveTicket = this.tickets.check(request.operationId, binding);
    if (!liveTicket.ok) return liveTicket;
    // The persistence adapter must include target/stage reservation before effects.
    const intent = { operationId: request.operationId, selected,
      payloadDigest: materialPayloadDigest(['save-as', selected.materialId, selected.expectedRevision, target]),
      reservedBudget: { bytes: '1073741824', metadataEntries: 1 } };
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    const accepted = await this.ports.acceptSaveIntent({ intent, selected: after.value, target }, signal);
    if (!accepted.ok) return accepted;
    if (accepted.value.state !== 'accepted') return { ok: false, code: 'recovery-required' };
    if (!this.tickets.consume(request.operationId, binding).ok) return { ok: false, code: 'recovery-required' };
    const copied = await this.ports.copy.copyExact({ selected: after.value, operationId: request.operationId, target }, signal);
    if (!copied.ok) return copied;
    if (copied.value.state !== 'verified') return { ok: false, code: 'recovery-required' };
    const evidence = copied.value.evidence;
    if (evidence.operationId !== request.operationId || evidence.target !== target
      || !sameSelection(selected, evidence.selected) || evidence.receipt.operationId !== request.operationId
      || evidence.receipt.materialRevision !== selected.expectedRevision) return { ok: false, code: 'recovery-required' };
    // Committed copy facts survive a UI cancellation after publication.
    const recorded = await this.ports.history.recordCopy({ accepted: accepted.value.accepted, evidence }, new AbortController().signal);
    if (recorded.ok) this.tickets.settle(request.operationId);
    return recorded;
  }
}

function saveBinding(selected: MaterialSelection, viewId: string, epoch: string) {
  return { viewId, epoch, kind: 'save-as' as const,
    payloadDigest: materialPayloadDigest(['save-as', selected.materialId, selected.expectedRevision]) };
}

function validSelection(value: MaterialSelection): boolean {
  return typeof value?.materialId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value.materialId)
    && typeof value.expectedRevision === 'string' && /^[1-9][0-9]{0,19}$/u.test(value.expectedRevision)
    && BigInt(value.expectedRevision) <= 18446744073709551615n;
}

function sameSelection(left: MaterialSelection, right: MaterialSelection): boolean {
  return left.materialId === right.materialId && left.expectedRevision === right.expectedRevision;
}

function sameAuthorized(left: AuthorizedMaterial, right: AuthorizedMaterial): boolean {
  return sameSelection(left.selected, right.selected) && left.currentScope === right.currentScope
    && left.record.view.storage === right.record.view.storage
    && JSON.stringify(left.observation) === JSON.stringify(right.observation)
    && (!('ownedBlob' in left.record) || ('ownedBlob' in right.record
      && JSON.stringify(left.record.ownedBlob) === JSON.stringify(right.record.ownedBlob)))
    && (!('locator' in left.record) || ('locator' in right.record
      && left.record.locator === right.record.locator));
}
