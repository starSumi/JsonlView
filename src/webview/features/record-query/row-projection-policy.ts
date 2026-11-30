import type { RowProjectionPlan } from '@shared/types';
import { legacyRowProjectionPlan } from '@shared/row-projection';
import type { WorkspaceTab } from '@webview/state';

export function rowProjectionPlanForView(
  tab: WorkspaceTab,
  displayMode: 'table' | 'conversation',
  profileId?: string,
  datasetTableLens = false,
): RowProjectionPlan {
  const legacy = legacyRowProjectionPlan(profileId);
  const wantsDatasetTable = (profileId === 'dataset' || datasetTableLens) && tab === 'table' && legacy.dataset;
  return {
    conversation: displayMode === 'conversation' || wantsDatasetTable,
    dataset: (tab === 'insights' && legacy.dataset) || wantsDatasetTable,
  };
}

/** Neutral records do not acquire Agent lanes from coincidental field names. */
export function pageWaterfallEligible(profileId: string | undefined): boolean {
  return profileId !== undefined && profileId !== 'generic' && profileId !== 'dataset';
}
