import { describe, expect, it } from 'vitest';
import { addQueryHistory } from '../../src/webview/features/record-query/query-history';
import {
  bindQueryHistoryDraft, resolveQueryHistoryDraft, sameQueryDraftOwner, validateQueryDraft,
  type QueryDraftOwner,
} from '../../src/webview/features/record-query/query-draft';

const owner: QueryDraftOwner = { startupId: 'attachment-A', documentId: 'doc-A', generation: 'g1', epoch: 1 };

function entry() {
  const selected = addQueryHistory([], '$.role == "assistant"', [], 'template')[0];
  if (selected === undefined) throw new Error('Expected a valid history entry');
  return selected;
}

describe('history drafts belong to one exact reader lifetime', () => {
  it.each([
    { ...owner, startupId: 'attachment-B' },
    { ...owner, documentId: 'doc-B' },
    { ...owner, generation: 'g2' },
    { ...owner, epoch: 2 },
    { startupId: owner.startupId, documentId: owner.documentId, generation: owner.generation },
  ])('rejects an A history draft after any owner field changes: %j', (replacement) => {
    const selected = entry();
    const bound = bindQueryHistoryDraft(selected, owner);
    expect(sameQueryDraftOwner(owner, replacement)).toBe(false);
    expect(resolveQueryHistoryDraft(bound, replacement, true)).toBeUndefined();
    expect(bound.entry).toBe(selected);
    expect(bound.owner).toEqual(owner);
  });

  it('retains an exact live-owner draft through temporary unreadability without admitting Run', () => {
    const selected = entry();
    const bound = bindQueryHistoryDraft(selected, owner);
    expect(resolveQueryHistoryDraft(bound, { ...owner }, false)).toBeUndefined();
    expect(resolveQueryHistoryDraft(bound, { ...owner }, true)).toBe(selected);
    expect(sameQueryDraftOwner(owner, { ...owner })).toBe(true);
  });

  it('rejects retired, unbound and unavailable owners', () => {
    const bound = bindQueryHistoryDraft(entry(), owner);
    expect(resolveQueryHistoryDraft(bound, undefined, true)).toBeUndefined();
    expect(resolveQueryHistoryDraft(undefined, owner, true)).toBeUndefined();
    expect(sameQueryDraftOwner(undefined, undefined)).toBe(false);
    expect(sameQueryDraftOwner(undefined, owner)).toBe(false);
  });

  it('captures the selected owner instead of keeping a mutable identity object', () => {
    const mutable = { ...owner };
    const selected = entry();
    const bound = bindQueryHistoryDraft(selected, mutable);
    mutable.startupId = 'attachment-B';
    mutable.generation = 'g2';
    expect(bound.owner).toEqual(owner);
    expect(resolveQueryHistoryDraft(bound, mutable, true)).toBeUndefined();
    expect(resolveQueryHistoryDraft(bound, owner, true)).toBe(selected);
  });

  it('does not interpret ordinary text as DSL, and rejects invalid fixed-template drafts', () => {
    const text = 'SELECT * FROM records or text("unterminated)';
    expect(validateQueryDraft(text, 'text')).toEqual({ ok: true });
    expect(validateQueryDraft(text, 'template').ok).toBe(false);
    expect(validateQueryDraft('text("")', 'template').ok).toBe(false);
    expect(validateQueryDraft('x'.repeat(16_385), 'text').ok).toBe(false);
  });
});
