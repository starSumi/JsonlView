import type { DocumentSummary, ExtensionMessage } from '@shared/types';
import { snapshotIdentityChanged, type AcceptedSnapshotIdentity } from '@webview/snapshot-identity';

export type AcceptedProfileSession = AcceptedSnapshotIdentity
  & Pick<DocumentSummary, 'profileId' | 'profileVersion' | 'profileEpoch'>;

export function acceptedProfileSession(summary: DocumentSummary): AcceptedProfileSession {
  const { documentId, generation, epoch } = summary.snapshot;
  return { documentId, generation, ...(epoch === undefined ? {} : { epoch }),
    profileId: summary.profileId, profileVersion: summary.profileVersion, profileEpoch: summary.profileEpoch };
}

/** The client admits source identities; this synchronous barrier also covers messages before React commits. */
export function profileTransition(
  message: ExtensionMessage,
  accepted: AcceptedProfileSession | undefined,
  rendered: DocumentSummary | undefined,
): { firstOpenedSession: boolean; openedGenerationChanged: boolean; openedProjectionChanged: boolean } | undefined {
  const firstOpenedSession = message.type === 'OPENED' && accepted === undefined;
  const openedGenerationChanged = message.type === 'OPENED' && snapshotIdentityChanged(accepted, message.payload.snapshot);
  const sameSource = (source: AcceptedSnapshotIdentity | undefined): boolean => source !== undefined
    && source.documentId === message.documentId && source.generation === message.generation && source.epoch === message.epoch;
  const epochs = [sameSource(accepted) ? accepted?.profileEpoch : undefined,
    sameSource(rendered?.snapshot) ? rendered?.profileEpoch : undefined].filter((epoch): epoch is number => epoch !== undefined);
  if ((message.type === 'PROFILE_CHANGED' || (message.type === 'OPENED' && !openedGenerationChanged)) && epochs.length > 0
    && (message.payload.profileEpoch === undefined || message.payload.profileEpoch < Math.max(...epochs))) return undefined;
  const openedProjectionChanged = message.type === 'OPENED' && !openedGenerationChanged && accepted !== undefined
    && (accepted.profileId !== message.payload.profileId || accepted.profileVersion !== message.payload.profileVersion
      || accepted.profileEpoch !== message.payload.profileEpoch);
  return { firstOpenedSession, openedGenerationChanged, openedProjectionChanged };
}
