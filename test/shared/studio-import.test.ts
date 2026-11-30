import { describe, expect, it } from 'vitest';
import { isStudioSessionsReply, isStudioSessionsRequest } from '../../src/shared/contracts/studio-sessions';
import { inspectStudioImport } from '../../src/webview/features/app-shell/StudioImportPanel';

describe('Studio import contract', () => {
  const operationId = '12345678-1234-4234-8234-123456789abc';
  const request = { version: 1, revision: 1, scope: { provider: 'all', sort: 'activity' }, type: 'add-source', operationId };

  it('accepts bounded inline preview requests and exact receipts', () => {
    expect(isStudioSessionsRequest({ ...request, action: 'create-inline-preview', text: '{}\n' })).toBe(true);
    expect(isStudioSessionsRequest({ ...request, action: 'create-inline-preview', text: '界'.repeat(400_000) })).toBe(false);
    const reply = { version: 1, revision: 1, type: 'inline-preview-created', operationId, previewId: operationId };
    expect(isStudioSessionsReply(reply)).toBe(true);
    expect(isStudioSessionsReply({ ...reply, path: 'file:///C:/secret.jsonl' })).toBe(false);
  });

  it('accepts only one local URI and the declared fields', () => {
    const drop = { ...request, action: 'drop-uri', uris: ['file:///C:/demo.jsonl'] };
    expect(isStudioSessionsRequest(drop)).toBe(true);
    expect(isStudioSessionsRequest({ ...drop, uris: [...drop.uris, ...drop.uris] })).toBe(false);
    expect(isStudioSessionsRequest({ ...drop, uris: ['file://server/demo.jsonl'] })).toBe(false);
    expect(isStudioSessionsRequest({ ...drop, text: '{}' })).toBe(false);
  });

  it('shows only the first three physical samples, truncates 513 code units and preserves the exact draft', () => {
    const atLimit = JSON.stringify('界'.repeat(510));
    const aboveLimit = JSON.stringify('é'.repeat(511));
    expect(atLimit.length).toBe(512);
    expect(aboveLimit.length).toBe(513);
    const text = [atLimit, aboveLimit, '{"third":3}', '{"fourth":4}'].join('\n') + '\n';
    const review = inspectStudioImport(text, true);
    if (typeof review === 'string') throw new Error(review);
    expect(review.text).toBe(text);
    expect(review.result).toEqual({ ok: true, bytes: new TextEncoder().encode(text).byteLength, records: 4,
      samples: [atLimit, aboveLimit.slice(0, 511) + '…', '{"third":3}'] });
    expect(review.result.samples.map(sample => sample.length)).toEqual([512, 512, 11]);
    expect(new TextEncoder().encode(review.text)).toEqual(new TextEncoder().encode(text));
  });
});
