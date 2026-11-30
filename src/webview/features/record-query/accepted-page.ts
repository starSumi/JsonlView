import type { DocumentSummary, ExtensionMessage } from '@shared/types';
import type { WorkspaceState } from '@webview/state';
import type { WaterfallPageScope } from './waterfall-model';

export interface AcceptedRowsIdentity {
  readonly documentId: string;
  readonly generation: string;
  readonly epoch: number | undefined;
  readonly profileId: string;
  readonly profileVersion: string | undefined;
  readonly profileEpoch: number | undefined;
}

/** Called only in the reducer's accepted ROWS branch, never on OPENED or navigation. */
export function acceptRowsIdentity(state: WorkspaceState, message: Extract<ExtensionMessage, { type: 'ROWS' }>):
  Pick<WorkspaceState, 'acceptedRowsRevision' | 'acceptedRowsIdentity'> {
  const summary = state.summary;
  return { acceptedRowsRevision: state.acceptedRowsRevision + 1,
    acceptedRowsIdentity: summary === undefined ? undefined : {
      documentId: message.documentId, generation: message.generation, epoch: message.epoch,
      profileId: summary.profileId, profileVersion: summary.profileVersion, profileEpoch: summary.profileEpoch,
    } };
}

type ScopeSummary = Pick<DocumentSummary, 'profileId' | 'profileVersion' | 'profileEpoch'> & {
  readonly snapshot: Pick<DocumentSummary['snapshot'], 'documentId' | 'generation' | 'epoch'>;
};
type AcceptedPageState = Pick<WorkspaceState, 'acceptedRowsIdentity' | 'acceptedRowsRevision' | 'rows' | 'page'> & {
  readonly summary?: ScopeSummary | undefined;
};

function matchesSummary(accepted: AcceptedRowsIdentity, summary: ScopeSummary): boolean {
  return accepted.documentId === summary.snapshot.documentId && accepted.generation === summary.snapshot.generation
    && accepted.epoch === summary.snapshot.epoch && accepted.profileId === summary.profileId
    && accepted.profileVersion === summary.profileVersion && accepted.profileEpoch === summary.profileEpoch;
}

/** Retained recovery rows are readable in the Table but cannot acquire a new chart owner. */
export function acceptedWaterfallScope(state: AcceptedPageState, readerKey: string): WaterfallPageScope | undefined {
  const accepted = state.acceptedRowsIdentity;
  if (!accepted || !state.summary || !state.page || !matchesSummary(accepted, state.summary)
    || state.rows.some(row => row.ref.generation !== accepted.generation)) return undefined;
  return { documentId: accepted.documentId, readerKey, generation: accepted.generation,
    ...(accepted.epoch === undefined ? {} : { snapshotEpoch: accepted.epoch }), profileId: accepted.profileId,
    ...(accepted.profileVersion === undefined ? {} : { profileVersion: accepted.profileVersion }),
    ...(accepted.profileEpoch === undefined ? {} : { profileEpoch: accepted.profileEpoch }),
    acceptedRowsRevision: state.acceptedRowsRevision };
}
