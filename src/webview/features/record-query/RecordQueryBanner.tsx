import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { RowScanStats, RowSort } from '../../../shared/types';
import { formatBytes } from '@webview/format';
import { formatScanLimit, isPhysicalOrdinalSort } from './model';

export interface RecordQueryBannerProps {
  scan?: RowScanStats | undefined;
  sort?: RowSort | undefined;
  matchedRecords?: string | undefined;
  pageIdentity?: string | undefined;
}

export function buildRecordQueryBannerIdentity(
  scan: RowScanStats | undefined,
  sort: RowSort | undefined,
  pageIdentity: string | undefined,
): string | undefined {
  if (scan?.truncatedReason === undefined) return undefined;
  return [
    pageIdentity ?? '',
    sort?.columnId ?? '',
    sort?.direction ?? '',
    scan.truncatedReason,
    scan.examinedRecords,
    scan.examinedBytes,
    scan.cursorOrdinal ?? '',
    scan.direction ?? '',
  ].join('|');
}

export function RecordQueryBanner({ scan, sort, matchedRecords, pageIdentity }: RecordQueryBannerProps): React.JSX.Element | null {
  if (scan?.truncatedReason === undefined) return null;
  const identity = buildRecordQueryBannerIdentity(scan, sort, pageIdentity);
  const physicalHydrationLimited = isPhysicalOrdinalSort(sort) && scan.truncatedReason === 'hydration_limit';
  const fieldSort = sort !== undefined && !isPhysicalOrdinalSort(sort);
  const message = physicalHydrationLimited
    ? 'Page contains ' + scan.examinedRecords + ' records because the page hydration budget was reached. The physical order remains exact; use Next to continue in the same order.'
    : fieldSort
      ? (
        <>
          {scan.truncatedReason === 'hydration_limit'
            ? 'This field-sorted page reached its hydration budget.'
            : 'Partial field sort (' + formatScanLimit(scan.truncatedReason) + ').'}{' '}
          {scan.examinedRecords} records examined ({formatBytes(scan.examinedBytes)}).{' '}
          {matchedRecords === undefined ? null : <>{matchedRecords} matching records in the examined range.{' '}</>}
          Pages navigate the retained sort window.
        </>
      ) : (
        <>
          This result is partial: the scan reached its {formatScanLimit(scan.truncatedReason)} allowance
          ({scan.examinedRecords} records examined).
          {sort === undefined
            ? scan.cursorOrdinal === undefined
              ? ' No physical cursor was established; narrow the query or retry.'
              : scan.direction === 'backward'
                ? ' Previous continues from the physical scan cursor.'
                : ' Next continues from the physical scan cursor.'
            : ' This physical ' + (sort.direction === 'desc' ? 'reverse' : 'forward') + ' page is bounded; use Next to continue.'}
        </>
      );

  return <QueryLimitNotice key={identity} message={message} />;
}

function QueryLimitNotice({ message }: { message: React.ReactNode }): React.JSX.Element | null {
  const [dismissed, setDismissed] = React.useState(false);
  if (dismissed) return null;

  return (
    <div className="workspace-banner query-limit-banner" role="status">
      <AlertTriangle size={15} aria-hidden />
      <span>{message}</span>
      <button
        type="button"
        className="icon-button"
        title="Dismiss partial-result notice"
        aria-label="Dismiss partial-result notice"
        onClick={() => setDismissed(true)}
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
