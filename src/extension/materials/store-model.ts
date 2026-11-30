import type { MaterialFileObservation, MaterialObservation, MaterialResult, MaterialSelection } from '@application/materials';
import type { MaterialView } from '@shared/contracts/materials';
import type { ManagedFileIdentity, ManagedFileProof } from './managed-files';

export interface MaterialAdmission {
  readonly operationId: string;
  readonly viewId: string;
  readonly epoch: string;
  readonly payloadDigest: string;
}
export type MaterialDurableIntent =
  | { readonly kind: 'retain-reference'; readonly selected: MaterialSelection; readonly displayName: string;
      readonly origin: 'studio-drop' | 'studio-pick'; readonly sourceUri: string; readonly observation: MaterialObservation }
  | { readonly kind: 'retain-managed'; readonly selected: MaterialSelection; readonly displayName: string;
      readonly blobId: string; readonly stagePath: string; readonly sizeBytes: string; readonly sha256: string }
  | { readonly kind: 'save-copy'; readonly selected: MaterialSelection; readonly stagePath: string; readonly targetUri: string;
      readonly sizeBytes: string; readonly observation: MaterialObservation }
  | { readonly kind: 'delete-material'; readonly selected: MaterialSelection }
  | { readonly kind: 'retire-operations' | 'clear-copy-facts' | 'cleanup-stage' };

export interface MaterialOperation {
  readonly admission: MaterialAdmission;
  readonly intent: MaterialDurableIntent;
  readonly state: 'accepted' | 'staging' | 'prepared' | 'recovery-required' | 'terminal';
  readonly outcome: 'succeeded' | 'failed' | 'cancelled' | null;
  readonly result: Readonly<Record<string, unknown>> | null;
  readonly stageIdentity?: ManagedFileIdentity;
  readonly verified?: { readonly sizeBytes: string; readonly sha256: string };
  readonly acknowledged: boolean;
}

export interface MaterialStoredRecord {
  readonly view: MaterialView;
  readonly lifecycle: 'retained' | 'delete-pending';
  readonly source?: { readonly uri: string; readonly observation: MaterialObservation };
  readonly managed?: ManagedFileProof;
}

export interface MaterialCopyProof {
  readonly operationId: string;
  readonly selected: MaterialSelection;
  readonly targetUri: string;
  readonly destinationIdentity: ManagedFileIdentity;
  readonly sizeBytes: string;
  readonly sha256: string;
}

export function validObservation(value: unknown): value is MaterialObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.state === 'unknown' || record.state === 'unobserved') return Object.keys(record).length === 1;
  return record.state === 'observed' && Object.keys(record).sort().join(',') === 'currentPath,heldHandle,state'
    && fileObservation(record.heldHandle) && fileObservation(record.currentPath);
}

function fileObservation(value: unknown): value is MaterialFileObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).sort().join(',') === 'boundedFingerprint,ctimeNs,device,inode,mtimeNs,sizeBytes'
    && positiveDecimal(record.device) && positiveDecimal(record.inode) && decimal(record.sizeBytes)
    && decimal(record.mtimeNs) && decimal(record.ctimeNs)
    && (record.boundedFingerprint === null || hash(record.boundedFingerprint));
}
export function decimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]{0,19})$/u.test(value) && BigInt(value) <= 18446744073709551615n;
}
export function positiveDecimal(value: unknown): value is string { return decimal(value) && value !== '0'; }
export function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
}
export function hash(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value); }
export function selection(value: MaterialSelection): boolean { return uuid(value.materialId) && positiveDecimal(value.expectedRevision); }
export function text(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && Buffer.byteLength(value) <= bytes;
}
export function fail<T>(code: 'invalid-input' | 'recovery-required' | 'capacity' | 'stale-revision' | 'busy'): MaterialResult<T> {
  return { ok: false, code };
}
