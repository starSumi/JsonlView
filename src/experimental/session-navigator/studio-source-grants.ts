import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { ConfigurationTarget, type Uri } from 'vscode';
import type { SourceDropMessage } from '@shared/contracts/intake';
import type { StudioSessionProvider, StudioSessionsRequest, StudioSourceGrantRow } from '@shared/contracts/studio-sessions';
import { sourceIdFor } from './source-config';
import type { AuthorizedSourceSetting } from './types';

export type LocalStudioGrantContext = Readonly<Pick<StudioSessionsRequest, 'scope' | 'revision'>>;

export interface PendingStudioSourceGrant {
  readonly owner: string;
  readonly ownerEpoch?: string;
  readonly intakeId?: string;
  readonly operationId: string;
  readonly createdAt: number;
  readonly settingsTarget: ConfigurationTarget;
  readonly sourceKind: 'file' | 'folder' | 'agent';
  readonly uris: readonly Uri[];
  readonly providerId?: StudioSessionProvider;
  readonly detectedSource?: { readonly setting: AuthorizedSourceSetting; readonly sourceId: string };
  readonly metadataOnly?: boolean;
  readonly context?: LocalStudioGrantContext;
}

export interface PendingStudioIntake {
  readonly owner: string;
  readonly epoch: string;
  readonly createdAt: number;
  readonly message: Extract<SourceDropMessage, { type: 'preview-uris' }>;
  authorized: boolean;
}

export type StudioSourceGrantInput = Pick<PendingStudioSourceGrant, 'owner' | 'metadataOnly' | 'context'> & {
  readonly providerId: StudioSessionProvider;
  readonly detectedSource?: AuthorizedSourceSetting;
} & (
  | { readonly operationId: string; readonly ownerEpoch?: never; readonly sourceKind: PendingStudioSourceGrant['sourceKind']; readonly uris: readonly Uri[] }
  | { readonly operationId?: never; readonly ownerEpoch: string; readonly sourceKind: 'file' | 'folder'; readonly uris: readonly [Uri] }
);

const MAX_PENDING_PER_KIND = 32;
const PENDING_LIFETIME_MS = 5 * 60_000;

export function isStudioSourceGrantExpired(createdAt: number, now = Date.now()): boolean {
  return now - createdAt > PENDING_LIFETIME_MS;
}

/** Issues one pending grant and any linked intake before trimming expired records. */
export function issueStudioSourceGrant(
  input: StudioSourceGrantInput,
  pendingGrants: Map<string, PendingStudioSourceGrant>,
  pendingIntakes: Map<string, PendingStudioIntake>,
  configurationTarget: () => ConfigurationTarget,
): { readonly grant: StudioSourceGrantRow; readonly operationId: string } {
  const { owner, ownerEpoch, sourceKind, uris, providerId, detectedSource, metadataOnly, context } = input;
  const grantId = randomUUID();
  const operationId = input.operationId ?? randomUUID();
  const intakeId = ownerEpoch !== undefined && sourceKind === 'file' ? randomUUID() : undefined;
  const displayName = uris.length === 1 ? safeStudioSourceDisplayName(uris[0]!) : String(uris.length) + ' files selected';
  const settingsTarget = configurationTarget();
  pendingGrants.set(grantId, {
    owner, operationId, createdAt: Date.now(), settingsTarget, sourceKind, uris, providerId,
    ...(ownerEpoch === undefined ? {} : { ownerEpoch }),
    ...(intakeId === undefined ? {} : { intakeId }),
    ...(detectedSource === undefined ? {} : { detectedSource: { setting: { ...detectedSource }, sourceId: sourceIdFor(detectedSource) } }),
    ...(metadataOnly === undefined ? {} : { metadataOnly }),
    ...(context === undefined ? {} : { context }),
  });
  if (intakeId !== undefined && input.ownerEpoch !== undefined) {
    pendingIntakes.set(intakeId, {
      owner, epoch: input.ownerEpoch, createdAt: Date.now(), authorized: false,
      message: { intakeProtocolVersion: 1, type: 'preview-uris', uris: [input.uris[0].toString(true)] },
    });
  }
  const now = Date.now();
  prune(pendingGrants, now);
  prune(pendingIntakes, now);
  return {
    grant: { grantId, displayName, sourceKind, providerId, settingsScope: settingsTarget === ConfigurationTarget.Workspace ? 'workspace' : 'user' },
    operationId,
  };
}

function prune(pending: Map<string, { readonly createdAt: number }>, now: number): void {
  for (const [id, record] of pending) if (isStudioSourceGrantExpired(record.createdAt, now)) pending.delete(id);
  while (pending.size > MAX_PENDING_PER_KIND) pending.delete(pending.keys().next().value!);
}

function safeStudioSourceDisplayName(uri: Uri): string {
  const value = basename(uri.fsPath).replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  return (value || 'Local source').slice(0, 200);
}
