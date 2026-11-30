import type { MaterialSelectionMessage, MaterialView } from '@shared/contracts/materials';
import type { MaterialWireReply } from '@shared/contracts/material-wire';

export interface UnknownMaterialSave {
  readonly selected: MaterialSelectionMessage;
  readonly operationId: string;
}

export function canAttemptMaterialSave(material: MaterialView): boolean {
  return material.saveAttempt.state !== 'unknown' && (material.availability === 'available' || material.availability === 'unknown');
}

/** The view remembers unknown attempts; verified copy facts remain Host-owned. */
export function projectUnknownMaterialSave(material: MaterialView, attempts: ReadonlyMap<string, UnknownMaterialSave>): MaterialView {
  const attempt = attempts.get(material.materialId);
  return attempt === undefined ? material : { ...material, saveAttempt: { state: 'unknown', operationId: attempt.operationId } };
}

export function reconcileUnknownMaterialSave(attempts: ReadonlyMap<string, UnknownMaterialSave>,
  selected: MaterialSelectionMessage | undefined, reply: MaterialWireReply & { type: 'operation' }): ReadonlyMap<string, UnknownMaterialSave> {
  const target = selected ?? [...attempts.values()].find(attempt => attempt.operationId === reply.operationId)?.selected;
  if (target === undefined) return attempts;
  const next = new Map(attempts);
  if (reply.state === 'unknown') next.set(target.materialId, { selected: target, operationId: reply.operationId });
  else if (next.get(target.materialId)?.operationId === reply.operationId) next.delete(target.materialId);
  return next;
}
