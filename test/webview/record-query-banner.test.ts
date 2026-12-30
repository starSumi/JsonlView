import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecordQueryBanner, buildRecordQueryBannerIdentity } from '../../src/webview/features/record-query/RecordQueryBanner';

const hydrationScan = {
  examinedRecords: '62',
  examinedBytes: '8388608',
  cursorOrdinal: '43018',
  direction: 'backward' as const,
  truncatedReason: 'hydration_limit' as const,
};

describe('record query partial-result banner', () => {
  it('does not render without a truncated scan', () => {
    expect(renderToStaticMarkup(React.createElement(RecordQueryBanner))).toBe('');
  });

  it('explains that a physical descending page is exact but hydration-bounded', () => {
    const markup = renderToStaticMarkup(React.createElement(RecordQueryBanner, {
      scan: hydrationScan,
      sort: { columnId: '__ordinal', direction: 'desc' },
      pageIdentity: 'page-1',
    }));
    expect(markup).toContain('Page contains 62 records because the page hydration budget was reached.');
    expect(markup).toContain('The physical order remains exact');
    expect(markup).toContain('aria-label="Dismiss partial-result notice"');
    expect(markup).toContain('title="Dismiss partial-result notice"');
    expect(markup).not.toContain('This physical reverse page is partial');
  });

  it('keeps the sorted-window warning for field sorts', () => {
    const markup = renderToStaticMarkup(React.createElement(RecordQueryBanner, {
      scan: { examinedRecords: '7', examinedBytes: '512', cursorOrdinal: '6', truncatedReason: 'byte_limit' },
      sort: { columnId: 'timestamp', direction: 'desc' },
      matchedRecords: '5',
      pageIdentity: 'page-2',
    }));
    expect(markup).toContain('Partial field sort');
    expect(markup).toContain('7 records examined (512 B)');
    expect(markup).toContain('5 matching records in the examined range');
    expect(markup).toContain('Pages navigate the retained sort window');
  });

  it('describes a field-sorted page hydration limit without claiming the scan stopped early', () => {
    const markup = renderToStaticMarkup(React.createElement(RecordQueryBanner, {
      scan: hydrationScan,
      sort: { columnId: 'timestamp', direction: 'desc' },
    }));
    expect(markup).toContain('This field-sorted page reached its hydration budget.');
    expect(markup).toContain('Pages navigate the retained sort window.');
    expect(markup).not.toContain('Partial field sort');
  });

  it('changes the dismissal identity when the page changes', () => {
    const sort = { columnId: '__ordinal', direction: 'desc' as const };
    expect(buildRecordQueryBannerIdentity(hydrationScan, sort, 'page-1'))
      .not.toBe(buildRecordQueryBannerIdentity(hydrationScan, sort, 'page-2'));
  });
});
