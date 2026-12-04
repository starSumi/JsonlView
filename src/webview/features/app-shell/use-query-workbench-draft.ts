import { useCallback, useRef, useState } from 'react';
import type { RowFilter } from '@shared/types';
import { addQueryHistory, type QueryDraftOwner, type QueryHistoryEntry, type RowQueryController } from '@features/record-query';
import type { QueryMode } from '@webview/state';
import { sameQueryWorkbenchOwner, submitQueryWorkbench, type OwnedQueryHistoryDraft } from './query-workbench';

/** Local shell drafts only; the row controller retains execution and validation. */
export function useQueryWorkbenchDraft(options: {
  readonly owner: QueryDraftOwner | undefined;
  readonly active: boolean;
  readonly currentOwner: () => QueryDraftOwner | undefined;
  readonly controller: Pick<RowQueryController, 'query' | 'queryMode' | 'filters' | 'stageQueryDraft' | 'clearQuery'>;
  readonly requestRows: (query: string) => void;
  readonly showTable: () => void;
}) {
  const [history, setHistory] = useState<readonly QueryHistoryEntry[]>([]);
  const [resetRevision, setResetRevision] = useState(0);
  const staged = useRef<OwnedQueryHistoryDraft | undefined>(undefined);
  const previousOwner = useRef(options.owner);
  const [filterDraft, setFilterDraft] = useState<{ owner: QueryDraftOwner; filters: readonly RowFilter[] }>();
  if (!sameQueryWorkbenchOwner(previousOwner.current, options.owner)) {
    previousOwner.current = options.owner;
    staged.current = undefined;
  }
  const stageFilters = (filters: readonly RowFilter[]): void => {
    const owner = options.currentOwner();
    if (options.active && owner !== undefined && sameQueryWorkbenchOwner(owner, options.owner)) setFilterDraft({ owner, filters });
  };
  const recordHistory = (): void => {
    const { query, queryMode } = options.controller;
    const filters = [...options.controller.filters];
    setHistory(current => addQueryHistory(current, query, filters, queryMode));
  };
  const clearHistory = useCallback((): void => setHistory([]), []);
  const retire = (): void => {
    if (sameQueryWorkbenchOwner(staged.current?.owner, options.owner)) staged.current = undefined;
    setFilterDraft(current => sameQueryWorkbenchOwner(current?.owner, options.owner) ? undefined : current);
  };
  return {
    history, clearHistory, resetRevision, retire,
    filters: sameQueryWorkbenchOwner(filterDraft?.owner, options.owner) ? filterDraft!.filters : options.controller.filters,
    stageFilters,
    clear: (): void => {
      const owner = options.currentOwner();
      if (!options.active || owner === undefined || !sameQueryWorkbenchOwner(owner, options.owner)
        || !options.controller.clearQuery()) return;
      retire();
      setResetRevision(revision => revision + 1);
      options.showTable();
    },
    draftChanged: (): void => {
      if (sameQueryWorkbenchOwner(staged.current?.owner, options.owner)) staged.current = undefined;
    },
    selectHistory: (entry: QueryHistoryEntry, owner: QueryDraftOwner | undefined = options.owner): void => {
      const currentOwner = options.currentOwner();
      if (currentOwner === undefined || !sameQueryWorkbenchOwner(options.owner, currentOwner)
        || !sameQueryWorkbenchOwner(owner, currentOwner)) return;
      staged.current = { owner: currentOwner, entry };
      setFilterDraft({ owner: currentOwner, filters: entry.filters });
    },
    run: (query?: string, mode?: QueryMode, owner: QueryDraftOwner | undefined = options.owner): void => {
      if (!options.active) return;
      const currentOwner = options.currentOwner();
      if (currentOwner === undefined || !sameQueryWorkbenchOwner(options.owner, currentOwner)
        || !sameQueryWorkbenchOwner(owner, currentOwner)) return;
      const attemptedStage = staged.current;
      const submitted = submitQueryWorkbench({ renderedOwner: owner, currentOwner, historyDraft: attemptedStage,
        templateQuery: query, mode, controller: options.controller,
        filters: sameQueryWorkbenchOwner(filterDraft?.owner, currentOwner) ? filterDraft?.filters : undefined,
        recordHistory, requestRows: options.requestRows });
      if (staged.current !== attemptedStage) return;
      if (sameQueryWorkbenchOwner(attemptedStage?.owner, currentOwner)) staged.current = undefined;
      if (submitted) setFilterDraft(current => sameQueryWorkbenchOwner(current?.owner, currentOwner) ? undefined : current);
    },
  };
}
