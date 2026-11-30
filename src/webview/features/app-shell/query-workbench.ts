import type { DocumentSummary, RowFilter } from '@shared/types';
import type { QueryMode } from '@webview/state';
import type { ProtocolSession } from '@webview/protocol-client';
import { sameQueryDraftOwner, type BoundQueryHistoryDraft, type QueryDraftOwner } from '@features/record-query';

export type OwnedQueryHistoryDraft = BoundQueryHistoryDraft;
export { sameQueryDraftOwner as sameQueryWorkbenchOwner };

export function currentQueryWorkbenchOwner(context: {
  readonly startupId: string;
  readonly summary: DocumentSummary | undefined;
  readonly session: Readonly<ProtocolSession>;
  readonly readable: boolean;
  readonly current: boolean;
}): QueryDraftOwner | undefined {
  const { summary, session } = context;
  if (!context.readable || !context.current || !summary
    || summary.snapshot.documentId !== session.documentId || summary.snapshot.generation !== session.generation
    || summary.snapshot.epoch !== session.epoch) return undefined;
  return { startupId: context.startupId, ...session };
}

/** UI draft admission only; the existing row controller owns validation and execution. */
export function submitQueryWorkbench(options: {
  readonly renderedOwner: QueryDraftOwner | undefined;
  readonly currentOwner: QueryDraftOwner | undefined;
  readonly historyDraft: OwnedQueryHistoryDraft | undefined;
  readonly templateQuery?: string | undefined;
  readonly mode?: QueryMode | undefined;
  readonly filters?: readonly RowFilter[] | undefined;
  readonly controller: {
    readonly query: string;
    readonly queryMode: QueryMode;
    stageQueryDraft(query: string, filters: readonly RowFilter[] | undefined, mode: QueryMode, owner: QueryDraftOwner | undefined): boolean;
  };
  readonly recordHistory: () => void;
  readonly requestRows: (query: string) => void;
}): boolean {
  const { currentOwner, renderedOwner, historyDraft, controller, templateQuery } = options;
  if (!sameQueryDraftOwner(renderedOwner, currentOwner)
    || (historyDraft !== undefined && !sameQueryDraftOwner(historyDraft.owner, currentOwner))) return false;
  const entry = historyDraft?.entry;
  const query = templateQuery ?? entry?.query ?? controller.query;
  const mode = options.mode ?? entry?.queryMode ?? controller.queryMode;
  if (controller.stageQueryDraft(query, options.filters ?? entry?.filters, mode, currentOwner) !== true) return false;
  options.recordHistory();
  options.requestRows(query);
  return true;
}
